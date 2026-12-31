"""A held-out cohort cannot be queried repeatedly for model selection."""

from __future__ import annotations

import pytest
import test_research_training as examples

from loci_engine import training_comparison, training_dataset, training_holdout, training_runs
from loci_engine.research_project import ResearchProject
from loci_engine.workbench import Workbench


def test_reviewed_test_can_only_be_unsealed_for_one_frozen_model(tmp_path, monkeypatch):
    pytest.importorskip("onnxruntime")
    pytest.importorskip("onnx")
    p = ResearchProject.create(tmp_path / "one.loci-study", "Development")
    wb = Workbench(p)
    try:
        train = examples.field(wb, tmp_path, 1)
        valid = {**examples.field(wb, tmp_path, 2), "split": "validation"}
        held = {**examples.field(wb, tmp_path, 3), "split": "test"}
        data = wb.execute(
            "training_freeze", examples.examples(train, valid, held, exploratory=False)
        )["dataset"]
        request = examples.training_request(wb, data, epochs=1)
        result = examples.start(wb, request)
        sha = result["receipt"]["result"]["model"]["sha256"]
        compare = {
            "run_id": request["run_id"],
            "weights_sha256": sha,
            "scope": "validation",
            "baseline": "brightfield_dark",
            "decoder": {"foreground_threshold": 0.75, "min_area_px": 38},
        }
        suggestion = examples.start(
            wb, {"run_id": request["run_id"], "weights_sha256": sha}, "training_calibrate"
        )["calibration"]
        assert suggestion["schema"] == "loci.cell-operating-points/v2"
        assert suggestion["field_ids"] == [train["result_id"]]
        assert suggestion["reference"] == "reviewed"
        assert len(suggestion["trials"]) == 25
        assert (
            wb.execute("training_calibration", {"run_id": request["run_id"]})["calibration"]
            == suggestion
        )
        # A saved copy verifies old study-local selections using their original rule.
        documents = p.documents_by_kinds

        def previous_release(kinds):
            records = documents(kinds)
            for doc in records.get("training_calibration", []):
                old = {k: v for k, v in doc["data"].items() if k != "digest"}
                doc["data"] = training_dataset.seal(
                    {**old, "schema": "loci.cell-operating-points/v1"}
                )
            return records

        with monkeypatch.context() as patch:
            patch.setattr(p, "documents_by_kinds", previous_release)
            training_runs.verify_saved_copy(p)
        with pytest.raises(ValueError, match="threshold"):
            examples.start(
                wb,
                {**compare, "decoder": {"min_area_px": 1, "foreground_threshold": True}},
                "training_compare",
            )
        scored = examples.start(wb, compare, "training_compare")
        assert [row["id"] for row in scored["fields"]] == [valid["result_id"]]
        selection = {
            "review_id": scored["id"],
            "review_sha256": scored["digest"],
            "field_id": valid["result_id"],
        }
        with pytest.raises(ValueError, match="development comparison"):
            wb.execute("training_view", {**selection, "field_id": held["result_id"]})
        inspected = wb.execute("training_view", selection)
        choose = {**selection, "inspection_sha256": inspected["inspection_sha256"], "adopt": True}

        def adopt(name):
            model = wb.execute("training_adopt", {**choose, "name": name})["model"]
            assert model["card"]["config"]["foreground_threshold"] == 0.75
            assert model["card"]["config"]["min_area_px"] == 38
            return {"model_id": model["id"], "weights_sha256": sha}

        identity = adopt("Saved selection")
        other = adopt("Second selection")
        source = p.result(held["result_id"])
        on_test = {
            **identity,
            "source_id": source["source_id"],
            "source_sha256": source["source_sha256"],
            "selection": source["provenance"]["selection"],
            "working_bytes": 512 * 1024**2,
            "measurement_channels": [0],
        }
        with pytest.raises(ValueError, match="sealed test group"):
            wb.execute("training_predict", on_test)
        with pytest.raises(ValueError, match="sealed test group"):
            examples.start(wb, {**on_test, "measure_now": True}, "training_save")

        def consent(model):
            state = wb.execute("training_holdout", model)
            assert state["state"] == "ready" and state["fields"] == state["groups"] == 1
            return {**model, "choice_sha256": state["choice_sha256"], "freeze": True}

        frozen = consent(identity)
        blocked = consent(other)
        # Stale reviews can be checked before committing the irreversible
        # selection. No test pixels, predictions or arrays may enter this check.
        with monkeypatch.context() as patch:
            history = p._bound_review_history
            envelope = p._result_envelope

            def changed(result_id, revision_hash):
                events = history(result_id, revision_hash)
                if result_id == held["result_id"]:
                    return [{**events[-1], "disposition": "excluded"}]
                return events

            def fail_if_loaded(*args, **kwargs):
                raise AssertionError("holdout read before a decision was recorded")

            patch.setattr(p, "_bound_review_history", changed)
            patch.setattr(p, "load_array", fail_if_loaded)
            patch.setattr(training_dataset, "bound_pair", fail_if_loaded)
            with pytest.raises(ValueError, match="Excluded or stale"):
                wb.execute("training_holdout", identity)
            assert envelope(held["result_id"])["source_id"] == source["source_id"]
            with pytest.raises(ValueError, match="Excluded or stale"):
                examples.start(wb, frozen, "training_evaluate")
            assert not p.documents(training_holdout.LOCK)
        with pytest.raises(ValueError, match="Confirm"):
            examples.start(wb, {**frozen, "freeze": 1}, "training_evaluate")
        assert not p.documents(training_holdout.LOCK)
        with monkeypatch.context() as patch:

            def fail(*args, **kwargs):
                assert (
                    p.documents(training_holdout.LOCK)[0]["data"]["choice"]["model_id"]
                    == identity["model_id"]
                )
                raise InterruptedError("first field")

            patch.setattr(training_dataset, "bound_pair", fail)
            with pytest.raises(InterruptedError, match="first field"):
                examples.start(wb, frozen, "training_evaluate")
        assert wb.execute("training_holdout", identity)["state"] == "locked"
        training_runs.verify_saved_copy(p)
        with pytest.raises(ValueError, match="sealed test group"):
            wb.execute("training_predict", on_test)
        with pytest.raises(ValueError, match="sealed test group"):
            examples.start(wb, {**on_test, "measure_now": True}, "training_save")
        assert wb.execute("training_holdout", other) == {"state": "locked_elsewhere"}
        with pytest.raises(ValueError, match="different model"):
            examples.start(wb, blocked, "training_evaluate")
        result = examples.start(wb, frozen, "training_evaluate")["evaluation"]
        assert result["summary"]["scope"] == "reviewed-test"
        replay = wb.execute("training_predict", on_test)
        assert replay["labels_sha256"] == result["hashes"][held["result_id"]][0]
        with pytest.raises(ValueError, match="sealed test group"):
            wb.execute("training_predict", {**on_test, **other})
        with pytest.raises(ValueError, match="sealed test group"):
            wb.execute(
                "training_predict", {**on_test, "selection": {**on_test["selection"], "width": 60}}
            )
        assert set(result["hashes"]) == {held["result_id"]}
        assert result["summary"]["summary"]["reference_objects"] == 3
        assert result["rows"][0]["split"] == "test" and not result["rows"][0]["descriptor"]
        with pytest.raises(ValueError, match="forbidden"):
            training_comparison.rank_fields(result["rows"], seed=1)
        assert examples.start(wb, frozen, "training_evaluate")["evaluation"] == result
        assert len(p.documents(training_holdout.SCORE)) == 1
        cold = Workbench(ResearchProject(p.root))
        try:
            assert cold.execute("training_holdout", identity)["evaluation"] == result
            training_runs.verify_saved_copy(cold.project)
            records = cold.project.documents_by_kinds

            def damaged(kinds):
                snapshots = records(kinds)
                for doc in snapshots.get(training_holdout.SCORE, []):
                    doc["data"]["lock_sha256"] = "0" * 64
                return snapshots

            with monkeypatch.context() as patch:
                patch.setattr(cold.project, "documents_by_kinds", damaged)
                with pytest.raises(ValueError, match="integrity"):
                    training_runs.verify_saved_copy(cold.project)
        finally:
            cold.close()
    finally:
        wb.close()


def test_calibration_cannot_use_held_out_images_or_mix_review_quality():
    from loci_engine.training_calibration import sample_training_rows

    rows = [
        {
            "id": f"{i:032x}",
            "image_sha256": f"{i:064x}",
            "group": f"Well {i % 5}",
            "objects": int(i == 9),
            "split": "train",
            "reference": "teacher" if i % 2 else "reviewed",
        }
        for i in range(100)
    ]
    selected = sample_training_rows(
        [*rows, *[{**rows[9], "reference": "reviewed", "split": k} for k in ["test", "validation"]]]
    )
    assert len(selected) == 15 and all(
        v["split"] == "train" and v["reference"] == "teacher" for v in selected
    )
    assert rows[9] in selected
    rows[54]["objects"] = 2
    selected = sample_training_rows(rows)
    assert all(v["reference"] == "reviewed" for v in selected) and rows[54] in selected
    assert sample_training_rows(list(reversed(rows))) == selected


@pytest.mark.parametrize("positive", [{1, 3}, set(range(8))])
def test_calibration_follows_training_pixels_across_studies(positive):
    from loci_engine.training_calibration import sample_training_rows

    rows = [
        {
            "id": f"{i:032x}",
            "image_sha256": f"{i:064x}",
            "group": "Well 1",
            "objects": int(i in positive),
            "split": "train",
            "reference": "teacher",
        }
        for i in range(8)
    ]
    other = [{**r, "id": f"{15 - i:032x}"} for i, r in enumerate(rows)]

    def indices(fields, **options):
        return [int(r["image_sha256"], 16) for r in sample_training_rows(fields, **options)]

    # Top up with a positive field if all three initial picks are negative.
    expected = [0, 4, 7] if 0 in positive else [0, 4, 1]
    assert indices(rows) == indices(other[::-1]) == expected
    assert indices(other, schema="loci.cell-operating-points/v1") == [7, 3, 0]


def test_calibration_checks_the_digest_and_the_sampling_version():
    from loci_engine.training_calibration import checked_calibration

    for version in (1, 2):
        record = training_dataset.seal({"schema": f"loci.cell-operating-points/v{version}"})
        assert checked_calibration(record) == record
        with pytest.raises(ValueError, match="integrity"):
            checked_calibration({**record, "field_ids": ["changed"]})
    with pytest.raises(ValueError, match="integrity"):
        checked_calibration(training_dataset.seal({"schema": "loci.cell-operating-points/v3"}))
