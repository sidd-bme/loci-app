"""Prepare a native study and an independent pixel oracle for the paired Cells journey.

The authored pair is Reference/R1 with Comparison/C7. Comparison/R1 is an
unmatched control sharing a name with the reference. All fields are synthetic.
"""

import argparse
import csv
import hashlib
import io
import json
import subprocess
import sys
from pathlib import Path
from statistics import mean

import numpy as np
import tifffile

STUDY_TITLE = "Paired engineering control"
CHANNELS = ("Components", "Reporter")
# Field name, condition, declared replicate (None is unassigned), object means.
FIELDS = (
    ("Comparison-decoy", "Comparison", "R1", [73]),
    ("Reference-single", "Reference", "R1", [0]),
    ("Comparison-pair", "Comparison", "C7", [3, 5]),
    ("Reference-triple", "Reference", "R1", [6, 12, 18]),
    ("Reference-unassigned", "Reference", None, [91]),
)
EXTRA_FIELDS = (
    ("Reference-second", "Reference", "R2", [10]),
    ("Comparison-second", "Comparison", "C8", [8]),
    ("Reference-third", "Reference", "R3", [4]),
    ("Comparison-third", "Comparison", "C9", [20]),
    ("Reference-fourth", "Reference", "R4", [5]),
    ("Comparison-fourth", "Comparison", "C10", [2, 8]),
)


def write_field(path, levels):
    planes = np.zeros((2, 32, 32), dtype=np.uint16)
    blocks = []
    for i, level in enumerate(levels):
        # Disjoint 4 x 4 squares in scan order. Positive reporter squares
        # contain two raw intensities so the expected value is a pixel mean.
        block = (slice(6, 10), slice(3 + 8 * i, 7 + 8 * i))
        blocks.append(block)
        planes[0][block] = 1000
        planes[1][block] = level
        if level:
            planes[1][block][::2] += 1
            planes[1][block][1::2] -= 1
    tifffile.imwrite(
        path,
        planes,
        ome=True,
        photometric="minisblack",
        metadata={"axes": "CYX", "Channel": {"Name": CHANNELS}},
    )
    with tifffile.TiffFile(path) as tif:
        assert tif.series[0].axes == "CYX"
        raw = tif.asarray()
    np.testing.assert_array_equal(raw, planes, strict=True)
    values = [float(raw[1][block].mean()) for block in blocks]
    assert values == levels
    return values


def prepare(output, cli_path, *, multi_pair=False):
    output = output.resolve()
    output.mkdir(parents=True, exist_ok=False)
    study = output / f"{STUDY_TITLE}.loci-study"
    binary = [str(cli_path.resolve())] if cli_path else [sys.executable, "-m", "loci_engine.cli"]

    def cli(command, *args):
        return json.loads(
            subprocess.check_output([*binary, command, "--project", str(study), *args, "--json"])
        )

    def operation(name, request):
        return cli("execute", name, "--request", json.dumps(request))

    cli("create", "--title", STUDY_TITLE)
    fields = []
    sheet = io.StringIO()
    writer = csv.writer(sheet, lineterminator="\n")
    writer.writerow(
        ["source_id", "study", "sample", "condition", "biological_replicate", "plate", "well"]
    )
    for name, condition, replicate, levels in FIELDS + (EXTRA_FIELDS if multi_pair else ()):
        path = output / (name + ".ome.tif")
        values = write_field(path, levels)
        (source,) = [s for s in cli("import", str(path))["sources"] if s["name"] == path.name]
        with path.open("rb") as stream:
            assert hashlib.file_digest(stream, "sha256").hexdigest() == source["sha256"]
        request = {
            "source_id": source["id"],
            "selection": {"c": 0, "z": 0, "t": 0, "level": 0},
            "recipe": {
                "segmentation": {
                    "method": "components",
                    "threshold": 500,
                    "min_size": 8,
                    "polarity": "bright",
                    "exclude_border": False,
                },
                "measurement_channels": [1],
            },
        }
        job = cli(
            "submit",
            "--operation",
            "run_recipe",
            "--request",
            json.dumps(request),
            "--request-key",
            name,
            "--run",
        )
        assert job["job"]["state"] == "succeeded", job["job"]
        result = job["result"]
        assert result["source_id"] == source["id"] and result["object_count"] == len(values)
        cli(
            "review",
            "--result",
            result["id"],
            "--revision",
            result["revision_hash"],
            "--disposition",
            "reviewed",
        )
        fields.append(
            {
                "name": name,
                "condition": condition,
                "replicate": replicate,
                "source_id": source["id"],
                "source_sha256": source["sha256"],
                "result_id": result["id"],
                "revision_hash": result["revision_hash"],
                "object_means": values,
                "field_mean": mean(values),
            }
        )
        writer.writerow([source["id"], STUDY_TITLE, name, condition, replicate, "", ""])

    preview = operation("sample_sheet_preview", {"csv_text": sheet.getvalue()})
    assert preview["can_apply"], [row["issues"] for row in preview["rows"]]
    operation("sample_sheet_apply", {"preview": preview})
    catalog = operation("intensity_catalog", {"result_ids": [f["result_id"] for f in fields]})
    selections = []
    for result in catalog["results"]:
        (descriptor,) = [
            d
            for d in result["descriptors"]
            if d["channel"] == "2: Reporter" and d["statistic"] == "mean"
        ]
        selections.append(
            {
                "result_id": result["result_id"],
                "revision_hash": result["revision_hash"],
                "metric_id": descriptor["id"],
            }
        )
    table_id = operation(
        "experiment_observations_create",
        {
            "selections": selections,
            "policy": "one-revision-per-source",
            "compartment": "object",
            "declaration": {
                "channel": "Reporter",
                "acquisition_context": "Authored CYX uint16 arrays",
                "rationale": "All fields use the same raw reporter scale and component rule.",
            },
        },
    )["table_id"]
    base = {"table_id": table_id}
    page = operation("experiment_observations_get", {**base, "offset": 0, "limit": 25})
    identity_keys = ("source_id", "result_id", "revision_hash")
    expected = {
        (*[f[k] for k in identity_keys], label): value
        for f in fields
        for label, value in enumerate(f["object_means"], 1)
    }
    assert page["total"] == len(page["rows"]) == len(expected)
    for row in page["rows"]:
        key = (*[row[k] for k in identity_keys], row["label"])
        assert row["status"] == "value" and row["value"] == expected.pop(key)
    assert not expected
    plot = operation("experiment_observations_plot", base)
    assert plot["table_id"] == table_id == plot["report_hash"][:32]
    for field in fields:
        (saved,) = [i for i in plot["images"] if i["result_id"] == field["result_id"]]
        assert (saved["condition"], saved["biological_replicate"], saved["mean"]) == (
            field["condition"],
            field["replicate"],
            field["field_mean"],
        )

    oracle = {"study": str(study), **base, "report_hash": plot["report_hash"], "fields": fields}
    for side, condition, replicate in [
        ("reference", "Reference", "R1"),
        ("comparison", "Comparison", "C7"),
    ]:
        matched = [f for f in fields if (f["condition"], f["replicate"]) == (condition, replicate)]
        target = {k: matched[0][k] for k in identity_keys} | {"label": 1}
        (found,) = operation("experiment_observations_get", {**base, "find": target})["rows"]
        assert all(found[k] == v for k, v in target.items())
        assert found["value"] == matched[0]["object_means"][0]
        located = operation(
            "population_locate", {k: target[k] for k in ("result_id", "revision_hash", "label")}
        )
        assert all(located[k] == target[k] for k in ("result_id", "revision_hash", "label"))
        # The first square occupies [6:10, 3:7]; the centroid-nearest pixel
        # is the first of the four equally central pixels in row-major order.
        assert located["point_index"] == [7, 4]
        oracle.update(
            {
                f"{side}_condition": condition,
                f"{side}_replicate": replicate,
                f"{side}_mean": mean(f["field_mean"] for f in matched),
                f"{side}_field": target,
            }
        )
    oracle["difference"] = oracle["comparison_mean"] - oracle["reference_mean"]
    assert (oracle["reference_mean"], oracle["comparison_mean"], oracle["difference"]) == (6, 4, -2)
    if multi_pair:
        # Fixed declaration and hand-computed answers, independent of the comparison API.
        oracle["figure_pairs"] = [
            {
                "reference_replicate": r,
                "comparison_replicate": c,
                "reference_mean": a,
                "comparison_mean": b,
                "difference": delta,
            }
            for r, c, a, b, delta in [
                ("R1", "C7", 6, 4, -2),
                ("R2", "C8", 10, 8, -2),
                ("R3", "C9", 4, 20, 16),
                ("R4", "C10", 5, 5, 0),
            ]
        ]
    (output / "oracle.json").write_text(json.dumps(oracle, indent=2, allow_nan=False) + "\n")
    print(output / "oracle.json")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--output", required=True, type=Path, help="New directory for the study, images and oracle"
    )
    parser.add_argument(
        "--cli",
        type=Path,
        help="Packaged loci CLI (default uses this interpreter's loci_engine.cli)",
    )
    parser.add_argument(
        "--multi-pair", action="store_true", help="Add a tie, a rise and a zero change"
    )
    args = parser.parse_args()
    prepare(args.output, args.cli, multi_pair=args.multi_pair)
