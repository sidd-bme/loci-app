import numpy as np
import pytest

from loci_engine import microsam_prompt as ms


def test_scalar_mapping_and_asymmetric_native_box():
    raw = np.array([[900, 1000, 1100, 1200], [2000, 2100, 2200, 2900]], dtype="<u2")
    original = raw.copy()
    snapshot, plane, box, bounds = ms._prepare(raw, (1, 0, 3, 1))
    np.testing.assert_array_equal(plane, [[0, 12, 25, 38], [140, 153, 165, 255]])
    np.testing.assert_array_equal(box, (1, 0, 3, 1))
    assert bounds == (900, 2900)
    assert not np.shares_memory(snapshot, raw)
    np.testing.assert_array_equal(original, raw)


@pytest.mark.parametrize(
    "box", [[2, 0, 1, 1], [0, 0, 4, 1], [0, 0, 3, 2], [0, 0, 3, np.nan], [1, 0, 1 + 1e-9, 1]]
)
def test_rejects_non_native_boxes(box):
    with pytest.raises(ValueError, match="XYXY"):
        ms._prepare(np.arange(8).reshape(2, 4).astype(np.uint16), box)


@pytest.mark.parametrize(
    "raw",
    [
        np.ones((3, 4), np.uint16),
        np.zeros((2, 3, 4), np.uint16),
        np.array([[1, 2], [float("inf"), 3]], np.float32),
        np.empty((1, 4097), np.uint8),
    ],
)
def test_rejects_unusable_scalar_planes(raw):
    with pytest.raises(ValueError):
        ms.predict_microsam_box(raw, box_xyxy=(0, 0, 1, 1), checkpoint=b"")


def test_wrong_bytes_and_cancellation_precede_optional_runtime(monkeypatch):
    monkeypatch.setattr(ms, "_sam_source", lambda: pytest.fail("unexpected runtime activation"))
    raw = np.arange(8, dtype=np.uint16).reshape(2, 4)
    args = {"box_xyxy": (0, 0, 2, 1), "checkpoint": b"untrusted"}
    with pytest.raises(ValueError, match="checkpoint"):
        ms.predict_microsam_box(raw, **args)
    with pytest.raises(InterruptedError, match="cancelled"):
        ms.predict_microsam_box(raw, **args, cancel_check=lambda: True)


def test_head_scheduling_preserves_original_attention():
    torch = pytest.importorskip("torch")
    encoder = pytest.importorskip("segment_anything.modeling.image_encoder")
    with torch.random.fork_rng(devices=[]), torch.inference_mode():
        torch.manual_seed(4321)
        attention = encoder.Attention(64, num_heads=4, use_rel_pos=True, input_size=(7, 9))
        attention.rel_pos_h.normal_()
        attention.rel_pos_w.normal_()
        features = torch.randn(1, 7, 9, 64)
        torch.testing.assert_close(
            ms._headwise_attention(attention, features), attention(features), rtol=0, atol=0
        )
