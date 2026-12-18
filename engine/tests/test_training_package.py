"""Targeted regression tests for loci_engine.training_package (.locicells)."""

from __future__ import annotations

import builtins
import errno
import hashlib
import json
import os
import pickle
import stat
import struct
import subprocess
import sys
import zipfile
from pathlib import Path
from typing import Any

import numpy as np
import pytest

from loci_engine import training_checkpoint as chk
from loci_engine import training_config as tc
from loci_engine import training_graph as tg
from loci_engine import training_package as tp
from loci_engine import training_pixels as px
from loci_engine.training_tensors import write_tensors


def _hex64(tag: str) -> str:
    return hashlib.sha256(tag.encode()).hexdigest()


def _config(**overrides: Any) -> dict[str, Any]:
    cfg = dict(tc.DEFAULTS)
    cfg.update(patch_size=64, epochs=5, diameter_px=12, min_area_px=10)
    cfg.update(overrides)
    return tc.settings(cfg)


def _cell_weights(architecture: str = "compact", *, seed: int = 11) -> dict[str, np.ndarray]:
    """Deterministic finite weights whose probe output yields segmented cell objects."""
    rng = np.random.default_rng(seed)
    weights: dict[str, np.ndarray] = {}
    for name, shape in tg.expected_weight_shapes(architecture).items():
        if name.endswith(".1.weight") and not name.startswith("head.1."):
            arr = np.ones(shape, dtype=np.float32)
        elif name.endswith(".1.bias") and not name.startswith("head.1."):
            arr = np.zeros(shape, dtype=np.float32)
        elif name == "head.1.bias":
            # Positive foreground bias with negative border bias yields real watershed objects.
            arr = np.array([1.2, -2.0, 0.0, 0.0], dtype=np.float32)
        elif name == "head.1.weight":
            arr = rng.normal(0.0, 0.12, size=shape).astype(np.float32)
        else:
            fan_in = float(np.prod(shape[1:]))
            scale = float(np.sqrt(2.0 / max(fan_in, 1.0))) * 0.15
            arr = rng.normal(0.0, scale, size=shape).astype(np.float32)
        weights[name] = np.ascontiguousarray(arr, dtype=np.float32)
    return weights


def _weights_header(
    config: dict[str, Any],
    *,
    epoch: int = 3,
    plan_sha256: str | None = None,
    runtime_sha256: str | None = None,
    **overrides: str,
) -> dict[str, str]:
    header = {
        "role": "weights",
        "adapter": tc.ADAPTER,
        "architecture": config["architecture"],
        "transform": tc.TRANSFORM,
        "plan_sha256": plan_sha256 or _hex64("plan"),
        "runtime_sha256": runtime_sha256 or _hex64("runtime"),
        "epoch": str(epoch),
    }
    header.update(overrides)
    return header


def _write_weights_fixture(
    path: Path,
    config: dict[str, Any],
    *,
    weights: dict[str, np.ndarray] | None = None,
    epoch: int = 3,
    plan_sha256: str | None = None,
    runtime_sha256: str | None = None,
    header_overrides: dict[str, str] | None = None,
) -> tuple[str, dict[str, Any]]:
    arrays = _cell_weights(config["architecture"]) if weights is None else weights
    plan_sha = plan_sha256 or _hex64("plan")
    runtime_sha = runtime_sha256 or _hex64("runtime")
    header = _weights_header(
        config,
        epoch=epoch,
        plan_sha256=plan_sha,
        runtime_sha256=runtime_sha,
        **(header_overrides or {}),
    )
    weights_sha = write_tensors(path, arrays, metadata=header)
    card: dict[str, Any] = {
        "schema": tp.CARD_SCHEMA,
        "name": "Brightfield Lab Model v1",
        "config": dict(config),
        "weights_sha256": weights_sha,
        "epoch": epoch,
        "plan_sha256": plan_sha,
        "runtime_sha256": runtime_sha,
        "split_sha256": _hex64("split"),
        "parent_sha256": None,
        "exploratory": False,
        "teacher_fields": 0,
        "train_fields": 4,
        "validation_fields": 2,
        "rights": {
            "private_training": True,
            "remote_training": False,
            "export_weights": True,
            "basis": "Internal lab protocol approved for weight sharing within group",
        },
    }
    return weights_sha, card


def _unpack_package(raw: bytes) -> tuple[dict[str, Any], np.ndarray, bytes]:
    magic, manifest_len, ref_logits_len, weights_len = struct.unpack(
        tp._HEADER_FMT, raw[: tp.HEADER_SIZE]
    )
    assert magic == tp.PACKAGE_MAGIC
    off = tp.HEADER_SIZE
    manifest = json.loads(raw[off : off + manifest_len].decode("utf-8"))
    off += manifest_len
    ref_logits = np.frombuffer(raw[off : off + ref_logits_len], dtype="<f4").reshape(
        tp.REF_LOGITS_SHAPE
    )
    off += ref_logits_len
    weights_bytes = raw[off : off + weights_len]
    assert off + weights_len == len(raw)
    return manifest, ref_logits.copy(), weights_bytes


def _repack_package(
    manifest_bytes: bytes,
    ref_logits: np.ndarray,
    weights_bytes: bytes,
    *,
    magic: bytes = tp.PACKAGE_MAGIC,
) -> bytes:
    logits_bytes = np.ascontiguousarray(ref_logits, dtype="<f4").tobytes()
    header = struct.pack(
        tp._HEADER_FMT,
        magic,
        len(manifest_bytes),
        len(logits_bytes),
        len(weights_bytes),
    )
    return header + manifest_bytes + logits_bytes + weights_bytes


def _require_onnx() -> None:
    pytest.importorskip("onnx")
    pytest.importorskip("onnxruntime")


def test_import_does_not_eagerly_load_torch_or_onnx() -> None:
    engine_src = Path(tp.__file__).resolve().parents[1]
    env = {
        **os.environ,
        "PYTHONPATH": str(engine_src),
        "PYTHONDONTWRITEBYTECODE": "1",
    }
    code = (
        "import sys\n"
        "import loci_engine.training_package as tp\n"
        "assert 'torch' not in sys.modules\n"
        "assert 'onnx' not in sys.modules\n"
        "assert 'onnxruntime' not in sys.modules\n"
        "assert tp.CARD_SCHEMA == 'loci.cell-model-card/v1'\n"
    )
    completed = subprocess.run(
        [sys.executable, "-B", "-c", code],
        env=env,
        capture_output=True,
        text=True,
        check=False,
    )
    assert completed.returncode == 0, completed.stderr


def test_roundtrip_write_inspect_import_with_nonempty_objects_and_no_paths(
    tmp_path: Path,
) -> None:
    _require_onnx()
    config = _config(patch_size=64, downsample=1, diameter_px=12, min_area_px=10)
    weights_path = tmp_path / "weights.safetensors"
    weights_sha, card = _write_weights_fixture(weights_path, config)
    card["parent_sha256"] = _hex64("parent")
    card["exploratory"] = True
    card["teacher_fields"] = 2

    pkg_path = tmp_path / "cell-model.locicells"
    pkg_sha = tp.write_package(pkg_path, weights_path, card)
    raw = pkg_path.read_bytes()

    assert pkg_sha == hashlib.sha256(raw).hexdigest()
    if os.name == "posix":
        assert stat.S_IMODE(pkg_path.stat().st_mode) == 0o600

    # Package manifest records full decoder identity, reference hashes, and nonzero objects.
    manifest, ref_logits, embedded_weights = _unpack_package(raw)
    assert manifest["schema"] == tp.PACKAGE_SCHEMA
    assert manifest["decoder"]["decoder"] == tc.DECODER
    assert manifest["decoder"]["transform"] == tc.TRANSFORM
    assert manifest["decoder"]["adapter"] == tc.ADAPTER
    assert manifest["decoder"]["onnx_opset"] == tg.ONNX_OPSET_VERSION
    assert manifest["decoder"]["onnx_ir"] == tg.ONNX_IR_VERSION
    assert manifest["decoder"]["output_channels"] == list(tg.OUTPUT_CHANNELS)
    assert manifest["verification"]["objects"] > 0
    assert manifest["verification"]["rtol"] == tp.LOGITS_RTOL
    assert manifest["verification"]["atol"] == tp.LOGITS_ATOL
    assert embedded_weights == weights_path.read_bytes()
    assert ref_logits.shape == tp.REF_LOGITS_SHAPE

    # No local filesystem paths leak into the package bytes.
    assert str(tmp_path).encode("utf-8") not in raw
    assert b"weights.safetensors" not in raw

    inspected = tp.inspect_package(pkg_path)
    assert set(inspected) == {"card", "sha256", "bytes"}
    assert inspected["sha256"] == pkg_sha
    assert inspected["bytes"] == len(raw)
    assert inspected["card"] == card
    assert inspected["card"] is not card

    dest_path = tmp_path / "imported.safetensors"
    imported_card = tp.import_package(pkg_path, sha256=pkg_sha, destination=dest_path)
    assert imported_card == card
    assert dest_path.read_bytes() == weights_path.read_bytes()
    if os.name == "posix":
        assert stat.S_IMODE(dest_path.stat().st_mode) == 0o600

    loaded_arrays, loaded_header = chk.load_weights(dest_path, weights_sha, config["architecture"])
    assert loaded_header["epoch"] == str(card["epoch"])
    assert set(loaded_arrays) == set(tg.expected_weight_shapes(config["architecture"]))
    assert sorted(p.name for p in tmp_path.iterdir()) == [
        "cell-model.locicells",
        "imported.safetensors",
        "weights.safetensors",
    ]


def test_roundtrip_downsampled_and_larger_patch_size(tmp_path: Path) -> None:
    _require_onnx()
    config = _config(patch_size=128, downsample=2, diameter_px=16, min_area_px=16)
    weights_path = tmp_path / "weights.safetensors"
    _, card = _write_weights_fixture(weights_path, config)
    card["rights"]["remote_training"] = True

    pkg_path = tmp_path / "ds2.locicells"
    pkg_sha = tp.write_package(pkg_path, weights_path, card)
    inspected = tp.inspect_package(pkg_path)
    assert inspected["sha256"] == pkg_sha

    dest_path = tmp_path / "ds2-out.safetensors"
    imported = tp.import_package(pkg_path, sha256=pkg_sha, destination=dest_path)
    assert imported == card
    assert dest_path.read_bytes() == weights_path.read_bytes()


def test_inspect_works_without_onnx_while_write_and_import_fail_closed(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _require_onnx()
    config = _config()
    weights_path = tmp_path / "weights.safetensors"
    _, card = _write_weights_fixture(weights_path, config)
    pkg_path = tmp_path / "model.locicells"
    pkg_sha = tp.write_package(pkg_path, weights_path, card)

    real_import = builtins.__import__

    def block_onnx(name: str, *args: object, **kwargs: object) -> object:
        if name in {"onnx", "onnxruntime"} or name.startswith(("onnx.", "onnxruntime.")):
            raise ImportError("simulated missing onnx")
        return real_import(name, *args, **kwargs)

    monkeypatch.setattr(builtins, "__import__", block_onnx)

    # inspect_package does not require ONNX or extract any files.
    info = tp.inspect_package(pkg_path)
    assert info["sha256"] == pkg_sha
    assert info["card"] == card

    # write_package and import_package must fail closed when ONNX is unavailable.
    with pytest.raises(RuntimeError, match="onnx"):
        tp.write_package(tmp_path / "second.locicells", weights_path, card)
    assert not (tmp_path / "second.locicells").exists()

    dest_path = tmp_path / "no-onnx.safetensors"
    with pytest.raises(RuntimeError, match="onnx"):
        tp.import_package(pkg_path, sha256=pkg_sha, destination=dest_path)
    assert not dest_path.exists()
    assert not any(p.name.startswith(".loci-") for p in tmp_path.iterdir())


def test_self_test_tolerance_and_exact_labels_on_import(tmp_path: Path) -> None:
    _require_onnx()
    config = _config()
    weights_path = tmp_path / "weights.safetensors"
    _, card = _write_weights_fixture(weights_path, config)
    pkg_path = tmp_path / "orig.locicells"
    tp.write_package(pkg_path, weights_path, card)
    manifest, ref_logits, weights_bytes = _unpack_package(pkg_path.read_bytes())

    # 1. Small perturbation within rtol=5e-4, atol=5e-5 with unchanged labels succeeds.
    within = ref_logits + np.float32(1e-5)
    raw_shape = (tp.PROBE_SIDE, tp.PROBE_SIDE)
    within_labels = px.decode(within, config, raw_shape)
    assert px.pixel_hash(within_labels) == manifest["verification"]["labels_sha256"]

    m_within = json.loads(json.dumps(manifest))
    m_within["verification"]["logits_sha256"] = px.pixel_hash(within)
    within_bytes = _repack_package(
        json.dumps(m_within, sort_keys=True, separators=(",", ":")).encode("ascii"),
        within,
        weights_bytes,
    )
    within_pkg = tmp_path / "within.locicells"
    within_pkg.write_bytes(within_bytes)
    within_sha = hashlib.sha256(within_bytes).hexdigest()
    assert tp.inspect_package(within_pkg)["sha256"] == within_sha
    assert (
        tp.import_package(
            within_pkg,
            sha256=within_sha,
            destination=tmp_path / "within.safetensors",
        )
        == card
    )

    # 2. Perturbation beyond tolerance fails import even if package & manifest hashes agree.
    outside = ref_logits + np.float32(5e-3)
    outside_labels = px.decode(outside, config, raw_shape)
    m_outside = json.loads(json.dumps(manifest))
    m_outside["verification"]["logits_sha256"] = px.pixel_hash(outside)
    m_outside["verification"]["labels_sha256"] = px.pixel_hash(outside_labels)
    m_outside["verification"]["objects"] = int(np.count_nonzero(np.unique(outside_labels)))
    outside_bytes = _repack_package(
        json.dumps(m_outside, sort_keys=True, separators=(",", ":")).encode("ascii"),
        outside,
        weights_bytes,
    )
    outside_pkg = tmp_path / "outside.locicells"
    outside_pkg.write_bytes(outside_bytes)
    outside_sha = hashlib.sha256(outside_bytes).hexdigest()
    assert tp.inspect_package(outside_pkg)["sha256"] == outside_sha
    with pytest.raises(tp.TrainingPackageError, match="tolerance"):
        tp.import_package(
            outside_pkg,
            sha256=outside_sha,
            destination=tmp_path / "outside.safetensors",
        )
    assert not (tmp_path / "outside.safetensors").exists()

    # 3. Logits within tolerance but different decoded labels fails exact label check.
    borderline = _cell_weights("compact")
    borderline["head.1.weight"].fill(0.0)
    borderline["head.1.bias"] = np.array([-1e-5, -2.0, 0.0, 0.0], dtype=np.float32)
    b_weights = tmp_path / "border.safetensors"
    _, b_card = _write_weights_fixture(b_weights, config, weights=borderline)
    b_pkg = tmp_path / "border.locicells"
    tp.write_package(b_pkg, b_weights, b_card)
    bm, bl, bw = _unpack_package(b_pkg.read_bytes())

    flipped = bl.copy()
    flipped[0] = np.float32(1e-5)  # diff is 2e-5 (< atol 5e-5), crosses fg=0.5 threshold!
    flipped_labels = px.decode(flipped, config, raw_shape)
    assert px.pixel_hash(flipped_labels) != bm["verification"]["labels_sha256"]
    bm["verification"]["logits_sha256"] = px.pixel_hash(flipped)
    bm["verification"]["labels_sha256"] = px.pixel_hash(flipped_labels)
    bm["verification"]["objects"] = int(np.count_nonzero(np.unique(flipped_labels)))
    flipped_bytes = _repack_package(
        json.dumps(bm, sort_keys=True, separators=(",", ":")).encode("ascii"),
        flipped,
        bw,
    )
    flipped_pkg = tmp_path / "flipped.locicells"
    flipped_pkg.write_bytes(flipped_bytes)
    flipped_sha = hashlib.sha256(flipped_bytes).hexdigest()
    with pytest.raises(tp.TrainingPackageError, match="labels"):
        tp.import_package(
            flipped_pkg,
            sha256=flipped_sha,
            destination=tmp_path / "flipped.safetensors",
        )
    assert not (tmp_path / "flipped.safetensors").exists()


def test_card_validation_and_rights_enforcement(tmp_path: Path) -> None:
    config = _config()
    weights_path = tmp_path / "weights.safetensors"
    _, base_card = _write_weights_fixture(weights_path, config)

    bad_cards: list[dict[str, Any]] = [
        {**base_card, "schema": "loci.cell-model-card/v2"},
        {**base_card, "extra": 1},
        {k: v for k, v in base_card.items() if k != "split_sha256"},
        {**base_card, "name": "bad/path"},
        {**base_card, "name": "model.safetensors"},
        {**base_card, "name": " padded "},
        {**base_card, "config": {**config, "epochs": 0}},
        {**base_card, "weights_sha256": base_card["weights_sha256"].upper()},
        {**base_card, "plan_sha256": "deadbeef"},
        {**base_card, "runtime_sha256": 123},
        {**base_card, "split_sha256": "g" * 64},
        {**base_card, "parent_sha256": "not-a-hash"},
        {**base_card, "epoch": 0},
        {**base_card, "epoch": config["epochs"] + 1},
        {**base_card, "epoch": True},
        {**base_card, "exploratory": 1},
        {**base_card, "teacher_fields": -1},
        {**base_card, "teacher_fields": 4097},
        {**base_card, "teacher_fields": True},
        {**base_card, "train_fields": 0},
        {**base_card, "train_fields": 4097},
        {**base_card, "validation_fields": -1},
        {**base_card, "validation_fields": 4097},
        {**base_card, "rights": {**base_card["rights"], "export_weights": False}},
        {**base_card, "rights": {**base_card["rights"], "private_training": False}},
        {**base_card, "rights": {**base_card["rights"], "basis": "/abs/path/policy"}},
        {**base_card, "rights": {**base_card["rights"], "commercial": True}},
    ]

    for idx, bad in enumerate(bad_cards):
        out = tmp_path / f"bad-{idx}.locicells"
        with pytest.raises(tp.TrainingPackageError):
            tp.write_package(out, weights_path, bad)
        assert not out.exists()


def test_rejects_weights_header_and_digest_disagreement(tmp_path: Path) -> None:
    config = _config()
    weights_path = tmp_path / "weights.safetensors"
    _, card = _write_weights_fixture(weights_path, config, epoch=3)

    # Card disagrees with weights header (epoch / plan / runtime) or weights digest.
    for field, value in (
        ("epoch", 2),
        ("plan_sha256", _hex64("other-plan")),
        ("runtime_sha256", _hex64("other-runtime")),
        ("weights_sha256", _hex64("wrong-weights")),
    ):
        bad_card = {**card, field: value}
        with pytest.raises(tp.TrainingPackageError):
            tp.write_package(tmp_path / f"mismatch-{field}.locicells", weights_path, bad_card)

    # Incompatible weights header metadata rejected via load_weights.
    bad_w = tmp_path / "bad-header.safetensors"
    _, bad_header_card = _write_weights_fixture(
        bad_w, config, header_overrides={"role": "checkpoint"}
    )
    with pytest.raises(tp.TrainingPackageError):
        tp.write_package(tmp_path / "bad-role.locicells", bad_w, bad_header_card)


def test_rejects_renamed_untrusted_payloads_duplicate_keys_and_unbounded(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _require_onnx()
    config = _config()
    weights_path = tmp_path / "weights.safetensors"
    _, card = _write_weights_fixture(weights_path, config)
    pkg_path = tmp_path / "valid.locicells"
    pkg_sha = tp.write_package(pkg_path, weights_path, card)
    raw = pkg_path.read_bytes()
    manifest, ref_logits, weights_bytes = _unpack_package(raw)

    # Renamed untrusted payloads: safetensors, zip, pickle, raw json, random bytes, truncated.
    zip_path = tmp_path / "renamed-zip.locicells"
    with zipfile.ZipFile(zip_path, "w") as zf:
        zf.writestr("manifest.json", "{}")
    renamed_payloads = [
        ("safetensors", weights_path.read_bytes()),
        ("pickle", pickle.dumps({"evil": 1})),
        ("json", json.dumps(manifest).encode("utf-8")),
        ("onnx-like", b"\x08\x08\x12\x0bloci-engine"),
        ("truncated", raw[:16]),
        ("trailing-byte", raw + b"\x00"),
    ]
    for label, payload in renamed_payloads:
        p = tmp_path / f"renamed-{label}.locicells"
        p.write_bytes(payload)
        p_sha = hashlib.sha256(payload).hexdigest()
        with pytest.raises(tp.TrainingPackageError):
            tp.inspect_package(p)
        with pytest.raises(tp.TrainingPackageError):
            tp.import_package(p, sha256=p_sha, destination=tmp_path / f"out-{label}.safetensors")
    with pytest.raises(tp.TrainingPackageError):
        tp.inspect_package(zip_path)

    # Wrong package sha256 on valid package.
    with pytest.raises(tp.TrainingPackageError, match="SHA-256"):
        tp.import_package(
            pkg_path,
            sha256=_hex64("wrong-package-sha"),
            destination=tmp_path / "wrong-sha.safetensors",
        )
    assert not (tmp_path / "wrong-sha.safetensors").exists()

    # Duplicate JSON key in manifest.
    manifest_text = json.dumps(manifest, sort_keys=True, separators=(",", ":"))
    dup_manifest = (manifest_text[:-1] + ',"schema":"' + tp.PACKAGE_SCHEMA + '"}').encode("ascii")
    dup_bytes = _repack_package(dup_manifest, ref_logits, weights_bytes)
    dup_pkg = tmp_path / "dup-key.locicells"
    dup_pkg.write_bytes(dup_bytes)
    dup_sha = hashlib.sha256(dup_bytes).hexdigest()
    with pytest.raises(tp.TrainingPackageError, match="Duplicate"):
        tp.inspect_package(dup_pkg)
    with pytest.raises(tp.TrainingPackageError, match="Duplicate"):
        tp.import_package(dup_pkg, sha256=dup_sha, destination=tmp_path / "dup.safetensors")

    # Decoder identity tampering rejected on both inspect and import.
    tampered_decoder = json.loads(json.dumps(manifest))
    tampered_decoder["decoder"]["decoder"] = "loci.custom-decoder/v9"
    td_bytes = _repack_package(
        json.dumps(tampered_decoder, sort_keys=True, separators=(",", ":")).encode("ascii"),
        ref_logits,
        weights_bytes,
    )
    td_pkg = tmp_path / "bad-decoder.locicells"
    td_pkg.write_bytes(td_bytes)
    td_sha = hashlib.sha256(td_bytes).hexdigest()
    with pytest.raises(tp.TrainingPackageError, match="decoder"):
        tp.inspect_package(td_pkg)
    with pytest.raises(tp.TrainingPackageError, match="decoder"):
        tp.import_package(td_pkg, sha256=td_sha, destination=tmp_path / "td.safetensors")

    # Malformed embedded tensor (NaN weight) rejected even when all hashes match.
    st_header_len = struct.unpack("<Q", weights_bytes[:8])[0]
    nan_weights = bytearray(weights_bytes)
    nan_offset = 8 + st_header_len
    nan_weights[nan_offset : nan_offset + 4] = struct.pack("<f", float("nan"))
    nan_weights_bytes = bytes(nan_weights)
    nan_manifest = json.loads(json.dumps(manifest))
    nan_w_sha = hashlib.sha256(nan_weights_bytes).hexdigest()
    nan_manifest["card"]["weights_sha256"] = nan_w_sha
    nan_manifest["weights"]["sha256"] = nan_w_sha
    nan_bytes = _repack_package(
        json.dumps(nan_manifest, sort_keys=True, separators=(",", ":")).encode("ascii"),
        ref_logits,
        nan_weights_bytes,
    )
    nan_pkg = tmp_path / "nan-weights.locicells"
    nan_pkg.write_bytes(nan_bytes)
    nan_sha = hashlib.sha256(nan_bytes).hexdigest()
    with pytest.raises(tp.TrainingPackageError, match="non-finite"):
        tp.inspect_package(nan_pkg)
    with pytest.raises(tp.TrainingPackageError, match="non-finite"):
        tp.import_package(nan_pkg, sha256=nan_sha, destination=tmp_path / "nan.safetensors")

    # Malformed embedded safetensors: wrong tensor shape/dtype and disagreeing metadata header.
    wrong_tensor_path = tmp_path / "wrong-shape.safetensors"
    bad_arrays = _cell_weights("compact")
    bad_arrays["head.1.bias"] = np.zeros((4,), dtype=np.float64)
    wrong_w_sha = write_tensors(
        wrong_tensor_path,
        bad_arrays,
        metadata=_weights_header(config, epoch=card["epoch"]),
    )
    wrong_w_bytes = wrong_tensor_path.read_bytes()
    wrong_m = json.loads(json.dumps(manifest))
    wrong_m["card"]["weights_sha256"] = wrong_w_sha
    wrong_m["weights"]["sha256"] = wrong_w_sha
    wrong_m["weights"]["bytes"] = len(wrong_w_bytes)
    wrong_bytes = _repack_package(
        json.dumps(wrong_m, sort_keys=True, separators=(",", ":")).encode("ascii"),
        ref_logits,
        wrong_w_bytes,
    )
    wrong_pkg = tmp_path / "wrong-dtype.locicells"
    wrong_pkg.write_bytes(wrong_bytes)
    wrong_sha = hashlib.sha256(wrong_bytes).hexdigest()
    with pytest.raises(tp.TrainingPackageError):
        tp.inspect_package(wrong_pkg)
    with pytest.raises(tp.TrainingPackageError):
        tp.import_package(wrong_pkg, sha256=wrong_sha, destination=tmp_path / "wd.safetensors")

    # Non-finite reference logits and non-standard JSON constant (NaN) in manifest rejected.
    nan_ref = ref_logits.copy()
    nan_ref[0, 0, 0] = np.float32("nan")
    nan_ref_m = json.loads(json.dumps(manifest))
    nan_ref_m["verification"]["logits_sha256"] = px.pixel_hash(nan_ref)
    nan_ref_bytes = _repack_package(
        json.dumps(nan_ref_m, sort_keys=True, separators=(",", ":")).encode("ascii"),
        nan_ref,
        weights_bytes,
    )
    nan_ref_pkg = tmp_path / "nan-ref.locicells"
    nan_ref_pkg.write_bytes(nan_ref_bytes)
    with pytest.raises(tp.TrainingPackageError, match="non-finite"):
        tp.inspect_package(nan_ref_pkg)

    nan_json_manifest = manifest_text.replace(
        f'"rtol":{tp.LOGITS_RTOL}',
        '"rtol":NaN',
    ).encode("ascii")
    nan_json_pkg = tmp_path / "nan-json.locicells"
    nan_json_pkg.write_bytes(_repack_package(nan_json_manifest, ref_logits, weights_bytes))
    with pytest.raises(tp.TrainingPackageError, match="JSON constant"):
        tp.inspect_package(nan_json_pkg)

    # Unbounded input rejected immediately against PACKAGE_LIMIT.
    monkeypatch.setattr(tp, "PACKAGE_LIMIT", len(raw) - 1)
    with pytest.raises(tp.TrainingPackageError, match="exceeds limit"):
        tp.inspect_package(pkg_path)
    with pytest.raises(tp.TrainingPackageError, match="exceeds limit"):
        tp.import_package(pkg_path, sha256=pkg_sha, destination=tmp_path / "unbounded.safetensors")


def test_rejects_symlinks_traversal_hardlinks_overwrite_and_races(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _require_onnx()
    config = _config()
    weights_path = tmp_path / "weights.safetensors"
    _, card = _write_weights_fixture(weights_path, config)
    pkg_path = tmp_path / "model.locicells"
    pkg_sha = tp.write_package(pkg_path, weights_path, card)

    # Path traversal and non-Path arguments.
    with pytest.raises(tp.TrainingPackageError):
        tp.inspect_package(tmp_path / ".." / pkg_path.name)
    with pytest.raises(tp.TrainingPackageError):
        tp.inspect_package("not-a-path")  # type: ignore[arg-type]
    with pytest.raises(tp.TrainingPackageError):
        tp.write_package(tmp_path / ".." / "escape.locicells", weights_path, card)
    with pytest.raises(tp.TrainingPackageError):
        tp.import_package(
            pkg_path,
            sha256=pkg_sha,
            destination=tmp_path / ".." / "escape.safetensors",
        )

    if os.name == "nt":
        import _winapi

        link_dir = tmp_path / "linkdir"
        real_dir = tmp_path / "real"
        real_dir.mkdir()
        _winapi.CreateJunction(str(real_dir), str(link_dir))
        (real_dir / pkg_path.name).write_bytes(pkg_path.read_bytes())
        with pytest.raises((tp.TrainingPackageError, OSError)):
            tp.inspect_package(link_dir / pkg_path.name)
        with pytest.raises((tp.TrainingPackageError, OSError)):
            tp.write_package(link_dir / "out.locicells", weights_path, card)
        with pytest.raises((tp.TrainingPackageError, OSError)):
            tp.import_package(pkg_path, sha256=pkg_sha, destination=link_dir / "out.safetensors")
        assert list(real_dir.iterdir()) == [real_dir / pkg_path.name]
    else:
        # Symlinks (file, dangling target, parent directory).
        sym_pkg = tmp_path / "link.locicells"
        sym_pkg.symlink_to(pkg_path)
        with pytest.raises(tp.TrainingPackageError, match="symbolic link"):
            tp.inspect_package(sym_pkg)
        with pytest.raises(tp.TrainingPackageError, match="symbolic link"):
            tp.import_package(sym_pkg, sha256=pkg_sha, destination=tmp_path / "sym-in.safetensors")

        dangling = tmp_path / "dangling.safetensors"
        dangling.symlink_to(tmp_path / "never.safetensors")
        with pytest.raises(tp.TrainingPackageError, match="symbolic link"):
            tp.import_package(pkg_path, sha256=pkg_sha, destination=dangling)
        with pytest.raises(tp.TrainingPackageError, match="symbolic link"):
            tp.write_package(dangling, weights_path, card)

        real_dir = tmp_path / "real"
        real_dir.mkdir()
        link_dir = tmp_path / "linkdir"
        link_dir.symlink_to(real_dir)
        with pytest.raises(tp.TrainingPackageError, match="symbolic link"):
            tp.write_package(link_dir / "out.locicells", weights_path, card)
        with pytest.raises(tp.TrainingPackageError, match="symbolic link"):
            tp.import_package(pkg_path, sha256=pkg_sha, destination=link_dir / "out.safetensors")

    # Hard-linked package rejected.
    hard_pkg = tmp_path / "hard.locicells"
    os.link(pkg_path, hard_pkg)
    try:
        with pytest.raises(tp.TrainingPackageError, match="hard-linked"):
            tp.inspect_package(hard_pkg)
        with pytest.raises(tp.TrainingPackageError, match="hard-linked"):
            tp.import_package(hard_pkg, sha256=pkg_sha, destination=tmp_path / "hl.safetensors")
    finally:
        hard_pkg.unlink()

    # Overwrite refusal for both write_package and import_package.
    original_pkg = pkg_path.read_bytes()
    with pytest.raises(FileExistsError):
        tp.write_package(pkg_path, weights_path, card)
    assert pkg_path.read_bytes() == original_pkg

    existing_dest = tmp_path / "existing.safetensors"
    existing_dest.write_bytes(b"keep-existing")
    with pytest.raises(FileExistsError):
        tp.import_package(pkg_path, sha256=pkg_sha, destination=existing_dest)
    assert existing_dest.read_bytes() == b"keep-existing"

    # Concurrent creation race right before atomic publish refuses replacement and cleans up.
    if os.name == "nt":
        from loci_engine import windows_files

        api, hook = windows_files, "rename"
    else:
        api, hook = tp, "_rename_noreplace"
    real_rename = getattr(api, hook)
    race_dest = tmp_path / "raced.safetensors"

    def raced_rename(src: Any, dst: Any, **kwargs: Any) -> None:
        race_dest.write_bytes(b"winner")
        real_rename(src, dst, **kwargs)

    monkeypatch.setattr(api, hook, raced_rename)
    with pytest.raises(FileExistsError):
        tp.import_package(pkg_path, sha256=pkg_sha, destination=race_dest)
    assert race_dest.read_bytes() == b"winner"
    assert not any(p.name.startswith(".loci-") for p in tmp_path.iterdir())
    monkeypatch.setattr(api, hook, real_rename)

    # Storage race during write_package (weights file swapped after load_weights).
    real_load = tp.load_weights
    swapped_weights = tmp_path / "swapped.safetensors"
    swapped_weights.write_bytes(weights_path.read_bytes())

    def swap_during_write(path: Path, sha: str, arch: str) -> Any:
        result = real_load(path, sha, arch)
        # Mutate weights file after load_weights returns.
        swapped_weights.write_bytes(b"X" * swapped_weights.stat().st_size)
        return result

    monkeypatch.setattr(tp, "load_weights", swap_during_write)
    raced_pkg = tmp_path / "swapped.locicells"
    if os.name == "nt":
        with pytest.raises(PermissionError) as blocked:
            tp.write_package(raced_pkg, swapped_weights, card)
        assert blocked.value.errno == errno.EACCES
        assert swapped_weights.read_bytes() == weights_path.read_bytes()
    else:
        with pytest.raises(tp.TrainingPackageError, match="changed"):
            tp.write_package(raced_pkg, swapped_weights, card)
    assert not raced_pkg.exists()
    assert not any(p.name.startswith(".loci-") for p in tmp_path.iterdir())
    monkeypatch.setattr(tp, "load_weights", real_load)

    # Storage race during import_package (staged temp file tampered after load_weights).
    def tamper_staged_during_import(path: Path, sha: str, arch: str) -> Any:
        result = real_load(path, sha, arch)
        path.write_bytes(b"tampered")
        return result

    tampered_dest = tmp_path / "tampered-dest.safetensors"
    if os.name == "nt":
        read_payload = tp._read_tensor_payload

        def tamper_locked_stage(fd, *args):
            result = read_payload(fd, *args)
            (stage,) = tmp_path.glob(".loci-*.part")
            with pytest.raises(PermissionError):
                stage.write_bytes(b"tampered")
            # Simulate same-size corruption via the only writable handle.
            os.lseek(fd, 0, os.SEEK_SET)
            os.write(fd, b"tampered")
            return result

        monkeypatch.setattr(tp, "_read_tensor_payload", tamper_locked_stage)
        with pytest.raises(tp.TrainingPackageError, match="checksum changed"):
            tp.import_package(pkg_path, sha256=pkg_sha, destination=tampered_dest)
    else:
        monkeypatch.setattr(tp, "load_weights", tamper_staged_during_import)
        with pytest.raises(tp.TrainingPackageError, match="Staged weights file changed"):
            tp.import_package(pkg_path, sha256=pkg_sha, destination=tampered_dest)
    assert not tampered_dest.exists()
    assert not any(p.name.startswith(".loci-") for p in tmp_path.iterdir())
    monkeypatch.setattr(tp, "load_weights", real_load)

    # Non-regular file (FIFO on POSIX) rejected without blocking.
    if hasattr(os, "mkfifo"):
        fifo_path = tmp_path / "pipe.locicells"
        os.mkfifo(fifo_path)
        with pytest.raises(tp.TrainingPackageError, match="regular file"):
            tp.inspect_package(fifo_path)
        with pytest.raises(tp.TrainingPackageError, match="regular file"):
            tp.import_package(fifo_path, sha256=pkg_sha, destination=tmp_path / "fifo.safetensors")


def test_roundtrip_large_architecture(tmp_path: Path) -> None:
    _require_onnx()
    config = _config(architecture="large", patch_size=64, downsample=1)
    weights_path = tmp_path / "large.safetensors"
    zero_large = {
        name: np.zeros(shape, dtype=np.float32)
        for name, shape in tg.expected_weight_shapes("large").items()
    }
    weights_sha, card = _write_weights_fixture(weights_path, config, weights=zero_large)

    pkg_path = tmp_path / "large.locicells"
    pkg_sha = tp.write_package(pkg_path, weights_path, card)
    inspected = tp.inspect_package(pkg_path)
    assert inspected["sha256"] == pkg_sha
    assert inspected["card"] == card

    dest_path = tmp_path / "large-imported.safetensors"
    imported = tp.import_package(pkg_path, sha256=pkg_sha, destination=dest_path)
    assert imported == card
    assert hashlib.sha256(dest_path.read_bytes()).hexdigest() == weights_sha


@pytest.mark.skipif(os.name != "nt", reason="Requires native NTFS")
def test_windows_package_binary_roundtrip_and_abort(tmp_path, monkeypatch):
    _require_onnx()
    root = tmp_path / "µ 研究"
    root.mkdir()
    weights = root / "weights.safetensors"
    _, card = _write_weights_fixture(weights, _config())
    output = tmp_path / "output"
    output.mkdir()
    package = output / "model.locicells"
    probe = tp._run_disposable_onnx_probe

    def probe_with_pinned_destination(*args):
        with pytest.raises(OSError):
            output.rename(tmp_path / "swapped")
        return probe(*args)

    monkeypatch.setattr(tp, "_run_disposable_onnx_probe", probe_with_pinned_destination)
    sha = tp.write_package(package, weights, card)
    monkeypatch.setattr(tp, "_run_disposable_onnx_probe", probe)
    assert hashlib.sha256(package.read_bytes()).hexdigest() == sha
    assert tp.inspect_package(package)["card"] == card
    destination = root / "selected.safetensors"
    assert tp.import_package(package, sha256=sha, destination=destination) == card
    assert destination.read_bytes() == weights.read_bytes()
    with pytest.raises(tp.TrainingPackageError):
        tp.inspect_package(output / "model.locicells:stream")
    with pytest.raises(tp.TrainingPackageError):
        tp.import_package(package, sha256=sha, destination=root / "weights.safetensors:stream")
    with pytest.raises(tp.TrainingPackageError):
        tp.write_package(output / "model.locicells:stream", weights, card)

    def fail_probe(*args):
        with pytest.raises(OSError):
            package.unlink()
        with pytest.raises(OSError):
            root.rename(tmp_path / "swapped")
        raise tp.TrainingPackageError("interrupted probe")

    monkeypatch.setattr(tp, "_run_disposable_onnx_probe", fail_probe)
    with pytest.raises(tp.TrainingPackageError, match="interrupted probe"):
        tp.import_package(package, sha256=sha, destination=root / "new.safetensors")
    assert set(root.iterdir()) == {weights, destination}
    assert list(output.iterdir()) == [package]
    assert hashlib.sha256(package.read_bytes()).hexdigest() == sha
