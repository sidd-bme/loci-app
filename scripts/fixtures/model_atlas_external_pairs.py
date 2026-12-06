"""Reproduce the Tapenade and N2V2 atlas display pairs from public, pinned files.

Place stardist_tapenade_model.zip and S2_segmentation_performances/S2d_local_global/
hoechst_unnormalized.tif (Zenodo 14748083) and inputs.npy, outputs.npy (Zenodo
7386107) and the SEM train.tif (Zenodo 21028053) in --inputs. The script reads those local files only. --results receives
full-precision TIFF fixtures on the same grid for the native Loci import journey.
The default --examples is the desktop's bundled atlas media directory.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
from pathlib import Path
from tempfile import TemporaryDirectory
from uuid import NAMESPACE_URL, uuid5
from zipfile import ZipFile

import numpy as np
import tifffile
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
TAPENADE = "stardist-tapenade-3d"
N2V2 = "n2v2-sem"
EXPECTED = {
    "train.tif": "8be263564a12381bcc0fc69c4271728f3a794aeed78ef85be5fac95e78f5ff73",
    "hoechst_unnormalized.tif": "25494284d7131cc13741bf4e973f3f9c2413716f54d04170fdc0518cc57cbe0b",
    "stardist_tapenade_model.zip": "c1b109a685254396838640b0f1dc48a8f5fda9a5a053ff17b23dac8703888ac8",
    "inputs.npy": "1ed185b7bb28d09055285c288fac73481674770342e162f400f00d65b3f13a8e",
    "outputs.npy": "5c4f969571845cfceb7ba7662f51e73c34946c209bf479bb9c0b35cee9222d19",
}


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def display(image, lo, hi):
    return np.rint(
        np.clip((image.astype(np.float64) - lo) / (hi - lo), 0, 1) * 255
    ).astype(np.uint8)


def save_views(path, before, after):
    path.mkdir(parents=True, exist_ok=True)
    for name, image in [("original", before), ("overlay", after), ("thumbnail", after)]:
        Image.fromarray(image).save(path / f"{name}.webp", lossless=True, method=6)


def write_scalar(path, data, axes, spacing=None):
    payload_hash = hashlib.sha256(data.tobytes()).hexdigest()
    meta = {
        "axes": axes,
        "UUID": str(uuid5(NAMESPACE_URL, f"loci-atlas/{path.name}/{payload_hash}")),
    }
    if spacing is not None:
        for axis in "XYZ":
            meta[f"PhysicalSize{axis}"] = spacing
            meta[f"PhysicalSize{axis}Unit"] = "µm"
    tifffile.imwrite(
        path,
        data,
        photometric="minisblack",
        metadata=meta,
        ome=True,
        compression="zlib",
    )


def tapenade(inputs, results, examples):
    from importlib.metadata import version

    import tensorflow as tf
    from skimage.segmentation import find_boundaries
    from stardist.models import StarDist3D

    tf.config.set_visible_devices([], "GPU")
    tf.config.experimental.enable_op_determinism()
    tf.keras.utils.set_random_seed(0)
    source = tifffile.imread(inputs / "hoechst_unnormalized.tif")[
        153:193, 40:424, 38:454
    ].copy()
    assert source.shape == (40, 384, 416) and source.dtype == np.uint16
    limits = np.percentile(source, [1, 99.8])
    normalized = np.clip(
        (source.astype(np.float32) - np.float32(limits[0]))
        / np.float32(limits[1] - limits[0]),
        0,
        1,
    )
    with (
        TemporaryDirectory() as tmp,
        ZipFile(inputs / "stardist_tapenade_model.zip") as bundle,
    ):
        model_dir = Path(tmp) / "tapenade_stardist"
        model_dir.mkdir()
        for name in ["weights_best.h5", "config.json", "thresholds.json"]:
            (model_dir / name).write_bytes(
                bundle.read(f"stardist_tapenade_model/tapenade_stardist/{name}")
            )
        weights_sha = sha256(model_dir / "weights_best.h5")
        model = StarDist3D(None, name=model_dir.name, basedir=tmp)
        labels, _ = model.predict_instances(
            normalized, n_tiles=(1, 4, 4), verbose=False
        )
    assert labels.shape == source.shape and labels.min() == 0 and labels.max() <= 65535
    labels = labels.astype(np.uint16)
    write_scalar(results / "tapenade-source.ome.tif", source, "ZYX", 0.7)
    write_scalar(results / "tapenade-labels.ome.tif", labels, "ZYX", 0.7)
    z = source.shape[0] // 2
    original = display(source[z], *limits)
    overlay = np.repeat(original[..., None], 3, axis=-1)
    overlay[find_boundaries(labels[z], mode="inner", background=0)] = (71, 224, 213)
    save_views(examples / TAPENADE, original, overlay)
    return {
        "shapeZYX": list(source.shape),
        "cropOriginZYX": [153, 40, 38],
        "planeIndex": z,
        "voxelSpacingZYXMicrometers": [0.7] * 3,
        "displayAndNormalizationWindow": limits.tolist(),
        "modelWeightsSha256": weights_sha,
        "predictedVolumeLabelsSha256": hashlib.sha256(
            labels.astype("<u2").tobytes()
        ).hexdigest(),
        "instanceCount": len(np.unique(labels)) - 1,
        "foregroundVoxels": int(np.count_nonzero(labels)),
        "planeInstances": len(np.unique(labels[z])) - 1,
        "planeForegroundPixels": int(np.count_nonzero(labels[z])),
        "runtime": {
            name: version(name)
            for name in [
                "stardist",
                "csbdeep",
                "tensorflow",
                "keras",
                "numpy",
                "scikit-image",
                "tifffile",
            ]
        },
    }


def n2v2(inputs, results, examples):
    arrays = [
        np.load(inputs / n, allow_pickle=False) for n in ["inputs.npy", "outputs.npy"]
    ]
    assert all(
        a.shape == (1, 256, 256, 1) and a.dtype == np.float32 and np.isfinite(a).all()
        for a in arrays
    )
    source, prediction = [a[0, :, :, 0] for a in arrays]
    training = tifffile.imread(inputs / "train.tif")
    np.testing.assert_array_equal(source, training[1400:1656, 300:556])
    for name, array in [("source", source), ("denoised", prediction)]:
        write_scalar(results / f"n2v2-{name}.ome.tif", array, "YX")
    save_views(
        examples / N2V2, display(source, 0, 65535), display(prediction, 0, 65535)
    )
    return {
        "tensorShapeBYXC": list(arrays[0].shape),
        "planeShapeYX": list(source.shape),
        "sourceRange": [float(source.min()), float(source.max())],
        "outputRange": [float(prediction.min()), float(prediction.max())],
        "changedSamples": int(np.count_nonzero(prediction != source)),
        "outputSamplesAboveDisplayWindow": int(np.count_nonzero(prediction > 65535)),
        "meanAbsoluteChange": float(
            np.mean(np.abs(prediction.astype(np.float64) - source))
        ),
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--inputs", type=Path, required=True)
    parser.add_argument("--results", type=Path, required=True)
    parser.add_argument(
        "--examples",
        type=Path,
        default=ROOT / "desktop/src/renderer/model-zoo/examples",
    )
    args = parser.parse_args()
    for name, expected in EXPECTED.items():
        if sha256(args.inputs / name) != expected:
            raise ValueError(f"Publisher file identity differs: {name}")
    args.results.mkdir(parents=True, exist_ok=True)
    os.environ["OMP_NUM_THREADS"] = "1"
    os.environ["TF_NUM_INTEROP_THREADS"] = "1"
    os.environ["TF_NUM_INTRAOP_THREADS"] = "1"
    evidence = {
        TAPENADE: tapenade(args.inputs, args.results, args.examples),
        N2V2: n2v2(args.inputs, args.results, args.examples),
    }
    for model, details in evidence.items():
        details["viewFilesSha256"] = {
            p.name: sha256(p) for p in sorted((args.examples / model).glob("*.webp"))
        }
    print(json.dumps(evidence, indent=2))
    (args.results / "pair-evidence.json").write_text(
        json.dumps(evidence, indent=2) + "\n"
    )


if __name__ == "__main__":
    main()
