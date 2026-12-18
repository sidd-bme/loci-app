"""Local opt-in RAM allowances. Historical records are independent of this host."""

from __future__ import annotations

import os
import sys

GIB = 1 << 30
STANDARD_WORKING_BYTES = 8 * GIB
MAX_LOCAL_WORKING_BYTES = 1 << 40


def installed_memory() -> int | None:
    try:
        if sys.platform == "win32":
            from .compute_resources import windows_physical_memory

            return windows_physical_memory()[0]
        if sys.platform == "darwin":
            pages = os.sysconf("SC_PHYS_PAGES")
            page_size = os.sysconf("SC_PAGE_SIZE")
            if pages > 0 and page_size > 0:
                return pages * page_size
    except (AttributeError, OSError, ValueError, OverflowError):
        pass
    return None


def local_allowance_limit() -> int:
    """Keep 10% or 2 GiB for other processes when extending the legacy ceiling."""
    installed = installed_memory()
    if not installed or installed <= 0:
        return STANDARD_WORKING_BYTES
    usable = min(installed - 2 * GIB, installed * 9 // 10)
    return min(MAX_LOCAL_WORKING_BYTES, max(STANDARD_WORKING_BYTES, usable // GIB * GIB))


def require_local_allowance(working_bytes: int) -> None:
    """Only for new local executions. Free RAM varies and remains advisory."""
    if type(working_bytes) is not int or not 0 < working_bytes <= MAX_LOCAL_WORKING_BYTES:
        raise ValueError("Invalid local working memory allowance")
    if working_bytes > STANDARD_WORKING_BYTES:
        limit = local_allowance_limit()
        if working_bytes > limit:
            raise ValueError(
                f"Choose a local memory allowance up to {limit // GIB} GiB on this computer."
            )
