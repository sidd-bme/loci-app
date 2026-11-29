"""Opt-in growth benchmark: pytest -s tests/benchmark_result_browse.py."""

import hashlib
import statistics
import time

from test_research_annotation_evaluation import scene  # noqa: F401 -- pytest fixture

from loci_engine.research_annotation_evaluation import execute_annotation_evaluation
from loci_engine.research_project import ResearchProject, canonical_json
from loci_engine.workbench import Workbench


def median_ms(read):
    samples = []
    for _ in range(3):
        started = time.perf_counter()
        read()
        samples.append(1000 * (time.perf_counter() - started))
    return round(statistics.median(samples), 2)


def test_result_browse_growth(scene):  # noqa: F811
    workbench, source, parent, _, request = scene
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
        assert project.summary()["counts"]["results"] == count
        timings = {
            "rows": count,
            "reopen_snapshot_ms": median_ms(
                lambda: Workbench(ResearchProject(project.root)).snapshot()
            ),
            "list_results_ms": median_ms(project.list_results),
        }
        if hasattr(project, "result_metadata_page"):  # also runnable against the baseline engine
            timings["reopen_page25_ms"] = median_ms(
                lambda: ResearchProject(project.root).result_metadata_page(
                    source_id=source["id"], limit=25
                )
            )
        print(timings)
