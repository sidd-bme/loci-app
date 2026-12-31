"""Training uses the actual saved study and its source and correction records."""

from __future__ import annotations

import numpy as np
import pytest
import tifffile

from loci_engine import training_dataset as ds
from loci_engine.research_project import ResearchProject, canonical_json
from loci_engine.workbench import Workbench

RIGHTS = {
    "private_training": True,
    "remote_training": False,
    "export_weights": False,
    "basis": "Generated examples for integration testing",
}


def field(wb, tmp_path, i, *, reviewed=True, rgb=False):
    y, x = np.indices((118, 164))
    center = (i * 3) % 11
    body = np.minimum.reduce(
        [
            np.hypot(y - 42, x - 37 - center),
            np.hypot(y - 70 - center, x - 118),
            np.hypot(y - 33, x - 102 + center),
        ]
    )
    image = (
        27000 + np.random.default_rng(i + 91).integers(0, 150, y.shape) - 16000 * (body < 14)
    ).astype(np.uint16)
    if rgb:
        image = np.stack([image, image // 2, image], axis=-1)
    path = tmp_path / f"field-{i}.tif"
    tifffile.imwrite(path, image, photometric="rgb" if rgb else "minisblack")
    src = wb.import_native(str(path))
    request = {
        "source_id": src["id"],
        "selection": {"x": 4, "y": 2, "width": 151, "height": 111},
        "recipe": {
            "segmentation": {
                "method": "transmitted_light",
                "modality": "brightfield",
                "polarity": "dark",
                "diameter_px": 28,
                "sensitivity": 0,
                "exclude_border": False,
                "add_seeds": [],
                "remove_seeds": [],
            },
            "measurement_channels": [] if rgb else [0],
            "working_bytes": 512 * 1024**2,
            **({"input_transform": "rgb_intensity"} if rgb else {}),
        },
    }
    result = wb.run_recipe(request)["result"]
    if reviewed:
        wb.project.review(result["id"], result["revision_hash"], "reviewed")
    preview = ds.field_preview(
        wb, {"result_id": result["id"], "revision_hash": result["revision_hash"]}
    )
    assert preview["field"]["objects"] == 3
    assert preview["image"].startswith("data:image/png;base64,")
    assert preview["human_reviewed"] is reviewed
    assert preview["field"]["selection"]["x"] == 4
    assert preview["field"]["mapping"]["mode"] == ("rgb_intensity" if rgb else "channel")
    return {
        "result_id": result["id"],
        "revision_hash": result["revision_hash"],
        "review_sha256": preview["field"]["review_sha256"],
        "reference": "reviewed" if reviewed else "teacher",
        "coverage": "complete",
        "split": "train",
        "minutes": 2.5 if reviewed else None,
        "group": f"Well {i}",
    }


@pytest.fixture
def bench(tmp_path):
    wb = Workbench(ResearchProject.create(tmp_path / "test.loci-study", "Private training"))
    try:
        yield wb
    finally:
        wb.close()


def examples(*fields, **changes):
    return {
        "fields": list(fields),
        "exploratory": True,
        "name": "Pilot run",
        "rights": RIGHTS,
        **changes,
    }


def test_freeze_reopen_and_detect_review_drift(bench, tmp_path):
    a = field(bench, tmp_path, 1)
    b = {**field(bench, tmp_path, 2, rgb=True), "split": "validation"}
    c = {**field(bench, tmp_path, 3), "split": "test"}
    data = ds.freeze(bench, examples(a, b, c, exploratory=False))["dataset"]
    assert data["counts"] == {"train": 1, "validation": 1, "test": 1}
    project = ResearchProject(bench.project.root)
    new = Workbench(project)
    try:
        record = ds.load_dataset(project, data["id"], data["digest"])
        for row in record["split"]["rows"]:
            x, y = ds.bound_pair(new, record, row)
            assert x.shape == y.shape == (111, 151)
        with pytest.raises(ValueError, match="immutable"):
            project.put_document(ds.DATASET, data["id"], record, expected_revision=1)
        with pytest.raises(ValueError, match="sealed test"):
            ds.freeze(new, examples({**c, "split": "train", "group": "Renamed"}))
        project.review(a["result_id"], a["revision_hash"], "pending")
        row = next(row for row in record["split"]["rows"] if row["id"] == a["result_id"])
        with pytest.raises(ValueError, match="review changed"):
            ds.bound_pair(new, record, row)
        with pytest.raises(ValueError, match="review changed"):
            ds.freeze(new, examples(a))
    finally:
        new.close()


def test_refuse_teacher_promotion_and_changed_pixels(bench, tmp_path):
    a = field(bench, tmp_path, 12, reviewed=False)
    with pytest.raises(ValueError, match="as a person"):
        ds.freeze(bench, examples({**a, "reference": "reviewed"}))
    with pytest.raises(ValueError):
        ds.freeze(bench, examples({**a, "coverage": "partial"}))
    with pytest.raises(ValueError):
        ds.freeze(bench, examples({**a, "revision_hash": "f" * 64}))
    with pytest.raises(ValueError):
        ds.freeze(bench, examples(a, rights={**RIGHTS, "private_training": False}))
    result = ds.freeze(bench, examples(a))["dataset"]
    data = ds.load_dataset(bench.project, result["id"], result["digest"])
    (tmp_path / "field-12.tif").write_bytes(b"changed")
    with pytest.raises(ValueError):
        ds.bound_pair(bench, data, data["split"]["rows"][0])


def training_request(wb, dataset, *, base=None, **options):
    import uuid

    library = wb.execute("training_library", {})
    if not library["local_training"]:
        pytest.skip("Optional training worker not installed")
    config = {
        **library["defaults"],
        "patch_size": 64,
        "epochs": 2,
        "batch_size": 2,
        "patches_per_field": 2,
        "diameter_px": 28,
        **options,
    }
    spec = {
        "dataset_id": dataset["id"],
        "dataset_sha256": dataset["digest"],
        "config": config,
        "target": None,
        "base_model_id": base,
    }
    plan = wb.execute("training_plan", spec)
    return {
        "run_id": uuid.uuid4().hex,
        "spec": spec,
        "authorization_sha256": plan["authorization_sha256"],
        "train": True,
        "transfer": False,
        "retrieve": False,
    }


def start(wb, request, operation="training_start"):
    import uuid

    from loci_engine.research_jobs import run_job, submit_job

    job = submit_job(wb, request, uuid.uuid4().hex, operation)
    return run_job(wb, job["id"])


def test_end_to_end_worker_and_permission_boundaries(bench, tmp_path):
    from loci_engine.research_jobs import submit_job

    a, b = field(bench, tmp_path, 11), field(bench, tmp_path, 12)
    dataset = bench.execute("training_freeze", examples(a, {**b, "split": "validation"}))["dataset"]
    request = training_request(bench, dataset)
    with pytest.raises(PermissionError):
        submit_job(bench, request, "request:100", "training_start", owner={})
    with pytest.raises(ValueError, match="Approve"):
        start(bench, {**request, "transfer": True})
    with pytest.raises(ValueError, match="Approve"):
        start(bench, {**request, "train": False})
    spec = request["spec"]
    with pytest.raises(ValueError, match="changed"):
        start(bench, {**request, "spec": {**spec, "config": {**spec["config"], "epochs": 25}}})
    result = start(bench, request)
    assert result["job"]["state"] == "succeeded"
    assert result["receipt"]["result"]["steps"] == 2
    assert not (bench.project.root / "training-v1" / request["run_id"] / "inputs").exists()
    assert not bench.project.documents("training_model")
    reopened = Workbench(ResearchProject(bench.project.root))
    try:
        status = reopened.execute("training_status", {"run_id": request["run_id"]})
        assert status["receipt"] == result["receipt"]
        assert status["checkpoint_epoch"] == 2
        assert status["curve"] == result["receipt"]["result"]["curve"]
        assert status["job"]["id"] == result["job"]["id"]
        assert status["progress"]["stage"] == "finished"
        with pytest.raises(ValueError, match="already finished"):
            start(reopened, request, "training_resume")
    finally:
        reopened.close()


def train_and_compare(wb, tmp_path):
    inputs = [
        field(wb, tmp_path, 21),
        {**field(wb, tmp_path, 22, reviewed=False), "split": "validation"},
    ]
    ds = wb.execute("training_freeze", examples(*inputs))["dataset"]
    req = training_request(wb, ds, epochs=2)
    fit = start(wb, req)
    compare = {
        "run_id": req["run_id"],
        "weights_sha256": fit["receipt"]["result"]["model"]["sha256"],
        "baseline": "dark",
        "scope": "development",
    }
    scored = start(wb, compare, "training_compare")
    assert scored["priorities"]["suggested"][0]["id"] == inputs[1]["result_id"]
    assert (
        scored["summary"]["splits"]["validation"]["references"]["reviewed"]["summary"][
            "field_count"
        ]
        == 0
    )
    assert (
        scored["summary"]["splits"]["train"]["references"]["reviewed"]["summary"]["field_count"]
        == 1
    )
    binding = {"review_id": scored["id"], "review_sha256": scored["digest"]}
    review = wb.execute("training_review", binding)
    assert review == {k: v for k, v in scored.items() if k != "job"}
    pick = {**binding, "field_id": inputs[1]["result_id"]}
    view = wb.execute("training_view", pick)
    name = "Cells from two fields"
    adopt = {**pick, "adopt": True, "name": name, "inspection_sha256": view["inspection_sha256"]}
    with pytest.raises(ValueError, match="Inspect this exact"):
        wb.execute("training_adopt", {**adopt, "inspection_sha256": "1" * 64})
    model = wb.execute("training_adopt", adopt)["model"]
    assert model["card"]["teacher_fields"] == 1 and model["card"]["exploratory"]
    assert model["card"]["weights_sha256"] == compare["weights_sha256"]
    return ds, model


def test_keep_comparison_replays_without_claiming_a_field_was_opened(bench, tmp_path, monkeypatch):
    from loci_engine import training_models

    _, inspected = train_and_compare(bench, tmp_path)
    assert inspected["inspection_sha256"] == inspected["verified_field"]["sha256"]
    save = {
        "review_id": inspected["review_id"],
        "review_sha256": inspected["review_sha256"],
        "adopt": True,
        "name": "Saved from scores",
    }
    comparison = bench.execute("training_review", {
        "review_id": save["review_id"], "review_sha256": save["review_sha256"]
    })
    first = comparison["fields"][0]["id"]
    with pytest.raises(ValueError, match="Comparison changed"):
        bench.execute("training_adopt", {**save, "review_sha256": "a" * 64})
    for partial in ({"field_id": first}, {"inspection_sha256": None}):
        with pytest.raises(ValueError, match="Missing"):
            bench.execute("training_adopt", {**save, **partial})
    with pytest.raises(ValueError, match="Confirm adoption"):
        bench.execute("training_adopt", {**save, "adopt": False})

    def no_preview(*args, **kwargs):
        pytest.fail("Saving a model must not render display layers")

    monkeypatch.setattr(training_models, "layers", no_preview)
    kept = bench.execute("training_adopt", save)["model"]
    assert kept["inspection_sha256"] is None
    assert kept["verified_field"]["id"] == first
    assert len(kept["verified_field"]["sha256"]) == 64
    assert kept["card"] == {**inspected["card"], "name": save["name"]}

    original = training_models._field_score

    def drift(*args, **kwargs):
        score, grids = original(*args, **kwargs)
        return {**score, "group": "changed"}, grids

    monkeypatch.setattr(training_models, "_field_score", drift)
    with pytest.raises(ValueError, match="Predictions changed"):
        bench.execute("training_adopt", save)
    assert len(bench.project.documents(training_models.runs.MODEL)) == 2


def test_parent_training_acquisitions_cannot_become_validation(bench, tmp_path):
    frozen, model = train_and_compare(bench, tmp_path)
    parent = ds.load_dataset(bench.project, frozen["id"], frozen["digest"])
    row = next(r for r in parent["split"]["rows"] if r["split"] == "train")
    held = {
        **{k: row[k] for k in ("reference", "coverage", "revision_hash")},
        "result_id": row["id"],
        "minutes": None,
        "review_sha256": parent["bindings"][row["id"]]["review_sha256"],
        "split": "validation",
        "group": "renamed",
    }
    fresh = field(bench, tmp_path, 31)
    sibling = {**field(bench, tmp_path, 32), "split": "validation", "group": "  wELL  21  "}
    for valid in (held, sibling):
        # Starting over without the parent remains a legitimate development experiment.
        child = ds.freeze(bench, examples(fresh, valid))["dataset"]
        training_request(bench, child)
        with pytest.raises(ValueError, match="parent.*training"):
            training_request(bench, child, base=model["id"])


def test_compare_adopt_predict_raw_measure_and_adapt(bench, tmp_path):
    ds, model = train_and_compare(bench, tmp_path)
    a = field(bench, tmp_path, 25)
    result = bench.project.result(a["result_id"])
    request = {
        "model_id": model["id"],
        "weights_sha256": model["card"]["weights_sha256"],
        "source_id": result["source_id"],
        "source_sha256": result["source_sha256"],
        "selection": result["provenance"]["selection"],
        "measurement_channels": [0],
        "working_bytes": 512 * 1024**2,
    }
    preview = bench.execute("training_predict", request)
    assert preview["objects"] > 0
    with pytest.raises(ValueError, match="differs"):
        start(bench, {**request, "preview_sha256": "3" * 64}, "training_save")
    saved = start(bench, {**request, "preview_sha256": preview["preview_sha256"]}, "training_save")
    assert saved["result"]["object_count"] == preview["objects"]
    for invalid in (
        {}, {"measure_now": 1}, {"measure_now": False},
        {"measure_now": True, "preview_sha256": preview["preview_sha256"]},
    ):
        with pytest.raises(ValueError):
            start(bench, {**request, **invalid}, "training_save")
    direct = start(bench, {**request, "measure_now": True}, "training_save")
    assert direct["result"]["object_count"] == preview["objects"]
    assert direct["result"]["id"] != saved["result"]["id"]
    assert direct["measurements"] == saved["measurements"]
    # A reviewed reference distinct from the prediction is still on an exposed field.
    fresh = field(bench, tmp_path, 26)
    with pytest.raises(ValueError, match="saved cell prediction"):
        bench.execute("training_freeze", examples(fresh, {**a, "split": "test"}))
    # Development remains available for corrections on that same field.
    bench.execute("training_freeze", examples(fresh, {**a, "split": "validation"}))
    new = Workbench(ResearchProject(bench.project.root))
    try:
        retained = new.project.result(saved["result"]["id"])
        assert retained["provenance"]["cell_model"]["labels_sha256"] == preview["labels_sha256"]
        assert retained["provenance"]["cell_model"]["preview_sha256"] == preview["preview_sha256"]
        measured = new.project.result(direct["result"]["id"])
        assert not measured.get("review")
        assert measured["arrays"] == retained["arrays"]
        titles = {
            row["id"]: (row["trained_model_name"], row["trained_model_sha256"])
            for row in new.navigation_snapshot()["results"]
            if "trained_model_name" in row
        }
        assert titles == {
            r["id"]: (model["card"]["name"], r["provenance"]["cell_model"]["model_sha256"])
            for r in (retained, measured)
        }
        for row in new.snapshot()["results"]:
            assert "trained_model_name" not in row and "trained_model_sha256" not in row
        binding = measured["provenance"]["cell_model"].copy()
        assert "preview_sha256" not in binding
        from loci_engine.training_config import digest
        from loci_engine.training_runs import navigation_model_name

        assert navigation_model_name(new.project, {**binding, "model_sha256": "3" * 64}, {}) is None
        for key in ("weights_sha256", "model_sha256", "plan_sha256"):
            other = {**binding, key: "4" * 64}
            other.pop("prediction_sha256")
            other["prediction_sha256"] = digest(other)
            assert navigation_model_name(new.project, other, {}) is None
        assert binding.pop("prediction_sha256") == digest(binding)
        assert binding["labels_sha256"] == preview["labels_sha256"]
        labels = new.project.load_array(retained["arrays"]["labels"])
        raw = tifffile.imread(tmp_path / "field-25.tif")[2:113, 4:155]
        for row in retained["provenance"]["measurements"]:
            samples = raw[labels == row["label"]]
            assert len(samples) == row["voxel_count"]
            assert samples.mean() == row["intensity"]["source_channel_0"]["mean"]
        assert (
            new.execute("training_predict", request)["preview_sha256"] == preview["preview_sha256"]
        )
        assert new.execute("training_library", {})["models"] == [model]
        child = training_request(new, ds, base=model["id"], epochs=1)
        trained = start(new, child)
        assert trained["receipt"]["result"]["model"]["sha256"] != model["card"]["weights_sha256"]
        scored = start(
            new,
            {
                "run_id": child["run_id"],
                "weights_sha256": trained["receipt"]["result"]["model"]["sha256"],
                "baseline": "parent",
                "scope": "validation",
            },
            "training_compare",
        )
        assert len(scored["fields"]) == 1 and scored["fields"][0]["baseline"] is not None
    finally:
        new.close()


@pytest.mark.parametrize("legacy", [False, True])
def test_cancel_then_cold_resume_matches_fresh_worker(bench, tmp_path, monkeypatch, legacy):
    import uuid

    from loci_engine import training_runs
    from loci_engine.research_jobs import cancel_job, run_job, submit_job

    a = field(bench, tmp_path, 81)
    dataset = bench.execute("training_freeze", examples(a))["dataset"]
    request = training_request(bench, dataset, epochs=8, patch_size=128, patches_per_field=4)
    from loci_engine.training_config import LEGACY_SAMPLER

    def historical_request():
        plan = training_runs.plan_for(bench, request["spec"], sampler=LEGACY_SAMPLER)
        return {**request, "authorization_sha256": plan["authorization_sha256"]}

    if legacy:
        request = historical_request()
        # Previously issued approval cannot authorize an unrelated new fit.
        with pytest.raises(ValueError, match="plan changed"):
            training_runs.preflight_job(bench, "training_start", request)
    original = training_runs.launch

    def stop_after_epoch(*args, **kwargs):
        progress = kwargs["on_progress"]

        def stop(event):
            progress(event)
            if event["checkpoint_epoch"] >= 1:
                cancel_job(bench.project, job["id"])

        return original(*args, **{**kwargs, "on_progress": stop})

    with monkeypatch.context() as mp:
        if legacy:
            mp.setattr(training_runs, "SAMPLER", LEGACY_SAMPLER)
        job = submit_job(bench, request, uuid.uuid4().hex, "training_start")
        mp.setattr(training_runs, "launch", stop_after_epoch)
        with pytest.raises(InterruptedError):
            run_job(bench, job["id"])
    assert bench.project.job(job["id"])["state"] == "cancelled"
    new = Workbench(ResearchProject(bench.project.root))
    try:
        state = new.execute("training_status", {"run_id": request["run_id"]})
        assert state["checkpoint_epoch"] >= 1 and state["receipt"] is None
        assert state["job"]["state"] == "cancelled"
        assert len(state["curve"]) == state["checkpoint_epoch"]
        resumed = start(new, request, "training_resume")["receipt"]["result"]
        duplicate = {**request, "run_id": uuid.uuid4().hex}
        with monkeypatch.context() as mp:
            if legacy:
                mp.setattr(training_runs, "SAMPLER", LEGACY_SAMPLER)
            uninterrupted = start(new, duplicate)["receipt"]["result"]
        assert resumed == uninterrupted
        training_runs.verify_saved_copy(new.project)
        from loci_engine import training_models

        rid = request["run_id"]
        assert training_models._context(new, rid)[2]["result"] == resumed
        if legacy:
            # A valid v1 receipt still cannot stand in for a v2 approval. Reseal
            # the outer records so that only the worker-plan binding detects it.
            run = training_runs.get_run(new.project, rid)
            returned = training_runs.return_record(new.project, run)
            del run["digest"], returned["digest"]
            approved = run["plan"]
            del approved["authorization_sha256"]
            approved["sampler"] = training_runs.SAMPLER
            approved["authorization_sha256"] = training_runs.digest(approved)
            run = training_runs.seal(run)
            returned = training_runs.seal({**returned, "run_sha256": run["digest"]})
            # Simulate a modified study on disk. Normal put_document refuses
            # either replacement, as required for immutable training records.
            for kind, data in ((training_runs.RUN, run), (training_runs.RESULT, returned)):
                record = training_runs.get_document(new.project, kind, rid)
                with new.project.connection() as db:
                    db.execute(
                        "UPDATE documents SET record=? WHERE kind=? AND id=?",
                        (canonical_json({**record, "data": data}), kind, rid),
                    )
            with pytest.raises(ValueError, match="approved field sampling order"):
                training_models._context(new, rid)
    finally:
        new.close()


@pytest.mark.parametrize(
    "operation,body",
    [
        ("training_plan", {"config": {}}),
        ("training_dataset", {"dataset_id": "1" * 32}),
        ("training_field", {}),
        ("training_status", {}),
        ("training_share", {"confirm": True}),
        ("training_holdout", {"model_id": "1" * 32}),
        ("training_view", {"field_id": "1" * 32}),
    ],
)
def test_incomplete_training_commands_are_validation_errors(bench, operation, body):
    with pytest.raises(ValueError, match="Missing"):
        bench.execute(operation, body)
    assert bench.project.list_jobs() == []


def test_save_as_keeps_verified_private_lineage_and_archive_omits_it(bench, tmp_path):
    import zipfile

    from loci_engine import training_runs as runs
    from loci_engine.research_interchange import export_project, import_project
    from loci_engine.research_session import clone_study

    dataset, model = train_and_compare(bench, tmp_path)
    a = field(bench, tmp_path, 28)
    result = bench.project.result(a["result_id"])
    spec = dict(
        model_id=model["id"],
        weights_sha256=model["card"]["weights_sha256"],
        source_id=result["source_id"],
        source_sha256=result["source_sha256"],
        selection=result["provenance"]["selection"],
        measurement_channels=[0],
        working_bytes=512 * 1024**2,
    )
    preview = bench.execute("training_predict", spec)
    prediction = start(
        bench, {**spec, "preview_sha256": preview["preview_sha256"]}, "training_save"
    )["result"]
    archive = tmp_path / "Portable.zip"
    export_project(bench.project, archive)
    with zipfile.ZipFile(archive) as z:
        for name in z.namelist():
            assert "training-v1" not in name and "documents/training_" not in name
            if name.endswith(".json"):
                data = z.read(name)
                assert RIGHTS["basis"].encode() not in data
                assert b"training_start" not in data and b"training_compare" not in data
    portable = import_project(archive, tmp_path / "exchange.loci-study")
    assert not portable.documents(runs.MODEL)
    assert portable.result(prediction["id"])["revision_hash"] == prediction["revision_hash"]

    target = tmp_path / "cloned.loci-study"
    clone_study(bench.project, target)
    original = bench.project.root / "training-v1"
    original.rename(tmp_path / "disconnected")
    copy = Workbench(ResearchProject(target))
    try:
        actual = copy.execute("training_predict", spec)
        assert actual["preview_sha256"] == preview["preview_sha256"]
        assert actual["labels_sha256"] == preview["labels_sha256"]
        assert runs.verified_model(copy.project, model["id"])[0] == model
        assert ds.load_dataset(copy.project, dataset["id"], dataset["digest"])
        assert runs.status(copy.project, model["run_id"])["checkpoint_epoch"] == 2
        weights = runs.model_path(copy.project, model)
        weights.write_bytes(weights.read_bytes()[:-1] + bytes([weights.read_bytes()[-1] ^ 1]))
        bad = tmp_path / "invalid.loci-study"
        with pytest.raises(ValueError):
            clone_study(copy.project, bad)
        assert not bad.exists()
        assert not list(tmp_path.glob(".loci-save-*"))
    finally:
        copy.close()
