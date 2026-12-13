"""Prepare a pinned Linux core or training wheelhouse for offline installation.

Run with engine/.venv/bin/python and uv on PATH. Supply a separately built,
trusted engine wheel. Give recipients the printed SHA-256 over an independent
trusted channel. No Python environment is installed or built here.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import stat
import subprocess
import sys
import tempfile
import tomllib
import urllib.request
from dataclasses import dataclass
from http.client import HTTPException
from pathlib import Path

from packaging.markers import Marker
from packaging.tags import compatible_tags, cpython_tags
from packaging.utils import canonicalize_name, parse_wheel_filename

ENGINE = Path(__file__).resolve().parents[1] / "engine"
sys.path.insert(0, str(ENGINE / "src"))
from loci_engine import compute_bundle as bundle  # noqa: E402

PYTHONS = ("3.11", "3.12", "3.13")
GLIBCS = ("2.28", "2.34")
PYPI_WHEEL = re.compile(
    r"https://files\.pythonhosted\.org/packages/[0-9a-f]{2}/[0-9a-f]{2}/[0-9a-f]{60}/"
    r"([A-Za-z0-9][A-Za-z0-9._-]+\.whl)"
)


@dataclass(frozen=True)
class LockedWheel:
    url: str
    record: dict


def export_core() -> list[dict]:
    # uv resolves the lock's optional dependency edges (e.g. pyjwt[crypto])
    # and propagates their platform markers. Never refresh, install or fetch.
    result = subprocess.run(
        [
            "uv",
            "export",
            "--offline",
            "--locked",
            "--no-build",
            "--no-python-downloads",
            "--no-config",
            "--no-default-groups",
            "--no-emit-project",
            "--no-header",
            "--format",
            "pylock.toml",
        ],
        cwd=ENGINE,
        check=True,
        capture_output=True,
        text=True,
        env={k: v for k, v in os.environ.items() if not k.startswith("UV_")},
    )
    return tomllib.loads(result.stdout)["packages"]


def _tag_order(python: str, glibc: str) -> dict:
    # Supply all tag inputs explicitly, including ABI, even on a different host.
    version = (3, int(python.split(".")[1]))
    cp = f"cp3{version[1]}"
    legacy = {17: 2014, 12: 2010, 5: 1}
    platforms = []
    for minor in range(int(glibc.split(".")[1]), 4, -1):
        platforms.append(f"manylinux_2_{minor}_x86_64")
        if minor in legacy:
            platforms.append(f"manylinux{legacy[minor]}_x86_64")
    tags = [
        *cpython_tags(version, abis=[cp], platforms=platforms),
        *compatible_tags(version, interpreter=cp, platforms=platforms),
    ]
    return {tag: rank for rank, tag in enumerate(tags)}


def select_wheels(packages: list[dict], python: str, glibc: str) -> list[LockedWheel]:
    if python not in PYTHONS or glibc not in GLIBCS:
        raise ValueError("Unknown build target")
    environment = {
        "implementation_name": "cpython",
        "implementation_version": python + ".0",
        "os_name": "posix",
        "platform_machine": "x86_64",
        "platform_python_implementation": "CPython",
        "platform_system": "Linux",
        "platform_release": "",
        "platform_version": "",
        "sys_platform": "linux",
        "python_version": python,
        "python_full_version": python + ".0",
    }
    order = _tag_order(python, glibc)
    selected = {}
    for package in packages:
        if "marker" in package and not Marker(package["marker"]).evaluate(environment):
            continue
        project = canonicalize_name(package["name"])
        if project in selected or package.get("index") != "https://pypi.org/simple":
            raise ValueError("Duplicate project or unsupported package index.")
        choices = {}
        for wheel in package.get("wheels", []):
            match = PYPI_WHEEL.fullmatch(wheel["url"])
            if not match:
                raise ValueError("Expected a locked PyPI wheel URL.")
            name = match[1]
            dist, version, _, tags = parse_wheel_filename(name)
            if dist != project or str(version) != package["version"]:
                raise ValueError("Wheel does not match the locked distribution.")
            ranks = [order[tag] for tag in tags if tag in order]
            if ranks:
                size, digest = wheel["size"], wheel["hashes"]["sha256"]
                if (
                    type(size) is not int
                    or not 0 < size <= bundle.MAX_WHEEL_BYTES
                    or not re.fullmatch("[a-f0-9]{64}", digest)
                ):
                    raise ValueError("Invalid locked wheel size or hash.")
                record = {"name": name, "size": size, "sha256": digest}
                choices[min(ranks), name] = LockedWheel(wheel["url"], record)
        if not choices:
            raise ValueError(f"No compatible locked wheel for {project}.")
        selected[project] = choices[min(choices)]
    return sorted(selected.values(), key=lambda wheel: wheel.record["name"])


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        raise bundle.BundleError("PyPI download unexpectedly redirected.")


TORCH_URLS = {
    f"torch-2.13.0+{build}-cp313-cp313-manylinux_2_28_x86_64.whl": f"https://download-r2.pytorch.org/whl/{build}/torch-2.13.0%2B{build}-cp313-cp313-manylinux_2_28_x86_64.whl"
    for build in bundle.TRAINING_PINS
}


def training_wheels(training: str, python: str, glibc: str) -> list[LockedWheel]:
    if training not in bundle.TRAINING_PINS or (python, glibc) != ("3.13", "2.34"):
        raise bundle.BundleError(
            "Training workers require Linux x86-64, CPython 3.13 and glibc 2.34 or newer."
        )
    path = (
        Path(__file__).with_name("locks") / "compute-training-cp313-linux-x86_64.json"
    )
    records = []
    for entry in json.loads(path.read_bytes()):
        if entry["profile"] not in ("both", training):
            continue
        name, url = entry["name"], entry["url"]
        match = PYPI_WHEEL.fullmatch(url)
        if not ((match and match[1] == name) or TORCH_URLS.get(name) == url):
            raise bundle.BundleError("Unexpected training wheel origin.")
        records.append(
            LockedWheel(url, {k: entry[k] for k in ("name", "sha256", "size")})
        )
    return records


def _download(url: str):
    if not PYPI_WHEEL.fullmatch(url) and url not in TORCH_URLS.values():
        raise bundle.BundleError("Unexpected wheel download URL.")
    return urllib.request.build_opener(_NoRedirect()).open(url, timeout=60)


def _copy(stream, target: Path, limit: int) -> dict:
    digest = hashlib.sha256()
    size = 0
    with target.open("xb") as dest:
        while block := stream.read(1 << 20):
            size += len(block)
            if size > limit:
                raise bundle.BundleError("Wheel exceeds its expected size.")
            digest.update(block)
            dest.write(block)
    return {"name": target.name, "size": size, "sha256": digest.hexdigest()}


def build(
    engine_wheel: Path,
    output: Path,
    python: str,
    glibc: str,
    *,
    wheelhouse: Path | None,
    download: bool,
    training: str | None = None,
) -> str:
    if download == (wheelhouse is not None):
        raise bundle.BundleError("Choose exactly one source for dependencies.")
    if wheelhouse is not None and not stat.S_ISDIR(wheelhouse.lstat().st_mode):
        raise bundle.BundleError("Expected a plain wheelhouse directory.")
    if engine_wheel.name != bundle.ENGINE_WHEEL:
        raise bundle.BundleError(f"Expected {bundle.ENGINE_WHEEL}.")
    if os.path.lexists(output):
        raise bundle.BundleError("Output directory already exists.")
    wheels = select_wheels(export_core(), python, glibc)
    if training is not None:
        wheels += training_wheels(training, python, glibc)
        pin = bundle.TRAINING_PINS[training]
    else:
        pin = bundle.DEPENDENCY_PINS[python, glibc]
    records = [w.record for w in wheels]
    if bundle.dependency_pin(records) != pin:
        raise bundle.BundleError("Lock and reviewed dependency pin disagree.")
    with tempfile.TemporaryDirectory(dir=output.parent) as tmp:
        stage = Path(tmp)
        with bundle.open_plain(engine_wheel, bundle.MAX_ENGINE_BYTES) as stream:
            records.append(
                _copy(stream, stage / engine_wheel.name, bundle.MAX_ENGINE_BYTES)
            )
        for wheel in wheels:
            name, size = wheel.record["name"], wheel.record["size"]
            source = (
                _download(wheel.url)
                if download
                else bundle.open_plain(wheelhouse / name, size)
            )
            with source as stream:
                if _copy(stream, stage / name, size) != wheel.record:
                    raise bundle.BundleError(
                        f"Locked size or SHA-256 mismatch for {name}."
                    )
        manifest = {
            "schema": bundle.SCHEMA,
            "python": python,
            "arch": "x86_64",
            "glibc": glibc,
            "engine_version": bundle.ENGINE_VERSION,
            "wheels": sorted(records, key=lambda record: record["name"]),
        }
        if training is not None:
            manifest.update(schema=bundle.TRAINING_SCHEMA, training=training)
        raw = (json.dumps(manifest, sort_keys=True, indent=2) + "\n").encode("utf-8")
        (stage / "manifest.json").write_bytes(raw)
        digest = hashlib.sha256(raw).hexdigest()
        bundle.read_bundle(stage, digest)
        stage.rename(output)
    return digest


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument(
        "--wheelhouse", type=Path, help="Local directory of original wheels"
    )
    source.add_argument(
        "--download",
        action="store_true",
        help="Fetch locked PyPI wheels and, for training, the selected PyTorch build",
    )
    source.add_argument(
        "--print-pins", action="store_true", help="Print pins for review only"
    )
    parser.add_argument("--engine-wheel", type=Path)
    parser.add_argument(
        "--output", type=Path, help="New directory with an existing parent"
    )
    parser.add_argument("--python", choices=PYTHONS, default="3.13")
    parser.add_argument("--glibc", choices=GLIBCS, default="2.34")
    parser.add_argument(
        "--training",
        choices=tuple(bundle.TRAINING_PINS),
        help="Include the locked CPU or CUDA 12.6 cell training runtime (CPython 3.13, glibc 2.34)",
    )
    args = parser.parse_args(argv)
    try:
        if args.print_pins:
            packages = export_core()
            if args.training:
                build_wheels = select_wheels(
                    packages, args.python, args.glibc
                ) + training_wheels(args.training, args.python, args.glibc)
                print(bundle.dependency_pin([w.record for w in build_wheels]))
                return 0
            print("DEPENDENCY_PINS = {")
            for python in PYTHONS:
                for glibc in GLIBCS:
                    selected = select_wheels(packages, python, glibc)
                    pin = bundle.dependency_pin([w.record for w in selected])
                    print(f'    ("{python}", "{glibc}"): "{pin}",')
            print("}")
        else:
            if args.engine_wheel is None or args.output is None:
                parser.error(
                    "--engine-wheel and --output are required to build a bundle"
                )
            print(
                build(
                    args.engine_wheel,
                    args.output,
                    args.python,
                    args.glibc,
                    wheelhouse=args.wheelhouse,
                    download=args.download,
                    training=args.training,
                )
            )
    except bundle.BundleError as error:
        parser.error(str(error))
    except subprocess.CalledProcessError:
        parser.error(
            "Offline uv export failed. Check the project lock and Python environment."
        )
    except (OSError, HTTPException, KeyError, ValueError, TypeError):
        parser.error("Unable to read the lock, acquire wheels or write the bundle.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
