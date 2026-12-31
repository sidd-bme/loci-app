"""Regression tests for C-01, C-03, and C-05: producer interop, scoped channels, remeasurement."""

from __future__ import annotations

import copy
import hashlib
import json
from pathlib import Path

import numpy as np
import pytest
import tifffile
from test_experiment_intensity import references, request, reseal, sample
from test_experiment_observations import CREATE, GET, creation
from test_intensity_reports import reader as reader  # noqa: F401
from test_intensity_reports import rehash_manifest, run_readers
from test_research_cellpose import _patch_runtime
from test_research_cellpose import _request as cellpose_request

from loci_engine import (
    experiment_intensity,
    experiment_observations,
    local_memory,
    research_data_export,
)
from loci_engine import research_intensity_export as export
from loci_engine.models import CellposeSettings
from loci_engine.producer_capabilities import (
    COMPARE_MASK_PARENT_KINDS,
    EDITABLE_EXTENSION_KINDS,
    SPOT_COUNT_LABEL_KINDS,
    resolve_measured_channel_key,
)
from loci_engine.research_channels import save_channels
from loci_engine.research_data_export import _safe
from loci_engine.research_export import export_research_result
from loci_engine.research_intensity_reports import execute, load
from loci_engine.research_jobs import run_job, submit_job
from loci_engine.research_project import ResearchProject, canonical_json
from loci_engine.workbench import Workbench


def _write_3ch_ome(path: Path, *, offset: int = 0) -> None:
    # Shape TCZYX = (1, 3, 1, 12, 14) matching test_research_cellpose's fake labels
    data = np.zeros((1, 3, 1, 12, 14), dtype=np.uint16)
    # Object 1 at [1:4, 2:5] (9 px)
    data[0, 0, 0, 1:4, 2:5] = 100 + offset
    data[0, 1, 0, 1:4, 2:5] = 250 + offset
    data[0, 2, 0, 1:4, 2:5] = 500 + offset
    # Object 2 at [7:10, 9:12] (9 px)
    data[0, 0, 0, 7:10, 9:12] = 200 + offset
    data[0, 1, 0, 7:10, 9:12] = 450 + offset
    data[0, 2, 0, 7:10, 9:12] = 900 + offset
    tifffile.imwrite(
        path,
        data,
        ome=True,
        metadata={
            "axes": "TCZYX",
            "PhysicalSizeX": 0.5,
            "PhysicalSizeXUnit": "µm",
            "PhysicalSizeY": 0.5,
            "PhysicalSizeYUnit": "µm",
            "Channel": {"Name": ["DAPI", "SECRET_UNGRANTED_CH1", "Ki67"]},
        },
    )


@pytest.fixture
def scoped_producers(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    wb = Workbench(ResearchProject.create(tmp_path / "study", "Scoped Cellpose Study"))
    _patch_runtime(monkeypatch, tmp_path)
    monkeypatch.setattr(local_memory, "installed_memory", lambda: 32 * 1024**3)
    p1 = tmp_path / "field1.ome.tif"
    p2 = tmp_path / "field2.ome.tif"
    _write_3ch_ome(p1, offset=0)
    _write_3ch_ome(p2, offset=100)
    s1 = wb.import_native(str(p1))
    s2 = wb.import_native(str(p2))

    adopted_ids = []
    for idx, src in enumerate((s1, s2), start=1):
        wb.execute(
            "sample",
            {
                "id": src["id"],
                "data": {
                    "study": "Scoped Cellpose Study",
                    "sample": f"sample-{idx}",
                    "condition": "ctrl",
                    "biological_replicate": f"R{idx}",
                    "plate": None,
                    "well": None,
                },
                "expected_revision": 0,
            },
        )
        req = {
            "source_id": src["id"],
            "profile_id": "cellpose-sam-v2",
            "selection": {
                "x": 0,
                "y": 0,
                "width": 14,
                "height": 12,
                "t": 0,
                "c": 0,
                "z": 0,
                "level": 0,
            },
            "settings": CellposeSettings(device="cpu").to_dict(),
            "measurement_channels": [0, 2],
            "working_bytes": 512 * 1024**2,
        }
        pjob = submit_job(wb, req, f"cp-prev-{idx}", "cellpose_preview")
        prun = run_job(wb, pjob["id"])
        ajob = submit_job(
            wb,
            {
                "preview_id": prun["preview"]["id"],
                "preview_sha256": prun["preview"]["preview_sha256"],
            },
            f"cp-adopt-{idx}",
            "cellpose_adopt",
        )
        arun = run_job(wb, ajob["id"])
        rid = arun["result"]["id"]
        rec = wb.project.result(rid)
        assert rec["provenance"]["channel_metadata"]["scope"] == "selected-channels"
        assert "SECRET_UNGRANTED_CH1" not in json.dumps(rec)
        wb.project.review(rid, rec["revision_hash"], "reviewed")
        adopted_ids.append(rid)

    try:
        yield wb, adopted_ids, s2
    finally:
        wb.close()


def test_adopted_scoped_cellpose_interoperates_with_experiment_intensity_without_leaking_unselected(
    scoped_producers,
) -> None:
    """C-01: Adopted Cellpose with scoped [0, 2] channels works in Study -> Intensity
    while keeping SECRET_UNGRANTED_CH1 out of the adopted result record."""
    wb, adopted_ids, s2 = scoped_producers
    # Study -> Intensity catalog and preview succeed on adopted scoped Cellpose results
    cat = experiment_intensity.catalog(wb.project, adopted_ids)
    assert len(cat["results"]) == 2
    descriptors = {d["channel"]: d["id"] for d in cat["results"][0]["descriptors"]}
    assert "source_channel_2" in descriptors
    metric_id = descriptors["source_channel_2"]
    preview = experiment_intensity.preview(
        wb.project,
        {
            "result_ids": adopted_ids,
            "endpoint": {
                "schema": experiment_intensity.ENDPOINT_SCHEMA,
                "kind": "raw-channel-intensity",
                "statistic": "mean",
                "unit": "source-intensity",
                "compartment": "object",
            },
            "metric_ids": {rid: metric_id for rid in adopted_ids},
            "declaration": {
                "channel": "Ki67",
                "acquisition_context": "Same microscope and exposure",
                "rationale": "Adopted Cellpose-SAM v2 on matched fields",
            },
        },
    )
    # Field 1 Ki67 means: (500, 900) -> 700; Field 2 Ki67 means: (600, 1000) -> 800; Cond mean = 750
    assert preview["conditions"][0]["mean"] == pytest.approx(750.0)
    # Re-validate saved report round-trip
    validated = experiment_intensity.validate_report(preview)
    assert validated["report_hash"] == preview["report_hash"]

    # Never auto-pool adopted Cellpose with a distinct classical recipe on field 2
    classic = wb.execute(
        "run_recipe",
        {
            "source_id": s2["id"],
            "selection": {
                "x": 0,
                "y": 0,
                "width": 14,
                "height": 12,
                "t": 0,
                "c": 0,
                "z": 0,
                "level": 0,
            },
            "recipe": {
                "steps": [],
                "segmentation": {
                    "method": "components",
                    "threshold": 50,
                    "polarity": "bright",
                    "min_size": 1,
                    "exclude_border": False,
                },
                "measurement_channels": [0, 2],
                "gates": [],
                "working_bytes": 512 * 1024**2,
            },
        },
    )["result"]
    wb.project.review(classic["id"], classic["revision_hash"], "reviewed")
    mixed_cat = experiment_intensity.catalog(wb.project, [adopted_ids[0], classic["id"]])
    m0 = {d["channel"]: d["id"] for d in mixed_cat["results"][0]["descriptors"]}["source_channel_2"]
    m1 = {d["channel"]: d["id"] for d in mixed_cat["results"][1]["descriptors"]}["3: Ki67"]
    with pytest.raises(ValueError, match="Incompatible producer method"):
        experiment_intensity.preview(
            wb.project,
            {
                "result_ids": [adopted_ids[0], classic["id"]],
                "endpoint": {
                    "schema": experiment_intensity.ENDPOINT_SCHEMA,
                    "kind": "raw-channel-intensity",
                    "statistic": "mean",
                    "unit": "source-intensity",
                    "compartment": "object",
                },
                "metric_ids": {adopted_ids[0]: m0, classic["id"]: m1},
                "declaration": {
                    "channel": "Ki67",
                    "acquisition_context": "Mixed methods",
                    "rationale": "Should refuse pooling Cellpose with classical components",
                },
            },
        )


def _export_cells(wb, results, channel, target):
    table = wb.execute(CREATE, creation(results, channel=channel))
    table_id = table["table_id"]
    plan = export.plan(wb.project, table_id, input_kind=experiment_observations.KIND)
    export.publish(wb.project, table_id, plan, target)
    return table, json.loads((target / "report.json").read_text())


def test_scoped_cells_export_checks_explicit_channel_indices(scoped_producers, tmp_path, reader):
    wb, ids, _ = scoped_producers
    target = tmp_path / "scoped-cells"
    table, report = _export_cells(
        wb, [wb.project.result(rid) for rid in ids], "source_channel_2", target
    )
    page = wb.execute(GET, table)
    assert [feature["channel_index"] for feature in page["features"]] == [2, 2]
    assert [row["value"] for row in page["rows"]] == [500, 900, 600, 1000]
    assert run_readers(target, reader)[0]["conditions"][0]["mean"] == 750

    # Reseal the entire package so rejection tests the raw-channel join itself.
    for mutate in (
        lambda b: b["producing_channels"]["channels"].append(b["channel"]["metadata"]),
        lambda b: b["producing_channels"]["channels"][0].pop("index"),
        lambda b: b["producing_channels"]["channels"][1].update(name="wrong"),
        lambda b: b["object_channel"].update(index=0),
        lambda b: b["object_channel"].update(index=2.0),
        lambda b: b["descriptor"].update(channel="source_channel_0"),
    ):
        forged = copy.deepcopy(report)
        mutate(forged["bindings"][0])
        reseal(forged)
        for name, contents in export._contents(forged, {}, experiment_observations.KIND).items():
            (target / name).write_text(contents, encoding="utf-8")
        manifest = json.loads((target / "manifest.json").read_text())
        manifest["report_hash"] = forged["report_hash"]
        (target / "manifest.json").write_text(canonical_json(manifest))
        rehash_manifest(target)
        assert "raw channel mismatch" in run_readers(target, reader, expected_ok=False)[0]


def _binding(record):
    return {"result_id": record["id"], "revision_hash": record["revision_hash"]}


def test_scoped_remeasurement_can_narrow_without_rewriting_producer(scoped_producers):
    wb, ids, _ = scoped_producers
    parent = wb.project.result(ids[0])
    child = wb.execute("remeasure_labels", {**_binding(parent), "measurement_channels": [0]})
    result = wb.project.result(child["result"]["id"])
    wb.project.review(result["id"], result["revision_hash"], "reviewed")
    report = experiment_intensity.preview(wb.project, request([result], channel="source_channel_0"))
    binding = report["bindings"][0]
    assert [c["index"] for c in binding["producing_channels"]["channels"]] == [0, 2]
    assert [c["index"] for c in binding["measurement_channel_metadata"]["channels"]] == [0]
    assert [o["value"] for o in report["observations"]] == [100, 200]
    binding["measurement_channel_metadata"]["channel_metadata_sha256"] = "0" * 64
    with pytest.raises(ValueError, match="epoch"):
        experiment_intensity.validate_report(reseal(report))


def test_saved_full_cellpose_scope_replays_only_the_exact_earlier_method(tmp_path, monkeypatch):
    wb = Workbench(ResearchProject.create(tmp_path / "study", "Earlier methods"))
    _patch_runtime(monkeypatch, tmp_path)
    path = tmp_path / "native.ome.tif"
    _write_3ch_ome(path)
    source = wb.import_native(str(path))
    run = wb.execute("cellpose_run", cellpose_request(source["id"], measurement_channels=[2]))
    result = wb.project.result(run["result"]["id"])
    p = result["provenance"]
    assert "original_names" in p["channel_metadata"]
    wb.project.review(result["id"], result["revision_hash"], "reviewed")
    sample(wb.project, result)
    spec = request([result], channel="source_channel_2")
    current = experiment_intensity.preview(wb.project, spec)

    # 80fb7990: direct Cellpose included the model's nested profile, but not the
    # separate top-level profile. Reconstruct from the actual producer, independently.
    old = copy.deepcopy(current)
    fields = {k: copy.deepcopy(p[k]) for k in ("model", "runtime", "settings", "segmentation")}
    fields["segmentation"].pop("count")
    method = old["bindings"][0]["scope"]["method"]
    method.update(
        sha256=hashlib.sha256(canonical_json(fields).encode()).hexdigest(), settings=_safe(fields)
    )
    assert method != current["bindings"][0]["scope"]["method"]
    old["software"]["implementation"] = {
        "kind": "source-modules-sha256",
        "sha256": "d00a35428ca437d5ab41195cd26b1bef2f27ca8c139c663806dcc4b436d1c0a4",
    }
    reseal(old)
    frozen = canonical_json(old)
    with pytest.raises(ValueError, match="Inputs changed|method/run scope"):
        execute(wb.project, "intensity_save", {"report": old})
    identity = old["report_hash"][:32]
    wb.project.put_document("intensity_report", identity, old, expected_revision=0)
    wb.project.put_document(
        experiment_observations.KIND,
        identity,
        {
            "schema": experiment_observations.SCHEMA,
            "policy": experiment_observations.POLICY,
            "report": old,
        },
        expected_revision=0,
    )
    wb.close()
    reopened = ResearchProject(tmp_path / "study")
    assert canonical_json(load(reopened, identity)) == frozen
    assert canonical_json(experiment_observations.load(reopened, identity)) == frozen
    assert execute(reopened, "intensity_save", {"report": current})["status"]["current"]
    for digest in (current["software"]["implementation"]["sha256"], "f" * 64):
        relabelled = copy.deepcopy(old)
        relabelled["software"]["implementation"]["sha256"] = digest
        with pytest.raises(ValueError, match="method/run scope"):
            experiment_intensity.validate_references(reseal(relabelled), *references(reopened, old))
    for mutate in (
        lambda scope: scope["method"].update(sha256="0" * 64),
        lambda scope: scope["method"]["settings"]["segmentation"].update(method="components"),
        lambda scope: scope["selection"].update(z=1),
    ):
        forged = copy.deepcopy(old)
        mutate(forged["bindings"][0]["scope"])
        with pytest.raises(ValueError, match="method/run scope"):
            experiment_intensity.validate_references(reseal(forged), *references(reopened, old))


def _rename(wb, source_id, name):
    metadata = wb.channel_metadata(source_id)
    metadata["channels"][0]["name"] = "Renamed input"
    metadata["channels"][2]["name"] = name
    return save_channels(
        wb.project,
        {
            "source_id": source_id,
            "channels": metadata["channels"],
            "expected_revision": metadata["revision"],
        },
    )


def test_remeasurement_integrity_and_gate_refusals(tmp_path):
    wb = Workbench(ResearchProject.create(tmp_path / "study", "Remeasurement refusals"))
    path = tmp_path / "native.ome.tif"
    _write_3ch_ome(path)
    source_id = wb.import_native(str(path))["id"]
    run = wb.run_recipe(
        {
            "source_id": source_id,
            "selection": {"c": 0},
            "recipe": {
                "segmentation": {"method": "components", "threshold": 50},
                "measurement_channels": [0],
                "gates": [
                    {"name": "gate", "channel": "1: DAPI", "control": "fixture", "threshold": 50}
                ],
            },
        }
    )
    parent = wb.project.result(run["result"]["id"])
    arrays = {k: wb.project.load_array(v) for k, v in parent["arrays"].items()}
    invalid = copy.deepcopy(parent["provenance"])
    invalid["recipe"]["measurement_channels"] = [2]
    stale = wb.project.save_result(
        source_id=source_id, kind="segmentation", arrays=arrays, provenance=invalid
    )
    with pytest.raises(ValueError, match="recipe hash mismatch"):
        wb.execute("remeasure_labels", {**_binding(stale), "measurement_channels": [2]})
    with pytest.raises(ValueError, match="unavailable channel"):
        wb.execute("remeasure_labels", {**_binding(parent), "measurement_channels": [2]})

    child = wb.execute("remeasure_labels", {**_binding(parent), "measurement_channels": [0, 2]})
    saved = wb.project.result(child["result"]["id"])
    for mutate in (
        lambda p: p["recipe"].update(measurement_channels=[0, 2]),
        lambda p: p["remeasurement"].update(parent_revision_hash="0" * 64),
        lambda p: p["remeasurement"].update(labels_sha256="0" * 64),
        lambda p: p["remeasurement"].update(measurement_channels=[2, 0]),
        lambda p: p["remeasurement"]["channel_metadata"]["channels"][2].update(name="Forged"),
        lambda p: p["measurements"][0]["intensity"].pop("3: Ki67"),
    ):
        forged = copy.deepcopy(saved)
        mutate(forged["provenance"])
        forged.pop("revision_hash")
        forged["revision_hash"] = hashlib.sha256(canonical_json(forged).encode()).hexdigest()
        # Recompute the outer digest so the inner scientific binding must detect the mismatch.
        with wb.project.connection() as db:
            db.execute(
                "UPDATE results SET record=? WHERE id=?", (canonical_json(forged), saved["id"])
            )
        with pytest.raises(ValueError, match="recipe hash|Remeasur|epochs"):
            wb.project.result(saved["id"])
    wb.close()


@pytest.mark.parametrize("scoped", [False, True])
def test_remeasurement_preserves_producer_and_reporter_epochs(
    scoped_producers, tmp_path, reader, scoped
):
    wb, ids, _ = scoped_producers
    parent = wb.project.result(ids[0])
    source_id = parent["source_id"]
    if not scoped:
        run = wb.run_recipe(
            {
                "source_id": source_id,
                "selection": {"c": 0},
                "recipe": {
                    "segmentation": {"method": "components", "threshold": 50},
                    "measurement_channels": [0],
                },
            }
        )
        parent = wb.project.result(run["result"]["id"])
    producer = parent["provenance"]
    measured = _rename(wb, source_id, "Reporter")
    child = wb.execute("remeasure_labels", {**_binding(parent), "measurement_channels": [2]})[
        "result"
    ]
    p = wb.project.result(child["id"])["provenance"]
    assert p["channel_metadata"] == producer["channel_metadata"]
    assert p["measurement_channels"] == p["remeasurement"]["measurement_channels"] == [2]
    snapshot = p["remeasurement"]["channel_metadata"]
    if scoped:
        assert "SECRET_UNGRANTED_CH1" not in json.dumps(p)
        assert snapshot["channels"] == [measured["channels"][i] for i in (0, 2)]
        assert p["cellpose_preview"] == producer["cellpose_preview"]
    else:
        assert snapshot == measured
        assert p["recipe"] == producer["recipe"]
        assert (
            p["recipe_sha256"] == hashlib.sha256(canonical_json(p["recipe"]).encode()).hexdigest()
        )
    assert wb.project.result(parent["id"]) == parent

    latest = _rename(wb, source_id, "Later declaration")
    info = wb.execute("correction_info", _binding(child))
    assert info["measurement_channels"][-1]["name"] == "Reporter"
    edited = wb.execute(
        "correct_result",
        {
            **_binding(child),
            "operations": [
                {"op": "delete", "label": 1, "expected_input_sha256": info["label_sha256"]}
            ],
        },
    )
    key = "source_channel_2" if scoped else "3: Reporter"
    assert list(edited["measurements"][0]["intensity"]) == [key]
    assert edited["measurements"][0]["intensity"][key]["sum"] == 8100
    record = wb.project.result(edited["result"]["id"])
    wb.project.review(record["id"], record["revision_hash"], "reviewed")
    target = tmp_path / "remeasured-cells"
    table, report = _export_cells(wb, [record], key, target)
    b = report["bindings"][0]
    assert b["producing_channels"] == producer["channel_metadata"]
    assert b["scope"]["input_channel"]["metadata"]["name"] == "DAPI"
    assert b["measurement_channel_metadata"] == snapshot
    assert b["channel"]["metadata"] == measured["channels"][2]
    assert b["channels"] == latest
    assert run_readers(target, reader)[0]["conditions"][0]["mean"] == 900
    assert experiment_intensity.current_status(wb.project, report)["current"]
    altered = copy.deepcopy(report)
    altered["bindings"][0]["measurement_channel_metadata"]["channels"][0]["marker"] = "forged"
    with pytest.raises(ValueError, match="measurement channel binding"):
        experiment_intensity.validate_references(reseal(altered), *references(wb.project, report))

    root = wb.project.root
    wb.close()
    reopened = Workbench(ResearchProject(root))
    try:
        assert reopened.project.result(record["id"]) == record
        assert reopened.execute(GET, table)["features"][0]["channel_name"] == "Reporter"
        context = reopened.execute("describe_result", _binding(record))
        assert all(item["revision_bound"] for item in context["parents"])
        assert [item["name"] for item in context["channels"]["names"]] == ["DAPI", "Reporter"]
        bundle = tmp_path / "result"
        export_research_result(reopened.project, record["id"], record["revision_hash"], bundle)
        assert json.loads((bundle / "result.json").read_text())["result"] == record
        assert canonical_json(p["remeasurement"]) in (bundle / "methods.md").read_text()
        binding = dict(
            _binding(record),
            source_id=source_id,
            source_sha256=record["source_sha256"],
            group_ids=[],
            subset="all",
        )
        plan = research_data_export.plan_export(
            reopened.project, {"purpose": "reviewed", "bindings": [binding]}
        )
        data = tmp_path / "data"
        research_data_export.export_data_package(reopened.project, plan["plan_json"], data)
        exported = json.loads((data / "provenance.json").read_text())["results"][0]
        scientific = exported["scientific_provenance"]
        assert scientific["channel_metadata"]["revision"] == 0
        assert scientific["remeasurement"]["channel_metadata"]["revision"] == 1
        assert scientific["remeasurement"]["measurement_channels"] == [2]
    finally:
        reopened.close()


def test_remeasure_labels_multichannel_correction_save_reopen_and_rgb_refusal(
    tmp_path: Path,
) -> None:
    """C-05: Explicit bounded reporter channel remeasurement on existing scalar labels,
    preserving raw 2- and 3-channel sums/means across edit, save, and cold reopen."""
    wb = Workbench(ResearchProject.create(tmp_path / "study", "Remeasure Study"))
    p = tmp_path / "three_ch.ome.tif"
    _write_3ch_ome(p)
    src = wb.import_native(str(p))

    # Segment on channel 0 only (measuring only c=0 initially)
    run = wb.execute(
        "run_recipe",
        {
            "source_id": src["id"],
            "selection": {
                "x": 0,
                "y": 0,
                "width": 14,
                "height": 12,
                "t": 0,
                "c": 0,
                "z": 0,
                "level": 0,
            },
            "recipe": {
                "steps": [],
                "segmentation": {
                    "method": "components",
                    "threshold": 50,
                    "polarity": "bright",
                    "min_size": 1,
                    "exclude_border": False,
                },
                "measurement_channels": [0],
                "gates": [],
                "working_bytes": 512 * 1024**2,
            },
        },
    )
    parent = run["result"]
    assert list(run["measurements"][0]["intensity"].keys()) == ["1: DAPI"]

    # Remeasure explicitly on reporter channels [0, 1, 2] without mutating parent
    request = {
        "result_id": parent["id"],
        "revision_hash": parent["revision_hash"],
        "measurement_channels": [0, 1, 2],
    }
    with pytest.raises(ValueError, match="revision is stale"):
        submit_job(wb, {**request, "revision_hash": "f" * 64}, "stale", "remeasure_labels")
    job = submit_job(wb, request, "reporters", "remeasure_labels")
    assert wb.project.job(job["id"])["request"]["source_id"] == src["id"]
    rem = run_job(wb, job["id"])
    assert rem["job"]["state"] == "succeeded"
    child = rem["result"]
    assert child["kind"] == "remeasured-labels"
    assert child["parent_id"] == parent["id"]
    assert child["id"] != parent["id"]
    # Original parent remains immutable with only channel 0
    parent_after = wb.project.result(parent["id"])
    assert parent_after["provenance"]["recipe"]["measurement_channels"] == [0]
    child_provenance = wb.project.result(child["id"])["provenance"]
    assert child_provenance["recipe"] == parent_after["provenance"]["recipe"]
    assert child_provenance["recipe_sha256"] == parent_after["provenance"]["recipe_sha256"]
    assert child_provenance["measurement_channels"] == [0, 1, 2]

    rows = {r["label"]: r for r in rem["measurements"]}
    assert rows[1]["intensity"]["1: DAPI"]["mean"] == pytest.approx(100.0)
    assert rows[1]["intensity"]["1: DAPI"]["sum"] == pytest.approx(900.0)
    assert rows[1]["intensity"]["2: SECRET_UNGRANTED_CH1"]["mean"] == pytest.approx(250.0)
    assert rows[1]["intensity"]["2: SECRET_UNGRANTED_CH1"]["sum"] == pytest.approx(2250.0)
    assert rows[1]["intensity"]["3: Ki67"]["mean"] == pytest.approx(500.0)
    assert rows[1]["intensity"]["3: Ki67"]["sum"] == pytest.approx(4500.0)
    assert rows[2]["intensity"]["3: Ki67"]["mean"] == pytest.approx(900.0)
    assert rows[2]["intensity"]["3: Ki67"]["sum"] == pytest.approx(8100.0)

    # Correcting the remeasured child keeps all 3 reporter channels intact
    info = wb.execute(
        "correction_info", {"result_id": child["id"], "revision_hash": child["revision_hash"]}
    )
    edited = wb.execute(
        "correct_result",
        {
            "result_id": child["id"],
            "revision_hash": child["revision_hash"],
            "operations": [
                {"op": "delete", "label": 1, "expected_input_sha256": info["label_sha256"]}
            ],
        },
    )
    assert len(edited["measurements"]) == 1
    assert edited["measurements"][0]["label"] == 2
    assert edited["measurements"][0]["intensity"]["3: Ki67"]["sum"] == pytest.approx(8100.0)

    # Empty or out-of-range channel list is rejected fail-closed
    with pytest.raises(ValueError, match="between 1 and 32"):
        wb.execute(
            "remeasure_labels",
            {
                "result_id": parent["id"],
                "revision_hash": parent["revision_hash"],
                "measurement_channels": [],
            },
        )

    # RGB source results fail closed on scalar remeasurement
    from PIL import Image

    rgb_path = tmp_path / "rgb.png"
    rgb = np.zeros((16, 16, 3), dtype=np.uint8)
    rgb[2:8, 2:8] = [200, 100, 50]
    Image.fromarray(rgb, mode="RGB").save(rgb_path)
    rgb_src = wb.import_native(str(rgb_path))
    rgb_run = wb.execute(
        "histology_run",
        {
            "source_id": rgb_src["id"],
            "selection": {
                "x": 0,
                "y": 0,
                "width": 16,
                "height": 16,
                "t": 0,
                "c": 0,
                "z": 0,
                "level": 0,
            },
            "basis": "H&E",
            "component": 0,
            "steps": [],
            "segmentation": {
                "method": "components",
                "threshold": -1.0,
                "polarity": "bright",
                "min_size": 1,
                "exclude_border": False,
            },
            "gates": [],
        },
    )["result"]
    with pytest.raises(ValueError, match="scalar"):
        wb.execute(
            "remeasure_labels",
            {
                "result_id": rgb_run["id"],
                "revision_hash": rgb_run["revision_hash"],
                "measurement_channels": [0],
            },
        )

    # Cold reopen preserves exact remeasured and edited records
    wb.close()
    reopened = Workbench(ResearchProject(tmp_path / "study"))
    try:
        re_child = reopened.project.result(child["id"])
        assert re_child["provenance"]["measurement_channels"] == [0, 1, 2]
        re_edited = reopened.project.result(edited["result"]["id"])
        ki67_sum = re_edited["provenance"]["measurements"][0]["intensity"]["3: Ki67"]["sum"]
        assert ki67_sum == pytest.approx(8100.0)
    finally:
        reopened.close()


def test_shared_capability_parity_and_verified_channel_key_resolution() -> None:
    """C-01/C-03: Shared capability sets cover Zoo 2D/3D producers and resolve both key formats."""
    for kind in (
        "stardist-nuclei-2d",
        "instanseg-nuclei-2d",
        "instanseg-cells-2d",
        "microsam-box-2d",
        "livecell-cells-2d",
        "remeasured-labels",
    ):
        assert kind in COMPARE_MASK_PARENT_KINDS
        assert kind in SPOT_COUNT_LABEL_KINDS
    for kind in ("livecell-cells-2d", "tapenade-nuclei-3d", "plantseg-cells-3d"):
        assert kind in EDITABLE_EXTENSION_KINDS
        assert kind in SPOT_COUNT_LABEL_KINDS

    scoped = {
        "scope": "selected-channels",
        "channel_metadata_sha256": hashlib.sha256(b"x").hexdigest(),
        "revision": 0,
        "channels": [
            {"index": 0, "name": "DAPI", "marker": "", "fluorophore": "", "declaration": ""},
            {"index": 2, "name": "Ki67", "marker": "", "fluorophore": "", "declaration": ""},
        ],
        "basis": "user-declared",
    }
    prov = {"measurement_channels": [0, 2]}
    assert resolve_measured_channel_key(prov, "source_channel_2", scoped) == {
        "index": 2,
        "name": "source_channel_2",
    }
    assert resolve_measured_channel_key(prov, "3: Ki67", scoped) == {
        "index": 2,
        "name": "3: Ki67",
    }
    with pytest.raises(ValueError, match="no unique actual producer binding"):
        resolve_measured_channel_key(prov, "source_channel_1", scoped)
