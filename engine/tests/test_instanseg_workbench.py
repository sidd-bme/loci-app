"""Paired native results retain independently measurable masks, binding and history."""

import copy
import hashlib
import sqlite3
from types import SimpleNamespace

import numpy as np
import pytest
import tifffile
from test_agent_policy import source_result_policy

from loci_engine import instanseg_backend as backend
from loci_engine import instanseg_spec as spec
from loci_engine import instanseg_workbench as iw
from loci_engine.agent_study import authorize_result
from loci_engine.research_interchange import export_project, import_project
from loci_engine.research_jobs import cancel_job, run_job, submit_job
from loci_engine.research_project import ResearchProject
from loci_engine.research_rpc import dispatch_research
from loci_engine.workbench import Workbench


@pytest.fixture
def scene(tmp_path):
    raw = np.arange(2 * 3 * 2 * 48 * 50, dtype=np.uint16).reshape(2, 3, 2, 48, 50)
    path = tmp_path / "registered.ome.tif"
    tifffile.imwrite(
        path,
        raw,
        ome=True,
        photometric="minisblack",
        metadata={
            "axes": "TCZYX",
            "PhysicalSizeX": 0.5,
            "PhysicalSizeY": 0.5,
            "PhysicalSizeXUnit": "um",
            "PhysicalSizeYUnit": "um",
        },
    )
    w = Workbench(ResearchProject.create(tmp_path / "study", "Paired native layers"))
    src = w.import_native(str(path))
    req = {
        "source_id": src["id"],
        "source_sha256": src["sha256"],
        "series": 0,
        "selection": dict(t=1, c=2, z=1, x=5, y=3, width=40, height=36, level=0),
        "input_channels": [2, 0],
    }
    yield w, req, raw[1, [2, 0], 1, 3:39, 5:45]
    w.close()


def synthetic_inference(planes, *, acquisition_pixel_size_um, cancel_check):
    # The storage contract is testable without installing weights or an ML runtime.
    cancel_check()
    grid = spec.validate_instanseg_grid(
        planes.shape, planes.dtype, acquisition_pixel_size_um=acquisition_pixel_size_um
    )
    labels = np.zeros((2, *planes.shape[1:]), dtype="<u4")
    labels[0, 1:4, 3:7] = 7
    labels[0, 15:20, 21:26] = 33
    labels[1, 12:25, 18:29] = 7
    labels[1, 26:31, 31:34] = 55
    windows = [np.percentile(p.astype(np.float32), [0.1, 99.9]).tolist() for p in planes]
    layers = {
        name: backend._seal_compartment_layer(
            labels[i].astype(np.float32), name, i, list(planes.shape[1:])
        )
        for i, name in enumerate(iw.KINDS)
    }
    receipt = dict(
        schema=spec.RECEIPT_SCHEMA,
        model_id=spec.MODEL_ID,
        artifact_id=spec.ARTIFACT_ID,
        model_version=spec.MODEL_VERSION,
        model_source=spec.MODEL_SOURCE_URL,
        model_license=spec.MODEL_LICENSE,
        training_data_lineage=spec.TRAINING_DATA_LINEAGE,
        publication_doi=spec.PUBLICATION_DOI,
        archive_sha256=spec.ARCHIVE_SHA256,
        archive_bytes=spec.ARCHIVE_SIZE,
        weights_sha256=spec.WEIGHTS_SHA256,
        weights_bytes=spec.WEIGHTS_SIZE,
        archive_members_sha256={n: d for n, (_, d) in spec.ARCHIVE_MEMBERS.items()},
        runtime=dict(
            versions=dict(spec.REQUIRED_RUNTIME_VERSIONS),
            torch_git_version=spec.EXPECTED_TORCH_GIT_VERSION,
            torch_build_configuration_sha256="0" * 64,
            device="cpu",
            intra_op_threads=1,
            deterministic_algorithms=True,
            autocast=False,
            python_version="synthetic",
        ),
        parameters=spec.expected_parameters(grid, windows),
        shape_cyx=list(planes.shape),
        shape_yx=list(planes.shape[1:]),
        input_dtype=planes.dtype.str,
        input_planes_sha256=hashlib.sha256(planes.tobytes()).hexdigest(),
        compartments={name: layer.summary() for name, layer in layers.items()},
        cross_layer_id_equivalence=False,
        id_semantics="Independent IDs in each output layer",
        adopted=False,
    )
    return SimpleNamespace(**layers, receipt=receipt)


def test_both_layers_reopen_select_correct_review_and_portable(monkeypatch, scene, tmp_path):
    w, req, raw = scene
    monkeypatch.setattr(backend, "run_instanseg", synthetic_inference)
    job = submit_job(w, req, "paired", "instanseg_segment")
    out = run_job(w, job["id"])
    assert out["job"]["state"] == "succeeded"
    pair = out["result"]["instanseg_pair"]
    assert list(pair) == ["nuclei", "cells"]
    assert list(pair.values()) == out["job"]["result_ids"] == [s["id"] for s in out["results"]]
    assert submit_job(w, req, "paired", "instanseg_segment")["id"] == job["id"]
    assert run_job(w, job["id"])["job"]["result_ids"] == list(pair.values())
    reopened = Workbench(ResearchProject(w.project.root))
    try:
        policy = source_result_policy(tmp_path, reopened.project, req["source_id"])
        for index, (layer, identity) in enumerate(pair.items()):
            record = reopened.project.result(identity)
            p = record["provenance"]
            assert out["results"][index]["method_label"] == f"InstanSeg {layer}"
            assert out["results"][index]["series"] == req["series"]
            assert out["results"][index]["measurement_channels"] == req["input_channels"]
            assert p["instanseg_layer"] == layer and p["instanseg_pair"] == pair
            assert p["instanseg"]["parameters"]["acquisition_pixel_size_um"] == [0.5, 0.5]
            assert p["instanseg"]["cross_layer_id_equivalence"] is False
            binding = {"result_id": identity, "revision_hash": record["revision_hash"]}
            assert (
                reopened.execute("select_result", {**binding, "expected_revision": index})[
                    "result"
                ]["id"]
                == identity
            )
            context = reopened.execute("describe_result", binding)
            assert spec.WEIGHTS_SHA256 in str(context["model"]) and "torch_git_version" in str(
                context["runtime"]
            )
            np.testing.assert_array_equal(
                reopened.project.load_array(record["arrays"]["input_planes"]), raw
            )
            np.testing.assert_array_equal(
                reopened.project.load_array(record["arrays"]["image"]), raw[0]
            )
            mask = reopened.project.load_array(record["arrays"]["labels"])
            assert [r["label"] for r in p["measurements"]] == ([7, 33] if index == 0 else [7, 55])
            for row in p["measurements"]:
                selected = mask == row["label"]
                assert row["measure"] == pytest.approx(selected.sum() * 0.25)
                assert row["measure_unit"] == "um^2"
                for plane, channel in zip(raw, req["input_channels"], strict=True):
                    key = f"{channel + 1}: {p['channel_metadata']['channels'][channel]['name']}"
                    assert row["intensity"][key]["sum"] == float(plane[selected].sum())
            with pytest.raises(PermissionError, match="native study inspection"):
                authorize_result(policy, reopened, identity)
            reopened.project.review(
                identity, record["revision_hash"], "reviewed", reason="Inspected layer"
            )
            info = reopened.execute("correction_info", binding)
            edit = submit_job(
                reopened,
                {
                    **binding,
                    "operations": [
                        {"op": "delete", "label": 7, "expected_input_sha256": info["label_sha256"]}
                    ],
                },
                f"edit-{layer}",
                "correct_result",
            )
            edited = run_job(reopened, edit["id"])
            child = reopened.project.result(edited["result"]["id"])
            assert (
                child["parent_id"] == identity
                and child["provenance"]["measurements"][0]["intensity"]
                == p["measurements"][1]["intensity"]
            )
            assert len(child["provenance"]["measurements"]) == 1
            with pytest.raises(PermissionError, match="native study inspection"):
                authorize_result(policy, reopened, child["id"])
            assert reopened.project.result(identity) == record
        archive = tmp_path / "results.zip"
        export_project(reopened.project, archive)
        restored = import_project(archive, tmp_path / "restored")
        for identity in pair.values():
            assert restored.result(identity) == reopened.project.result(identity)
            assert restored.review_state(identity)["disposition"] == "reviewed"
    finally:
        reopened.close()


@pytest.mark.parametrize(
    "change",
    [
        {"input_channels": []},
        {"input_channels": [2, 2]},
        {"input_channels": [2, True]},
        {"input_channels": [0, 2]},
        {"input_channels": [2, 3]},
        {"series": 1},
        {"source_sha256": "b" * 64},
        {"acquisition_pixel_size_um": 0.5},
        {"selection": {"level": 1}},
        {"selection": {"width": 49}},
        {"selection": {"z": 2}},
    ],
)
def test_invalid_binding_before_inference(scene, change):
    w, req, _ = scene
    request = {**req, **change}
    if "selection" in change:
        request["selection"] = {**req["selection"], **change["selection"]}
    with pytest.raises(ValueError):
        submit_job(w, request, "invalid", "instanseg_segment")
    assert w.project.list_jobs() == []


def test_cancelled_inference_rejects_both_layers_and_agent_submit(monkeypatch, scene):
    w, req, _ = scene
    with pytest.raises(PermissionError, match="manual model selection"):
        submit_job(w, req, "agent", "instanseg_segment", owner={})
    job = submit_job(w, req, "cancel", "instanseg_segment")

    def cancelled(planes, *, acquisition_pixel_size_um, cancel_check):
        cancel_job(w.project, job["id"])
        cancel_check()
        pytest.fail("Cancellation was ignored")

    monkeypatch.setattr(backend, "run_instanseg", cancelled)
    with pytest.raises(InterruptedError):
        run_job(w, job["id"])
    assert w.project.job(job["id"])["state"] == "cancelled"
    assert w.project.list_results() == []


def test_failure_in_second_insert_rolls_back_pair_and_job(monkeypatch, scene):
    w, req, _ = scene
    monkeypatch.setattr(backend, "run_instanseg", synthetic_inference)
    with w.project.connection() as db:
        db.execute("""CREATE TRIGGER reject_second BEFORE INSERT ON results
                      WHEN (SELECT count(*) FROM results)>0
                      BEGIN SELECT RAISE(ABORT, 'pair write failed'); END""")
    job = submit_job(w, req, "interrupted-publication", "instanseg_segment")
    with pytest.raises(sqlite3.IntegrityError, match="pair write failed"):
        run_job(w, job["id"])
    assert w.project.list_results() == []
    assert w.project.job(job["id"])["result_ids"] == []
    assert w.project.job(job["id"])["state"] == "failed"


def test_result_pair_and_raw_array_tampering(monkeypatch, scene, tmp_path):
    w, req, _ = scene
    monkeypatch.setattr(backend, "run_instanseg", synthetic_inference)
    out = run_job(w, submit_job(w, req, "bound", "instanseg_segment")["id"])
    a, b = [w.project.result(i) for i in out["job"]["result_ids"]]
    dependent = w.project.save_result(
        source_id=req["source_id"],
        kind="custom-dependent",
        arrays={"image": np.zeros((2, 2), dtype=np.uint8)},
        provenance={
            "selection": req["selection"],
            "measurement_channels": [0, 2],
            "parent_result": {"result_id": a["id"], "revision_hash": a["revision_hash"]},
        },
    )
    policy = source_result_policy(tmp_path, w.project, req["source_id"])
    with pytest.raises(PermissionError, match="native study inspection"):
        authorize_result(policy, w, dependent["id"])
    with pytest.raises(ValueError, match="absent"):
        iw.validate_parents(a, {})
    sibling = copy.deepcopy(b)
    sibling["provenance"]["series"] += 1
    with pytest.raises(ValueError, match="companion"):
        iw.validate_parents(a, {b["id"]: sibling})
    arrays = {k: w.project.load_array(v).copy() for k, v in a["arrays"].items()}
    arrays["paired_labels"][0, 0] = 44
    with pytest.raises(ValueError, match="compartment summary"):
        iw.validate_arrays(a, arrays)
    arrays["input_planes"][1, 0, 0] += 1
    with pytest.raises(ValueError, match="raw measurement planes"):
        iw.validate_arrays(a, arrays)


def test_setup_requires_exact_native_path_and_offline_status(monkeypatch, tmp_path):
    monkeypatch.setenv("LOCI_MODEL_HOME", str(tmp_path / "missing"))
    assert dispatch_research("research_instanseg_status", {})["model_present"] is False
    for method, params in [
        ("research_instanseg_status", {"path": "/tmp"}),
        ("research_instanseg_install", {"path": "wrong"}),
        ("research_instanseg_install", {"path": str(tmp_path), "extra": True}),
    ]:
        with pytest.raises(ValueError):
            dispatch_research(method, params)


def test_preview_runs_on_native_selection_without_storing_results(monkeypatch, scene):
    w, req, _ = scene
    monkeypatch.setattr(backend, "run_instanseg", synthetic_inference)
    operation = "instanseg_preview"
    with pytest.raises(PermissionError):
        submit_job(w, req, "assistant-preview", operation, owner={"policy_sha256": "a" * 64})
    def reject_storage(*args, **kwargs):
        raise AssertionError("Preview attempted to create a result artifact")
    monkeypatch.setattr(w.project, "store_array", reject_storage)
    output = run_job(w, submit_job(w, req, "manual-preview", operation)["id"])
    assert output["job"]["state"] == "succeeded" and output["job"]["result_ids"] == []
    assert output["request"] == req and output["receipt"]
    assert len(output["layers"]) == 2
    assert all(layer["overlay"].startswith("data:image/png;base64,") for layer in output["layers"])
    assert not w.project.list_results()
