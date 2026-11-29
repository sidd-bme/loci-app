"""Two-field BBBC034 engineering oracle, from Allen Institute CC BY 4.0 native stacks.

Inputs: public colony center and edge, publisher EGFP and Hoechst, zero-based z=39.
Preserve raw uint16 samples on the same crop, independently flood-fill Hoechst
and measure both channels. These test objects have no biological truth labels.
"""

import argparse
import hashlib
import json
import subprocess
import sys
import time
from pathlib import Path

import numpy as np
import tifffile
from experiment_observations_oracle import components, measurements

FIELDS = {
    "Colony center": (
        "colony_center",
        "a3d0ba15b9c1f7d7ed00d103a6b9f253d06d588ceb53cf2e5beb3a86539289d0",
        "355dc700352a97ad8c93f6c0108d2891b87ae68f19f406f71b4115ab14ba8ca7",
    ),
    "Colony edge": (
        "edge",
        "43a9209a6ce4eb867db74a9fe34835e935e1f76c088ec6318887be6a67b887aa",
        "1d276b0ca28e015b0c297db127a5d88421eeb8e0a2d954239c0715372644f0b2",
    ),
}
CHANNELS = ("Hoechst", "EGFP")


def verify_polygon(operation, pair, fields):
    # Independent closed right triangle, tested directly by its three half-planes.
    # These script-selected coordinates are engineering inputs in raw units.
    vertices = [[490, 400], [660, 400], [490, 850]]
    expected = {}
    for field in fields:
        for row in field["rows"]:
            if (
                row["x"] >= 490
                and row["y"] >= 400
                and 450 * (row["x"] - 490) + 170 * (row["y"] - 400) <= 170 * 450
            ):
                key = (
                    field["source_id"],
                    field["source_sha256"],
                    field["result_id"],
                    field["revision_hash"],
                    row["label"],
                )
                expected[key] = row
    prefix = "experiment_observations_polygon_"
    axes = {
        k: pair[k]
        for k in ("x_table_id", "y_table_id", "x_report_hash", "y_report_hash")
    }
    req = {**axes, "vertices": vertices}
    start = time.perf_counter()
    preview = operation(prefix + "preview", req)
    elapsed = time.perf_counter() - start
    counts = preview["record"]["counts"]
    assert counts["members"] == len(expected) == 50
    assert counts["finite"] == counts["total"] == 54 and counts["incomplete"] == 0
    saved = operation(
        prefix + "save",
        {
            **req,
            "name": "BBBC034 raw triangle",
            "membership_sha256": preview["record"]["membership_sha256"],
        },
    )
    identity = saved["record"]["population_sha256"][:32]
    actual = {}
    for offset in range(0, len(expected), 25):
        # Each CLI invocation opens a fresh native study.
        result = operation(
            prefix + "get", {**axes, "population_id": identity, "offset": offset}
        )
        assert result["record"] == saved["record"]
        for row in result["rows"]:
            target = row["target"]
            key = tuple(
                target[k]
                for k in (
                    "source_id",
                    "source_sha256",
                    "result_id",
                    "revision_hash",
                    "label",
                )
            )
            assert key not in actual
            actual[key] = [row["x"], row["y"]]
    assert actual.keys() == expected.keys()
    for key, row in expected.items():
        np.testing.assert_allclose(
            actual[key], [row["x"], row["y"]], rtol=1e-12, atol=0
        )
    return {
        "population_id": identity,
        "vertices": vertices,
        "counts": counts,
        "pages": 2,
        "preview_cli_wall_s": elapsed,
        "members_by_field": {
            field["sample"]: sorted(
                k[-1] for k in expected if k[0] == field["source_id"]
            )
            for field in fields
        },
    }


def prepare(args):
    args.output.mkdir(exist_ok=False, parents=True)
    study = args.output / "Two fields.loci-study"
    binary = [str(args.cli)] if args.cli else [sys.executable, "-m", "loci_engine.cli"]

    def cli(command, *values):
        output = subprocess.check_output(
            [*binary, command, "--project", str(study), *values, "--json"]
        )
        return json.loads(output)

    def operation(name, request):
        return cli("execute", name, "--request", json.dumps(request))

    cli("create", "--title", "BBBC034")
    fields = []
    for field, (prefix, x_hash, y_hash) in FIELDS.items():
        channels = []
        for channel, index, digest in zip(
            CHANNELS, (5, 3), (x_hash, y_hash), strict=True
        ):
            path = (
                args.inputs
                / field
                / "Publisher channels"
                / f"{prefix}_C={index}_{channel}.tif"
            )
            with path.open("rb") as source:
                assert hashlib.file_digest(source, "sha256").hexdigest() == digest
                source.seek(0)
                with tifffile.TiffFile(source) as tif:
                    assert tif.series[0].axes == "ZYX"
                    channels.append(tif.pages[39].asarray()[192:448, 320:576])
        image = args.output / f"{prefix}.ome.tif"
        planes = np.stack(channels)
        assert planes.dtype == np.uint16 and planes.shape == (2, 256, 256)
        tifffile.imwrite(
            image,
            planes,
            ome=True,
            metadata={"axes": "CYX", "Channel": {"Name": CHANNELS}},
        )
        source = next(
            s for s in cli("import", str(image))["sources"] if s["name"] == image.name
        )
        with image.open("rb") as derived:
            assert (
                source["sha256"] == hashlib.file_digest(derived, "sha256").hexdigest()
            )
        recipe = {
            "segmentation": {
                "method": "components",
                "threshold": 490,
                "polarity": "bright",
                "min_size": 8,
                "exclude_border": False,
            },
            "measurement_channels": [0, 1],
        }
        request = {
            "source_id": source["id"],
            "recipe": recipe,
            "selection": {"c": 0, "z": 0, "t": 0, "level": 0},
        }
        job = cli(
            "submit",
            "--operation",
            "run_recipe",
            "--request",
            json.dumps(request),
            "--request-key",
            prefix,
            "--run",
        )
        assert job["job"]["state"] == "succeeded"
        result = job["result"]
        cli(
            "review",
            "--result",
            result["id"],
            "--revision",
            result["revision_hash"],
            "--disposition",
            "reviewed",
        )
        labels = components(channels[0], threshold=490, min_size=8)
        rows = [
            {
                "label": r["label"],
                "x": r["mean"],
                "y": float(channels[1][labels == r["label"]].mean()),
                "point_index": r["point_index"],
            }
            for r in measurements(channels[0], labels)
        ]
        assert len(rows) == result["object_count"] > 0
        fields.append(
            {
                "source_id": source["id"],
                "source_sha256": source["sha256"],
                "result_id": result["id"],
                "revision_hash": result["revision_hash"],
                "sample": prefix,
                "rows": rows,
            }
        )
    csv = (
        "source_id,study,sample,condition,biological_replicate,plate,well\n"
        + "\n".join(f"{f['source_id']},BBBC034,{f['sample']},QA,,," for f in fields)
    )
    operation(
        "sample_sheet_apply",
        {"preview": operation("sample_sheet_preview", {"csv_text": csv})},
    )
    catalog = operation(
        "intensity_catalog", {"result_ids": [f["result_id"] for f in fields]}
    )
    ids = []
    for i, channel in enumerate(CHANNELS):
        selections = []
        for result in catalog["results"][:: 1 if i == 0 else -1]:
            (descriptor,) = [
                d
                for d in result["descriptors"]
                if d["channel"] == f"{i + 1}: {channel}"
            ]
            selections.append(
                {k: result[k] for k in ("result_id", "revision_hash")}
                | {"metric_id": descriptor["id"]}
            )
        ids.append(
            operation(
                "experiment_observations_create",
                {
                    "selections": selections,
                    "policy": "one-revision-per-source",
                    "compartment": "object",
                    "declaration": {
                        "channel": channel,
                        "acquisition_context": "BBBC034 native section and crop",
                        "rationale": "Raw measurements of scripted components for engineering QA",
                    },
                },
            )["table_id"]
        )
    pair = operation(
        "experiment_observations_pair",
        dict(zip(("x_table_id", "y_table_id"), ids, strict=True)),
    )
    expected = {
        (
            f["source_id"],
            f["source_sha256"],
            f["result_id"],
            f["revision_hash"],
            r["label"],
        ): r
        for f in fields
        for r in f["rows"]
    }
    assert pair["valid"] == pair["total"] == len(expected) == len(pair["rows"])
    for row in pair["rows"]:
        reference = expected.pop(
            tuple(
                row["target"][k]
                for k in (
                    "source_id",
                    "source_sha256",
                    "result_id",
                    "revision_hash",
                    "label",
                )
            )
        )
        np.testing.assert_allclose(
            [row["x"], row["y"]], [reference["x"], reference["y"]], rtol=1e-12, atol=0
        )
    assert not expected
    native_locations = []
    for field in fields:
        row = next(row for row in field["rows"] if row["label"] == 1)
        located = operation(
            "population_locate",
            {
                "result_id": field["result_id"],
                "revision_hash": field["revision_hash"],
                "label": 1,
            },
        )
        assert located["point_index"] == row["point_index"]
        assert located["revision_hash"] == field["revision_hash"]
        assert located["result_id"] == field["result_id"] and located["label"] == 1
        native_locations.append(located)
    receipt = {
        "study": str(study),
        "x": ids[0],
        "y": ids[1],
        "fields": fields,
        "publisher_stacks": FIELDS,
        "native_locations": native_locations,
        "paired_objects": pair["total"],
    }
    if args.polygon:
        receipt["polygon"] = verify_polygon(operation, pair, fields)
    (args.output / "oracle.json").write_text(json.dumps(receipt, indent=2))
    print(
        json.dumps(
            {"paired": pair["total"], "fields": [len(f["rows"]) for f in fields]}
        )
    )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inputs", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument(
        "--cli", type=Path, help="Packaged Resources/bin/loci (default: current source)"
    )
    parser.add_argument(
        "--polygon",
        action="store_true",
        help="Verify full triangle membership across two fields",
    )
    prepare(parser.parse_args())
