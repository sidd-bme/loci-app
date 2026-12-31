"""Producer identity for reproducible, saved molecular measurements."""

import platform
import sys
from pathlib import Path

from .file_fingerprint import _sha256_file_stable
from .models import ENGINE_VERSION
from .research_cytassist import digest


def molecular_software(modules):
    if getattr(sys, "frozen", False):
        sha, _ = _sha256_file_stable(Path(sys.executable), reject_symlink=True)
        kind = "frozen-executable-sha256"
    else:
        sha = digest(
            {
                name: _sha256_file_stable(Path(__file__).with_name(name), reject_symlink=True)[0]
                for name in modules
            }
        )
        kind = "source-modules-sha256"
    return dict(
        kind=kind,
        sha256=sha,
        engine_version=ENGINE_VERSION,
        python_version=platform.python_version(),
    )
