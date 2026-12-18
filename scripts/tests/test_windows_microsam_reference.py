"""Offline reference checks without checkpoints, upstream code or Torch."""

import hashlib
import json
import runpy
import subprocess
import sys
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

SCRIPT = Path(__file__).resolve().parents[1] / "qa/windows_microsam_reference.py"
qa = SimpleNamespace(**runpy.run_path(str(SCRIPT)))


def test_operator_manifest_is_explicit_and_flat():
    cmd = [sys.executable, "-I", "-B", str(SCRIPT), "--manifest"]
    records = json.loads(subprocess.check_output(cmd))
    names = {item["name"] for item in records}
    assert len(names) == len(records)
    assert names >= {"predictor_adaptor.py", *qa.TINY_FILES}
    for item in records:
        assert item["url"].startswith("https://")
        assert Path(item["name"]).name == item["name"]
        assert item["bytes"] > 0 and len(bytes.fromhex(item["sha256"])) == 32
    process = subprocess.run(
        [sys.executable, "-B", str(SCRIPT), "--manifest"],
        capture_output=True,
        check=False,
    )
    assert process.returncode == 2 and b"-I -B" in process.stderr


def test_unverified_sources_are_never_staged(tmp_path):
    root = tmp_path / "stage"
    source = tmp_path / "predictor_adaptor.py"
    source.write_bytes(b"x" * 8877)
    with pytest.raises(ValueError, match="SHA-256"):
        qa.prepare(tmp_path, root, tiny=True)
    assert not root.exists()
    with pytest.raises(ValueError, match="size"):
        qa.checked(source, 1, qa.ADAPTOR_SHA)


def test_native_dapi_encoding():
    raw, rgb = qa.dapi(qa.PNG)
    assert raw.shape == (1020, 1360)
    assert rgb.shape == (1, 3, *raw.shape)
    assert np.array_equal(rgb, np.broadcast_to(rgb[:, :1], rgb.shape))


def test_signed_float32_steps_require_exact_masks_and_native_sums():
    raw = np.array([[1, 1, 2], [4, 8, 16]], dtype=np.uint16)
    masks = np.array([[[[[1, 0, 0], [0, 0, 1]]]]], dtype=np.uint8)
    spec = qa.VARIANTS["base"]._replace(
        mask_sha=hashlib.sha256(masks).hexdigest(), foreground=2, raw_sum=17
    )
    scores = np.full((1, 1, 1), spec.mac_score, dtype=np.float32)
    features = np.zeros((1, 256, 64, 64), dtype=np.float32)
    for direction in (-1, 1):
        shifted = np.nextafter(scores, np.float32(direction))
        record = qa.summary(spec, raw, masks, shifted, features)
        assert record["score_ulp_from_mac"] == direction
        assert record["raw_sum"] == 17
    with pytest.raises(ValueError, match="publisher output"):
        qa.summary(spec, raw, masks, scores * np.nan, features)
    with pytest.raises(ValueError, match="raw measurement"):
        qa.summary(spec, raw + 1, masks, scores, features)
    # Move one positive pixel while preserving both foreground and intensity.
    masks[0, 0, 0, 0, :2] = [0, 1]
    with pytest.raises(ValueError, match="mask"):
        qa.summary(spec, raw, masks, scores, features)
