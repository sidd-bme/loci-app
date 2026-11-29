"""Opt-in growth benchmark: uv run pytest -s tests/benchmark_result_browse.py."""

import hashlib
import json
import runpy
import statistics
import time
from collections import Counter
from contextlib import ExitStack
from pathlib import Path
from unittest.mock import patch

from test_research_annotation_evaluation import scene  # noqa: F401 -- pytest fixture

from loci_engine import research_rpc, research_tiled_store
from loci_engine.research_annotation_evaluation import execute_annotation_evaluation
from loci_engine.research_project import ResearchProject, canonical_json


def measure(operation):
    reads = Counter(array_loads=0, array_verifications=0, object_table_checks=0)

    def counted(name, function):
        def call(*args, **kwargs):
            reads[name] += 1
            return function(*args, **kwargs)

        return call

    def reset_worker_project():
        if research_rpc._ACTIVE is not None:
            research_rpc._ACTIVE.close()
            research_rpc._ACTIVE = None

    results = {}
    with ExitStack() as stack:
        for owner, attribute, counter in (
            (ResearchProject, "load_array", "array_loads"),
            (ResearchProject, "verify_array", "array_verifications"),
            (research_tiled_store, "_table_path", "object_table_checks"),
        ):
            stack.enter_context(
                patch.object(owner, attribute, counted(counter, getattr(owner, attribute)))
            )
        for state in ("open", "refresh"):
            samples, read_counts = [], []
            for _ in range(3):
                reset_worker_project()
                if state == "refresh":
                    operation()
                for name in reads:
                    reads[name] = 0
                started = time.perf_counter()
                snapshot = operation()
                samples.append(1000 * (time.perf_counter() - started))
                read_counts.append(dict(reads))
            assert all(counts == read_counts[0] for counts in read_counts)
            results[state] = {
                "median_ms": round(statistics.median(samples), 2),
                "samples_ms": [round(sample, 2) for sample in samples],
                "scientific_reads": read_counts[0],
                "json_bytes": len(canonical_json(snapshot).encode()),
            }
    reset_worker_project()
    return snapshot, results


def compare_snapshots(study, count, fixture):
    params = {"project": str(study)}
    legacy, legacy_evidence = measure(
        lambda: research_rpc.dispatch_research("research_snapshot", params)
    )
    catalog, catalog_evidence = measure(
        lambda: research_rpc.dispatch_research("research_navigation_snapshot", params)
    )
    assert catalog["project"]["counts"]["results"] == count
    assert catalog["project"] == legacy["project"]
    assert [row["revision_hash"] for row in catalog["results"]] == [
        row["revision_hash"] for row in legacy["results"]
    ]
    assert all(
        not any(evidence["scientific_reads"].values()) for evidence in catalog_evidence.values()
    )
    print(
        json.dumps(
            {
                "fixture": fixture,
                "rows": count,
                "verified": legacy_evidence,
                "workbench": catalog_evidence,
            }
        )
    )
    return catalog


def test_result_browse_growth(scene):  # noqa: F811
    workbench, _, parent, _, request = scene
    project = workbench.project
    agreement = project.result(execute_annotation_evaluation(workbench, request)["result"]["id"])
    previous = 3
    for count in (100, 1000):
        with project.connection() as connection:
            for index in range(previous, count):
                record = dict(agreement if index % 10 == 0 else parent, id=f"{index:032x}")
                del record["revision_hash"]
                record["revision_hash"] = hashlib.sha256(
                    canonical_json(record).encode()
                ).hexdigest()
                connection.execute(
                    "INSERT INTO results VALUES (?,?)", (record["id"], canonical_json(record))
                )
        previous = count
        compare_snapshots(project.root, count, "annotation agreements")


def test_tiled_result_browse_growth(tmp_path):
    root = Path(__file__).resolve().parents[2]
    prepare = runpy.run_path(str(root / "scripts/qa/prepare-result-history.py"))["prepare"]
    for count in (100, 1000):
        output = tmp_path / str(count)
        prepare(output, count)
        manifest = json.loads((output / "fixture.json").read_text())
        catalog = compare_snapshots(manifest["study"], count, "tiled results")
        assert [
            {"id": row["id"], "revision_hash": row["revision_hash"]} for row in catalog["results"]
        ] == manifest["results"]
        assert catalog["jobs"][0]["id"] == manifest["job_id"]
        assert catalog["jobs"][0]["state"] == "succeeded"
