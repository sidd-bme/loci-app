"""Focused synthetic tests for scripts/qa/verify_microsam_native.py."""

from __future__ import annotations

import hashlib
import importlib.util
import json
import os
import sqlite3
import subprocess
import sys
from dataclasses import replace
from pathlib import Path

import numpy as np
import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
SCRIPT_PATH = REPO_ROOT / "scripts" / "qa" / "verify_microsam_native.py"
SOURCE_PNG = (
    REPO_ROOT / "desktop/src/renderer/model-zoo/examples/micro-sam-vit-b-lm/source.png"
)
EM_SOURCE_PNG = SOURCE_PNG.parents[1] / "micro-sam-vit-b-em-organelles/source.png"


def _load_module(name: str, file_path: Path):
    spec = importlib.util.spec_from_file_location(name, file_path)
    assert spec and spec.loader
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


verifier = _load_module("verify_microsam_native", SCRIPT_PATH)
engine_variants = _load_module(
    "microsam_variants_ref",
    REPO_ROOT / "engine" / "src" / "loci_engine" / "microsam_variants.py",
)


def test_variant_pins_match_engine_definitions():
    assert set(verifier.VARIANTS) == set(engine_variants.VARIANTS)
    for model_id, eng in engine_variants.VARIANTS.items():
        pin = verifier.VARIANTS[model_id]
        assert pin.model_id == eng.model_id
        assert pin.architecture == eng.architecture
        assert pin.repository == eng.repository
        assert pin.bioimageio_artifact == f"{eng.repository}/v3"
        assert pin.registry_xxh128 == eng.weights_xxh128
        assert pin.weights_filename == eng.filename
        assert pin.weights_bytes == eng.weights_bytes
        assert pin.weights_sha256 == eng.weights_sha256


@pytest.mark.parametrize(
    ("alias", "expected"),
    [
        ("tiny", "micro-sam-vit-t-lm"),
        ("vit_t", "micro-sam-vit-t-lm"),
        ("base", "micro-sam-vit-b-lm"),
        ("micro-sam-vit-b-lm", "micro-sam-vit-b-lm"),
        ("large", "micro-sam-vit-l-lm"),
        ("L", "micro-sam-vit-l-lm"),
    ],
)
def test_resolve_variant_aliases_and_rejects_unknown(alias: str, expected: str):
    assert verifier.resolve_variant(alias).model_id == expected
    with pytest.raises(ValueError, match="Unsupported µSAM model variant"):
        verifier.resolve_variant("vit_h")


def test_cli_portable_preflight_all_variants(tmp_path: Path):
    for model_id, spec in verifier.VARIANTS.items():
        proc = subprocess.run(
            [
                sys.executable,
                "-I",
                str(SCRIPT_PATH),
                "--model",
                model_id,
                "--source",
                str(EM_SOURCE_PNG if spec.is_em else SOURCE_PNG),
                "--reference",
                str(tmp_path),
            ],
            capture_output=True,
            text=True,
            check=True,
        )
        payload = json.loads(proc.stdout)
        assert payload["model"] == model_id
        assert payload["reference_mode"] == "verified-digest"
        if spec.is_em:
            assert payload["source_file_sha256"] == verifier.EM_PINS["pngSha256"]
            assert payload["raw_sha256"] == verifier.EM_PINS["rawSha256"]
        else:
            assert payload["source_file_sha256"] == verifier.PNG_SHA
            assert payload["raw_sha256"] == verifier.RAW_SHA
        assert payload["mask_sha256"] == spec.mask_sha256
        assert payload["labels_sha256"] == spec.labels_sha256
        assert payload["foreground_pixels"] == spec.foreground_pixels
        assert payload["intensity_sum"] == spec.intensity_sum
        assert payload["score"] == spec.score
        assert payload["row"] is None


@pytest.mark.parametrize("letter", ["t", "b", "l"])
def test_em_oracle_binds_native_image_prompt_and_distinct_mask(letter):
    from PIL import Image

    spec = verifier.resolve_variant(f"micro-sam-vit-{letter}-em-organelles")
    _, raw = verifier.read_source(EM_SOURCE_PNG, spec)
    assert raw.shape == (1080, 1440) and raw.dtype == np.uint8
    example = EM_SOURCE_PNG.parents[1] / spec.model_id
    credit = json.loads((example / "credit.json").read_text("utf-8"))
    assert credit["prompt"]["boxXYXYInclusive"] == verifier.EM_PINS["boxXYXY"]
    assert credit["sourceUrl"] == verifier.EM_PINS["dataset"]
    engine = engine_variants.variant(spec.model_id)
    identity = credit["modelIdentity"]
    assert identity["descriptorSha256"] == engine.rdf_sha256
    assert identity["upstreamCommit"] == engine.microsam_commit
    assert identity["encoderSha256"] == engine.weights_sha256
    assert identity["encoderPublisherXxh128"] == engine.weights_xxh128
    assert identity["registryCheckpointSha256"] == engine.weights_sha256
    assert credit["rawData"]["upstreamPromptMaskNpySha256"] == spec.mask_file_sha256
    assert credit["rawData"]["upstreamPromptScoreNpySha256"] == spec.score_file_sha256
    assert credit["comparison"]["score"] == spec.score
    assert credit["comparison"]["differentPixels"] == 0
    with Image.open(example / "prediction.png") as image:
        assert image.size == (1440, 1080) and image.mode == "L"
        mask = np.asarray(image)
    assert np.unique(mask).tolist() == [0, 1]
    assert credit["predictedLabelArraySha256"] == spec.mask_sha256
    assert credit["predictedForegroundPixels"] == spec.foreground_pixels
    assert verifier.array_sha(mask) == spec.mask_sha256
    assert verifier.array_sha(mask.astype("<u4")) == spec.labels_sha256
    row = verifier.measure(raw, mask, spec)
    assert row["intensity"]["1: Channel 1"]["sum"] == spec.intensity_sum
    with pytest.raises(AssertionError, match="Unexpected µSAM source digest"):
        verifier.read_source(SOURCE_PNG, spec)
    with pytest.raises(AssertionError, match="Unexpected µSAM source digest"):
        verifier.read_source(EM_SOURCE_PNG, verifier.resolve_variant(letter))
    with pytest.raises(AssertionError, match="Missing Windows reference"):
        verifier.verify_predicted_iou(spec.score, spec, windows=True)


def test_reference_array_failure_modes(tmp_path: Path):
    spec = verifier.resolve_variant("micro-sam-vit-b-lm")
    labels, score, mode = verifier.read_reference_arrays(
        tmp_path, verifier.SHAPE_YX, spec
    )
    assert labels is None and score == spec.score and mode == "verified-digest"

    with pytest.raises(ValueError, match="Missing independent .npy reference arrays"):
        verifier.read_reference_arrays(
            tmp_path, verifier.SHAPE_YX, spec, require_npy=True
        )

    # Partial pair must fail closed instead of silently falling back to digest mode.
    (tmp_path / "reference-dapi-mask.npy").write_bytes(b"corrupt")
    with pytest.raises(ValueError, match="Incomplete .npy reference pair"):
        verifier.read_reference_arrays(tmp_path, verifier.SHAPE_YX, spec)

    # Corrupt digest pair must fail closed.
    (tmp_path / "reference-dapi-score.npy").write_bytes(b"corrupt")
    with pytest.raises(AssertionError):
        verifier.read_reference_arrays(tmp_path, verifier.SHAPE_YX, spec)


def _write_synthetic_study(
    study_dir: Path,
    raw: np.ndarray,
    labels: np.ndarray,
    spec,
    row: dict,
    *,
    predicted_iou: float | None = None,
    receipt_overrides: dict | None = None,
    row_overrides: dict | None = None,
) -> Path:
    artifacts = study_dir / "artifacts"
    artifacts.mkdir(parents=True, exist_ok=True)
    descriptors = {}
    for name, arr in (("image", raw), ("labels", labels)):
        tmp_file = artifacts / f"{name}.tmp.npy"
        np.save(tmp_file, arr, allow_pickle=False)
        digest = verifier.file_sha(tmp_file)
        target = artifacts / f"{digest}.npy"
        tmp_file.replace(target)
        descriptors[name] = {
            "shape": list(arr.shape),
            "dtype": str(arr.dtype.name),
            "sha256": digest,
        }
    ms = {
        "model": spec.model_id,
        "weights_sha256": spec.weights_sha256,
        "bioimageio_artifact": spec.bioimageio_artifact,
        "registry_xxh128": spec.registry_xxh128,
        "source_sha256": verifier.RAW_SHA,
        "mask_sha256": spec.mask_sha256,
        "foreground_pixels": spec.foreground_pixels,
        "predicted_iou": spec.score if predicted_iou is None else predicted_iou,
        "prompt": {
            "kind": "box",
            "frame": "zero-based native pixel centres",
            "xyxy": list(verifier.BOX_XYXY),
        },
        "runtime": {
            "device": "cpu",
            "threads": 1,
            "torch": "2.13.0",
            "torchvision": "0.28.0",
            "torch_git": "cf30153c4c131c8164ee7798e5022d810682e2cb",
        },
    }
    if receipt_overrides:
        ms.update(receipt_overrides)
    stored_row = json.loads(json.dumps(row))
    if row_overrides:
        stored_row.update(row_overrides)
    record = {
        "id": "a" * 32,
        "revision_hash": "b" * 64,
        "schema": "loci.research-result/v1",
        "kind": "microsam-box-2d",
        "source_sha256": verifier.PNG_SHA,
        "arrays": descriptors,
        "provenance": {
            "series": 0,
            "selection": dict(verifier.SELECTION),
            "measurement_channels": [0],
            "measurement_basis": "raw-selected-channel-values-on-result-grid",
            "box_xyxy": list(verifier.BOX_XYXY),
            "microsam": ms,
            "measurements": [stored_row],
        },
    }
    db_path = study_dir / "study.sqlite3"
    with sqlite3.connect(db_path) as conn:
        conn.execute("CREATE TABLE results (record TEXT NOT NULL)")
        conn.execute("INSERT INTO results (record) VALUES (?)", (json.dumps(record),))
        conn.commit()
    return study_dir


def test_verify_study_portable_digest_and_npy_modes_plus_negative_checks(
    tmp_path: Path,
):
    source_sha, raw = verifier.read_source(SOURCE_PNG)
    assert source_sha == verifier.PNG_SHA

    # Synthetic binary mask inside the exact DAPI box on the real 16-bit DAPI plane.
    mask = np.zeros(raw.shape, dtype=np.uint8)
    mask[850:890, 440:490] = 1
    labels = mask.astype("<u4")
    points = np.argwhere(labels == 1)
    intensity_sum = int(raw[labels == 1].astype(np.float64).sum())

    ref_dir = tmp_path / "ref"
    (ref_dir / "arrays").mkdir(parents=True)
    mask_file = ref_dir / "arrays" / "t-dapi-mask.npy"
    score_file = ref_dir / "arrays" / "t-dapi-score.npy"
    np.save(mask_file, mask.reshape(1, 1, 1, *raw.shape), allow_pickle=False)
    tiny_base = verifier.resolve_variant("micro-sam-vit-t-lm")
    np.save(
        score_file, np.asarray([[[tiny_base.score]]], dtype="<f4"), allow_pickle=False
    )

    synth_spec = replace(
        tiny_base,
        mask_file_sha256=verifier.file_sha(mask_file),
        score_file_sha256=verifier.file_sha(score_file),
        mask_sha256=verifier.array_sha(mask),
        labels_sha256=verifier.array_sha(labels),
        foreground_pixels=int(points.shape[0]),
        points_sum_yx=(int(points[:, 0].sum()), int(points[:, 1].sum())),
        intensity_sum=intensity_sum,
    )
    row = verifier.measure(raw, labels, synth_spec)

    # Recompute measurements from the retained labels without a reference mask file.
    study = _write_synthetic_study(
        tmp_path / "portable.loci-study",
        raw,
        labels,
        synth_spec,
        row,
        predicted_iou=0.9250558018684387,  # Documented Tiny 1-ULP float32 step.
    )
    summary, verified_row = verifier.verify_study(study, source_sha, raw, synth_spec)
    assert summary["reference_mode"] == "verified-digest"
    assert summary["model"] == "micro-sam-vit-t-lm"
    assert summary["receipt"]["model"] == synth_spec.model_id
    assert summary["receipt"]["mask_sha256"] == synth_spec.mask_sha256
    assert summary["predicted_iou_delta"] == pytest.approx(2.0**-24, abs=1e-12)
    assert verified_row == row

    # 2. Full .npy reference array mode matches pixel-for-pixel.
    loaded_labels, loaded_score, mode = verifier.read_reference_arrays(
        ref_dir, raw.shape, synth_spec, require_npy=True
    )
    assert mode == "npy-arrays" and loaded_score == synth_spec.score
    summary_npy, _ = verifier.verify_study(
        study,
        source_sha,
        raw,
        synth_spec,
        expected_labels=loaded_labels,
        expected_row=row,
        reference_mode=mode,
    )
    assert summary_npy["reference_mode"] == "npy-arrays"

    windows_runtime = {
        "device": "cpu",
        "threads": 1,
        "torch": "2.13.0+cpu",
        "torchvision": "0.28.0+cpu",
        "torch_git": "cf30153c4c131c8164ee7798e5022d810682e2cb",
    }
    for name, versions, score in [
        ("windows", windows_runtime, synth_spec.windows_score),
        ("mixed", {**windows_runtime, "torch": "2.13.0"}, synth_spec.windows_score),
        ("wrong-score", windows_runtime, synth_spec.score),
    ]:
        transferred = _write_synthetic_study(
            tmp_path / f"{name}.loci-study",
            raw,
            labels,
            synth_spec,
            row,
            predicted_iou=score,
            receipt_overrides={"runtime": versions},
        )
        if name == "windows":
            verified, _ = verifier.verify_study(
                transferred, source_sha, raw, synth_spec
            )
            assert verified["predicted_iou_delta"] == 0
        else:
            with pytest.raises(AssertionError):
                verifier.verify_study(transferred, source_sha, raw, synth_spec)

    # Reject the wrong pin, measurement, score or a linked artifact.
    bad_pin = _write_synthetic_study(
        tmp_path / "bad-pin.loci-study",
        raw,
        labels,
        synth_spec,
        row,
        receipt_overrides={"weights_sha256": "0" * 64},
    )
    with pytest.raises(AssertionError):
        verifier.verify_study(bad_pin, source_sha, raw, synth_spec)

    bad_score = _write_synthetic_study(
        tmp_path / "bad-score.loci-study",
        raw,
        labels,
        synth_spec,
        row,
        predicted_iou=synth_spec.score + 1e-4,
    )
    with pytest.raises(AssertionError):
        verifier.verify_study(bad_score, source_sha, raw, synth_spec)

    bad_row = _write_synthetic_study(
        tmp_path / "bad-row.loci-study",
        raw,
        labels,
        synth_spec,
        row,
        row_overrides={"voxel_count": synth_spec.foreground_pixels + 1},
    )
    with pytest.raises(AssertionError):
        verifier.verify_study(bad_row, source_sha, raw, synth_spec)

    symlink_study = _write_synthetic_study(
        tmp_path / "symlink.loci-study", raw, labels, synth_spec, row
    )
    label_digest = hashlib.sha256(
        (
            symlink_study / "artifacts" / f"{summary['arrays']['labels']['sha256']}.npy"
        ).read_bytes()
    ).hexdigest()
    artifact = symlink_study / "artifacts" / f"{label_digest}.npy"
    relocated = tmp_path / "relocated-labels.npy"
    artifact.replace(relocated)
    if os.name == "nt":
        artifact.hardlink_to(relocated)
    else:
        artifact.symlink_to(relocated)
    with pytest.raises(AssertionError):
        verifier.verify_study(symlink_study, source_sha, raw, synth_spec)


@pytest.mark.parametrize(
    ("size", "score"),
    [("t", 0.9250556230545044), ("b", 0.9160585403442383), ("l", 0.9099077582359314)],
)
def test_independent_windows_scores_are_exact(size, score):
    spec = verifier.VARIANTS[f"micro-sam-vit-{size}-lm"]
    assert verifier.verify_predicted_iou(score, spec, windows=True) == 0.0
    with pytest.raises(AssertionError):
        verifier.verify_predicted_iou(score, spec)
    for other in [spec.score, score + 2**-24, score - 2**-24]:
        with pytest.raises(AssertionError):
            verifier.verify_predicted_iou(other, spec, windows=True)
