"""Offline replay of all six pinned BiaPy BioImage.IO v0 records.

Use only the public artifacts described in docs/design/ZOO_BIAPY.md. This
script never downloads anything. It writes a fresh private QA directory.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import platform
import sys
import time
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

import numpy as np
import scipy
import skimage
import tifffile
import torch
import yaml
from loci_engine import zoo_biapy, zoo_biapy_networks
from PIL import Image
from scipy.ndimage import distance_transform_edt
from skimage.filters import threshold_otsu
from skimage.measure import label
from skimage.segmentation import find_boundaries, watershed

RDF_SHA256 = {
    "unassuming-shark": "063c3ff6f12236ba74cf4f58242399b33179361d43d88ff888b08fdb5808debb",
    "modest-cow": "83f8cd5b11f9e9f5cc1d3b8161a7b76c7c7a0941feef89f61af01663080adaca",
    "fearless-deer": "354f23f12ec2eb617c678e8106e865c526dde9564f81096e42db1b9a23f100f9",
    "chatty-cat": "8a8b5232da58156622e19195e437b76cd7b22ae3732e82ef91f48a904bf7408d",
    "self-disciplined-honeybee": "6c0e2be4f38bc633d5d4ee66a91f1aebd224debf3c5817438d0be00f72e63550",
    "zealous-spider": "f1477e873ccc1809f8e5e756bd07be947f83cb17a723b9bf5e27532fab091dc0",
}
FIELD = "desktop/src/renderer/model-zoo/examples/stardist-2d-paper-dsb2018/source.png"
FIELD_SHA256 = "d9f5b2b19eeb6648374eafbbb686289bb05c70110d311765ecdabb859463b194"
TOLERANCE = 1e-3
DEEPBACS_SHA256 = "f87060c00458230a1d3520a462aafe342521e95f29db989b35064f88f9ffdfa0"
DSB_SHA256 = "e44921950edce378063aa4457e625581ba35b4c2dbd9a07c19d48900129f386f"
DSB_TRAIN = "00071198d059ba7f5914a526d124d28e6d010c92466da21d4a04cd5413362552"
DSB_TEST = "a5e695fce80dc03efb6665a9ec14500ab47f4ee9f6437531388dd3cc32c90db1"
JANELIA = {
    (69, 68): "1daf74a758bd590492bc8f91bc3bc6cd0049c07c9d628497e392b71ff206b1b1",
    (69, 69): "73e3f312aec8adb938723a62b2bafc3caf672a1b5dd43dd75020cf7cf82c99c0",
    (70, 68): "28be38e7383166076dff9fd0d9dcf5c97b42e8ce77a69d9709e79628015140aa",
    (70, 69): "0f19d1c808293ff4dc03419f66b4c23cd9bf5b3753fedbab1ced10f09b6a2732",
}


def _checked(path, sha, limit):
    with path.open("rb") as stream:
        content = stream.read(limit + 1)
    if len(content) > limit or hashlib.sha256(content).hexdigest() != sha:
        raise ValueError(f"Unexpected size or hash for {path.name}")
    return content


def _tensor(directory, desc, channels):
    tensor = desc["test_tensor"]
    encoded = _checked(directory / tensor["source"], tensor["sha256"], 525_000)
    a = np.load(io.BytesIO(encoded), allow_pickle=False)
    if (
        a.dtype != np.float32
        or a.shape != (1, channels, 256, 256)
        or not np.isfinite(a).all()
    ):
        raise ValueError("Expected a finite float32 BCYX reference")
    return a


def _write_planes(directory, raw, outputs):
    files = {}
    for name, plane in {"raw": raw, **outputs}.items():
        path = directory / f"{name}.tif"
        tifffile.imwrite(path, plane, photometric="minisblack", metadata={"axes": "YX"})
        np.testing.assert_array_equal(tifffile.imread(path), plane, strict=True)
        files[path.name] = {
            "dtype": str(plane.dtype),
            "shape_yx": list(plane.shape),
            "sha256": hashlib.sha256(path.read_bytes()).hexdigest(),
        }
    return files


def _watershed(foreground, boundary):
    # Independent marker implementation, following BiaPy 3.6.3 BC auto.
    t = threshold_otsu(foreground, nbins=256)
    c = threshold_otsu(boundary, nbins=256)
    seeds = label((foreground > t) & (boundary < c), connectivity=1)
    return watershed(-foreground, seeds, mask=foreground > t / 2), (float(t), float(c))


def _labels(outputs, reference=None):
    labels = outputs["labels"]
    oracle, thresholds = _watershed(outputs["foreground"], outputs["boundary"])
    np.testing.assert_array_equal(labels, oracle.astype(np.uint32), strict=True)
    count = int(labels.max())
    if not count or label(labels, connectivity=1).max() != count:
        raise ValueError("Expected connected candidates in this fluorescence example")
    stats = {
        "method": "Loci BC auto watershed, no deposited reference labels",
        "thresholds_foreground_boundary": thresholds,
        "count": count,
        "pixels": int(np.count_nonzero(labels)),
    }
    if reference is not None:
        reference_decode, _ = _watershed(*reference[0])
        stats["decoded_reference_count"] = int(reference_decode.max())
        stats["decoded_reference_pixel_differences"] = int(
            np.count_nonzero(reference_decode != labels)
        )
    return stats


def _field(model, weights, directory):
    """Independently place 12 single-patch calls on a public CC0 DSB field."""
    content = _checked(
        Path(__file__).resolve().parents[2] / FIELD, FIELD_SHA256, 500_000
    )
    with Image.open(io.BytesIO(content)) as image:
        raw = np.array(image)
    if raw.shape != (512, 640) or raw.dtype != np.uint8:
        raise ValueError("Unexpected DSB field")
    result = zoo_biapy.predict(model.profile_id, weights, raw)
    means = np.zeros((2, 512, 640), dtype=np.float64)
    visits = np.zeros((512, 640), dtype=np.int32)
    for y in (0, 128, 256):
        for x in (0, 128, 256, 384):
            area = np.s_[y : y + 256, x : x + 256]
            patch = zoo_biapy.predict(model.profile_id, weights, raw[area])
            means[0][area] += patch["foreground"]
            means[1][area] += patch["boundary"]
            visits[area] += 1
    means /= visits
    actual = np.stack([result["foreground"], result["boundary"]])
    np.testing.assert_allclose(actual, means, atol=2e-7, rtol=0)
    directory.mkdir()
    return {
        "source": FIELD,
        "sha256": FIELD_SHA256,
        "tiling_max_abs_vs_single_patch_mean": float(np.max(np.abs(means - actual))),
        "candidates": _labels(result),
        "files": _write_planes(directory, raw, result),
    }


def _janelia_crop(root):
    """One CC BY 4.0 P7 mouse hippocampus crop, s0 ZYX, zero-based, native 8 nm."""
    from numcodecs import Zstd

    raw = np.empty((256, 256), dtype=np.uint8)
    for (y, x), digest in JANELIA.items():
        data = _checked(root / "janelia" / f"191-{y}-{x}.zstd", digest, 1_200_000)
        block = Zstd().decode(data, out=np.empty((64, 128, 128), dtype=np.uint8))
        top, left = (y - 69) * 128, (x - 68) * 128
        raw[top : top + 128, left : left + 128] = block[50]
    expected = "31ffb00f75091200f0da3758355901b604a6a49f32a1b57ee1d35fe3d8d1aa60"
    if hashlib.sha256(raw).hexdigest() != expected:
        raise ValueError("Janelia s0 extraction changed")
    return raw


def _annotated_fields(root, cells):
    if cells:
        archive = _checked(root / "deepbacs/archive.zip", DEEPBACS_SHA256, 17_654_642)
        train, test = "training/{}/train_1.tif", "test/{}/test_1.tif"
        folders = ("source", "instance_segmentation_GT")
    else:
        archive = _checked(root / "dsb/dsb2018.zip", DSB_SHA256, 26_975_232)
        train = "dsb2018/train/{}/" + DSB_TRAIN + ".tif"
        test = "dsb2018/test/{}/" + DSB_TEST + ".tif"
        folders = ("images", "masks")
    with ZipFile(io.BytesIO(archive)) as z:

        def plane(pattern, folder):
            return tifffile.imread(
                io.BytesIO(z.read(pattern.format(folder))), maxworkers=1
            )

        return (
            tuple(plane(train, f)[:256, :256] for f in folders),
            tuple(plane(test, f) for f in folders),
        )


def _comparison(annotations, labels):
    # IoU > 0.5 gives unique pairs for two disjoint partitions. Exclude ID 0.
    n = int(labels.max()) + 1
    joint = np.bincount(
        (annotations.astype(np.int64) * n + labels).ravel(),
        minlength=(int(annotations.max()) + 1) * n,
    ).reshape(-1, n)
    union = joint.sum(axis=0) + joint.sum(axis=1, keepdims=True) - joint
    return {
        "annotations": int(len(np.unique(annotations)) - 1),
        "candidates": n - 1,
        "matches_iou_gt_half": int(np.count_nonzero((2 * joint > union)[1:, 1:])),
        "foreground_intersection": int(joint[1:, 1:].sum()),
        "foreground_union": int(labels.size - joint[0, 0]),
    }


def _examples(root, model, data, raw, result, reference, out):
    directory = out / "field"
    if model.channels == 1:
        field = _janelia_crop(root)
        output = zoo_biapy.predict(model.profile_id, data, field)
        directory.mkdir()
        return {
            "source": "10.25378/janelia.24085176.v1, s0[12274,8832:9088,8704:8960]",
            "files": _write_planes(directory, field, output),
        }
    cells = model.profile_id.endswith("-cells")
    (train, train_mask), (test, test_mask) = _annotated_fields(root, cells)
    np.testing.assert_array_equal(train.astype(np.float32), raw, strict=True)
    # Supporting evidence for channel order on the publisher's reference tensors.
    edge = find_boundaries(train_mask, mode="thick", connectivity=1)
    core = distance_transform_edt(train_mask > 0) > 3
    report = {
        "archive_sha256": DEEPBACS_SHA256 if cells else DSB_SHA256,
        "training_crop_matches_input": True,
        "channel_means_on_edge": [float(p[edge].mean()) for p in reference[0]],
        "channel_means_in_core": [float(p[core].mean()) for p in reference[0]],
        "training_crop": _comparison(train_mask, result["labels"]),
    }
    if cells:
        predicted = zoo_biapy.predict(model.profile_id, data, test)
        directory.mkdir()
        report["files"] = _write_planes(directory, test, predicted)
        report["candidates"] = _labels(predicted)
    else:
        np.testing.assert_array_equal(
            tifffile.imread(directory / "raw.tif"), test, strict=True
        )
    report["test_field"] = _comparison(
        test_mask, tifffile.imread(directory / "labels.tif")
    )
    return report


def _replay(model, options, destination):
    artifact = model.artifact_id
    rdf_sha = RDF_SHA256[artifact]
    rdf = yaml.safe_load(
        _checked(options.registry / artifact / "rdf.yaml", rdf_sha, 4096)
    )
    weights = rdf["weights"]["pytorch_state_dict"]
    if (
        (rdf["id"], rdf["version"], rdf["license"]) != (artifact, "0.1.0", model.terms)
        or weights["sha256"] != model.sha256
        or weights["architecture"]["source"] != model.architecture + ".py"
        or weights["architecture"]["kwargs"]["output_channels"] != [model.channels]
    ):
        raise ValueError("Descriptor and registry disagree")
    source = options.artifacts / artifact
    raw = _tensor(source, rdf["inputs"][0], 1)[0, 0]
    reference = _tensor(source, rdf["outputs"][0], model.channels)
    path = source / weights["source"]
    start = time.monotonic()
    result = zoo_biapy.predict(model.profile_id, path, raw)
    seconds = time.monotonic() - start
    data = _checked(path, model.sha256, model.bytes)
    replay = zoo_biapy.predict(model.profile_id, data, raw)
    keys = ["foreground", "boundary"] if model.channels == 2 else ["probability"]
    expected = {*keys, "labels"} if model.channels == 2 else set(keys)
    if set(result) != expected or set(replay) != expected:
        raise ValueError("Unexpected BiaPy result keys")
    for key in expected:
        np.testing.assert_array_equal(result[key], replay[key], strict=True)
    actual = np.stack([result[k] for k in keys])[None]
    np.testing.assert_allclose(
        actual, reference, atol=TOLERANCE, rtol=TOLERANCE, equal_nan=False, strict=True
    )
    errors = np.abs(actual.astype(np.float64) - reference)
    out = destination / artifact
    out.mkdir()
    report = {
        "profile_id": model.profile_id,
        "artifact_id": artifact,
        "descriptor": model.rdf_url,
        "descriptor_sha256": rdf_sha,
        "terms": model.terms,
        "weights_bytes": len(data),
        "weights_sha256": model.sha256,
        "architecture_sha256": weights["architecture"]["sha256"],
        "test_input_sha256": rdf["inputs"][0]["test_tensor"]["sha256"],
        "test_output_sha256": rdf["outputs"][0]["test_tensor"]["sha256"],
        "shape_bcyx": list(actual.shape),
        "probability_keys": keys,
        "max_abs": float(errors.max()),
        "mean_abs": float(errors.mean()),
        "max_abs_per_channel": errors.max(axis=(0, 2, 3)).tolist(),
        "mean_abs_per_channel": errors.mean(axis=(0, 2, 3)).tolist(),
        "max_fraction_of_tolerance": float(
            np.max(errors / (TOLERANCE * (1 + np.abs(reference))))
        ),
        "crossings_at_half": int(np.count_nonzero((actual > 0.5) != (reference > 0.5))),
        "seconds_path_call": seconds,
        "path_bytes_identical": True,
        "files": _write_planes(out, raw, result),
    }
    if model.channels == 2:
        report["candidates"] = _labels(result, reference)
    if (options.field or options.examples) and model.profile_id.endswith("-nuclei"):
        report["larger_field"] = _field(model, data, out / "field")
    if options.examples:
        report["examples"] = _examples(
            options.examples, model, data, raw, result, reference, out
        )
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--registry", required=True, type=Path, help="Root of ID/rdf.yaml files"
    )
    parser.add_argument(
        "--artifacts", required=True, type=Path, help="Root of ID/*.pth and ID/*.npy"
    )
    parser.add_argument(
        "--out", required=True, type=Path, help="New private output directory"
    )
    parser.add_argument(
        "--field", action="store_true", help="Also check both larger DSB fields"
    )
    parser.add_argument(
        "--examples", type=Path, help="Local public data root. Includes --field."
    )
    options = parser.parse_args()
    if options.out.exists() or options.out.is_symlink():
        parser.error("--out must be a fresh directory")
    if {p.artifact_id for p in zoo_biapy.BIAPY.values()} != set(RDF_SHA256):
        raise ValueError("The replay must cover all six records")
    torch.set_num_threads(1)
    report = {
        "runtime": {
            "python": platform.python_version(),
            "system": platform.system(),
            "machine": platform.machine(),
            "torch": str(torch.__version__),
            "torch_git": torch.version.git_version,
            "numpy": np.__version__,
            "scipy": scipy.__version__,
            "scikit-image": skimage.__version__,
            "torch_cpu_threads": torch.get_num_threads(),
        },
        "source_sha256": {
            Path(p).name: hashlib.sha256(Path(p).read_bytes()).hexdigest()
            for p in (__file__, zoo_biapy.__file__, zoo_biapy_networks.__file__)
        },
        "atol": TOLERANCE,
        "rtol": TOLERANCE,
        "records": [],
    }
    with TemporaryDirectory(dir=options.out.parent) as stage:
        directory = Path(stage) / "replay"
        directory.mkdir()
        for model in zoo_biapy.BIAPY.values():
            item = _replay(model, options, directory)
            report["records"].append(item)
            print(
                model.profile_id,
                "passed",
                item["max_abs"],
                item["mean_abs"],
                flush=True,
            )
        if sys.platform in ("darwin", "linux"):
            import resource

            peak = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
            report["process_peak_rss_bytes"] = (
                peak if sys.platform == "darwin" else peak * 1024
            )
            if report["process_peak_rss_bytes"] >= 1_400_000_000:
                raise MemoryError("BiaPy reference process exceeded the 1.4 GB budget")
        (directory / "report.json").write_text(
            json.dumps(report, indent=2, allow_nan=False) + "\n", encoding="utf-8"
        )
        directory.rename(options.out)


if __name__ == "__main__":
    main()
