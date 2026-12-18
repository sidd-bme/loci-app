"""Use a native alternative only when Windows denies symlink creation (1314)."""

import os
from pathlib import Path


def file_link(link: Path, target: Path) -> str:
    try:
        link.symlink_to(target)
        return "symlink"
    except OSError as exc:
        if os.name != "nt" or exc.winerror != 1314:
            raise
    link.hardlink_to(target)
    assert link.samefile(target) and target.stat().st_nlink == 2
    return "hardlink"


def directory_link(link: Path, target: Path) -> str:
    try:
        link.symlink_to(target, target_is_directory=True)
        return "symlink"
    except OSError as exc:
        if os.name != "nt" or exc.winerror != 1314:
            raise
    import _winapi

    _winapi.CreateJunction(str(target), str(link))
    assert link.is_junction() and link.samefile(target)
    return "junction"
