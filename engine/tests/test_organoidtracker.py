import hashlib
import json

import numpy as np
import pytest
import tifffile

from loci_engine.organoidtracker import (
    decode,
    digest,
    grid,
    import_graph,
    list_graphs,
    load,
    validate,
)
from loci_engine.research_interchange import export_project, import_project
from loci_engine.research_project import ResearchProject
from loci_engine.workbench import Workbench


def plane_timing(*milliseconds, **extra):
    planes = [dict(DeltaT=ms, DeltaTUnit="ms") for ms in milliseconds for _ in range(8)]
    return dict(Plane=planes, **extra)


MEASURED = plane_timing(2500, 15000, 56000)


@pytest.fixture
def experiment(tmp_path, request):
    image = tmp_path / "stack.ome.tif"
    timing = getattr(request, "param", None) or dict(TimeIncrement=30)
    frames = len(timing["Plane"]) // 8 if "Plane" in timing else 2
    tifffile.imwrite(
        image,
        np.zeros((frames, 2, 4, 8, 10), dtype=np.uint16),
        metadata=dict(
            axes="TCZYX", PhysicalSizeX=0.25, PhysicalSizeY=0.5, PhysicalSizeZ=2, **timing
        ),
        photometric="minisblack",
    )
    project = ResearchProject.create(tmp_path / "test.loci-study", "Lineage inspection")
    source = Workbench(project).import_native(str(image))
    ids = [dict(x=x, y=4, z=1.5, _time_point_number=t) for t, x in [(13, 5), (14, 3), (14, 7)]]
    doc = dict(
        version="v1",
        links=dict(
            directed=False,
            multigraph=False,
            nodes=[{"id": i} for i in ids],
            links=[
                dict(source=ids[1], target=ids[0], link_probability=0.75),
                dict(source=ids[0], target=ids[2], marginal_probability=0.98),
            ],
        ),
        image_resolution=dict(x_um=0.25, y_um=0.5, z_um=2, t_m=0.5),
        image_offsets=[],
    )
    if frames == 3:
        end = dict(x=2, y=4, z=1.5, _time_point_number=15)
        doc["links"]["nodes"].append({"id": end})
        doc["links"]["links"].append(dict(source=ids[1], target=end, marginal_probability=0))
    return project, source, doc


@pytest.mark.parametrize("experiment", [None, MEASURED], indirect=True)
def test_reopen_and_portable_round_trip(experiment, tmp_path):
    project, source, doc = experiment
    binding = dict(source_id=source["id"], source_sha256=source["sha256"])
    path = tmp_path / "manual.aut"
    path.write_text(json.dumps(doc))
    record = import_graph(project, path, binding, 13, "manually-annotated")
    expected = dict(
        schema="loci.organoidtracker-aut-v1/1",
        **binding,
        file_sha256=hashlib.sha256(path.read_bytes()).hexdigest(),
        series=0,
        origin="manually-annotated",
        first=13,
        spacing_xyz_um=[0.25, 0.5, 2],
        interval_s=30.0,
        nodes=[[13, 5, 4, 1.5], [14, 3, 4, 1.5], [14, 7, 4, 1.5]],
        edges=[[0, 1, 0.75, None], [0, 2, None, 0.98]],
    )
    if source["metadata"]["dimensions"]["t"] == 3:
        expected.update(
            schema="loci.organoidtracker-aut-v1/2",
            elapsed_s=[0.0, 12.5, 53.5],
            delta_t_origin_s=2.5,
        )
        expected["nodes"].append([15, 2, 4, 1.5])
        expected["edges"].append([1, 3, None, 0])
        with pytest.raises(ValueError):
            grid(source)  # Position detection still requires uniform OME TimeIncrement.
    sha = hashlib.sha256(json.dumps(expected, sort_keys=True, separators=(",", ":")).encode())
    assert record == dict(expected, id=sha.hexdigest()[:32], graph_sha256=sha.hexdigest())
    assert load(ResearchProject(project.root), binding, record["id"]) == record
    assert import_graph(project, path, binding, 13, "manually-annotated") == record
    assert list_graphs(project, binding) == [record["id"]]
    archive = tmp_path / "portable.zip"
    export_project(project, archive)
    imported = import_project(archive, tmp_path / "portable.loci-study")
    imported.relink(source["id"], tmp_path / "stack.ome.tif")
    assert load(imported, binding, record["id"]) == record
    with pytest.raises(ValueError, match="fingerprint"):
        load(project, {**binding, "source_sha256": "0" * 64}, record["id"])


@pytest.mark.parametrize(
    "experiment", [plane_timing(86400000, 86400100, 86400200, TimeIncrement=0.1)], indirect=True
)
def test_short_increment_preserves_elapsed_seconds_after_large_origin(experiment):
    _, source, doc = experiment
    doc["image_resolution"]["t_m"] = 0.1 / 60
    data = decode(json.dumps(doc).encode(), source, 13, "synthetic")
    times = source["metadata"]["timing"]["elapsed_times"]
    assert data["delta_t_origin_s"] == times[0] == 86400.0
    assert data["elapsed_s"] == [t - times[0] for t in times]
    assert data["elapsed_s"] == pytest.approx([0, 0.1, 0.2], rel=1e-9)
    source["metadata"]["timing"]["uniform_interval"] += 2e-10
    with pytest.raises(ValueError, match="conflicts with Plane DeltaT"):
        decode(json.dumps(doc).encode(), source, 13, "synthetic")


@pytest.mark.parametrize(
    "experiment", [plane_timing(2500, 32500, 62500, TimeIncrement=30)], indirect=True
)
def test_consistent_increment_keeps_explicit_coordinates(experiment):
    _, source, doc = experiment
    data = decode(json.dumps(doc).encode(), source, 13, "synthetic")
    assert data["schema"] == "loci.organoidtracker-aut-v1/2"
    assert data["elapsed_s"] == [0, 30, 60]
    doc["image_resolution"]["t_m"] = 1
    with pytest.raises(ValueError, match="TimeIncrement"):
        decode(json.dumps(doc).encode(), source, 13, "synthetic")


@pytest.mark.parametrize(
    "experiment",
    [
        dict(Plane=[{}] + [dict(DeltaT=1)] * 7 + [dict(DeltaT=31)] * 8),
        dict(Plane=[{}] * 8 + [dict(DeltaT=31)] * 8, TimeIncrement=30),
        dict(
            Plane=[dict(DeltaT=2)] + [dict(DeltaT=1)] * 7 + [dict(DeltaT=31)] * 8, TimeIncrement=30
        ),
        dict(Plane=[dict(DeltaT=1)] * 4 + [dict(DeltaT=2)] * 4 + [dict(DeltaT=31)] * 8),
        plane_timing(2500, 32500, 62501, TimeIncrement=30),
    ],
    ids=[
        "missing-plane",
        "missing-frame",
        "mixed-z-with-increment",
        "mixed-channel",
        "conflicting-increment",
    ],
    indirect=True,
)
def test_reject_ambiguous_plane_time(experiment, tmp_path):
    project, source, doc = experiment
    binding = dict(source_id=source["id"], source_sha256=source["sha256"])
    path = tmp_path / "wrong.aut"
    path.write_text(json.dumps(doc))
    with pytest.raises(ValueError, match="DeltaT"):
        import_graph(project, path, binding, 13, "synthetic")
    assert not list_graphs(project, binding)


@pytest.mark.parametrize("experiment", [MEASURED], indirect=True)
def test_reject_changed_measured_graph_even_with_new_digest(experiment):
    _, source, doc = experiment
    data = decode(json.dumps(doc).encode(), source, 13, "synthetic")
    for change in (
        dict(elapsed_s=[0.0, 12.5, 53.50000001]),
        dict(elapsed_s=[False, 12.5, 53.5]),
        dict(elapsed_s=[0.0, 12.5]),
        dict(delta_t_origin_s=2.0),
        dict(interval_s=0),
        dict(interval_s=-30),
        dict(interval_s=True),
    ):
        altered = {**data, **change}
        with pytest.raises(ValueError):
            validate(altered, source, digest(altered)[:32])
    del data["elapsed_s"], data["delta_t_origin_s"]
    data["schema"] = "loci.organoidtracker-aut-v1/1"
    with pytest.raises(ValueError):
        validate(data, source, digest(data)[:32])


@pytest.mark.parametrize("experiment", [MEASURED], indirect=True)
def test_incomplete_duplicate_and_nonfinite_plane_times(experiment):
    project, source, doc = experiment
    raw = json.dumps(doc).encode()
    for change in ("missing", "duplicate", "nonfinite", "interval", "partial", "negative"):
        modified = project.source(source["id"])
        planes = modified["metadata"]["plane_times"]
        timing = modified["metadata"]["timing"]
        if change == "missing":
            planes.pop()
        if change == "duplicate":
            planes[0] = planes[1]
        if change == "nonfinite":
            planes[0]["delta_t_seconds"] = float("inf")
        if change == "interval":
            timing["frame_intervals"][1] = 30
        if change == "partial":
            timing["elapsed_times"].pop()
        if change == "negative":
            timing["elapsed_times"][0] = -1
        with pytest.raises(ValueError):
            decode(raw, modified, 13, "synthetic")
    doc["image_resolution"]["t_m"] = 1e308
    with pytest.raises(ValueError):
        decode(json.dumps(doc).encode(), source, 13, "synthetic")


@pytest.mark.parametrize("experiment", [MEASURED], indirect=True)
def test_reload_checks_original_plane_metadata_against_native_bytes(experiment, tmp_path):
    project, source, doc = experiment
    binding = dict(source_id=source["id"], source_sha256=source["sha256"])
    path = tmp_path / "manual.aut"
    path.write_text(json.dumps(doc))
    record = import_graph(project, path, binding, 13, "synthetic")
    altered = project.source(source["id"])
    altered["metadata"]["plane_times"][0]["delta_t"] = 2222
    with project.connection() as db:
        db.execute("UPDATE sources SET record=? WHERE id=?", (json.dumps(altered), source["id"]))
    with pytest.raises(ValueError, match="native image"):
        load(project, binding, record["id"])
    archive = tmp_path / "invalid-timing.zip"
    with pytest.raises(ValueError, match="native image|DeltaT"):
        export_project(project, archive)
    assert not archive.exists()


@pytest.mark.parametrize("experiment", [MEASURED], indirect=True)
def test_unlinked_plane_records_must_match_normalized_seconds(experiment):
    _, source, doc = experiment
    data = decode(json.dumps(doc).encode(), source, 13, "synthetic")
    plane = source["metadata"]["plane_times"][0]
    for name, value in (("delta_t", 1), ("delta_t_unit", "s"), ("delta_t_unit", None)):
        previous = plane[name]
        plane[name] = value
        with pytest.raises(ValueError, match="DeltaT"):
            validate(data, source, digest(data)[:32])
        plane[name] = previous


@pytest.mark.parametrize(
    "change",
    [
        "version",
        "offset",
        "time",
        "scale",
        "duplicate",
        "dangling",
        "merge",
        "gap",
        "nan",
        "bounds",
        "probability",
        "missing",
        "variable",
        "positions",
    ],
)
def test_reject_unsupported(experiment, change):
    _, source, doc = experiment
    graph = doc["links"]
    if change == "version":
        doc["version"] = "v2"
    if change == "offset":
        doc["image_offsets"] = [{"x": 1}]
    if change == "time":
        doc["image_resolution"]["t_m"] = 2
    if change == "scale":
        doc["image_resolution"]["x_um"] = 0.5
    if change == "duplicate":
        graph["nodes"].append(graph["nodes"][0])
    if change == "dangling":
        graph["nodes"].pop()
    if change == "merge":
        graph["links"].append(graph["links"][0])
    if change == "gap":
        graph["nodes"][1]["id"]["_time_point_number"] = 15
    if change == "nan":
        graph["nodes"][1]["id"]["x"] = float("nan")
    if change == "bounds":
        graph["nodes"][1]["id"]["z"] = 4
    if change == "probability":
        graph["links"][0]["link_probability"] = True
    if change == "missing":
        doc.pop("image_resolution")
    if change == "variable":
        doc["image_timings"] = {}
    if change == "positions":
        doc["positions"] = {}
    with pytest.raises(ValueError):
        decode(json.dumps(doc).encode(), source, 13, "synthetic")


def test_reject_stale_study_time_for_native_bytes(experiment, tmp_path):
    project, source, doc = experiment
    binding = dict(source_id=source["id"], source_sha256=source["sha256"])
    altered = project.source(source["id"])
    altered["metadata"]["timing"]["uniform_interval"] = 60
    with project.connection() as db:
        db.execute("UPDATE sources SET record=? WHERE id=?", (json.dumps(altered), source["id"]))
    doc["image_resolution"]["t_m"] = 1
    path = tmp_path / "wrong.aut"
    path.write_text(json.dumps(doc))
    with pytest.raises(ValueError, match="native image"):
        import_graph(project, path, binding, 13, "synthetic")
    assert not list_graphs(project, binding)


def _lineage(experiment, tmp_path):
    project, source, doc = experiment
    path = tmp_path / "verified.aut"
    path.write_text(json.dumps(doc))
    source_keys = dict(source_id=source["id"], source_sha256=source["sha256"])
    graph = import_graph(project, path, source_keys, 13, "manually-annotated")
    return (
        project,
        {**source_keys, "graph_id": graph["id"], "graph_sha256": graph["graph_sha256"]},
        graph,
    )


def _pin(snapshot):
    return {key: snapshot[key] for key in ("revision", "history_sha256")}


def _edit(number, op, a=0, b=1, ms=None):
    edit = {"op": op}
    if op not in {"undo", "redo"}:
        edit.update({"from": a, "to": b})
    return dict(request_id=f"{number:032x}", review_ms=ms, edit=edit)


@pytest.mark.parametrize("column", ["kind", "id", "revision"])
def test_portable_refuses_mismatched_history_columns(experiment, tmp_path, column):
    from loci_engine import lineage_review as review

    project, binding, _ = _lineage(experiment, tmp_path)
    initial = review.current(project, binding)
    review.append(project, binding, _pin(initial), _edit(1, "break"))
    value = {"kind": "recipe", "id": "0" * 32, "revision": 2}[column]
    with project.connection() as db:
        db.execute(f"UPDATE documents SET {column}=? WHERE kind=?", (value, review.KIND))
    if column == "revision":
        with pytest.raises(ValueError, match="envelope"):
            review.current(project, binding)
    archive = tmp_path / "damaged-history.zip"
    with pytest.raises(ValueError, match="document envelope"):
        export_project(project, archive)
    assert not archive.exists()


@pytest.mark.parametrize("experiment", [MEASURED], indirect=True)
def test_manual_lineage_history_round_trip_replay_export_and_exact_time(experiment, tmp_path):
    from loci_engine import lineage_review as review
    from loci_engine.research_rpc import dispatch_research

    project, binding, graph = _lineage(experiment, tmp_path)
    rpc = {"project": str(project.root), "binding": binding}
    state = dispatch_research("research_lineage_review", rpc)
    assert state["revision"] == 0 and state["edges"] == graph["edges"]
    assert state["events"] == [] and not project.documents(review.KIND)
    edits = [
        _edit(1, "accept", ms=0),
        _edit(2, "break", 0, 2, ms=1900),
        _edit(3, "break", 1, 3),
        _edit(4, "link", 0, 3),
        _edit(5, "undo"),
        _edit(6, "redo"),
    ]
    for action in edits:
        prior = state
        post = {**rpc, "action": action, "expected": _pin(prior)}
        state = dispatch_research("research_lineage_append", post)
        assert state["revision"] == prior["revision"] + 1
        assert state["events"][:-1] == prior["events"]
        # Lost acknowledgement of this write must not duplicate the action.
        assert dispatch_research("research_lineage_append", post) == state
        assert review.current(ResearchProject(project.root), binding) == state
    assert state["edges"] == [[0, 1, 0.75, None], [0, 3, None, None]]
    assert state["divisions"] == [0] and state["gaps"] == [[0, 3]]
    assert state["accepted"] == [[0, 1], [0, 3]]
    assert state["active"] == [0, 1, 2, 3] and state["redo"] == []
    assert (
        load(
            project,
            dict(source_id=binding["source_id"], source_sha256=binding["source_sha256"]),
            graph["id"],
        )
        == graph
    )
    target = tmp_path / "lineage.json"
    receipt = dispatch_research(
        "research_lineage_export", {**rpc, "expected": _pin(state), "destination": str(target)}
    )
    assert receipt["sha256"] == hashlib.sha256(target.read_bytes()).hexdigest()
    assert receipt["bytes"] == target.stat().st_size
    assert str(tmp_path) not in target.read_text()
    data = json.loads(target.read_bytes())
    assert data["review"] == state and data["graph"] == graph
    assert data["elapsed_s_by_node"] == [0.0, 12.5, 12.5, 53.5]
    assert data["duration_s_by_review_edge"] == [12.5, 53.5]
    assert data["effort"]["timed_events"] == 2 and data["effort"]["recorded_ms"] == 1900
    assert data["effort"]["untimed_events"] == 4
    with pytest.raises((ValueError, FileExistsError)):
        review.export_audit(project, binding, _pin(state), str(target))
    archive = tmp_path / "lineage.zip"
    export_project(project, archive)
    other = import_project(archive, tmp_path / "recovered.loci-study")
    with pytest.raises((FileNotFoundError, ValueError)):
        review.current(other, binding)
    other.relink(binding["source_id"], tmp_path / "stack.ome.tif")
    assert review.current(other, binding) == state
    undo = review.append(other, binding, _pin(state), _edit(7, "undo"))
    assert undo["redo"] == [3] and undo["gaps"] == []
    fresh = review.append(other, binding, _pin(undo), _edit(8, "link", 2, 3))
    assert fresh["redo"] == [] and fresh["active"] == [0, 1, 2, 7]
    assert fresh["events"][:6] == state["events"]
    assert review.current(project, binding) == state


def test_lineage_stale_conflicting_requests_forgery_and_timing(experiment, tmp_path):
    from loci_engine import lineage_review as review

    project, binding, graph = _lineage(experiment, tmp_path)
    initial = review.current(project, binding)
    action = _edit(1, "break")
    state = review.append(project, binding, _pin(initial), action)
    assert state["divisions"] == [] and state["edges"] == [[0, 2, None, 0.98]]
    with pytest.raises(ValueError, match="changed"):
        review.append(project, binding, _pin(initial), _edit(2, "break", 0, 2))
    with pytest.raises(ValueError, match="different contents"):
        review.append(project, binding, _pin(initial), _edit(1, "break", 0, 2))
    with pytest.raises(ValueError):
        review.append(project, {**binding, "graph_sha256": "f" * 64}, _pin(state), _edit(2, "undo"))
    for bad in [True, -1, 1.3, 86_400_001, "2"]:
        with pytest.raises(ValueError):
            review.append(project, binding, _pin(state), _edit(2, "undo", ms=bad))
    for bad in [
        {**_pin(state), "revision": True},
        _pin(initial),
        {**_pin(state), "history_sha256": "4" * 64},
    ]:
        target = tmp_path / "never.json"
        with pytest.raises(ValueError):
            review.export_audit(project, binding, bad, str(target))
        assert not target.exists()
    with pytest.raises(ValueError):
        review.append(project, binding, _pin(state), {**_edit(2, "undo"), "path": "private"})
    # Recompute a valid but different first edit and extend it. The write
    # must compare to the old *stored* tip, not just validate the new chain.
    stored = project.documents(review.KIND)[0]["data"]
    event = {**stored["events"][0], "edit": {"op": "break", "from": 0, "to": 2}}
    tail = {**event, "before": digest(event), "request_id": "f" * 32, "edit": {"op": "undo"}}
    changed = {**stored, "events": [event, tail], "history_sha256": digest(tail)}
    assert review.validate(changed, graph, 2)["edges"] == graph["edges"]
    with pytest.raises(ValueError, match="replaced"):
        project.put_document(review.KIND, graph["id"], changed, expected_revision=1)
    assert review.current(project, binding) == state
    out = tmp_path / "nominal.json"
    review.export_audit(project, binding, _pin(state), str(out))
    assert json.loads(out.read_bytes())["elapsed_s_by_node"] == [0, 30, 30]
    with project.connection() as db:
        db.execute(
            "UPDATE documents SET record=json_set(record,'$.data.events[0].review_ms',250) "
            "WHERE kind=?",
            (review.KIND,),
        )
    with pytest.raises(ValueError, match="checksum"):
        review.current(project, binding)
    with pytest.raises(ValueError, match="checksum"):
        export_project(project, tmp_path / "corrupt.zip")
    assert not (tmp_path / "corrupt.zip").exists()


def test_lineage_export_guard_and_source_drift(experiment, tmp_path, monkeypatch):
    from loci_engine import lineage_review as review

    project, binding, _ = _lineage(experiment, tmp_path)
    state = review.current(project, binding)
    real = review.publish_json

    def racing(*args, **kwargs):
        review.append(project, binding, _pin(state), _edit(1, "break"))
        return real(*args, **kwargs)

    monkeypatch.setattr(review, "publish_json", racing)
    out = tmp_path / "race.json"
    with pytest.raises(ValueError, match="changed"):
        review.export_audit(project, binding, _pin(state), str(out))
    assert not out.exists()
    fresh = review.current(project, binding)
    (tmp_path / "stack.ome.tif").write_bytes(b"not the same acquisition")
    with pytest.raises((ValueError, OSError)):
        review.append(project, binding, _pin(fresh), _edit(2, "undo"))
    assert project.documents(review.KIND)[0]["revision"] == 1


@pytest.mark.parametrize("during", ["after-verify", "before-commit", "after-write"])
def test_lineage_edit_rolls_back_source_changes_during_publication(
    experiment, tmp_path, monkeypatch, during
):
    from loci_engine import lineage_review as review

    project, binding, _ = _lineage(experiment, tmp_path)
    tip = _pin(review.current(project, binding))
    path = tmp_path / "stack.ome.tif"
    original = path.read_bytes()
    original_guard = review._source_guard

    def guard(*args):
        check = original_guard(*args)
        calls = 0

        def race():
            nonlocal calls
            calls += 1
            if calls == {"after-verify": 1, "before-commit": 2, "after-write": 3}[during]:
                replacement = tmp_path / "replacement.ome.tif"
                replacement.write_bytes(original[:-1] + bytes([original[-1] ^ 1]))
                replacement.replace(path)
            check()

        return race

    monkeypatch.setattr(review, "_source_guard", guard)
    with pytest.raises(ValueError, match="linked image changed"):
        review.append(project, binding, tip, _edit(1, "break"))
    assert not project.documents(review.KIND)
