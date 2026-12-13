"""The inspection crop is extracted from the saved full field, never re-segmented."""

import base64
import io

import numpy as np
import pytest
from PIL import Image
from skimage.segmentation import find_boundaries

from loci_engine import training_preview as view
from loci_engine.research_project import ResearchProject
from loci_engine.training_pixels import normalize
from loci_engine.workbench import Workbench


def pixels(url):
    return np.asarray(Image.open(io.BytesIO(base64.b64decode(url.split(",")[1]))))


@pytest.mark.parametrize("shape", [(17, 27), (608, 1211), (901, 1039), (135, 6173)])
def test_native_crops_are_registered_at_all_edges_and_between_bytes(tmp_path, shape):
    wb = Workbench(ResearchProject.create(tmp_path / "x.loci-study", "x"))
    h, w = shape
    yy, xx = np.indices(shape)
    image = ((xx * 17 + yy * 7) % 1024).astype(np.uint16)
    raw = (normalize(image, 1) * 255).round().astype(np.uint8)
    a = (xx // 47 + yy // 8).astype(np.uint32) * 200001
    a[(yy % 13) < 3] = 0
    b = np.flip(a, axis=0).copy()
    c = np.flip(a, axis=1).copy()
    originals = [a, b, c]
    masks = [find_boundaries(labels, mode="inner") for labels in originals]
    for mask, original in zip(masks, originals, strict=True):
        np.testing.assert_array_equal(view._edges(original), mask)
    layers, meta = view.layers(wb, image, originals, side=137, detail=True)
    assert len(layers) == 4
    assert len(wb.training_display.masks) == 3
    assert all(mask.nbytes == h * ((w + 7) // 8) for mask in wb.training_display.masks)
    token = meta["detail"]["token"]
    image[:] = a[:] = b[:] = c[:] = 0
    for x, y in [(0, 0), (w - 1, h - 1), (min(287, w - 1), min(310, h - 1)), (w // 2, h // 2)]:
        tile = wb.execute("training_detail", dict(token=token, x=x, y=y))
        assert tile["width"] == min(512, w) and tile["height"] == min(512, h)
        assert tile["token"] == token and len(tile["layers"]) == 4
        left, top = tile["x"], tile["y"]
        assert left <= x < left + tile["width"] and top <= y < top + tile["height"]
        sl = np.s_[top : top + 512, left : left + 512]
        np.testing.assert_array_equal(pixels(tile["layers"][0]), raw[sl])
        for url, mask in zip(tile["layers"][1:], masks, strict=True):
            target = np.repeat(raw[sl][:, :, None], 3, axis=2)
            target[mask[sl]] = (77, 231, 183)
            np.testing.assert_array_equal(pixels(url), target)
    wb.close()
    assert wb.training_display is None


def test_no_stale_handle_can_read_or_evict_a_new_field(tmp_path, monkeypatch):
    wb = Workbench(ResearchProject.create(tmp_path / "x.loci-study", "x"))
    alternate = Workbench(ResearchProject(wb.project.root))
    arr = np.arange(178 * 30).reshape(178, 30)
    image = arr.astype(np.float32)
    labels = (arr > 480).astype(np.uint32)

    def handle():
        _, details = view.layers(wb, image, [labels], side=50, detail=True)
        return {"token": details["detail"]["token"]}

    old = handle()
    with pytest.raises(ValueError, match="expired"):
        alternate.execute("training_detail", dict(**old, x=0, y=0))
    current = handle()
    assert old != current
    assert wb.execute("training_release", old) == {"released": False}
    for body in [
        dict(**old, x=0, y=0),
        dict(**current, x=0, y=True),
        dict(**current, x=30, y=0),
        dict(**current, x=-1, y=0),
        dict(**current, x=0, y=0, side=128),
        dict(**current, y=0),
    ]:
        with pytest.raises(ValueError):
            wb.execute("training_detail", body)
    valid = dict(**current, x=0, y=0)
    assert wb.execute("training_detail", valid)["token"] == current["token"]
    assert wb.execute("training_release", current) == {"released": True}
    assert wb.training_display is None
    new = handle()
    now = view.time.monotonic()
    monkeypatch.setattr(view.time, "monotonic", lambda: now + view.LIFETIME)
    with pytest.raises(ValueError, match="expired"):
        wb.execute("training_detail", dict(**new, x=0, y=0))
    assert wb.training_display is None
    wb.close()
    alternate.close()


def test_reduction_retains_thin_edges_at_centres_and_margins():
    mask = np.zeros((509, 1033), dtype=bool)
    mask[1, 2] = mask[212, 619] = mask[-1, -1] = True
    assert np.argwhere(view._shrink(mask, (16, 32))).tolist() == [[0, 0], [6, 19], [15, 31]]
