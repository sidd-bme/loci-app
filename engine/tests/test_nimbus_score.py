"""Headless saved-field integration. The Nimbus checkpoint and inference are test doubles."""

import hashlib
import json
from types import SimpleNamespace

import numpy as np
import pytest
import tifffile

import loci_engine
from loci_engine import zoo_specialists
from loci_engine.nimbus_score import score_marker
from loci_engine.research_jobs import run_job, submit_job
from loci_engine.research_labels_import import ALIGNMENT, create_import_grant, import_labels
from loci_engine.research_project import ResearchProject
from loci_engine.workbench import Workbench

MODEL_SHA = hashlib.sha256(b"pinned").hexdigest()


def _digest(array):
    return hashlib.sha256(array.tobytes()).hexdigest()


@pytest.fixture
def model(monkeypatch):
    calls = SimpleNamespace(read=0, predict=0, during=None)

    def read(*, cancel_check):
        cancel_check()
        calls.read += 1
        return b"pinned"

    def profile(key):
        assert key == "nimbus-v1"
        return SimpleNamespace(checkpoint=SimpleNamespace(read=read, sha256=MODEL_SHA))

    def predict(content, raw, labels, *, marker, single_field_dataset, cancel_check):
        assert content == b"pinned" and single_field_dataset is True
        assert raw.shape == labels.shape and labels.dtype == np.uint32
        calls.predict += 1
        calls.raw, calls.labels = raw, labels
        ids = np.unique(labels[labels > 0])
        prediction = SimpleNamespace(
            object_ids=ids,
            scores=np.linspace(0.125, 0.875, len(ids)),
            metadata={
                "model": "nimbus-v1",
                "model_sha256": MODEL_SHA,
                "marker": marker,
                "source_sha256": _digest(raw),
                "labels_uint32_sha256": _digest(labels),
                "quantile": 0.999,
                "normalization_value": 23.625,
                "runtime": {"private_path": "/private/ignored"},
            },
        )
        if calls.during:
            calls.during(prediction)
        cancel_check()
        return prediction

    monkeypatch.setattr(zoo_specialists, "profile", profile)
    monkeypatch.setattr(loci_engine, "zoo_nimbus", SimpleNamespace(predict=predict), raising=False)
    return calls


@pytest.fixture
def bench(tmp_path):
    w = Workbench(ResearchProject.create(tmp_path / "study", "Marker scoring"))
    try:
        yield w
    finally:
        w.close()


def _native(w, image, axes="CYX", names=None):
    path = w.project.root.parent / "original.ome.tif"
    metadata = {"axes": axes}
    if names:
        metadata["Channel"] = {"Name": names}
    tifffile.imwrite(path, image, ome=True, photometric="minisblack", metadata=metadata)
    return w.import_native(str(path))


@pytest.fixture
def scene(bench):
    image = np.zeros((2, 64, 96), dtype=np.uint16)
    image[0, 4:17, 10:23] = 101
    image[0, 32:54, 32:55] = 252
    image[1] = np.arange(64 * 96, dtype=np.uint16).reshape(64, 96)
    image[1, 5, 15] += 1
    labels = np.zeros((64, 96), dtype=np.uint32)
    labels[image[0] == 101] = 2**31 - 1
    labels[image[0] == 252] = 39
    source = _native(bench, image, names=["/private/marker", "Reporter 2"])
    return bench, source, image, labels


def _import(w, source, labels):
    path = w.project.root.parent / "private-labels.tif"
    tifffile.imwrite(path, labels, metadata={"axes": "YX"})
    binding = {"source_id": source["id"], "source_sha256": source["sha256"]}
    grant = create_import_grant(w, str(path), **binding, selection=dict(t=0, c=0, z=0, level=0))
    return import_labels(w, {**binding, "grant_id": grant["grant_id"], "alignment": ALIGNMENT})[
        "result"
    ]


def _recipe(w, source, *, steps=None, selection=None):
    return w.run_recipe(
        {
            "source_id": source["id"],
            "selection": selection or {"c": 0},
            "recipe": {
                "steps": steps or [],
                "segmentation": {"method": "components", "threshold": 50},
                "measurement_channels": [0],
            },
        }
    )["result"]


def _binding(record):
    return {"result_id": record["id"], "revision_hash": record["revision_hash"]}


def _request(record, channel=1):
    return {**_binding(record), "channel": channel, "single_field_dataset": True}


def _delete(w, parent, label):
    binding = _binding(parent)
    digest = w.execute("correction_info", binding)["label_sha256"]
    return w.execute(
        "correct_result",
        {
            **binding,
            "operations": [{"op": "delete", "label": label, "expected_input_sha256": digest}],
        },
    )["result"]


def _snapshot(path):
    return {p: hashlib.sha256(p.read_bytes()).hexdigest() for p in path.rglob("*") if p.is_file()}


def test_sparse_ids_unrounded_raw_other_channel_and_no_writes(scene, model):
    w, source, image, labels = scene
    result = _import(w, source, labels)
    w.project.review(result["id"], result["revision_hash"], "pending", reason="private notes")
    before = _snapshot(w.project.root.parent)
    response = score_marker(w, _request(result))
    assert before == _snapshot(w.project.root.parent)
    assert model.read == model.predict == 1
    np.testing.assert_array_equal(model.raw, image[1])
    np.testing.assert_array_equal(model.labels, labels)
    assert json.loads(json.dumps(response, allow_nan=False)) == {
        "schema": "loci.nimbus-scores/v1",
        **_request(result),
        "source_id": source["id"],
        "source_sha256": source["sha256"],
        "marker": "Reporter 2",
        "model_id": "nimbus-v1",
        "model_sha256": MODEL_SHA,
        "normalization_value": 23.625,
        "quantile": 0.999,
        "total": 2,
        "rows": [
            {
                "label": i,
                "score": score,
                "mean_intensity": float(image[1, labels == i].mean(dtype=np.float64)),
                "area_px": int((labels == i).sum()),
            }
            for i, score in [(39, 0.125), (2**31 - 1, 0.875)]
        ],
    }


def test_processed_recipe_scores_original_and_hides_path_like_channel_name(scene, model):
    w, source, image, _ = scene
    result = _recipe(w, source, steps=[{"op": "subtract_constant", "value": 10}])
    response = score_marker(w, _request(result, 0))
    np.testing.assert_array_equal(model.raw, image[0])
    assert response["marker"] == "Channel 1" and "private" not in json.dumps(response)
    assert [r["mean_intensity"] for r in response["rows"]] == [101, 252]


@pytest.mark.parametrize("dtype", ["uint8", "float32"])
def test_no_background_and_disconnected_pixels_belong_to_the_original_id(bench, model, dtype):
    raw = (np.arange(64 * 64).reshape(64, 64) % 251).astype(dtype)
    if dtype == "float32":
        raw /= 23
    src = _native(bench, raw, axes="YX")
    labels = np.full_like(raw, 7, dtype=np.uint32)
    labels[5:10, 12:17] = 100_001
    labels[52:56, 1:20] = 100_001
    result = _import(bench, src, labels)
    response = score_marker(bench, _request(result, 0))
    assert model.raw.dtype == raw.dtype
    assert [r["label"] for r in response["rows"]] == [7, 100_001]
    for row in response["rows"]:
        values = raw[labels == row["label"]]
        assert row["mean_intensity"] == float(values.mean(dtype=np.float64))
        assert row["area_px"] == values.size


@pytest.mark.parametrize("imported", [True, False])
def test_corrections_and_remeasurement_require_entire_authorized_chain(
    scene, model, imported, monkeypatch
):
    w, source, _, labels = scene
    root = _import(w, source, labels) if imported else _recipe(w, source)
    parent = w.execute("remeasure_labels", {**_binding(root), "measurement_channels": [1]})[
        "result"
    ]
    edited = _delete(w, parent, 39 if imported else 2)
    grants = {r["id"]: r["revision_hash"] for r in [root, parent, edited]}
    request = _request(edited)
    assert score_marker(w, request, authorized_revisions=grants)["total"] == 1
    assert np.unique(model.labels).tolist() == [0, 2**31 - 1 if imported else 1]
    monkeypatch.setattr(w.project, "load_array", lambda *_: pytest.fail("read mask"))
    monkeypatch.setattr(w, "load_scalar", lambda *_a, **_k: pytest.fail("read channel"))
    for key in grants:
        partial = grants.copy()
        del partial[key]
        with pytest.raises(PermissionError, match="grant"):
            score_marker(w, request, authorized_revisions=partial)
    w.project.review(root["id"], root["revision_hash"], "excluded")
    with pytest.raises(ValueError, match="excluded"):
        score_marker(w, request)
    assert model.read == 1


def test_instanseg_pair_is_bound_and_both_revisions_required(scene, model, monkeypatch):
    from test_instanseg_workbench import synthetic_inference

    from loci_engine import instanseg_backend

    monkeypatch.setattr(instanseg_backend, "run_instanseg", synthetic_inference)
    w, source, image, _ = scene
    args = {
        "source_id": source["id"],
        "source_sha256": source["sha256"],
        "series": 0,
        "selection": w.selection(source["id"], {"c": 0}),
        "input_channels": [0, 1],
    }
    job = submit_job(w, args, "paired", "instanseg_segment")
    nuclei, cells = run_job(w, job["id"])["results"]
    request = _request(cells)
    grants = {cells["id"]: cells["revision_hash"]}
    for peer_grant in ({}, {nuclei["id"]: None}):
        with pytest.raises(PermissionError):
            score_marker(w, request, authorized_revisions=grants | peer_grant)
    grants[nuclei["id"]] = nuclei["revision_hash"]
    with pytest.raises(ValueError, match="whole-cell"):
        score_marker(w, _request(nuclei), authorized_revisions=grants)
    report = score_marker(w, request, authorized_revisions=grants)
    assert [row["label"] for row in report["rows"]] == [7, 55]
    np.testing.assert_array_equal(model.raw, image[1])
    assert model.predict == 1


def test_saved_adaptive_mask(scene, model):
    from test_research_adaptive import _request as adaptive_request

    w, source, image, _ = scene
    result = w.execute("classical_run", adaptive_request(source["id"], 96, 64))["result"]
    assert score_marker(w, _request(result))["total"] > 0
    np.testing.assert_array_equal(model.raw, image[1])


def test_saved_cellpose_mask(scene, model, tmp_path, monkeypatch):
    from test_research_cellpose import _patch_runtime
    from test_research_cellpose import _request as cellpose_request

    from loci_engine import local_memory

    _patch_runtime(monkeypatch, tmp_path)
    monkeypatch.setattr(local_memory, "installed_memory", lambda: 32 * 1024**3)
    w, source, image, _ = scene
    args = cellpose_request(source["id"], measurement_channels=[0])
    args["selection"].update(width=96, height=64)
    preview = run_job(w, submit_job(w, args, "preview", "cellpose_preview")["id"])["preview"]
    adopt = {"preview_id": preview["id"], "preview_sha256": preview["preview_sha256"]}
    result = run_job(w, submit_job(w, adopt, "adopt", "cellpose_adopt")["id"])["result"]
    assert score_marker(w, _request(result))["total"] == 2
    np.testing.assert_array_equal(model.raw, image[1])


def test_closed_request_and_grants_before_pixel_reads(scene, model, monkeypatch):
    w, source, _, _ = scene
    result = _recipe(w, source)
    request = _request(result)
    monkeypatch.setattr(w.project, "load_array", lambda *_: pytest.fail("read mask"))
    monkeypatch.setattr(w, "load_scalar", lambda *_a, **_k: pytest.fail("read channel"))
    for key in request:
        with pytest.raises(ValueError):
            score_marker(w, {k: v for k, v in request.items() if k != key})
    for bad in [
        {"marker": "Made up"},
        {"threshold": 0.5},
        {"revision_hash": "a" * 64},
        {"result_id": "invalid"},
        *({"channel": v} for v in (None, True, -1, 1.0, "1", 2)),
        *({"single_field_dataset": v} for v in (False, 1, "true", None)),
    ]:
        with pytest.raises(ValueError):
            score_marker(w, request | bad)
    with pytest.raises(PermissionError):
        score_marker(w, request, authorized_revisions={result["id"]: "a" * 64})
    assert not model.read


@pytest.mark.parametrize(
    "shape,axes", [((64, 95), "YX"), ((2, 64, 96), "ZYX"), ((2, 64, 96), "TYX")]
)
def test_stack_time_or_invalid_dimensions_are_not_one_complete_field(bench, model, shape, axes):
    image = np.zeros(shape, dtype=np.uint8)
    image[..., 5:25, 5:25] = 100
    src = _native(bench, image, axes)
    record = _recipe(bench, src, selection={"z": 0, "t": 0})
    with pytest.raises(ValueError, match="scalar field"):
        score_marker(bench, _request(record, 0))
    assert not model.read


def test_no_implicit_crop(scene, model):
    w, source, _, _ = scene
    record = _recipe(w, source, selection=dict(x=0, y=0, width=64, height=64))
    with pytest.raises(ValueError, match="complete"):
        score_marker(w, _request(record))
    assert not model.read


@pytest.mark.parametrize("unit", ["µm", "reference frame"])
def test_conflicting_stage_positions_refused_even_with_same_shape(bench, model, unit):
    image = np.zeros((2, 64, 64), dtype=np.uint16)
    image[:, 5:30, 12:23] = 100
    path = bench.project.root.parent / "shifted.ome.tif"
    tifffile.imwrite(
        path,
        image,
        ome=True,
        metadata={"axes": "CYX", "Plane": {"PositionX": [0, 10], "PositionXUnit": [unit, unit]}},
    )
    result = _recipe(bench, bench.import_native(str(path)))
    with pytest.raises(ValueError, match="stage positions"):
        score_marker(bench, _request(result))
    assert not model.read


@pytest.mark.parametrize("bad_pixel", ["negative", "constant", "signed"])
def test_marker_input_refused_before_loading_model(bench, model, bad_pixel):
    raw = np.zeros((2, 64, 64), dtype="int16" if bad_pixel == "signed" else "float32")
    raw[0, 5:25, 5:25] = 100
    if bad_pixel != "constant":
        raw[1, 0, 0] = -1 if bad_pixel == "negative" else 25
    source = _native(bench, raw)
    record = _recipe(bench, source)
    with pytest.raises(ValueError, match="nonnegative"):
        score_marker(bench, _request(record))
    assert not model.read


def test_rgb_derived_mask_has_no_original_scalar_marker(bench, model):
    path = bench.project.root.parent / "rgb.tif"
    rgb = np.zeros((64, 64, 3), dtype=np.uint8)
    rgb[4:40, 8:30, :] = 255
    tifffile.imwrite(path, rgb, photometric="rgb")
    source = bench.import_native(str(path))
    result = bench.run_recipe(
        {
            "source_id": source["id"],
            "recipe": {
                "input_transform": "rgb_intensity",
                "segmentation": {"method": "components", "threshold": 0.5},
            },
        }
    )["result"]
    with pytest.raises(ValueError, match="scalar"):
        score_marker(bench, _request(result, 0))
    assert not model.read


def test_acquisition_metadata_must_match_file_and_session(scene, model):
    w, source, _, _ = scene
    record = _recipe(w, source)
    with w.project.connection() as db:
        db.execute(
            "UPDATE sources SET record=json_set(record, '$.metadata.channel_names[1]', 'forged')"
        )
    with pytest.raises(ValueError, match="original scalar"):
        score_marker(w, _request(record))
    assert not model.read


@pytest.mark.parametrize("count", [0, 1024, 1025])
def test_object_limit_never_truncates(scene, model, count):
    w, source, _, labels = scene
    labels.fill(1 if count else 0)
    labels.flat[:count] = np.arange(1, count + 1)
    record = _import(w, source, labels)
    if count == 1024:
        response = score_marker(w, _request(record))
        assert response["total"] == len(response["rows"]) == 1024
    else:
        with pytest.raises(ValueError, match="1024"):
            score_marker(w, _request(record))
        assert not model.read


@pytest.mark.parametrize("fault", ["geometry", "receipt", "measurement", "edit", "context"])
def test_rehashed_inconsistent_records_refused_before_inference(scene, model, fault):
    w, source, _, labels = scene
    result = _import(w, source, labels)
    if fault in {"edit", "context"}:
        result = _delete(w, result, 39)
    record = w.project.result(result["id"])
    p = record["provenance"]
    if fault == "geometry":
        p["geometry"]["affine"][0][3] += 1
    elif fault == "measurement":
        p["measurements"][0]["voxel_count"] += 1
    elif fault == "edit":
        p["correction"]["operations"][0]["changed_voxels"] += 1
    else:
        p["external_labels"]["labels_sha256"] = "0" * 64
    forged = w.project.save_result(
        source_id=source["id"],
        kind=record["kind"],
        parent_id=record["parent_id"],
        arrays={k: w.project.load_array(v) for k, v in record["arrays"].items()},
        provenance=p,
    )
    with pytest.raises(ValueError):
        score_marker(w, _request(forged))
    assert not model.read


@pytest.mark.parametrize(
    "fault", ["source", "mask", "review", "cancel", "grant", "scores", "identity", "hash"]
)
def test_drift_cancellation_and_invalid_predictions_fail_closed(scene, model, fault):
    w, source, _, _ = scene
    result = _recipe(w, source)
    record = w.project.result(result["id"])
    grants = {record["id"]: record["revision_hash"]}

    def during(prediction):
        if fault == "source":
            (w.project.root.parent / "original.ome.tif").write_bytes(b"replaced")
        elif fault == "mask":
            (w.project.arrays / (record["arrays"]["labels"]["sha256"] + ".npy")).write_bytes(b"x")
        elif fault == "review":
            w.project.review(record["id"], record["revision_hash"], "reviewed")
        elif fault == "grant":
            grants.clear()
        elif fault == "scores":
            prediction.scores[0] = np.nan
        elif fault == "identity":
            prediction.object_ids = prediction.object_ids[::-1]
        elif fault == "hash":
            prediction.metadata["labels_uint32_sha256"] = "b" * 64

    model.during = during
    with pytest.raises(InterruptedError):
        score_marker(w, _request(result), check=lambda: True)
    assert not model.read
    error = {"cancel": InterruptedError, "grant": PermissionError}.get(fault, ValueError)
    with pytest.raises(error):
        score_marker(
            w,
            _request(result),
            authorized_revisions=grants,
            check=lambda: fault == "cancel" and model.predict == 1,
        )
    assert model.predict == 1
