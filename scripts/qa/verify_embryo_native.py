"""Compare the registered native volume to the publisher's float32 reference, offline."""

import argparse
import hashlib
import json
import re
import sqlite3
from contextlib import closing
from pathlib import Path

import numpy as np
import tifffile
from PIL import Image

SHAPE = (32, 128, 128)
SELECTION = {
    "t": 0,
    "c": 0,
    "z": 0,
    "z_stop": 32,
    "level": 0,
    "y": 0,
    "x": 0,
    "height": 128,
    "width": 128,
}
MODEL_SHA256 = "dc267bebbd34da4a66ae55c15a4e056ae883f0bcc30176e5548625491690baf7"
FILES = {
    "sample_input_0.tif": "1fc62091c89ff0b33f622becc67e71ebf732fc6cf6cfcaac0dd178d2c867648d",
    "sample_output_0.tif": "6ed2312fd9c830236ff08dfb323325343dd907b250d5069ab27b563e121fe9e9",
    "test_input.npy": "7d885b51cb1c6e4f3f5ae59dbb98e39131444b5ce25377b32f9dc7e7b672686e",
    "test_output.npy": "e819a5bacb72962be791a501277e107811dc7e22ab32f1307fd3dfa3b4284f4b",
}
GEOMETRY = {
    "axes": "ZYX",
    "frame": "image",
    "unit": "pixel",
    "affine": np.eye(4).tolist(),
}


def file_hash(path):
    assert path.is_file() and not path.is_symlink()
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def numeric_hash(array):
    return hashlib.sha256(array.tobytes(order="C")).hexdigest()


def reference(folder):
    for name, expected in FILES.items():
        assert file_hash(folder / name) == expected, name
    arrays = {}
    for io, field in (("input", "raw"), ("output", "image")):
        tensor = np.load(folder / f"test_{io}.npy", allow_pickle=False)
        assert tensor.shape == (1, 1, *SHAPE) and tensor.dtype == np.float32
        with tifffile.TiffFile(folder / f"sample_{io}_0.tif") as tif:
            (series,) = tif.series
            assert (
                series.shape == SHAPE
                and series.axes == "ZYX"
                and series.dtype == np.float32
            )
            np.testing.assert_array_equal(series.asarray(), tensor[0, 0])
        arrays[field] = tensor[0, 0]
    return arrays


def verify_study(folder, expected):
    url = (folder / "study.sqlite3").resolve(strict=True).as_uri() + "?mode=ro"
    with closing(sqlite3.connect(url, uri=True)) as conn:
        (result,) = [
            json.loads(s) for (s,) in conn.execute("SELECT record FROM results")
        ]
        (source,) = [
            json.loads(s) for (s,) in conn.execute("SELECT record FROM sources")
        ]
        jobs = [json.loads(s) for (s,) in conn.execute("SELECT record FROM jobs")]
    assert (
        source["sha256"] == FILES["sample_input_0.tif"]
        and source["source_kind"] == "native"
    )
    assert source["metadata"]["levels"][0]["calibration"] is None
    assert (
        result["source_id"] == source["id"]
        and result["source_sha256"] == source["sha256"]
    )
    assert (
        result["kind"] == "embryo-boundary-probability-3d"
        and result["parent_id"] is None
    )
    p = result["provenance"]
    assert (
        p["selection"] == SELECTION and p["series"] == 0 and p["geometry"] == GEOMETRY
    )
    assert (
        p["embryo_membrane_confirmed"] is True
        and p["measurements"] == p["measurement_channels"] == []
    )
    req = {
        "source_id": source["id"],
        "source_sha256": source["sha256"],
        "series": 0,
        "selection": SELECTION,
        "embryo_membrane_confirmed": True,
    }
    for job in jobs:
        assert job["operation"] in (
            "embryo_boundary_preview",
            "embryo_boundary_predict",
        )
        assert job["request"] == {"source_id": source["id"], "task_request": req}
        if job["operation"] == "embryo_boundary_preview" or job["state"] == "cancelled":
            assert job["result_ids"] == []
    (saved,) = [
        j
        for j in jobs
        if j["operation"] == "embryo_boundary_predict" and j["state"] == "succeeded"
    ]
    assert saved["id"] == p["job_id"] and saved["result_ids"] == [result["id"]]
    receipt = p["embryo_boundary"]
    assert (
        receipt["checkpoint_sha256"] == MODEL_SHA256
        and receipt["model_id"] == "mouse-embryo-live-3d"
    )
    assert (
        receipt["model_spacing_um_zyx"] == [1.0, 0.2, 0.2]
        and receipt["sample"]["output_geometry"] == GEOMETRY
    )
    assert (
        receipt["sample"]["source_geometry"] == GEOMETRY
        and receipt["sample"]["resampled"] is False
    )
    assert (
        p["intensity_layers"]["raw"]["measured"] is True
        and p["intensity_layers"]["image"]["measured"] is False
    )
    assert set(result["arrays"]) == set(expected)
    loaded = {}
    for field, descriptor in result["arrays"].items():
        sha = descriptor["sha256"]
        assert re.fullmatch("[a-f0-9]{64}", sha)
        file = folder / "artifacts" / (sha + ".npy")
        assert file_hash(file) == sha and file.stat().st_size == descriptor["bytes"]
        a = np.load(file, allow_pickle=False)
        assert a.shape == SHAPE and a.dtype == np.float32 and np.isfinite(a).all()
        assert (
            numeric_hash(a)
            == receipt["raw_zyx_sha256" if field == "raw" else "probability_zyx_sha256"]
        )
        loaded[field] = a
    np.testing.assert_array_equal(loaded["raw"], expected["raw"])
    assert receipt["input_bczyx_sha256"] == numeric_hash(expected["raw"])
    assert loaded["image"].min() >= 0 and loaded["image"].max() <= 1
    error = np.abs(loaded["image"].astype(np.float64) - expected["image"])
    # Absolute probability-point limits across CPU kernels on the pinned publisher example.
    assert error.max() <= 1e-4 and error.mean() <= 5e-6
    return loaded, {
        "id": result["id"],
        "revision_hash": result["revision_hash"],
        "source_id": source["id"],
        "job_id": saved["id"],
        "voxels": int(error.size),
        "raw_zyx_sha256": numeric_hash(loaded["raw"]),
        "probability_zyx_sha256": numeric_hash(loaded["image"]),
        "max_abs_error": float(error.max()),
        "mean_abs_error": float(error.mean()),
        "rmse": float(np.sqrt(np.mean(error**2))),
    }


def planes(folder, arrays):
    digests = {}
    for field, array in arrays.items():
        for z in (0, 16, 31):
            plane = array[z].astype(np.float64)
            if field == "raw":
                plane = (plane - plane.min()) / (plane.max() - plane.min())
            gray = np.rint(plane * 255).astype("uint8")
            rgb = np.repeat(gray[..., None], 3, axis=-1)
            name = f"{field}-z{z}.png"
            with Image.open(folder / name) as image:
                assert image.format == "PNG" and image.size == (128, 128)
                np.testing.assert_array_equal(np.asarray(image.convert("RGB")), rgb)
            digests[name] = numeric_hash(rgb)
    return digests


def main():
    if not __debug__:
        raise ValueError("Run the verifier with Python assertions enabled")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--reference", type=Path, required=True)
    parser.add_argument("--study", type=Path)
    parser.add_argument("--views", type=Path)
    args = parser.parse_args()
    expected = reference(args.reference)
    report = {
        "files": FILES,
        "geometry": GEOMETRY,
        "selection": SELECTION,
        "shape_zyx": list(SHAPE),
        "upstream_array_sha256": {key: numeric_hash(a) for key, a in expected.items()},
    }
    if args.study:
        retained, report["study"] = verify_study(args.study, expected)
        if args.views:
            report["display_rgb_sha256"] = planes(args.views, retained)
    elif args.views:
        parser.error("--views requires the corresponding --study")
    print(json.dumps(report, allow_nan=False))


if __name__ == "__main__":
    main()
