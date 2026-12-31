"""Canonical destinations and atomic no-replace publication for native exports."""

import hashlib
import io
import os
import re
import stat
import tempfile
import unicodedata
import zipfile
from contextlib import suppress
from pathlib import Path
from typing import Any

from .export import _fsync_directory, _rename_noreplace
from .research_project import ResearchProject
from .working_result import _sha256_file_stable

_RESERVED_BASENAME = re.compile(r"(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?\Z", re.IGNORECASE)


def validated_json_destination(project: ResearchProject, destination: Any) -> Path:
    return _validated_destination(project, destination, ".json")


def validated_field_destination(destination: Any) -> Path:
    # A molecular field can be inspected without opening a study.
    target = _validated_destination(None, destination, ".json")
    if any(p.suffix.lower() in {".loci-study", ".loci-project"} for p in target.parents):
        raise ValueError("Save the comparison outside the study directory.")
    return target


def validated_csv_destination(project: ResearchProject, destination: Any) -> Path:
    return _validated_destination(project, destination, ".csv")


def _validated_destination(project, destination, suffix):
    if not isinstance(destination, str) or not destination:
        raise ValueError("Choose an absolute export destination path")
    if any(ord(c) < 32 or ord(c) == 127 for c in destination):
        raise ValueError("Export destination contains unsupported control characters")
    raw = Path(destination)
    if not raw.is_absolute():
        raise ValueError("Export destination must be an absolute path")
    basename = raw.name
    if (
        not basename
        or basename != basename.strip()
        or len(basename.encode("utf-8")) > 120
        or basename.startswith(".")
        or basename.endswith(".")
        or any(c in '/\\:<>"|?*' for c in basename)
        or _RESERVED_BASENAME.fullmatch(basename)
        or unicodedata.normalize("NFC", basename) != basename
        or not basename.casefold().endswith(suffix)
        or len(basename) <= len(suffix)
    ):
        raise ValueError(f"Choose a portable {suffix} filename of 1-120 UTF-8 bytes")
    parent = raw.parent
    parent_lstat = parent.lstat()
    if stat.S_ISLNK(parent_lstat.st_mode) or not stat.S_ISDIR(parent_lstat.st_mode):
        raise ValueError("Export destination parent must be a plain directory")
    if parent.resolve(strict=True) != parent:
        raise ValueError("Export destination parent must be canonical without symlinks")
    target = parent / basename
    if project is not None and (target == project.root or target.is_relative_to(project.root)):
        raise ValueError("Export destination must be outside the study folder")
    if target.exists() or target.is_symlink():
        raise ValueError("Export destination already exists; choose a new filename")
    return target


def comparison_zip(files: dict[str, bytes], *, limit: int = 24 * 1024 * 1024) -> bytes:
    """Assemble fixed, engine-authored comparison tables for reproducible export."""
    if sum(len(data) for data in files.values()) > limit:
        raise ValueError("This comparison exceeds the supported export size.")
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w", allowZip64=False) as archive:
        for name, content in files.items():
            # Fixed names, timestamps, permissions, order and no compression.
            info = zipfile.ZipInfo(name)
            info.create_system = 3
            info.external_attr = (stat.S_IFREG | 0o600) << 16
            archive.writestr(info, content)
    if stream.tell() > limit:
        raise ValueError("This comparison exceeds the supported export size.")
    return stream.getvalue()


def publish_json(target: Path, encoded: bytes, *, before_publish=None) -> str:
    return publish_bytes(target, encoded, before_publish=before_publish)


def publish_bytes(target: Path, encoded: bytes, *, before_publish=None) -> str:
    parent = target.parent
    parent_before = parent.lstat()
    parent_identity = (parent_before.st_dev, parent_before.st_ino)
    if stat.S_ISLNK(parent_before.st_mode) or parent.resolve(strict=True) != parent:
        raise ValueError("Export destination parent changed before publication")

    descriptor, temporary = tempfile.mkstemp(prefix=".loci-json-", dir=parent)
    temporary_path = Path(temporary)
    try:
        with os.fdopen(descriptor, "wb") as stream:
            stream.write(encoded)
            stream.flush()
            os.fsync(stream.fileno())
        if before_publish:
            before_publish()
        parent_now = parent.lstat()
        if (
            stat.S_ISLNK(parent_now.st_mode)
            or (parent_now.st_dev, parent_now.st_ino) != parent_identity
            or parent.resolve(strict=True) != parent
        ):
            raise ValueError("Export destination directory changed before publication")
        _rename_noreplace(temporary_path, target)
        _fsync_directory(parent)
    finally:
        with suppress(FileNotFoundError):
            temporary_path.unlink()

    written_sha256, written_size = _sha256_file_stable(target, reject_symlink=True)
    if written_size != len(encoded) or written_sha256 != hashlib.sha256(encoded).hexdigest():
        raise ValueError("Published export failed readback verification")

    return written_sha256
