"""Read-only Trackastra comparisons on the same native grids as saved measurements."""

import hashlib
import os
from pathlib import Path

import numpy as np
import pytest
import test_research_temporal as temporal
import tifffile

from loci_engine import trackastra_native as native
from loci_engine.research_labels_import import ALIGNMENT, create_import_grant, import_labels
from loci_engine.research_project import canonical_json
from loci_engine.research_temporal import PAGE_BYTES
from loci_engine.trackastra import compare_trackastra


@pytest.fixture
def scene(tmp_path):
    yield from temporal.observations.__wrapped__(tmp_path)


def _track(w, frames, **overrides):
    result = w.execute("track_results", {**temporal.request(frames), **overrides})["result"]
    return result["id"], result["revision_hash"]


def _edit(w, record, operation):
    bound = {"result_id": record["id"], "revision_hash": record["revision_hash"]}
    digest = w.execute("correction_info", bound)["label_sha256"]
    result = w.execute(
        "correct_result",
        {**bound, "operations": [{**operation, "expected_input_sha256": digest}]},
    )["result"]
    return w.project.result(result["id"])


def _import_mask(w, frame, path, labels):
    tifffile.imwrite(path, labels, metadata={"axes": "YX"})
    source, digest = frame["source_id"], frame["source_sha256"]
    selection = frame["provenance"]["selection"]
    grant = create_import_grant(
        w, str(path), source, digest, {k: selection[k] for k in ("t", "c", "z", "level")}
    )
    return import_labels(
        w,
        {
            "source_id": source,
            "source_sha256": digest,
            "grant_id": grant["grant_id"],
            "alignment": ALIGNMENT,
        },
    )["result"]


@pytest.fixture
def edited(scene):
    w, file, frames = scene
    first = frames[0]
    labels = w.project.load_array(first["arrays"]["labels"]).copy()
    labels[labels == 1] = 4_000_000_000
    root = _import_mask(w, first, file.parent / "sparse-labels.tif", labels)
    painted = _edit(
        w,
        root,
        {
            "op": "brush",
            "mode": "paint",
            "plane": "XY",
            "index": 0,
            "points": [{"u": 9, "v": 6}],
            "radius": 0.1,
            "label": 4_000_000_000,
        },
    )
    frames[0] = _edit(w, painted, {"op": "delete", "label": 2})
    frames[1] = _edit(w, frames[1], {"op": "delete", "label": 2})
    return w, frames, root, painted


def _snapshot(root):
    return {p: hashlib.sha256(p.read_bytes()).hexdigest() for p in root.rglob("*") if p.is_file()}


def test_corrected_recipe_and_import_replayed_with_exact_authorized_ancestry(edited, monkeypatch):
    w, frames, root, painted = edited
    identity = _track(w, frames)
    w.project.review(*identity, "reviewed", reason="Private notes must stay local")
    pins = {identity[0]: identity[1]}
    pins.update({f["id"]: f["revision_hash"] for f in (*frames, root, painted)})
    parent = w.project.result(frames[1]["parent_id"])
    pins[parent["id"]] = parent["revision_hash"]
    before = _snapshot(w.project.root.parent)

    def predict(archive, images, masks, rows, check):
        assert archive == b"fixture"
        assert images[0][6, 9] == 0
        assert masks[0][6, 9] == 4_000_000_000
        assert [len(r) for r in rows] == [1, 1, 2]
        assert rows[0][0]["voxel_count"] == 17
        assert rows[0][0]["intensity"]["1: Reporter"]["sum"] == 1600
        return [(0, 0, 0, 0.9, True), (1, 0, 0, 0.8, True)], {}

    monkeypatch.setattr(native, "predict", predict)
    page = compare_trackastra(w, *identity, b"fixture", authorized_revisions=pins)
    assert page["schema"] == "loci.trackastra-comparison/v1"
    assert page["baseline"]["review"] == "reviewed"
    assert page["summary"]["corrected_frames"] == 2
    assert page["summary"]["objects"] == 4
    assert page["summary"]["same_link"] == page["total"] == 2
    assert [f["corrections"] for f in page["frames"]] == [2, 1, 0]
    assert page["frames"][0]["labels_sha256"] == frames[0]["arrays"]["labels"]["sha256"]
    first = page["rows"][0]
    assert first["source_label"] == "4000000000" and first["model_target"] == "1"
    assert first["centroid_yx_px"] == [110 / 17, 113 / 17]
    assert first["source_frame_id"] == frames[0]["id"]
    assert first["model_centroid_yx_px"] == first["loci_centroid_yx_px"] == [6.5, 7.5]
    access = page["access"]
    assert {r["result_id"]: r["revision_hash"] for r in access["results"]} == pins
    assert access["channels"] == [0] and access["source_sha256"] == parent["source_sha256"]
    assert {r["selection"]["t"] for r in access["results"]} == {0, 1, 2}
    assert page["generation"]["model_id"] == "trackastra-general-2d"
    assert (
        page["generation"]["access_sha256"]
        == hashlib.sha256(canonical_json(access).encode()).hexdigest()
    )
    assert not any(
        text in canonical_json(page)
        for text in (
            "Private notes",
            "Reporter",
            "Acquisition log",
            "sparse-labels.tif",
            str(w.project.root),
        )
    )
    assert before == _snapshot(w.project.root.parent)


def test_rows_sort_once_by_priority_and_paginate_without_losing_nulls(scene, monkeypatch):
    w, _, frames = scene
    identity = _track(w, frames)
    proposals = [
        (0, 0, 0, 0.99, True),
        (0, 1, 1, 0.96, True),
        (0, 0, 1, 0.61, False),
        (1, 0, 1, 0.95, True),
        (1, 0, 0, 0.92, False),
    ]
    monkeypatch.setattr(native, "predict", lambda *_: (proposals, {}))
    first = compare_trackastra(w, *identity, b"", limit=1)
    rest = compare_trackastra(w, *identity, b"", offset=first["next_offset"], limit=100)
    assert (
        first["summary"]
        == rest["summary"]
        == {
            "frames": 3,
            "objects": 6,
            "corrected_frames": 0,
            "same_link": 2,
            "different_link": 1,
            "both_unlinked": 0,
            "loci_only": 1,
            "model_only": 0,
            "disagreements": 2,
            "competing_links": 2,
            "outside_loci_limits": 1,
            "loci_uncertain": 0,
        }
    )
    assert first["preview_sha256"] == rest["preview_sha256"]
    assert first["generation"] == rest["generation"] and rest["next_offset"] is None
    rows = first["rows"] + rest["rows"]
    assert (
        first["generation"]["rows_sha256"]
        == hashlib.sha256(canonical_json(rows).encode()).hexdigest()
    )
    assert [r["ordinal"] for r in rows] == [0, 1, 2, 3]
    assert [r["state"] for r in rows] == ["different_link", "loci_only", "same_link", "same_link"]
    assert (rows[0]["source_ordinal"], rows[0]["target_ordinal"]) == (1, 2)
    assert rows[0]["model_outside_loci_limits"] is True
    assert rows[0]["competing_model_links"] == [
        {
            "target_label": "1",
            "centroid_yx_px": [6.5, 8.5],
            "distance_um": 0.5,
            "outside_loci_limits": False,
            "score": 0.92,
        }
    ]
    assert rows[1]["model_score"] is rows[1]["model_centroid_yx_px"] is None
    assert rows[1]["model_outside_loci_limits"] is None
    assert rows[2]["competing_model_links"][0]["outside_loci_limits"] is True
    assert compare_trackastra(w, *identity, b"", offset=4)["rows"] == []
    w.project.review(*identity, "pending")
    assert compare_trackastra(w, *identity, b"")["preview_sha256"] != first["preview_sha256"]


def test_byte_bound_splits_a_page_without_losing_alternatives(scene, monkeypatch):
    w, file, frames = scene
    for t in (0, 1):
        labels = np.zeros((32, 36), np.uint32)
        labels[1:31:3, 1 + t : 31 + t : 3] = np.arange(1, 101).reshape(10, 10)
        frames[t] = _import_mask(w, frames[t], file.parent / f"masks-{t}.tif", labels)
    identity = _track(w, frames[:2], max_distance=0.1)
    proposals = [(0, i, i, 0.85, True) for i in range(99)]
    proposals.extend((0, i, i + 1, 0.75, False) for i in range(99))
    monkeypatch.setattr(native, "predict", lambda *_: (proposals, {}))
    first = compare_trackastra(w, *identity, b"", limit=100)
    assert 0 < first["next_offset"] == len(first["rows"]) < first["total"] == 100
    last = compare_trackastra(w, *identity, b"", offset=first["next_offset"], limit=100)
    assert last["next_offset"] is None
    assert all(len(canonical_json(page).encode()) <= PAGE_BYTES for page in (first, last))
    rows = first["rows"] + last["rows"]
    assert [row["ordinal"] for row in rows] == list(range(100))
    assert all(row["state"] == "model_only" for row in rows[:-1])
    assert sum(len(row["competing_model_links"]) for row in rows) == 99
    assert first["summary"]["outside_loci_limits"] == 99
    assert rows[-1]["state"] == "both_unlinked"
    assert rows[-1]["loci_uncertain"] is rows[-1]["model_distance_um"] is None


def test_eligibility_and_ancestor_authorization_precede_pixel_reads(edited, monkeypatch):
    w, frames, root, painted = edited
    identity = _track(w, frames)
    monkeypatch.setattr(w, "load_scalar", lambda *_a, **_k: pytest.fail("read source pixels"))
    monkeypatch.setattr(w.project, "load_array", lambda *_: pytest.fail("read mask"))
    pins = {identity[0]: identity[1], frames[0]["id"]: frames[0]["revision_hash"]}
    for record in (painted, root):
        with pytest.raises(PermissionError, match="outside the grant"):
            compare_trackastra(w, *identity, b"", authorized_revisions=pins)
        pins[record["id"]] = record["revision_hash"]
    pins[root["id"]] = "e" * 64
    with pytest.raises(PermissionError, match="outside the grant"):
        compare_trackastra(w, *identity, b"", authorized_revisions=pins)
    w.project.review(root["id"], root["revision_hash"], "excluded")
    with pytest.raises(ValueError, match="excluded"):
        compare_trackastra(w, *identity, b"")


@pytest.mark.parametrize("change", ["ledger", "context", "parent"])
def test_rehashed_forged_mask_correction_fails_before_inference(edited, monkeypatch, change):
    w, frames, _, _ = edited
    record = frames[0]
    p = record["provenance"]
    if change == "ledger":
        p["correction"]["operations"][0]["changed_voxels"] += 1
    elif change == "context":
        p["external_labels"]["labels_sha256"] = "a" * 64
    else:
        p["correction"]["parent_revision_hash"] = "a" * 64
    frames[0] = w.project.save_result(
        source_id=record["source_id"],
        kind=record["kind"],
        arrays={k: w.project.load_array(v) for k, v in record["arrays"].items()},
        parent_id=record["parent_id"],
        provenance=p,
    )
    monkeypatch.setattr(native, "predict", lambda *_: pytest.fail("ran on a forged mask"))
    with pytest.raises(ValueError, match="audit|grid and source|exact saved"):
        compare_trackastra(w, *_track(w, frames), b"")


def test_ancestor_review_change_and_cancellation_block_delivery(edited, monkeypatch):
    w, frames, root, _ = edited
    identity = _track(w, frames)
    with pytest.raises(InterruptedError):
        compare_trackastra(w, *identity, b"", check=lambda: True)
    cancelled = False

    def predict(*_):
        nonlocal cancelled
        cancelled = True
        w.project.review(root["id"], root["revision_hash"], "reviewed")
        return [], {}

    monkeypatch.setattr(native, "predict", predict)
    with pytest.raises(InterruptedError):
        compare_trackastra(w, *identity, b"", check=lambda: cancelled)
    with pytest.raises(ValueError, match="review changed"):
        compare_trackastra(w, *identity, b"")


def test_invalid_pages_refused_before_study_access():
    for offset, limit in [(-1, 5), (True, 1), (0, 0), (0, 101), (0, False), (1.0, 5)]:
        with pytest.raises(ValueError, match="integer"):
            compare_trackastra(None, "", "", b"", offset=offset, limit=limit)


def test_corrupt_managed_bytes_refused_before_parsing(monkeypatch):
    monkeypatch.setattr(native, "ARCHIVE_SIZE", 3)
    monkeypatch.setattr(native, "ZipFile", lambda *_: pytest.fail("parsed unverified bytes"))
    for invalid in (b"", b"bad", b"long"):
        with pytest.raises(ValueError, match="fingerprint"):
            native.predict(invalid, [], [], [])


def test_pinned_archive_bytes_and_path_agree_on_corrected_masks(edited):
    if not os.environ.get("LOCI_TRACKASTRA_WEIGHTS"):
        pytest.skip("Supply an explicit local Trackastra general_2d ZIP for CPU inference.")
    archive = Path(os.environ["LOCI_TRACKASTRA_WEIGHTS"])
    w, frames, _, _ = edited
    identity = _track(w, frames)
    before = _snapshot(w.project.root.parent)
    page = compare_trackastra(w, *identity, archive)
    assert page == compare_trackastra(w, *identity, native.verified_archive(archive))
    assert page["model"]["archive_sha256"] == native.MODEL["archive_sha256"]
    assert page["model"]["id"] == "trackastra-general-2d"
    assert page["summary"]["same_link"] == 2
    assert len(canonical_json(page).encode()) <= PAGE_BYTES
    assert before == _snapshot(w.project.root.parent)
