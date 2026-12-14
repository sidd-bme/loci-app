"""Opt-in benchmark for saved result search with disconnected sources.

Run standalone:
    PYTHONPATH=$PWD/engine/src PYTHONDONTWRITEBYTECODE=1 OMP_NUM_THREADS=1 \\
        python -B engine/tests/benchmark_result_search.py

Or via pytest:
    uv run pytest -s tests/benchmark_result_search.py

Workload:
    Creates a schema_version=2 study inside a private TemporaryDirectory
    with four synthetic 64x64 uint16 tiled OME-TIFF sources.
    Ten real results (5 v1 via run_recipe, 5 v2 via large_components_run) are
    saved through Workbench APIs, including the oldest (record #1, real v1) and
    newest (record #10,000, real v2) entries. The remaining 9,990 records
    (4,995 v1 and 4,995 v2) are bulk-replicated directly into SQLite by cloning
    those real per-source templates, sharing their immutable stored artifacts,
    assigning deterministic synthetic 32-hex IDs and synthetic UTC timestamps,
    and recomputing exact SHA-256 revision_hash seals. No private data, network
    access, GUI, or wall-time threshold assertions are used.
"""

from __future__ import annotations

import hashlib
import json
import os
import statistics
import tempfile
import time
from collections import Counter
from contextlib import ExitStack
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any
from unittest.mock import patch

import numpy as np
import tifffile

from loci_engine import research_result_search as search
from loci_engine import research_rpc, research_tiled_store
from loci_engine.research_project import ResearchProject, canonical_json
from loci_engine.research_result_context import method_label
from loci_engine.workbench import Workbench

TOTAL_RECORDS = 10_000
MAX_STORAGE_BYTES = 400 * 1024 * 1024
TIMING_SAMPLES = 3
CANCEL_CHECK_THRESHOLD = 512

SOURCE_SPECS: tuple[tuple[str, tuple[tuple[int, int, int], ...]], ...] = (
    ("PlateA_Field01.ome.tif", ((8, 12, 300), (36, 44, 420))),
    ("PlateB_Field02.ome.tif", ((6, 8, 280), (24, 30, 360), (46, 42, 480))),
    (
        "Control_R\u00e9sum\u00e9_\u03b2.ome.tif",
        ((6, 10, 260), (20, 44, 340), (38, 14, 410), (48, 46, 500)),
    ),
    ("PlateC_SparseTarget_\u03c9.ome.tif", ((26, 26, 460),)),
)


def _reset_rpc_active() -> None:
    if research_rpc._ACTIVE is not None:
        research_rpc._ACTIVE.close()
        research_rpc._ACTIVE = None


def _dir_bytes(path: Path) -> int:
    total = 0
    for entry in path.rglob("*"):
        if entry.is_file():
            total += entry.stat().st_size
    return total


def _write_synthetic_ome_tiff(path: Path, objects: tuple[tuple[int, int, int], ...]) -> bytes:
    image = np.full((64, 64), 10, dtype=np.uint16)
    for row, col, intensity in objects:
        image[row : row + 6, col : col + 6] = intensity
    tifffile.imwrite(
        path,
        image,
        tile=(16, 16),
        ome=True,
        metadata={"axes": "YX", "PhysicalSizeX": 0.5, "PhysicalSizeY": 0.5},
    )
    return path.read_bytes()


def _save_real_v1(workbench: Workbench, source_id: str) -> dict[str, Any]:
    output = workbench.execute(
        "run_recipe",
        {
            "source_id": source_id,
            "recipe": {"segmentation": {"method": "components", "threshold": 100}},
        },
    )
    return workbench.project.result(output["result"]["id"])


def _save_real_v2(workbench: Workbench, source_id: str, request_key: str) -> dict[str, Any]:
    project = workbench.project
    job = project.submit("large_components_run", {"source_id": source_id}, request_key)
    project.update_job(job["id"], expected_state="queued", state="running")
    output = workbench.execute(
        "large_components_run",
        {
            "source_id": source_id,
            "selection": {
                "x": 0,
                "y": 0,
                "width": 64,
                "height": 64,
                "c": 0,
                "z": 0,
                "t": 0,
            },
            "segmentation": {
                "method": "components",
                "threshold": 100,
                "polarity": "bright",
                "min_size": 1,
                "exclude_border": True,
            },
        },
        job_id=job["id"],
    )
    return project.result(output["result"]["id"])


def _search_request(project_id: str, **updates: Any) -> dict[str, Any]:
    return {
        "project_id": project_id,
        "source_id": None,
        "query": "",
        "visibility": "visible",
        "disposition": "all",
        "limit": search.MAX_PAGE,
        "cursor": None,
        **updates,
    }


def _zero_read_counters() -> Counter[str]:
    return Counter(
        project_init=0,
        project_documents=0,
        array_loads=0,
        array_verifications=0,
        object_table_paths=0,
        object_table_validations=0,
        object_table_rows=0,
        grid_validations=0,
    )


def _enter_no_artifact_read_guards(stack: ExitStack, reads: Counter[str]) -> None:
    def counted(counter_name: str, function: Any) -> Any:
        def wrapped(*args: Any, **kwargs: Any) -> Any:
            reads[counter_name] += 1
            return function(*args, **kwargs)

        return wrapped

    targets = (
        (ResearchProject, "__init__", "project_init"),
        (ResearchProject, "documents", "project_documents"),
        (ResearchProject, "load_array", "array_loads"),
        (ResearchProject, "verify_array", "array_verifications"),
        (research_tiled_store, "_table_path", "object_table_paths"),
        (research_tiled_store, "validate_object_table", "object_table_validations"),
        (research_tiled_store, "object_rows", "object_table_rows"),
        (research_tiled_store, "validate_grid", "grid_validations"),
    )
    for owner, attribute, counter_name in targets:
        stack.enter_context(
            patch.object(owner, attribute, counted(counter_name, getattr(owner, attribute)))
        )


def _assert_zero_reads(reads: Counter[str]) -> dict[str, int]:
    snapshot = dict(reads)
    assert not any(snapshot.values()), f"Unexpected catalog/artifact reads: {snapshot}"
    return snapshot


def _assert_page_contract(
    page: dict[str, Any],
    *,
    max_items: int,
    forbidden_substrings: tuple[str, ...],
) -> int:
    encoded = canonical_json(page)
    page_bytes = len(encoded.encode("utf-8"))
    assert len(page["items"]) <= max_items <= search.MAX_PAGE
    assert page_bytes < search.MAX_REPLY, f"Page exceeded 96 KiB limit: {page_bytes}"
    for secret in forbidden_substrings:
        assert secret not in encoded, f"Disclosed forbidden token {secret!r} in search page"
    return page_bytes


def _measure_search(
    study: Path,
    request: dict[str, Any],
    *,
    forbidden_substrings: tuple[str, ...],
    samples: int = TIMING_SAMPLES,
) -> tuple[dict[str, Any], dict[str, Any]]:
    reads = _zero_read_counters()
    durations_ms: list[float] = []
    last_page: dict[str, Any] | None = None
    last_bytes = 0
    with ExitStack() as stack:
        _enter_no_artifact_read_guards(stack, reads)
        for _ in range(samples):
            for key in reads:
                reads[key] = 0
            started = time.perf_counter()
            page = research_rpc.dispatch_research(
                "research_result_search",
                {"project": str(study), "request": request},
            )
            durations_ms.append(1000.0 * (time.perf_counter() - started))
            _assert_zero_reads(reads)
            assert research_rpc._ACTIVE is None
            last_bytes = _assert_page_contract(
                page,
                max_items=request["limit"],
                forbidden_substrings=forbidden_substrings,
            )
            last_page = page
    assert last_page is not None
    return last_page, {
        "median_ms": round(statistics.median(durations_ms), 2),
        "samples_ms": [round(value, 2) for value in durations_ms],
        "items": len(last_page["items"]),
        "has_next_cursor": last_page["next_cursor"] is not None,
        "page_bytes": last_bytes,
        "catalog_artifact_reads": _assert_zero_reads(reads),
    }


def _build_fixture(temp_root: Path) -> dict[str, Any]:
    setup_started = time.perf_counter()
    sources_dir = temp_root / "sources"
    sources_dir.mkdir(mode=0o700)
    study_root = temp_root / "SearchScale.loci-study"
    project = ResearchProject.create(study_root, "Result Search Scale Benchmark", schema_version=2)
    workbench = Workbench(project)

    sources: list[dict[str, Any]] = []
    source_paths: list[Path] = []
    source_bytes: dict[str, bytes] = {}
    real_v1_by_source: dict[str, dict[str, Any]] = {}
    real_v2_by_source: dict[str, dict[str, Any]] = {}
    inserted_records: list[dict[str, Any]] = []
    real_saved_count = 0
    v1_count = 0
    v2_count = 0

    try:
        for index, (filename, objects) in enumerate(SOURCE_SPECS):
            path = sources_dir / filename
            raw = _write_synthetic_ome_tiff(path, objects)
            source = workbench.import_native(str(path))
            sources.append(source)
            source_paths.append(path)
            source_bytes[source["id"]] = raw

            v1_record = _save_real_v1(workbench, source["id"])
            assert v1_record["schema"] == "loci.research-result/v1"
            assert len(v1_record["provenance"]["measurements"]) == len(objects)
            real_v1_by_source[source["id"]] = v1_record
            inserted_records.append(v1_record)
            real_saved_count += 1
            v1_count += 1

            v2_record = _save_real_v2(workbench, source["id"], f"bench-v2-seed-{index}")
            assert v2_record["schema"] == "loci.research-result/v2"
            assert v2_record["object_count"] == len(objects)
            real_v2_by_source[source["id"]] = v2_record
            inserted_records.append(v2_record)
            real_saved_count += 1
            v2_count += 1

        # Reserve two trailing slots for real API-saved newest records (#9,999 v1, #10,000 v2).
        bulk_target = TOTAL_RECORDS - real_saved_count - 2
        assert bulk_target == 9_990
        sparse_source = sources[3]
        dense_sources = sources[:3]
        sparse_slots = {2_500, 5_000, 7_500}
        base_time = datetime(2026, 12, 14, 0, 0, 0, tzinfo=UTC)

        bulk_rows: list[tuple[str, str]] = []
        for offset in range(bulk_target):
            record_number = len(inserted_records) + 1
            is_v2 = offset % 2 == 1
            if record_number in sparse_slots:
                source = sparse_source
            else:
                source = dense_sources[offset % len(dense_sources)]
            template = real_v2_by_source[source["id"]] if is_v2 else real_v1_by_source[source["id"]]
            cloned = {key: value for key, value in template.items() if key != "revision_hash"}
            cloned.pop("job_id", None)
            cloned["id"] = f"b114{record_number:028x}"
            cloned["parent_id"] = template["id"]
            cloned["created_at"] = (base_time + timedelta(seconds=record_number)).isoformat()
            cloned["revision_hash"] = hashlib.sha256(
                canonical_json(cloned).encode("utf-8")
            ).hexdigest()
            bulk_rows.append((cloned["id"], canonical_json(cloned)))
            inserted_records.append(cloned)
            if is_v2:
                v2_count += 1
            else:
                v1_count += 1

        with project.connection() as db:
            db.executemany("INSERT INTO results VALUES (?,?)", bulk_rows)

        # Save real v1 (#9,999) and real v2 (#10,000, newest / exact first in newest-first order).
        trailing_v1 = _save_real_v1(workbench, sources[1]["id"])
        assert trailing_v1["schema"] == "loci.research-result/v1"
        inserted_records.append(trailing_v1)
        real_saved_count += 1
        v1_count += 1

        newest_v2 = _save_real_v2(workbench, sources[0]["id"], "bench-v2-newest")
        assert newest_v2["schema"] == "loci.research-result/v2"
        inserted_records.append(newest_v2)
        real_saved_count += 1
        v2_count += 1

        oldest_v1 = inserted_records[0]
        sparse_reviewed_v2 = real_v2_by_source[sparse_source["id"]]

        # Bind real review dispositions before unlinking source disks.
        project.review(oldest_v1["id"], oldest_v1["revision_hash"], "reviewed")
        project.review(sparse_reviewed_v2["id"], sparse_reviewed_v2["revision_hash"], "reviewed")
        project.review(newest_v2["id"], newest_v2["revision_hash"], "excluded")

        assert len(inserted_records) == TOTAL_RECORDS
        assert v1_count == 5_000 and v2_count == 5_000
        assert real_saved_count == 10
        assert bulk_target == 9_990

        project_id = project.meta["project_id"]
        database_path = project.database
        oldest_v1_labels_sha256 = oldest_v1["arrays"]["labels"]["sha256"]
        oldest_v1_labels = project.load_array(oldest_v1["arrays"]["labels"]).copy()
        newest_v2_rows = research_tiled_store.object_rows(
            project, newest_v2["object_table"], offset=0, limit=50
        )
    finally:
        workbench.close()

    # Simulate an absent source disk by removing only the generated TIFF files.
    for path in source_paths:
        path.unlink()
        assert not path.exists()

    study_bytes = _dir_bytes(study_root)
    database_bytes = database_path.stat().st_size
    assert study_bytes < MAX_STORAGE_BYTES, f"Study storage exceeded 400 MiB: {study_bytes}"

    return {
        "study_root": study_root,
        "project_id": project_id,
        "sources": sources,
        "source_paths": source_paths,
        "source_bytes": source_bytes,
        "records": inserted_records,
        "oldest_v1": oldest_v1,
        "oldest_v1_labels": oldest_v1_labels,
        "oldest_v1_labels_sha256": oldest_v1_labels_sha256,
        "newest_v2": newest_v2,
        "newest_v2_rows": newest_v2_rows,
        "sparse_source": sources[3],
        "unicode_source": sources[2],
        "sparse_reviewed_v2": sparse_reviewed_v2,
        "setup_ms": round(1000.0 * (time.perf_counter() - setup_started), 2),
        "workload": {
            "total_records": TOTAL_RECORDS,
            "v1_records": v1_count,
            "v2_records": v2_count,
            "real_saved_records": real_saved_count,
            "bulk_replicated_records": bulk_target,
            "source_count": len(sources),
            "source_names": [item["name"] for item in sources],
            "artifact_sharing": (
                "9,990 bulk-replicated records share immutable v1 array / v2 tiled-grid & "
                "object-table artifacts from their matching per-source real saved templates"
            ),
            "synthetic_ids": (
                "Deterministic 32-hex IDs b114<28-hex-index> with recomputed SHA-256 "
                "revision_hash seals for bulk-replicated rows; real UUID hex IDs for the "
                "10 Workbench-saved fixtures"
            ),
            "study_bytes": study_bytes,
            "database_bytes": database_bytes,
            "storage_limit_bytes": MAX_STORAGE_BYTES,
        },
    }


def _verify_source_disk_absent(study_root: Path, source_id: str) -> None:
    _reset_rpc_active()
    try:
        try:
            research_rpc.dispatch_research(
                "research_execute",
                {
                    "project": str(study_root),
                    "operation": "verify_source",
                    "request": {"source_id": source_id},
                },
            )
        except (FileNotFoundError, ValueError):
            return
        raise AssertionError("verify_source unexpectedly succeeded while source disk is absent")
    finally:
        _reset_rpc_active()


def _verify_limits_rejected(study_root: Path, project_id: str) -> dict[str, Any]:
    rejected: dict[str, str] = {}
    for label, bad_limit in (("limit_51", 51), ("limit_0", 0)):
        try:
            research_rpc.dispatch_research(
                "research_result_search",
                {
                    "project": str(study_root),
                    "request": _search_request(project_id, limit=bad_limit),
                },
            )
        except ValueError as exc:
            rejected[label] = str(exc)
        else:
            raise AssertionError(f"Expected ValueError for {label}")
    assert research_rpc._ACTIVE is None
    return {
        "max_page_rows": search.MAX_PAGE,
        "max_reply_bytes": search.MAX_REPLY,
        "rejected_requests": rejected,
    }


def _verify_complete_pagination(
    fixture: dict[str, Any], forbidden_substrings: tuple[str, ...]
) -> dict[str, Any]:
    study_root: Path = fixture["study_root"]
    project_id: str = fixture["project_id"]
    records: list[dict[str, Any]] = fixture["records"]
    oldest_v1: dict[str, Any] = fixture["oldest_v1"]
    newest_v2: dict[str, Any] = fixture["newest_v2"]

    reads = _zero_read_counters()
    page_durations_ms: list[float] = []
    page_sizes_bytes: list[int] = []
    collected: list[dict[str, Any]] = []
    window: str | None = None
    cursor: dict[str, Any] | None = None
    pages = 0

    total_started = time.perf_counter()
    with ExitStack() as stack:
        _enter_no_artifact_read_guards(stack, reads)
        while True:
            request = _search_request(project_id, cursor=cursor)
            started = time.perf_counter()
            page = research_rpc.dispatch_research(
                "research_result_search",
                {"project": str(study_root), "request": request},
            )
            page_durations_ms.append(1000.0 * (time.perf_counter() - started))
            assert research_rpc._ACTIVE is None
            page_bytes = _assert_page_contract(
                page,
                max_items=search.MAX_PAGE,
                forbidden_substrings=forbidden_substrings,
            )
            page_sizes_bytes.append(page_bytes)
            assert page["workspace_revision"] == 0
            if window is None:
                window = page["window"]
            else:
                assert page["window"] == window
            pages += 1
            collected.extend(page["items"])
            next_cursor = page["next_cursor"]
            if next_cursor is None:
                break
            assert len(page["items"]) == search.MAX_PAGE
            assert next_cursor["before"] == page["items"][-1]["id"]
            assert next_cursor["window"] == window
            cursor = next_cursor
    total_ms = 1000.0 * (time.perf_counter() - total_started)
    read_counts = _assert_zero_reads(reads)

    expected_pairs = [(row["id"], row["revision_hash"]) for row in reversed(records)]
    actual_pairs = [(item["id"], item["revision_hash"]) for item in collected]
    assert pages == TOTAL_RECORDS // search.MAX_PAGE == 200
    assert len(collected) == TOTAL_RECORDS
    assert len({item["id"] for item in collected}) == TOTAL_RECORDS
    assert actual_pairs == expected_pairs

    first_hit = collected[0]
    last_hit = collected[-1]
    assert first_hit == {
        "id": newest_v2["id"],
        "revision_hash": newest_v2["revision_hash"],
        "source_id": newest_v2["source_id"],
        "source_sha256": newest_v2["source_sha256"],
        "parent_id": newest_v2["parent_id"],
        "created_at": newest_v2["created_at"],
        "kind": newest_v2["kind"],
        "method_label": method_label(newest_v2),
        "disposition": "excluded",
    }
    assert last_hit == {
        "id": oldest_v1["id"],
        "revision_hash": oldest_v1["revision_hash"],
        "source_id": oldest_v1["source_id"],
        "source_sha256": oldest_v1["source_sha256"],
        "parent_id": oldest_v1["parent_id"],
        "created_at": oldest_v1["created_at"],
        "kind": oldest_v1["kind"],
        "method_label": method_label(oldest_v1),
        "disposition": "reviewed",
    }

    sorted_durations = sorted(page_durations_ms)
    p95_index = min(len(sorted_durations) - 1, int(0.95 * len(sorted_durations)))
    return {
        "pages": pages,
        "total_items": len(collected),
        "total_ms": round(total_ms, 2),
        "page_median_ms": round(statistics.median(page_durations_ms), 2),
        "page_p95_ms": round(sorted_durations[p95_index], 2),
        "page_max_ms": round(max(page_durations_ms), 2),
        "min_page_bytes": min(page_sizes_bytes),
        "max_page_bytes": max(page_sizes_bytes),
        "all_pages_under_96kib": max(page_sizes_bytes) < search.MAX_REPLY,
        "exact_first_id": first_hit["id"],
        "exact_first_schema": newest_v2["schema"],
        "exact_first_disposition": first_hit["disposition"],
        "exact_last_id": last_hit["id"],
        "exact_last_schema": oldest_v1["schema"],
        "exact_last_disposition": last_hit["disposition"],
        "catalog_artifact_reads": read_counts,
    }


def _verify_sparse_lookups(
    fixture: dict[str, Any], forbidden_substrings: tuple[str, ...]
) -> dict[str, Any]:
    study_root: Path = fixture["study_root"]
    project_id: str = fixture["project_id"]
    records: list[dict[str, Any]] = fixture["records"]
    oldest_v1: dict[str, Any] = fixture["oldest_v1"]
    sparse_source: dict[str, Any] = fixture["sparse_source"]
    unicode_source: dict[str, Any] = fixture["unicode_source"]
    sparse_reviewed_v2: dict[str, Any] = fixture["sparse_reviewed_v2"]

    first_page, first_page_timing = _measure_search(
        study_root,
        _search_request(project_id),
        forbidden_substrings=forbidden_substrings,
    )
    assert first_page["items"][0]["id"] == fixture["newest_v2"]["id"]

    sparse_source_page, sparse_source_timing = _measure_search(
        study_root,
        _search_request(project_id, source_id=sparse_source["id"]),
        forbidden_substrings=forbidden_substrings,
    )
    expected_sparse_ids = [
        row["id"] for row in reversed(records) if row["source_id"] == sparse_source["id"]
    ]
    assert len(expected_sparse_ids) == 5
    assert [item["id"] for item in sparse_source_page["items"]] == expected_sparse_ids
    assert sparse_source_page["next_cursor"] is None

    unicode_page, unicode_timing = _measure_search(
        study_root,
        _search_request(project_id, query="RE\u0301SUME\u0301 \u0392"),
        forbidden_substrings=forbidden_substrings,
    )
    expected_unicode_top50 = [
        row["id"] for row in reversed(records) if row["source_id"] == unicode_source["id"]
    ][: search.MAX_PAGE]
    assert [item["id"] for item in unicode_page["items"]] == expected_unicode_top50
    assert unicode_page["next_cursor"] is not None

    sparse_disposition_page, sparse_disposition_timing = _measure_search(
        study_root,
        _search_request(project_id, query="SPARSETARGET \u03a9", disposition="reviewed"),
        forbidden_substrings=forbidden_substrings,
    )
    assert [item["id"] for item in sparse_disposition_page["items"]] == [sparse_reviewed_v2["id"]]
    assert sparse_disposition_page["items"][0]["disposition"] == "reviewed"
    assert sparse_disposition_page["next_cursor"] is None

    oldest_prefix_page, oldest_prefix_timing = _measure_search(
        study_root,
        _search_request(project_id, query=oldest_v1["revision_hash"][:16]),
        forbidden_substrings=forbidden_substrings,
    )
    assert [item["id"] for item in oldest_prefix_page["items"]] == [oldest_v1["id"]]
    assert oldest_prefix_page["items"][0]["revision_hash"] == oldest_v1["revision_hash"]
    assert oldest_prefix_page["items"][0]["disposition"] == "reviewed"

    miss_page, miss_timing = _measure_search(
        study_root,
        _search_request(project_id, query="nonexistent-benchmark-miss-token"),
        forbidden_substrings=forbidden_substrings,
    )
    assert miss_page["items"] == []
    assert miss_page["next_cursor"] is None

    return {
        "first_page_50": first_page_timing,
        "sparse_source_5_of_10000": sparse_source_timing,
        "unicode_nfkc_top_50": unicode_timing,
        "sparse_unicode_reviewed_1_of_10000": sparse_disposition_timing,
        "oldest_revision_hash_prefix_1_of_10000": oldest_prefix_timing,
        "full_scan_miss_0_of_10000": miss_timing,
    }


def _verify_cancellation_inside_long_query(
    fixture: dict[str, Any], temp_root: Path, forbidden_substrings: tuple[str, ...]
) -> dict[str, Any]:
    study_root: Path = fixture["study_root"]
    project_id: str = fixture["project_id"]
    marker_dir = temp_root / "search-cancel-lease"
    marker_dir.mkdir(mode=0o700)

    reads = _zero_read_counters()
    check_calls = 0
    rows_decoded = 0
    real_cancellation_check = search.cancellation_check
    real_decode_result = ResearchProject._decode_result

    def counting_decode(result_id: str, encoded: str) -> dict[str, Any]:
        nonlocal rows_decoded
        rows_decoded += 1
        return real_decode_result(result_id, encoded)

    def deterministic_cancel_check(marker: str) -> Any:
        real_check = real_cancellation_check(marker)

        def wrapped_check() -> None:
            nonlocal check_calls
            check_calls += 1
            if check_calls == CANCEL_CHECK_THRESHOLD and marker_dir.is_dir():
                marker_dir.rmdir()
            real_check()

        return wrapped_check

    started = time.perf_counter()
    with ExitStack() as stack:
        _enter_no_artifact_read_guards(stack, reads)
        stack.enter_context(
            patch.object(search, "cancellation_check", side_effect=deterministic_cancel_check)
        )
        stack.enter_context(
            patch.object(ResearchProject, "_decode_result", staticmethod(counting_decode))
        )
        try:
            research_rpc.dispatch_research(
                "research_result_search",
                {
                    "project": str(study_root),
                    "request": _search_request(project_id, query="nonexistent-cancel-probe-token"),
                    "_cancel_marker": str(marker_dir),
                },
            )
        except InterruptedError as exc:
            error_message = str(exc)
        else:
            raise AssertionError("Long result search did not cancel when lease directory vanished")
    cancel_ms = 1000.0 * (time.perf_counter() - started)

    assert not marker_dir.exists()
    assert research_rpc._ACTIVE is None
    assert check_calls == CANCEL_CHECK_THRESHOLD
    assert search.READ_ROWS < rows_decoded < 1_000, (
        f"Expected cancellation mid-scan ({search.READ_ROWS}..1000 rows), got {rows_decoded}"
    )
    read_counts = _assert_zero_reads(reads)

    # Confirm the study remains immediately searchable with no stuck lock after cancellation.
    followup, followup_timing = _measure_search(
        study_root,
        _search_request(project_id, limit=1),
        forbidden_substrings=forbidden_substrings,
        samples=1,
    )
    assert followup["items"][0]["id"] == fixture["newest_v2"]["id"]

    return {
        "cancel_trigger": (
            f"Removed real _cancel_marker lease directory on check #{CANCEL_CHECK_THRESHOLD} "
            "during a 10,000-row miss scan"
        ),
        "error": error_message,
        "check_calls": check_calls,
        "rows_decoded_before_cancel": rows_decoded,
        "cancel_elapsed_ms": round(cancel_ms, 2),
        "followup_page_1_ms": followup_timing["median_ms"],
        "catalog_artifact_reads": read_counts,
    }


def _verify_relink_and_cold_reopen(
    fixture: dict[str, Any], temp_root: Path, forbidden_substrings: tuple[str, ...]
) -> dict[str, Any]:
    study_root: Path = fixture["study_root"]
    project_id: str = fixture["project_id"]
    source0: dict[str, Any] = fixture["sources"][0]
    oldest_v1: dict[str, Any] = fixture["oldest_v1"]
    newest_v2: dict[str, Any] = fixture["newest_v2"]

    relink_dir = temp_root / "relinked"
    relink_dir.mkdir(mode=0o700)

    # Wrong-bytes decoy must fail closed.
    decoy_path = relink_dir / "wrong_bytes.ome.tif"
    decoy_path.write_bytes(b"not-the-original-ome-tiff-bytes")
    _reset_rpc_active()
    try:
        research_rpc.dispatch_research(
            "research_relink",
            {
                "project": str(study_root),
                "source_id": source0["id"],
                "candidate": str(decoy_path),
            },
        )
    except ValueError as exc:
        wrong_bytes_rejection = str(exc)
    else:
        raise AssertionError("research_relink unexpectedly accepted wrong bytes")
    finally:
        _reset_rpc_active()

    # Write exact original bytes at a new location and relink.
    exact_path = relink_dir / source0["name"]
    exact_path.write_bytes(fixture["source_bytes"][source0["id"]])
    relink_started = time.perf_counter()
    relinked = research_rpc.dispatch_research(
        "research_relink",
        {
            "project": str(study_root),
            "source_id": source0["id"],
            "candidate": str(exact_path),
        },
    )
    relink_ms = 1000.0 * (time.perf_counter() - relink_started)
    assert relinked["id"] == source0["id"]
    assert relinked["sha256"] == source0["sha256"]
    assert relinked.get("relinked_at")

    # Force cold reopen of the 10,000-record study and verify source + real saved v1 and v2 results.
    _reset_rpc_active()
    reopen_started = time.perf_counter()
    verified_source = research_rpc.dispatch_research(
        "research_execute",
        {
            "project": str(study_root),
            "operation": "verify_source",
            "request": {"source_id": source0["id"]},
        },
    )
    assert verified_source == {
        "source_id": source0["id"],
        "source_sha256": source0["sha256"],
    }

    reopened_v1 = research_rpc.dispatch_research(
        "research_execute",
        {
            "project": str(study_root),
            "operation": "result",
            "request": {"result_id": oldest_v1["id"], "offset": 0, "limit": 50},
        },
    )
    assert reopened_v1["result"]["revision_hash"] == oldest_v1["revision_hash"]
    assert reopened_v1["result"]["review"]["disposition"] == "reviewed"
    assert reopened_v1["total_rows"] == len(oldest_v1["provenance"]["measurements"])
    assert reopened_v1["measurements"] == oldest_v1["provenance"]["measurements"]

    v1_view = research_rpc.dispatch_research(
        "research_execute",
        {
            "project": str(study_root),
            "operation": "result_view",
            "request": {"result_id": oldest_v1["id"]},
        },
    )
    assert v1_view["result_id"] == oldest_v1["id"]
    assert v1_view["revision_hash"] == oldest_v1["revision_hash"]
    assert v1_view["shape"] == [64, 64]

    reopened_v2 = research_rpc.dispatch_research(
        "research_execute",
        {
            "project": str(study_root),
            "operation": "result",
            "request": {"result_id": newest_v2["id"], "offset": 0, "limit": 50},
        },
    )
    assert reopened_v2["result"]["revision_hash"] == newest_v2["revision_hash"]
    assert reopened_v2["result"]["review"]["disposition"] == "excluded"
    assert reopened_v2["total_rows"] == newest_v2["object_count"] == 2
    assert reopened_v2["measurements"] == fixture["newest_v2_rows"]

    v2_view = research_rpc.dispatch_research(
        "research_execute",
        {
            "project": str(study_root),
            "operation": "large_result_view",
            "request": {
                "result_id": newest_v2["id"],
                "revision_hash": newest_v2["revision_hash"],
                "region": {"x": 0, "y": 0, "width": 64, "height": 64},
                "max_edge": 64,
                "labels": True,
            },
        },
    )
    assert v2_view["result_id"] == newest_v2["id"]
    assert v2_view["revision_hash"] == newest_v2["revision_hash"]
    assert v2_view["shape"] == [64, 64]

    active = research_rpc._ACTIVE
    assert active is not None
    reopened_v1_labels = active.project.load_array(oldest_v1["arrays"]["labels"])
    assert np.array_equal(reopened_v1_labels, fixture["oldest_v1_labels"])
    assert oldest_v1["arrays"]["labels"]["sha256"] == fixture["oldest_v1_labels_sha256"]
    v2_label_hash = research_tiled_store.label_value_hash(
        active.project, newest_v2["arrays"]["labels"]
    )
    assert v2_label_hash == newest_v2["label_sha256"]
    reopen_ms = 1000.0 * (time.perf_counter() - reopen_started)
    _reset_rpc_active()

    post_relink_page, post_relink_timing = _measure_search(
        study_root,
        _search_request(project_id, source_id=source0["id"], limit=5),
        forbidden_substrings=forbidden_substrings,
        samples=1,
    )
    assert post_relink_page["items"][0]["id"] == newest_v2["id"]

    return {
        "wrong_bytes_rejected": wrong_bytes_rejection,
        "relinked_source_id": source0["id"],
        "relink_ms": round(relink_ms, 2),
        "cold_reopen_verify_v1_v2_ms": round(reopen_ms, 2),
        "reopened_v1_id": oldest_v1["id"],
        "reopened_v1_rows": reopened_v1["total_rows"],
        "reopened_v1_labels_verified": True,
        "reopened_v2_id": newest_v2["id"],
        "reopened_v2_objects": reopened_v2["total_rows"],
        "reopened_v2_label_sha256_verified": True,
        "post_relink_search_ms": post_relink_timing["median_ms"],
    }


def run_benchmark() -> dict[str, Any]:
    if not __debug__:
        raise RuntimeError("Run the benchmark with assertions enabled")
    _reset_rpc_active()
    with tempfile.TemporaryDirectory(prefix="loci-bench-result-search-") as raw_temp_dir:
        temp_root = Path(raw_temp_dir).resolve(strict=True)
        if os.name == "posix":
            assert temp_root.stat().st_mode & 0o777 == 0o700
        try:
            fixture = _build_fixture(temp_root)
            forbidden = (
                "measurements",
                "arrays",
                str(temp_root),
                raw_temp_dir,
            )

            _verify_source_disk_absent(fixture["study_root"], fixture["sources"][0]["id"])
            limits = _verify_limits_rejected(fixture["study_root"], fixture["project_id"])
            pagination = _verify_complete_pagination(fixture, forbidden)
            sparse = _verify_sparse_lookups(fixture, forbidden)
            cancellation = _verify_cancellation_inside_long_query(fixture, temp_root, forbidden)
            relink_reopen = _verify_relink_and_cold_reopen(fixture, temp_root, forbidden)

            return {
                "schema": "loci.benchmark-result-search/v1",
                "workload": fixture["workload"],
                "setup_ms": fixture["setup_ms"],
                "source_disk_absent_during_search": True,
                "limits": limits,
                "complete_pagination": pagination,
                "queries": sparse,
                "cancellation": cancellation,
                "relink_and_cold_reopen": relink_reopen,
            }
        finally:
            _reset_rpc_active()


def test_result_search_scale_benchmark() -> None:
    report = run_benchmark()
    print(json.dumps(report, indent=2, sort_keys=False))


if __name__ == "__main__":
    print(json.dumps(run_benchmark(), indent=2, sort_keys=False))
