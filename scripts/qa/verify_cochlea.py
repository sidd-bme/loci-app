"""Offline public CochleaNet v0 replay, gallery rendering and fixture export.

Run one release per fresh process. See docs/design/ZOO_COCHLEA.md for the
five required files plus the lossless TIFF sample. No model code is loaded.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import math
import os
import platform
import time
import uuid
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from xml.etree import ElementTree
from zipfile import ZIP_STORED, ZipFile

import numpy as np
import tifffile
import yaml
from loci_engine import zoo_cochlea as cochlea
from loci_engine import zoo_cochlea_network as graph
from loci_engine.pinned_checkpoint import PinnedCheckpoint
from PIL import Image, features

# The authenticated descriptors bind the hashes of the NPYs, TIFF and weights.
# Independently bind each accompanying README, which identifies its test stain.
PINS = {
    "content-fish": (
        "9c38fdab97f416b6304048ae0ae9309d8d21231448f03106f25e9416ba2daaab",
        "aa3ba706bb7f5e6503923d4002346f955a8fcfc4275a6a9e478548ff20a933c0",
    ),
    "knowledgeable-mouse": (
        "6f2e7f3c1ad207f63a7c30520efd75f68425f9a6218fa19d111a51be19d36140",
        "551a4f491e728428155ad77115ad41f142c032f8ef7b8022e2b4f7c36bfef3b8",
    ),
    "confused-cow": (
        "62becd8e3f1a01c155818acbd1cbff98438ebcdff916f4572d47fe0a15d315dc",
        "839281b3d9a5ea5b8b39e0a99f760e76cebfe2a3ac8c2c14cd5250bbbb7ee739",
    ),
    "nervous-shark": (
        "1d570ab134786d4eeb48bbb23920a8625ff6077915ef4b34bc67d8ff58e506db",
        "964be13b737dfc520339155905c429dcad83612a049a4e96fc6deb93f15a2784",
    ),
    "loyal-ant": (
        "9306967b8da1e73409f2b37954506dd208fcf3e73a901fe9df688b6879839613",
        "73fc00198a548280714a7ced57b5d4cf6f48e98451bd351702bd0859de884bab",
    ),
}
DOI = "https://doi.org/10.1016/j.ymthe.2026.10.025"
ARCHITECTURE = "2f3fdc10ca7922afa377250e7622326f4285b94ef7fc90bff09c171cffe1f349"


def sha(data):
    return hashlib.sha256(data).hexdigest()


def checked(path, digest, limit):
    with path.open("rb") as stream:
        data = stream.read(limit + 1)
    if len(data) > limit or sha(data) != digest:
        raise ValueError(f"Wrong published file: {path.name}")
    return data


def descriptor(folder, model):
    rdf_hash, readme_hash = PINS[model.artifact_id]
    rdf = yaml.safe_load(checked(folder / "rdf.yaml", rdf_hash, 32768))
    checked(folder / "README.md", readme_hash, 8192)
    source, target = rdf["inputs"][0], rdf["outputs"][0]
    info = rdf["weights"]["pytorch_state_dict"]
    arch = info["architecture"]
    params = arch["kwargs"]
    if (
        rdf["license"] != model.terms
        or info["sha256"] != model.sha256
        or info["source"] != model.filename
        or arch["sha256"] != ARCHITECTURE
        or tuple(target["axes"][1]["channel_names"]) != model.outputs
        or tuple(a["halo"] for a in target["axes"][2:]) != model.halo
        or params["out_channels"] != len(model.outputs)
        or params["final_activation"]
        != ("Sigmoid" if len(model.outputs) == 3 else None)
        or params.get("scale_factors", [[2, 2, 2]] * 4)
        != [[model.first_z_stride, 2, 2]] + [[2, 2, 2]] * 3
        or [step["id"] for step in source["preprocessing"]]
        != ["ensure_dtype", "zero_mean_unit_variance", "ensure_dtype"]
        or source["preprocessing"][1]["kwargs"]["axes"] != ["z", "y", "x"]
    ):
        raise ValueError("Release identity or decoding mismatch")
    for spec in (source, target):
        if [a.get("id", a["type"]) for a in spec["axes"]] != [
            "batch",
            "channel",
            "z",
            "y",
            "x",
        ]:
            raise ValueError("Wrong tensor axes")
        axes = spec["axes"][2:]
        if tuple(a["scale"] for a in axes) != model.reference_spacing_um or any(
            a["unit"] != "micrometer" for a in axes
        ):
            raise ValueError("Wrong grid")
    hashes = {"rdf.yaml": rdf_hash, "README.md": readme_hash}
    for item in (source["test_tensor"], target["test_tensor"], source["sample_tensor"]):
        hashes[item["source"]] = item["sha256"]
    return source["axes"][1]["channel_names"][0], hashes


def tensor(folder, name, hashes, shape):
    data = checked(folder / name, hashes[name], 128 + 4 * math.prod(shape))
    result = np.load(io.BytesIO(data), allow_pickle=False)
    if (
        result.shape != shape
        or result.dtype != np.float32
        or not np.isfinite(result).all()
    ):
        raise ValueError("Invalid public reference")
    result.setflags(write=False)
    return result[0]


def fixture(folder, path, model, channel, hashes):
    """Rewrap the publisher's raw float32 BCZYX tensor using its explicit RDF axes."""
    raw = tensor(folder, "test_input.npy", hashes, (1, 1, *model.shape))[0]
    sample = checked(
        folder / "sample_input.tif", hashes["sample_input.tif"], raw.nbytes
    )
    np.testing.assert_array_equal(
        tifffile.imread(io.BytesIO(sample), maxworkers=1), raw[None, None], strict=True
    )
    np.testing.assert_array_equal(
        raw.astype("uint16").astype("float32"), raw, strict=True
    )
    meta = {
        "axes": "ZYX",
        "Channel": {"Name": [channel]},
        "UUID": f"urn:uuid:{uuid.uuid5(uuid.NAMESPACE_URL, model.source('test_input.npy'))}",
        "Name": f"CochleaNet {model.artifact_id} v0 test input",
    }
    for axis, step in zip("ZYX", model.reference_spacing_um, strict=True):
        meta["PhysicalSize" + axis] = step
        meta["PhysicalSize" + axis + "Unit"] = "µm"
    tifffile.imwrite(path, raw, ome=True, photometric="minisblack", metadata=meta)
    with tifffile.TiffFile(path) as saved:
        if saved.series[0].axes != "ZYX" or not saved.is_ome:
            raise ValueError("Missing ZYX registration")
        pixels = ElementTree.fromstring(saved.ome_metadata).find(".//{*}Pixels")
        if (
            pixels.find("{*}Channel").get("Name") != channel
            or any(pixels.get(f"PhysicalSize{a}Unit") != "µm" for a in "ZYX")
            or tuple(float(pixels.get(f"PhysicalSize{a}")) for a in "ZYX")
            != model.reference_spacing_um
        ):
            raise ValueError("OME fixture calibration or channel mismatch")
        np.testing.assert_array_equal(saved.asarray(maxworkers=1), raw, strict=True)
    return raw


def reduced_reference(model, checkpoint, raw):
    """Check all numeric spans and an independent dense graph on a central sub-block.

    Smaller than a supported input. This isolates the streaming implementation
    from the full-grid check against the actual publisher's output.
    """
    import torch
    from torch.nn import functional as f

    if sha(checkpoint) != model.sha256:
        raise ValueError("Wrong checkpoint")
    ribbon = model.artifact_id == "loyal-ant"
    index_digest = (
        "4bd4465701bff2b658fd8fb6c0211c7b2dc28186fd192cb3ec6340f30a4ba198"
        if ribbon
        else "6e3f1c9d6c874c628ded7b63b686e9858087d1243cbe7ac96ac074191a8dcfe0"
    )
    z, y, x = (n // 2 for n in model.shape)
    crop = raw[z - 8 : z + 8, y - 16 : y + 16, x - 16 : x + 16].copy()
    field = torch.from_numpy((crop - crop.mean()) / (crop.std() + np.float32(1e-6)))[
        None, None
    ]
    # Build the dense graph directly from ZIP data/0 .. data/45. Validate
    # the inert index as bytes only. Never invoke any archive instructions.
    used = set()
    with ZipFile(io.BytesIO(checkpoint)) as archive:
        if (
            len(archive.infolist()) != 52
            or sha(archive.read("weights/data.pkl")) != index_digest
            or archive.read("weights/byteorder") != b"little"
        ):
            raise ValueError("Unexpected state dictionary")

        def read(index, shape):
            member = archive.getinfo(f"weights/data/{index}")
            if member.compress_type != ZIP_STORED or member.file_size != 4 * math.prod(
                shape
            ):
                raise ValueError("Unsupported tensor storage")
            used.add(index)
            return torch.from_numpy(
                np.frombuffer(archive.read(member), "<f4").reshape(shape).copy()
            )

        def apply(a, i, count, k=3):
            weight = read(i * 2, (count, a.shape[1], k, k, k))
            bias = read(i * 2 + 1, (count,))
            direct = graph._layer(checkpoint, ribbon, i, a.shape[1], count)
            if not torch.equal(direct[0], weight) or not torch.equal(direct[1], bias):
                raise ValueError(f"Wrong numeric byte range in layer {i}")
            return f.conv3d(a, weight, bias, padding=k // 2)

        def block(a, depth, width):
            a = apply(f.instance_norm(a), 2 * depth, width).relu()
            return apply(f.instance_norm(a), 2 * depth + 1, width).relu()

        a = field
        skips = []
        for i, width in enumerate([32, 64, 128, 256]):
            skip = block(a, i, width)
            skips.append(skip)
            pool = (
                (1, 2, 2)
                if i == 0 and model.artifact_id in {"loyal-ant", "nervous-shark"}
                else 2
            )
            a = f.max_pool3d(skip, pool)
        a = block(a, 4, 512)
        for i, skip in enumerate(reversed(skips)):
            up = f.interpolate(
                a, size=skip.shape[2:], mode="trilinear", align_corners=False
            )
            projected = apply(up, 18 + i, skip.shape[1], 1)
            a = block(torch.cat((projected, skip), dim=1), 5 + i, skip.shape[1])
        dense = apply(a, 22, 1 if ribbon else 3, 1)
    if used != set(range(46)):
        raise ValueError("Incomplete storage audit")
    actual = graph.forward(model, checkpoint, field, lambda: None)
    torch.testing.assert_close(actual, dense, rtol=1e-4, atol=1e-4)
    return {
        "shapeZYX": crop.shape,
        "maxLogitError": (actual - dense).abs().max().item(),
    }


def compare(model, result, expected):
    if tuple(result) != model.outputs:
        raise ValueError("Wrong channel order")
    errors = {}
    for (name, a), b in zip(result.items(), expected, strict=True):
        if (
            a.shape != model.shape
            or a.dtype != np.float32
            or not np.isfinite(a).all()
            or not a.flags.c_contiguous
        ):
            raise ValueError("Invalid field")
        if name == "synapse_heatmap":
            if a.min() >= 0 or a.max() <= 1:
                raise ValueError("Missing signed heatmap range")
        elif a.min() < 0 or a.max() > 1:
            raise ValueError("Invalid distance or foreground range")
        difference = np.abs(a.astype(float) - b)
        if difference.max() > 1e-4 or difference.mean() > 1e-6:
            raise ValueError(f"Outside numerical tolerance for {name}")
        errors[name] = {
            "voxels": a.size,
            "maxAbs": float(difference.max()),
            "meanAbs": float(difference.mean()),
            "range": [float(a.min()), float(a.max())],
            "resultSha256": sha(a),
            "referenceSha256": sha(b),
        }
    return errors


# Z, Y, X, side, low, high, asinh scale. All indices are zero-based.
DISPLAY = {
    "content-fish": (32, 0, 0, 256, 101, 2850, 150),
    "confused-cow": (16, 48, 4, 160, 168, 11700, 1100),
    "knowledgeable-mouse": (34, 0, 0, 256, 230, 610, 280),
    "nervous-shark": (14, 0, 0, 128, 1900, 27600, 18000),
    "loyal-ant": (24, 64, 64, 128, 118, 748, 110),
}
MIT = """MIT License

CochleaNet package authors: Lennart Roos, Aleyna Miraç Diniz, Elisabeth Koert,
Martin Schilling, Mara Uhl, Anupriya Thirumalai, Mostafa Aakhte, Kathrin Kusch,
Jan Huisken, Tobias Moser and Constantin Pape.

Permission is hereby granted, free of charge, to any person obtaining
a copy of this software and associated documentation files (the
"Software"), to deal in the Software without restriction, including
without limitation the rights to use, copy, modify, merge, publish,
distribute, sublicense, and/or sell copies of the Software, and to
permit persons to whom the Software is furnished to do so, subject to
the following conditions:

The above copyright notice and this permission notice shall be
included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND,
EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT.
IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY
CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT,
TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE
SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE."""


def write_json(path, record):
    path.write_text(
        json.dumps(record, ensure_ascii=False, allow_nan=False, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )


def gallery(path, model, raw, scores, channel, hashes):
    import torch

    z, y, x, side, low, high, scale = DISPLAY[model.artifact_id]
    region = np.s_[z, y : y + side, x : x + side, None]
    u = (raw[region].astype(float) - low) / scale
    gray = np.clip(np.arcsinh(u) / np.arcsinh((high - low) / scale), 0, 1)
    base = gray * [0.75, 0.82, 0.98]
    score = scores[model.outputs[0]][region].astype(float)
    if model.outputs == ("synapse_heatmap",):
        alpha = np.arcsinh(abs(score) / 0.08) / np.arcsinh(5 / 0.08)
        color = np.where(score > 0, [1, 0.57, 0.08], [0.15, 0.55, 1])
        rgb = 0.65 * base * (1 - alpha) + alpha * color
        target = "Signed ribbon heatmap"
        tint = "Amber shows positive heatmap values and blue shows negative values."
        limit = "Adjacent peaks can merge. The signed heatmap gives neither locations nor counts."
    else:
        ihc = model.artifact_id in {"content-fish", "confused-cow"}
        color = np.array([0.07, 0.87, 0.81] if ihc else [1, 0.52, 0.12])
        rgb = 0.73 * base * (1 - 0.56 * score) + 0.74 * score * color
        target = "Inner hair cell score" if ihc else "Spiral ganglion soma score"
        tint = (
            "Turquoise" if ihc else "Amber"
        ) + " shows unthresholded foreground scores."
        limit = "Touching cells may merge. The scores do not identify individual cells or counts."
    original = np.broadcast_to(gray, rgb.shape)
    path.mkdir()
    files = {}
    for name, pixels in (("original", original), ("overlay", rgb), ("thumbnail", rgb)):
        if (
            pixels.shape != (side, side, 3)
            or not 0 <= pixels.min() <= pixels.max() <= 1
        ):
            raise ValueError("Display range or crop error")
        data = np.rint(255 * pixels).astype("uint8")
        file = path / f"{name}.webp"
        Image.fromarray(data).save(file, format="WEBP", lossless=True, method=6)
        with Image.open(file) as decoded:
            np.testing.assert_array_equal(np.asarray(decoded), data, strict=True)
        files[file.name] = {
            "sha256": sha(file.read_bytes()),
            "dimensionsXY": [side, side],
        }
    label = {"MyosinVIIa": "Myosin VIIa", "PV": "Parvalbumin"}.get(channel, channel)
    write_json(
        path / "credit.json",
        {
            "modelId": model.profile_id,
            "modelVersion": f"BioImage.IO {model.artifact_id} v0 · CochleaNet 1",
            "kind": "prediction",
            "subject": f"{label} in a cleared cochlea, light-sheet fluorescence.",
            "attribution": (
                f"Lennart Roos, Aleyna Miraç Diniz et al. (2026), CochleaNet {model.artifact_id}. "
                "Loci selected a native XY view, adjusted display contrast and rendered the scores."
            ),
            "imageLicense": model.terms,
            "licenseUrl": "https://opensource.org/license/mit/",
            "licenseNotice": MIT,
            "sourceUrl": f"https://bioimage.io/#/artifacts/{model.artifact_id}/{model.version}",
            "sourceAssetUrl": model.source("test_input.npy"),
            "sourceFiles": hashes,
            "sourceScope": (
                "The test tensor and matching TIFF are part of the MIT BioImage.IO package. "
                "The sample identity and independence from training are unverified."
            ),
            "publicationUrl": DOI,
            "modelPublicationUrl": DOI,
            "imageLabel": f"{label} fluorescence",
            "comparisonLabel": target,
            "displayTransform": (
                f"Native {side} × {side} XY view at X {x}, Y {y}, Z {z} (zero-based). "
                "Grayscale uses an asinh window "
                f"from {low} to {high} with scale {scale}. {tint} No projection or resampling."
            ),
            "predictionOrigin": (
                "Loci ran the pinned 3D U-Net on the complete test block. "
                f"Review edges against the raw signal. {limit}"
            ),
            "modelLicense": model.terms,
            "modelArtifactId": model.artifact_id,
            "modelUrl": model.rdf_url,
            "modelSource": model.url,
            "modelRdfSha256": hashes["rdf.yaml"],
            "modelCheckpointSha256": model.sha256,
            "modelWeightsBytes": model.bytes,
            "sourceAxes": "BCZYX",
            "sourceShape": [1, 1, *model.shape],
            "sourceDtype": "float32",
            "sourceSpacingZYXum": model.reference_spacing_um,
            "calibrationSource": "Test input axes declared in the BioImage.IO v0 descriptor.",
            "inputPixelSha256": sha(raw),
            "scoreSha256": {key: sha(value) for key, value in scores.items()},
            "zeroBasedZ": z,
            "cropYXHW": [y, x, side, side],
            "processing": model.processing,
            "reproduction": (
                "scripts/qa/verify_cochlea.py renders C-order ZYX float32 volumes. "
                "Display RGB is rounded to nearest even and encoded losslessly. "
                "The thumbnail duplicates the overlay."
            ),
            "runtimeVersions": {
                "python": platform.python_version(),
                "machine": platform.machine(),
                "numpy": np.__version__,
                "torch": str(torch.__version__),
                "torchGit": torch.version.git_version,
                "Pillow": Image.__version__,
                "libwebp": features.version("webp"),
                "tifffile": tifffile.__version__,
            },
            "device": "cpu",
            "threads": 1,
            "files": files,
        },
    )


def run(folder, out, model, uint16):
    channel, hashes = descriptor(folder, model)
    out.mkdir(parents=True)
    image_path = out / "raw.ome.tif"
    raw = fixture(folder, image_path, model, channel, hashes)
    original_digest = sha(raw)
    with (
        TemporaryDirectory(dir=out) as home,
        patch.dict(os.environ, {"LOCI_MODEL_HOME": home}),
    ):
        pin = PinnedCheckpoint(
            model.profile_id, model.filename, model.bytes, model.sha256
        )
        pin.install((folder / model.filename).absolute())
        if not pin.ready():
            raise ValueError("Managed checkpoint verification failed")
        checkpoint = pin.read()
    source = raw.astype("uint16") if uint16 else raw
    source.setflags(write=False)
    before = sha(source)
    started = time.monotonic()
    scores = cochlea.predict(model.profile_id, checkpoint, source)
    duration = time.monotonic() - started
    if sha(source) != before or sha(raw) != original_digest:
        raise ValueError("Changed input")
    expected = tensor(
        folder, "test_output.npy", hashes, (1, len(model.outputs), *model.shape)
    )
    errors = compare(model, scores, expected)
    del expected
    import torch

    torch.set_num_threads(1)
    with torch.inference_mode():
        audit = reduced_reference(model, checkpoint, raw)
    if not uint16:
        gallery(out / model.profile_id, model, raw, scores, channel, hashes)
    report = {
        "profile": model.profile_id,
        "checkpointSha256": sha(checkpoint),
        "files": hashes,
        "inputSha256": before,
        "dtype": source.dtype.name,
        "rawOmeTiffSha256": sha(image_path.read_bytes()),
        "seconds": duration,
        "errors": errors,
        "denseReference": audit,
    }
    write_json(out / "report.json", report)
    print(json.dumps(report, allow_nan=False))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inputs", type=Path, required=True)
    parser.add_argument("--model", choices=cochlea.MODELS, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument(
        "--uint16", action="store_true", help="Test the exact integer representation"
    )
    args = parser.parse_args()
    spec = cochlea.MODELS[args.model]
    run(args.inputs / spec.artifact_id, args.out, spec, args.uint16)
