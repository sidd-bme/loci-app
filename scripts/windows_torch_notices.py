"""Shorten only the frozen copy of Torch's nested third-party notices.

NuGet, PowerShell ZIP and the destination profile can each add different path
prefixes. Preserve the upstream filenames and hashes in a readable index and
keep every document individually accessible with a short relative filename.
"""

from __future__ import annotations

import hashlib
import json
import os
import stat
from pathlib import Path


def _file_hash(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def _ordinary(path: Path):
    info = path.lstat()
    if stat.S_ISLNK(info.st_mode) or (
        getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    ):
        raise ValueError("Unexpected link in frozen notices")
    return info


def shorten_notices(bundle: Path) -> None:
    internal = bundle / "_internal"
    for folder in (bundle, internal):
        if not stat.S_ISDIR(_ordinary(folder).st_mode):
            raise ValueError("Expected a frozen Windows worker")
    (metadata,) = internal.glob("torch-*.dist-info")
    source = metadata / "licenses" / "third_party"
    for folder in (metadata, source.parent, source):
        if not stat.S_ISDIR(_ordinary(folder).st_mode):
            raise ValueError("Expected the Torch distribution licence tree")

    files = []
    folders = []

    def inventory(root):
        for path in sorted(root.iterdir()):
            info = _ordinary(path)
            if stat.S_ISDIR(info.st_mode):
                inventory(path)
                folders.append(path)
            elif stat.S_ISREG(info.st_mode) and info.st_nlink == 1:
                files.append(path)
            else:
                raise ValueError("Unexpected entry in frozen notices")

    inventory(source)
    if not files or (source / "index.json").exists():
        raise ValueError("Expected newly collected third-party notices")
    records = [
        {
            "source": path.relative_to(metadata).as_posix(),
            "file": f"{index:04d}.txt",
            "sha256": _file_hash(path),
        }
        for index, path in enumerate(files, start=1)
    ]
    if any((source / record["file"]).exists() for record in records):
        raise ValueError("Ambiguous Torch notice filename")
    for path, record in zip(files, records, strict=True):
        target = source / record["file"]
        path.rename(target)
        if _file_hash(target) != record["sha256"]:
            raise ValueError("A frozen Torch notice changed")
    for directory in folders:
        directory.rmdir()  # Fails rather than discarding unaccounted files.
    with (source / "index.json").open("x", encoding="utf-8", newline="\n") as stream:
        json.dump(records, stream, indent=2, ensure_ascii=False)
        stream.write("\n")
    print(f"Verified {len(records)} original Torch third-party notices.")


if __name__ == "__main__":
    if os.name != "nt":
        raise SystemExit("This step belongs to the Windows worker build.")
    built = Path(__file__).resolve().parents[1] / "engine" / "dist" / "loci-engine"
    if not (built / "loci-engine.exe").is_file():
        raise SystemExit("Build the Windows worker first.")
    shorten_notices(Path("\\\\?\\" + str(built)))
