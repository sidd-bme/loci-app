"""Check the trusted public stack walkthrough and its cold CLI replay."""

import argparse
import csv
import hashlib
import io
import json
import math
import zipfile
from collections import Counter
from pathlib import Path

import tifffile

from scripts.fixtures.stack_spots import IMAGE, XML, digest, reference


def verify(folder, oracle_file):
    data = json.loads(oracle_file.read_text())
    assert data["original"] == IMAGE and data["xml"] == XML
    image_file = oracle_file.with_name("SUT509-P1-Cy3.ome.tif")
    receipt = json.loads((folder / "receipt.json").read_text())
    assert digest(image_file) == data["image_sha256"] == receipt["source"]
    image = tifffile.imread(image_file)
    spacing = data["spacing_zyx_um"]
    path = folder / "comparison.zip"
    assert receipt["pair"]["sha256"] == digest(path) == digest(folder / "cli.zip")
    with zipfile.ZipFile(path) as z:
        assert set(z.namelist()) == {
            "manifest.json",
            "comparison.json",
            "provenance.json",
            "spots.csv",
        }
        manifest = json.loads(z.read("manifest.json"))
        for file in ["comparison.json", "provenance.json", "spots.csv"]:
            assert manifest["sha256"][file] == hashlib.sha256(z.read(file)).hexdigest()
        view = json.loads(z.read("comparison.json"))
        assert view == json.loads((folder / "cli-view.json").read_text())
        provenance = json.loads(z.read("provenance.json"))
        table = list(csv.DictReader(io.StringIO(z.read("spots.csv").decode())))
    expected = {
        "a": reference(image, spacing)[1],
        "b": reference(image, spacing, 0.17)[1],
    }
    assert view["unit"] == "um" and view["radius"] == 0.25
    assert view["source_sha256"] == receipt["source"]
    assert view["comparison_sha256"] == manifest["request"]["comparison_sha256"]
    for key, side in [("a", "first"), ("b", "second")]:
        item = view[key]
        assert item["revision_hash"] == receipt["pair"][side]
        assert item["review"] == "reviewed"
        assert item["review_sha256"] == provenance[key]["history"]["current_sha256"]
        assert item["settings"]["sigma"] == (0.12 if key == "a" else 0.17)
        assert item["settings"]["response_threshold"] == 250
        for n, (p, q) in enumerate(zip(item["points"], expected[key], strict=True), 1):
            assert p["label"] == n and [p["z_index"], p["y_px"], p["x_px"]] == q["zyx"]
            assert p["raw"] == q["raw"] and abs(p["response"] - q["response"]) < 1e-9

    # This specific field has no competing candidates within 0.25 µm.
    def center(p):
        return [v * s for v, s in zip(p["zyx"], spacing, strict=True)]

    pairs = {
        (i, j): math.dist(center(a), center(b))
        for i, a in enumerate(expected["a"], 1)
        for j, b in enumerate(expected["b"], 1)
        if math.dist(center(a), center(b)) <= 0.25
    }
    assert len(pairs) == len({i for i, _ in pairs}) == len({j for _, j in pairs}) == 10
    seen = {"a": set(), "b": set()}
    for row, csv_row in zip(view["rows"], table, strict=True):
        i, j = row["a"], row["b"]
        assert csv_row["state"] == row["state"] and csv_row["unit"] == "um"
        if i and j:
            d = pairs[i, j]
            assert row["state"] == ("near" if d else "same")
            assert abs(row["distance"] - d) < 1e-12 and row["distance"] == float(
                csv_row["distance"]
            )
        else:
            assert i or j
            assert row["state"] == ("only_a" if i else "only_b")
            assert row["distance"] is None and csv_row["distance"] == ""
        for side in ("a", "b"):
            n = row[side]
            for name in ("label", "raw", "response", "x_px", "y_px", "z_index"):
                value = csv_row[f"{side}_{name}"]
                if n:
                    assert float(value) == view[side]["points"][n - 1][name]
                else:
                    assert value == ""
            if n:
                assert n not in seen[side]
                seen[side].add(n)
    for key, points in expected.items():
        assert seen[key] == set(range(1, len(points) + 1))
    counts = dict(Counter(r["state"] for r in view["rows"]))
    assert counts == {"same": 9, "near": 1, "only_a": 1, "only_b": 4}
    return {
        "sha256": digest(path),
        "counts": counts,
        "displacement_um": pairs[10, 7],
        "source": receipt["source"],
        "comparison": view["comparison_sha256"],
    }


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    parser.add_argument("oracle", type=Path)
    args = parser.parse_args()
    print(json.dumps(verify(args.folder, args.oracle), indent=2))
