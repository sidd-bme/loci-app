"""Verify the local publisher, source, and gallery files. Never downloads or executes artifacts."""

from __future__ import annotations

import argparse
import io
import json
import os
import platform
import re
import struct
import tempfile
import time
import uuid
import zlib
from pathlib import Path
from unittest.mock import patch

import numpy as np
import tifffile
from loci_engine import instanseg_backend as runtime
from loci_engine import zoo_scsplit as sc
from loci_engine.native_image import NativeImageSession, NativeSelection
from loci_engine.zoo_specialists import _profile
from zoo_scsplit_fields import SOURCES, crop, digest, metrics, source

RDF = {
    "amiable-otter": (7438, "514947df278b1bc6f8350203143be52989e37e5d1ce3050b22ed2e300846ef85"),
    "faithful-swan": (7857, "5d4861ea4f98126bb2360d8ff83b634c1b55ab08f1e5f5246c3330c3eb7692d7"),
}
README = {
    "HT_LIF24": "e7d116300d8eda33b74208d2f2faa3c472be25d84d339d249d27da83428f0c71",
    "HT_T24": "8fa1d779f4f8ec2ec68ce02367447744d0f7f426d5209bc87cb88f67862260b8",
}


def read(path, size, sha):
    with path.open("rb") as file:
        data = file.read(size + 1)
    if len(data) != size or digest(data) != sha:
        raise ValueError(f"Unexpected size or SHA-256 for {path.name}.")
    return data


def publisher(root, model):
    import yaml

    folder = root / model.artifact_id
    rdf = yaml.safe_load(read(folder / "rdf.yaml", *RDF[model.artifact_id]))
    assert rdf["id"] == model.artifact_id and rdf["version"] == "1.0.0"
    assert rdf["license"] == model.terms and rdf["format_version"] == "0.5.6"
    weights = rdf["weights"]["pytorch_state_dict"]
    assert weights["source"] == model.filename and weights["sha256"] == model.sha256
    config = weights["architecture"]["kwargs"]
    assert config["datasets"]["input_channel_idx"] == 2
    assert config["model"]["enable_time_predictor"]
    assert config["time_predictor"]["unet"]["dropout"] == 0.2
    assert config["model"]["unet"]["dropout"] == 0.1
    norm = config["normalization"]
    assert norm["input"] == {"mean": model.input_mean, "std": model.input_sd}
    assert tuple(norm["train_set"]["mean"]) == model.output_mean
    assert tuple(norm["train_set"]["std"]) == model.output_sd
    arrays = []
    pins = {}
    for key, channels in (("inputs", ["channel"]), ("outputs", ["ch_1", "ch_2"])):
        (spec,) = rdf[key]
        assert not spec.get("preprocessing") and not spec.get("postprocessing")
        assert spec["axes"] == [
            {"type": "batch"},
            {"type": "channel", "channel_names": channels},
            {"type": "space", "id": "y", "size": 512},
            {"type": "space", "id": "x", "size": 512},
        ]
        item = spec["test_tensor"]
        name = item["source"]
        pins[name] = item["sha256"]
        data = read(folder / name, 128 + len(channels) * 512**2 * 4, pins[name])
        value = np.load(io.BytesIO(data), allow_pickle=False)
        assert value.shape == (1, len(channels), 512, 512)
        assert value.dtype == np.float32 and np.isfinite(value).all()
        arrays.append(value[0])
    return arrays[0][0], arrays[1], pins


def channel_check(root, model, split):
    """Read only literal acquisition labels and a single fixed original image payload."""
    lif = model.profile_id == "scsplit-htlif24"
    if lif:
        raw = read(
            root / "set1.start",
            2_500_000,
            "f12a6645ebf6010d9814864bbbafc147d22c75456b862043e18e917461546e38",
        )
        member = b"500ms/Set1/uSplit_500ms.nd2"
    else:
        raw = read(
            root / "9147172325.partial",
            22_021_096,
            "33018dd096b7462dc64aa8df84dbd1110abbec0a64d1fada8d3368e257f1d246",
        )
        member = b"group/jug/ashesh/data/TavernaSox2Golgi/acquisition2/Test1_Slice1/2.nd2"
    n, extra = struct.unpack_from("<HH", raw, 26)
    assert raw[:4] == b"PK\x03\x04" and raw[30 : 30 + n] == member
    data = zlib.decompressobj(-15).decompress(raw[30 + n + extra :], 33_000_000)
    labels = [
        data[m.end() : m.end() + 50].decode("utf-16le", "ignore").split("\0")[0]
        for m in re.finditer("sDescription\0".encode("utf-16le"), data[:65_536])
    ]
    record = {"member": member.decode(), "prefixSha256": digest(raw), "labels": labels}
    if lif:
        assert [labels[k] for k in (1, 3, 12)] == ["uSplit_GT_B", "uSplit_GT_D", "uSplit_BD"]
    else:
        assert labels == ["555-647", "GT_Cy5", "GT_TRITC"]
        loc = data.index(b"ImageDataSeq|1!")
        padding, size = struct.unpack_from("<IQ", data, loc - 12)
        assert size == 1608 * 1608 * 3 * 2 + 8
        array = np.frombuffer(data, "<u2", 1608 * 1608 * 3, loc + padding + 8)
        frame = array.reshape(1608, 1608, 3)[:, :, (1, 2, 0)].copy(order="C")
        np.testing.assert_array_equal(frame, split[8], strict=True)
        record.update(nd2Frame=1, testIndex=8, order=[1, 2, 0], frameSha256=digest(frame))
    return record


def native(folder, name, values):
    path = folder / f"{name}.ome.tif"
    uuid_urn = uuid.uuid5(uuid.NAMESPACE_URL, f"scsplit/{name}/{digest(values)}").urn
    tifffile.imwrite(
        path, values, ome=True, photometric="minisblack", metadata={"axes": "YX", "UUID": uuid_urn}
    )
    pin = digest(path.read_bytes())
    with NativeImageSession(path, expected_sha256=pin) as session:
        meta = session.metadata
        assert meta.source_axes == "YX" and meta.source_shape == (512, 512)
        assert meta.sample_semantics == "none" and meta.physical_calibration is None
        with session.region_reader() as reader:
            a = reader(NativeSelection(0, 0, 512, 512, expected_sha256=pin)).pixels
        assert session.verify_strict().sha256 == pin
    np.testing.assert_array_equal(a, values, strict=True)
    np.save(folder / f"{name}.npy", values, allow_pickle=False)
    return a, {"omeSha256": pin, "arraySha256": digest(a), "dtype": a.dtype.name}


def compare(model, results, expected):
    rows = {}
    for key, ref in zip(model.outputs, expected, strict=True):
        estimate = results[key]
        diff = estimate.astype(np.float64) - ref
        np.testing.assert_allclose(estimate, ref, rtol=0, atol=0.01, equal_nan=False)
        rms = np.sqrt(np.mean(diff**2))
        assert rms < 0.001
        rows[key] = {
            "rmse": rms,
            "mae": np.mean(abs(diff)),
            "maxAbs": abs(diff).max(),
            "pixels": diff.size,
            "sha256": digest(estimate),
        }
    return rows


def signed_case(folder, model, data, content):
    """Export a real negative-valued example for downstream persistence checks."""
    folder.mkdir()
    triplet = crop(data, 31)
    raw, detail = native(folder, "input", triplet[2])
    result = sc.predict(model.profile_id, content, raw)
    assert np.min(result["sox2"]) < 0 and np.max(result["sox2"]) > 1
    files = {"input": detail}
    for name, plane in result.items():
        _, files[name] = native(folder, name, plane)
    record = {
        "profileId": model.profile_id,
        "checkpoint": model.sha256,
        "sourceSha256": SOURCES[model.profile_id][2],
        "sourceIndex": 31,
        "inputChannel": 2,
        "cropYXHW": [548, 548, 512, 512],
        "native": files,
        "paired": metrics(triplet, result),
    }
    (folder / "receipt.json").write_text(
        json.dumps(record, allow_nan=False, indent=2) + "\n", encoding="utf-8"
    )


def verify(root, out, model, oracle):
    from zoo_scsplit_gallery import gallery

    folder = out / model.profile_id
    folder.mkdir()
    profile = _profile(
        model,
        "scsplit",
        model.outputs,
        fixed_shape=model.shape,
        spacing_um=model.reference_spacing_um,
        dtypes=model.dtypes,
    )
    with (
        tempfile.TemporaryDirectory(dir=out) as store,
        patch.dict(os.environ, LOCI_MODEL_HOME=store),
    ):
        profile.checkpoint.install(root / model.artifact_id / model.filename)
        assert profile.checkpoint.ready()
        content = profile.checkpoint.read()
    data = source(root, model)
    title, _, sha, _, _, index = SOURCES[model.profile_id]
    assert digest((root / (title + "_README.md")).read_bytes()) == README[title]
    order = channel_check(root, model, data)
    sample, expected, pins = publisher(root, model)
    y, x = (256, 1024) if title == "HT_LIF24" else (512, 256)
    np.testing.assert_array_equal(
        data[0, y : y + 512, x : x + 512, 2].astype("f"), sample, strict=True
    )
    torch, info = runtime._import_and_verify_runtime()
    original_rng = torch.random.get_rng_state()
    prediction = sc.predict(model.profile_id, content, sample)
    controls = {
        "sampleFiles": pins,
        "sourceIndex": 0,
        "originYX": [y, x],
        "publisher": compare(model, prediction, expected),
    }
    if oracle:
        from zoo_scsplit_oracle import read_numeric, reference

        params = read_numeric(model, content)
        with runtime._torch_cpu_execution(torch), torch.device("cpu"):
            dense, times = reference(torch, model, params, sample, train=True, initial_draws=True)
            eval_only, _ = reference(torch, model, params, sample, train=False, initial_draws=False)
        controls["denseVsProduct"] = compare(model, prediction, dense)
        controls["denseVsPublisher"] = compare(
            model, dict(zip(model.outputs, dense, strict=True)), expected
        )
        controls["evaluationOnlyRmse"] = np.sqrt(
            np.mean((eval_only.astype(np.float64) - expected) ** 2, axis=(1, 2))
        ).tolist()
        controls["conditioning"] = times
        del params
    triplet = crop(data, index)
    raw, stored = native(folder, "input", triplet[2])
    files = {"input": stored}
    start = time.monotonic()
    result = sc.predict(model.profile_id, content, raw)
    elapsed = time.monotonic() - start
    assert tuple(result) == model.outputs
    assert torch.equal(original_rng, torch.random.get_rng_state())
    for k, name in enumerate(model.outputs):
        _, files[name] = native(folder, name, result[name])
        key = "reference-" + name
        _, files[key] = native(folder, key, triplet[k])
    paired = metrics(triplet, result)
    assert all(row["rOwn"] > row["rOther"] for row in paired.values())
    versions = {
        "torch": str(torch.__version__),
        "torchGit": info["torch_git_version"],
        "python": platform.python_version(),
        "numpy": np.__version__,
        "tifffile": tifffile.__version__,
        "platform": platform.platform(),
    }
    credit = gallery(
        out, model, triplet, result, paired, versions, RDF[model.artifact_id][1], README[title]
    )
    if title == "HT_T24":
        signed_case(folder / "signed", model, data, content)
    receipt = {
        "profile": profile.identity(),
        "sourceSha256": sha,
        "channelOrder": order,
        "tests": controls,
        "native": files,
        "galleryIndex": index,
        "paired": paired,
        "gallerySeconds": elapsed,
        "runtime": versions,
        "creditSha256": credit,
    }
    (folder / "receipt.json").write_text(
        json.dumps(receipt, indent=2, allow_nan=False) + "\n", encoding="utf-8"
    )
    print(model.profile_id, elapsed, controls["publisher"], flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--root", type=Path, required=True)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--oracle", action="store_true")
    args = parser.parse_args()
    args.out.mkdir(parents=True)
    for model in sc.MODELS.values():
        verify(args.root.resolve(), args.out.resolve(), model, args.oracle)


if __name__ == "__main__":
    main()
