"""Synthetic, source-free contracts for immutable tiled research results."""

import hashlib
import os
import sqlite3

import numpy as np
import pytest

from loci_engine.research_annotations import label_array_sha256
from loci_engine.research_project import ResearchProject, canonical_json
from loci_engine.research_tiled_store import (
    ObjectTableWriter,
    TiledArrayWriter,
    iter_object_rows,
    iter_tiles,
    label_value_hash,
    object_row,
    object_rows,
    read_region,
    validate_grid,
    validate_object_table,
)


def _row(label=1):
    return {
        "label": label,
        "voxel_count": 1,
        "measure": 1.0,
        "measure_kind": "area",
        "measure_unit": "um^2",
        "centroid_index": [1.0, 1.0],
        "index_axes": "YX",
        "centroid_world_xyz": [1.0, 1.0, 0.0],
        "world_frame": "stage",
        "distance_unit": "um",
        "bbox_start": [1, 1],
        "bbox_stop_exclusive": [2, 2],
        "principal_rms_radii": [0.0, 0.0, 0.0],
        "touches_crop_border": False,
        "intensity": {
            "raw": {"mean": 10.0, "sum": 10.0, "min": 10.0, "max": 10.0, "std_population": 0.0}
        },
        "nearest_centroid_distance": None,
    }


def _grid(project, values, core=2):
    writer = TiledArrayWriter(project, values.shape, values.dtype, core)
    for y in range(0, values.shape[0], core):
        for x in range(0, values.shape[1], core):
            writer.write(y, x, values[y : y + core, x : x + core])
    return writer.finish()


def _source(project, tmp_path):
    path = tmp_path / "source.tif"
    path.write_bytes(b"synthetic immutable source")
    digest = hashlib.sha256(path.read_bytes()).hexdigest()
    return project.register_source(path, digest, {"axes": "YX", "dtype": "uint16"})


def _provenance():
    return {
        "geometry": {"axes": "YX"},
        "selection": {"channel": 0, "z": 0, "t": 0},
        "recipe": {"op": "threshold", "threshold": 5},
        "runtime": {"engine": "synthetic"},
        "measurement_basis": "raw-selected-channel-values-on-result-grid",
    }


def test_grid_roundtrip_global_label_hash_and_ragged_cores(tmp_path):
    project = ResearchProject.create(tmp_path / "new.loci-study", "New", schema_version=2)
    labels = np.arange(35, dtype=np.uint32).reshape(5, 7)
    descriptor = _grid(project, labels, core=2)
    assert [tile["y"] for tile in descriptor["tiles"][:4]] == [0, 0, 0, 0]
    assert read_region(project, descriptor, 1, 1, 3, 5).tolist() == labels[1:4, 1:6].tolist()
    assert label_value_hash(project, descriptor) == label_array_sha256(labels)
    assert [(y, x) for y, x, _ in iter_tiles(project, descriptor)] == [
        (y, x) for y in (0, 2, 4) for x in (0, 2, 4, 6)
    ]
    validate_grid(project, descriptor, verify=True)
    with pytest.raises(ValueError, match="outside the YX grid"):
        read_region(project, descriptor, 0, 0, 1, 0)


def test_grid_rejects_missing_duplicate_shifted_dtype_and_corrupt_shard(tmp_path):
    project = ResearchProject.create(tmp_path / "new.loci-study", "New", schema_version=2)
    descriptor = _grid(project, np.ones((3, 3), dtype=np.uint32), core=2)
    for mutate in (
        lambda value: value["tiles"].pop(),
        lambda value: value["tiles"][1].update(x=0),
        lambda value: value["tiles"][1]["artifact"].update(dtype="uint16"),
    ):
        altered = {
            **descriptor,
            "tiles": [{**tile, "artifact": dict(tile["artifact"])} for tile in descriptor["tiles"]],
        }
        mutate(altered)
        with pytest.raises(ValueError):
            validate_grid(project, altered)
    first = descriptor["tiles"][0]["artifact"]
    (project.arrays / (first["sha256"] + ".npy")).write_bytes(b"tampered")
    with pytest.raises(ValueError):
        read_region(project, descriptor, 0, 0, 1, 1)


def test_writer_rejects_duplicate_missing_and_wrong_core(tmp_path):
    project = ResearchProject.create(tmp_path / "new.loci-study", "New", schema_version=2)
    writer = TiledArrayWriter(project, (3, 3), "uint32", 2)
    writer.write(0, 0, np.ones((2, 2), dtype=np.uint32))
    with pytest.raises(ValueError, match="Duplicate"):
        writer.write(0, 0, np.ones((2, 2), dtype=np.uint32))
    with pytest.raises(ValueError, match="shape or dtype"):
        writer.write(2, 2, np.ones((2, 2), dtype=np.uint32))
    with pytest.raises(ValueError, match="missing"):
        writer.finish()


def test_immutable_object_table_pages_ids_and_forged_schema(tmp_path):
    project = ResearchProject.create(tmp_path / "new.loci-study", "New", schema_version=2)
    with ObjectTableWriter(project) as writer:
        writer.append(_row(1))
        writer.append(_row(7))
        with pytest.raises(ValueError, match="Duplicate"):
            writer.append(_row(1))
        descriptor = writer.finalize()
    assert descriptor["count"] == 2
    assert [row["label"] for row in object_rows(project, descriptor, limit=1)] == [1]
    assert [row["label"] for row in iter_object_rows(project, descriptor)] == [1, 7]
    assert object_row(project, descriptor, 7)["label"] == 7
    assert object_row(project, descriptor, 2) is None
    validate_object_table(project, descriptor)
    with pytest.raises(ValueError):
        object_rows(project, descriptor, limit=1001)
    forged = project.arrays / "forged.sqlite3"
    with sqlite3.connect(forged) as connection:
        connection.execute("CREATE TABLE objects(label INTEGER PRIMARY KEY,record TEXT NOT NULL)")
        connection.execute("CREATE VIEW extra AS SELECT * FROM objects")
    payload = forged.read_bytes()
    digest = hashlib.sha256(payload).hexdigest()
    forged.rename(project.arrays / (digest + ".sqlite3"))
    with pytest.raises(ValueError, match="schema"):
        validate_object_table(
            project,
            {"schema": "loci.object-table/v1", "sha256": digest, "bytes": len(payload), "count": 0},
        )
    with pytest.raises(ValueError, match="count"):
        validate_object_table(project, {**descriptor, "count": 1})
    table_path = project.arrays / (descriptor["sha256"] + ".sqlite3")
    (project.arrays / (table_path.name + "-wal")).write_bytes(b"mutable sidecar")
    with pytest.raises(ValueError, match="sidecar"):
        object_row(project, descriptor, 1)


def test_table_cancel_cleanup_and_invalid_row(tmp_path):
    project = ResearchProject.create(tmp_path / "new.loci-study", "New", schema_version=2)
    writer = ObjectTableWriter(project)
    temporary = writer._temporary
    with pytest.raises(ValueError):
        writer.append({**_row(), "label": 0})
    writer.close()
    assert not temporary.exists()


def test_only_a_complete_unchanged_stream_validates_the_table(tmp_path):
    writer_project = ResearchProject.create(tmp_path / "new.loci-study", "New", schema_version=2)
    with ObjectTableWriter(writer_project) as writer:
        writer.append(_row(1))
        writer.append(_row(7))
        descriptor = writer.finalize()
    project = ResearchProject(writer_project.root)
    rows = iter_object_rows(project, descriptor)
    assert next(rows) == _row(1)
    rows.close()
    assert not getattr(project, "_validated_object_tables", None)

    wrong = {**descriptor, "count": 3}
    rows = iter_object_rows(project, wrong)
    assert next(rows) == _row(1)
    wrong["count"] = 2
    with pytest.raises(ValueError, match="count"):
        list(rows)
    assert not getattr(project, "_validated_object_tables", None)

    rows = iter_object_rows(project, descriptor)
    assert next(rows) == _row(1)
    sidecar = project.arrays / (descriptor["sha256"] + ".sqlite3-wal")
    sidecar.write_bytes(b"mutable sidecar")
    with pytest.raises(ValueError, match="sidecar"):
        list(rows)
    assert not getattr(project, "_validated_object_tables", None)


@pytest.mark.parametrize(
    ("record", "error"),
    [
        (canonical_json(_row(1)), "identity"),
        (canonical_json(_row(2)) + " ", "canonical"),
        (canonical_json({**_row(2), "world_frame": ""}), "scalar"),
    ],
)
def test_table_rejects_hash_consistent_invalid_rows(tmp_path, record, error):
    project = ResearchProject.create(tmp_path / "new.loci-study", "New", schema_version=2)
    forged = project.arrays / "invalid-row.sqlite3"
    with sqlite3.connect(forged) as connection:
        connection.execute("CREATE TABLE objects(label INTEGER PRIMARY KEY,record TEXT NOT NULL)")
        connection.execute("INSERT INTO objects VALUES(?,?)", (2, record))
    payload = forged.read_bytes()
    digest = hashlib.sha256(payload).hexdigest()
    forged.rename(project.arrays / (digest + ".sqlite3"))
    descriptor = {
        "schema": "loci.object-table/v1",
        "sha256": digest,
        "bytes": len(payload),
        "count": 1,
    }
    with pytest.raises(ValueError, match=error):
        validate_object_table(project, descriptor)
    with pytest.raises(ValueError, match=error):
        list(iter_object_rows(project, descriptor))
    with pytest.raises(ValueError, match="invalid"):
        object_row(project, descriptor, 2)


@pytest.mark.parametrize("warm", [False, True])
def test_hash_callback_cannot_switch_the_table_being_verified(tmp_path, warm):
    writer_project = ResearchProject.create(tmp_path / "new.loci-study", "New", schema_version=2)
    with ObjectTableWriter(writer_project) as writer:
        writer.append(_row(1))
        original = writer.finalize()
    # An equally sized file contains the wrong label for its row. Its bytes
    # match its own descriptor, but only the original table is valid.
    payload = (writer_project.arrays / (original["sha256"] + ".sqlite3")).read_bytes()
    encoded = canonical_json(_row(1)).encode()
    assert payload.count(encoded) == 1
    changed = payload.replace(encoded, canonical_json(_row(2)).encode())
    digest = hashlib.sha256(changed).hexdigest()
    (writer_project.arrays / (digest + ".sqlite3")).write_bytes(changed)
    other = {**original, "sha256": digest}
    current = original.copy()
    project = ResearchProject(writer_project.root)
    if warm:
        validate_object_table(project, original)
    with pytest.raises(ValueError, match="descriptor changed"):
        if warm:
            validate_object_table(project, current, check=lambda: current.update(other))
        else:
            list(iter_object_rows(project, current, check=lambda: current.update(other)))
    assert current == other
    with pytest.raises(ValueError, match="identity"):
        validate_object_table(project, other)


def test_descriptor_drift_between_yields_aborts_the_read(tiled_history):
    writer, _, _, arguments = tiled_history
    project = ResearchProject(writer.root)
    descriptor = arguments["object_table"].copy()
    rows = iter_object_rows(project, descriptor)
    assert next(rows)["label"] == 1
    descriptor["sha256"] = "f" * 64
    with pytest.raises(ValueError, match="descriptor changed"):
        list(rows)
    assert not getattr(project, "_validated_object_tables", None)


def test_publication_refuses_changed_object_table(tiled_history, monkeypatch):
    from loci_engine import research_tiled_store

    project, _, published, arguments = tiled_history
    original = research_tiled_store.iter_object_rows
    descriptor = arguments["object_table"].copy()

    def changing(*args, **kwargs):
        for row in original(*args, **kwargs):
            yield row
            descriptor["sha256"] = "f" * 64

    monkeypatch.setattr(research_tiled_store, "iter_object_rows", changing)
    with pytest.raises(ValueError, match="descriptor changed"):
        project.save_tiled_result(**{**arguments, "object_table": descriptor})
    assert [result["id"] for result in project.list_results()] == [published["id"]]


def test_v2_result_publication_and_study_version_gate(tmp_path):
    v1 = ResearchProject.create(tmp_path / "old.loci-study", "Old", schema_version=1)
    v2 = ResearchProject.create(tmp_path / "new.loci-study", "New", schema_version=2)
    source = _source(v2, tmp_path)
    labels = np.zeros((3, 3), dtype=np.uint32)
    labels[1, 1] = 1
    arrays = {
        "image": _grid(v2, np.full((3, 3), 10, dtype=np.uint16), 2),
        "labels": _grid(v2, labels, 2),
    }
    with ObjectTableWriter(v2) as writer:
        writer.append(_row())
        table = writer.finalize()
    arguments = {
        "source_id": source["id"],
        "kind": "segmentation",
        "arrays": arrays,
        "provenance": _provenance(),
        "object_table": table,
        "label_sha256": label_array_sha256(labels),
    }
    with pytest.raises(ValueError, match="new v2"):
        v1.save_tiled_result(**arguments)
    with pytest.raises(ValueError, match="provenance"):
        v2.save_tiled_result(**{**arguments, "provenance": {}})
    with pytest.raises(ValueError, match="Canonical label values"):
        v2.save_tiled_result(**{**arguments, "label_sha256": "0" * 64})
    job = v2.submit("analyze", {"source_id": source["id"]}, "one")
    v2.update_job(job["id"], expected_state="queued", state="running")
    with pytest.raises(ValueError, match="cancel"):
        v2.save_tiled_result(
            **arguments,
            job_id=job["id"],
            publication_guard=lambda: (_ for _ in ()).throw(ValueError("cancelled")),
        )
    assert v2.list_results() == []
    assert v2.job(job["id"])["state"] == "running"
    result = v2.save_tiled_result(**arguments, job_id=job["id"])
    assert ResearchProject(v2.root).result(result["id"])["revision_hash"] == result["revision_hash"]
    assert v2.job(job["id"])["state"] == "succeeded"
    with v2.connection() as connection:
        fake = {**result, "schema": "loci.research-result/v3"}
        fake["revision_hash"] = hashlib.sha256(
            canonical_json(
                {key: value for key, value in fake.items() if key != "revision_hash"}
            ).encode()
        ).hexdigest()
        connection.execute(
            "UPDATE results SET record=? WHERE id=?",
            (canonical_json(fake), result["id"]),
        )
    with pytest.raises(ValueError, match="Unsupported research result schema"):
        v2.result(result["id"])


@pytest.fixture
def tiled_history(tmp_path):
    from loci_engine import research_rpc

    project = ResearchProject.create(tmp_path / "history.loci-study", "History", schema_version=2)
    source = _source(project, tmp_path)
    labels = np.zeros((3, 3), dtype=np.uint32)
    labels[1, 1] = 1
    with ObjectTableWriter(project) as writer:
        writer.append(_row())
        table = writer.finalize()
    arguments = {
        "source_id": source["id"],
        "kind": "large-segmentation",
        "arrays": {
            "image": _grid(project, np.full((3, 3), 10, dtype=np.uint16), 2),
            "labels": _grid(project, labels, 2),
        },
        "provenance": _provenance(),
        "object_table": table,
        "label_sha256": label_array_sha256(labels),
    }
    result = project.save_tiled_result(**arguments)
    yield project, source, result, arguments
    if research_rpc._ACTIVE is not None and research_rpc._ACTIVE.project.root == project.root:
        research_rpc._ACTIVE.close()
        research_rpc._ACTIVE = None


@pytest.mark.skipif(
    os.scandir not in os.supports_fd, reason="directory-descriptor scan unavailable"
)
def test_study_storage_tiled_result_uses_unique_files_and_object_index(tiled_history):
    from loci_engine.study_storage import inventory

    project, source, result, _ = tiled_history
    report = inventory(project.root)
    array_files = list(project.arrays.glob("*.npy"))
    arrays_bytes = sum(item.stat().st_size for item in array_files)
    table_bytes = next(project.arrays.glob("*.sqlite3")).stat().st_size
    assert report["categories"]["arrays"] == arrays_bytes
    assert report["categories"]["result_indices"] == table_bytes
    assert report["largest_results"] == [{
        "id": result["id"], "source_id": source["id"], "source_label": source["name"],
        "bytes": arrays_bytes + table_bytes, "files": len(array_files) + 1,
    }]
    comparison = report["artifact_reconciliation"]
    assert comparison["status"] == "compared"
    assert comparison["declared"] == comparison["matched"] == {
        "bytes": arrays_bytes + table_bytes, "files": len(array_files) + 1,
    }
    assert comparison["shared_files"] == 0
    assert comparison["outside_results"] == {"files": 0, "bytes": 0}


@pytest.mark.skipif(
    os.scandir not in os.supports_fd, reason="directory-descriptor scan unavailable"
)
@pytest.mark.parametrize("suffix", ["-wal", "-shm", "-journal"])
def test_storage_withholds_comparison_for_declared_index_sidecars(tiled_history, suffix):
    from loci_engine.study_storage import inventory

    project, _, result, _ = tiled_history
    table = project.arrays / (result["object_table"]["sha256"] + ".sqlite3")
    unrelated = project.arrays / ("f" * 64 + ".sqlite3" + suffix)
    unrelated.write_bytes(b"other")
    baseline = inventory(project.root)
    assert baseline["artifact_reconciliation"]["status"] == "compared"
    sidecar = table.with_name(table.name + suffix)
    sidecar.write_bytes(b"pending")
    report = inventory(project.root)
    assert report["scan_incomplete"] and not report["metadata_incomplete"]
    assert report["artifact_reconciliation"] == {
        "status": "unavailable",
        "reason": "scan_incomplete",
    }
    assert report["categories"]["other"] == baseline["categories"]["other"] + len(b"pending")
    assert report["categories"]["result_indices"] == table.stat().st_size
    assert sidecar.read_bytes() == b"pending"
    table.rename(project.root.parent / "missing.sqlite3")
    assert inventory(project.root)["artifact_reconciliation"] == report["artifact_reconciliation"]


@pytest.mark.skipif(
    os.scandir not in os.supports_fd, reason="directory-descriptor scan unavailable"
)
def test_storage_compares_shared_tiles_and_indexes_without_opening_them(tiled_history, monkeypatch):
    from loci_engine import research_tiled_store
    from loci_engine.study_storage import inventory

    project, _, original, arguments = tiled_history
    project.save_tiled_result(**arguments, parent_id=original["id"])
    arrays = list(project.arrays.glob("*.npy"))
    table = next(project.arrays.glob("*.sqlite3"))
    index_bytes = table.stat().st_size
    tile = arrays.pop()
    tile_bytes = tile.stat().st_size
    remaining = sum(item.stat().st_size for item in arrays)
    tile.rename(project.root.parent / "missing.npy")
    table.rename(project.root.parent / "original.sqlite3")
    table.write_bytes(b"x")
    monkeypatch.setattr(research_tiled_store, "_table_path", lambda *_: pytest.fail("Index read"))
    monkeypatch.setattr(ResearchProject, "verify_array", lambda *_: pytest.fail("Tile read"))
    comparison = inventory(project.root)["artifact_reconciliation"]
    assert comparison == {
        "status": "compared",
        "declared": {"files": len(arrays) + 2, "bytes": remaining + tile_bytes + index_bytes},
        "shared_files": len(arrays) + 2,
        "matched": {"files": len(arrays), "bytes": remaining},
        "missing": {"files": 1, "bytes": tile_bytes},
        "size_mismatch": {"files": 1, "declared_bytes": index_bytes, "observed_bytes": 1},
        "outside_results": {"files": 0, "bytes": 0},
    }


@pytest.mark.skipif(
    os.scandir not in os.supports_fd, reason="directory-descriptor scan unavailable"
)
@pytest.mark.parametrize("defect", ["missing_tile", "invalid_table"])
def test_storage_withholds_comparison_for_incomplete_tiled_declarations(tiled_history, defect):
    from loci_engine.study_storage import inventory

    project, _, result, _ = tiled_history
    if defect == "missing_tile":
        result["arrays"]["image"]["tiles"].pop()
    else:
        result["object_table"]["bytes"] = True
    result.pop("revision_hash")
    result["revision_hash"] = hashlib.sha256(canonical_json(result).encode()).hexdigest()
    with project.connection() as db:
        db.execute("UPDATE results SET record=? WHERE id=?", (canonical_json(result), result["id"]))
    report = inventory(project.root)
    assert report["metadata_incomplete"]
    assert report["artifact_reconciliation"] == {
        "status": "unavailable", "reason": "invalid_metadata",
    }


def test_native_navigation_defers_artifacts_and_exact_reads_fail_closed(tiled_history, monkeypatch):
    from loci_engine import research_rpc, research_tiled_store

    project, source, result, arguments = tiled_history
    project.review(result["id"], result["revision_hash"], "reviewed")
    project.put_document(
        "selection",
        source["id"],
        {"result_id": result["id"], "revision_hash": result["revision_hash"]},
        expected_revision=0,
    )
    reads = []
    real_table_path = research_tiled_store._table_path

    def track_table(*args, **kwargs):
        reads.append("object table")
        return real_table_path(*args, **kwargs)

    monkeypatch.setattr(research_tiled_store, "_table_path", track_table)
    params = {"project": str(project.root)}
    initial = research_rpc.dispatch_research("research_navigation_snapshot", params)
    assert initial["project"]["counts"]["results"] == 1
    assert initial["selections"][0]["data"]["revision_hash"] == result["revision_hash"]
    row = initial["results"][0]
    assert row["review"]["disposition"] == "reviewed"
    assert row["arrays"]["labels"] == {"shape": [3, 3], "dtype": "uint32"}
    assert row["source_sha256"] == source["sha256"]
    assert not reads

    def detail(operation, request):
        return research_rpc.dispatch_research(
            "research_execute", {**params, "operation": operation, "request": request}
        )

    result_request = {"result_id": result["id"]}
    assert detail("result", result_request)["measurements"] == [_row()]
    assert reads
    table_path = project.arrays / (arguments["object_table"]["sha256"] + ".sqlite3")
    original_table = table_path.read_bytes()
    table_path.chmod(0o600)
    table_path.write_bytes(original_table + b"tampered")
    reads.clear()
    assert research_rpc.dispatch_research("research_navigation_snapshot", params) == initial
    assert not reads
    with pytest.raises(ValueError, match="hash/size"):
        research_rpc.dispatch_research("research_snapshot", params)
    with pytest.raises(ValueError, match="hash/size"):
        detail("result", result_request)

    table_path.write_bytes(original_table)
    first_tile = result["arrays"]["labels"]["tiles"][0]["artifact"]
    tile_path = project.arrays / (first_tile["sha256"] + ".npy")
    tile_path.chmod(0o600)
    tile_path.write_bytes(b"tampered")
    with pytest.raises(ValueError, match="integrity|hash"):
        detail("large_result_view", {**result_request, "revision_hash": result["revision_hash"]})


def test_native_navigation_observes_job_and_result_publication_together(tiled_history, monkeypatch):
    from loci_engine.research_rpc import dispatch_research

    project, source, first, arguments = tiled_history
    job = project.submit("analyze", {"source_id": source["id"]}, "simultaneous")
    # Keep the execution state live while testing atomic publication.
    project.update_job(job["id"], expected_state="queued", state="running", pid=os.getpid())
    params = {"project": str(project.root)}
    validate = ResearchProject._validate_result_record
    published = []

    def publish_during_validation(instance, record, *args, **kwargs):
        if not published:
            published.append(project.save_tiled_result(**arguments, job_id=job["id"]))
        return validate(instance, record, *args, **kwargs)

    monkeypatch.setattr(ResearchProject, "_validate_result_record", publish_during_validation)
    before = dispatch_research("research_navigation_snapshot", params)
    assert before["project"]["counts"]["results"] == 1
    assert [row["id"] for row in before["results"]] == [first["id"]]
    assert before["jobs"][0]["state"] == "running"
    after = dispatch_research("research_navigation_snapshot", params)
    assert after["project"]["counts"]["results"] == 2
    assert [row["id"] for row in after["results"]] == [first["id"], published[0]["id"]]
    assert after["jobs"][0]["result_ids"] == [published[0]["id"]]


@pytest.mark.parametrize("count", [0, 3])
def test_portable_index_rebuild_preserves_producer_header_and_exact_bytes(tmp_path, count):
    import io

    from loci_engine.indexed_portability import rebuild, write_rows

    source = ResearchProject.create(tmp_path / "source", "Source")
    restored = ResearchProject.create(tmp_path / "restored", "Restored")
    with ObjectTableWriter(source, page_size=8192) as writer:
        for label in range(1, count + 1):
            writer.append(_row(label))
        descriptor = writer.finalize(producer_version=3039001)
    payload = io.BytesIO()
    member = write_rows(source, descriptor, payload)
    assert b"SQLite format 3" not in payload.getvalue()
    payload.seek(0)
    rebuild(restored, descriptor, payload, member)
    assert list(iter_object_rows(restored, descriptor)) == [_row(i + 1) for i in range(count)]
    name = descriptor["sha256"] + ".sqlite3"
    assert (source.arrays / name).read_bytes() == (restored.arrays / name).read_bytes()
