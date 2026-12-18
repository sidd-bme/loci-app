"""Preload publisher bytes into a new QA profile. Never register or run a runtime."""

from __future__ import annotations

import argparse
import json
import os
import shutil
import sys
from pathlib import Path


def seed(cache: Path, home: Path, name: str) -> dict:
    from loci_engine import runtime_windows
    from loci_engine.windows_files import (
        directory,
        managed_directory,
        open_regular,
        staged_file,
    )

    if not runtime_windows.supported():
        raise RuntimeError("Use the Windows x64 engine qualification interpreter")
    _, locked = runtime_windows.manifest(name)
    root = home / f"{name}-provision-v1"
    copied = 0
    with directory(cache) as source, managed_directory(home, create=True) as parent:
        if os.path.lexists(root):
            raise FileExistsError("Use a fresh, isolated model home")
        with managed_directory(root / "downloads", create=True) as downloads:
            for asset in locked:
                with (
                    os.fdopen(open_regular(source.fd, asset.name), "rb") as inp,
                    staged_file(
                        downloads.fd,
                        asset.name,
                        expected=(asset.size, asset.sha256),
                        check=downloads.verify,
                    ) as fd,
                    os.fdopen(fd, "wb", closefd=False) as out,
                ):
                    if os.fstat(inp.fileno()).st_size != asset.size:
                        raise ValueError("Unexpected publisher file size")
                    shutil.copyfileobj(inp, out, length=1024**2)
                    copied += out.tell()
            parent.verify()
            source.verify()
    return {"profile": name, "files": len(locked), "bytes": copied}


if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / "engine" / "src"))
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("profile", choices=("cuda", "spotiflow", "stardist", "plantseg"))
    parser.add_argument("cache", type=Path)
    parser.add_argument("home", type=Path)
    args = parser.parse_args()
    print(json.dumps(seed(args.cache, args.home, args.profile)))
