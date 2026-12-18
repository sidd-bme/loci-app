"""Prepare an isolated synthetic tiled-result study for the packaged history journey."""

import argparse
import json
from pathlib import Path

import numpy as np
import tifffile

from loci_engine.research_project import ResearchProject
from loci_engine.workbench import Workbench


def prepare(output: Path, count: int) -> None:
    output.mkdir()
    project = ResearchProject.create(output / "History.loci-study", "History", schema_version=2)
    path = output / "history.ome.tif"
    image = np.full((64, 64), 10, dtype=np.uint16)
    image[8:14, 12:18] = 300
    image[36:42, 44:50] = 400
    tifffile.imwrite(
        path,
        image,
        tile=(16, 16),
        ome=True,
        metadata={"axes": "YX", "PhysicalSizeX": 0.5, "PhysicalSizeY": 0.5},
    )
    workbench = Workbench(project)
    try:
        source = workbench.import_native(str(path))
        job = project.submit("large_components_run", {"source_id": source["id"]}, "history-fixture")
        project.update_job(job["id"], expected_state="queued", state="running")
        result = workbench.execute(
            "large_components_run",
            {
                "source_id": source["id"],
                "selection": {"x": 0, "y": 0, "width": 64, "height": 64, "c": 0, "z": 0, "t": 0},
                "segmentation": {
                    "method": "components",
                    "threshold": 100,
                    "polarity": "bright",
                    "min_size": 1,
                    "exclude_border": True,
                },
            },
            job_id=job["id"],
        )["result"]
        record = project.result(result["id"])
        assert record["object_count"] == 2
        arguments = {
            key: record[key]
            for key in ("source_id", "kind", "arrays", "provenance", "object_table", "label_sha256")
        }
        rows = [{"id": record["id"], "revision_hash": record["revision_hash"]}]
        for _ in range(1, count):
            next_result = project.save_tiled_result(**arguments)
            rows.append({"id": next_result["id"], "revision_hash": next_result["revision_hash"]})
        older = rows[-100]
        project.review(older["id"], older["revision_hash"], "reviewed")
        (output / "fixture.json").write_text(
            json.dumps(
                {
                    "schema": "loci.synthetic-result-history/v1",
                    "study": str(project.root),
                    "filename": path.name,
                    "source_id": source["id"],
                    "source_sha256": source["sha256"],
                    "job_id": job["id"],
                    "results": rows,
                    "object_count": record["object_count"],
                },
                indent=2,
            )
            + "\n",
            encoding="utf-8",
        )
    finally:
        workbench.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path, help="An absent directory under an existing parent")
    parser.add_argument("--count", type=int, choices=[100, 1000, 10000], default=100)
    options = parser.parse_args()
    prepare(options.output.resolve(), options.count)
