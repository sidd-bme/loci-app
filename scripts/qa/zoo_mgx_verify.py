"""Replay one MGX profile, its publisher pair and its credited gallery offline.

Use the engine environment with CPU PyTorch and PyYAML. Inputs and invocation
are documented in docs/design/ZOO_MGX.md. No model code or graph is executed.
"""

import argparse
import io
import json
import os
import platform
import tempfile
import uuid
from pathlib import Path

import numpy as np
import tifffile
from loci_engine import zoo_mgx
from loci_engine.native_image import NativeImageSession, NativeSelection
from loci_engine.zoo_specialists import _profile
from PIL import Image, features
from zoo_mgx_gallery import SAM, digest, example, gallery, save_json, surfcut, verified

# Registry v0 file_sha256 pins. Each descriptor in turn pins the four sample
# and test files, the README and the released checkpoint.
RDF = {
    "cheerful-elephant": (4894, "3dd1f921261f069e095dfce639d7460b599ca6e26e35ea353e37417d52a1eca6"),
    "stupendous-trex": (7088, "920ab988add80453b1c172b8526df808d1fb05e21a34a844632cc8acc790b3e4"),
    "passionate-peacock": (
        7289,
        "be61c62535dec0b19aa1e807684dfa29a45bf5678b8ece36044d2468868dde6a",
    ),
    "fast-skunk": (8305, "f646f1a4f34c177836246ce6eaa5668b3ce5a4522f46aae68e00bc296d4f0a6b"),
}


def check_space(model, space):
    assert [a["id"] for a in space] == list("zyx"[-len(model.shape) :])
    assert all(a["type"] == "space" for a in space)
    if model.reference_spacing_um:
        assert all(a["unit"] == "micrometer" for a in space)
        assert tuple(a["scale"] for a in space) == model.reference_spacing_um
    else:
        assert all("unit" not in a and "scale" not in a for a in space)


def check_descriptor(model, rdf):
    assert rdf["id"] == model.artifact_id and rdf["license"] == model.terms
    assert rdf["format_version"] == "0.5.4" and rdf["version"] == "1.0.0"
    weights = rdf["weights"]["onnx"]
    assert weights["source"] == model.filename and weights["sha256"] == model.sha256
    assert weights["opset_version"] == 17 and weights["parent"] == "torchscript"
    (input_spec,), (output_spec,) = rdf["inputs"], rdf["outputs"]
    axes = list("zyx"[-len(model.shape) :])
    assert input_spec["id"] == "raw" and output_spec["id"] == "probability"
    assert input_spec["preprocessing"] == [
        {"id": "zero_mean_unit_variance", "kwargs": {"axes": axes}}
    ]
    assert not output_spec.get("postprocessing")
    for tensor, channels in ((input_spec, ["raw"]), (output_spec, ["boundary"])):
        batch, channel, *space = tensor["axes"]
        assert batch == {"type": "batch", "size": 1}
        assert channel == {"type": "channel", "channel_names": channels}
        assert tensor["data"]["type"] == "float32"
        check_space(model, space)
    for axis, origin, result, side in zip(
        axes, input_spec["axes"][2:], output_spec["axes"][2:], model.shape, strict=True
    ):
        size = origin["size"]
        assert side >= size["min"] and (side - size["min"]) % size["step"] == 0
        assert result["size"] == {"axis_id": axis, "tensor_id": "raw"}
        assert result["halo"] == (8 if model.light else 16)


def publisher(folder, model):
    import yaml

    descriptor = verified(folder / "bioimageio.yaml", *RDF[model.artifact_id])
    rdf = yaml.safe_load(descriptor)
    check_descriptor(model, rdf)
    files = {"bioimageio.yaml": digest(descriptor), model.filename: model.sha256}

    def read(name, item, limit):
        assert item["source"] == name
        size = (folder / name).stat().st_size
        assert 0 < size <= limit
        files[name] = item["sha256"]
        return verified(folder / name, size, item["sha256"])

    read("README.md", rdf["documentation"], 4096)
    arrays = []
    for role in ("input", "output"):
        spec = rdf[role + "s"][0]
        npy = read(f"test_{role}.npy", spec["test_tensor"], 2**21)
        tif = read(f"sample_{role}.tif", spec["sample_tensor"], 2**21)
        values = np.load(io.BytesIO(npy), allow_pickle=False)
        assert values.shape == (1, 1, *model.shape) and values.dtype == np.float32
        assert np.isfinite(values).all()
        sample = tifffile.imread(io.BytesIO(tif), maxworkers=1)
        np.testing.assert_array_equal(sample, values, strict=True)
        arrays.append(values[0, 0].copy())
    return *arrays, files


def native(out, name, values, spacing=None):
    """Create a new explicit-axis OME-TIFF. Reopen every pixel through Loci."""
    axes = "ZYX"[-values.ndim :]
    identity = f"{name}-{axes}-{spacing}-{digest(values)}"
    metadata = {"axes": axes, "UUID": uuid.uuid5(uuid.NAMESPACE_URL, identity).urn}
    if spacing is not None:
        for axis, step in zip(axes, spacing, strict=True):
            metadata["PhysicalSize" + axis] = step
            metadata["PhysicalSize" + axis + "Unit"] = "µm"
    path = out / (name + ".ome.tif")
    tifffile.imwrite(path, values, ome=True, photometric="minisblack", metadata=metadata)
    sha256 = digest(path.read_bytes())
    with NativeImageSession(path, expected_sha256=sha256) as session:
        info = session.metadata
        assert info.sample_semantics == "none" and info.source_axes == axes
        assert info.source_shape == values.shape
        calibration = info.physical_calibration
        if spacing is None:
            assert calibration is None
        else:
            assert calibration.axes == axes and calibration.unit == "µm"
            np.testing.assert_allclose(calibration.spacing, spacing, atol=1e-12, rtol=0)
        planes = []
        with session.region_reader() as read:
            for z in range(info.dimensions.z):
                selection = NativeSelection(
                    0, 0, info.dimensions.x, info.dimensions.y, z=z, expected_sha256=sha256
                )
                planes.append(read(selection).pixels)
        assert session.verify_strict().sha256 == sha256
    array = planes[0] if values.ndim == 2 else np.stack(planes)
    np.testing.assert_array_equal(array, values, strict=True)
    return array, sha256


def run(out, name, model, data, values, spacing=None):
    raw, source_hash = native(out, name + "-input", values, spacing)
    before = digest(raw)
    result = zoo_mgx.predict(model.profile_id, data, raw)
    assert list(result) == ["boundary"] and digest(raw) == before
    score = result["boundary"]
    assert score.shape == raw.shape and score.dtype == np.float32
    assert score.flags.c_contiguous and score.flags.owndata and not score.flags.writeable
    assert np.isfinite(score).all() and 0 <= score.min() < 0.5 < score.max() <= 1
    _, result_hash = native(out, name + "-boundary", score, spacing)
    record = {
        "input_tiff_sha256": source_hash,
        "input_array_sha256": before,
        "input_dtype": raw.dtype.name,
        "spacing_um": spacing,
        "shape": raw.shape,
        "score_tiff_sha256": result_hash,
        "score_array_sha256": digest(score),
        "samples": score.size,
        "min": float(score.min()),
        "max": float(score.max()),
        "mean": float(score.mean(dtype=np.float64)),
        "above_half": int((score > 0.5).sum()),
    }
    return score, record


def verify(root, out, model, versions):
    folder = root / model.artifact_id
    raw, expected, files = publisher(folder, model)
    example_raw, spacing, credit = example(root / "sources", model)
    profile = _profile(
        model,
        "mgx",
        model.outputs,
        fixed_shape=model.shape,
        spacing_um=model.reference_spacing_um,
        dtypes=model.dtypes,
    )
    # Only this script's temporary, private store receives the verified bytes.
    with tempfile.TemporaryDirectory(dir=out) as store:
        os.environ["LOCI_MODEL_HOME"] = store
        profile.checkpoint.install(folder / model.filename)
        assert profile.checkpoint.ready()
        data = profile.checkpoint.read()

    calls = 0

    def cancel():
        nonlocal calls
        calls += 1
        return calls == 10

    try:
        zoo_mgx.predict(model.profile_id, data, raw, cancel_check=cancel)
    except InterruptedError:
        assert calls == 10
    else:
        raise AssertionError("Cancelled prediction returned a score")

    score, reference = run(out, "publisher", model, data, raw)
    # The released output is a float32 score, including the halo.
    np.testing.assert_allclose(score, expected, atol=1e-5, rtol=0, equal_nan=False)
    delta = np.abs(score - expected)
    _, target_pin = native(out, "publisher-expected", expected)
    reference.update(
        expected_tiff_sha256=target_pin,
        expected_array_sha256=digest(expected),
        max_abs=float(delta.max()),
        mean_abs=float(delta.mean(dtype=np.float64)),
        disagreements_at_half=int(((score > 0.5) != (expected > 0.5)).sum()),
    )
    repeat = zoo_mgx.predict(model.profile_id, data, raw)["boundary"]
    np.testing.assert_array_equal(score, repeat, strict=True)
    fields = {"publisher": reference}
    score, fields["gallery"] = run(out, "gallery", model, data, example_raw, spacing)
    fields["gallery"]["credit_sha256"] = gallery(
        out, model, example_raw, score, credit, files["bioimageio.yaml"], versions
    )
    if len(model.shape) == 2:
        # Retain the counterexample. Low or high input is not a ground-truth label.
        origin = (58, 384, 384)
        apex, steps, _ = surfcut(root / "sources", SAM, origin, model.shape)
        score, fields["apex"] = run(out, "apex", model, data, apex, steps)
        fields["apex"].update(
            origin_zyx=origin,
            mean_score_input_below_10=float(score[apex < 10].mean(dtype=np.float64)),
            mean_score_input_above_220=float(score[apex > 220].mean(dtype=np.float64)),
        )
    return {
        "profile": profile.identity(),
        "publisher_files": files,
        "versions": versions,
        "cancelled_and_repeated": True,
        "fields": fields,
    }


def main():
    from loci_engine.instanseg_backend import _import_and_verify_runtime

    if not __debug__:
        raise RuntimeError("Run with assertions enabled")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("out", type=Path)
    parser.add_argument("model", choices=zoo_mgx.MODELS)
    args = parser.parse_args()
    torch, runtime = _import_and_verify_runtime()
    torch.set_num_threads(1)
    torch.set_num_interop_threads(1)
    versions = {
        "python": platform.python_version(),
        "machine": platform.machine(),
        "torch": str(torch.__version__),
        "torchvision": runtime["versions"]["torchvision"],
        "torch_git": torch.version.git_version,
        "torch_build_sha256": runtime["torch_build_configuration_sha256"],
        "numpy": np.__version__,
        "tifffile": tifffile.__version__,
        "Pillow": Image.__version__,
        "libwebp": features.version("webp"),
    }
    out = args.out.resolve()
    out.mkdir(mode=0o700)
    report = verify(args.root.resolve(strict=True), out, zoo_mgx.MODELS[args.model], versions)
    save_json(out / "report.json", report)
    print(json.dumps(report["fields"], indent=2))


if __name__ == "__main__":
    main()
