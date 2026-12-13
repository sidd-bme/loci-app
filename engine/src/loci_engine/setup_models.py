"""Private, local ONNX library for the native setup picker.

Only the desktop supplies filesystem locations. A library entry grants no study
or agent access. Explicit study import must recheck the selected package digest
and run the normal study importer on <root>/<digest>/package.
"""

from __future__ import annotations

import base64
import hashlib
import io
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
from pathlib import Path
from typing import Any

from . import model_packages as packages
from .export import _fsync_directory, _rename_noreplace
from .models import ENGINE_VERSION

_SCHEMA = "loci.private-model/1"
_WORKING_BYTES = 2 * 1024**3
_MAX_ENTRIES = 128
_MAX_PNG = 128 * 1024
_NOTE_LIMITS = {"description": 500, "creator": 160, "rights": 500}
_DIGEST = re.compile(r"[0-9a-f]{64}")
_PARAMETERS = {
    "setup_model_import": {"library_root", "path", "thumbnail_path", *_NOTE_LIMITS},
    "setup_model_list": {"library_root"},
    "setup_model_check": {"library_root", "package_sha256"},
}


class _Refusal(ValueError):
    """Only fixed messages, never native paths or package-supplied errors."""


def _path(value: object) -> Path:
    if not isinstance(value, str) or len(value) > 4096 or value.startswith(("//", "\\\\")):
        raise _Refusal("Choose a local file or folder.")
    path = Path(value)
    if not path.is_absolute() or ".." in path.parts or not path.name:
        raise _Refusal("Choose an absolute local path without traversal.")
    # Check before creating any directories. Junctions are links on Windows too.
    for component in (*reversed(path.parents), path):
        try:
            info = component.lstat()
        except FileNotFoundError:
            if component == path:
                break
            raise
        if stat.S_ISLNK(info.st_mode) or (
            getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
        ):
            raise _Refusal("Choose a local file or folder without links.")
    return path


def _private(path: Path) -> None:
    info = path.lstat()
    if not stat.S_ISDIR(info.st_mode) or (
        os.name == "posix" and (info.st_uid != os.getuid() or info.st_mode & 0o077)
    ):
        raise _Refusal("The private model library is unavailable or has unsafe permissions.")


def _regular(path: Path) -> None:
    info = path.lstat()
    if (
        not stat.S_ISREG(info.st_mode)
        or info.st_nlink != 1
        or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    ):
        raise _Refusal("Model files must be plain local files without links.")


def _inspect(folder: Path) -> packages.ModelPackage:
    # Bound directory enumeration before the importer sorts the file inventory.
    _path(str(folder))
    with os.scandir(folder) as entries:
        for count, entry in enumerate(entries, 1):
            if count > packages.MAX_FILES:
                raise _Refusal("This model package contains too many files.")
            _regular(Path(entry.path))
    return packages.inspect_model_package(folder)


def _text(value: object, limit: int) -> str:
    if (
        not isinstance(value, str)
        or len(value) > limit
        or (value and not value.isprintable())
        or re.search(r"(?<!\w)/|\\|file:", value, re.I)
    ):
        raise _Refusal("Use short, plain model notes without local paths.")
    return value.strip()


def _notes(values: dict[str, Any]) -> dict[str, str]:
    return {key: _text(values.get(key, ""), limit) for key, limit in _NOTE_LIMITS.items()}


def _thumbnail(path: Path, *, expected: str | None = None) -> bytes:
    from PIL import Image, ImageOps

    try:
        _regular(path)
        stored = expected is not None
        raw, digest = packages._read_bounded(path, max_bytes=_MAX_PNG if stored else 5 * 1024**2)
        if stored and digest != expected:
            raise ValueError
        with Image.open(io.BytesIO(raw), formats=["PNG"] if stored else ["PNG", "JPEG"]) as source:
            if source.width * source.height > 4_000_000 or getattr(source, "n_frames", 1) != 1:
                raise ValueError
            image = ImageOps.exif_transpose(source).convert("RGBA")
            image.thumbnail((160, 160))
            image.info.clear()
            output = io.BytesIO()
            image.save(output, format="PNG")
            png = output.getvalue()
            if len(png) > _MAX_PNG:
                raise ValueError
            return png
    except Exception:
        raise _Refusal("Choose a single PNG or JPEG up to 5 MiB and 4 megapixels.") from None


def _json(value: object) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode()


def _write(path: Path, data: bytes) -> None:
    descriptor, name = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(descriptor, "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.replace(name, path)
        _fsync_directory(path.parent, strict=True)
    finally:
        Path(name).unlink(missing_ok=True)


def _save(folder: Path, record: dict[str, Any]) -> None:
    checksum = hashlib.sha256(_json(record)).hexdigest()
    _write(folder / "entry.json", _json({"sha256": checksum, "record": record}))


def _stage_pending(package: packages.ModelPackage, destination: Path) -> None:
    """No runtime. Check bounded non-pickle test tensors before quarantine."""
    for ref, shape in (
        (package.reference_input, package.input.shape),
        (package.reference_output, package.output.shape),
    ):
        tensor = packages._load_array(package, ref)
        if ref == package.reference_output:
            packages._validate_probabilities(tensor)
        actual = tensor.shape
        del tensor
        if actual != shape:
            halo_y, halo_x = package.halo_yx
            cropped = (*shape[:2], shape[2] - 2 * halo_y, shape[3] - 2 * halo_x)
            if ref != package.reference_output or actual != cropped:
                raise _Refusal("The model's test tensors do not match its declared shapes.")
    destination.mkdir(mode=0o700)
    budget = packages.MAX_PACKAGE_BYTES
    for member in package.files:
        source = package.root / member.source
        stream, identity = packages._open_regular(source)
        with stream, (destination / member.source).open("xb") as target:
            remaining = identity[0]
            budget -= remaining
            if budget < 0:
                raise _Refusal("The model exceeds the package size limit.")
            while remaining:
                chunk = stream.read(min(remaining, 1024**2))
                if not chunk:
                    raise _Refusal("The selected model changed during import.")
                target.write(chunk)
                remaining -= len(chunk)
            target.flush()
            os.fsync(target.fileno())
        packages._verify_unchanged(source, identity)
    _fsync_directory(destination, strict=True)


def qualification_child() -> None:
    """One bounded request in a fresh source or frozen worker, never a command string."""
    from .resource_limits import apply_process_limits

    os.umask(0o077)
    apply_process_limits(110, 4 * 1024**3)
    request = json.loads(sys.stdin.buffer.read(64 * 1024))
    source = _path(request["path"])
    package = _inspect(source)
    if package.package_sha256 != request["package_sha256"]:
        raise _Refusal("The selected model changed during import.")
    if request["stage"] is None:
        result = packages.run_reference_test(package, working_bytes=_WORKING_BYTES)
    else:
        stage = _path(request["stage"])
        _private(stage)
        if not request["ready"]:
            _stage_pending(package, stage / "package")
            print("null")
            return
        copied, result = packages.import_model_package(source, stage, working_bytes=_WORKING_BYTES)
        _rename_noreplace(copied.root, stage / "package")
    runtime = dict(result.runtime)
    runtime.pop("preprocessing", None)
    if not result.compatible or runtime["package_sha256"] != package.package_sha256:
        raise _Refusal("The selected model failed the local reference check.")
    receipt = {
        "engine": ENGINE_VERSION,
        "working_bytes": _WORKING_BYTES,
        "runtime": runtime,
        "comparison": dict(result.comparison),
    }
    print(_json(receipt).decode())


def _qualify(
    package: packages.ModelPackage, ready: bool, stage: Path | None = None
) -> dict[str, Any] | None:
    command = [sys.executable]
    if not getattr(sys, "frozen", False):
        command += ["-I", "-B", "-m", "loci_engine.worker"]
    request = {
        "path": str(package.root),
        "package_sha256": package.package_sha256,
        "stage": str(stage) if stage else None,
        "ready": ready,
    }
    try:
        child = subprocess.run(
            command,
            input=_json(request),
            stdout=subprocess.PIPE,
            stderr=subprocess.DEVNULL,
            cwd=Path(sys.executable).parent,
            env={**os.environ, "LOCI_SETUP_MODEL_CHILD": "1", "OPENBLAS_NUM_THREADS": "1"},
            timeout=120,
            check=True,
        )
        if len(child.stdout) > 8192:
            raise ValueError
        receipt = json.loads(child.stdout)
        if (ready and not isinstance(receipt, dict)) or (not ready and receipt is not None):
            raise ValueError
        return receipt
    except (OSError, ValueError, subprocess.SubprocessError):
        raise _Refusal("The model failed its bounded local CPU and reference checks.") from None


def _status(package: packages.ModelPackage, reference: Any, runtime: dict[str, Any]) -> str:
    if not runtime["ready"] or reference is None:
        return "awaiting-validation"
    if reference == {"failed": True}:
        return "needs-attention"
    saved = reference["runtime"]
    comparison = reference["comparison"]
    mismatches = comparison["mismatched_elements_per_million"]
    if (
        saved["package_sha256"] != package.package_sha256
        or saved["model_sha256"] != package.model.sha256
        or saved["metadata_sha256"] != package.metadata_sha256
        or saved["session_providers"] != ["CPUExecutionProvider"]
        or reference["working_bytes"] != _WORKING_BYTES
        or type(mismatches) is not int
        or not 0 <= mismatches <= package.mismatched_elements_per_million
        or comparison["atol"] != package.atol
        or comparison["rtol"] != package.rtol
    ):
        raise _Refusal("The recorded model check is inconsistent.")
    versions = runtime["versions"]
    if (
        reference["engine"] != ENGINE_VERSION
        or saved["onnx_version"] != versions["onnx"]
        or saved["onnxruntime_version"] != versions["onnxruntime"]
    ):
        return "awaiting-validation"
    return "compatible"


def _entry(
    folder: Path, digest: str, runtime: dict[str, Any], *, check: bool = False
) -> dict[str, Any]:
    _private(_path(str(folder)))
    package = _inspect(folder / "package")
    if package.package_sha256 != digest:
        raise _Refusal("The stored package differs from the selected model.")
    metadata = folder / "entry.json"
    _regular(metadata)
    raw, _ = packages._read_bounded(metadata, max_bytes=32 * 1024)
    envelope = json.loads(raw)
    record = envelope["record"]
    if (
        envelope["sha256"] != hashlib.sha256(_json(record)).hexdigest()
        or record["schema"] != _SCHEMA
        or record["package_sha256"] != digest
    ):
        raise _Refusal("The stored model record is damaged.")
    notes = _notes(record["notes"])
    thumbnail = None
    if record["thumbnail_sha256"] is not None:
        path = folder / "thumbnail.png"
        png = _thumbnail(path, expected=record["thumbnail_sha256"])
        thumbnail = "data:image/png;base64," + base64.b64encode(png).decode()
    if check and runtime["ready"]:
        # An interrupted or failed recheck cannot leave a stale pass active.
        record["reference"] = {"failed": True}
        _save(folder, record)
        record["reference"] = _qualify(package, True)
        if _inspect(package.root).package_sha256 != digest:
            raise _Refusal("The private package changed during its reference check.")
        _save(folder, record)
    try:
        licence = _text(package.rights["license"], 4096)
    except _Refusal:
        licence = "Consult the supplier licence in the original model package."
    return {
        "id": package.id,
        "version": package.version,
        "source_format": package.source_format,
        "package_sha256": digest,
        "model_sha256": package.model.sha256,
        "status": _status(package, record["reference"], runtime),
        "license": licence,
        **notes,
        "thumbnail_data_url": thumbnail,
    }


def _import(
    root: Path, source: Path, params: dict[str, Any], runtime: dict[str, Any]
) -> dict[str, Any]:
    notes = _notes(params)
    thumb = params.get("thumbnail_path")
    png = _thumbnail(_path(thumb)) if thumb is not None else None
    package = _inspect(source)
    digest = package.package_sha256
    target = root / digest
    if target.exists() or target.is_symlink():
        raise _Refusal("That exact model is already in the library. Check the saved copy.")
    stage = Path(tempfile.mkdtemp(prefix=".import-", dir=root))
    try:
        reference = _qualify(package, runtime["ready"], stage)
        if png:
            _write(stage / "thumbnail.png", png)
        record = {
            "schema": _SCHEMA,
            "package_sha256": digest,
            "notes": notes,
            "thumbnail_sha256": hashlib.sha256(png).hexdigest() if png else None,
            "reference": reference,
        }
        _save(stage, record)
        model = _entry(stage, digest, runtime)
        _private(_path(str(root)))
        _rename_noreplace(stage, target)
        _fsync_directory(root, strict=True)
        return model
    except BaseException:
        shutil.rmtree(stage, ignore_errors=True)
        raise


def _list_entry(folder: Path, runtime: dict[str, Any]) -> dict[str, Any]:
    try:
        return _entry(folder, folder.name, runtime)
    except Exception:
        # Keep the rest of the library available. Never echo untrusted metadata.
        return {
            "package_sha256": folder.name,
            "model_sha256": None,
            "id": None,
            "version": None,
            "source_format": None,
            "status": "needs-attention",
            "license": "",
            **_notes({}),
            "thumbnail_data_url": None,
        }


def dispatch_setup_model(method: str, params: dict[str, Any]) -> dict[str, Any]:
    """Native-only worker API. Do not route via research operations or MCP."""
    try:
        if method not in _PARAMETERS or params.keys() - _PARAMETERS[method]:
            raise _Refusal("Unsupported private model request.")
        root = _path(params["library_root"])
        if method == "setup_model_list" and not root.exists():
            return {"models": []}
        if method == "setup_model_import":
            source = _path(params["path"])
            if source.is_relative_to(root) or root.is_relative_to(source):
                raise _Refusal("Choose a model package outside the private library.")
            root.mkdir(mode=0o700, exist_ok=True)
        _private(root)
        runtime = packages.runtime_status()
        if method == "setup_model_check":
            digest = params.get("package_sha256")
            if not isinstance(digest, str) or not _DIGEST.fullmatch(digest):
                raise _Refusal("Select a model from the private library.")
            return {"model": _entry(root / digest, digest, runtime, check=True)}
        entries = []
        with os.scandir(root) as items:
            for item in items:
                if _DIGEST.fullmatch(item.name):
                    entries.append(root / item.name)
                    if len(entries) > _MAX_ENTRIES:
                        raise _Refusal("The private library exceeds its 128-model limit.")
        if method == "setup_model_import":
            if len(entries) == _MAX_ENTRIES:
                raise _Refusal("The private library has reached its 128-model limit.")
            return {"model": _import(root, source, params, runtime)}
        return {"models": [_list_entry(entry, runtime) for entry in sorted(entries)]}
    except _Refusal:
        raise
    except Exception:
        raise _Refusal(
            "Cannot verify this local model. Check its format, files and hashes."
        ) from None
