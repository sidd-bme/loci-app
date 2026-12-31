"""Offline DnCNN numerical replay, fluorescence comparisons and private scalar export."""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import platform
import sys
import tempfile
import zlib
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import tifffile
import torch
import yaml
import zoo_dncnn_oracle as oracle
from loci_engine import zoo_dncnn as dn
from loci_engine import zoo_gel_network
from loci_engine.export import _rename_noreplace
from scipy import __version__ as scipy_version
from scipy.ndimage import gaussian_filter
from zoo_nafnet_reference import export_plane
from zoo_restore_reference import verified

MODEL = dn.MODEL
FMD_URL = "https://doi.org/10.5281/zenodo.15761900"
CROP = (slice(128, 384), slice(128, 384))
SEED = 20261227


@dataclass(frozen=True)
class Pair:
    name: str
    noisy_sha256: str
    reference_sha256: str
    noisy_crc32: str

    def plane(self, root, *, noisy):
        prefix, sha = ("noisy", self.noisy_sha256) if noisy else ("gt", self.reference_sha256)
        data = verified(root / prefix / self.name, 262_480, sha)
        if noisy and f"{zlib.crc32(data):08x}" != self.noisy_crc32:
            raise ValueError("FMD ZIP member CRC mismatch")
        with tifffile.TiffFile(io.BytesIO(data)) as tif:
            if (
                len(tif.series) != 1
                or len(tif.pages) != 1
                or tif.series[0].axes != "YX"
                or tif.series[0].shape != (512, 512)
                or tif.series[0].dtype != np.uint8
                or tif.pages[0].photometric != tifffile.PHOTOMETRIC.MINISBLACK
            ):
                raise ValueError("Unexpected FMD scalar TIFF")
            field = tif.pages[0].asarray(maxworkers=1)
        field.flags.writeable = False
        return field


GALLERY = Pair(
    "TP_G_L1_634_28.tif",
    "f1bd3e330be797fd5b75ea21a57e81479f13641f9cc61240110ae2441dbb42a4",
    "94b9805742211b149e9d9f80837b623af12bf1a8d2b28f03e9944ba2c268b675",
    "35876444",
)
FIELDS = (
    Pair(
        "CF_B_L1_935_20.tif",
        "9e776af40c2d8751bd61b066a1c2358069e42d7533a7fbdf0a4cc86dd57d6dc0",
        "84a93e815768123e032041581a5db7731657daaab70de9d4a9995f2c722fdb9b",
        "a2d66d2e",
    ),
    GALLERY,
    Pair(
        "WF_G_L1_176_26.tif",
        "589beb01ea2a2cafb771154f67421d8c29533c18d6aff6e278005d31f164755d",
        "ac3e6395cd04fe9f91e45cab0be3c58a9b9464c9ac5ce49faf2f51c9da82800e",
        "9699280a",
    ),
)


def digest(data):
    return hashlib.sha256(data).hexdigest()


def check_descriptor(root):
    folder = root / MODEL.artifact_id
    rdf = yaml.safe_load(verified(folder / "bioimageio.yaml", MODEL.rdf_bytes, MODEL.rdf_sha256))
    source, target = rdf["inputs"][0], rdf["outputs"][0]
    if (
        (rdf["format_version"], rdf["name"], rdf["license"]) != ("0.5.4", MODEL.name, "MIT")
        or rdf["weights"]["torchscript"]
        != {"source": dn.FILENAME, "sha256": MODEL.sha256, "pytorch_version": "1.13.1"}
        or source["axes"]
        != [
            {"type": "batch", "size": 1},
            {"type": "channel", "channel_names": ["raw_fluorescence"]},
            {"type": "space", "id": "y", "size": 256},
            {"type": "space", "id": "x", "size": 256},
        ]
        or source["preprocessing"]
        != [
            {
                "id": "scale_range",
                "kwargs": {"axes": ["y", "x"], "min_percentile": 0, "max_percentile": 100},
            },
            {"id": "ensure_dtype", "kwargs": {"dtype": "float32"}},
        ]
        or target["axes"]
        != [
            {"type": "batch"},
            {"type": "channel", "channel_names": ["denoised_fluorescence"]},
            {"type": "space", "id": "y", "size": {"tensor_id": "raw", "axis_id": "y"}},
            {"type": "space", "id": "x", "size": {"tensor_id": "raw", "axis_id": "x"}},
        ]
        or target["postprocessing"] != [{"id": "clip", "kwargs": {"min": 0.0, "max": 1.0}}]
        or source["test_tensor"] != {"source": "test_input.npy", "sha256": MODEL.input_sha256}
        or target["test_tensor"] != {"source": "test_output.npy", "sha256": MODEL.output_sha256}
    ):
        raise ValueError("Unexpected tough-lion identity, processing or geometry")
    return verified(folder / dn.FILENAME, MODEL.bytes, MODEL.sha256)


def tensor(root, name, sha):
    raw = verified(root / MODEL.artifact_id / name, 262_272, sha)
    array = np.load(io.BytesIO(raw), allow_pickle=False)
    if (
        array.shape != (1, 1, *MODEL.shape)
        or array.dtype != np.float32
        or not np.isfinite(array).all()
    ):
        raise ValueError("Invalid v0 reference tensor")
    return array[0, 0]


def difference(prediction, target):
    if prediction.shape != MODEL.shape or target.shape != MODEL.shape:
        raise ValueError("Comparison requires the native scalar grid")
    error = prediction.astype(float) - target.astype(float)
    return {
        "mae": float(np.abs(error).mean()),
        "rmse": float(np.mean(error**2) ** 0.5),
        "max_abs": float(np.abs(error).max()),
        "signed_mean": float(error.mean()),
    }


def compare(actual, expected, span):
    diff = difference(actual, expected)
    np.testing.assert_allclose(actual, expected, rtol=0, atol=1e-5 * span)
    error = np.abs(actual.astype(float) - expected.astype(float))
    return {**diff, "above_1e-6_span": int(np.count_nonzero(error > 1e-6 * span))}


def score(image, target, estimate):
    return {
        "input_sha256": digest(image.tobytes()),
        "prediction_float32_yx_sha256": digest(estimate.tobytes()),
        "input": difference(image, target),
        "dncnn": difference(estimate, target),
        "gaussian_by_sigma_px": {
            str(s): difference(gaussian_filter(image.astype(float), s, mode="reflect"), target)
            for s in (0.5, 1.0, 1.5, 2.0)
        },
    }


def runtime():
    return {
        "method": "loci_engine.zoo_dncnn.predict",
        "cpuThreads": torch.get_num_threads(),
        "numpy": np.__version__,
        "torch": str(torch.__version__),
        "torchGit": torch.version.git_version,
        "python": platform.python_version(),
        "platform": platform.platform(),
        "kernelSha256": {
            p.name: digest(p.read_bytes())
            for p in map(Path, [dn.__file__, zoo_gel_network.__file__])
        },
    }


def report(root, stage=None):
    weights = check_descriptor(root)
    alternate = oracle.read_kair(root)
    for upstream, local in zip(alternate, dn._weights(weights), strict=True):
        for expected, actual in zip(upstream, local, strict=True):
            if expected.shape != actual.shape or expected.tobytes() != actual.tobytes():
                raise ValueError("KAIR and tough-lion tensors differ")
    image = tensor(root, "test_input.npy", MODEL.input_sha256)
    target = tensor(root, "test_output.npy", MODEL.output_sha256)
    estimate = dn.predict(MODEL.profile_id, weights, image)
    reference = oracle.predict(alternate, image)
    results = {
        "scope": "Offline numerical checks and three illustrative FMD fields",
        "inference": runtime(),
        "qa_sha256": {
            p.name: digest(p.read_bytes()) for p in map(Path, [__file__, oracle.__file__])
        },
        "scipy": scipy_version,
        "tifffile": tifffile.__version__,
        "descriptor": MODEL.rdf_url,
        "descriptor_sha256": MODEL.rdf_sha256,
        "weights_sha256": MODEL.sha256,
        "kair_url": oracle.KAIR_URL,
        "kair_sha256": oracle.KAIR_SHA256,
        "identical_numeric_tensors": 2 * len(alternate),
        "shape_yx": MODEL.shape,
        "reference_max_error_fraction": 1e-5,
        "test_input_sha256": MODEL.input_sha256,
        "test_output_sha256": MODEL.output_sha256,
        "local_vs_published": compare(estimate, target, 1),
        "local_vs_numpy": compare(estimate, reference, 1),
        "numpy_vs_published": compare(reference, target, 1),
        "numpy_without_scaling_vs_published": difference(
            oracle.predict(alternate, image, descriptor=False), target
        ),
        "fmd": FMD_URL,
        "crop_yxhw": [128, 128, 256, 256],
        "common_gaussian_noise": {"rng": "PCG64", "seed": SEED, "clip": False},
        "fields": {},
    }
    exports = {"test": image, "publisher": target, "test-prediction": estimate}
    noise = np.random.Generator(np.random.PCG64(SEED)).standard_normal(MODEL.shape)
    for pair in FIELDS:
        noisy = pair.plane(root, noisy=True)[CROP]
        average = pair.plane(root, noisy=False)[CROP]
        restored = dn.predict(MODEL.profile_id, weights, noisy)
        scores = {
            "noisy_file_sha256": pair.noisy_sha256,
            "average_file_sha256": pair.reference_sha256,
            "supplied": score(noisy, average, restored),
        }
        for sigma in (0, 5, 15, 25):
            perturbed = (average + sigma * noise).astype("f4")
            prediction = dn.predict(MODEL.profile_id, weights, perturbed)
            scores[f"added_sigma_{sigma}"] = score(perturbed, average, prediction)
        results["fields"][pair.name] = scores
        if pair == GALLERY:
            results["gallery"] = pair.name
            results["gallery_vs_numpy"] = compare(
                restored, oracle.predict(alternate, noisy), float(np.ptp(noisy))
            )
            exports.update({"source": noisy, "prediction": restored, "average": average})
    results["arrays"] = {
        name: {"dtype": str(plane.dtype), "sha256": digest(plane.tobytes())}
        for name, plane in exports.items()
    }
    if stage:
        files = {}
        for name, plane in exports.items():
            path = f"{MODEL.profile_id}-{name}.ome.tif"
            files[path] = export_plane(stage, path, plane)
            npy = stage / f"{MODEL.profile_id}-{name}.npy"
            np.save(npy, plane, allow_pickle=False)
            np.testing.assert_array_equal(np.load(npy, allow_pickle=False), plane, strict=True)
            files[npy.name] = digest(npy.read_bytes())
        results["files_sha256"] = files
    if sys.platform == "darwin":
        import resource

        results["peak_rss_bytes"] = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return json.dumps(results, indent=2, allow_nan=False)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", required=True, type=Path, help="Absolute private fixture root")
    parser.add_argument(
        "--export", type=Path, help="New private folder for scalar files and receipt"
    )
    args = parser.parse_args()
    torch.set_num_threads(1)
    torch.set_num_interop_threads(1)
    if args.export:
        with tempfile.TemporaryDirectory(dir=args.export.parent) as scratch:
            stage = Path(scratch) / "planes"
            stage.mkdir(mode=0o700)
            text = report(args.root, stage)
            (stage / "receipt.json").write_text(text + "\n", encoding="utf-8")
            _rename_noreplace(stage, args.export)
    else:
        text = report(args.root)
    print(text)


if __name__ == "__main__":
    main()
