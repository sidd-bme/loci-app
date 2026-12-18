"""Verify offline core and training worker bundles without importing or installing wheel code."""

from __future__ import annotations

import hashlib
import json
import os
import re
import stat
import zipfile
from collections.abc import Iterator
from contextlib import contextmanager
from email.parser import BytesHeaderParser
from pathlib import Path
from typing import BinaryIO

from .models import ENGINE_VERSION
from .windows_paths import local_io_path

SCHEMA = "loci.compute-bundle/v1"
ENGINE_WHEEL = f"loci_engine-{ENGINE_VERSION}-py3-none-any.whl"
MAX_WHEEL_BYTES = 128 << 20
MAX_TRAINING_WHEEL_BYTES = 896 << 20
TRAINING_SCHEMA = "loci.compute-training-bundle/v1"
TRAINING_PINS = {
    "cpu": "b879ec4dd53f146118edcea7929b191d3110841d0bc7224b0a9a74a680621095",
    "cu126": "b7f0d15cd9b4192b7cf93435b06a77373a3eeece2b5b2176d0859a880309696b",
}
# Two exact upstream wheels include Python startup hooks. Inspect their bytes
# before upload and disable both in the new venv before its next invocation.
STARTUP_HOOKS = {
    "setuptools-84.2.1-py3-none-any.whl": (
        "distutils-precedence.pth",
        151,
        "2638ce9e2500e572a5e0de7faed6661eb569d1b696fcba07b0dd223da5f5d224",
    ),
    "cuda_bindings-12.9.11-cp313-cp313-manylinux_2_24_x86_64.manylinux_2_28_x86_64.whl": (
        "_cuda_bindings_redirector.pth",
        176,
        "85a35d0fa0411036458d81dc56ae69bda1059d83882b7e2fe1bc3a5874213421",
    ),
}
MAX_ENGINE_BYTES = 16 << 20
_MAX_MANIFEST = 64 << 10
_MAX_WHEELS = 128
_MAX_TOTAL = 512 << 20
_SHA256 = re.compile("[a-f0-9]{64}")
_WHEEL = re.compile(
    r"[A-Za-z0-9][A-Za-z0-9_]*-[A-Za-z0-9.]+-(?:[A-Za-z0-9_.]+-){2}"
    r"[A-Za-z0-9_.]+\.whl"
)

# Reviewed engine/uv.lock core wheel records, excluding the independently built
# engine. Regenerate for review with scripts/build_compute_bundle.py --print-pins.
DEPENDENCY_PINS = {
    ("3.11", "2.28"): "b55e1fbfac76338139709974000b7b2b8b96f549fb6ec19ba4e68ce40a82f787",
    ("3.11", "2.34"): "68ea99a5ab2e30491fd26c48ed74a7343a36ab6df708dd94d6df9926d4748b40",
    ("3.12", "2.28"): "aed95f7ddfdda14fd22de17984d4edd44b874aec4c9e83a7ae6e21126c03e732",
    ("3.12", "2.34"): "ddb730e96af04d025765c4e70a26848a3335199095a2d93493d00244246ba007",
    ("3.13", "2.28"): "57f4f4c680b1c156f9b966a4604d4a2be4399a613c1b8a6356aa1ff6ebcb3788",
    ("3.13", "2.34"): "63c692ea5129a379e2f01c7f523f42cd079fe626ce33f9b4b113d3cb4f53040e",
}


class BundleError(ValueError):
    """Safe to report without disclosing paths or archive member names."""


def dependency_pin(wheels: list[dict]) -> str:
    ordered = sorted(wheels, key=lambda wheel: wheel["name"])
    payload = json.dumps(ordered, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(payload.encode("ascii")).hexdigest()


def _identity(info: os.stat_result) -> tuple:
    return (
        info.st_dev,
        info.st_ino,
        info.st_mode,
        info.st_nlink,
        info.st_size,
        info.st_mtime_ns,
        info.st_ctime_ns,
    )


@contextmanager
def open_plain(path: Path, limit: int) -> Iterator[BinaryIO]:
    """Refuse links and changes to a file during verification or copying."""
    before = local_io_path(path).lstat()
    if (
        not stat.S_ISREG(before.st_mode)
        or getattr(before, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
        or before.st_nlink != 1
        or not 0 < before.st_size <= limit
    ):
        raise BundleError("Expected a plain file within the allowed size.")
    if os.name == "nt":
        # Windows lstat exposes creation time in st_ctime. fstat exposes the
        # NTFS change time. Compare those fields only within the same API.
        from .windows_files import open_path

        fd = open_path(path)
    else:
        flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0)
        fd = os.open(path, flags)
    with os.fdopen(fd, "rb") as stream:
        opened = os.fstat(stream.fileno())
        stable = slice(None, -1 if os.name == "nt" else None)
        if _identity(before)[stable] != _identity(opened)[stable]:
            raise BundleError("File changed before verification.")
        yield stream
        if _identity(opened) != _identity(os.fstat(stream.fileno())):
            raise BundleError("File changed during verification.")
    if _identity(before) != _identity(local_io_path(path).lstat()):
        raise BundleError("File changed during verification.")
    return stream


def _unique_object(pairs: list[tuple]) -> dict:
    data = dict(pairs)
    if len(data) != len(pairs):
        raise BundleError("Duplicate manifest key.")
    return data


def _manifest(raw: bytes, expected: str) -> dict:
    if hashlib.sha256(raw).hexdigest() != expected:
        raise BundleError("Bundle manifest SHA-256 mismatch.")
    doc = json.loads(raw.decode("utf-8"), object_pairs_hook=_unique_object)
    training = isinstance(doc, dict) and doc.get("schema") == TRAINING_SCHEMA
    keys = {"schema", "python", "arch", "glibc", "engine_version", "wheels"}
    if training:
        keys.add("training")
    if (
        not isinstance(doc, dict)
        or set(doc) != keys
        or (not training and doc["schema"] != SCHEMA)
        or (
            training
            and (
                doc["python"] != "3.13"
                or doc["glibc"] != "2.34"
                or not isinstance(doc["training"], str)
                or doc["training"] not in TRAINING_PINS
            )
        )
        or doc["arch"] != "x86_64"
        or doc["engine_version"] != ENGINE_VERSION
        or not isinstance(doc["python"], str)
        or not isinstance(doc["glibc"], str)
        or (doc["python"], doc["glibc"]) not in DEPENDENCY_PINS
        or not isinstance(doc["wheels"], list)
        or not 2 <= len(doc["wheels"]) <= _MAX_WHEELS
    ):
        raise BundleError("Unsupported compute bundle manifest or platform.")
    torch = (
        f"torch-2.13.0+{doc['training']}-cp313-cp313-manylinux_2_28_x86_64.whl"
        if training
        else None
    )
    wheel_limit = MAX_TRAINING_WHEEL_BYTES if training else MAX_WHEEL_BYTES
    names = []
    total = 0
    for item in doc["wheels"]:
        if (
            not isinstance(item, dict)
            or set(item) != {"name", "size", "sha256"}
            or not isinstance(item["name"], str)
            or len(item["name"]) > 240
            or (item["name"] != torch and not _WHEEL.fullmatch(item["name"]))
            or type(item["size"]) is not int
            or not 0
            < item["size"]
            <= (MAX_ENGINE_BYTES if item["name"] == ENGINE_WHEEL else wheel_limit)
            or not isinstance(item["sha256"], str)
            or not _SHA256.fullmatch(item["sha256"])
        ):
            raise BundleError("Invalid wheel record.")
        names.append(item["name"])
        total += item["size"]
    if (
        names != sorted(set(names))
        or ENGINE_WHEEL not in names
        or total > (4 << 30 if training else _MAX_TOTAL)
    ):
        raise BundleError("Invalid or incomplete wheel inventory.")
    deps = [wheel for wheel in doc["wheels"] if wheel["name"] != ENGINE_WHEEL]
    if training:
        if dependency_pin(deps) != TRAINING_PINS[doc["training"]] or torch not in names:
            raise BundleError("Wheels differ from the locked Linux training dependencies.")
    elif dependency_pin(deps) != DEPENDENCY_PINS[doc["python"], doc["glibc"]]:
        raise BundleError("Wheels differ from the locked Linux core dependencies.")
    return doc


def _engine_identity(archive: zipfile.ZipFile, names: set[str]) -> None:
    info = f"loci_engine-{ENGINE_VERSION}.dist-info/"
    if (
        not {"loci_engine/__init__.py", "loci_engine/worker.py", info + "RECORD"} <= names
        or any(not name.startswith(("loci_engine/", info)) for name in names)
        or archive.testzip() is not None
    ):
        raise BundleError("Invalid engine wheel contents.")

    def headers(name: str):
        entry = archive.getinfo(info + name)
        if entry.file_size > 1 << 20:
            raise BundleError("Oversized wheel metadata.")
        return BytesHeaderParser().parsebytes(archive.read(entry))

    metadata = headers("METADATA")
    if (
        metadata.get_all("Name") != ["loci-engine"]
        or metadata.get_all("Version") != [ENGINE_VERSION]
        or headers("WHEEL").get_all("Tag") != ["py3-none-any"]
    ):
        raise BundleError("Engine wheel metadata mismatch.")


def _inspect_archive(
    stream: BinaryIO, engine: bool, *, training_wheel: str | None = None
) -> tuple[int, int]:
    hook = STARTUP_HOOKS.get(training_wheel) if training_wheel else None
    dependency_limit = 2 << 30 if training_wheel else 768 << 20
    with zipfile.ZipFile(stream) as archive:
        if not 0 < len(archive.infolist()) <= 32_768:
            raise BundleError("Unexpected wheel entry count.")
        names = set()
        expanded = 0
        for entry in archive.infolist():
            name = entry.filename
            parts = name.removesuffix("/").split("/")
            kind = stat.S_IFMT(entry.external_attr >> 16)
            expanded += entry.file_size
            if (
                name != entry.orig_filename
                or name in names
                or len(name) > 1024
                or not name.isprintable()
                or "\\" in name
                or ":" in name
                or any(part in ("", ".", "..") for part in parts)
                or (
                    name.endswith(".pth")
                    and (
                        not hook
                        or name != hook[0]
                        or entry.file_size != hook[1]
                        or hashlib.sha256(archive.read(entry)).hexdigest() != hook[2]
                    )
                )
                or parts[-1] in {"sitecustomize.py", "usercustomize.py"}
                or kind not in (0, stat.S_IFDIR if entry.is_dir() else stat.S_IFREG)
                or entry.flag_bits & 1
                or entry.compress_type not in (zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED)
                or expanded > (64 << 20 if engine else dependency_limit)
            ):
                raise BundleError("Unsafe wheel contents.")
            names.add(name)
        if hook and hook[0] not in names:
            raise BundleError("Training wheel startup record is missing.")
        if engine:
            _engine_identity(archive, names)
        return expanded, len(names)


def _finder_metadata(path: Path, allowed: frozenset[str]) -> bool:
    """Recognize only bounded, unlinked Finder files, never staging their contents."""
    if path.name == ".DS_Store":
        signature = b"\x00\x00\x00\x01Bud1"
    elif path.name.startswith("._") and path.name[2:] in allowed:
        # AppleDouble v2 metadata for a listed file on exFAT or a network share.
        signature = b"\x00\x05\x16\x07\x00\x02\x00\x00"
    else:
        return False
    with open_plain(path, 1 << 20) as stream:
        return stream.read(len(signature)) == signature


def read_bundle(directory: Path, expected_sha256: str) -> dict:
    """Bind a plain wheel directory to a separately trusted raw manifest digest.

    The caller must recheck the digests after transfer, before installation.
    """
    try:
        before = local_io_path(directory).lstat()
        if (
            not stat.S_ISDIR(before.st_mode)
            or getattr(before, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
        ):
            raise BundleError("Expected a plain compute bundle directory.")
        with open_plain(directory / "manifest.json", _MAX_MANIFEST) as stream:
            raw = stream.read(_MAX_MANIFEST + 1)
        if len(raw) > _MAX_MANIFEST:
            raise BundleError("Oversized bundle manifest.")
        doc = _manifest(raw, expected_sha256)
        expected = {"manifest.json", *(wheel["name"] for wheel in doc["wheels"])}
        allowed = frozenset(expected)
        with os.scandir(local_io_path(directory)) as entries:
            for entry in entries:
                if entry.name not in expected:
                    if _finder_metadata(directory / entry.name, allowed):
                        continue
                    raise BundleError("Unexpected file in compute bundle.")
                expected.remove(entry.name)
        if expected:
            raise BundleError("Missing file in compute bundle.")
        training = doc["schema"] == TRAINING_SCHEMA
        wheel_limit = MAX_TRAINING_WHEEL_BYTES if training else MAX_WHEEL_BYTES
        expanded = count = 0
        for wheel in doc["wheels"]:
            engine = wheel["name"] == ENGINE_WHEEL
            limit = MAX_ENGINE_BYTES if engine else wheel_limit
            with open_plain(directory / wheel["name"], min(limit, wheel["size"])) as stream:
                digest = hashlib.sha256()
                remaining = wheel["size"]
                while remaining:
                    block = stream.read(min(remaining, 1 << 20))
                    if not block:
                        raise BundleError("Truncated wheel.")
                    digest.update(block)
                    remaining -= len(block)
                if stream.read(1) or digest.hexdigest() != wheel["sha256"]:
                    raise BundleError("Wheel size or SHA-256 mismatch.")
                stream.seek(0)
                size, entry_count = _inspect_archive(
                    stream,
                    engine,
                    training_wheel=wheel["name"] if training and not engine else None,
                )
                expanded += size
                count += entry_count
                if expanded > ((9 if training else 2) << 30) or count > 100_000:
                    raise BundleError("Expanded bundle exceeds the size limit.")
        if _identity(before) != _identity(local_io_path(directory).lstat()):
            raise BundleError("Bundle directory changed during verification.")
        return doc
    except BundleError:
        raise
    except Exception:
        # OS, JSON and archive errors may include private paths or untrusted text.
        raise BundleError("Cannot read or validate the compute bundle.") from None
