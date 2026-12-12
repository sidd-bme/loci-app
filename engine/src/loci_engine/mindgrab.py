"""Local MindGrab skull stripping with the researcher's pinned Apple silicon runtime."""

from __future__ import annotations

import gzip
import hashlib
import io
import math
import os
import platform
import shutil
import stat
import struct
import subprocess
import tarfile
import tempfile
import time
import uuid
from contextlib import ExitStack, suppress
from pathlib import Path

import numpy as np

from .export import _open_directory_beneath, _rename_noreplace
from .file_fingerprint import _sha256_file_stable
from .medical_image import export_medical, inspect_medical, read_medical
from .research_data_export import _capability, _destination, _verify_files
from .research_project import ResearchProject, canonical_json, timestamp

VERSION = "1.1.3"
ARCHIVE_SIZE = 2_812_019
ARCHIVE_SHA256 = "8eaa48ae5db22215dd26fd5a75ede993a5b5f678ee7fa48b07cbf48f3a79a69d"
BINARY_MEMBER = "brainchop-1.1.3-macos-arm64/brainchop-mindgrab"
BINARY_SIZE = 952_272
BINARY_SHA256 = "e089402bc1559235d74df886ee62762ee0a41254fe00fcfbe92c7dc0bf9a163a"
MAX_VOXELS = 32 * 1024**2
MAX_BYTES = 256 * 1024**2
MASK_NAME = "brain-mask.nii.gz"
STRIPPED_NAME = "brain-stripped.nii.gz"


def _host() -> None:
    if platform.system() == "Darwin" and platform.machine() == "arm64":
        version = platform.mac_ver()[0].split(".")
        if tuple(int(v) for v in version[:2]) >= (13, 2):
            return
    raise ValueError("MindGrab 1.1.3 requires Apple silicon and macOS 13.2 or later")


def _runtime(archive: Path, scratch: Path) -> Path:
    if not archive.is_absolute() or archive.resolve(strict=True) != archive:
        raise ValueError("Select the original local MindGrab runtime archive")
    opts = os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK
    with os.fdopen(os.open(archive, opts), "rb") as handle:
        sb = os.fstat(handle.fileno())
        if not stat.S_ISREG(sb.st_mode) or sb.st_size != ARCHIVE_SIZE:
            raise ValueError("MindGrab release archive has the wrong size or file type")
        payload = handle.read(ARCHIVE_SIZE + 1)
    if hashlib.sha256(payload).hexdigest() != ARCHIVE_SHA256:
        raise ValueError("MindGrab release archive fingerprint does not match version 1.1.3")
    # Only these authenticated bytes enter tarfile. Never extract paths from the archive.
    with tarfile.open(fileobj=io.BytesIO(payload), mode="r:gz") as bundle:
        member = bundle.getmember(BINARY_MEMBER)
        if not member.isfile() or member.size != BINARY_SIZE:
            raise ValueError("MindGrab embedded executable is invalid")
        with bundle.extractfile(member) as stream:
            executable_bytes = stream.read(BINARY_SIZE + 1)
    if hashlib.sha256(executable_bytes).hexdigest() != BINARY_SHA256:
        raise ValueError("MindGrab embedded executable fingerprint does not match")
    executable = scratch / "brainchop-mindgrab"
    executable.write_bytes(executable_bytes)
    executable.chmod(0o500)
    return executable


def _source(project: ResearchProject, source_id: str, expected: str) -> dict:
    source = project.source(source_id, verify=True)
    if source["sha256"] != expected:
        raise ValueError("MindGrab source identity differs from the selected image")
    meta = source["metadata"]
    if (
        source.get("source_kind") != "medical"
        or meta.get("format") != "nifti"
        or not isinstance(source.get("private_medical_selection"), str)
        or len(meta["shape"]) != 3
        or min(meta["shape"]) < 2
    ):
        raise ValueError(
            "MindGrab requires a registered single-file 3D structural head MRI in NIfTI format"
        )
    if (
        math.prod(meta["shape"]) > MAX_VOXELS
        or source["size_bytes"] > MAX_BYTES
        or meta["estimated_decoded_bytes"] > MAX_BYTES
    ):
        raise ValueError("MindGrab input exceeds 32 Mi voxels or 256 MiB")
    # The publisher conforms to a centred, anatomically aligned 256³ grid at 1 mm.
    # Include the contribution of every image axis to each physical axis for oblique scans.
    basis = np.asarray(meta["geometry"]["affine"], dtype=np.float64)[:3, :3]
    extent_mm = np.abs(basis) @ np.asarray(meta["shape"][::-1])
    if np.any(extent_mm > 256.001):
        raise ValueError("The MRI field of view extends beyond MindGrab's 256 mm grid")
    return source


def _snapshot(source: dict, scratch: Path):
    original = Path(source["private_medical_selection"])
    if original.resolve(strict=True) != original:
        raise ValueError("The registered MRI must be a plain local file")
    compressed = original.name.lower().endswith(".nii.gz")
    snapshot = scratch / ("registered.nii.gz" if compressed else "registered.nii")
    digest = hashlib.sha256()
    remaining = source["size_bytes"]
    with os.fdopen(os.open(original, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK), "rb") as reader:
        before = os.fstat(reader.fileno())
        if not stat.S_ISREG(before.st_mode) or before.st_size != remaining:
            raise ValueError("The registered MRI changed before inference")
        with snapshot.open("xb") as writer:
            while remaining:
                block = reader.read(min(remaining, 1024**2))
                if not block:
                    raise ValueError("The registered MRI is truncated")
                digest.update(block)
                writer.write(block)
                remaining -= len(block)
        if reader.read(1):
            raise ValueError("The registered MRI changed size")
    opener = gzip.open if compressed else open
    with opener(snapshot, "rb") as data:
        header = data.read(348)
    if (
        len(header) != 348
        or header[344:348] != b"n+1\0"
        or header[123] & 7 != 2
        or header[:4] not in {struct.pack("<i", 348), struct.pack(">i", 348)}
    ):
        raise ValueError("MindGrab requires a single-file NIfTI-1 with millimetre spatial units")
    # The fingerprint covers the encoded file independently of this private snapshot name.
    info = inspect_medical(snapshot)
    metadata = source["metadata"]
    if (
        info.source_identity != "sha256:" + source["sha256"]
        or info.shape != tuple(metadata["shape"])
        or info.dtype != metadata["dtype"]
        or info.estimated_decoded_bytes != metadata["estimated_decoded_bytes"]
        or canonical_json(info.geometry.to_dict()) != canonical_json(metadata["geometry"])
    ):
        raise ValueError(
            "MindGrab MRI fingerprint or spatial grid disagrees with the registered image"
        )
    volume = read_medical(snapshot, expected_identity=info, max_decoded_bytes=MAX_BYTES)
    return volume, digest.hexdigest(), _spatial_fields(header)


def _spatial_fields(header):
    """Read native spatial fields, including the independent qform and sform codes."""
    order = "<" if header[:4] == struct.pack("<i", 348) else ">"
    qcode, scode = struct.unpack_from(order + "2h", header, 252)
    fields = [(76, "4f"), (252, "2h")]  # qfac, XYZ spacing and the two reference-space codes
    if qcode:
        fields.append((256, "6f"))  # quaternion and offset
    if scode:
        fields.append((280, "12f"))  # full sform matrix rows
    return [
        (offset, fmt, struct.unpack_from(order + fmt, header, offset)) for offset, fmt in fields
    ]


def _export_native(path, values, volume, spatial_fields, *, labels=False):
    # Write a fresh header to avoid copying identifiers/extensions. Restore spatial semantics
    # explicitly because the generic medical writer labels its newly constructed forms as scanner.
    uncompressed = path.with_suffix("")
    export_medical(
        uncompressed, values, volume.geometry, labels=labels, max_decoded_bytes=MAX_BYTES
    )
    with uncompressed.open("rb") as reader, path.open("xb") as file:
        header = bytearray(reader.read(348))
        order = "<" if header[:4] == struct.pack("<i", 348) else ">"
        for offset, fmt, field in spatial_fields:
            struct.pack_into(order + fmt, header, offset, *field)
        with gzip.GzipFile(
            filename="", mode="wb", fileobj=file, mtime=0, compresslevel=6
        ) as writer:
            writer.write(header)
            shutil.copyfileobj(reader, writer, 1024**2)
    info = inspect_medical(path)
    if (
        info.shape != values.shape
        or info.dtype != values.dtype.name
        or info.geometry.frame != volume.geometry.frame
        or info.geometry.unit != "mm"
        or not np.allclose(info.geometry.affine, volume.geometry.affine, atol=1e-5, rtol=1e-7)
    ):
        raise ValueError("MindGrab export did not preserve the native NIfTI spatial reference")


def _predict(executable: Path, scratch: Path, image: Path, *, check=None) -> Path:
    output = scratch / "prediction.nii.gz"
    command = [
        str(executable),
        "-cpu",
        "2",
        "--no-turbo",
        "--mask",
        str(output),
        "-o",
        str(scratch / "upstream-stripped.nii.gz"),
        str(image),
    ]
    deadline = time.monotonic() + 600
    try:
        process = subprocess.Popen(
            command,
            cwd=scratch,
            env={"PATH": "/usr/bin:/bin", "LC_ALL": "C", "TMPDIR": str(scratch)},
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )
    except OSError:
        raise ValueError("The verified MindGrab process could not start") from None
    try:
        while True:
            if check is not None:
                check()
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                raise ValueError("MindGrab exceeded its ten-minute CPU limit")
            try:
                code = process.wait(timeout=min(0.25, remaining))
                break
            except subprocess.TimeoutExpired:
                continue
        if code != 0:
            raise ValueError("The verified MindGrab process could not complete inference")
    finally:
        if process.poll() is None:
            process.kill()
            process.wait()
    return output


def _mask(path: Path, volume):
    info = inspect_medical(path)
    if (
        info.format != "nifti"
        or info.dtype != "uint8"
        or info.shape != volume.array.shape
        or info.encoded_bytes > MAX_BYTES
        or info.geometry.frame != "LPS"
        or info.geometry.unit != "mm"
        or not np.allclose(info.geometry.affine, volume.geometry.affine, atol=1e-5, rtol=1e-7)
    ):
        raise ValueError("MindGrab mask geometry or dtype differs from the registered MRI")
    data = read_medical(path, expected_identity=info, max_decoded_bytes=MAX_BYTES).array
    if np.max(data) > 1:
        raise ValueError("MindGrab must produce a binary brain mask with voxel values 0 and 1")
    return data


def _publish(target, parent_fd, outputs, records, verify_source):
    """Copy only the fixed artifacts and publish all three with an exclusive directory rename."""
    stage = ".loci-mindgrab-" + uuid.uuid4().hex
    os.mkdir(stage, 0o700, dir_fd=parent_fd)
    stage_fd = os.open(stage, os.O_DIRECTORY | os.O_NOFOLLOW, dir_fd=parent_fd)
    published = False
    try:
        for filename in records:
            with (outputs / filename).open("rb") as reader:
                flags = os.O_CREAT | os.O_EXCL | os.O_WRONLY | os.O_NOFOLLOW
                with os.fdopen(os.open(filename, flags, 0o600, dir_fd=stage_fd), "wb") as writer:
                    shutil.copyfileobj(reader, writer, 1024**2)
                    writer.flush()
                    os.fsync(writer.fileno())
        _verify_files(stage_fd, records)
        os.fsync(stage_fd)
        verify_source()
        if (
            target.parent.resolve(strict=True) != target.parent
            or not os.path.samestat(os.fstat(parent_fd), target.parent.lstat())
            or not os.path.samestat(
                os.fstat(stage_fd), os.stat(stage, dir_fd=parent_fd, follow_symlinks=False)
            )
        ):
            raise ValueError("MindGrab export destination changed before publication")
        _rename_noreplace(stage, target.name, src_dir_fd=parent_fd, dst_dir_fd=parent_fd)
        published = True
        os.fsync(parent_fd)
    finally:
        if not published:
            for name in records:
                with suppress(FileNotFoundError):
                    os.unlink(name, dir_fd=stage_fd)
            with suppress(FileNotFoundError):
                if os.path.samestat(
                    os.fstat(stage_fd), os.stat(stage, dir_fd=parent_fd, follow_symlinks=False)
                ):
                    os.rmdir(stage, dir_fd=parent_fd)
        os.close(stage_fd)


def _predict_native(source, runtime_archive, scratch, *, check=None):
    executable = _runtime(Path(runtime_archive), scratch)
    volume, raw_sha256, spatial_fields = _snapshot(source, scratch)
    # A newly written, canonical header supplies only verified image geometry to the runtime.
    input_image = scratch / "input.nii"
    export_medical(input_image, volume.array, volume.geometry, max_decoded_bytes=MAX_BYTES)
    if check is not None:
        check()
    output = _predict(executable, scratch, input_image, **({"check": check} if check else {}))
    mask = _mask(output, volume)
    return volume, mask, raw_sha256, spatial_fields


def preview_source(project, request):
    if (
        set(request)
        != {"project_id", "source_id", "source_sha256", "confirmed_structural_head_mri"}
        or request["confirmed_structural_head_mri"] is not True
        or project.meta["project_id"] != request["project_id"]
    ):
        raise ValueError("Confirm the structural MRI in this study")
    _host()
    return _source(project, request["source_id"], request["source_sha256"])


def preview(workbench, request, archive, check):
    from .render import _display_float, _preview_rgb, png_data_url, render_overlay_rgb

    source = preview_source(workbench.project, request)
    with tempfile.TemporaryDirectory(prefix="loci-mindgrab-preview-") as scratch:
        volume, mask, raw_hash, _ = _predict_native(source, archive, Path(scratch), check=check)
        preview_source(workbench.project, request)
        check()
        z = mask.shape[0] // 2
        raw = _display_float(volume.array[z])
        binary = mask[z].astype(np.uint32)
        return {
            "request": request,
            "source_z": z,
            "geometry": volume.geometry.to_dict(),
            "receipt": {
                "model": "MindGrab",
                "version": VERSION,
                "archive_sha256": ARCHIVE_SHA256,
                "executable_sha256": BINARY_SHA256,
                "raw_sha256": raw_hash,
                "mask_pixels_sha256": hashlib.sha256(np.ascontiguousarray(mask)).hexdigest(),
                "shape_zyx": list(mask.shape),
                "brain_voxels": int(np.count_nonzero(mask)),
            },
            "raw": png_data_url(_preview_rgb(raw, max_edge=512)),
            "predicted": png_data_url(render_overlay_rgb(raw, binary, max_edge=512)),
        }


def _extract(project, source_id, source_sha256, runtime_archive, destination):
    _host()
    _capability()
    target = _destination(project, destination)
    source = _source(project, source_id, source_sha256)
    with ExitStack() as stack:
        root_fd = os.open("/", os.O_DIRECTORY)
        stack.callback(os.close, root_fd)
        parent_fd = _open_directory_beneath(root_fd, target.parent.parts[1:])
        stack.callback(os.close, parent_fd)
        scratch = Path(stack.enter_context(tempfile.TemporaryDirectory(prefix="loci-mindgrab-")))
        volume, mask, raw_sha256, spatial_fields = _predict_native(source, runtime_archive, scratch)
        _export_native(scratch / MASK_NAME, mask, volume, spatial_fields, labels=True)
        # Use the original native samples. Backend resampling is only used for the predicted mask.
        stripped = np.where(mask, volume.array, np.zeros((), dtype=volume.array.dtype))
        _export_native(scratch / STRIPPED_NAME, stripped, volume, spatial_fields)
        records = {}
        for filename in (MASK_NAME, STRIPPED_NAME):
            digest, size = _sha256_file_stable(scratch / filename, reject_symlink=True)
            records[filename] = {"sha256": digest, "size_bytes": size}
        count = int(np.count_nonzero(mask))
        voxel_mm3 = abs(float(np.linalg.det(np.asarray(volume.geometry.affine)[:3, :3])))
        receipt = {
            "model": "MindGrab",
            "version": VERSION,
            "source_id": source_id,
            "source_sha256": source_sha256,
            "mask_sha256": records[MASK_NAME]["sha256"],
            "stripped_sha256": records[STRIPPED_NAME]["sha256"],
            "brain_voxels": count,
            "voxel_count": mask.size,
            "volume_mm3": count * voxel_mm3,
            "shape_zyx": list(mask.shape),
        }
        provenance = {
            "schema": "loci.mindgrab-extraction/v1",
            **receipt,
            "created_at": timestamp(),
            "project_id": project.meta["project_id"],
            "source_file_sha256": raw_sha256,
            "source_identity_kind": source["identity_kind"],
            "source_dtype": str(volume.array.dtype),
            "nifti_reference": "native qform and sform reference codes and transforms preserved",
            "geometry": volume.geometry.to_dict(),
            "voxel_volume_mm3": voxel_mm3,
            "medical_reader": volume.runtime_identity,
            "runtime": {
                "archive_sha256": ARCHIVE_SHA256,
                "executable_sha256": BINARY_SHA256,
                "upstream": "neuroneural/brainchop-core",
                "tag": "v" + VERSION,
                "member": BINARY_MEMBER,
                "platform": "macos-arm64",
                "backend": "cpu",
                "threads": 2,
                "turbo": False,
                "border_mm": 0,
            },
            "foreground": "predicted brain mask, 1 inside and 0 outside",
            "stripped_values": "original decoded MRI signal inside mask, zero outside",
            "files": dict(records),
        }
        contents = (canonical_json(provenance) + "\n").encode("utf-8")
        (scratch / "provenance.json").write_bytes(contents)
        records["provenance.json"] = {
            "sha256": hashlib.sha256(contents).hexdigest(),
            "size_bytes": len(contents),
        }
        _publish(
            target, parent_fd, scratch, records, lambda: _source(project, source_id, source_sha256)
        )
        return receipt


def extract(
    project: ResearchProject,
    source_id: str,
    source_sha256: str,
    runtime_archive: str,
    destination: str,
) -> dict:
    """Run the fixed model on a registered MRI and export a new, source-bound NIfTI pair."""
    try:
        return _extract(project, source_id, source_sha256, runtime_archive, destination)
    except OSError:
        raise ValueError(
            "MindGrab could not read the selected files or publish a new output folder"
        ) from None
