"""Registered outputs, cold reopen and original detector measurements."""

import json
from contextlib import closing
from copy import deepcopy
from pathlib import Path

import numpy as np
import pytest
import tifffile

from loci_engine import specialist_workbench as sw
from loci_engine import zoo_specialists as zoo
from loci_engine.research_export import export_research_result
from loci_engine.research_jobs import cancel_job, run_job, submit_job
from loci_engine.research_project import ResearchProject
from loci_engine.research_result_context import describe_result
from loci_engine.workbench import Workbench


def test_desktop_and_worker_share_the_closed_roster():
    path = Path(__file__).resolve().parents[2] / "desktop/src/shared/specialists.json"
    assert json.loads(path.read_text(encoding="utf-8")) == {
        m.id: m.identity() for m in zoo.registry().values()
    }
    guide = json.loads(
        (path.parents[3] / "engine/src/loci_engine/workbench_guide.json").read_text(
            encoding="utf-8"
        )
    )
    assert guide["tools"]["Image models"]["models"] == [
        m.id for m in zoo.registry().values() if m.family != "tracking"
    ]
    for key, m in zoo.registry().items():
        assert m.id == m.checkpoint.namespace == key and m.url.startswith("https://")
        assert len(m.checkpoint.sha256) == 64 and m.checkpoint.size > 0
    for key in [False, {}, "__proto__", "../", "plantseg"]:
        with pytest.raises(ValueError, match="exact ID"):
            zoo.profile(key)


@pytest.fixture
def study(tmp_path, monkeypatch):
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "models"))
    raw = np.arange(72 * 84, dtype=np.uint16).reshape(72, 84)
    file = tmp_path / "bands.ome.tif"
    tifffile.imwrite(
        file,
        raw,
        metadata=dict(
            axes="YX",
            PhysicalSizeX=0.4,
            PhysicalSizeY=0.6,
            PhysicalSizeXUnit="µm",
            PhysicalSizeYUnit="µm",
        ),
    )
    with closing(Workbench(ResearchProject.create(tmp_path / "native", "Test"))) as w:
        source = w.import_native(str(file))
        req = dict(
            source_id=source["id"],
            source_sha256=source["sha256"],
            series=0,
            selection=dict(x=7, y=5, z=0, t=0, c=0, width=70, height=65, level=0),
            invert=True,
            model_id="gelgenie-universal-v1",
        )
        yield w, req, raw[5:70, 7:77]


def test_signed_ribbon_response_is_not_a_normalized_cell_score(study, tmp_path, monkeypatch):
    w, req, _ = study
    model = zoo.profile("cochlea-ribbon")
    distance = sw._layers(zoo.profile("cochlea-sgn-lowres"))
    assert distance["image"]["unit"] == "unitless score"
    for key in ("center_distance", "boundary_distance"):
        assert distance[key]["unit"] == "normalized distance" and not distance[key]["measured"]
    depth, height, width = model.fixed_shape
    path = tmp_path / "ribbon.ome.tif"
    data = np.zeros(model.fixed_shape, dtype=np.uint16)
    data[:, height // 2] = 12
    tifffile.imwrite(path, data, metadata={"axes": "ZYX"})
    source = w.import_native(str(path))
    req.update(
        source_id=source["id"],
        source_sha256=source["sha256"],
        model_id=model.id,
        invert=False,
        selection=dict(x=0, y=0, t=0, z=0, c=0, level=0, z_stop=depth, width=width, height=height),
    )

    def predict(m, raw, *, invert, check):
        return {"synapse_heatmap": raw.astype(np.float32) / 2 - 0.125}

    monkeypatch.setattr(zoo, "predict", predict)
    result = run_job(w, submit_job(w, req, "signed", sw.OP)["id"])["result"]
    saved = w.project.result(result["id"])
    pixels = w.project.load_array(saved["arrays"]["image"])
    assert (pixels.min(), pixels.max()) == (-0.125, 5.875)
    view = w.result_view({"result_id": result["id"]})
    assert view["unit"] == "unitless response" and not view["measured"]
    assert not saved["provenance"]["measurements"]
    # Independently matching hashes must never let non-finite regressions through.
    corrupt = pixels.copy()
    corrupt[0, 0, 0] = np.nan
    saved["provenance"]["specialist"]["pixel_sha256"]["image"] = sw._digest(corrupt)
    with pytest.raises(ValueError):
        sw.validate_arrays(saved, {"raw": data, "image": corrupt})


def test_nerve_needs_source_calibration_on_both_axes(study, tmp_path):
    w, req, _ = study
    model = zoo.profile("axon-bf-rat")
    req.update(
        model_id=model.id,
        declared_specimen="rat-osmium-brightfield",
        invert=False,
        selection=dict(x=0, y=0, t=0, z=0, c=0, level=0, width=512, height=512),
    )
    for step in (None, 99, 100):
        path = tmp_path / f"nerve-{step}.ome.tif"
        scale = (
            {}
            if step is None
            else dict(
                PhysicalSizeX=100,
                PhysicalSizeY=step,
                PhysicalSizeXUnit="nm",
                PhysicalSizeYUnit="nm",
            )
        )
        tifffile.imwrite(
            path, np.zeros((512, 512), dtype=np.uint8), metadata=dict(axes="YX", **scale)
        )
        source = w.import_native(str(path))
        req.update(source_id=source["id"], source_sha256=source["sha256"])
        if step != 100:
            with pytest.raises(ValueError, match="0.1 µm"):
                sw.resolve(w, req)
        else:
            sw.resolve(w, req)
    assert sw._layers(model)["myelin"]["unit"] == "unitless score"


@pytest.mark.parametrize(
    ("key", "pair"),
    [
        ("scsplit-htlif24", "hela-microtubules-centromeres"),
        ("scsplit-htt24", "ferret-grasp65-sox2"),
    ],
)
def test_separation_keeps_two_signed_estimates_and_one_measurement(
    study, tmp_path, monkeypatch, key, pair
):
    w, req, _ = study
    model = zoo.profile(key)
    path = tmp_path / "mixture.ome.tif"
    data = np.arange(512 * 512, dtype=np.uint16).reshape(512, 512)
    tifffile.imwrite(path, data, metadata={"axes": "YX"})
    source = w.import_native(str(path))
    req.update(
        source_id=source["id"],
        source_sha256=source["sha256"],
        model_id=key,
        invert=False,
        selection=dict(x=0, y=0, t=0, z=0, c=0, level=0, width=512, height=512),
    )
    with pytest.raises(ValueError):
        sw.resolve(w, req)
    with pytest.raises(ValueError, match="matching specimen"):
        sw.resolve(w, {**req, "declared_specimen": "rat-osmium-brightfield"})
    req["declared_specimen"] = pair

    def predict(m, raw, *, invert, check):
        return {
            name: raw.astype(np.float32) - offset
            for name, offset in zip(m.outputs, (100, 4100), strict=True)
        }

    monkeypatch.setattr(zoo, "predict", predict)
    result = run_job(w, submit_job(w, req, "split", sw.OP)["id"])["result"]
    saved = w.project.result(result["id"])
    assert not saved["provenance"]["measurements"]
    assert set(saved["arrays"]) == {"raw", "image", model.outputs[1]}
    bind = {"result_id": result["id"], "revision_hash": result["revision_hash"]}
    for field, offset in [("image", 100), (model.outputs[1], 4100)]:
        view = w.result_view({**bind, "field": field})
        assert view["unit"] == "estimated component intensity" and not view["measured"]
        auto = view["display"]
        assert auto["auto_algorithm"] == "estimate-p0.5-p99.5"
        expected = np.percentile(data.astype(np.float64) - offset, (0.5, 99.5))
        np.testing.assert_allclose([auto["low"], auto["high"]], expected)
        full = w.result_view({**bind, "field": field, "display": {}})
        assert full["display"]["auto_algorithm"] == "selected-plane-min-max"
        assert full["display"]["low"] == -offset
        assert full["display"]["high"] == 65535 - offset
        assert full["image"] != view["image"]
        assert w.result_view({**bind, "field": "raw"})["display"]["low"] == 0
        np.testing.assert_array_equal(
            w.project.load_array(saved["arrays"][field]), data.astype(np.float32) - offset
        )
    assert w.result_view({**bind, "field": "raw"})["measured"]


def test_phase_requires_declared_full_native_uint8_field(study, tmp_path):
    w, req, _ = study
    small = w.project.source(req["source_id"])
    m = zoo.profile("phase-pancreatic-unet")
    field = {**req["selection"], "x": 0, "y": 0, "width": 720, "height": 576}
    path = tmp_path / "phase.ome.tif"
    tifffile.imwrite(path, np.arange(576 * 720, dtype=np.uint8).reshape(576, 720))
    source = w.import_native(str(path))
    req.update(
        source_id=source["id"],
        source_sha256=source["sha256"],
        invert=False,
        selection=field,
        model_id=m.id,
    )
    with pytest.raises(ValueError):
        sw.resolve(w, req)
    req["declared_specimen"] = "pancreatic-phase-contrast"
    sw.resolve(w, req)
    assert sw._layers(m)["image"]["unit"] == "unitless score"
    for change in ({"x": 1}, {"y": 1}, {"width": 719}, {"level": 1}):
        with pytest.raises(ValueError):
            sw.resolve(w, {**req, "selection": {**field, **change}})
    with pytest.raises(ValueError, match="full"):
        sw._grid(small, 0, field, m)


def test_nafnet_only_runs_explicit_multiple_of_16_regions(study, monkeypatch):
    w, req, original = study
    req.update(model_id="nafnet-nuclei", invert=False)
    with pytest.raises(ValueError, match="divisible"):
        sw.resolve(w, req)
    req["selection"].update(width=64, height=64)
    model = zoo.profile(req["model_id"])
    assert model.kind == "specialist-restoration-2d"

    def estimate(m, raw, *, invert, check):
        assert not invert
        return {"restored": raw.astype(np.float32) + 0.125}

    monkeypatch.setattr(zoo, "predict", estimate)
    result = run_job(w, submit_job(w, req, "nafnet", sw.OP)["id"])["result"]
    rec = w.project.result(result["id"])
    np.testing.assert_array_equal(w.project.load_array(rec["arrays"]["raw"]), original[:64, :64])
    assert not rec["provenance"]["measurements"]
    assert not w.result_view({"result_id": result["id"]})["measured"]


def test_gap_area_uses_strict_float32_edges_and_retains_zero():
    model = zoo.profile("scratch-unet-v3-seed42")
    result = {
        "kind": model.kind,
        "provenance": {
            "specialist": {"model": model.identity()},
            "intensity_layers": sw._layers(model),
        },
    }
    image = np.zeros(model.fixed_shape, np.float32)
    area = sw.score_area(None, result, image=image)
    assert area["total_px"] == 2452 * 2056
    assert [x["pixels"] for x in area["levels"]] == [0, 0]
    image[0, :4] = [0.5, 0.65, np.nextafter(np.float32(0.65), np.float32(1)), 1]
    assert sw.score_area(None, result, image=image)["levels"] == [
        {"score": 0.5, "pixels": 3},
        {"score": 0.65, "pixels": 2},
    ]
    for invalid in (image.T, image[:640, :640], image.astype(np.uint8)):
        with pytest.raises(ValueError):
            sw.score_area(None, result, image=invalid)
    image[15, 8] = np.nan
    with pytest.raises(ValueError):
        sw.score_area(None, result, image=image)


def test_scratch_requires_full_native_extent_and_records_internal_resizing(study):
    w, req, _ = study
    model = zoo.profile("scratch-unet-v3-seed42")
    s = {**req["selection"], "x": 0, "y": 0, "width": 2452, "height": 2056}
    assert sw._shape(model, s) == (2056, 2452)
    for shift in ({"x": 5}, {"y": 2}, {"width": 2000}, {"level": 1}):
        with pytest.raises(ValueError):
            sw._shape(model, {**s, **shift})
    with pytest.raises(ValueError, match="full"):
        sw._grid(w.project.list_sources()[0], 0, s, model)
    for candidate, expected, unit in (
        (model, True, "scratch gap score"),
        (zoo.profile("trailmap-axon-210409"), False, "axon projection score"),
    ):
        assert sw._receipt(candidate, False, {}, "test")["resampled"] is expected
        layers = sw._layers(candidate)
        assert layers["raw"]["measured"]
        assert layers["image"] == {"measured": False, "role": unit, "unit": "unitless score"}


@pytest.mark.parametrize(
    "model_id, specimen, axes, shape",
    [
        ("enteric-hu-v4-1", "enteric-hu", "YX", (128, 160)),
        ("subcell-3d", "tagged-fluorescence", "ZYX", (32, 128, 128)),
    ],
)
def test_bound_channel_with_original_calibration(
    tmp_path, monkeypatch, model_id, specimen, axes, shape
):
    image = np.arange(np.prod(shape), dtype=np.uint16).reshape(shape)
    path = tmp_path / "confocal.ome.tif"
    metadata = dict(axes=axes)
    for axis, step in zip(axes[::-1], (0.16, 0.17, 0.32)[: len(axes)], strict=True):
        metadata[f"PhysicalSize{axis}"] = step
        metadata[f"PhysicalSize{axis}Unit"] = "µm"
    tifffile.imwrite(path, image, metadata=metadata)
    selection = dict(x=0, y=0, width=shape[-1], height=shape[-2], t=0, c=0, z=0, level=0)
    if axes == "ZYX":
        selection["z_stop"] = shape[0]

    def prediction(m, raw, *, invert, check):
        assert m.id == model_id and not invert
        check()
        np.testing.assert_array_equal(raw, image)
        if "labels" in m.outputs:
            labels = np.zeros(shape, np.uint32)
            labels[1:3, 2:5] = 7
            return {"labels": labels}
        return {"foreground": raw.astype(np.float32) / 65535.0}

    monkeypatch.setattr(zoo, "predict", prediction)
    root = tmp_path / "profile"
    with closing(Workbench(ResearchProject.create(root, "Profile"))) as w:
        src = w.import_native(str(path))
        req = dict(
            model_id=model_id,
            source_id=src["id"],
            source_sha256=src["sha256"],
            series=0,
            selection=selection,
            invert=False,
        )
        with pytest.raises(ValueError, match="request"):
            sw.resolve(w, req)
        with pytest.raises(ValueError, match="specimen"):
            sw.resolve(w, {**req, "declared_specimen": "other"})
        req["declared_specimen"] = specimen
        if axes == "ZYX":
            for bad in (None, {"unit": "pixel", "spacing": [1.0] * 3, "axes": "ZYX"}):
                copy = deepcopy(src)
                copy["metadata"]["levels"][0]["calibration"] = bad
                with pytest.raises(ValueError, match="calibrated"):
                    sw._grid(copy, 0, selection, zoo.profile(model_id))
        job = submit_job(w, req, "profile", sw.OP)
        result = run_job(w, job["id"])["result"]
        assert result["specialist"]["declared_specimen"] == specimen
    with closing(Workbench(ResearchProject(root))) as reopened:
        rec = reopened.project.result(result["id"])
        p = rec["provenance"]
        context = describe_result(
            reopened, {"result_id": result["id"], "revision_hash": result["revision_hash"]}
        )
        assert specimen in json.dumps(context)
        assert p["selection"] == selection and p["geometry"]["unit"] == "um"
        assert p["specialist"]["resampled"] is False
        if axes == "YX":
            (row,) = p["measurements"]
            assert row["measure"] == pytest.approx(0.16 * 0.17 * 6)
            assert next(iter(row["intensity"].values()))["sum"] == image[1:3, 2:5].sum()
        else:
            assert p["measurements"] == []
            assert p["intensity_layers"]["image"]["unit"] == "unitless score"
            np.testing.assert_array_equal(reopened.project.load_array(rec["arrays"]["raw"]), image)
        out = tmp_path / "export"
        reopened.project.review(
            result["id"],
            result["revision_hash"],
            "reviewed",
            actor_id="qa-simulated-review",
            reason="Automated export test on a synthetic fixture.",
        )
        export_research_result(reopened.project, result["id"], result["revision_hash"], out)
        methods = (out / "methods.md").read_text(encoding="utf-8")
        assert specimen in methods and p["specialist"]["model"]["sha256"] in methods
        assert (
            json.loads((out / "result.json").read_text(encoding="utf-8"))["intensity_layers"]
            == p["intensity_layers"]
        )
        for field, desc in rec["arrays"].items():
            with tifffile.TiffFile(out / f"{field}.ome.tif") as exported:
                assert exported.series[0].axes == axes
                np.testing.assert_array_equal(exported.asarray(), reopened.project.load_array(desc))
                if field in p["intensity_layers"]:
                    assert p["intensity_layers"][field]["role"] in exported.ome_metadata
        p["specialist"]["declared_specimen"] = "other"
        with pytest.raises(ValueError, match="revision"):
            sw.validate_record(rec)


@pytest.mark.parametrize(
    "model_id", ["root-foundation-mobilesam", "cocomasld-psr-collagen", "cocomasld-psr-tissue"]
)
def test_original_rgb_and_score_stay_separate_through_reopen_and_export(
    tmp_path, monkeypatch, model_id
):
    import base64
    import io

    from PIL import Image

    roots = model_id == "root-foundation-mobilesam"
    shape = (285, 321) if roots else (512, 512)
    image = np.arange(np.prod(shape) * 3, dtype=np.uint8).reshape(*shape, 3)
    path = tmp_path / "test.ome.tif"
    metadata = {"axes": "YXS"}
    if not roots:
        metadata.update(
            PhysicalSizeX=0.221, PhysicalSizeY=0.222, PhysicalSizeXUnit="µm", PhysicalSizeYUnit="µm"
        )
    tifffile.imwrite(path, image, photometric="rgb", metadata=metadata)
    selection = dict(t=0, c=0, z=0, level=0, x=0, y=0, height=shape[0], width=shape[1])
    score = image[..., 0].astype(np.float32) / 255

    def prediction(m, raw, *, invert, check, spacing_yx_um=None):
        check()
        assert m.id == model_id and not invert and not raw.flags.writeable
        assert spacing_yx_um == (None if roots else [0.222, 0.221])
        np.testing.assert_array_equal(raw, image)
        return {m.outputs[0]: score}

    monkeypatch.setattr(zoo, "predict", prediction)
    root = tmp_path / "study"
    with closing(Workbench(ResearchProject.create(root, "Field"))) as w:
        src = w.import_native(str(path))
        req = dict(
            model_id=model_id,
            source_id=src["id"],
            source_sha256=src["sha256"],
            series=0,
            selection=selection,
            invert=False,
        )
        with pytest.raises(ValueError, match="request"):
            sw.resolve(w, req)
        req["declared_specimen"] = "rhizotron-roots" if roots else "liver-psr-40x"
        with pytest.raises(ValueError, match="specimen"):
            sw.resolve(w, {**req, "declared_specimen": "enteric-hu"})
        with pytest.raises(ValueError, match="full native|512"):
            sw.resolve(w, {**req, "selection": {**selection, "height": shape[0] - 1}})
        native = w.project.source(src["id"])
        edited = deepcopy(native)
        if not roots:
            edited["metadata"]["physical_calibration"] = None
            edited["metadata"]["levels"][0]["calibration"] = None
            with pytest.raises(ValueError, match="calibrated"):
                sw._grid(edited, 0, selection, zoo.profile(model_id))
        alpha = deepcopy(native)
        alpha["metadata"]["sample_semantics"] = "RGBA"
        alpha["metadata"]["dimensions"]["s"] = 4
        alpha["metadata"]["levels"][0]["dimensions"]["s"] = 4
        with pytest.raises(ValueError, match="three samples"):
            sw._grid(alpha, 0, selection, zoo.profile(model_id))
        result = run_job(w, submit_job(w, req, "rgb", sw.OP)["id"])["result"]
        assert result["measurement_channels"] == [] and result["object_count"] == 0
    with closing(Workbench(ResearchProject(root))) as w:
        key = dict(result_id=result["id"], revision_hash=result["revision_hash"])
        original = w.result_view({**key, "field": "rgb"})
        assert (
            not original["measured"]
            and original["unit"] == "uint8 RGB samples"
            and original["shape"] == list(shape)
        )
        with Image.open(io.BytesIO(base64.b64decode(original["image"].split(",")[1]))) as im:
            np.testing.assert_array_equal(np.asarray(im), image)
        view = w.result_view({**key, "field": "image"})
        assert view["unit"] == "unitless score" and not view["measured"]
        w.project.review(
            result["id"],
            result["revision_hash"],
            "reviewed",
            actor_id="qa-simulated-review",
            reason="Synthetic RGB regression fixture.",
        )
        out = tmp_path / "export"
        export_research_result(w.project, result["id"], result["revision_hash"], out)
        for layer, axes, data in [("rgb", "YXS", image), ("image", "YX", score)]:
            with tifffile.TiffFile(out / (layer + ".ome.tif")) as tif:
                assert tif.series[0].axes == axes
                np.testing.assert_array_equal(tif.asarray(), data)


def mock_prediction(model, raw, *, invert, check):
    check()
    assert not raw.flags.writeable
    if model.family == "restore":
        assert not invert
        return {"restored": raw.astype(np.float32) - 1000.5}
    assert invert
    labels = np.zeros_like(raw, dtype=np.uint32)
    labels[10:13, 15:25] = 1
    return {"labels": labels, "probability": labels.astype(np.float32) * 0.9}


def test_dark_band_inversion_does_not_invert_measurements(study, monkeypatch):
    w, req, original = study
    monkeypatch.setattr(zoo, "predict", mock_prediction)
    job = submit_job(w, req, "bands", sw.OP)
    assert submit_job(w, req, "bands", sw.OP)["id"] == job["id"]
    result = run_job(w, job["id"])["result"]
    assert result["specialist"]["model_id"] == req["model_id"]
    assert result["specialist"]["invert"] is True
    binding = {"result_id": result["id"], "revision_hash": result["revision_hash"]}
    with closing(Workbench(ResearchProject(w.project.root))) as opened:
        rec = opened.project.result(result["id"])
        p = rec["provenance"]
        (row,) = p["measurements"]
        assert row["measure"] == pytest.approx(30 * 0.4 * 0.6)
        assert row["intensity"]["1: Channel 1"]["sum"] == int(original[10:13, 15:25].sum())
        np.testing.assert_array_equal(opened.project.load_array(rec["arrays"]["image"]), original)
        assert opened.result_view({"result_id": result["id"], "labels": True})["label_image"]
        score = opened.result_view({**binding, "field": "probability"})
        assert (
            score["unit"] == "probability" and not score["measured"] and score["shape"] == [65, 70]
        )
        assert opened.result_view({**binding, "field": "image"})["measured"]
        with pytest.raises(ValueError, match="revision"):
            opened.result_view({**binding, "field": "image", "revision_hash": "0" * 64})
        context = describe_result(opened, binding)
        assert zoo.profile(req["model_id"]).name in json.dumps(context, ensure_ascii=False)
        arrays = {k: opened.project.load_array(v) for k, v in rec["arrays"].items()}
        for key in arrays:
            bad = arrays[key].copy()
            bad[0, 0] += 1
            with pytest.raises(ValueError, match="Retained pixels"):
                sw.validate_arrays(rec, {**arrays, key: bad})
        altered = deepcopy(rec)
        altered["provenance"]["measurements"][0]["voxel_count"] = 32
        with pytest.raises(ValueError, match="measurements"):
            sw.validate_arrays(altered, arrays)
        altered = deepcopy(rec)
        altered["provenance"]["specialist"]["model"]["sha256"] = "0" * 64
        with pytest.raises(ValueError, match="revision"):
            sw.validate_record(altered)


def test_restored_values_are_separate_and_unclipped(study, monkeypatch):
    w, req, original = study
    req.update(model_id="n2v-sem-torch", invert=False)
    monkeypatch.setattr(zoo, "predict", mock_prediction)
    r = run_job(w, submit_job(w, req, "n2v", sw.OP)["id"])["result"]
    rec = w.project.result(r["id"])
    assert not rec["provenance"]["measurements"]
    np.testing.assert_array_equal(
        w.project.load_array(rec["arrays"]["image"]), original.astype(np.float32) - 1000.5
    )
    np.testing.assert_array_equal(w.project.load_array(rec["arrays"]["raw"]), original)
    assert w.result_view({"result_id": r["id"]})["measured"] is False
    view = w.result_view(
        {"result_id": r["id"], "revision_hash": r["revision_hash"], "field": "raw"}
    )
    assert view["measured"] and view["shape"] == list(original.shape)


@pytest.mark.parametrize(
    "change",
    [
        {"model_id": "trackastra-general-2d", "invert": False},
        {"model_id": "n2v-sem-torch"},
        {"model_id": "plantseg-stem-2d", "invert": False},
        {"invert": 1},
        {"source_sha256": "1" * 64},
        {"series": True},
        {"checkpoint_path": "local.pt"},
    ],
)
def test_reject_mismatched_model_and_input(study, change):
    w, req, _ = study
    with pytest.raises(ValueError):
        submit_job(w, {**req, **change}, "invalid", sw.OP)


@pytest.mark.parametrize(
    "change",
    [
        {"level": 1},
        {"t": 1},
        {"c": True},
        {"x": -1},
        {"x": 15},
        {"y": 8},
        {"width": 31},
        {"z_stop": 1},
    ],
)
def test_native_region_must_match_source(study, change):
    w, req, _ = study
    with pytest.raises(ValueError):
        sw.resolve(w, {**req, "selection": {**req["selection"], **change}})


def test_cancel_during_predict_or_absent_weights_never_publishes(study, monkeypatch):
    w, req, _ = study
    assert not zoo.status(req["model_id"])["model_ready"]
    with pytest.raises((OSError, ValueError)):
        run_job(w, submit_job(w, req, "missing", sw.OP)["id"])
    assert not w.project.list_results()
    job = submit_job(w, req, "cancel", sw.OP)

    def cancel(*args, **kwargs):
        cancel_job(w.project, job["id"])
        return mock_prediction(*args, **kwargs)

    monkeypatch.setattr(zoo, "predict", cancel)
    with pytest.raises(InterruptedError, match="cancelled"):
        run_job(w, job["id"])
    assert w.project.job(job["id"])["state"] == "cancelled"
    assert not w.project.list_results()
