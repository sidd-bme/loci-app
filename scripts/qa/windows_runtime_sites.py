"""Reproduce isolated Windows installations. Never import an unreviewed site."""

import argparse
import hashlib
import json
import os
import shutil
import tempfile
import time
from pathlib import Path

from loci_engine import runtime_provision_assets as assets
from loci_engine import runtime_windows as runtime
from loci_engine import runtime_windows_archives as archives
from loci_engine.windows_paths import extended_local_path


def _measure(root, cache, name, label, check):
    here = Path(tempfile.mkdtemp(dir=root, prefix=label))
    created = here.lstat()
    env = here / "env"
    started = time.monotonic()
    try:
        runtime.build_site(name, cache, env, check, diagnostic=print)
        digest = runtime.inspect_environment(env, check, cuda=name == "cuda")
        print(name, label, digest, round(time.monotonic() - started, 2), "s", flush=True)
        return here, digest, created
    except BaseException:
        _discard(here, created)
        raise


def _discard(here, created):
    if not os.path.samestat(here.lstat(), created):
        raise ValueError("Runtime qualification directory changed.")
    shutil.rmtree(extended_local_path(here))


def _download(cache, asset, check):
    for attempt in range(3):
        try:
            assets.acquire(asset, cache, check, lambda count: None)
            return
        except OSError:
            if attempt == 2:
                raise
            check()


def qualify(root, name, *, download):
    from loci_engine.windows_files import managed_directory, rename, reopen_owned_directory

    raw, packages = runtime.manifest(name)
    cache = root / "wheels"
    start = time.monotonic()

    def check():
        if time.monotonic() - start > 1800:
            raise TimeoutError("Windows site qualification exceeded 30 minutes")

    if shutil.disk_usage(root).free < runtime.PROFILES[name].required_free_bytes * 2:
        raise ValueError("Insufficient free space for two copies of the selected runtime.")
    if (root / name).exists():
        raise FileExistsError("Select a fresh profile destination.")
    with managed_directory(cache, create=True):
        for index, package in enumerate(packages):
            if index % 10 == 0:
                print(name, index, "of", len(packages), package.name, flush=True)
            if download:
                _download(cache, package, check)
            elif not assets._verified(cache / package.name, package, check):
                raise ValueError(f"Missing or invalid locked asset {package.name}.")
        first, a, created = _measure(root, cache, name, "one-", check)
        published = False
        try:
            second, b, repeated = _measure(root, cache, name, "two with spaces β-", check)
            try:
                if a != b:
                    raise ValueError(f"{name} site digest changed between installations.")
                if name in runtime.SITE_DIGESTS and a != runtime.SITE_DIGESTS[name]:
                    raise ValueError(f"{name} does not match the checked-in Windows site digest.")
            finally:
                _discard(second, repeated)
            receipt = {
                "schema": "loci.windows-runtime-reproduction/v1",
                "profile": name,
                "site_sha256": a,
                "repeat_sha256": b,
                "base_sha256": archives.BASE_SHA256,
                "python_sha256": archives.PYTHON_SHA256,
                "uv_sha256": archives.UV_BINARY_SHA256,
                "lock_sha256": hashlib.sha256(raw).hexdigest(),
                "wheels": len(packages) - 2,
                "download_bytes": sum(p.size for p in packages),
            }
            with managed_directory(root) as parent:
                fd = reopen_owned_directory(parent.fd, first.name, created)
                try:
                    with (first / "receipt.json").open("x", encoding="utf-8") as stream:
                        json.dump(receipt, stream, indent=2)
                        stream.flush()
                        os.fsync(stream.fileno())
                    parent.verify()
                    rename(fd, name)
                    published = True
                    if not os.path.samestat((root / name).lstat(), os.fstat(fd)):
                        raise ValueError("Relocated runtime directory changed.")
                finally:
                    os.close(fd)
        finally:
            if not published:
                _discard(first, created)
        if runtime.inspect_environment(root / name / "env", check, cuda=name == "cuda") != a:
            raise ValueError("Relocated site drifted.")
        return receipt


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", required=True, type=Path, help="Absolute private QA folder")
    parser.add_argument("--download", action="store_true", help="Fetch only missing pinned files")
    parser.add_argument("--profile", action="append", choices=runtime.PROFILES)
    args = parser.parse_args()
    if not runtime.supported():
        parser.error("Run with Windows x64 CPython 3.12.")
    from loci_engine.windows_files import managed_directory

    with managed_directory(args.root, create=True):
        for name in args.profile or ("plantseg", "spotiflow", "stardist"):
            print(json.dumps(qualify(args.root, name, download=args.download)), flush=True)


if __name__ == "__main__":
    main()
