"""Exercise the native specialist grid, descriptor units and shipped example receipts."""

import hashlib
import json
from pathlib import Path

import numpy as np
import pytest
from PIL import Image

from loci_engine import specialist_workbench as sw
from loci_engine import zoo_mgx
from loci_engine.zoo_specialists import _profile

REPO = Path(__file__).resolve().parents[2]
EXAMPLES = REPO / "desktop/src/renderer/model-zoo/examples"


@pytest.mark.parametrize("model", zoo_mgx.MODELS.values(), ids=zoo_mgx.MODELS)
def test_native_selection_keeps_declared_grid_without_borrowing_training_units(model):
    profile = _profile(
        model,
        "mgx",
        model.outputs,
        fixed_shape=model.shape,
        spacing_um=model.reference_spacing_um,
        dtypes=model.dtypes,
    )
    level = {"index": 0, "dimensions": dict(t=1, c=1, z=80, y=300, x=300, s=1), "calibration": None}
    meta = {
        "levels": [level],
        "axes": "TCZYX",
        "sample_semantics": "none",
        "channel_dtypes": ["uint16"],
        "selected_series": 0,
    }
    source = {"source_kind": "native", "metadata": meta}
    selection = dict(
        level=0, x=9, y=7, z=4, c=0, t=0, height=model.shape[-2], width=model.shape[-1]
    )
    volume = len(model.shape) == 3
    if volume:
        selection["z_stop"] = 68
    geom, dtype = sw._grid(source, 0, selection, profile)
    assert geom.unit == "pixel" and geom.axes == ("ZYX" if volume else "YX")
    assert dtype == "uint16" and geom.spacing == (1.0,) * len(model.shape)
    assert sw._fields(profile) == {"boundary": "image"}
    layer = sw._layers(profile)["image"]
    assert layer["role"] == "predicted boundary score" and not layer["measured"]
    assert sw._measure({"raw": None, "image": None}, geom, selection, {}) == []
    for change in (
        {"derivation": {"projection": "max"}},
        {"metadata": {**meta, "sample_semantics": "RGB", "axes": "TCZYXS"}},
        {"metadata": {**meta, "channel_dtypes": ["float64"]}},
    ):
        with pytest.raises(ValueError):
            sw._grid({**source, **change}, 0, selection, profile)
    for change in ({"level": 1}, {"width": 65}, {"z": 30, "z_stop": 94}, {"z_stop": 67}):
        with pytest.raises(ValueError):
            sw._grid(source, 0, {**selection, **change}, profile)
    calibration = dict(axes="ZYX", unit="nm", spacing=[530.0, 460.0, 470.0])
    level["calibration"] = calibration
    geom, _ = sw._grid(source, 0, selection, profile)
    assert geom.unit == "nm" and geom.spacing == (530.0, 460.0, 470.0)[-len(model.shape) :]
    np.testing.assert_array_equal(
        geom.world(np.zeros((1, len(model.shape))))[0, :2], [9 * 470, 7 * 460]
    )
    if volume:
        assert geom.world(np.zeros((1, 3)))[0, 2] == 4 * 530
    bad = [{"unit": "seconds"}, {"spacing": [0, 460, 470]}, {"spacing": [530, np.inf, 470]}]
    if volume:
        bad.append({"axes": "YX", "spacing": [460, 470]})
    for change in bad:
        level["calibration"] = {**calibration, **change}
        with pytest.raises(ValueError):
            sw._grid(source, 0, selection, profile)


@pytest.mark.parametrize("model", zoo_mgx.MODELS.values(), ids=zoo_mgx.MODELS)
def test_replay_rejects_wrong_units_rank_axis_order_or_scale(monkeypatch, model):
    monkeypatch.syspath_prepend(str(REPO / "scripts/qa"))
    from zoo_mgx_verify import check_space

    axes = [{"id": axis, "type": "space"} for axis in "zyx"[-len(model.shape) :]]
    if model.reference_spacing_um:
        for axis, scale in zip(axes, model.reference_spacing_um, strict=True):
            axis.update(unit="micrometer", scale=scale)
    check_space(model, axes)
    for bad in (
        axes[::-1],
        axes[1:],
        [{**axes[0], "unit": "nanometer"}, *axes[1:]],
        [{**axes[0], "scale": 1.0}, *axes[1:]],
    ):
        with pytest.raises(AssertionError):
            check_space(model, bad)


SAM = "0a9ebf3fa821b07106dcc4b9b9c9917d7b94e4b7b09b805b218ad6bb98c1a582"
# Whole native crop and prediction, before selecting or displaying a section.
ARRAYS = {
    "mgx-boundaries-2d": (
        "39c35515c3a21b519d8eca8a7abcd820ad033c1b3c60a23745afb5e599c77ae0",
        "1373f0eaf91dda9ea460f8d28c7d27e9f87a3db2e1e1f79155b12026a39f5494",
    ),
    "mgx-boundaries-fine-3d": (
        "f6631f607bd446bef3476c4be177fc6cbfc16124df560aec2d1e92e19b72cba9",
        "ee6e7645d2162aebf68f6223a14ab8932c88a260359e8855ba6d59ffc4011b83",
    ),
    "mgx-boundaries-3d": (
        SAM,
        "aa02e7f70027e8f49c58620529c902aa1f5fe20aa979ab351d0f7e28a96f4f30",
    ),
    "mgx-boundaries-light-3d": (
        SAM,
        "84d3799fa9e2d03f4d9598c0057c023424bd6229377cd07361c580d51a35b0ba",
    ),
}


@pytest.mark.parametrize("key", ARRAYS)
def test_credited_gallery_binds_release_input_output_and_native_section(key, monkeypatch):
    monkeypatch.syspath_prepend(str(REPO / "scripts/qa"))
    from zoo_mgx_gallery import PLANTSEG, SOURCES, SURFCUT
    from zoo_mgx_verify import RDF

    model = zoo_mgx.MODELS[key]
    folder = EXAMPLES / key
    credit = json.loads((folder / "credit.json").read_text(encoding="utf-8"))
    assert credit["modelId"] == key and credit["kind"] == "prediction"
    assert credit["modelWeightsSha256"] == model.sha256 and credit["modelWeightsUrl"] == model.url
    assert credit["modelRdfSha256"] == RDF[model.artifact_id][1]
    assert credit["modelRdfUrl"] == model.rdf_url and credit["modelLicense"] == model.terms
    assert credit["predictionSettings"]["processing"] == model.processing
    assert credit["predictionSettings"]["threshold"] is None
    assert credit["inputShape"] == list(model.shape)
    assert credit["sourcePixelArraySha256"] == ARRAYS[key][0]
    assert credit["scoreArraySha256"] == {"boundary": ARRAYS[key][1]}
    assert credit["zeroBasedZ"] == (None if len(model.shape) == 2 else 32)
    assert credit["sourceFiles"] and all(
        digest == SOURCES[name][1] for name, digest in credit["sourceFiles"].items()
    )
    if key == "mgx-boundaries-fine-3d":
        assert credit["imageLicense"] == "MIT" and credit["sourceUrl"] == PLANTSEG
        assert credit["sourceSpacingZYXum"] is None and "MIT License" in credit["licenseNotice"]
    else:
        assert credit["imageLicense"] == "CC-BY-4.0" and credit["sourceUrl"] == SURFCUT
        assert credit["sourceMember"].startswith("Data/") and len(credit["sourceMemberCrc32"]) == 8
    assert set(credit["files"]) == {"original.webp", "overlay.webp", "thumbnail.webp"}
    frames = {}
    for name, item in credit["files"].items():
        path = folder / name
        assert hashlib.sha256(path.read_bytes()).hexdigest() == item["sha256"]
        with Image.open(path) as frame:
            assert frame.format == "WEBP" and frame.mode == "RGB"
            assert list(frame.size) == item["dimensionsXY"] == list(model.shape[-2:][::-1])
            frames[name] = np.array(frame)
    raw, overlay = frames["original.webp"], frames["overlay.webp"]
    np.testing.assert_array_equal(raw[:, :, 0], raw[:, :, 1])
    np.testing.assert_array_equal(raw[:, :, 0], raw[:, :, 2])
    assert np.any(overlay[:, :, 1] > overlay[:, :, 0])
    np.testing.assert_array_equal(overlay, frames["thumbnail.webp"])
