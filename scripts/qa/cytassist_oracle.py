"""Independent readback of the two published 10x CytAssist FFPE sections.

Run with Python, h5py, NumPy and SciPy. Read only the supplied original files.
Spatial coordinates follow the Space Ranger 2.1 spatial-output specification:
https://www.10xgenomics.com/support/software/space-ranger/2.1/analysis/outputs/spatial-outputs
"""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import math
import sqlite3
import struct
from contextlib import closing
from pathlib import Path

import h5py
import numpy as np
from scipy.sparse import csc_matrix

FEATURES = {
    "ENSMUSG00000070570": "Slc17a7",
    "ENSMUSG00000041607": "Mbp",
    "ENSMUSG00000070880": "Gad1",
}
PRIMARY = next(iter(FEATURES))
MISSING_FEATURE = "ENSMUSG99999999999"
MISSING_OBSERVATION = "NNNNNNNNNNNNNNNN-1"
FILES = {
    "matrix": "filtered_feature_bc_matrix.h5",
    "positions": "spatial/tissue_positions.csv",
    "scale_factors": "spatial/scalefactors_json.json",
    "hires_image": "spatial/tissue_hires_image.png",
}
REFERENCE = (
    {
        "size": (1872, 2000),
        "scale": 0.05793743,
        "outside_hires": 0,
        "counts": (2310, 2109, 201, 2682, 104724),
        "sha256": (
            "aaf724eba5940e66c00b78d667ec8ac23ac461ff0cd43152c836c2510c1de40b",
            "241f32421bb72eda1999ae042e9e9d9967029db822023ee98608650e99ba2b95",
            "a73f4078b69550c0d9098fb7e7c4ff0d617a22cb653de4ad41630d9e337a5c71",
            "443c367fdde1bc99dbd4ce2d5da18074cb8785c9a55ff2bbbb1a05c85e7c0274",
        ),
    },
    {
        "size": (1692, 2000),
        "scale": 0.07127076,
        "outside_hires": 64,
        "counts": (2235, 1987, 248, 2757, 64296),
        "sha256": (
            "74f8abbad5888adece2faacc0ef624dc1c55da4a09125c8795e1506508950a3b",
            "d964880808040227fa61b12f11516d56bb2617a1cee8973d54e3dc46e87232b1",
            "a8d8f10004b8cc5d341188efc2a7e277bb89f974d5bf93399e0a9195bf66d6c7",
            "4c225373a4877babc4d99ecf5cb13166c02a5a53263704a989ae64a775d01d25",
        ),
    },
)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def sha256(file):
    with file.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def positions(file, scale, width, height):
    with file.open(newline="", encoding="utf-8") as stream:
        reader = csv.DictReader(stream)
        require(
            reader.fieldnames
            == [
                "barcode",
                "in_tissue",
                "array_row",
                "array_col",
                "pxl_row_in_fullres",
                "pxl_col_in_fullres",
            ],
            "Unexpected positions header",
        )
        records = {}
        array_sites = set()
        for row in reader:
            barcode = row["barcode"]
            require(
                barcode and barcode not in records,
                f"Duplicate or empty position barcode: {barcode!r}",
            )
            require(
                row["in_tissue"] in ("0", "1"), f"Invalid tissue flag for {barcode}"
            )
            site = (int(row["array_row"]), int(row["array_col"]))
            require(site not in array_sites, f"Duplicate lattice site: {site}")
            array_sites.add(site)
            col = int(row["pxl_col_in_fullres"])
            line = int(row["pxl_row_in_fullres"])
            x, y = col * scale, line * scale
            inside = 0 <= x < width and 0 <= y < height
            require(
                inside or row["in_tissue"] == "0",
                f"Measured spot outside hires image: {barcode}",
            )
            records[barcode] = {
                "barcode": barcode,
                "in_tissue": row["in_tissue"] == "1",
                "inside_hires": inside,
                "fullres_col": col,
                "fullres_row": line,
                "x": x,
                "y": y,
            }
    return records


def matrix_readback(file, library_id, tissue, block_columns=64):
    with h5py.File(file, "r") as hdf:
        require(
            hdf.attrs["library_ids"].astype(str).tolist() == [library_id],
            "Wrong embedded library",
        )
        require(
            hdf.attrs["software_version"] == "spaceranger-2.0.0",
            "Wrong embedded Space Ranger version",
        )
        matrix = hdf["matrix"]
        barcodes = matrix["barcodes"].asstr()[:].tolist()
        ids = matrix["features/id"].asstr()[:].tolist()
        names = matrix["features/name"].asstr()[:].tolist()
        types = matrix["features/feature_type"].asstr()[:].tolist()
        shape = tuple(int(n) for n in matrix["shape"][:])
        require(
            shape == (len(ids), len(barcodes)), "Unexpected matrix shape or orientation"
        )
        require(len(set(ids)) == len(ids), "Duplicate feature ID")
        require(
            len(set(barcodes)) == len(barcodes) and set(barcodes) == tissue,
            "Tissue/column barcode mismatch",
        )
        require(
            len(names) == len(types) == shape[0],
            "Feature columns have different lengths",
        )
        require(MISSING_FEATURE not in ids, "Invalid missing-feature control")
        rows = [ids.index(feature) for feature in FEATURES]
        require(
            all(
                names[row] == label and types[row] == "Gene Expression"
                for row, label in zip(rows, FEATURES.values())
            ),
            "Requested feature identity or type differs",
        )
        pointers = matrix["indptr"][:]
        indices = matrix["indices"]
        data = matrix["data"]
        require(
            all(
                np.issubdtype(values.dtype, np.integer)
                for values in (pointers, indices, data)
            ),
            "CSC pointers, indices and UMI values must be integers",
        )
        require(
            pointers.shape == (shape[1] + 1,)
            and pointers[0] == 0
            and pointers[-1] == len(data) == len(indices)
            and np.all(np.diff(pointers) >= 0),
            "Invalid CSC column pointers",
        )
        gex = np.asarray(types) == "Gene Expression"
        library_totals = {}
        counts = {feature: {} for feature in FEATURES}
        for first in range(0, len(barcodes), block_columns):
            last = min(first + block_columns, len(barcodes))
            start, stop = int(pointers[first]), int(pointers[last])
            values = data[start:stop]
            require(np.all(values > 0), "Unexpected nonpositive stored UMI")
            sparse = csc_matrix(
                (values, indices[start:stop], pointers[first : last + 1] - start),
                shape=(shape[0], last - first),
            )
            sparse.check_format(full_check=True)
            sparse.sort_indices()
            require(
                sparse.has_canonical_format,
                "Duplicate feature entries in a sparse column",
            )
            # Only the three requested feature rows are materialized, one column block at a time.
            totals = np.asarray(sparse[gex, :].sum(axis=0, dtype=np.uint64)).ravel()
            library_totals.update(zip(barcodes[first:last], map(int, totals), strict=True))
            requested = sparse[rows, :].toarray()
            for feature, feature_counts in zip(FEATURES, requested, strict=True):
                counts[feature].update(
                    zip(barcodes[first:last], map(int, feature_counts), strict=True)
                )
        return len(ids), counts, library_totals


def section_readback(root, index):
    reference = REFERENCE[index - 1]
    section_id = f"section-{index}"
    library_id = f"CytAssist_FFPE_Mouse_Brain_Rep{index}"
    files = {key: root / section_id / name for key, name in FILES.items()}
    hashes = {key: sha256(file) for key, file in files.items()}
    require(
        tuple(hashes.values()) == reference["sha256"],
        f"{section_id}: input SHA-256 differs from published fixture",
    )
    with files["hires_image"].open("rb") as stream:
        header = stream.read(24)
    require(
        header[:16] == b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR", "Bad hires PNG header"
    )
    width, height = struct.unpack(">II", header[16:])
    require(
        (width, height) == reference["size"],
        f"{section_id}: wrong hires image dimensions",
    )
    scales = json.loads(files["scale_factors"].read_text(encoding="utf-8"))
    scale = scales["tissue_hires_scalef"]
    require(scale == reference["scale"], f"{section_id}: wrong hires scale")
    diameter_fullres = scales["spot_diameter_fullres"]
    require(
        math.isfinite(diameter_fullres) and diameter_fullres > 0,
        "Invalid spot diameter",
    )
    records = positions(files["positions"], scale, width, height)
    require(
        len(records) == 4992 and MISSING_OBSERVATION not in records,
        "Wrong position universe",
    )
    outside = sum(not spot["inside_hires"] for spot in records.values())
    require(
        outside == reference["outside_hires"],
        f"{section_id}: unexpected excluded positions outside hires image",
    )
    tissue = {key for key, spot in records.items() if spot["in_tissue"]}
    feature_count, counts, library_totals = matrix_readback(files["matrix"], library_id, tissue)
    features = {}
    for feature_id, symbol in FEATURES.items():
        values = counts[feature_id]
        features[feature_id] = {
            "symbol": symbol,
            "positive_spots": sum(value > 0 for value in values.values()),
            "zero_spots": sum(value == 0 for value in values.values()),
            "total_umi": sum(values.values()),
        }
    primary = features[PRIMARY]
    excluded = len(records) - len(tissue)
    require(
        (
            len(tissue),
            primary["positive_spots"],
            primary["zero_spots"],
            excluded,
            primary["total_umi"],
        )
        == reference["counts"],
        f"{section_id}: Slc17a7 totals differ from reference",
    )
    return {
        "section_id": section_id,
        "library_id": library_id,
        "sample_id": f"Coronal section {index}",
        "space_ranger_version": "2.0.0",
        "publisher": "10x Genomics",
        "license": "CC BY 4.0",
        "dataset_url": f"https://www.10xgenomics.com/datasets/mouse-brain-coronal-section-{index}-ffpe-2-standard",
        "file_sha256": hashes,
        "width": width,
        "height": height,
        "hires_scale": scale,
        "spot_diameter_fullres_px": diameter_fullres,
        "spot_diameter_hires_px": diameter_fullres * scale,
        "frame": {
            "image_sha256": hashes["hires_image"],
            "axes": "x=column,y=row,down",
            "unit": "hires_px",
        },
        "microns_per_pixel": None,
        "position_count": len(records),
        "in_tissue_count": len(tissue),
        "excluded_count": excluded,
        "outside_hires_count": outside,
        "feature_count": feature_count,
        "features": features,
        "positions": {
            key: {
                **record,
                "library_umi": library_totals.get(key),
                "umis": {
                    feature_id: values.get(key) for feature_id, values in counts.items()
                },
            }
            for key, record in sorted(records.items())
        },
    }


def oracle(root):
    first, second = sections = [section_readback(root, index) for index in (1, 2)]
    require(
        first["frame"] != second["frame"],
        "Expected distinct section-local image frames",
    )
    a, b = (section["positions"] for section in sections)
    repeated = [key for key in a if a[key]["in_tissue"] and b[key]["in_tissue"]]
    require(len(repeated) == 1778, "Wrong number of reused measured barcodes")

    # Keep the shared spot away from the image edges and both diagonals
    # so the same landmark can expose a swap, flip or section mix-up.
    def central_asymmetric(spot, section):
        x, y = spot["x"] / section["width"], spot["y"] / section["height"]
        return (
            0.2 < x < 0.8
            and 0.2 < y < 0.8
            and abs(x - y) > 0.15
            and abs(x + y - 1) > 0.08
        )

    candidates = [
        key
        for key in repeated
        if 0 < a[key]["umis"][PRIMARY] != b[key]["umis"][PRIMARY] > 0
        and math.hypot(a[key]["x"] - b[key]["x"], a[key]["y"] - b[key]["y"]) > 50
        and central_asymmetric(a[key], first)
        and central_asymmetric(b[key], second)
    ]
    require(candidates, "No shared asymmetric positive control")
    repeated_positive = max(
        candidates,
        key=lambda key: min(a[key]["umis"][PRIMARY], b[key]["umis"][PRIMARY]),
    )
    for section in sections:
        spots = section["positions"]
        section["controls"] = {
            "repeat_positive": repeated_positive,
            "zero": next(
                key for key, spot in spots.items() if spot["umis"][PRIMARY] == 0
            ),
            "excluded": min(
                (key for key, spot in spots.items() if not spot["in_tissue"]),
                key=lambda key: math.hypot(
                    spots[key]["x"] - section["width"] / 2,
                    spots[key]["y"] - section["height"] / 2,
                ),
            ),
            "missing_observation": MISSING_OBSERVATION,
            "missing_feature": MISSING_FEATURE,
            "outside_hires": next(
                (key for key, spot in spots.items() if not spot["inside_hires"]), None
            ),
        }
    return {
        "schema": "loci.cytassist-source-oracle/v1",
        "primary_feature_id": PRIMARY,
        "reused_in_tissue_barcodes": len(repeated),
        "sections": sections,
    }


def verify_study(study, reference):
    """Independently read the persisted hash/coordinate receipt, without private locator data."""
    database = (study / "study.sqlite3").as_uri() + "?mode=ro"
    with closing(sqlite3.connect(database, uri=True)) as connection:
        records = [
            json.loads(document)["data"]["section"]
            for (document,) in connection.execute(
                "SELECT record FROM documents WHERE kind = ?", ("cytassist_section",)
            )
        ]
    by_section = {rec["section_id"]: rec for rec in records}
    require(
        len(by_section) == len(records) == 2, "Wrong persisted section record count"
    )
    verified = []
    for expected in reference["sections"]:
        section = by_section[expected["section_id"]]
        for field in (
            "library_id",
            "section_id",
            "sample_id",
            "space_ranger_version",
            "width",
            "height",
            "in_tissue_count",
            "position_count",
            "feature_count",
            "hires_scale",
            "spot_diameter_fullres_px",
            "spot_diameter_hires_px",
        ):
            require(
                section[field] == expected[field],
                f"Persisted {field} differs from the original",
            )
        hashes = expected["file_sha256"]
        require(
            section["input_sha256"]
            == {
                "matrix": hashes["matrix"],
                "positions": hashes["positions"],
                "scalefactors": hashes["scale_factors"],
                "histology": hashes["hires_image"],
            },
            "Persisted input hashes differ from the original",
        )
        require(
            section["source_sha256"] == hashes["hires_image"], "Wrong bound PNG hash"
        )
        require(
            section["origin"] == "top-left"
            and section["coordinate_mapping"] == "fullres (column,row) to hires (x,y)"
            and section["unit"] == "UMI"
            and section["observation_type"] == "spot",
            "Wrong persisted origin, unit or observation type",
        )
        require(
            section["frame_id"] == section["id"]
            and section.get("microns_per_pixel") is None,
            "Wrong frame identity or inferred microns",
        )
        verified.append(
            {
                key: section[key]
                for key in (
                    "id",
                    "section_id",
                    "source_id",
                    "source_sha256",
                    "input_sha256",
                    "frame_id",
                    "origin",
                    "coordinate_mapping",
                    "unit",
                    "observation_type",
                )
            }
        )
    for field in ("id", "source_id", "source_sha256", "frame_id"):
        require(
            verified[0][field] != verified[1][field], f"Section frames share {field}"
        )
    return {"sections": verified}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "fixture_root",
        type=Path,
        help="Directory holding the two original section-1 and section-2 inputs",
    )
    parser.add_argument(
        "--study",
        type=Path,
        help="Optionally verify hashes and frames in a completed QA study",
    )
    args = parser.parse_args()
    result = oracle(args.fixture_root)
    if args.study:
        result = verify_study(args.study.resolve(), result)
    print(json.dumps(result, allow_nan=False, separators=(",", ":")))
