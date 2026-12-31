"""Offline GAT Hu reference replay and gallery generator. See docs/design/ZOO_ENTERIC.md.

Use the pinned, original files under ASSETS. Omit --out to compare against the
bundled gallery. No network, TensorFlow model, macro or training code is used.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

import h5py
import numpy as np
import PIL
import skimage
import tifffile
from loci_engine import instanseg_backend as runtime
from loci_engine import render
from loci_engine import zoo_enteric as hu
from loci_engine import zoo_enteric_network as graph
from PIL import Image

MODEL = hu.MODELS[hu.HU]
ARCHIVE = "2D_enteric_neuron.bioimage.io.model.zip"
IMAGE = "ms_28_wk_colon_DAPI_nNOS_Hu_10X.tif"
IMAGE_SHA = "8e44d96178e38f5f9c2dcea3b1ed96c8af40012f611d67a041d1924d20455d86"
CROP = (342, 602, 432, 640)
CROP_SHA = "0b8d7645db82c176b5f8464ec4f02f63fcd87d7c8fd5b81687a06c251cfa0d6b"
LABEL_SHA = "f8b1146506ab6f4ba6a7393537c01f33dab4f462b7dedea67f019bf4657e9f1c"
RDF_SHA = "06459110d593a41e933dabc3687cab823235b6e968b823f99934e668f0481c69"
INPUT_SHA = "938225545ca174a5245c3c10405f54850f5a47ac57b25390462c201604177125"
OUTPUT_SHA = "04dacdac61cc78a23146b536d81b349fb755d180800aca121e534ba68138a1fc"
GALLERY = Path(__file__).resolve().parents[2] / "desktop/src/renderer/model-zoo/examples" / hu.HU


def sha(data):
    return hashlib.sha256(data).hexdigest()


def pinned(path, length, expected):
    with path.open("rb") as f:
        data = f.read(length + 1)
    if len(data) != length or sha(data) != expected:
        raise ValueError(f"Unexpected replay input {path.name}")
    return data


def audit(payload):
    """Independently verify all 38 byte spans against named, unfiltered HDF5 data."""
    with h5py.File(io.BytesIO(payload), "r") as h:
        tensors = {}

        def collect(key, obj):
            if isinstance(obj, h5py.Dataset):
                tensors[key] = obj

        h.visititems(collect)
        for name, cin, cout, kernel, bias in graph.LAYERS:
            inner = name if name.startswith("conv2d_") else name + "_2"
            k = 1 if name in ("prob", "dist") else 3
            for key, offset, shape in (
                ("kernel", kernel, (k, k, cin, cout)),
                ("bias", bias, (cout,)),
            ):
                ds = tensors.pop(f"{name}/{inner}/{key}:0")
                if (
                    ds.dtype.str != "<f4"
                    or ds.shape != shape
                    or ds.id.get_offset() != offset
                    or ds.chunks is not None
                    or ds.external
                    or ds.is_virtual
                    or ds.id.get_create_plist().get_nfilters()
                    or ds[...].tobytes() != payload[offset : offset + ds.nbytes]
                ):
                    raise ValueError(f"GAT span mismatch for {name} {key}")
        if tensors or len(graph.LAYERS) != 19:
            raise ValueError("Incomplete GAT weight audit")


def reference(checkpoint, torch):
    weights = hu._weights(MODEL, checkpoint)
    audit(weights)
    with ZipFile(io.BytesIO(checkpoint)) as archive:

        def member(name, expected):
            b = archive.read(f"{ARCHIVE[:-4]}/{name}")
            if sha(b) != expected:
                raise ValueError(f"Unexpected publisher member {name}")
            return b

        member("rdf.yaml", RDF_SHA)
        raw = np.load(io.BytesIO(member("test_input.npy", INPUT_SHA)), allow_pickle=False)
        ref = np.load(io.BytesIO(member("test_output.npy", OUTPUT_SHA)), allow_pickle=False)
    if (
        raw.shape != (188, 209)
        or raw.dtype != np.uint16
        or ref.shape != (97, 188, 209)
        or ref.dtype != np.float32
    ):
        raise ValueError("Unexpected publisher tensor layout")
    image = hu._normalize(MODEL, raw)
    np.testing.assert_array_equal(
        image, ((raw.astype(np.float64) - 299) / (58330 - 299 + 1e-6)).astype(np.float32)
    )
    pred = np.full_like(ref, np.nan)
    visits = np.zeros(raw.shape, np.uint8)
    oracle_tiles = []

    def check():
        pass

    with runtime._EXECUTION_LOCK, runtime._torch_cpu_execution(torch), torch.device("cpu"):
        forward = graph.network(torch, weights, check)
        for y, x, h, w, core in hu._tiles(torch, image, forward, check):
            ys, xs = slice(y, y + h), slice(x, x + w)
            visits[ys, xs] += 1
            # StarDist TF export inserts zero scores on alternate pixels and
            # replicates the radii. Phase is local to the last tile at an edge.
            pred[0, ys, xs] = 0
            pred[0, ys, xs][::2, ::2] = core[0]
            rays = core[1:].repeat(2, axis=1).repeat(2, axis=2)
            pred[1:, ys, xs] = rays[:, :h, :w]
            oracle_tiles.append((y, x, h, w, ref[:, ys, xs][:, ::2, ::2]))
    np.testing.assert_array_equal(visits, 1)
    np.testing.assert_allclose(pred[0], ref[0], atol=1e-5, rtol=0, equal_nan=False)
    np.testing.assert_allclose(pred[1:], ref[1:], atol=1e-4, rtol=0, equal_nan=False)
    np.testing.assert_array_equal(pred[0] > hu.PROBABILITY, ref[0] > hu.PROBABILITY)
    oracle = hu._instances(oracle_tiles, raw.shape, check)
    labels = hu.predict(hu.HU, checkpoint, raw)["labels"]
    np.testing.assert_array_equal(oracle, labels)
    errors = np.abs(pred - ref)
    return {
        "inputShapeYX": list(raw.shape),
        "outputShapeCYX": list(ref.shape),
        "weightSpans": 38,
        "testInputSha256": INPUT_SHA,
        "testOutputSha256": OUTPUT_SHA,
        "scoreMaxAbsError": float(errors[0].max()),
        "scoreMeanAbsError": float(errors[0].mean(dtype=np.float64)),
        "rayMaxAbsErrorPixels": float(errors[1:].max()),
        "rayMeanAbsErrorPixels": float(errors[1:].mean(dtype=np.float64)),
        "thresholdDisagreements": 0,
        "lociLabelsFromBothTensors": int(np.count_nonzero(np.unique(labels))),
        "lociLabelPixelDisagreements": 0,
    }


def field(assets):
    data = pinned(assets / IMAGE, 9_185_973, IMAGE_SHA)
    with tifffile.TiffFile(io.BytesIO(data)) as tif:
        s = tif.series[0]
        if (
            s.axes != "CYX"
            or s.shape != (3, 1040, 1388)
            or s.dtype != np.uint16
            or tif.imagej_metadata["unit"] != "micron"
            or any(
                tif.pages[0].tags[k].value != (1550387, 1000000)
                for k in ("XResolution", "YResolution")
            )
        ):
            raise ValueError("Unexpected mouse Hu TIFF metadata")
        # Image provenance identifies Hu as the third channel, independently of appearance.
        return s.asarray()[2]


def gallery(target, raw, labels, identity):
    target.mkdir()
    original = Image.fromarray(render._preview_rgb(raw, max_edge=None)).convert("RGB")
    overlay = Image.fromarray(render.render_overlay_rgb(raw, labels, max_edge=None))
    thumbnail = overlay.copy()
    thumbnail.thumbnail((320, 320), Image.Resampling.LANCZOS)
    files = {}
    for name, role, image in (
        ("original.webp", "source", original),
        ("overlay.webp", "prediction", overlay),
        ("thumbnail.webp", "thumbnail", thumbnail),
    ):
        path = target / name
        image.save(path, lossless=True, method=6)
        data = path.read_bytes()
        if data[8:16] != b"WEBPVP8L":
            raise ValueError("Expected lossless WebP")
        with Image.open(path) as decoded:
            np.testing.assert_array_equal(np.asarray(decoded), np.asarray(image))
        files[name] = {"sha256": sha(data), "dimensionsXY": list(image.size), "role": role}

    count = int(np.count_nonzero(np.unique(labels)))
    credit = {
        "modelId": hu.HU,
        "modelVersion": MODEL.version,
        "kind": "prediction",
        "subject": "Hu fluorescence in a mouse gut specimen, shown on the original pixel grid.",
        "imageLabel": "Hu fluorescence",
        "comparisonLabel": "Candidate soma outlines",
        "attribution": (
            "McQuade Lab, University of Melbourne. Pradeep Rajasekhar curated Image datasets "
            "associated with Gut Analysis Toolbox, v5 (2024). Loci cropped channel 3 and drew "
            "candidates using the model by Luke Sorensen, Pradeep Rajasekhar and colleagues."
        ),
        "imageLicense": "CC-BY-4.0",
        "licenseUrl": "https://creativecommons.org/licenses/by/4.0/",
        "sourceUrl": "https://doi.org/10.5281/zenodo.10989097",
        "sourceAssetUrl": f"https://zenodo.org/api/records/10989097/files/{IMAGE}/content",
        "publicationUrl": "https://doi.org/10.1242/jcs.261950",
        "displayTransform": (
            "Both views use the same 640 × 432 native crop and grayscale window from 114 "
            "to 2719 detector units. Mint boundaries and repeating colours distinguish "
            "candidate masks. Colours have no biological meaning."
        ),
        "predictionOrigin": (
            f"Loci ran GAT Hu v4.1 on the selected crop and returned {count} soma candidates. "
            "Check dim and touching cells. Training overlap is unknown and this field has "
            "no independent reference count."
        ),
        "sourceFiles": {IMAGE: IMAGE_SHA},
        "sourceRole": "Original detector values, Hu channel only",
        "predictionRole": "Instance labels for candidate somata",
        "sourceAxes": "CYX",
        "sourceShapeYX": [1040, 1388],
        "sourceDtype": "uint16",
        "sourceSeries": 0,
        "sourceLevel": 0,
        "sourceChannelZeroBased": 2,
        "declaredChannel": "Hu",
        "cropYXHW": list(CROP),
        "sourceSpacingYXum": [1000000 / 1550387] * 2,
        "calibrationSource": "ImageJ micron unit and TIFF XResolution and YResolution",
        "sourcePixelArraySha256": sha(raw),
        "predictedLabelArraySha256": sha(labels),
        "predictedInstanceCount": count,
        "predictedForegroundPixels": int(np.count_nonzero(labels)),
        "arrayHashBasis": "Native YX crop, C order, little-endian uint16 source and uint32 labels.",
        "modelArtifactId": MODEL.artifact_id,
        "modelUrl": "https://doi.org/10.5281/zenodo.15314214",
        "modelSource": MODEL.url,
        "modelLicense": MODEL.terms,
        "modelArchiveSha256": MODEL.sha256,
        "modelArchiveBytes": MODEL.bytes,
        "modelRdfSha256": RDF_SHA,
        "modelWeightsMember": MODEL.member,
        "modelWeightsSha256": MODEL.member_sha256,
        "predictionSettings": {
            "resampling": "none",
            "percentiles": [1, 99.8],
            "orderStatistics": "floor(N × fraction), zero-based",
            "normalizationWindow": [114, 3125],
            "epsilon": 1e-6,
            "clip": False,
            "gridStride": hu.STRIDE,
            "maxCore": hu.CORE,
            "symmetricHalo": hu.HALO,
            "probThreshold": hu.PROBABILITY,
            "nmsThreshold": hu.NMS,
            "rays": graph.RAYS,
            "excludeBoundaryPixels": hu.BORDER,
            "nms": "Global integer polygon pixel-centre intersection divided by smaller area",
        },
        "runtime": identity,
        "displayWindow": list(render._display_bounds(raw)),
        "displayWindowPercentiles": [1, 99],
        "cardDisplay": "Lossless overlay scaled to 320 × 216 pixels with Lanczos.",
        "generator": "scripts/qa/verify_enteric.py",
        "renderer": "loci_engine.render._preview_rgb and render_overlay_rgb",
        "files": files,
    }
    (target / "credit.json").write_text(
        json.dumps(credit, ensure_ascii=False, allow_nan=False, indent=2) + "\n", encoding="utf-8"
    )
    return credit


def replay(assets, target, large):
    torch, identity = runtime._import_and_verify_runtime()
    torch.set_num_interop_threads(1)
    identity["versions"].update(
        {
            "pillow": PIL.__version__,
            "scikit-image": skimage.__version__,
            "tifffile": tifffile.__version__,
        }
    )
    checkpoint = pinned(assets / ARCHIVE, MODEL.bytes, MODEL.sha256)
    report = {"publisherReplay": reference(checkpoint, torch)}
    plane = field(assets)
    y, x, h, w = CROP
    raw = plane[y : y + h, x : x + w].copy()
    raw.setflags(write=False)
    if sha(raw) != CROP_SHA or render._display_bounds(raw) != (114.0, 2719.0):
        raise ValueError("Unexpected native field or display transform")
    np.testing.assert_array_equal(
        hu._normalize(MODEL, raw),
        ((raw.astype(np.float64) - 114) / (3125 - 114 + 1e-6)).astype(np.float32),
    )
    labels = hu.predict(hu.HU, checkpoint, raw)["labels"]
    np.testing.assert_array_equal(labels, hu.predict(hu.HU, checkpoint, raw)["labels"])
    if (
        sha(raw) != CROP_SHA
        or labels.dtype != np.uint32
        or labels.shape != raw.shape
        or sha(labels) != LABEL_SHA
    ):
        raise ValueError("Unexpected GAT Hu source or label pixels")
    if large:
        larger = plane[8:1032, 182:1206]
        largest = hu.predict(hu.HU, checkpoint, larger)["labels"]
        digest = sha(largest)
        if digest != "d952937262002295e18781745e2434b252ad053ce0b2571176d0e7c5861ae181":
            raise ValueError("Unexpected GAT Hu maximum-field pixels")
        report["largeField"] = {
            "cropYXHW": [8, 182, 1024, 1024],
            "labelsSha256": digest,
            "instances": int(np.count_nonzero(np.unique(largest))),
            "foregroundPixels": int(np.count_nonzero(largest)),
        }
    for name, image in (("hu", raw), ("labels", labels)):
        path = target / f"{name}.ome.tif"
        tifffile.imwrite(
            path,
            image,
            photometric="minisblack",
            metadata={
                "axes": "YX",
                "PhysicalSizeX": 1000000 / 1550387,
                "PhysicalSizeXUnit": "µm",
                "PhysicalSizeY": 1000000 / 1550387,
                "PhysicalSizeYUnit": "µm",
                "Description": f"{IMAGE}, C=2, YXHW={CROP}. "
                + ("Hu source" if name == "hu" else "GAT Hu v4.1 candidate labels"),
            },
        )
        np.testing.assert_array_equal(tifffile.imread(path), image)
    credit = gallery(target / hu.HU, raw, labels, identity)
    report["example"] = {
        k: credit[k]
        for k in (
            "cropYXHW",
            "sourcePixelArraySha256",
            "predictedLabelArraySha256",
            "predictedInstanceCount",
            "predictedForegroundPixels",
        )
    }
    result = json.dumps(report, allow_nan=False, indent=2)
    (target / "report.json").write_text(result + "\n", encoding="utf-8")
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("assets", type=Path)
    parser.add_argument("--out", type=Path, help="New private output directory")
    parser.add_argument("--large-field", action="store_true", help="Also check the largest crop")
    args = parser.parse_args()
    if args.out and (args.out.exists() or args.out.is_symlink()):
        parser.error("Choose an unused output directory")
    with TemporaryDirectory(dir=args.out.parent if args.out else None) as temporary:
        stage = Path(temporary) / "replay"
        stage.mkdir()
        report = replay(args.assets, stage, args.large_field)
        if args.out:
            stage.rename(args.out)
        else:
            generated = stage / hu.HU
            if {f.name for f in generated.iterdir()} != {f.name for f in GALLERY.iterdir()}:
                raise ValueError("Unexpected gallery file set")
            for path in generated.iterdir():
                if path.read_bytes() != (GALLERY / path.name).read_bytes():
                    raise ValueError(f"Gallery differs from replay at {path.name}")
        print(report)


if __name__ == "__main__":
    main()
