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
DEEP_RED_HASH = {
    "Colony center": "d6ec4e78faa41117fb8813ce0afb5053e056ae2e00ac339f7db97c463c077b69",
    "Colony edge": "5eceebdb84a2caec6e3368b76e1640e71e47927ab58ba5f7499ffe28983a10be",
}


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


def verify_pca(operation, refs, fields):
    """Solve the covariance eigenproblem on independently measured original crops."""
    identities = ("source_id", "source_sha256", "result_id", "revision_hash", "label")
    original = {
        (*[f[k] for k in identities[:-1]], row["label"]): [
            row["x"],
            row["y"],
            row["deep_red"],
        ]
        for f in fields
        for row in f["rows"]
    }
    keys = sorted(original)
    raw = np.asarray([original[k] for k in keys])
    centered = raw - raw.mean(axis=0)
    receipt = {}
    for scaling in ("none", "sample-sd"):
        scale = (
            raw.std(axis=0, ddof=1) if scaling == "sample-sd" else np.ones(raw.shape[1])
        )
        matrix = centered / scale
        values, vectors = np.linalg.eigh(np.cov(matrix.T))
        values, vectors = values[::-1], vectors[:, ::-1][:, :2].copy()
        for vector in vectors.T:
            pivot = np.flatnonzero(abs(vector) >= max(abs(vector)) * (1 - 1e-12))[0]
            if vector[pivot] < 0:
                vector *= -1
        scores = matrix @ vectors
        start = time.perf_counter()
        saved = operation(
            "experiment_observations_pca_save",
            {
                "inputs": refs,
                "name": f"BBBC034 {scaling}",
                "scaling": scaling,
            },
        )
        save_time = time.perf_counter() - start
        model = saved["model"]
        assert saved["inputs"] == refs and saved["metadata"]["complete"] == saved[
            "metadata"
        ]["total"] == len(keys)
        assert saved["metadata"]["counts"] == [
            {"zero": 0, "missing": 0, "null": 0}
        ] * len(refs)
        for actual, ref in [
            (model["means"], raw.mean(axis=0)),
            (model["scales"], scale),
            (model["variance"], values),
            (model["fraction"], values / values.sum()),
            (model["loadings"], vectors.T),
        ]:
            np.testing.assert_allclose(actual, ref, atol=1e-11, rtol=1e-12)
        digest = saved["analysis_sha256"]
        scored = {}
        for offset in range(0, len(keys), 25):
            page = operation(
                "experiment_observations_pca_get",
                {
                    "analysis_id": digest[:32],
                    "anchor_hash": refs[0]["report_hash"],
                    "offset": offset,
                },
            )
            assert page["analysis_sha256"] == digest and page["offset"] == offset
            for point in page["rows"]:
                key = tuple(point["target"][k] for k in identities)
                assert key not in scored
                scored[key] = [point["pc1"], point["pc2"]]
        assert scored.keys() == original.keys()
        actual_scores = np.array([scored[k] for k in keys])
        np.testing.assert_allclose(actual_scores, scores, atol=1e-10, rtol=1e-12)
        receipt[scaling] = {
            "sha256": digest,
            "variance": values.tolist(),
            "fraction": (values / values.sum()).tolist(),
            "inputs": refs,
            "counts": saved["metadata"]["counts"],
            "complete": len(keys),
            "max_abs_score_error": float(np.max(abs(actual_scores - scores))),
            "save_cli_wall_s": save_time,
            "scores": [
                dict(zip(identities, k, strict=True)) | {"pc1": s[0], "pc2": s[1]}
                for k, s in zip(keys, scores.tolist(), strict=True)
            ],
        }
    # Resolve scored objects from opposite ends of the canonical score pages.
    traces = []
    for target in (
        receipt["sample-sd"]["scores"][0],
        receipt["sample-sd"]["scores"][-1],
    ):
        request = {k: target[k] for k in ("result_id", "revision_hash", "label")}
        located = operation("population_locate", request)
        field = next(f for f in fields if f["source_id"] == target["source_id"])
        row = next(r for r in field["rows"] if r["label"] == target["label"])
        assert field["source_sha256"] == target["source_sha256"]
        assert located["point_index"] == row["point_index"]
        assert all(located[k] == v for k, v in request.items())
        traces.append({"target": target, "point_index": located["point_index"]})
    receipt["sample-sd"]["native_locations"] = traces
    return receipt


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
    channel_names = (*CHANNELS, "DeepRed") if args.pca else CHANNELS
    for field, (prefix, x_hash, y_hash) in FIELDS.items():
        channels = []
        hashes = (
            (x_hash, y_hash, DEEP_RED_HASH[field]) if args.pca else (x_hash, y_hash)
        )
        for channel, index, digest in zip(
            channel_names, (5, 3, 1)[: len(hashes)], hashes, strict=True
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
        assert planes.dtype == np.uint16 and planes.shape == (
            len(channel_names),
            256,
            256,
        )
        tifffile.imwrite(
            image,
            planes,
            ome=True,
            metadata={"axes": "CYX", "Channel": {"Name": channel_names}},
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
            "measurement_channels": list(range(len(channel_names))),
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
        if args.pca:
            for row in rows:
                row["deep_red"] = float(channels[2][labels == row["label"]].mean())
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
    for i, channel in enumerate(channel_names):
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
        dict(zip(("x_table_id", "y_table_id"), ids[:2], strict=True)),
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
    if args.pca:
        snapshots = operation("experiment_observations_list", {})["tables"]
        digests = {t["table_id"]: t["report_hash"] for t in snapshots}
        refs = [
            {"table_id": identity, "report_hash": digests[identity]} for identity in ids
        ]
        receipt["deep_red_publisher_hashes"] = DEEP_RED_HASH
        receipt["pca"] = verify_pca(operation, refs, fields)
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
    parser.add_argument(
        "--pca",
        action="store_true",
        help="Verify centered and sample-SD PCA against original crops",
    )
    prepare(parser.parse_args())
