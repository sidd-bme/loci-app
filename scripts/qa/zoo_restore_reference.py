"""Offline comparison to five pinned BioImage.IO v1 references and optional real fields."""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import platform
import sys
import tempfile
import time
from pathlib import Path

import numpy as np
import tifffile
import yaml
from loci_engine import zoo_restore as restore
from loci_engine import zoo_restore_graph as graph
from loci_engine import zoo_restore_profiles as profiles
from loci_engine.export import _rename_noreplace
from loci_engine.pinned_checkpoint import PinnedCheckpoint, _local_path
from loci_engine.tissue_model_store import _directory

PUBLISHER_TOLERANCE = {"absolute_tolerance": 0.01, "relative_tolerance": 0.01}
ORIGINALS = {
    "21028053/train.tif": (
        16_900_336,
        "8be263564a12381bcc0fc69c4271728f3a794aeed78ef85be5fac95e78f5ff73",
    ),
    "21028053/validation.tif": (
        3_184_296,
        "6f5cd80d4e7f086432458987ee09c7623b2f0c98568bdf2f05b747d804abfabb",
    ),
    "10925855/noisy.tiff": (
        165_689_212,
        "ff12ee5566f443d58976757c037ecef8bf53a00794fa822fe7bcd0dd776a9c0f",
    ),
}


def verified(path: Path, size: int, sha: str) -> bytes:
    selected = _local_path(path)
    pin = PinnedCheckpoint("offline-qa", selected.name, size, sha)
    with _directory(selected.parent) as parent, io.BytesIO() as data:
        pin._stream(parent, selected.name, write=data.write)
        return data.getvalue()


def read_tensor(path, model, digest):
    data = verified(path, model.test_bytes, digest)
    tensor = np.load(io.BytesIO(data), allow_pickle=False)
    if tensor.dtype != np.float32 or tensor.shape != (1, 1, *model.shape_yx):
        raise ValueError("Unexpected publisher tensor type or axes")
    if not np.isfinite(tensor).all():
        raise ValueError("Non-finite publisher tensor")
    return tensor[0, 0]


def check_descriptor(root, model):
    raw = verified(
        root / "records" / model.artifact_id / "rdf.yaml", model.rdf_bytes, model.rdf_sha256
    )
    rdf = yaml.safe_load(raw)
    weights = rdf["weights"]["pytorch_state_dict"]
    source, target = rdf["inputs"][0], rdf["outputs"][0]
    architecture = {
        "conv_dims": 2,
        "num_classes": 1,
        "in_channels": 1,
        "depth": 2,
        "num_channels_init": 32,
        "residual": False,
        "final_activation": "None",
        "n2v2": model.n2v2,
        "independent_channels": True,
        "use_batch_norm": True,
    }
    tolerance = rdf["config"]["bioimageio"]["test_kwargs"]["pytorch_state_dict"]
    if (
        (rdf["name"], rdf["version"], rdf["license"]) != (model.name, model.version, model.terms)
        or weights["architecture"]
        != {"callable": "UNet", "import_from": "careamics.models.unet", "kwargs": architecture}
        or weights["sha256"] != model.sha256
        or weights["source"] != "weights.pth"
        or tolerance != PUBLISHER_TOLERANCE
    ):
        raise ValueError("Published restoration identity or tolerance mismatch")
    for item, key, mean, std, sha, filename in (
        (
            source,
            "preprocessing",
            model.input_mean,
            model.input_std,
            model.input_sha256,
            "inputs.npy",
        ),
        (
            target,
            "postprocessing",
            model.output_mean,
            model.output_std,
            model.output_sha256,
            "outputs.npy",
        ),
    ):
        ensure = {"id": "ensure_dtype", "kwargs": {"dtype": "float32"}}
        scale = {
            "id": "fixed_zero_mean_unit_variance",
            "kwargs": {"axis": "channel", "mean": [mean], "std": [std]},
        }
        axes = item["axes"]
        if (
            item[key] != ([ensure, scale, ensure] if key == "preprocessing" else [scale, ensure])
            or [axis.get("id", axis["type"]) for axis in axes] != ["batch", "channel", "y", "x"]
            or len(axes[1]["channel_names"]) != 1
            or tuple(a["size"] for a in axes[2:]) != model.shape_yx
            or item["test_tensor"] != {"source": filename, "sha256": sha}
        ):
            raise ValueError("Published geometry, test identity or processing mismatch")


def metrics(actual, expected):
    if (
        actual.dtype != np.float32
        or actual.shape != expected.shape
        or not np.isfinite(actual).all()
    ):
        raise ValueError("Invalid native-grid prediction")
    difference = actual.astype(np.float64) - expected
    absolute = np.abs(difference)
    return {
        "pixels": actual.size,
        "mae": float(absolute.mean()),
        "rmse": float(np.sqrt(np.mean(difference**2))),
        "max_abs": float(absolute.max()),
        "above_0.05": int(np.count_nonzero(absolute > 0.05)),
        "float32_yx_sha256": hashlib.sha256(actual.tobytes()).hexdigest(),
    }


def write_plane(directory, filename, plane, files):
    path = directory / filename
    tifffile.imwrite(path, plane, photometric="minisblack", metadata={"axes": "YX"})
    np.testing.assert_array_equal(tifffile.imread(path), plane, strict=True)
    files[filename] = hashlib.sha256(path.read_bytes()).hexdigest()


def reference(root, model, stage):
    check_descriptor(root, model)
    folder = root / "inputs" / model.artifact_id
    image = read_tensor(folder / "inputs.npy", model, model.input_sha256)
    target = read_tensor(folder / "outputs.npy", model, model.output_sha256)
    before = image.copy()
    start = time.perf_counter()
    actual = restore.predict(model.profile_id, folder / "weights.pth", image)
    elapsed = time.perf_counter() - start
    np.testing.assert_array_equal(before, image, strict=True)
    score = metrics(actual, target)
    np.testing.assert_allclose(
        actual.astype(float),
        target.astype(float),
        atol=PUBLISHER_TOLERANCE["absolute_tolerance"],
        rtol=PUBLISHER_TOLERANCE["relative_tolerance"],
    )
    files = {}
    if stage:
        directory = stage / model.artifact_id
        directory.mkdir()
        for name, plane in (("input", image), ("official", target), ("prediction", actual)):
            write_plane(directory, f"{name}.tif", plane, files)
    return {
        "artifact": model.artifact_id,
        "rdf_url": model.rdf_url,
        "rdf_sha256": model.rdf_sha256,
        "weight_sha256": model.sha256,
        "input_sha256": model.input_sha256,
        "output_sha256": model.output_sha256,
        "shape_yx": model.shape_yx,
        "seconds": elapsed,
        "range": [float(actual.min()), float(actual.max())],
        "publisher_all_pixels": True,
        "local_tiff_sha256": files,
        **score,
    }


def original(root, filename):
    data = verified(root / "originals" / filename, *ORIGINALS[filename])
    # Only page zero of the 79-image Hagen acquisition is needed.
    return tifffile.imread(io.BytesIO(data), key=0)


def field_check(root, model, image, stage):
    import torch

    folder = root / "inputs" / model.artifact_id
    checkpoint = verified(folder / "weights.pth", model.bytes, model.sha256)
    # Independent whole-window evaluation. Cross both internal seams and test reflection.
    subfield = image[11:274, 17:286]
    x = ((subfield.astype(float) - model.input_mean) / (model.input_std + 1e-6)).astype("f4")
    extended = np.pad(x, ((0, 1), (0, 3)), mode="reflect")
    state = {k: torch.from_numpy(v) for k, v in graph.read_state(model, checkpoint).items()}
    with torch.inference_mode():
        batch = torch.from_numpy(extended)[None, None]
        out = graph.forward(torch, state, batch, n2v2=model.n2v2)[0, 0, :263, :269].numpy()
    direct = ((out.astype(float) - model.output_mean) / (model.output_std + 1e-6)).astype("f4")
    tiled = restore.predict_field(model.profile_id, checkpoint, subfield)
    np.testing.assert_allclose(tiled, direct, atol=0.05, rtol=0)
    y, x = np.ogrid[:263, :269]
    seam = (abs(x - profiles.CORE) <= 2) | (abs(y - profiles.CORE) <= 2)
    start = time.perf_counter()
    field = restore.predict_field(model.profile_id, checkpoint, image)
    elapsed = time.perf_counter() - start
    crop = (173, 169, 221, 233)
    registered = restore.predict_field(model.profile_id, checkpoint, image, crop_yx=crop)
    np.testing.assert_array_equal(registered, field[173:221, 169:233], strict=True)
    files = {}
    if stage:
        directory = stage / model.artifact_id
        write_plane(directory, "field.tif", image, files)
        write_plane(directory, "field-prediction.tif", field, files)
    return {
        "shape_yx": image.shape,
        "whole_field_seconds": elapsed,
        "whole_field_float32_yx_sha256": hashlib.sha256(field.tobytes()).hexdigest(),
        "crop_yxyx": crop,
        "registered_crop_exact": True,
        "subfield_vs_untiled": metrics(tiled, direct),
        "seams_vs_untiled": metrics(tiled[seam], direct[seam]),
        "local_tiff_sha256": files,
    }


def fields(root, stage):
    sem_training = original(root, "21028053/train.tif")
    sem_validation = original(root, "21028053/validation.tif")
    hagen = original(root, "10925855/noisy.tiff")
    results = {}
    for key, patch, raw, source in (
        (
            "n2v2-sem-torch",
            sem_training[1400:1656, 500:756],
            sem_validation,
            "21028053/validation.tif",
        ),
        (
            "n2v-sem-torch",
            sem_training[1400:1656, 500:756],
            sem_validation,
            "21028053/validation.tif",
        ),
        ("n2v-hagen-torch", hagen[384:640, 256:512], hagen, "10925855/noisy.tiff"),
    ):
        model = restore.RESTORERS[key]
        reference_input = root / "inputs" / model.artifact_id / "inputs.npy"
        np.testing.assert_array_equal(
            patch, read_tensor(reference_input, model, model.input_sha256)
        )
        results[key] = {
            "source": source,
            "patch_exact": True,
            **field_check(root, model, raw, stage),
        }
    return results


def compare(root, stage, include_fields):
    import torch

    torch.set_num_threads(1)
    report = {
        "schema": "loci.zoo-restoration-reference/v1",
        "scope": "Numerical reproducibility only. See ZOO_RESTORATION.md for rights.",
        "python": platform.python_version(),
        "system": platform.platform(),
        "numpy": np.__version__,
        "torch": str(torch.__version__),
        "torch_git": torch.version.git_version,
        "cpu_threads": torch.get_num_threads(),
        "sources_sha256": {
            p.name: hashlib.sha256(p.read_bytes()).hexdigest()
            for p in map(Path, [__file__, restore.__file__, profiles.__file__, graph.__file__])
        },
        "tolerance": PUBLISHER_TOLERANCE,
        "models": {k: reference(root, m, stage) for k, m in restore.RESTORERS.items()},
    }
    if include_fields:
        report["originals"] = ORIGINALS
        report["fields"] = fields(root, stage)
    if sys.platform == "darwin":
        import resource

        report["peak_rss_bytes"] = resource.getrusage(resource.RUSAGE_SELF).ru_maxrss
    return json.dumps(report, indent=2, allow_nan=False)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True, help="Absolute offline fixture root")
    parser.add_argument(
        "--fields", action="store_true", help="Also verify the three original TIFFs"
    )
    parser.add_argument("--gallery", type=Path, help="New private QA folder for TIFFs and receipt")
    args = parser.parse_args()
    if args.gallery:
        with tempfile.TemporaryDirectory(dir=args.gallery.parent) as scratch:
            stage = Path(scratch) / "planes"
            stage.mkdir(mode=0o700)
            report = compare(args.root, stage, args.fields)
            (stage / "receipt.json").write_text(report + "\n", encoding="utf-8")
            _rename_noreplace(stage, args.gallery)
    else:
        report = compare(args.root, None, args.fields)
    print(report)


if __name__ == "__main__":
    main()
