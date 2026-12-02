"""Verify two public BBBC039 indexed results and saved raw means without importing Loci."""

import argparse
import csv
import json
import re
import sqlite3
from contextlib import closing
from pathlib import Path

import numpy as np
from experiment_observations_oracle import (
    FIELDS,
    MIN_SIZE,
    ORIGINAL_GRIDS,
    SELECTION,
    THRESHOLD,
    components,
    crop_pixels,
    measurements,
    read_pixels,
    saved_results,
    sha,
)
from indexed_portable import read_indexed_grid, write_engineering_grid

PUBLISHER_SHA = {
    "A06": "f9a51ae558e53416980ca152c740ad9dced85eedbd105261841139aada16b77d",
    "A15": "79d8d52851dd1fdff52bc8b480e5201415c124f2793c6e3a7c9c9926cf5658fa",
}
SEGMENTATION = {
    "method": "components",
    "threshold": THRESHOLD,
    "polarity": "bright",
    "min_size": MIN_SIZE,
    "exclude_border": False,
}


def publisher_name(name):
    return name.replace(".ome.tif", ".tif")


def prepare(originals, target):
    target.mkdir()
    fields = []
    for well, site, name, _ in FIELDS:
        original = originals / publisher_name(name)
        pixel_sha, _, count = ORIGINAL_GRIDS[well]
        raw = crop_pixels(read_pixels(original, PUBLISHER_SHA[well], require_ome=False))
        assert sha(raw.astype("<u2", copy=False).tobytes()) == pixel_sha
        dest = target / name
        write_engineering_grid(original, PUBLISHER_SHA[well], dest)
        fields.append(
            {
                "name": name,
                "well": well,
                "sample": f"{well} {site}",
                "publisher_member": "images/" + original.name,
                "publisher_sha256": PUBLISHER_SHA[well],
                "crop_pixels_sha256": pixel_sha,
                "source_sha256": sha(dest.read_bytes()),
                "count": count,
            }
        )
    return {
        "source": "https://bbbc.broadinstitute.org/BBBC039",
        "license": "CC0",
        "engineering_xy_pitch_um": 1,
        "selection": SELECTION,
        "segmentation": SEGMENTATION,
        "fields": fields,
    }


def component_ids(reference, labels, count):
    # The independent flood fill and the tiled worker can assign different label IDs.
    mapping = np.empty(count + 1, dtype=np.uint32)
    for label in range(count + 1):
        actual = labels[reference == label]
        assert actual.size > 0 and np.all(actual == actual[0])
        mapping[label] = actual[0]
    assert mapping[0] == 0 and len(set(mapping)) == count + 1
    return mapping[reference]


def verify_fields(originals, study, bindings):
    records = saved_results(study, bindings, schema="loci.research-result/v2")
    parent_labels = {}
    checked = []
    for field in bindings:
        record = records[field["result_id"]]
        origin_sha = PUBLISHER_SHA[field["well"]]
        raw = crop_pixels(
            read_pixels(originals / publisher_name(field["name"]), origin_sha, require_ome=False)
        )
        raw_sha, reference_sha, count = ORIGINAL_GRIDS[field["well"]]
        assert sha(raw.astype("<u2", copy=False).tobytes()) == raw_sha
        assert origin_sha == field["publisher_sha256"]
        reference = components(raw)
        assert int(reference.max()) == count
        assert sha(reference.astype("<u4", copy=False).tobytes()) == reference_sha

        provenance = record["provenance"]
        assert provenance["measurement_basis"] == "raw-selected-channel-values-on-result-grid"
        assert provenance["recipe"]["measurement_channels"] == [0]
        assert provenance["recipe"]["segmentation"] == SEGMENTATION
        assert provenance["runtime"]["resolved_device"] == "cpu"
        assert all(provenance["selection"][key] == value for key, value in SELECTION.items())
        geometry = provenance["geometry"]
        assert geometry["axes"] == "YX" and geometry["unit"] == "um"
        np.testing.assert_array_equal(
            geometry["affine"],
            [
                [1, 0, 0, SELECTION["x"]],
                [0, 1, 0, SELECTION["y"]],
                [0, 0, 1, 0],
                [0, 0, 0, 1],
            ],
        )
        image = read_indexed_grid(study, record["arrays"]["image"])
        assert image.dtype == np.uint16
        np.testing.assert_array_equal(image, raw)
        labels = read_indexed_grid(study, record["arrays"]["labels"])
        assert labels.dtype == np.uint32
        parent_id = record["parent_id"]
        if field.get("removed_label") is None:
            assert parent_id is None and record["kind"] == "large-components"
            expected_labels = component_ids(reference, labels, count)
            parent_labels[record["id"]] = expected_labels
        else:
            removed = field["removed_label"]
            assert parent_id == field["parent_id"] and parent_id in parent_labels
            assert record["kind"] == "large-corrected-labels"
            assert provenance["correction"]["operations"] == [{"op": "delete", "label": removed}]
            assert (
                provenance["correction"]["parent_revision_hash"]
                == records[parent_id]["revision_hash"]
            )
            assert np.any(parent_labels[parent_id] == removed)
            expected_labels = np.where(
                parent_labels[parent_id] == removed, 0, parent_labels[parent_id]
            )
            count -= 1
        np.testing.assert_array_equal(labels, expected_labels)
        label_header = json.dumps(
            {"dtype": "<u4", "shape": list(expected_labels.shape)},
            separators=(",", ":"),
        ).encode()
        label_sha = sha(
            b"loci-label-array-v1\0"
            + label_header
            + b"\0"
            + expected_labels.astype("<u4", copy=False).tobytes()
        )
        assert label_sha == record["label_sha256"]

        table = record["object_table"]
        assert table["schema"] == "loci.object-table/v1"
        assert re.fullmatch(r"[0-9a-f]{64}", table["sha256"])
        artifact = study / "artifacts" / (table["sha256"] + ".sqlite3")
        assert not artifact.is_symlink()
        data = artifact.read_bytes()
        assert len(data) == table["bytes"] and sha(data) == table["sha256"]
        expected_rows = measurements(raw, expected_labels)
        assert len(expected_rows) == table["count"] == record["object_count"] == count
        channel = provenance["measurement_channel_name"]
        assert channel == "1: Channel 1"
        with closing(sqlite3.connect(artifact.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
            for (label, encoded), expected in zip(
                db.execute("SELECT label, record FROM objects ORDER BY label"),
                expected_rows,
                strict=True,
            ):
                row = json.loads(encoded)
                assert label == row["label"] == expected["label"]
                assert row["voxel_count"] == expected["pixels"]
                assert row["index_axes"] == "YX"
                assert set(row["intensity"]) == {channel}
                signal = row["intensity"][channel]
                assert signal["sum"] == expected["sum"] and signal["mean"] == expected["mean"]
                np.testing.assert_allclose(
                    row["centroid_index"],
                    expected["centroid_index"],
                    rtol=0,
                    atol=1e-10,
                )

        checked.append(
            {
                **field,
                "channel": channel,
                "object_table": table,
                "label_sha256": label_sha,
                "label_one_pixels_yx": np.argwhere(expected_labels == 1).tolist(),
                "rows": expected_rows,
            }
        )
    return checked


def verify_export(export, expected, table_id):
    manifest = json.loads((export / "manifest.json").read_text())
    schema = json.loads((export / "schema.json").read_text())
    report = json.loads((export / "report.json").read_text())
    assert (
        manifest["package_schema"] == schema["schema"] == "loci.experiment-observations-package/v2"
    )
    table = schema["observation_table"]
    assert table["document_schema"] == "loci.experiment-observations/v2"
    assert table["table_id"] == table_id and table["table_hash"][:32] == table_id
    assert (
        table["table_hash"]
        == schema["report_hash"]
        == report["report_hash"]
        == manifest["report_hash"]
    )
    fields = {field["result_id"]: field for field in expected}
    for bindings in (table["bindings"], report["bindings"]):
        assert len(bindings) == len(fields)
        assert {binding["result_id"] for binding in bindings} == fields.keys()
        for binding in bindings:
            field = fields[binding["result_id"]]
            assert binding["result_schema"] == "loci.research-result/v2"
            for name in ("source_id", "revision_hash", "object_table", "label_sha256"):
                assert binding[name] == field[name]
    exact = {}
    for binding in table["bindings"]:
        field = fields[binding["result_id"]]
        for row in field["rows"]:
            exact[
                field["source_id"],
                field["result_id"],
                field["revision_hash"],
                row["label"],
            ] = row["mean"]
    bindings = {binding["result_id"]: binding for binding in table["bindings"]}
    with (export / "objects.csv").open(newline="") as stream:
        for encoded in csv.DictReader(stream):
            row = {key: json.loads(value) for key, value in encoded.items()}
            binding = bindings[row["result_id"]]
            key = (
                binding["source_id"],
                row["result_id"],
                binding["revision_hash"],
                row["label"],
            )
            assert row["status"] == "value" and row["value"] == exact.pop(key)
    assert not exact
    return {
        "table_id": table_id,
        "object_count": sum(len(field["rows"]) for field in expected),
        "bindings": table["bindings"],
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    sub = parser.add_subparsers(dest="command", required=True)
    prepare_parser = sub.add_parser("prepare")
    prepare_parser.add_argument("originals", type=Path)
    prepare_parser.add_argument("target", type=Path)
    verify_parser = sub.add_parser("verify")
    verify_parser.add_argument("originals", type=Path)
    verify_parser.add_argument("study", type=Path)
    verify_parser.add_argument("bindings", type=Path)
    export_parser = sub.add_parser("verify-export")
    export_parser.add_argument("export", type=Path)
    export_parser.add_argument("expected", type=Path)
    export_parser.add_argument("table_id")
    args = parser.parse_args()
    if args.command == "prepare":
        result = prepare(args.originals, args.target)
    elif args.command == "verify":
        result = verify_fields(args.originals, args.study, json.loads(args.bindings.read_text()))
    else:
        result = verify_export(args.export, json.loads(args.expected.read_text()), args.table_id)
    print(json.dumps(result, allow_nan=False))


if __name__ == "__main__":
    main()
