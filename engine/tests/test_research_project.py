import hashlib
import io
import json
import os
import sqlite3
from pathlib import Path

import numpy as np
import pytest
import tifffile
from local_links import directory_link, file_link

import loci_engine.research_project as project_module
from loci_engine.research_project import (
    ARRAY_VERIFY_CHUNK_BYTES,
    ResearchProject,
    parse_json,
)


@pytest.fixture
def study(tmp_path):
    return ResearchProject.create(tmp_path / "experiment.loci-study", "Reference study")


def test_create_closes_database_before_fsync(tmp_path, monkeypatch):
    real_connect = sqlite3.connect
    connection_closed = False

    class TrackingConnection:
        def __init__(self, *args, **kwargs):
            self.connection = real_connect(*args, **kwargs)

        def __enter__(self):
            self.connection.__enter__()
            return self

        def __exit__(self, *args):
            return self.connection.__exit__(*args)

        def close(self):
            nonlocal connection_closed
            self.connection.close()
            connection_closed = True

        def __getattr__(self, name):
            return getattr(self.connection, name)

    real_fsync = project_module.os.fsync

    def assert_closed_before_fsync(descriptor):
        assert connection_closed
        real_fsync(descriptor)

    monkeypatch.setattr(project_module.sqlite3, "connect", TrackingConnection)
    monkeypatch.setattr(project_module.os, "fsync", assert_closed_before_fsync)

    project = ResearchProject.create(tmp_path / "created.loci-study", "Created")

    assert project.database.is_file()


def register(study, tmp_path):
    source = tmp_path / "source.tif"
    source.write_bytes(b"immutable source fixture")
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    return source, study.register_source(source, digest, {"axes": "YX", "dtype": "uint16"})


def result(study, source_id, parent_id=None):
    return study.save_result(
        source_id=source_id,
        kind="segmentation",
        parent_id=parent_id,
        arrays={"labels": np.ones((4, 4), dtype=np.uint32)},
        provenance={"method": "components", "threshold": 42},
    )


def install_npy(study: ResearchProject, path: Path, *, shape: list[int], dtype: str) -> dict:
    payload = path.read_bytes()
    digest = hashlib.sha256(payload).hexdigest()
    (study.arrays / f"{digest}.npy").write_bytes(payload)
    return {"sha256": digest, "bytes": len(payload), "shape": shape, "dtype": dtype}


def test_create_reopen_and_no_overwrite(study):
    reopened = ResearchProject(study.root)
    assert reopened.schema_version == 2
    assert reopened.meta["schema"] == "loci.study/v2"
    assert reopened.summary()["project_id"] == study.meta["project_id"]
    assert reopened.summary()["title"] == "Reference study"
    assert reopened.summary()["counts"] == {"sources": 0, "results": 0, "jobs": 0}
    with pytest.raises(ValueError, match="never overwritten"):
        ResearchProject.create(study.root, "Overwrite")


def test_explicit_schema_one_archive_preserves_original_study_and_review(tmp_path):
    from loci_engine.research_interchange import export_project, import_project
    from loci_engine.workbench import Workbench

    legacy = ResearchProject.create(tmp_path / "legacy.loci-study", "Legacy", schema_version=1)
    image_path = tmp_path / "field.tif"

    tifffile.imwrite(image_path, np.arange(16, dtype=np.uint16).reshape(4, 4))
    workbench = Workbench(legacy)
    try:
        source = workbench.import_native(str(image_path))
        saved = workbench.execute(
            "run_recipe",
            {
                "source_id": source["id"],
                "recipe": {"segmentation": {"method": "components", "threshold": 7}},
            },
        )["result"]
        review = legacy.review(saved["id"], saved["revision_hash"], "reviewed")
    finally:
        workbench.close()

    before = legacy.database.read_bytes()
    reopened = ResearchProject(legacy.root)
    archive = tmp_path / "legacy.zip"
    export_project(reopened, archive)
    restored = import_project(archive, tmp_path / "restored.loci-study")
    for project in (reopened, restored):
        assert project.schema_version == 1
        assert project.meta == legacy.meta
        assert project.result(saved["id"])["revision_hash"] == saved["revision_hash"]
        assert project.review_state(saved["id"]) == review
    assert legacy.database.read_bytes() == before


def test_native_sources_are_private_deduplicated_and_immutable(study, tmp_path):
    file, source = register(study, tmp_path)
    assert "private_path" not in source
    assert str(tmp_path) not in json.dumps(study.list_sources())
    same = study.register_source(file, source["sha256"], {"different": "ignored"})
    assert same == source
    assert study.source(source["id"], verify=True)["private_path"] == str(file)
    file.write_bytes(b"different bytes")
    with pytest.raises(ValueError, match="changed"):
        study.source(source["id"], verify=True)
    assert study.list_sources()[0]["sha256"] == source["sha256"]


def test_source_registration_detects_inspection_drift(study, tmp_path):
    file = tmp_path / "drift.tif"
    file.write_bytes(b"bytes")
    with pytest.raises(ValueError, match="changed after inspection"):
        study.register_source(file, "0" * 64, {})
    assert study.list_sources() == []


def test_relink_requires_exact_bytes_and_preserves_source_identity(study, tmp_path):
    original, source = register(study, tmp_path)
    replacement = tmp_path / "renamed.tif"
    replacement.write_bytes(original.read_bytes())
    original.unlink()
    relinked = study.relink(source["id"], replacement)
    assert relinked["id"] == source["id"]
    assert relinked["sha256"] == source["sha256"]
    replacement.write_bytes(b"other image")
    with pytest.raises(ValueError, match="exactly match"):
        study.relink(source["id"], replacement)


def test_documents_use_optimistic_revision_and_no_lost_updates(study):
    document_id = "a" * 32
    first = study.put_document("sample", document_id, {"condition": "control"}, expected_revision=0)
    assert first["revision"] == 1
    with pytest.raises(ValueError, match="changed"):
        study.put_document("sample", document_id, {"condition": "overwritten"}, expected_revision=0)
    second = study.put_document(
        "sample", document_id, {"condition": "treated"}, expected_revision=1
    )
    assert second["revision"] == 2
    assert ResearchProject(study.root).documents("sample") == [second]


def test_artifact_deduplication_and_numerical_roundtrip(study):
    array = np.arange(72, dtype=np.uint32).reshape(3, 4, 6) + 100_000
    descriptor = study.store_array(array)
    assert study.store_array(array) == descriptor
    restored = ResearchProject(study.root).load_array(descriptor)
    np.testing.assert_array_equal(restored, array)
    assert restored.dtype == np.uint32
    assert restored.flags.writeable is False
    assert len(list(study.arrays.glob("*.npy"))) == 1
    assert list(study.arrays.glob(".array-*")) == []


def test_verify_array_streams_finite_checks_without_materializing(
    study: ResearchProject, monkeypatch: pytest.MonkeyPatch
) -> None:
    count = ARRAY_VERIFY_CHUNK_BYTES // np.dtype(np.float32).itemsize * 3 + 17
    descriptor = study.store_array(np.arange(count, dtype=np.float32))
    checked_chunks: list[int] = []
    real_isfinite = np.isfinite

    def bounded_isfinite(value):
        checked_chunks.append(value.nbytes)
        assert value.nbytes <= ARRAY_VERIFY_CHUNK_BYTES
        return real_isfinite(value)

    def forbidden_materialization(*_args, **_kwargs):
        raise AssertionError("verify_array must not call np.array")

    monkeypatch.setattr(project_module.np, "isfinite", bounded_isfinite)
    monkeypatch.setattr(project_module.np, "array", forbidden_materialization)

    assert study.verify_array(descriptor) is None
    assert len(checked_chunks) >= 4
    assert max(checked_chunks) <= ARRAY_VERIFY_CHUNK_BYTES


def test_verify_array_rejects_descriptor_hash_and_after_check_tampering(
    study: ResearchProject, monkeypatch: pytest.MonkeyPatch
) -> None:
    descriptor = study.store_array(np.arange(64, dtype=np.uint16))
    with pytest.raises(ValueError, match="descriptor"):
        study.verify_array({**descriptor, "shape": [True]})
    with pytest.raises(ValueError, match="identity"):
        study.verify_array({**descriptor, "sha256": "../escape"})

    corrupted = study.store_array(np.arange(65, dtype=np.uint16))
    corrupted_target = study.arrays / f"{corrupted['sha256']}.npy"
    corrupted_target.write_bytes(b"tampered")
    with pytest.raises(ValueError, match="hash/size"):
        study.verify_array(corrupted)

    target = study.arrays / f"{descriptor['sha256']}.npy"
    original_finite = ResearchProject._array_is_finite_bounded

    def mutate_after_finite(array):
        finite = original_finite(array)
        with target.open("ab") as stream:
            stream.write(b"changed-after-first-hash")
        return finite

    monkeypatch.setattr(
        ResearchProject,
        "_array_is_finite_bounded",
        staticmethod(mutate_after_finite),
    )
    with pytest.raises(ValueError, match="changed"):
        study.verify_array(descriptor)


def test_verify_array_rejects_nonfinite_object_and_oversized_headers(
    study: ResearchProject, tmp_path: Path
) -> None:
    nonfinite_file = tmp_path / "nonfinite.npy"
    np.save(nonfinite_file, np.array([1.0, np.nan], dtype=np.float32), allow_pickle=False)
    nonfinite = install_npy(study, nonfinite_file, shape=[2], dtype="float32")
    with pytest.raises(ValueError, match="invalid numerical"):
        study.verify_array(nonfinite)

    object_file = tmp_path / "object.npy"
    np.save(object_file, np.array([{"unsafe": True}], dtype=object), allow_pickle=True)
    object_artifact = install_npy(study, object_file, shape=[1], dtype="object")
    with pytest.raises(ValueError, match="object|objects"):
        study.verify_array(object_artifact)

    large_header_file = tmp_path / "large-header.npy"
    structured = np.dtype([(f"field_{index:04d}", "u1") for index in range(1500)])
    np.save(large_header_file, np.zeros(1, dtype=structured), allow_pickle=False)
    assert large_header_file.stat().st_size > 16_384
    large_header = install_npy(study, large_header_file, shape=[1], dtype="uint8")
    with pytest.raises(ValueError, match="Header.*large|large.*header"):
        study.verify_array(large_header)


def test_artifact_tampering_shape_and_type_rejected(study):
    descriptor = study.store_array(np.zeros((4, 4), dtype=np.uint16))
    with pytest.raises(ValueError, match="disagrees"):
        study.load_array({**descriptor, "shape": [2, 8]})
    with pytest.raises(ValueError, match="identity"):
        study.load_array({**descriptor, "sha256": "../escape"})
    target = study.arrays / (descriptor["sha256"] + ".npy")
    target.write_bytes(b"tampered")
    with pytest.raises(ValueError, match="hash/size"):
        study.load_array(descriptor)


def test_result_review_is_exact_revision_bound_across_correction(study, tmp_path):
    _, source = register(study, tmp_path)
    first = result(study, source["id"])
    review = study.review(first["id"], first["revision_hash"], "reviewed")
    second = result(study, source["id"], first["id"])
    reopened = ResearchProject(study.root)
    assert reopened.review_state(first["id"]) == review
    assert reopened.review_state(second["id"]) is None
    assert reopened.result(first["id"])["provenance"]["threshold"] == 42
    assert second["parent_id"] == first["id"]
    with pytest.raises(ValueError, match="exact selected"):
        study.review(second["id"], first["revision_hash"], "reviewed")


def test_result_record_tampering_is_detected(study, tmp_path):
    _, source = register(study, tmp_path)
    saved = result(study, source["id"])
    changed = {**saved, "provenance": {"threshold": 999}}
    with sqlite3.connect(study.database) as connection:
        connection.execute(
            "UPDATE results SET record=? WHERE id=?", (json.dumps(changed), saved["id"])
        )
    with pytest.raises(ValueError, match="integrity"):
        study.result(saved["id"])


def test_repeated_submissions_are_idempotent_and_parameter_bound(study):
    job = study.submit("segment", {"threshold": 12}, "same-user-intent")
    assert study.submit("segment", {"threshold": 12}, "same-user-intent") == job
    with pytest.raises(ValueError, match="different parameters"):
        study.submit("segment", {"threshold": 13}, "same-user-intent")
    assert len(study.list_jobs()) == 1
    running = study.update_job(job["id"], expected_state="queued", state="running", progress=1)
    assert running["state"] == "running"
    with pytest.raises(ValueError, match="state changed"):
        study.update_job(job["id"], expected_state="queued", state="running")
    done = study.update_job(job["id"], expected_state="running", state="succeeded", progress=1.0)
    assert ResearchProject(study.root).job(job["id"]) == done
    with pytest.raises(ValueError, match="terminal"):
        study.update_job(job["id"], expected_state="succeeded", state="running")


def test_unsupported_schema_is_never_silently_upgraded(study):
    with sqlite3.connect(study.database) as connection:
        connection.execute("PRAGMA user_version=99")
    before = study.database.read_bytes()
    with pytest.raises(ValueError, match="Unsupported study schema"):
        ResearchProject(study.root)
    assert study.database.read_bytes() == before


def test_linked_database_artifact_directory_and_source_are_rejected(study, tmp_path):
    actual = tmp_path / "actual.sqlite3"
    study.database.rename(actual)
    file_link(study.database, actual)
    with pytest.raises(ValueError, match="plain file"):
        ResearchProject(study.root)
    study.database.unlink()
    actual.rename(study.database)
    old_arrays = tmp_path / "old-artifacts"
    study.arrays.rename(old_arrays)
    directory_link(study.arrays, old_arrays)
    with pytest.raises(ValueError, match="linked"):
        study.store_array(np.ones((4, 4)))
    assert not list(old_arrays.iterdir())


@pytest.mark.parametrize("value", ['{"x":1,"x":2}', '{"x":NaN}', '{"x":Infinity}'])
def test_ambiguous_or_nonfinite_json_rejected(value):
    with pytest.raises(ValueError):
        parse_json(value)


def test_exact_document_lookup_does_not_decode_unrelated_private_grants(study, monkeypatch):
    requested_id = "a" * 32
    requested = study.put_document(
        "data_export_grant", requested_id, {"plan_json": "private opaque plan"}, expected_revision=0
    )
    second = study.put_document(
        "data_export_grant", "b" * 32, {"plan_json": "second opaque plan"}, expected_revision=0
    )
    assert study.documents("data_export_grant") == [requested, second]
    malformed = '{"private_path":"/private/unrelated-study", invalid'
    with study.connection() as connection:
        connection.execute(
            "INSERT INTO documents VALUES(?,?,?,?)",
            ("data_export_grant", "c" * 32, 1, malformed),
        )
        # The same requested ID in another kind must also remain unread.
        connection.execute(
            "INSERT INTO documents VALUES(?,?,?,?)", ("sample", requested_id, 1, malformed)
        )
    decoded = []
    real_parse = project_module.parse_json

    def parse(record):
        assert record != malformed, "unrelated private document reached the JSON decoder"
        parsed = real_parse(record)
        # Opening a project connection also verifies its small metadata record.
        if isinstance(parsed, dict) and parsed.get("kind") == "data_export_grant":
            decoded.append(record)
        return parsed

    monkeypatch.setattr(project_module, "parse_json", parse)
    assert study.documents("data_export_grant", document_id=requested_id) == [requested]
    assert len(decoded) == 1
    assert study.documents("data_export_grant", document_id="d" * 32) == []
    assert len(decoded) == 1
    with pytest.raises(ValueError, match="identity"):
        study.documents("data_export_grant", document_id="' OR 1=1 --")
    assert len(decoded) == 1


def test_path_prefix_helpers_and_load_array_fortran_and_header_tamper(study, tmp_path):
    assert project_module.is_absolute_path_text(str(tmp_path / "native.tif")) is True
    assert project_module.is_absolute_path_text("/tmp/a.tif") is True
    assert project_module.is_absolute_path_text("C:\\data\\img.tif") is True
    assert project_module.is_absolute_path_text("C:/data/img.tif") is True
    assert project_module.is_absolute_path_text("C:relative\\img.tif") is False
    assert project_module.is_absolute_path_text("UNC\\\\server\\share") is False
    assert project_module.is_absolute_path_text("\\\\server\\share\\a.tif") is True
    assert project_module.is_absolute_path_text("relative/path.tif") is False

    low, high = project_module.metadata_prefix_bounds("review:")
    assert low == "review:"
    assert low <= "review:abc" < high
    assert not (low <= "review-event:abc" < high)
    assert high <= "reviews:abc"

    # Fortran-order 2D and 3D arrays roundtrip read-only with exact layout.
    f2 = np.asfortranarray(np.arange(12, dtype=np.float32).reshape(3, 4))
    d2 = study.store_array(f2)
    r2 = study.load_array(d2)
    np.testing.assert_array_equal(r2, f2)
    assert r2.flags.writeable is False

    f3 = np.asfortranarray(np.arange(24, dtype=np.uint16).reshape(2, 3, 4))
    d3 = study.store_array(f3)
    r3 = study.load_array(d3)
    np.testing.assert_array_equal(r3, f3)
    assert r3.flags.writeable is False

    # Same-size header corruption must still report hash/size mismatch.
    target = study.arrays / (d3["sha256"] + ".npy")
    raw = bytearray(target.read_bytes())
    raw[:6] = b"BADNPY"
    target.write_bytes(bytes(raw))
    with pytest.raises(ValueError, match="hash/size"):
        study.load_array(d3)


def test_load_array_preserves_mutation_and_integrity_checks(study, tmp_path, monkeypatch):
    arr = np.arange(64, dtype=np.uint16).reshape(8, 8)
    desc = study.store_array(arr)
    target = study.arrays / (desc["sha256"] + ".npy")
    original_bytes = target.read_bytes()

    # 1. In-place payload byte flip with identical size, inode, AND restored mtime_ns.
    stat_before = target.lstat()
    tampered = bytearray(original_bytes)
    tampered[-1] ^= 0x01
    with target.open("r+b") as handle:
        handle.write(tampered)
    os.utime(target, ns=(stat_before.st_atime_ns, stat_before.st_mtime_ns))
    with pytest.raises(ValueError, match="hash/size"):
        study.load_array(desc)
    target.write_bytes(original_bytes)

    # 2. Trailing extra byte / truncation must fail closed.
    target.write_bytes(original_bytes + b"\x00")
    with pytest.raises(ValueError, match="hash/size"):
        study.load_array(desc)
    target.write_bytes(original_bytes[:-1])
    with pytest.raises(ValueError, match="hash/size"):
        study.load_array(desc)
    target.write_bytes(original_bytes)

    # 3. Reject a redirected artifact even when its target has the correct bytes.
    outside = tmp_path / "outside"
    outside.mkdir()
    decoy = outside / target.name
    decoy.write_bytes(original_bytes)
    target.unlink()
    try:
        target.symlink_to(decoy)
    except OSError as exc:
        if os.name != "nt" or exc.winerror != 1314:
            raise
        # Without symlink privilege, redirect the whole artifact directory
        # through an NTFS junction to an otherwise valid copy of this artifact.
        original_dir = study.arrays.rename(tmp_path / "original-artifacts")
        assert directory_link(study.arrays, outside) == "junction"
        with pytest.raises(ValueError, match="linked"):
            study.load_array(desc)
        study.arrays.rmdir()
        original_dir.rename(study.arrays)
    else:
        with pytest.raises(ValueError, match="symbolic link"):
            study.load_array(desc)
        target.unlink()
    assert decoy.read_bytes() == original_bytes
    target.write_bytes(original_bytes)

    # 4. Mid-read replacement with a new inode carrying identical bytes must still fail.
    real_parse = project_module.ResearchProject._parse_npy_header

    def swap_mid_read(stream, file_hash, expected_size, artifact):
        result = real_parse(stream, file_hash, expected_size, artifact)
        replacement = tmp_path / "replacement.npy"
        replacement.write_bytes(original_bytes)
        if os.name == "nt":
            # The open CRT descriptor denies delete sharing. Verify that the
            # attempted swap was blocked, then exercise the live identity check.
            before = target.stat()
            with pytest.raises(PermissionError) as denied:
                os.replace(replacement, target)
            assert denied.value.winerror in (5, 32)
            assert os.path.samestat(before, target.stat())
            os.utime(target, ns=(before.st_atime_ns, before.st_mtime_ns - 5_000_000_000))
        else:
            os.replace(replacement, target)
        return result

    monkeypatch.setattr(
        project_module.ResearchProject, "_parse_npy_header", staticmethod(swap_mid_read)
    )
    with pytest.raises(RuntimeError, match="changed while it was being verified"):
        study.load_array(desc)
    monkeypatch.undo()

    # 5. Same-inode mid-read overwrite of an already-read portion with restored mtime_ns must fail.
    def overwrite_same_inode_mid_read(stream, file_hash, expected_size, artifact):
        result = real_parse(stream, file_hash, expected_size, artifact)
        stat_orig = target.lstat()
        corrupted = bytearray(original_bytes)
        corrupted[0] ^= 0xFF
        with target.open("r+b") as handle:
            handle.write(corrupted)
        os.utime(target, ns=(stat_orig.st_atime_ns, stat_orig.st_mtime_ns))
        return result

    monkeypatch.setattr(
        project_module.ResearchProject,
        "_parse_npy_header",
        staticmethod(overwrite_same_inode_mid_read),
    )
    with pytest.raises(ValueError, match="changed or contains invalid numerical values"):
        study.load_array(desc)
    monkeypatch.undo()
    target.write_bytes(original_bytes)

    # 6. Multidimensional empty arrays must roundtrip read-only without TypeError.
    for empty_shape in ((0, 4), (2, 0, 3)):
        empty = np.zeros(empty_shape, dtype=np.float32)
        empty_desc = study.store_array(empty)
        loaded_empty = study.load_array(empty_desc)
        assert loaded_empty.shape == empty_shape
        assert loaded_empty.dtype == np.float32
        assert loaded_empty.flags.writeable is False

    # 7. Class-level monkeypatch of _open_array_artifact must still be honored.
    calls = []
    real_open = project_module.ResearchProject._open_array_artifact

    def tracked_open(self, artifact):
        calls.append(artifact["sha256"])
        return real_open(self, artifact)

    monkeypatch.setattr(project_module.ResearchProject, "_open_array_artifact", tracked_open)
    np.testing.assert_array_equal(study.load_array(desc), arr)
    assert calls == [desc["sha256"]]
    monkeypatch.undo()

    # 8. Malformed NPY header triggering TokenError must report hash/size verification failure.
    token_corrupt = bytearray(original_bytes)
    header_start = 10
    token_corrupt[header_start : header_start + 5] = b"{'a':"
    token_corrupt[header_start + 5 : header_start + 7] = b" '"
    target.write_bytes(bytes(token_corrupt))
    with pytest.raises(ValueError, match="hash/size"):
        study.load_array(desc)
    target.write_bytes(original_bytes)

    # 9. Valid-hash float artifact containing NaN must still fail finiteness check.
    bad_float = np.array([1.0, float("nan")], dtype=np.float32)
    buf = io.BytesIO()
    np.save(buf, bad_float, allow_pickle=False)
    bad_bytes = buf.getvalue()
    bad_sha = hashlib.sha256(bad_bytes).hexdigest()
    (study.arrays / (bad_sha + ".npy")).write_bytes(bad_bytes)
    bad_desc = {
        "sha256": bad_sha,
        "bytes": len(bad_bytes),
        "shape": [2],
        "dtype": "float32",
    }
    with pytest.raises(ValueError, match="invalid numerical values"):
        study.load_array(bad_desc)
