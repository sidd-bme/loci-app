"""Offline trust boundary for the separately provisioned Apple silicon Spotiflow runtime."""

import os
import sys
from pathlib import Path

from .tapenade_runtime import BASE_SHA256, PYTHON_SHA256, file_digest, tree_digest

# Generated from a fresh --only-binary :all: --require-hashes installation of
# scripts/optional/spotiflow-macos-arm64.txt using the approved base interpreter.
SITE_SHA256 = "d756ebb96003f98fab9d88b92de58a3b72a980e5fa80f2d0e1f860d43393f279"
# Unmodified 20260414 python-build-standalone install_only_stripped archive.
# The original manual installation used uv's prefix-specific relocation.
PUBLISHER_BASE_SHA256 = "8d8211de37433daffa637655378d5602504a207e02ecc64dc07968ee53ecd292"
APPROVED_BASES = (BASE_SHA256, PUBLISHER_BASE_SHA256)
RUNTIME_VERSIONS = {
    "python": "3.12.13",
    "spotiflow": "0.6.5",
    "torch": "2.13.0",
    "torchvision": "0.28.0",
    "numpy": "2.4.6",
    "scipy": "1.18.1",
    "pandas": "3.1.2",
    "csbdeep": "0.8.2",
    "dask": "2026.11.0",
    "lightning": "2.6.6",
    "tifffile": "2026.8.23",
}


def supported():
    return sys.platform == "darwin" and os.uname().machine == "arm64"


def validate_runtime(directory, check=None):
    """Verify all executable/importable bytes before starting the base CPython."""
    if not supported():
        raise ValueError("The Spotiflow CPU runtime requires Apple silicon macOS.")
    try:
        env = Path(directory).resolve(strict=True)
        python = (env / "bin/python").resolve(strict=True)
        base = python.parent.parent
        lib = base / "lib"
        site = env / "lib/python3.12/site-packages"
        if (
            python.name == "python3.12"
            and python.parent.name == "bin"
            and file_digest(python) == PYTHON_SHA256
            and not any(
                os.path.lexists(p)
                for p in (base / "pyvenv.cfg", base / "bin/pyvenv.cfg", lib / "python312.zip")
            )
            and (lib / "python3.12").resolve(strict=True) == lib / "python3.12"
            and site.resolve(strict=True) == site
            and (observed_base := tree_digest(lib, stdlib=True, cancel_check=check))
            in APPROVED_BASES
            and tree_digest(site, cancel_check=check) == SITE_SHA256
        ):
            return python, site, observed_base
    except InterruptedError:
        raise
    except (OSError, ValueError):
        pass
    raise ValueError("Select the exact hash-locked Spotiflow CPython 3.12.13 CPU environment.")
