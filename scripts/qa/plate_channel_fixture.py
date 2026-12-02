"""Create two small synthetic fields, a saved workflow, and independent raw-pixel oracles."""

import json
import sys
from pathlib import Path

import numpy as np
import tifffile

from loci_engine.research_project import ResearchProject
from loci_engine.workbench import Workbench


def create(directory):
    wb = Workbench(ResearchProject.create(directory / "Plate.loci-study", "Channel order"))
    fields = []
    try:
        for field, names in enumerate(
            (["Structure", "Reporter", "Other"], ["Other", "Structure", "Reporter"])
        ):
            pixels = np.zeros((3, 24, 32), np.uint16)
            structure, reporter = names.index("Structure"), names.index("Reporter")
            pixels[structure, 3:6, 4:7] = 90
            pixels[structure, 11:14, 14:18] = 100
            pixels[reporter] = np.arange(24 * 32, dtype=np.uint16).reshape(24, 32) + 5 * field
            pixels[names.index("Other"), 7:10, 24:28] = 180
            path = directory / f"Field-{field + 1}.ome.tiff"
            tifffile.imwrite(
                path,
                pixels,
                ome=True,
                photometric="minisblack",
                metadata={"axes": "CYX", "Channel": {"Name": names}},
            )
            source = wb.import_native(str(path))
            raw = tifffile.imread(path)
            means = [
                float(region.mean())
                for region in (raw[reporter, 3:6, 4:7], raw[reporter, 11:14, 14:18])
            ]
            fields.append(
                {
                    "id": source["id"],
                    "name": source["name"],
                    "sha256": source["sha256"],
                    "segmentation": structure,
                    "measurement": reporter,
                    "means": means,
                    "channels": names,
                }
            )
        nodes = [
            {"id": "source", "type": "source", "settings": {}},
            {
                "id": "segment",
                "type": "segment",
                "settings": {"method": "components", "threshold": 50},
            },
            {
                "id": "measure",
                "type": "measure",
                "settings": {"measurement_channels": [1], "gates": []},
            },
            {"id": "review", "type": "review", "settings": {}},
            {"id": "export", "type": "export", "settings": {}},
        ]
        saved = wb.execute(
            "workflow_save",
            {
                "workflow_id": "a" * 32,
                "expected_revision": 0,
                "definition": {
                    "schema": "loci.workflow/v1",
                    "name": "Plate reporter",
                    "working_bytes": 512 * 1024**2,
                    "nodes": nodes,
                    "edges": [
                        {"from": a["id"], "to": b["id"]}
                        for a, b in zip(nodes, nodes[1:], strict=False)
                    ],
                },
            },
        )["workflow"]
        return {"study": str(wb.project.root), "fields": fields, "workflow": saved}
    finally:
        wb.close()


if __name__ == "__main__":
    print(json.dumps(create(Path(sys.argv[1]).resolve())))
