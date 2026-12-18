"""Names accepted by the local drive-letter, handle-relative Windows backend."""

import os
import re
from pathlib import PureWindowsPath


def validate_component(name):
    if (
        not isinstance(name, str)
        or not name
        or name.endswith((" ", "."))
        or PureWindowsPath(name).is_reserved()
        or re.search(r'[\x00-\x1f<>:"/\\|?*]', name)
    ):
        raise ValueError("Choose a canonical drive-letter path on a fixed local NTFS volume")


def validate_windows_path(path):
    if not path.is_absolute() or not re.fullmatch(r"[a-zA-Z]:", path.drive):
        raise ValueError("Choose a canonical drive-letter path on a fixed local NTFS volume")
    for name in path.parts[1:]:
        validate_component(name)


def extended_local_path(path):
    """Internal use only. Validate normal names before bypassing MAX_PATH."""
    validate_windows_path(path)
    return path.__class__("\\\\?\\" + str(path))


def local_io_path(path):
    """Use at an I/O call only, never as a saved or user-visible locator.

    Windows counts UTF-16 code units. Directory operations can fail before
    MAX_PATH, and Win32 normalisation is disabled for extended-length names.
    """
    if (
        os.name == "nt"
        and path.is_absolute()
        and re.fullmatch(r"[a-zA-Z]:", path.drive)
        and len(str(path).encode("utf-16-le", "surrogatepass")) >= 2 * 248
    ):
        return extended_local_path(path)
    return path
