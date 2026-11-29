"""Native study table storage, raw values, exact navigation and historical bindings."""

import copy
import json
import math

import pytest
from test_experiment_intensity import CHANNEL, actual_compartment_scene, request, sample
from test_experiment_intensity import study as study  # noqa: F401
from test_research_editing import scene as scene  # noqa: F401

from loci_engine import experiment_observations, research_rpc
from loci_engine import research_intensity_export as export
from loci_engine.agent_sessions import heartbeat_session
from loci_engine.experiment_observations import KIND, PLOT_SCHEMA, POLICY, execute
from loci_engine.research_interchange import export_project, import_project
from loci_engine.research_project import ResearchProject, canonical_json

CREATE = "experiment_observations_create"
GET = "experiment_observations_get"
LIST = "experiment_observations_list"
PLOT = "experiment_observations_plot"


def creation(results, compartment="object", channel=CHANNEL):
    spec = request(results, compartment, channel)
    return {
        "policy": POLICY,
        "declaration": spec["declaration"],
        "compartment": compartment,
        "selections": [
            {
                "result_id": r["id"],
                "revision_hash": r["revision_hash"],
                "metric_id": spec["metric_ids"][r["id"]],
            }
            for r in results
        ],
    }


def key(row):
    return {k: row[k] for k in ("source_id", "result_id", "revision_hash", "label")}


def test_rpc_pages_locate_saved_assignments_and_interchange(study, tmp_path, monkeypatch):
    project, add, _ = study

    def remove_mean(p):
        del p["measurements"][3]["intensity"][CHANNEL]["mean"]

    first = add([-1.2345678901234567, 0, None, 9], mutator=remove_mean)
    second = add([33], replicate=None)
    monkeypatch.setattr(research_rpc, "_ACTIVE", None)

    def rpc(operation, data):
        return research_rpc.dispatch_research(
            "research_execute",
            {
                "project": str(project.root),
                "operation": operation,
                "request": data,
            },
        )

    try:
        table = rpc(CREATE, creation([first, second]))
        page = rpc(GET, table)
        assert page["total"] == 5
        assert [(r["label"], r["value"], r["status"]) for r in page["rows"]] == [
            (1, -1.2345678901234567, "value"),
            (2, 0, "value"),
            (3, None, "null"),
            (4, None, "missing"),
            (1, 33, "value"),
        ]
        assert page["features"][0]["channel_index"] == 0
        assert page["features"][0]["channel_name"] == "raw.mean:核/β"
        assert page["bindings"][0]["shape"] == [20, 20]
        assert page["bindings"][0]["geometry"]["axes"] == "YX"
        assert page["bindings"][1]["sample_document"]["data"]["biological_replicate"] is None
        last = page["rows"][-1]
        assert page["features"][1]["id"] == last["feature_id"]
        assert key(page["rows"][0]) != key(last)
        found = rpc(GET, {**table, "find": key(last)})
        assert (found["rows"], found["offset"], found["limit"]) == ([last], 4, 1)
        assert rpc(GET, {**table, "offset": 3, "limit": 1})["rows"] == [page["rows"][3]]
        assert rpc(GET, {**table, "offset": 5})["rows"] == []
        located = rpc(
            "population_locate", {k: last[k] for k in ("result_id", "revision_hash", "label")}
        )
        assert located["point_index"] == [0, 0]
        assert rpc(GET, {**table, "find": {**key(last), "label": located["label"]}})["rows"] == [
            last
        ]
        for invalid in (
            {"find": {**key(last), "source_id": first["source_id"]}},
            {"find": {**key(last), "revision_hash": first["revision_hash"]}},
            {"find": {**key(last), "label": 2}},
            {"find": key(last), "offset": 0},
            {"limit": 201},
            {"limit": True},
            {"offset": -1},
        ):
            with pytest.raises(ValueError):
                rpc(GET, {**table, **invalid})
        sample(project, second, condition="Updated", replicate="R2", well="B03")
        fresh = rpc(CREATE, creation([first, second]))
        assert fresh != table
        assert rpc(GET, fresh)["bindings"][1]["sample_document"]["data"]["well"] == "B03"
        project.review(first["id"], first["revision_hash"], "excluded")
        assert rpc(GET, table) == page
        assert rpc(LIST, {"limit": 1}) == {
            "offset": 0,
            "limit": 1,
            "total": 2,
            "tables": [
                {
                    **fresh,
                    "report_hash": rpc(PLOT, fresh)["report_hash"],
                    "created_at": rpc(GET, fresh)["created_at"],
                    "total": 5,
                }
            ],
        }
    finally:
        if research_rpc._ACTIVE:
            research_rpc._ACTIVE.close()
            monkeypatch.setattr(research_rpc, "_ACTIVE", None)
    assert execute(ResearchProject(project.root), GET, table) == page
    archive = tmp_path / "tables.zip"
    receipt = export_project(project, archive)
    restored = import_project(
        archive, tmp_path / "restored", expected_archive_sha256=receipt["archive_sha256"]
    )
    assert execute(restored, GET, table) == page


def test_heartbeat_can_commit_while_reopening_two_saved_tables(study, monkeypatch):
    project, add, _ = study
    first, second = add([1]), add([2])
    original = execute(project, CREATE, creation([first]))
    updated = execute(project, CREATE, creation([first, second]))
    session_id = "a" * 32
    session = {
        "session_id": session_id,
        "policy_sha256": "b" * 64,
        "state": "executing",
    }
    with project.connection() as connection:
        connection.execute(
            "INSERT INTO metadata VALUES(?,?)",
            (f"agent-session:{session_id}", canonical_json(session)),
        )

    validated = []
    load = experiment_observations.load

    def validate_during_heartbeat(reopened, identity):
        if not validated:
            # A different connection finishes an MCP call just as the native
            # project open starts validating the first of two saved tables.
            record = heartbeat_session(
                project, session_id, state="connected_idle", write_timeout=0.0
            )
            assert record["state"] == "connected_idle"
        result = load(reopened, identity)
        validated.append(identity)
        return result

    monkeypatch.setattr(experiment_observations, "load", validate_during_heartbeat)
    ResearchProject(project.root)
    assert sorted(validated) == sorted([original["table_id"], updated["table_id"]])


def test_feature_absent_or_revision_ineligible_cannot_publish(study):
    project, add, _ = study

    def remove_mean(p):
        for row in p["measurements"]:
            del row["intensity"][CHANNEL]["mean"]

    first, absent, excluded = (
        add([3]),
        add([2], mutator=remove_mean),
        add([8], disposition="excluded"),
    )
    baseline = creation([first])
    wrong_hash = copy.deepcopy(baseline)
    wrong_hash["selections"][0]["revision_hash"] = "0" * 64
    for bad, reason in (
        (creation([first, absent]), "descriptor"),
        (wrong_hash, "exact result revision"),
        (creation([first, first]), "Duplicate"),
        (creation([excluded]), "reviewed"),
        ({**baseline, "policy": "all-revisions"}, "Explicitly"),
        ({**baseline, "compartment": "normalized"}, "raw-channel"),
    ):
        with pytest.raises(ValueError, match=reason):
            execute(project, CREATE, bad)
    assert execute(project, LIST, {})["tables"] == []


def test_correction_new_snapshot_same_source_and_native_3d_grid(scene, tmp_path):
    wb, _, parent = scene
    sample(wb.project, parent)
    wb.project.review(parent["id"], parent["revision_hash"], "reviewed")
    table = wb.execute(CREATE, creation([parent], channel="2: Marker"))
    original = wb.execute(GET, table)
    selected = {"result_id": parent["id"], "revision_hash": parent["revision_hash"]}
    labels = wb.execute("correction_info", selected)["label_sha256"]
    edited = wb.execute(
        "correct_result",
        {
            **selected,
            "operations": [
                {
                    "op": "merge",
                    "expected_input_sha256": labels,
                    "source_labels": [1, 2],
                    "target_label": 2,
                }
            ],
        },
    )["result"]
    child = wb.project.result(edited["id"])
    with pytest.raises(ValueError, match="pending review"):
        wb.execute(CREATE, creation([child], channel="2: Marker"))
    wb.project.review(child["id"], child["revision_hash"], "reviewed")
    with pytest.raises(ValueError, match="one exact result revision per source"):
        wb.execute(CREATE, creation([parent, child], channel="2: Marker"))
    newer = wb.execute(CREATE, creation([child], channel="2: Marker"))
    # Both revisions still resolve and share label 2 on the same grid.
    # A two-feature join requires the identical immutable result revision.
    parent_dna = wb.execute(CREATE, creation([parent], channel="1: DNA"))
    with pytest.raises(ValueError):
        wb.execute(
            "experiment_observations_pair",
            {"x_table_id": parent_dna["table_id"], "y_table_id": newer["table_id"]},
        )
    hashes = {t["table_id"]: t["report_hash"] for t in wb.execute(LIST, {})["tables"]}
    with pytest.raises(ValueError, match="identical"):
        wb.execute(
            "experiment_observations_pca_save",
            {
                "inputs": [
                    {"table_id": t["table_id"], "report_hash": hashes[t["table_id"]]}
                    for t in (parent_dna, newer)
                ],
                "scaling": "none",
                "name": "Mismatched corrected input",
            },
        )
    polygon = "experiment_observations_polygon_"

    def exact_pair(x, y):
        pair = wb.execute(
            "experiment_observations_pair",
            {"x_table_id": x["table_id"], "y_table_id": y["table_id"]},
        )
        return {k: pair[k] for k in ("x_table_id", "y_table_id", "x_report_hash", "y_report_hash")}

    original_axes = exact_pair(parent_dna, table)
    raw_gate = {
        **original_axes,
        "vertices": [[-1000, -1000], [1000, -1000], [1000, 1000], [-1000, 1000]],
    }
    preview = wb.execute(polygon + "preview", raw_gate)
    saved = wb.execute(
        polygon + "save",
        {
            **raw_gate,
            "name": "Parent objects",
            "membership_sha256": preview["record"]["membership_sha256"],
        },
    )
    assert [r["target"]["label"] for r in saved["rows"]] == [1, 2]
    child_dna = wb.execute(CREATE, creation([child], channel="1: DNA"))
    corrected_axes = exact_pair(child_dna, newer)
    with pytest.raises(ValueError, match="disagree"):
        wb.execute(
            polygon + "get",
            {
                **corrected_axes,
                "population_id": saved["record"]["population_sha256"][:32],
                "offset": 0,
            },
        )
    reopened = ResearchProject(wb.project.root)
    updated = execute(reopened, GET, newer)
    assert updated["bindings"][0]["selection"]["z_stop"] == 5
    assert updated["bindings"][0]["geometry"]["axes"] == "ZYX"
    assert updated["features"][0]["channel_index"] == 1
    assert [(r["label"], r["value"]) for r in updated["rows"]] == [(2, 77)]
    with pytest.raises(ValueError, match="absent"):
        execute(reopened, GET, {**newer, "find": key(original["rows"][1])})
    assert execute(reopened, GET, table) == original
    assert [r["label"] for r in original["rows"]] == [1, 2]

    for saved, page in ((table, original), (newer, updated)):
        identity = saved["table_id"]
        plan = export.plan(reopened, identity, input_kind=KIND)
        target = tmp_path / identity
        export.publish(reopened, identity, plan, target)
        report = json.loads((target / "report.json").read_text())
        schema = json.loads((target / "schema.json").read_text())["observation_table"]
        assert schema["features"] == page["features"]
        assert schema["bindings"][0]["revision_hash"] == page["bindings"][0]["revision_hash"]
        assert [(r["label"], r["value"]) for r in report["observations"]] == [
            (r["label"], r["value"]) for r in page["rows"]
        ]


def test_actual_nuclear_compartment_and_tampered_content(tmp_path):
    wb, result, _, _ = actual_compartment_scene(tmp_path)
    try:
        table = wb.execute(CREATE, creation([result], compartment="nuclear"))
        page = wb.execute(GET, table)
        assert page["features"][0]["compartment"] == "nuclear"
        assert [(r["value"], r["status"]) for r in page["rows"]] == [
            (-5, "value"),
            (None, "null"),
            (0, "value"),
        ]
        doc = wb.project.documents(KIND)[0]
        doc["data"]["report"]["observations"][0]["value"] = 431
        with wb.project.connection() as db:
            db.execute("UPDATE documents SET record=? WHERE kind=?", (canonical_json(doc), KIND))
        with pytest.raises(ValueError, match="hash mismatch"):
            wb.execute(GET, table)
        with pytest.raises(ValueError, match="hash mismatch"):
            ResearchProject(wb.project.root)
    finally:
        wb.close()


def test_sample_change_between_selection_and_publication_rolls_back(study, monkeypatch):
    project, add, _ = study
    result = add([5])
    put = project.put_document

    def changed(kind, *args, **kwargs):
        if kind == KIND:
            sample(project, result, condition="B")
        return put(kind, *args, **kwargs)

    monkeypatch.setattr(project, "put_document", changed)
    with pytest.raises(ValueError, match="changed before publication"):
        execute(project, CREATE, creation([result]))
    assert execute(project, LIST, {})["total"] == 0


def test_plot_uneven_groups_missing_values_unassigned_replicates_and_exact_navigation(study):
    """Independent uneven-groups fixture detecting object-pooled vs replicate-weighted errors."""
    project, add, _ = study

    def drop_last_mean(p):
        del p["measurements"][-1]["intensity"][CHANNEL]["mean"]

    # Condition A / R1: Field 1 = 100 valid @ 10 + 1 null + 1 missing (mean = 10),
    #                   Field 2 = 1 valid @ 30 (mean = 30) -> R1 mean = (10 + 30) / 2 = 20.
    # Condition A / R2: Field 3 = 1 valid @ 40 (mean = 40) -> R2 mean = 40.
    #   => Condition A replicate-weighted mean = (20 + 40) / 2 = 30, sample SD = sqrt(200)
    #   (Object-pooled over A/R1+R2 would be ~10.49; pooling A/unassigned would be ~336.5!)
    # Condition A / unassigned: Field 4 = 50 valid @ 999 (must NOT enter Condition A mean).
    # Condition B / unassigned: Field 5 = 2 valid @ 0, -5 (mean = -2.5; B mean = None).
    f1 = add([10] * 100 + [None, 77], condition="A", replicate="R1", mutator=drop_last_mean)
    f2 = add([30], condition="A", replicate="R1")
    f3 = add([40], condition="A", replicate="R2")
    f4 = add([999] * 50, condition="A", replicate=None)
    f5 = add([0, -5], condition="B", replicate=None)

    table = execute(project, CREATE, creation([f1, f2, f3, f4, f5]))
    full = execute(project, PLOT, table)

    assert full["schema"] == PLOT_SCHEMA
    assert full["table_id"] == table["table_id"]
    assert full["denominators"] == {
        "total_objects": 156,
        "valid_objects": 154,
        "null_objects": 1,
        "missing_objects": 1,
        "field_count": 5,
        "valid_field_count": 5,
        "unassigned_field_count": 2,
        "condition_count": 2,
        "declared_replicate_count": 2,
        "valid_replicate_count": 2,
    }

    # Verify replicate-weighted hierarchy vs object-pooled / unassigned-pooled errors
    cond_a, cond_b = full["conditions"]
    assert cond_a["condition"] == "A"
    assert cond_a["mean"] == pytest.approx(30.0)
    assert cond_a["sd"] == pytest.approx(math.sqrt(200.0))
    assert cond_a["declared_replicate_count"] == 2
    assert cond_a["valid_replicate_count"] == 2
    assert cond_a["image_count"] == 4
    assert cond_a["valid_image_count"] == 4
    assert cond_a["unassigned_image_count"] == 1
    assert cond_a["object_count"] == 154
    assert cond_a["valid_object_count"] == 152
    # Explicitly verify object-pooled mean would differ dramatically
    a_values = [10] * 100 + [30, 40] + [999] * 50
    assert abs(sum(a_values) / len(a_values) - cond_a["mean"]) > 300.0

    # Unknown replicate in Condition B stays unknown (condition mean/SD are None)
    assert cond_b["condition"] == "B"
    assert cond_b["mean"] is None
    assert cond_b["sd"] is None
    assert cond_b["declared_replicate_count"] == 0
    assert cond_b["valid_replicate_count"] == 0
    assert cond_b["unassigned_image_count"] == 1
    assert cond_b["valid_object_count"] == 2

    # Declared replicate means: (A, R1) = 20 (NOT object-pooled 10.198...), (A, R2) = 40
    assert [(r["condition"], r["biological_replicate"], r["mean"]) for r in full["replicates"]] == [
        ("A", "R1", pytest.approx(20.0)),
        ("A", "R2", pytest.approx(40.0)),
    ]

    # Full-population ECDF covers all 154 valid rows across pages without sampling (154 <= 240)
    dist = full["distribution"]
    assert dist["kind"] == "ecdf"
    assert dist["sampled"] is False
    assert dist["sampling_policy"] == "all-valid-observations"
    assert dist["displayed_count"] == 154
    assert dist["total_valid_count"] == 154
    assert dist["quantiles"]["min"] == -5
    assert dist["quantiles"]["q25"] == 10
    assert dist["quantiles"]["median"] == 10
    assert dist["quantiles"]["q75"] == 999
    assert dist["quantiles"]["max"] == 999

    # Tied values share exact upper cumulative fraction F(x) = count(<= x) / N with unique ordinals
    tied_ten = [pt for pt in dist["points"] if pt["value"] == 10]
    assert len(tied_ten) == 100
    assert [pt["rank"] for pt in tied_ten] == list(range(3, 103))
    assert all(pt["ecdf_fraction"] == pytest.approx(102 / 154) for pt in tied_ten)
    assert [pt["condition_rank"] for pt in tied_ten] == list(range(1, 101))
    assert all(pt["condition_ecdf_fraction"] == pytest.approx(100 / 152) for pt in tied_ten)
    tied_999 = [pt for pt in dist["points"] if pt["value"] == 999]
    assert len(tied_999) == 50
    assert [pt["rank"] for pt in tied_999] == list(range(105, 155))
    assert all(pt["ecdf_fraction"] == pytest.approx(1.0) for pt in tied_999)

    # Deduplicated true right-continuous ECDF step curves per condition
    curve_a, curve_b = dist["condition_curves"]
    assert curve_a["unique_value_count"] == 4
    assert curve_a["sampled"] is False
    assert curve_a["steps"] == [
        [10, pytest.approx(100 / 152)],
        [30, pytest.approx(101 / 152)],
        [40, pytest.approx(102 / 152)],
        [999, pytest.approx(1.0)],
    ]
    assert curve_b["unique_value_count"] == 2
    assert curve_b["steps"] == [[-5, pytest.approx(0.5)], [0, pytest.approx(1.0)]]

    # Repeated label #1 across all 5 fields stays distinct by compound key
    label_one_points = [pt for pt in dist["points"] if pt["label"] == 1]
    assert len(label_one_points) == 5
    distinct_keys = {
        (p["source_id"], p["result_id"], p["revision_hash"], p["label"]) for p in label_one_points
    }
    assert len(distinct_keys) == 5

    # Every representative is an actual observed row with exact upper ECDF fraction and find match
    for rep in dist["representatives"]:
        if rep["value"] == 10:
            assert rep["ecdf_fraction"] == pytest.approx(102 / 154)
        elif rep["value"] == 999:
            assert rep["ecdf_fraction"] == pytest.approx(1.0)
        found = execute(
            project,
            GET,
            {
                **table,
                "find": {k: rep[k] for k in ("source_id", "result_id", "revision_hash", "label")},
            },
        )
        assert found["offset"] == rep["row_index"]
        assert found["rows"][0]["value"] == rep["value"]
        assert found["rows"][0]["status"] == "value"

    # Bounded sampling discloses sample clearly while preserving full quantiles, ties, and curves
    bounded = execute(project, PLOT, {**table, "max_points": 10})
    b_dist = bounded["distribution"]
    assert b_dist["sampled"] is True
    assert b_dist["sampling_policy"] == "evenly-spaced-order-statistics"
    assert b_dist["displayed_count"] == 10
    assert b_dist["total_valid_count"] == 154
    assert b_dist["quantiles"] == dist["quantiles"]
    assert bounded["conditions"] == full["conditions"]
    assert b_dist["points"][0]["value"] == -5
    assert b_dist["points"][-1]["value"] == 999
    assert {pt["condition"] for pt in b_dist["points"]} == {"A", "B"}
    for pt in b_dist["points"]:
        if pt["value"] == 10:
            assert pt["ecdf_fraction"] == pytest.approx(102 / 154)
            assert pt["condition_ecdf_fraction"] == pytest.approx(100 / 152)
        elif pt["value"] == 999:
            assert pt["ecdf_fraction"] == pytest.approx(1.0)

    # Historical immutability: review exclusion and sample metadata edit do NOT change saved plot
    sample(project, f4, condition="B", replicate="R9")
    project.review(f1["id"], f1["revision_hash"], "excluded")
    assert execute(project, PLOT, table) == full

    # Invalid plot requests fail closed
    for bad in ({"max_points": 0}, {"max_points": 501}, {"max_points": True}, {"extra": 1}):
        with pytest.raises(ValueError):
            execute(project, PLOT, {**table, **bad})


def test_plot_empty_valid_constant_domain_and_tampered_snapshot(study):
    project, add, _ = study

    def drop_second_mean(p):
        del p["measurements"][1]["intensity"][CHANNEL]["mean"]

    # Table with 0 finite valid values (only 1 recorded null + 1 missing)
    empty_res = add([None, 5], condition="Empty", replicate=None, mutator=drop_second_mean)
    empty_table = execute(project, CREATE, creation([empty_res]))
    empty_plot = execute(project, PLOT, empty_table)
    assert empty_plot["denominators"]["total_objects"] == 2
    assert empty_plot["denominators"]["valid_objects"] == 0
    assert empty_plot["denominators"]["null_objects"] == 1
    assert empty_plot["denominators"]["missing_objects"] == 1
    assert empty_plot["distribution"]["quantiles"] is None
    assert empty_plot["distribution"]["points"] == []
    assert empty_plot["distribution"]["representatives"] == []
    assert empty_plot["conditions"][0]["mean"] is None

    # Table with constant single value across objects
    const_res = add([42.0, 42.0, 42.0], condition="Const", replicate="R1")
    const_table = execute(project, CREATE, creation([const_res]))
    const_plot = execute(project, PLOT, const_table)
    assert const_plot["distribution"]["quantiles"] == {
        "method": "linear-interpolation-r7",
        "min": 42.0,
        "q25": 42.0,
        "median": 42.0,
        "q75": 42.0,
        "max": 42.0,
    }
    assert const_plot["conditions"][0]["mean"] == 42.0
    assert const_plot["conditions"][0]["sd"] is None

    # Tampered saved table document fails closed on plot query
    doc = next(d for d in project.documents(KIND) if d["id"] == const_table["table_id"])
    doc["data"]["report"]["observations"][0]["value"] = 999.0
    with project.connection() as db:
        db.execute(
            "UPDATE documents SET record=? WHERE kind=? AND id=?",
            (canonical_json(doc), KIND, const_table["table_id"]),
        )
    with pytest.raises(ValueError, match="hash mismatch"):
        execute(project, PLOT, const_table)


def test_plot_ties_at_middle_all_equal_and_sparse_max_points_cap(study):
    """Verify upper F(x)=count(<=x)/N at ties, all-equal, and max_points <= condition count."""
    project, add, _ = study

    # 3 conditions with heavy ties in the middle (five 10s out of 7 valid objects)
    fa = add([1, 10, 10], condition="A", replicate="R1")
    fb = add([10, 10], condition="B", replicate="R1")
    fc = add([10, 20], condition="C", replicate="R1")
    tied_table = execute(project, CREATE, creation([fa, fb, fc]))

    full = execute(project, PLOT, tied_table)
    dist = full["distribution"]
    # Overall: F(1)=1/7, F(10)=6/7 for ALL five tied 10s, F(20)=7/7
    assert [pt["rank"] for pt in dist["points"]] == [1, 2, 3, 4, 5, 6, 7]
    assert [pt["ecdf_fraction"] for pt in dist["points"]] == [
        pytest.approx(1 / 7),
        pytest.approx(6 / 7),
        pytest.approx(6 / 7),
        pytest.approx(6 / 7),
        pytest.approx(6 / 7),
        pytest.approx(6 / 7),
        pytest.approx(1.0),
    ]
    # Per-condition upper fractions & exact deduplicated step curves
    curves = {c["condition"]: c for c in dist["condition_curves"]}
    assert curves["A"]["unique_value_count"] == 2
    assert curves["A"]["steps"] == [[1, pytest.approx(1 / 3)], [10, pytest.approx(1.0)]]
    assert curves["B"]["unique_value_count"] == 1
    assert curves["B"]["sampled"] is False
    assert curves["B"]["steps"] == [[10, pytest.approx(1.0)]]
    assert curves["C"]["unique_value_count"] == 2
    assert curves["C"]["steps"] == [[10, pytest.approx(0.5)], [20, pytest.approx(1.0)]]
    for pt in dist["points"]:
        if (pt["condition"] == "A" and pt["value"] == 10) or pt["condition"] == "B":
            assert pt["condition_ecdf_fraction"] == pytest.approx(1.0)
        elif pt["condition"] == "C" and pt["value"] == 10:
            assert pt["condition_ecdf_fraction"] == pytest.approx(0.5)

    # max_points <= number of conditions (1, 2, 3): obey global cap, keep true full-pop F(x)
    cap1 = execute(project, PLOT, {**tied_table, "max_points": 1})
    assert cap1["distribution"]["displayed_count"] == 1
    assert cap1["distribution"]["sampled"] is True
    assert cap1["distribution"]["points"][0]["ecdf_fraction"] == pytest.approx(1 / 7)
    assert cap1["distribution"]["condition_curves"][1]["steps"] == [[10, pytest.approx(1.0)]]

    cap2 = execute(project, PLOT, {**tied_table, "max_points": 2})
    assert cap2["distribution"]["displayed_count"] == 2
    assert cap2["distribution"]["sampled"] is True
    assert [pt["value"] for pt in cap2["distribution"]["points"]] == [1, 20]
    assert {pt["condition"] for pt in cap2["distribution"]["points"]} == {"A", "C"}
    # Condition B is omitted from 2-point cap, yet its full curve remains intact
    assert cap2["distribution"]["condition_curves"][1]["condition"] == "B"
    assert cap2["distribution"]["condition_curves"][1]["steps"] == [[10, pytest.approx(1.0)]]

    cap3 = execute(project, PLOT, {**tied_table, "max_points": 3})
    assert cap3["distribution"]["displayed_count"] == 3
    assert cap3["distribution"]["sampled"] is True
    assert {pt["condition"] for pt in cap3["distribution"]["points"]} == {"A", "B", "C"}
    mid_pt = cap3["distribution"]["points"][1]
    assert mid_pt["value"] == 10
    assert mid_pt["ecdf_fraction"] == pytest.approx(6 / 7)

    # All-equal across 3 conditions with max_points < condition count
    ea = add([7, 7], condition="EqA", replicate="R1")
    eb = add([7, 7], condition="EqB", replicate="R1")
    ec = add([7, 7], condition="EqC", replicate="R1")
    eq_table = execute(project, CREATE, creation([ea, eb, ec]))
    eq_full = execute(project, PLOT, eq_table)
    assert [pt["rank"] for pt in eq_full["distribution"]["points"]] == [1, 2, 3, 4, 5, 6]
    assert all(
        pt["ecdf_fraction"] == pytest.approx(1.0) for pt in eq_full["distribution"]["points"]
    )
    assert all(
        pt["condition_ecdf_fraction"] == pytest.approx(1.0)
        for pt in eq_full["distribution"]["points"]
    )
    for curve in eq_full["distribution"]["condition_curves"]:
        assert curve["unique_value_count"] == 1
        assert curve["sampled"] is False
        assert curve["steps"] == [[7, pytest.approx(1.0)]]

    eq_cap2 = execute(project, PLOT, {**eq_table, "max_points": 2})
    assert eq_cap2["distribution"]["displayed_count"] == 2
    assert eq_cap2["distribution"]["sampled"] is True
    assert all(
        pt["ecdf_fraction"] == pytest.approx(1.0) for pt in eq_cap2["distribution"]["points"]
    )
    assert all(not c["sampled"] for c in eq_cap2["distribution"]["condition_curves"])
