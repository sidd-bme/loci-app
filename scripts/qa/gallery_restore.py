"""Replay the five CAREamics gallery comparisons offline on one CPU thread.

Use the engine Python with PYTHONPATH=engine/src and the reference fixture tree
from docs/design/ZOO_RESTORATION.md (--root). Supply the two credited TIFF
members under the --alternates root as <Zenodo record number>/<basename>.
No network or archive extraction. By default check the bundled WebPs. Use
--output to render the same five directories into a new folder instead.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import tempfile
from pathlib import Path

import numpy as np
import tifffile
import torch
from loci_engine import zoo_restore
from loci_engine.export import _rename_noreplace
from PIL import Image
from zoo_restore_reference import ORIGINALS, check_descriptor, verified

EXAMPLES = Path(__file__).resolve().parents[2] / "desktop/src/renderer/model-zoo/examples"
SEM = "21028053/validation.tif"
HAGEN = "10925855/noisy.tiff"
MOUSE = "11456029/data.tif"
CONVALLARIA = "5156913/20190520_tl_25um_50msec_05pc_488_130EM_Conv.tif"
ALTERNATES = {
    MOUSE: (15_997_836, "ab05184c242fdfe4f3889a461ff2ede13e1c0f13d27c558d0008d52ce6ed21c1"),
    CONVALLARIA: (
        210_110_726,
        "14b54bae1b0dfebc7279830e285aabaa3f460a98ab50ceaa3cddcc4121f9464c",
    ),
}
FIELDS = {
    "n2v2-sem-torch": SEM,
    "n2v-sem-torch": SEM,
    "n2v-hagen-torch": HAGEN,
    "n2v-mouse-nuclei-torch": MOUSE,
    "structn2v-convallaria-torch": CONVALLARIA,
}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def read_plane(root, alternates, name, credit):
    if name in ALTERNATES:
        path, pin = alternates / name, ALTERNATES[name]
    else:
        path, pin = root / "originals" / name, ORIGINALS[name]
    record, filename = name.split("/")
    if (
        credit["sourceFiles"] != {filename: pin[1]}
        or credit["sourceUrl"] != f"https://doi.org/10.5281/zenodo.{record}"
        or credit["licenseUrl"] != "https://creativecommons.org/licenses/by/4.0/"
    ):
        raise ValueError(f"Unrecognized gallery source or licence for {name}")
    selection = credit["selection"]
    with tifffile.TiffFile(io.BytesIO(verified(path, *pin))) as tif:
        series = tif.series[0]
        if (
            series.axes != selection["sourceTIFFAxes"]
            or list(series.shape) != selection["sourceShape"]
            or not 0 <= selection["page"] < len(tif.pages)
        ):
            raise ValueError(f"Unexpected TIFF geometry for {name}")
        image = tif.pages[selection["page"]].asarray(maxworkers=1)
    if str(image.dtype) != selection["dtype"] or digest(image.tobytes()) != credit["planeSha256"]:
        raise ValueError(f"Unexpected scalar YX plane for {name}")
    return image


def render(plane, table):
    # One global intensity-to-sRGB lookup table for both sides, including the thumbnail.
    levels, *channels = np.asarray(table, dtype=np.float64).T
    if (
        len(channels) != 3
        or not np.isfinite(table).all()
        or not np.all(np.diff(levels) > 0)
        or np.min(channels) < 0
        or np.max(channels) > 255
        or np.any(np.diff(channels) < 0)
        or not levels[0] <= plane.min() <= plane.max() <= levels[-1]
    ):
        raise ValueError("Invalid display table or crop outside the recorded intensity window")
    rgb = np.stack([np.interp(plane, levels, channel) for channel in channels], axis=-1)
    pixels = np.rint(rgb).astype(np.uint8)
    buffer = io.BytesIO()
    Image.fromarray(pixels).save(buffer, format="WEBP", lossless=True, method=6)
    buffer.seek(0)
    with Image.open(buffer) as decoded:
        np.testing.assert_array_equal(np.asarray(decoded), pixels, strict=True)
    return buffer.getvalue()


def reproduce(root, alternates, model_id):
    credit_bytes = (EXAMPLES / model_id / "credit.json").read_bytes()
    credit = json.loads(credit_bytes)
    model = zoo_restore.RESTORERS[model_id]
    if (
        credit["kind"] != "prediction"
        or credit["modelId"] != model_id
        or credit["modelWeightsUrl"] != model.url
        or credit["modelWeightsSha256"] != model.sha256
        or credit["modelDescriptorSha256"] != model.rdf_sha256
        or credit["modelPackageUrl"] != model.rdf_url
    ):
        raise ValueError(f"Incorrect checkpoint binding for {model_id}")
    check_descriptor(root, model)
    image = read_plane(root, alternates, FIELDS[model_id], credit)
    weights = root / "inputs" / model.artifact_id / "weights.pth"
    # Preserve context and pooling phase. Cropping the model input changes the result.
    estimate = zoo_restore.predict_field(model_id, weights, image)
    if (
        estimate.shape != image.shape
        or estimate.dtype != np.float32
        or digest(estimate.tobytes()) != credit["predictionFloat32YXSha256"]
        or digest(image.tobytes()) != credit["planeSha256"]
    ):
        raise ValueError(f"Whole-field replay mismatch for {model_id}")
    y, x, height, width = credit["cropYXHW"]
    if not (0 <= y < y + height <= image.shape[0] and 0 <= x < x + width <= image.shape[1]):
        raise ValueError(f"Invalid native crop for {model_id}")
    media = {}
    for slot, filename, plane in (
        ("source", "original.webp", image),
        ("estimate", "overlay.webp", estimate),
    ):
        crop = plane[y : y + height, x : x + width]
        if [float(crop.min()), float(crop.max())] != credit["cropRanges"][slot]:
            raise ValueError(f"Incorrect {slot} range for {model_id}")
        media[filename] = render(crop, credit["displayIntensityRGB"])
    media["thumbnail.webp"] = media["overlay.webp"]
    files = {
        name: {"sha256": digest(payload), "dimensionsXY": [width, height]}
        for name, payload in media.items()
    }
    if media["original.webp"] == media["overlay.webp"] or files != credit["files"]:
        raise ValueError(f"Display replay mismatch for {model_id}")
    return {"credit.json": credit_bytes, **media}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", required=True, type=Path, help="Absolute reference fixture root")
    parser.add_argument("--alternates", required=True, type=Path, help="Absolute TIFF root")
    parser.add_argument("--output", type=Path, help="New output directory instead of verification")
    args = parser.parse_args()
    torch.set_num_interop_threads(1)
    torch.set_num_threads(1)
    results = {key: reproduce(args.root, args.alternates, key) for key in FIELDS}
    first, second = (results[key] for key in ("n2v2-sem-torch", "n2v-sem-torch"))
    if (
        first["original.webp"] != second["original.webp"]
        or first["overlay.webp"] == second["overlay.webp"]
    ):
        raise ValueError("Expected two distinct SEM estimates on the same source crop")
    if args.output:
        with tempfile.TemporaryDirectory(dir=args.output.parent) as scratch:
            stage = Path(scratch) / "examples"
            stage.mkdir()
            for key, files in results.items():
                (stage / key).mkdir()
                for name, payload in files.items():
                    (stage / key / name).write_bytes(payload)
            _rename_noreplace(stage, args.output)
    else:
        for key, files in results.items():
            for name, expected in files.items():
                if (EXAMPLES / key / name).read_bytes() != expected:
                    raise ValueError(f"Bundled gallery mismatch for {key}/{name}")
    print(f"Reproduced {len(results)} registered pairs and their thumbnails on one CPU thread.")


if __name__ == "__main__":
    main()
