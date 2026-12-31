"""Trusted, exact native-grid adoption of external scalar TIFF labels.

Only this trusted picker/CLI boundary accepts a path. Durable requests contain an
opaque private grant identity; adopted revisions depend only on canonical arrays.
"""

from __future__ import annotations

import copy
import hashlib
import math
import os
import re
import stat
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import TYPE_CHECKING, Any

import numpy as np
import tifffile

from .native_image import (
    NativeImageSession,
    NativeSelection,
    _ome_details,
    _read_tiff_segments,
    _tiff_actual_page,
)
from .quantitative import MAX_OBJECTS, exact_keys, integer, measure_objects
from .research_project import (
    MAX_ARTIFACT_BYTES,
    SHA_PATTERN,
    canonical_json,
    checked_id,
    checked_text,
)
from .working_result import _sha256_file_stable

if TYPE_CHECKING:
    from .workbench import Workbench

PROFILE = "scalar-native-yx/v1"
ALIGNMENT = "same-native-yx-grid"
VOLUME_PROFILE = "scalar-native-zyx/v1"
VOLUME_ALIGNMENT = "same-native-zyx-grid"
REQUEST_KEYS = {"source_id", "source_sha256", "grant_id", "alignment", "producer"}
_PRODUCER_KEYS = {"name", "version", "model", "mode", "checkpoint", "checkpoint_digest"}
_DIGEST_PATTERN = re.compile(r"^(?:(?:sha256):[a-f0-9]{64}|(?:xxh128):[a-f0-9]{32}|[a-f0-9]{64})$")
_WINDOWS_DRIVE_PREFIX = re.compile(r"^[A-Za-z]:")


def _digest(value: Any) -> str:
    return hashlib.sha256(canonical_json(value).encode()).hexdigest()


def _identity(path: Path) -> list[int]:
    # Reject links in every component, including a directory selected via a link.
    if not path.is_absolute() or any(
        p.is_symlink() or (os.name == "nt" and p.is_junction()) for p in (path, *path.parents)
    ):
        raise ValueError("Label input must be an absolute plain file without symlinks")
    info = path.lstat()
    if not stat.S_ISREG(info.st_mode):
        raise ValueError("Label input must be a regular file")
    return [info.st_dev, info.st_ino, info.st_size, info.st_mtime_ns, info.st_ctime_ns]


def _verify_input_identity(path: Path, record: dict[str, Any]) -> None:
    before = _identity(path)
    digest, size = _sha256_file_stable(path, reject_symlink=True)
    if (
        before != record["private_file_identity"]
        or _identity(path) != before
        or digest != record["file_sha256"]
        or size != record["file_size_bytes"]
    ):
        raise ValueError("External label input changed during identity verification")


def _source_binding(
    workbench: Workbench,
    source_id: str,
    source_sha256: str,
    selection: Any,
    *,
    require_original: bool = False,
) -> dict[str, Any]:
    if not isinstance(source_sha256, str) or not SHA_PATTERN.fullmatch(source_sha256):
        raise ValueError("Import source fingerprint must be a 64-character SHA-256 hex digest")
    source = workbench.project.source(checked_id(source_id), verify=True)
    if source["sha256"] != source_sha256:
        raise ValueError("Import source fingerprint differs from the captured source")
    if source.get("source_kind") != "native":
        raise ValueError("Label import requires a scalar native image source")
    if require_original and source.get("derivation") is not None:
        raise ValueError(
            "μSAM handoff requires an original native scalar source, not a derived source"
        )
    if not isinstance(selection, dict) or not {"t", "c", "z", "level"} <= selection.keys():
        raise ValueError("Label import requires explicit T/C/Z and native level zero")
    session = workbench._session(source_id)
    session.verify_strict()
    metadata = session.metadata
    if (
        metadata.dimensions.s != 1
        or metadata.sample_semantics != "none"
        or metadata.palette is not None
        or "S" in metadata.axes
    ):
        raise ValueError(
            "RGB or palette samples cannot supply the scalar import measurement channel"
        )
    dims = metadata.levels[0].dimensions
    resolved = workbench.selection(
        source_id, {"x": 0, "y": 0, "width": dims.x, "height": dims.y, **selection}
    )
    if (
        resolved["level"] != 0
        or resolved["x"] != 0
        or resolved["y"] != 0
        or resolved["width"] != dims.x
        or resolved["height"] != dims.y
    ):
        raise ValueError("Label import requires the complete native level-zero YX grid")
    volume = "z_stop" in resolved
    if volume and resolved["z_stop"] - resolved["z"] < 2:
        raise ValueError("ZYX label import requires at least two native Z planes")
    geometry = workbench._native_geometry(session, resolved, volume)
    expected_axes = "ZYX" if volume else "YX"
    if geometry.axes != expected_axes:
        raise ValueError("Resolved source geometry axes disagree with the selected grid")
    affine = np.asarray(geometry.affine, dtype=np.float64)
    if affine.shape != (4, 4) or not np.all(np.isfinite(affine)):
        raise ValueError("Resolved source geometry affine is invalid")
    for col in (0, 1, *([2] if volume else [])):
        spacing = float(np.linalg.norm(affine[:3, col]))
        if not (np.isfinite(spacing) and spacing > 0):
            raise ValueError("Resolved source calibration spacing must be strictly positive")
    declarations = workbench.channel_metadata(source_id)
    channel = resolved["c"]
    if require_original:
        from .research_channels import validate_declarations

        if declarations["original_names"] != list(metadata.channel_names):
            raise ValueError("Channel metadata differs from the native acquisition channels")
        channels = validate_declarations(declarations["channels"], len(metadata.channel_names))
        for field in ("name", "marker", "fluorophore", "declaration"):
            _validate_no_path_text(channels[channel][field])
    return {
        "source_id": source_id,
        "source_sha256": source_sha256,
        "selection": resolved,
        "geometry": geometry.to_dict(),
        "channel_metadata": declarations,
        "measurement_channel": {
            "index": channel,
            "name": f"{channel + 1}: {declarations['channels'][channel]['name']}",
            "basis": "raw-source-channel-values",
        },
    }


def _calibration(tif: tifffile.TiffFile, session: NativeImageSession, geometry: Any) -> dict:
    """OME spacing is supported; unfamiliar spatial declarations fail closed."""
    page = tif.pages[0]
    # GeoTIFF, proprietary spatial tags and TIFF positional coordinates do not
    # have a supported microscopy mapping in this initial profile.
    for item in tif.pages:
        tags = _tiff_actual_page(item).tags
        if any(code in tags for code in (286, 287, 33550, 33922, 34264, 34735, 34736, 34737)):
            raise ValueError("External label spatial TIFF metadata is unsupported")
    imagej = tif.imagej_metadata or {}
    if any(key.lower() in {"unit", "spacing", "xorigin", "yorigin", "zorigin"} for key in imagej):
        raise ValueError("ImageJ microscopic calibration is unsupported in this label profile")
    for shaped in tif.shaped_metadata or ():
        if shaped and any(
            any(
                word in key.lower()
                for word in (
                    "spacing",
                    "origin",
                    "affine",
                    "physical",
                    "unit",
                    "transform",
                    "offset",
                    "resolution",
                    "scale",
                )
            )
            for key in shaped
        ):
            raise ValueError("External label spatial metadata is unsupported")
    description = page.description or ""
    if description and not (tif.is_ome or tif.is_shaped or tif.is_imagej):
        # Unknown descriptions may encode spatial mappings the importer cannot
        # honour. Do not silently strip them from the alignment declaration.
        raise ValueError("Unknown external label description metadata is unsupported")
    calibration = None
    if tif.is_ome:
        _, calibration, _, positions, _, _ = _ome_details(tif, 0, session.metadata.dimensions)
        if positions:
            raise ValueError("External label plane-position metadata is unsupported")
    if calibration is not None:
        if calibration.axes != geometry.axes:
            raise ValueError("External microscopic calibration axes disagree with the source grid")
        spacing = dict(zip(calibration.axes, calibration.spacing, strict=True))
        affine = np.asarray(geometry.affine)
        source_spacing = {
            "Z": float(np.linalg.norm(affine[:3, 2])),
            "Y": float(np.linalg.norm(affine[:3, 1])),
            "X": float(np.linalg.norm(affine[:3, 0])),
        }
        if ("um" if calibration.unit in {"µm", "μm"} else calibration.unit) != geometry.unit or any(
            not np.isclose(spacing[axis], source_spacing[axis], rtol=1e-9, atol=0)
            for axis in geometry.axes
        ):
            raise ValueError("External microscopic calibration disagrees with the source grid")
    return {
        "microscopic_calibration": "verified-OME-spacing" if calibration else "unknown",
        "print_resolution": "ignored-as-microscopic-calibration",
        "geometry_authority": "registered-source-native-grid",
    }


def _check_allowance(estimated: int, working_bytes: int, subject: str) -> None:
    if estimated <= working_bytes:
        return
    needed = math.ceil(estimated / 1024**2)
    if needed > 8192:
        raise ValueError(f"{subject} need at least {needed} MiB, above the 8192 MiB import limit")
    raise ValueError(
        f"{subject} exceed working memory bounds. This import needs at least {needed} MiB. "
        "Choose a larger memory allowance if available, then select the labels again."
    )


def _read_labels(
    path: Path,
    binding: dict[str, Any],
    working_bytes: int,
    *,
    expected: dict[str, Any] | None = None,
) -> tuple[np.ndarray, dict[str, Any]]:
    before = _identity(path)
    if "\\" in path.name or any(ord(char) < 32 or ord(char) == 127 for char in path.name):
        raise ValueError("Label filename must be a safe portable basename")
    if not 1 <= before[2] <= min(MAX_ARTIFACT_BYTES, working_bytes):
        raise ValueError("Label input bytes exceed the bounded import allowance")
    if expected is not None and before != expected["private_file_identity"]:
        raise ValueError("External label file was replaced or changed after preview")
    digest, _ = _sha256_file_stable(path, reject_symlink=True)
    if expected is not None and digest != expected["file_sha256"]:
        raise ValueError("External label file fingerprint changed after preview")
    selection = binding["selection"]
    volume = "z_stop" in selection
    depth = selection.get("z_stop", selection["z"] + 1) - selection["z"]
    axes = "ZYX" if volume else "YX"
    expected_shape = [selection["height"], selection["width"]]
    if volume:
        expected_shape.insert(0, depth)
    pixels = depth * selection["width"] * selection["height"]
    # load_scalar's 96 bytes/pixel plus label decode/canonical arrays, compact
    # measurement arrays and preview working arrays coexist. Bound their sum.
    estimated = pixels * 192 + before[2]
    if pixels * 8 + 4096 > MAX_ARTIFACT_BYTES:
        raise ValueError("Combined label import arrays exceed export artifact bounds")
    _check_allowance(estimated, working_bytes, "Combined label import arrays")
    from .workbench import geometry_from_dict

    with tifffile.TiffFile(path) as tif:
        if len(tif.series) != 1 or len(tif.pages) != depth:
            raise ValueError("Labels require one TIFF series with one page per selected Z plane")
        series = tif.series[0]
        if len(series.levels) != 1 or series.axes != axes or len(series.pages) != depth:
            raise ValueError(
                f"Labels require exactly one native {axes} TIFF level "
                f"(got axes {series.axes!r}, pages {len(series.pages)})"
            )
        dtype = np.dtype(series.dtype)
        if dtype.kind != "u" or dtype.itemsize not in {1, 2, 4}:
            if dtype.kind == "i":
                raise ValueError(
                    f"Labels must use unsigned uint8, uint16 or uint32 samples, got signed "
                    f"{dtype}; Loci never converts signed labels implicitly. Verify all IDs are "
                    "non-negative (0 = background) within uint32 range and explicitly re-save "
                    "as uint8, uint16 or uint32."
                )
            if dtype.kind == "u":
                raise ValueError(
                    f"Labels must use uint8, uint16 or uint32 samples, got {dtype}; "
                    "Loci does not convert 64-bit labels implicitly. Verify IDs fit uint32 and "
                    "explicitly re-save as uint8, uint16 or uint32."
                )
            raise ValueError(
                f"Labels must use discrete unsigned uint8, uint16 or uint32 samples, got "
                f"{dtype}; floating-point or boolean arrays are never converted implicitly. "
                "Explicitly export discrete non-negative object IDs as uint8, uint16 or uint32."
            )
        for page in tif.pages:
            page = _tiff_actual_page(page)
            if (
                page.samplesperpixel != 1
                or page.photometric
                not in {tifffile.PHOTOMETRIC.MINISBLACK, tifffile.PHOTOMETRIC.MINISWHITE}
                or int(page.tags["Orientation"].value if "Orientation" in page.tags else 1) != 1
                or tuple(page.shape) != tuple(expected_shape[-2:])
                or np.dtype(page.dtype) != dtype
                or page.subifds
            ):
                raise ValueError("Labels require uniform scalar YX pages and TIFF Orientation 1")
            if page.index and page.description and page.description != tif.pages[0].description:
                raise ValueError("Unknown external label page description metadata is unsupported")
        shape = list(series.shape)
        if shape != expected_shape:
            raise ValueError(f"Label dimensions disagree with the complete source {axes} grid")
        with NativeImageSession(path, expected_sha256=digest) as session:
            calibration = _calibration(tif, session, geometry_from_dict(binding["geometry"]))
            # Session segment decoding enforces file ranges, coverage, layout,
            # decoded strip/tile bounds and before/after file identity checks.
            session.validate_source()
            labels = np.empty(shape, dtype=np.uint32)
            for z in range(depth):
                pixels_array, _, _ = _read_tiff_segments(
                    tif,
                    session.metadata,
                    NativeSelection(
                        x=0,
                        y=0,
                        width=selection["width"],
                        height=selection["height"],
                        t=0,
                        c=0,
                        z=z,
                        level=0,
                        expected_sha256=digest,
                        budget_bytes=min(working_bytes, 512 * 1024**2),
                    ),
                )
                if volume:
                    labels[z] = pixels_array
                else:
                    labels[:] = pixels_array
                del pixels_array
            session.validate_source()
            session.verify_strict()
    unique = np.unique(labels)
    count = int(np.count_nonzero(unique))
    if count > MAX_OBJECTS:
        raise ValueError("Too many objects for bounded external label import")
    # Measurement rows contain Python dictionaries, lists, strings, bounding
    # slices and a centroid KD-tree. Pixel buffers alone do not bound them.
    estimated += count * 8192
    _check_allowance(estimated, working_bytes, "Combined object measurement allocations")
    if _identity(path) != before:
        raise ValueError("External label file changed during validation")
    record = {
        "file_name": checked_text(path.name, "Label filename"),
        "file_sha256": digest,
        "file_size_bytes": before[2],
        "original_dtype": str(dtype),
        "shape": shape,
        "axes": axes,
        "object_count": count,
        "labels_sha256": hashlib.sha256(labels.tobytes()).hexdigest(),
        "canonical_dtype": "uint32",
        "conversion": "value-preserving-unsigned-to-uint32; IDs unchanged",
        "format": "TIFF",
        "profile": VOLUME_PROFILE if volume else PROFILE,
        "estimated_working_bytes": estimated,
        "calibration_handling": calibration,
        "private_file_identity": before,
    }
    return labels, record


def _grant(workbench: Workbench, grant_id: str) -> dict[str, Any]:
    grant_id = checked_id(grant_id)
    envelope = next(
        (
            item
            for item in workbench.project.documents("labels_import_grant")
            if item["id"] == grant_id
        ),
        None,
    )
    if envelope is None or envelope["revision"] != 1:
        raise ValueError("Label import requires its exact private preview grant")
    grant = envelope["data"]
    integrity = grant.get("integrity_sha256")
    if integrity != _digest({k: v for k, v in grant.items() if k != "integrity_sha256"}):
        raise ValueError("Label preview grant integrity changed")
    return grant


def _validate_no_path_text(value: str) -> None:
    if (
        "/" in value
        or "\\" in value
        or value.strip() in {".", ".."}
        or _WINDOWS_DRIVE_PREFIX.match(value.lstrip())
        or value.lstrip().lower().startswith(("file:", "s3:", "http:", "https:", "smb:"))
        or any(ord(char) < 32 or ord(char) == 127 for char in value)
    ):
        raise ValueError("Identity text must not contain filesystem paths or control characters")


def _normalize_producer(producer: dict[str, Any] | None) -> dict[str, Any] | None:
    if producer is None:
        return None
    raw_version = producer.get("version")
    normalized: dict[str, Any] = {
        "name": producer["name"].strip(),
        "version": raw_version.strip() if isinstance(raw_version, str) else None,
    }
    for key in ("model", "mode", "checkpoint"):
        value = producer.get(key)
        if isinstance(value, str):
            normalized[key] = value.strip()
    digest = producer.get("checkpoint_digest")
    if isinstance(digest, str):
        clean_digest = digest.strip().lower()
        normalized["checkpoint_digest"] = (
            clean_digest if ":" in clean_digest else f"sha256:{clean_digest}"
        )
    return normalized


def validate_producer(producer: Any) -> None:
    if producer is not None:
        exact_keys(producer, _PRODUCER_KEYS, "declared external producer")
        checked_text(producer.get("name"), "Declared producer name", 128)
        for key, label, limit in (
            ("version", "Declared producer version", 128),
            ("model", "Declared external model", 128),
            ("mode", "Declared external mode", 64),
            ("checkpoint", "Declared checkpoint identity", 128),
        ):
            if producer.get(key) is not None:
                checked_text(producer[key], label, limit)
        if producer.get("checkpoint_digest") is not None:
            raw_digest = producer["checkpoint_digest"]
            if not isinstance(raw_digest, str) or len(raw_digest) > 128:
                raise ValueError(
                    "Declared checkpoint digest must be a bounded SHA-256 or xxh128 digest"
                )
            clean_digest = raw_digest.strip().lower()
            if not _DIGEST_PATTERN.fullmatch(clean_digest):
                raise ValueError(
                    "Declared checkpoint digest must be sha256:<64 hex>, xxh128:<32 hex>, "
                    "or 64 hex characters"
                )
        # Portable methods must not receive path-like declarations.
        for value in producer.values():
            if isinstance(value, str):
                _validate_no_path_text(value)


def validate_request(workbench: Workbench, request: dict[str, Any]) -> dict[str, Any]:
    exact_keys(request, REQUEST_KEYS, "external label adoption")
    if not {"source_id", "source_sha256", "grant_id", "alignment"} <= request.keys():
        raise ValueError("External label adoption requires complete bindings and alignment")
    producer = request.get("producer")
    validate_producer(producer)
    grant = _grant(workbench, request["grant_id"])
    alignment = VOLUME_ALIGNMENT if grant["axes"] == "ZYX" else ALIGNMENT
    if request["alignment"] != alignment:
        raise ValueError(f"Declare alignment on the {alignment} grid")
    if (
        request["source_id"] != grant["source_id"]
        or request["source_sha256"] != grant["source_sha256"]
    ):
        raise ValueError("Label preview grant belongs to a different source fingerprint")
    return grant


def create_import_grant(
    workbench: Workbench,
    path: str,
    source_id: str,
    source_sha256: str,
    selection: dict[str, Any],
    working_bytes: int = 512 * 1024**2,
    *,
    handoff_id: str | None = None,
    handoff_manifest_path: str | None = None,
) -> dict[str, Any]:
    """Create a path-redacted receipt, including path-redacted I/O errors."""
    try:
        return _create_import_grant(
            workbench,
            path,
            source_id,
            source_sha256,
            selection,
            working_bytes,
            handoff_id=handoff_id,
            handoff_manifest_path=handoff_manifest_path,
        )
    except OSError as exc:
        raise ValueError(
            "The selected label or source input is unavailable for verification"
        ) from exc


def _create_import_grant(
    workbench: Workbench,
    path: str,
    source_id: str,
    source_sha256: str,
    selection: dict[str, Any],
    working_bytes: int = 512 * 1024**2,
    *,
    handoff_id: str | None = None,
    handoff_manifest_path: str | None = None,
) -> dict[str, Any]:
    working_bytes = integer(working_bytes, "working-memory budget", 1024**2, 8 * 1024**3)
    bound = handoff_id is not None or handoff_manifest_path is not None
    binding = _source_binding(
        workbench, source_id, source_sha256, selection, require_original=bound
    )
    handoff_record: dict[str, Any] | None = None
    if bound:
        _validate_no_path_text(Path(path).name)
        from .research_usam_handoff import resolve_verified_handoff

        handoff_record = resolve_verified_handoff(
            workbench,
            binding,
            handoff_id=handoff_id,
            manifest_path=handoff_manifest_path,
        )
    labels, input_record = _read_labels(Path(path), binding, working_bytes)
    preview_selection = copy.deepcopy(binding["selection"])
    preview_record = {}
    if labels.ndim == 3:
        index = labels.shape[0] // 2
        preview_selection.pop("z_stop")
        preview_selection["z"] += index
        preview_record = {
            "preview": {
                "plane": "XY",
                "index": index,
                "source_z": preview_selection["z"],
                "selection": preview_selection,
                "basis": "single-native-plane-overlay",
            }
        }
        preview_plane = labels[index]
    else:
        preview_plane = labels
    image, _, _ = workbench.load_scalar(source_id, preview_selection, working_bytes=working_bytes)
    from .workbench import _png, display_scalar

    stride = max(1, int(np.ceil(max(image.shape) / 1024)))
    preview_labels = preview_plane[::stride, ::stride]
    rgb, _ = display_scalar(image[::stride, ::stride], working_bytes=working_bytes)
    tint = np.stack(
        [(preview_labels.astype(np.uint64) * n % 223 + 32) / 255 for n in (67, 97, 137)], axis=-1
    )
    rgb = np.where((preview_labels > 0)[..., None], 0.6 * rgb + 0.4 * tint, rgb)
    # Revalidate source/channel declarations and input identities after preview.
    if (
        _source_binding(
            workbench, source_id, source_sha256, binding["selection"], require_original=bound
        )
        != binding
    ):
        raise ValueError("Source grid or channel declaration changed during label preview")
    if handoff_record is not None:
        from .research_usam_handoff import verify_bound_handoff_current

        verify_bound_handoff_current(workbench, binding, handoff_record)
    _verify_input_identity(Path(path), input_record)
    grant = {
        "schema": "loci.labels-import-grant/v1",
        **binding,
        **input_record,
        **preview_record,
        **({"handoff": handoff_record} if handoff_record is not None else {}),
        "working_bytes": working_bytes,
        "private_path": str(Path(path)),
        "private_project_id": workbench.project.meta["project_id"],
    }
    grant["integrity_sha256"] = _digest(grant)
    grant_id = uuid.uuid4().hex
    workbench.project.put_document("labels_import_grant", grant_id, grant, expected_revision=0)
    public = {
        k: copy.deepcopy(v)
        for k, v in grant.items()
        if not k.startswith("private_") and k not in {"integrity_sha256", "channel_metadata"}
    }
    return {
        **public,
        "grant_id": grant_id,
        "image": _png(np.round(np.clip(rgb, 0, 1) * 255).astype(np.uint8)),
        "preview_width": rgb.shape[1],
        "preview_height": rgb.shape[0],
    }


def import_labels(
    workbench: Workbench,
    request: dict[str, Any],
    *,
    job_id: str | None = None,
    publication_guard: Callable[[], None] | None = None,
) -> dict[str, Any]:
    grant = validate_request(workbench, request)
    if grant["private_project_id"] != workbench.project.meta["project_id"]:
        raise ValueError("Label preview grant belongs to a different study")
    binding_keys = {
        "source_id",
        "source_sha256",
        "selection",
        "geometry",
        "channel_metadata",
        "measurement_channel",
    }
    binding = {key: grant[key] for key in binding_keys}
    current = _source_binding(
        workbench,
        grant["source_id"],
        grant["source_sha256"],
        grant["selection"],
        require_original="handoff" in grant,
    )
    if canonical_json(current) != canonical_json(binding):
        raise ValueError("Source grid or channel declaration changed after label preview")
    if "handoff" in grant:
        from .research_usam_handoff import verify_bound_handoff_current

        verify_bound_handoff_current(workbench, current, grant["handoff"])
    labels, input_record = _read_labels(
        Path(grant["private_path"]), binding, grant["working_bytes"], expected=grant
    )
    if any(input_record[key] != grant[key] for key in input_record):
        raise ValueError("Label preview input validation changed")
    image, geometry, selection = workbench.load_scalar(
        grant["source_id"], grant["selection"], working_bytes=grant["working_bytes"]
    )
    rows = measure_objects(
        labels,
        geometry,
        {grant["measurement_channel"]["name"]: image},
        working_bytes=grant["working_bytes"],
    )
    from .workbench import result_summary, runtime_record

    external = {
        key: copy.deepcopy(value)
        for key, value in input_record.items()
        if not key.startswith("private_")
    }
    producer = _normalize_producer(request.get("producer"))
    external.update(
        {
            "schema": "loci.external-labels/v1",
            "alignment": request["alignment"],
            "producer": producer,
            "producer_identity_basis": "user-declared" if producer else "unknown",
            "mask_origin_basis": "user-declared" if producer else "unknown",
            "upstream_settings": None,
            "upstream_model": None,
            "upstream_runtime": None,
            "upstream_validation": "unknown",
            "source_sha256": grant["source_sha256"],
            "source_selection": selection,
            "source_geometry": geometry.to_dict(),
            "measurement_channel": grant["measurement_channel"],
            "importer": {"name": "Loci scalar TIFF label importer", "runtime": runtime_record()},
        }
    )
    if "preview" in grant:
        external["preview"] = copy.deepcopy(grant["preview"])
    if "handoff" in grant:
        external["handoff"] = copy.deepcopy(grant["handoff"])
    provenance = {
        "geometry": geometry.to_dict(),
        "selection": selection,
        "channel_metadata": grant["channel_metadata"],
        "measurement_channels": [selection["c"]],
        "measurement_basis": "raw-selected-channel-values-on-result-grid",
        "measurements": rows,
        "external_labels": external,
        "working_bytes": grant["working_bytes"],
        "estimated_working_bytes": grant["estimated_working_bytes"],
        "runtime": runtime_record(),
    }
    if job_id:
        provenance["job_id"] = job_id

    def guard() -> None:
        if publication_guard is not None:
            publication_guard()
        if job_id and workbench.project.job(job_id)["cancel_requested"]:
            raise ValueError("Label adoption was cancelled before publication")
        if _grant(workbench, request["grant_id"]) != grant:
            raise ValueError("Label preview grant changed before publication")
        live_binding = _source_binding(
            workbench,
            grant["source_id"],
            grant["source_sha256"],
            selection,
            require_original="handoff" in grant,
        )
        if canonical_json(live_binding) != canonical_json(binding):
            raise ValueError("Source grid or channel declaration changed before publication")
        if "handoff" in grant:
            from .research_usam_handoff import verify_bound_handoff_current

            verify_bound_handoff_current(workbench, live_binding, grant["handoff"])
        _verify_input_identity(Path(grant["private_path"]), grant)

    result = workbench.project.save_result(
        source_id=grant["source_id"],
        kind="external-labels",
        arrays={"image": image, "labels": labels},
        provenance=provenance,
        job_id=job_id,
        publication_guard=guard,
    )
    return {"result": result_summary(result), "measurements": rows[:1000]}
