"""Safe, non-extracting researcher transfer packages (``.locicells``) for Loci cell models.

A ``.locicells`` package is a single plain binary file containing:

1. A fixed 36-byte header: ``LOCICELLS\\x00\\x01\\x00`` followed by three
   little-endian ``uint64`` section byte lengths: ``manifest_len``,
   ``ref_logits_len``, and ``weights_len``.
2. A canonical UTF-8 JSON manifest recording the validated model card, exact
   weights header metadata, full cell graph/transform/decoder identity, and
   deterministic numerical self-test hashes. No images, study results, local
   paths, executable scripts, pickled objects, or serialized ONNX graphs are
   stored in the package.
3. A fixed-size little-endian ``float32`` reference logits tensor
   (``[4, 64, 64]``, 65,536 bytes) produced on a purely mathematical synthetic
   probe.
4. The exact verified ``.safetensors`` weights payload.

On clean import, the package digest and embedded weights are verified atomically
before running a fresh disposable ONNX CPU session built locally from the fixed
cell architecture and validated weights. Reference logits must match within
``rtol=5e-4, atol=5e-5`` and decoded ``uint32`` instance labels must match
bit-for-bit before the new ``.safetensors`` file is published without overwrite.
"""

from __future__ import annotations

import errno
import hashlib
import hmac
import json
import os
import secrets
import stat
import struct
from contextlib import ExitStack, contextmanager, suppress
from pathlib import Path
from typing import Any

import numpy as np

from .training_checkpoint import load_weights, validate_weights
from .training_config import ADAPTER, DECODER, TRANSFORM, settings
from .training_dataset import display_name
from .training_files import WEIGHT_LIMIT
from .training_graph import (
    GROUP_NORM_EPS,
    INPUT_NAME,
    ONNX_IR_VERSION,
    ONNX_OPSET_VERSION,
    OUTPUT_CHANNELS,
    OUTPUT_NAME,
    TrainingGraphError,
    create_session,
    expected_weight_shapes,
    get_architecture_spec,
)
from .training_pixels import decode, normalize, offset_scale, pixel_hash, tiled_logits
from .training_splits import MAX_ROWS, TrainingSplitError, _exact_equal, _validate_rights
from .training_tensors import (
    _CHUNK_BYTES,
    _FILE_CREATE_FLAGS,
    _FILE_READ_FLAGS,
    MAX_HEADER_BYTES,
    TrainingTensorError,
    _anchored_parent,
    _file_identity,
    _fsync_fd,
    _parse_and_validate_header,
    _read_exact,
    _read_tensor_payload,
    _rename_noreplace,
    _validate_path,
    _validate_sha256,
    _verify_non_posix_parent,
    _windows_directory,
    _windows_input,
    _windows_stage,
    _write_all,
)

CARD_SCHEMA = "loci.cell-model-card/v1"
PACKAGE_SCHEMA = "loci.cell-model-package/v1"
PACKAGE_MAGIC = b"LOCICELLS\x00\x01\x00"
_HEADER_FMT = "<12sQQQ"
HEADER_SIZE = struct.calcsize(_HEADER_FMT)

MAX_MANIFEST_BYTES = 256 * 1024
PROBE_ID = "loci.cell-probe/v1"
PROBE_SIDE = 64
REF_LOGITS_SHAPE: tuple[int, int, int] = (len(OUTPUT_CHANNELS), PROBE_SIDE, PROBE_SIDE)
REF_LOGITS_BYTES = len(OUTPUT_CHANNELS) * PROBE_SIDE * PROBE_SIDE * 4
PACKAGE_LIMIT = HEADER_SIZE + MAX_MANIFEST_BYTES + REF_LOGITS_BYTES + WEIGHT_LIMIT

LOGITS_RTOL = 5e-4
LOGITS_ATOL = 5e-5
FOREGROUND_THRESHOLD = 0.5

CARD_KEYS: frozenset[str] = frozenset(
    {
        "schema",
        "name",
        "config",
        "weights_sha256",
        "epoch",
        "plan_sha256",
        "runtime_sha256",
        "split_sha256",
        "parent_sha256",
        "exploratory",
        "teacher_fields",
        "train_fields",
        "validation_fields",
        "rights",
    }
)
_MANIFEST_KEYS: frozenset[str] = frozenset({"schema", "card", "weights", "decoder", "verification"})
_WEIGHTS_META_KEYS: frozenset[str] = frozenset({"bytes", "sha256", "header"})
_VERIFICATION_KEYS: frozenset[str] = frozenset(
    {
        "probe",
        "input_shape",
        "plane_shape",
        "logits_shape",
        "logits_dtype",
        "logits_bytes",
        "labels_shape",
        "labels_dtype",
        "input_sha256",
        "plane_sha256",
        "logits_sha256",
        "labels_sha256",
        "objects",
        "rtol",
        "atol",
    }
)


class TrainingPackageError(ValueError):
    """Raised when a ``.locicells`` package violates format, integrity, rights, or safety rules."""


def _checked_path(path: Path) -> Path:
    try:
        return _validate_path(path)
    except TrainingTensorError as exc:
        raise TrainingPackageError(str(exc)) from exc


def _checked_sha256(value: object, label: str = "sha256") -> str:
    try:
        return _validate_sha256(value)  # type: ignore[arg-type]
    except TrainingTensorError as exc:
        raise TrainingPackageError(f"Invalid {label}: expected 64-char lowercase hex.") from exc


def _checked_int(value: object, low: int, high: int, label: str) -> int:
    if type(value) is not int or not (low <= value <= high):
        raise TrainingPackageError(f"Invalid {label}: expected integer in [{low}, {high}].")
    return value


def _validate_card(card: object) -> dict[str, Any]:
    if (
        type(card) is not dict
        or len(card) != len(CARD_KEYS)
        or any(type(k) is not str or k not in CARD_KEYS for k in card)
    ):
        raise TrainingPackageError("Model card must be a dictionary with exact required keys.")

    if type(card["schema"]) is not str or card["schema"] != CARD_SCHEMA:
        raise TrainingPackageError("Unsupported model card schema.")

    try:
        clean_name = display_name(card["name"])
    except ValueError as exc:
        raise TrainingPackageError(str(exc)) from exc

    try:
        clean_config = settings(card["config"])
    except ValueError as exc:
        raise TrainingPackageError(str(exc)) from exc

    if "pretrained" in clean_config:
        raise TrainingPackageError("Private adaptations need the original and cannot be exchanged")
    weights_sha = _checked_sha256(card["weights_sha256"], "weights_sha256")
    plan_sha = _checked_sha256(card["plan_sha256"], "plan_sha256")
    runtime_sha = _checked_sha256(card["runtime_sha256"], "runtime_sha256")
    split_sha = _checked_sha256(card["split_sha256"], "split_sha256")

    raw_parent = card["parent_sha256"]
    parent_sha = None if raw_parent is None else _checked_sha256(raw_parent, "parent_sha256")

    epoch = _checked_int(card["epoch"], 1, clean_config["epochs"], "epoch")
    exploratory = card["exploratory"]
    if type(exploratory) is not bool:
        raise TrainingPackageError("Card field 'exploratory' must be a boolean.")

    teacher_fields = _checked_int(card["teacher_fields"], 0, MAX_ROWS, "teacher_fields")
    train_fields = _checked_int(card["train_fields"], 1, MAX_ROWS, "train_fields")
    validation_fields = _checked_int(card["validation_fields"], 0, MAX_ROWS, "validation_fields")

    try:
        clean_rights = _validate_rights(card["rights"])
    except TrainingSplitError as exc:
        raise TrainingPackageError(str(exc)) from exc

    if clean_rights["export_weights"] is not True:
        raise TrainingPackageError(
            "Model export requires explicit private_training and export_weights permission."
        )

    return {
        "schema": CARD_SCHEMA,
        "name": clean_name,
        "config": clean_config,
        "weights_sha256": weights_sha,
        "epoch": epoch,
        "plan_sha256": plan_sha,
        "runtime_sha256": runtime_sha,
        "split_sha256": split_sha,
        "parent_sha256": parent_sha,
        "exploratory": exploratory,
        "teacher_fields": teacher_fields,
        "train_fields": train_fields,
        "validation_fields": validation_fields,
        "rights": clean_rights,
    }


def _copy_card(card: dict[str, Any]) -> dict[str, Any]:
    return {
        **card,
        "config": dict(card["config"]),
        "rights": dict(card["rights"]),
    }


def _expected_weights_header(card: dict[str, Any]) -> dict[str, str]:
    return {
        "role": "weights",
        "adapter": ADAPTER,
        "architecture": card["config"]["architecture"],
        "transform": TRANSFORM,
        "plan_sha256": card["plan_sha256"],
        "runtime_sha256": card["runtime_sha256"],
        "epoch": str(card["epoch"]),
    }


def _decoder_identity(config: dict[str, Any]) -> dict[str, Any]:
    spec = get_architecture_spec(config["architecture"])
    return {
        "adapter": ADAPTER,
        "architecture": spec.name,
        "base_channels": spec.base_channels,
        "depth": spec.depth,
        "in_channels": spec.in_channels,
        "group_norm_groups": spec.group_norm_groups,
        "group_norm_eps": GROUP_NORM_EPS,
        "dropout": spec.dropout,
        "input_name": INPUT_NAME,
        "output_name": OUTPUT_NAME,
        "output_channels": list(OUTPUT_CHANNELS),
        "onnx_opset": ONNX_OPSET_VERSION,
        "onnx_ir": ONNX_IR_VERSION,
        "patch_size": config["patch_size"],
        "transform": TRANSFORM,
        "decoder": DECODER,
        "downsample": config["downsample"],
        "diameter_px": config["diameter_px"],
        "min_area_px": config["min_area_px"],
        "offset_scale": float(offset_scale(config)),
        "foreground_threshold": config.get("foreground_threshold", FOREGROUND_THRESHOLD),
    }


def _synthetic_probe(downsample: int) -> np.ndarray:
    """Deterministic mathematical scalar field using basic IEEE-754 arithmetic only."""
    side = PROBE_SIDE * downsample
    coords = np.linspace(0.0, 1.0, side, dtype=np.float64)
    yy, xx = np.meshgrid(coords, coords, indexing="ij")
    field = 0.15 + 0.10 * xx + 0.05 * yy
    blobs = (
        (0.28, 0.30, 0.014, 0.70),
        (0.68, 0.32, 0.018, 0.65),
        (0.45, 0.72, 0.016, 0.75),
        (0.76, 0.74, 0.012, 0.60),
    )
    for cy, cx, radius2, amp in blobs:
        field = field + amp / (1.0 + ((yy - cy) ** 2 + (xx - cx) ** 2) / radius2)
    return np.ascontiguousarray(field, dtype=np.float32)


def _run_disposable_onnx_probe(
    config: dict[str, Any],
    arrays: dict[str, np.ndarray],
    plane: np.ndarray,
) -> np.ndarray:
    try:
        session = create_session(config["architecture"], arrays, patch_size=config["patch_size"])
    except TrainingGraphError as exc:
        raise TrainingPackageError(str(exc)) from exc

    def forward(batch: np.ndarray, active_session: Any = session) -> np.ndarray:
        outputs = active_session.run([OUTPUT_NAME], {INPUT_NAME: batch})
        if len(outputs) != 1:
            raise TrainingPackageError("ONNX session returned an unexpected output count.")
        return np.asarray(outputs[0], dtype=np.float32)

    try:
        logits = tiled_logits(plane, config["patch_size"], forward)
    except TrainingPackageError:
        raise
    except Exception as exc:
        raise TrainingPackageError("Disposable ONNX CPU self-test execution failed.") from exc
    finally:
        del forward, session

    if (
        type(logits) is not np.ndarray
        or logits.shape != REF_LOGITS_SHAPE
        or logits.dtype != np.float32
        or not bool(np.isfinite(logits).all())
    ):
        raise TrainingPackageError("Disposable ONNX CPU self-test produced malformed logits.")
    return np.ascontiguousarray(logits, dtype=np.float32)


def _decode_reference_labels(
    logits: np.ndarray,
    config: dict[str, Any],
    raw_shape: tuple[int, int],
) -> tuple[np.ndarray, int]:
    try:
        labels = decode(logits, config, raw_shape)
    except ValueError as exc:
        raise TrainingPackageError(f"Decoder failed during package self-test: {exc}") from exc
    if type(labels) is not np.ndarray or labels.shape != raw_shape or labels.dtype != np.uint32:
        raise TrainingPackageError("Decoder produced unexpected label grid during self-test.")
    objects = int(np.count_nonzero(np.unique(labels)))
    return labels, objects


def _reject_duplicate_json_keys(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise TrainingPackageError(f"Duplicate JSON key in package manifest: {key!r}.")
        result[key] = value
    return result


def _reject_json_constant(token: str) -> Any:
    raise TrainingPackageError(f"Non-standard JSON constant in package manifest: {token!r}.")


def _parse_and_validate_manifest(
    manifest_bytes: bytes,
    *,
    weights_len: int,
) -> tuple[dict[str, Any], dict[str, Any], np.ndarray, np.ndarray]:
    if not manifest_bytes or manifest_bytes[:1] != b"{" or not manifest_bytes.endswith(b"}"):
        raise TrainingPackageError("Package manifest must be a JSON object.")
    if b"\x00" in manifest_bytes:
        raise TrainingPackageError("Package manifest must not contain NUL bytes.")
    try:
        manifest_text = manifest_bytes.decode("utf-8", errors="strict")
    except UnicodeDecodeError as exc:
        raise TrainingPackageError("Package manifest is not valid UTF-8.") from exc

    try:
        parsed = json.loads(
            manifest_text,
            object_pairs_hook=_reject_duplicate_json_keys,
            parse_constant=_reject_json_constant,
        )
    except TrainingPackageError:
        raise
    except (json.JSONDecodeError, RecursionError, ValueError) as exc:
        raise TrainingPackageError("Malformed package manifest JSON.") from exc

    if (
        type(parsed) is not dict
        or len(parsed) != len(_MANIFEST_KEYS)
        or any(type(k) is not str or k not in _MANIFEST_KEYS for k in parsed)
    ):
        raise TrainingPackageError("Package manifest must have exact required keys.")

    if type(parsed["schema"]) is not str or parsed["schema"] != PACKAGE_SCHEMA:
        raise TrainingPackageError("Unsupported package manifest schema.")

    clean_card = _validate_card(parsed["card"])
    config = clean_card["config"]
    expected_header = _expected_weights_header(clean_card)

    weights_meta = parsed["weights"]
    if (
        type(weights_meta) is not dict
        or len(weights_meta) != len(_WEIGHTS_META_KEYS)
        or any(type(k) is not str or k not in _WEIGHTS_META_KEYS for k in weights_meta)
    ):
        raise TrainingPackageError("Package manifest weights section is invalid.")
    if (
        type(weights_meta["bytes"]) is not int
        or weights_meta["bytes"] != weights_len
        or not _exact_equal(weights_meta["sha256"], clean_card["weights_sha256"])
        or not _exact_equal(weights_meta["header"], expected_header)
    ):
        raise TrainingPackageError(
            "Package manifest weights metadata disagrees with card or header."
        )

    if not _exact_equal(parsed["decoder"], _decoder_identity(config)):
        raise TrainingPackageError(
            "Package decoder or cell graph identity disagrees with supported Loci runtime."
        )

    verification = parsed["verification"]
    if (
        type(verification) is not dict
        or len(verification) != len(_VERIFICATION_KEYS)
        or any(type(k) is not str or k not in _VERIFICATION_KEYS for k in verification)
    ):
        raise TrainingPackageError("Package verification metadata has invalid keys.")

    raw_image = _synthetic_probe(config["downsample"])
    plane = normalize(raw_image, config["downsample"])
    raw_side = PROBE_SIDE * config["downsample"]

    expected_fixed_verification: dict[str, Any] = {
        "probe": PROBE_ID,
        "input_shape": [raw_side, raw_side],
        "plane_shape": [PROBE_SIDE, PROBE_SIDE],
        "logits_shape": list(REF_LOGITS_SHAPE),
        "logits_dtype": "float32",
        "logits_bytes": REF_LOGITS_BYTES,
        "labels_shape": [raw_side, raw_side],
        "labels_dtype": "uint32",
        "input_sha256": pixel_hash(raw_image),
        "plane_sha256": pixel_hash(plane),
        "rtol": LOGITS_RTOL,
        "atol": LOGITS_ATOL,
    }
    for key, expected_value in expected_fixed_verification.items():
        if not _exact_equal(verification[key], expected_value):
            raise TrainingPackageError(
                f"Package verification field {key!r} disagrees with contract."
            )

    _checked_sha256(verification["logits_sha256"], "logits_sha256")
    _checked_sha256(verification["labels_sha256"], "labels_sha256")
    _checked_int(verification["objects"], 0, raw_side * raw_side, "objects")

    return clean_card, verification, raw_image, plane


def _parse_ref_logits(
    raw_bytes: bytes,
    verification: dict[str, Any],
    config: dict[str, Any],
    raw_shape: tuple[int, int],
) -> np.ndarray:
    if len(raw_bytes) != REF_LOGITS_BYTES:
        raise TrainingPackageError("Package reference logits payload has unexpected byte size.")
    ref_logits = np.frombuffer(raw_bytes, dtype="<f4").reshape(REF_LOGITS_SHAPE)
    ref_logits = np.array(ref_logits, dtype=np.float32, order="C", copy=True)
    if not bool(np.isfinite(ref_logits).all()):
        raise TrainingPackageError("Package reference logits contain non-finite values.")
    if not hmac.compare_digest(pixel_hash(ref_logits), verification["logits_sha256"]):
        raise TrainingPackageError("Package reference logits digest mismatch.")
    ref_labels, objects = _decode_reference_labels(ref_logits, config, raw_shape)
    if (
        not hmac.compare_digest(pixel_hash(ref_labels), verification["labels_sha256"])
        or objects != verification["objects"]
    ):
        raise TrainingPackageError(
            "Package reference labels disagree with embedded reference logits."
        )
    return ref_logits


@contextmanager
def _open_verified_regular_file(path: Path, *, max_bytes: int, label: str):
    """Open an existing regular non-symlink, single-link file safely and yield stability checker."""
    try:
        if os.name == "nt":
            with _windows_input(path) as (fd, size, verify):
                if size > max_bytes:
                    raise TrainingPackageError(
                        f"{label.capitalize()} file size ({size} bytes) exceeds limit "
                        f"({max_bytes} bytes)."
                    )
                yield fd, size, verify
            return
        with _anchored_parent(path) as (anchor, target_name):
            parent_fd = None if anchor is None else anchor.fd
            before = (
                os.stat(target_name, dir_fd=parent_fd, follow_symlinks=False)
                if parent_fd is not None
                else os.lstat(path)
            )
            if stat.S_ISLNK(before.st_mode):
                raise TrainingPackageError(f"Refusing to read {label} through a symbolic link.")
            if not stat.S_ISREG(before.st_mode):
                raise TrainingPackageError(f"{label.capitalize()} path must be a regular file.")
            if before.st_nlink != 1:
                raise TrainingPackageError(f"Refusing to read hard-linked {label} file.")

            try:
                fd = (
                    os.open(target_name, _FILE_READ_FLAGS, dir_fd=parent_fd)
                    if parent_fd is not None
                    else os.open(path, _FILE_READ_FLAGS)
                )
            except OSError as exc:
                if exc.errno == errno.ELOOP:
                    raise TrainingPackageError(
                        f"Refusing to read {label} through a symbolic link."
                    ) from exc
                raise

            try:
                opened = os.fstat(fd)
                if not stat.S_ISREG(opened.st_mode):
                    raise TrainingPackageError(f"Opened {label} descriptor is not a regular file.")
                if opened.st_nlink != 1:
                    raise TrainingPackageError(f"Refusing to read hard-linked {label} file.")
                opened_identity = _file_identity(opened)
                if _file_identity(opened, cross_view=True) != _file_identity(
                    before, cross_view=True
                ):
                    raise TrainingPackageError(f"{label.capitalize()} file changed during open.")
                if opened.st_size > max_bytes:
                    raise TrainingPackageError(
                        f"{label.capitalize()} file size ({opened.st_size} bytes) exceeds limit "
                        f"({max_bytes} bytes)."
                    )

                def verify_stable() -> None:
                    after_fd = os.fstat(fd)
                    try:
                        after_path = (
                            os.stat(target_name, dir_fd=parent_fd, follow_symlinks=False)
                            if parent_fd is not None
                            else os.lstat(path)
                        )
                    except FileNotFoundError as exc:
                        raise TrainingPackageError(
                            f"{label.capitalize()} file was removed during read."
                        ) from exc
                    if _file_identity(after_fd) != opened_identity or _file_identity(
                        after_path
                    ) != _file_identity(before):
                        raise TrainingPackageError(
                            f"{label.capitalize()} file changed during read."
                        )
                    if anchor is not None:
                        anchor.verify()

                yield fd, opened.st_size, verify_stable
            finally:
                os.close(fd)
    except TrainingTensorError as exc:
        raise TrainingPackageError(str(exc)) from exc


@contextmanager
def _destination(path: Path):
    """Check availability early and hold the NTFS parent through the probe and rename."""
    try:
        if os.name == "nt":
            from .windows_files import file_info

            with _windows_directory(path.parent) as parent:
                try:
                    file_info(parent.fd, path.name)
                except FileNotFoundError:
                    pass
                else:
                    raise FileExistsError(errno.EEXIST, os.strerror(errno.EEXIST), os.fspath(path))
                yield parent
                return
        with _anchored_parent(path) as (anchor, name):
            _check_destination_available(
                path, parent_fd=None if anchor is None else anchor.fd, target_name=name
            )
        yield None
    except TrainingTensorError as exc:
        raise TrainingPackageError(str(exc)) from exc


def _check_destination_available(
    target_path: Path,
    *,
    parent_fd: int | None,
    target_name: str,
) -> None:
    try:
        existing = (
            os.stat(target_name, dir_fd=parent_fd, follow_symlinks=False)
            if parent_fd is not None
            else os.lstat(target_path)
        )
    except FileNotFoundError:
        return
    if stat.S_ISLNK(existing.st_mode):
        raise TrainingPackageError("Refusing to write to or replace a symbolic link.")
    raise FileExistsError(errno.EEXIST, os.strerror(errno.EEXIST), os.fspath(target_path))


def _parse_package_header(raw_header: bytes, file_size: int) -> tuple[int, int, int]:
    magic, manifest_len, ref_logits_len, weights_len = struct.unpack(_HEADER_FMT, raw_header)
    if magic != PACKAGE_MAGIC:
        raise TrainingPackageError("Not a valid Loci cell model package (.locicells).")
    if not (2 <= manifest_len <= MAX_MANIFEST_BYTES):
        raise TrainingPackageError("Package manifest length is out of bounds.")
    if ref_logits_len != REF_LOGITS_BYTES:
        raise TrainingPackageError("Package reference logits length is invalid.")
    if not (10 <= weights_len <= WEIGHT_LIMIT):
        raise TrainingPackageError("Package weights length is out of bounds.")
    if HEADER_SIZE + manifest_len + ref_logits_len + weights_len != file_size:
        raise TrainingPackageError("Package section lengths disagree with total file size.")
    return manifest_len, ref_logits_len, weights_len


def _read_exact_checked(fd: int, count: int, hasher: Any) -> bytes:
    try:
        return _read_exact(fd, count, hasher)
    except TrainingTensorError as exc:
        raise TrainingPackageError(str(exc)) from exc


def _drain_and_check_package_digest(
    fd: int,
    *,
    hasher: Any,
    bytes_read: int,
    expected_size: int,
    expected_sha256: str,
    verify_stable: Any,
) -> None:
    remaining = expected_size - bytes_read
    while remaining > 0:
        chunk = os.read(fd, min(_CHUNK_BYTES, remaining))
        if not chunk:
            raise TrainingPackageError("Package file changed or truncated while reading.")
        hasher.update(chunk)
        remaining -= len(chunk)
    if os.read(fd, 1):
        raise TrainingPackageError("Package file grew while being read.")
    verify_stable()
    if not hmac.compare_digest(hasher.hexdigest(), expected_sha256):
        raise TrainingPackageError("Package file SHA-256 digest mismatch.")


def _stream_validate_embedded_weights(
    fd: int,
    *,
    weights_len: int,
    card: dict[str, Any],
    pkg_hasher: Any,
) -> None:
    weights_hasher = hashlib.sha256()
    raw_st_len = _read_exact_checked(fd, 8, pkg_hasher)
    weights_hasher.update(raw_st_len)
    (st_header_len,) = struct.unpack("<Q", raw_st_len)
    if st_header_len < 2 or st_header_len > MAX_HEADER_BYTES or 8 + st_header_len >= weights_len:
        raise TrainingPackageError("Embedded weights safetensors header length is invalid.")

    st_header_bytes = _read_exact_checked(fd, st_header_len, pkg_hasher)
    weights_hasher.update(st_header_bytes)
    data_section_size = weights_len - 8 - st_header_len

    try:
        specs, st_metadata = _parse_and_validate_header(
            st_header_bytes,
            data_section_size=data_section_size,
            max_bytes=WEIGHT_LIMIT,
        )
    except TrainingTensorError as exc:
        raise TrainingPackageError(f"Malformed embedded weights header: {exc}") from exc

    expected_shapes = expected_weight_shapes(card["config"]["architecture"])
    if {item.name for item in specs} != set(expected_shapes):
        raise TrainingPackageError("Embedded weights do not match declared architecture.")
    for item in specs:
        if item.spec.safetensors_name != "F32" or item.shape != expected_shapes[item.name]:
            raise TrainingPackageError("Embedded weights contain malformed tensor dtype or shape.")

    if not _exact_equal(st_metadata, _expected_weights_header(card)):
        raise TrainingPackageError("Embedded weights metadata disagrees with model card.")

    remaining = data_section_size
    carry = b""
    while remaining > 0:
        chunk = os.read(fd, min(_CHUNK_BYTES, remaining))
        if not chunk:
            raise TrainingPackageError("Unexpected end of file while reading embedded weights.")
        pkg_hasher.update(chunk)
        weights_hasher.update(chunk)
        remaining -= len(chunk)
        buf = carry + chunk if carry else chunk
        usable = (len(buf) // 4) * 4
        if usable:
            values = np.frombuffer(buf[:usable], dtype="<f4")
            if not bool(np.isfinite(values).all()):
                raise TrainingPackageError("Embedded weights contain non-finite values.")
        carry = buf[usable:]
    if carry:
        raise TrainingPackageError("Embedded weights data is not aligned to float32 elements.")

    if not hmac.compare_digest(weights_hasher.hexdigest(), card["weights_sha256"]):
        raise TrainingPackageError("Embedded weights SHA-256 digest disagrees with model card.")


@contextmanager
def _staged_output(target_path: Path, parent, *, prefix: str, size: int, label: str, hasher: Any):
    """Stage a private 0o600 file beside ``target_path`` and publish atomically."""
    try:
        if os.name == "nt":
            # The stage stays locked through verification. No temporary pathname
            # is reopened, and the rename runs only on a successful context exit.
            with _windows_stage(parent, target_path.name, size, hasher) as fd:

                def rewind() -> None:
                    os.lseek(fd, 0, os.SEEK_SET)

                yield fd, rewind
            return

        with _anchored_parent(target_path) as (anchor, target_name):
            parent_fd = None if anchor is None else anchor.fd
            _check_destination_available(
                target_path,
                parent_fd=parent_fd,
                target_name=target_name,
            )

            tmp_name = f".{prefix}-{secrets.token_hex(16)}.tmp"
            tmp_path = target_path.parent / tmp_name
            state: dict[str, Any] = {
                "fd": None,
                "created": False,
                "published": False,
                "identity": None,
            }

            def seal() -> Path:
                fd = state["fd"]
                assert fd is not None
                _fsync_fd(fd)
                written_stat = os.fstat(fd)
                if (
                    not stat.S_ISREG(written_stat.st_mode)
                    or written_stat.st_nlink != 1
                    or written_stat.st_size != size
                ):
                    raise TrainingPackageError(f"Staged {label} file integrity check failed.")
                state["identity"] = _file_identity(written_stat, cross_view=True)
                os.close(fd)
                state["fd"] = None
                if anchor is not None:
                    anchor.verify()
                return tmp_path

            def publish(label: str) -> None:
                staged_stat = (
                    os.stat(tmp_name, dir_fd=parent_fd, follow_symlinks=False)
                    if parent_fd is not None
                    else os.lstat(tmp_path)
                )
                if _file_identity(staged_stat, cross_view=True) != state["identity"]:
                    raise TrainingPackageError(f"Staged {label} file changed before publish.")
                if anchor is not None:
                    anchor.verify()
                    _rename_noreplace(
                        tmp_name,
                        target_name,
                        src_dir_fd=anchor.fd,
                        dst_dir_fd=anchor.fd,
                    )
                    state["published"] = True
                    _fsync_fd(anchor.fd)
                else:
                    _verify_non_posix_parent(target_path)
                    _rename_noreplace(tmp_path, target_path)
                    state["published"] = True

            try:
                state["fd"] = (
                    os.open(tmp_name, _FILE_CREATE_FLAGS, 0o600, dir_fd=parent_fd)
                    if parent_fd is not None
                    else os.open(tmp_path, _FILE_CREATE_FLAGS, 0o600)
                )
                state["created"] = True
                yield state["fd"], seal
                publish(label)
            finally:
                if state["fd"] is not None:
                    os.close(state["fd"])
                if state["created"] and not state["published"]:
                    with suppress(OSError):
                        if parent_fd is not None:
                            os.unlink(tmp_name, dir_fd=parent_fd)
                        else:
                            os.unlink(tmp_path)
    except TrainingTensorError as exc:
        raise TrainingPackageError(str(exc)) from exc


def write_package(path: Path, weights: Path, card: dict[str, Any]) -> str:
    """Create a verified ``.locicells`` package atomically and return its lowercase SHA-256."""
    target_path = _checked_path(path)
    weights_path = _checked_path(weights)
    clean_card = _validate_card(card)
    config = clean_card["config"]
    expected_header = _expected_weights_header(clean_card)

    # Check output destination early before loading weights or running ONNX self-test.
    with _destination(target_path) as parent, ExitStack() as stack:
        source = _open_verified_regular_file(weights_path, max_bytes=WEIGHT_LIMIT, label="weights")
        # Exclude Windows writers across both the model check and the streaming copy.
        pinned = stack.enter_context(source) if os.name == "nt" else None
        try:
            arrays, weights_header = load_weights(
                weights_path,
                clean_card["weights_sha256"],
                config["architecture"],
            )
        except ValueError as exc:
            raise TrainingPackageError(str(exc)) from exc

        if not _exact_equal(weights_header, expected_header):
            raise TrainingPackageError("Weights header metadata disagrees with model card.")

        raw_image = _synthetic_probe(config["downsample"])
        plane = normalize(raw_image, config["downsample"])
        ref_logits = _run_disposable_onnx_probe(config, arrays, plane)
        del arrays
        ref_labels, label_objects = _decode_reference_labels(ref_logits, config, raw_image.shape)
        ref_logits_le = np.ascontiguousarray(ref_logits, dtype="<f4")
        if ref_logits_le.nbytes != REF_LOGITS_BYTES:
            raise TrainingPackageError("Unexpected reference logits byte size.")

        raw_side = PROBE_SIDE * config["downsample"]

        weights_fd, weights_size, verify_weights_stable = pinned or stack.enter_context(source)
        manifest: dict[str, Any] = {
            "schema": PACKAGE_SCHEMA,
            "card": clean_card,
            "weights": {
                "bytes": weights_size,
                "sha256": clean_card["weights_sha256"],
                "header": expected_header,
            },
            "decoder": _decoder_identity(config),
            "verification": {
                "probe": PROBE_ID,
                "input_shape": [raw_side, raw_side],
                "plane_shape": [PROBE_SIDE, PROBE_SIDE],
                "logits_shape": list(REF_LOGITS_SHAPE),
                "logits_dtype": "float32",
                "logits_bytes": REF_LOGITS_BYTES,
                "labels_shape": [raw_side, raw_side],
                "labels_dtype": "uint32",
                "input_sha256": pixel_hash(raw_image),
                "plane_sha256": pixel_hash(plane),
                "logits_sha256": pixel_hash(ref_logits_le),
                "labels_sha256": pixel_hash(ref_labels),
                "objects": label_objects,
                "rtol": LOGITS_RTOL,
                "atol": LOGITS_ATOL,
            },
        }
        manifest_bytes = json.dumps(
            manifest,
            ensure_ascii=True,
            allow_nan=False,
            sort_keys=True,
            separators=(",", ":"),
        ).encode("ascii")
        if len(manifest_bytes) > MAX_MANIFEST_BYTES:
            raise TrainingPackageError("Serialized package manifest exceeds maximum size.")

        header_bytes = struct.pack(
            _HEADER_FMT,
            PACKAGE_MAGIC,
            len(manifest_bytes),
            REF_LOGITS_BYTES,
            weights_size,
        )
        expected_total_bytes = HEADER_SIZE + len(manifest_bytes) + REF_LOGITS_BYTES + weights_size
        if expected_total_bytes > PACKAGE_LIMIT:
            raise TrainingPackageError("Package size exceeds maximum supported limit.")

        pkg_hasher = hashlib.sha256()
        weights_hasher = hashlib.sha256()
        with _staged_output(
            target_path,
            parent,
            prefix="loci-cells",
            size=expected_total_bytes,
            label="package",
            hasher=pkg_hasher,
        ) as (tmp_fd, seal):
            _write_all(tmp_fd, header_bytes, pkg_hasher)
            _write_all(tmp_fd, manifest_bytes, pkg_hasher)
            _write_all(tmp_fd, memoryview(ref_logits_le).cast("B"), pkg_hasher)

            remaining = weights_size
            while remaining > 0:
                chunk = os.read(weights_fd, min(_CHUNK_BYTES, remaining))
                if not chunk:
                    raise TrainingPackageError(
                        "Weights file changed or truncated during package write."
                    )
                weights_hasher.update(chunk)
                _write_all(tmp_fd, chunk, pkg_hasher)
                remaining -= len(chunk)
            if os.read(weights_fd, 1):
                raise TrainingPackageError("Weights file grew during package write.")
            verify_weights_stable()
            if not hmac.compare_digest(weights_hasher.hexdigest(), clean_card["weights_sha256"]):
                raise TrainingPackageError(
                    "Weights file changed between validation and package write."
                )

            seal()

    return pkg_hasher.hexdigest()


def inspect_package(path: Path) -> dict[str, Any]:
    """Safely validate a ``.locicells`` package without extracting files or running ONNX."""
    target_path = _checked_path(path)
    with _open_verified_regular_file(
        target_path,
        max_bytes=PACKAGE_LIMIT,
        label="package",
    ) as (fd, file_size, verify_stable):
        if file_size < HEADER_SIZE:
            raise TrainingPackageError("Package file is truncated.")

        pkg_hasher = hashlib.sha256()
        raw_header = _read_exact_checked(fd, HEADER_SIZE, pkg_hasher)
        manifest_len, ref_logits_len, weights_len = _parse_package_header(raw_header, file_size)

        manifest_bytes = _read_exact_checked(fd, manifest_len, pkg_hasher)
        clean_card, verification, raw_image, _ = _parse_and_validate_manifest(
            manifest_bytes,
            weights_len=weights_len,
        )

        ref_logits_bytes = _read_exact_checked(fd, ref_logits_len, pkg_hasher)
        _parse_ref_logits(
            ref_logits_bytes,
            verification,
            clean_card["config"],
            raw_image.shape,
        )

        _stream_validate_embedded_weights(
            fd,
            weights_len=weights_len,
            card=clean_card,
            pkg_hasher=pkg_hasher,
        )

        if os.read(fd, 1):
            raise TrainingPackageError("Package file grew while being read.")
        verify_stable()

    return {
        "card": _copy_card(clean_card),
        "sha256": pkg_hasher.hexdigest(),
        "bytes": file_size,
    }


def import_package(path: Path, *, sha256: str, destination: Path) -> dict[str, Any]:
    """Verify package digest, validate extracted weights, recheck ONNX, and publish."""
    source_path = _checked_path(path)
    expected_sha256 = _checked_sha256(sha256, "package sha256")
    dest_path = _checked_path(destination)

    # Reject existing destination or symlinked parent early.
    with (
        _destination(dest_path) as parent,
        _open_verified_regular_file(
            source_path,
            max_bytes=PACKAGE_LIMIT,
            label="package",
        ) as (pkg_fd, file_size, verify_pkg_stable),
    ):
        pkg_hasher = hashlib.sha256()
        bytes_read = 0

        if file_size < HEADER_SIZE:
            _drain_and_check_package_digest(
                pkg_fd,
                hasher=pkg_hasher,
                bytes_read=0,
                expected_size=file_size,
                expected_sha256=expected_sha256,
                verify_stable=verify_pkg_stable,
            )
            raise TrainingPackageError("Package file is truncated.")

        raw_header = _read_exact_checked(pkg_fd, HEADER_SIZE, pkg_hasher)
        bytes_read += HEADER_SIZE

        parse_error: TrainingPackageError | None = None
        clean_card: dict[str, Any] | None = None
        verification: dict[str, Any] | None = None
        raw_image: np.ndarray | None = None
        plane: np.ndarray | None = None
        ref_logits: np.ndarray | None = None
        weights_len = 0

        try:
            manifest_len, ref_logits_len, weights_len = _parse_package_header(raw_header, file_size)
            manifest_bytes = _read_exact_checked(pkg_fd, manifest_len, pkg_hasher)
            bytes_read += manifest_len
            clean_card, verification, raw_image, plane = _parse_and_validate_manifest(
                manifest_bytes,
                weights_len=weights_len,
            )
            ref_logits_bytes = _read_exact_checked(pkg_fd, ref_logits_len, pkg_hasher)
            bytes_read += ref_logits_len
            ref_logits = _parse_ref_logits(
                ref_logits_bytes,
                verification,
                clean_card["config"],
                raw_image.shape,
            )
        except TrainingPackageError as exc:
            parse_error = exc

        if parse_error is not None:
            _drain_and_check_package_digest(
                pkg_fd,
                hasher=pkg_hasher,
                bytes_read=bytes_read,
                expected_size=file_size,
                expected_sha256=expected_sha256,
                verify_stable=verify_pkg_stable,
            )
            raise parse_error

        assert clean_card is not None
        assert verification is not None
        assert raw_image is not None
        assert plane is not None
        assert ref_logits is not None

        config = clean_card["config"]
        expected_header = _expected_weights_header(clean_card)

        weights_hasher = hashlib.sha256()
        with _staged_output(
            dest_path,
            parent,
            prefix="loci-import",
            size=weights_len,
            label="weights",
            hasher=weights_hasher,
        ) as (tmp_fd, seal):
            remaining = weights_len
            while remaining > 0:
                chunk = os.read(pkg_fd, min(_CHUNK_BYTES, remaining))
                if not chunk:
                    raise TrainingPackageError(
                        "Package file changed or truncated while reading weights."
                    )
                pkg_hasher.update(chunk)
                _write_all(tmp_fd, chunk, weights_hasher)
                remaining -= len(chunk)
                bytes_read += len(chunk)

            if bytes_read != file_size or os.read(pkg_fd, 1):
                raise TrainingPackageError("Package file size changed during import.")
            verify_pkg_stable()

            if not hmac.compare_digest(pkg_hasher.hexdigest(), expected_sha256):
                raise TrainingPackageError("Package file SHA-256 digest mismatch.")
            if not hmac.compare_digest(weights_hasher.hexdigest(), clean_card["weights_sha256"]):
                raise TrainingPackageError(
                    "Embedded weights SHA-256 digest disagrees with model card."
                )

            tmp_path = seal()
            try:
                if tmp_path is None:
                    # NTFS denies reopening a write/delete-locked stage. Apply the
                    # same bounded parser, architecture and exact card header checks.
                    arrays, loaded_header = _read_tensor_payload(
                        tmp_fd,
                        weights_len,
                        clean_card["weights_sha256"],
                        WEIGHT_LIMIT,
                        verify_pkg_stable,
                    )
                    validate_weights(arrays, config["architecture"])
                else:
                    arrays, loaded_header = load_weights(
                        tmp_path,
                        clean_card["weights_sha256"],
                        config["architecture"],
                    )
            except ValueError as exc:
                raise TrainingPackageError(str(exc)) from exc

            if not _exact_equal(loaded_header, expected_header):
                raise TrainingPackageError("Imported weights metadata disagrees with model card.")

            actual_logits = _run_disposable_onnx_probe(config, arrays, plane)
            del arrays
            if not bool(np.allclose(actual_logits, ref_logits, rtol=LOGITS_RTOL, atol=LOGITS_ATOL)):
                raise TrainingPackageError(
                    "Imported model ONNX self-test logits exceeded tolerance."
                )

            actual_labels, actual_objects = _decode_reference_labels(
                actual_logits,
                config,
                raw_image.shape,
            )
            if (
                not hmac.compare_digest(pixel_hash(actual_labels), verification["labels_sha256"])
                or actual_objects != verification["objects"]
            ):
                raise TrainingPackageError(
                    "Imported model ONNX self-test labels did not match reference exactly."
                )

    return _copy_card(clean_card)


__all__ = [
    "CARD_KEYS",
    "CARD_SCHEMA",
    "FOREGROUND_THRESHOLD",
    "HEADER_SIZE",
    "LOGITS_ATOL",
    "LOGITS_RTOL",
    "MAX_MANIFEST_BYTES",
    "PACKAGE_LIMIT",
    "PACKAGE_MAGIC",
    "PACKAGE_SCHEMA",
    "PROBE_ID",
    "PROBE_SIDE",
    "REF_LOGITS_BYTES",
    "REF_LOGITS_SHAPE",
    "TrainingPackageError",
    "import_package",
    "inspect_package",
    "write_package",
]
