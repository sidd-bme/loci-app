"""Offline audit, publisher replay and exact gallery check for one CPU EM profile.

Run with PYTHONPATH=engine/src. See docs/design/ZOO_EM.md for layout and rights.
The optional output directory must be new. No downloads or upstream model imports.
"""

import argparse
import hashlib
import io
import json
import math
import pickletools
import struct
from itertools import chain
from pathlib import Path
from zipfile import ZIP_STORED, ZipFile

import numpy as np
from loci_engine import zoo_em as em
from loci_engine.zoo_em_network import _OFFSETS
from PIL import Image

EXAMPLES = Path(__file__).resolve().parents[2] / "desktop/src/renderer/model-zoo/examples"
REFERENCES = {
    # SHA-256 of test_input_0.npy and test_output_0.npy from each deposit.
    "shivering-raccoon": (
        "e49805ab451fbe7ffb8433b38263b6cbb9498cadc396ebefe8affe4f5aea3679",
        "b9c34688df32df30f1191b8be184d9e4d1db0605ccfb9cd874c4055bfaf13dd9",
    ),
    "kind-seashell": (
        "f5dd6983eb3a035218e8685223dd1b4b4e97e8713d2fb7fc9f0d0aa03b5e9c7e",
        "23cf8416ca2e04491d5610e0ea9767062ae604dd6a7f896780a76af978677243",
    ),
    "willing-hedgehog": (
        "8696f5abbf736370d2bee2472a211d50bb8171edc293b904b581e970ddd140e8",
        "cc79f87c3742ca193f51c99fddb1560d844ec21ed4d3df74045741967e157de7",
    ),
    "organized-badger": (
        "d71d903ca4c92a855afc636a972da66abdfe64cfdc66d4684a68dcb5213ca8a0",
        "c51303a857ce8198f7fc7e125d053412fdf2c10f797223e1a018048989f3284f",
    ),
}


def digest(data):
    return hashlib.sha256(data).hexdigest()


def pinned(path, sha, limit):
    if path.stat().st_size > limit:
        raise ValueError(f"Oversize {path.name}")
    data = path.read_bytes()
    if digest(data) != sha:
        raise ValueError(f"Hash mismatch for {path.name}")
    return data


def layers(model):
    """Derive the module names and shapes independently from the product reader."""
    widths = [model.width * 2**i for i in range(5)]
    blocks = [*(f"encoder.blocks.{i}" for i in range(4)), "base"]
    blocks.extend(f"decoder.blocks.{i}" for i in range(4))
    features = [1, *widths, *widths[-2::-1]]
    for i, block in enumerate(blocks):
        source, dest = features[i : i + 2]
        yield f"{block}.block.1", (dest, source, *(3,) * len(model.shape))
        yield f"{block}.block.4", (dest, dest, *(3,) * len(model.shape))
    for i, source in enumerate(reversed(widths[1:])):
        yield f"decoder.samplers.{i}.conv", (source // 2, source, *(1,) * len(model.shape))
    yield "out_conv", (len(model.outputs), model.width, *(1,) * len(model.shape))


def audit(model, data):
    """Disassemble pinned metadata as text and integers only. Never execute opcodes."""
    if type(data) is not bytes or len(data) != model.bytes or digest(data) != model.sha256:
        raise ValueError("Unexpected checkpoint")
    with ZipFile(io.BytesIO(data)) as archive:
        assert len(archive.infolist()) == 48
        meta = archive.read("archive/data.pkl")
        ops = [(op.name, arg) for op, arg, _ in pickletools.genops(meta)]
        assert {arg for op, arg in ops if op == "GLOBAL"} == {
            "collections OrderedDict",
            "torch FloatStorage",
            "torch._utils _rebuild_tensor_v2",
        }
        starts = [
            i
            for i, (op, arg) in enumerate(ops)
            if op == "BINUNICODE" and (arg.endswith((".weight", ".bias")) or arg == "_metadata")
        ]
        assert len(starts) == 47 and ops[starts[-1]][1] == "_metadata"
        expected = [
            (f"{name}.{suffix}", shape)
            for name, dims in layers(model)
            for suffix, shape in (("weight", dims), ("bias", dims[:1]))
        ]
        offsets = chain.from_iterable(_OFFSETS[model.artifact_id])
        for i, ((name, shape), address) in enumerate(zip(expected, offsets, strict=True)):
            assert ops[starts[i]][1] == name
            group = ops[starts[i] + 1 : starts[i + 1]]
            (key,) = (s for op, s in group if op == "BINUNICODE" and s.isdecimal())
            stride = [math.prod(shape[j + 1 :]) for j in range(len(shape))]
            ints = [v for op, v in group if op.startswith("BININT")]
            assert ints == [math.prod(shape), 0, *shape, *stride], name
            member = archive.getinfo(f"archive/data/{key}")
            assert member.compress_type == ZIP_STORED and member.file_size == ints[0] * 4
            start = member.header_offset
            assert start + 30 + sum(struct.unpack_from("<HH", data, start + 26)) == address


def tensor(path, sha, shape, dtype):
    data = pinned(path, sha, 4096 + math.prod(shape) * np.dtype(dtype).itemsize)
    a = np.load(io.BytesIO(data), allow_pickle=False)
    assert a.shape == shape and a.dtype == dtype and np.isfinite(a).all()
    a.flags.writeable = False
    return a


def fly_field(folder, credit):
    """Janelia jrc_fly-vnc-1, recon-1 native s0[1000, 1024:1536, 4480:4992]."""
    import imagecodecs

    metadata = credit["sourceMetadataSha256"]
    array = json.loads(pinned(folder / "s0/.zarray", metadata["s0/.zarray"], 4096))
    attrs = json.loads(pinned(folder / ".zattrs", metadata[".zattrs"], 16384))["multiscales"][0]
    assert array["shape"] == credit["sourceVolumeZYX"] == [2000, 2500, 9400]
    assert array["chunks"] == [128] * 3 and array["dtype"] == "|u1" and array["order"] == "C"
    assert array["compressor"]["id"] == "zstd" and array["filters"] is None
    assert [(axis["name"], axis["unit"]) for axis in attrs["axes"]] == [
        (name, "nanometer") for name in "zyx"
    ]
    native = attrs["datasets"][0]
    assert native["path"] == "s0"
    scale = native["coordinateTransformations"][0]["scale"]
    assert scale == credit["sourceSpacingNmZYX"] == [4, 4, 4]
    assert credit["sourceSelectionZYX"] == "s0[1000, 1024:1536, 4480:4992]"
    source = credit["sourceFiles"]
    assert len(source) == 16

    def tile(y, x):
        name = f"s0/7/{y}/{x}"
        data = pinned(folder / name, source[name], 3 << 20)
        raw = imagecodecs.zstd_decode(data, out=128**3)
        return np.frombuffer(raw, np.uint8).reshape((128,) * 3)[104]

    return np.block([[tile(y, x) for x in range(35, 39)] for y in range(8, 12)])


def render(raw, scores, credit):
    """Window only the selected display plane. Mix the scores in channel order."""
    z = credit["zeroBasedZ"]
    y, x, height, width = credit["cropYXHW"]
    assert 0 <= y < y + height <= raw.shape[-2] and 0 <= x < x + width <= raw.shape[-1]
    plane = np.s_[y : y + height, x : x + width]
    if raw.ndim == 3:
        assert type(z) is int and 0 <= z < raw.shape[0]
        plane = (z, *plane)
    else:
        assert z is None
    lo, hi = credit["displayWindow"]
    assert lo < hi
    gray = np.clip((raw[plane].astype(np.float64) - lo) / (hi - lo), 0, 1) * 255
    original = Image.fromarray(np.rint(gray).astype(np.uint8)).convert("RGB")
    rgb = gray[..., None]
    for name, score in scores.items():
        color = np.array(credit["scoreRgb"][name])
        opacity = credit["scoreOpacity"][name]
        assert color.shape == (3,) and 0 <= color.min() <= color.max() <= 255
        assert 0 < opacity <= 1
        alpha = score[plane].astype(np.float64)[..., None] * opacity
        rgb = rgb * (1 - alpha) + color * alpha
    overlay = Image.fromarray(np.rint(rgb).astype(np.uint8))
    thumbnail = overlay.copy()
    thumbnail.thumbnail((320, 320), Image.Resampling.LANCZOS)
    return {"original.webp": original, "overlay.webp": overlay, "thumbnail.webp": thumbnail}


def gallery_check(folder, model, credit, raw, scores):
    assert raw.shape == model.shape == tuple(credit["sourceShape"])
    assert raw.dtype.name == credit["sourceDtype"] and credit["sourceAxes"] == "ZYX"[-raw.ndim :]
    assert credit["sourcePixelArraySha256"] == digest(raw.tobytes())
    assert credit["scoreSha256"] == {k: digest(v.tobytes()) for k, v in scores.items()}
    expected = render(raw, scores, credit)
    assert credit["files"].keys() == expected.keys()
    for name, image in expected.items():
        info = credit["files"][name]
        data = pinned(folder / name, info["sha256"], 1 << 20)
        assert data[8:16] == b"WEBPVP8L" and list(image.size) == info["dimensionsXY"]
        with Image.open(io.BytesIO(data)) as decoded:
            np.testing.assert_array_equal(np.asarray(image), np.asarray(decoded), strict=True)


def verify(root, model, out):
    base = root / model.artifact_id
    folder = EXAMPLES / model.profile_id
    credit = json.loads((folder / "credit.json").read_text())
    assert credit["kind"] == "prediction" and credit["modelId"] == model.profile_id
    assert (
        credit["modelArtifactId"] == model.artifact_id and credit["modelVersion"] == model.version
    )
    assert credit["modelLicense"] == model.terms and credit["modelRdfUrl"] == model.rdf_url
    assert credit["modelCheckpointSha256"] == model.sha256
    assert credit["modelCheckpointBytes"] == model.bytes
    assert credit["imageLicense"] == "CC-BY-4.0"
    assert credit["licenseUrl"] == "https://creativecommons.org/licenses/by/4.0/"
    pinned(base / "rdf.yaml", credit["modelRdfSha256"], 65536)
    payload = pinned(base / model.filename, model.sha256, model.bytes)
    audit(model, payload)
    input_sha, output_sha = REFERENCES[model.artifact_id]
    raw = tensor(base / "test_input_0.npy", input_sha, (1, 1, *model.shape), np.uint8)[0, 0]
    before = digest(raw.tobytes())
    scores = em.predict(model.profile_id, payload, raw)
    assert digest(raw.tobytes()) == before and tuple(scores) == model.outputs
    expected = tensor(
        base / "test_output_0.npy", output_sha, (1, len(scores), *model.shape), np.float32
    )[0]
    errors = {}
    for (name, actual), reference in zip(scores.items(), expected, strict=True):
        assert (
            actual.shape == raw.shape and actual.dtype == np.float32 and not actual.flags.writeable
        )
        delta = np.abs(reference - actual)
        maximum, mean = float(delta.max()), float(delta.mean(dtype=np.float64))
        assert maximum < 1e-4 and mean < 1e-6, (name, maximum, mean)
        errors[name] = {"maxAbsolute": maximum, "meanAbsolute": mean}
    fields = {"raw": raw, **scores}
    if model.profile_id == "em-mito-2d":
        raw = fly_field(root / "fly", credit)
        scores = em.predict(model.profile_id, payload, raw)
        fields.update({f"gallery_{k}": v for k, v in {"raw": raw, **scores}.items()})
    else:
        assert credit["sourceFiles"] == {
            "test_input_0.npy": input_sha,
            "test_output_0.npy": output_sha,
        }
    gallery_check(folder, model, credit, raw, scores)
    report = {
        "modelId": model.profile_id,
        "checkpointSha256": model.sha256,
        "inputSha256": input_sha,
        "referenceSha256": output_sha,
        "errors": errors,
        "arraysSha256": {k: digest(v.tobytes()) for k, v in fields.items()},
        "creditSha256": digest((folder / "credit.json").read_bytes()),
    }
    if out:
        import tifffile

        out.mkdir(parents=True, exist_ok=False)
        files = {}
        for key, array in fields.items():
            path = out / f"{key}.tif"
            axes = "ZYX"[-array.ndim :]
            tifffile.imwrite(path, array, photometric="minisblack", metadata={"axes": axes})
            with tifffile.TiffFile(path) as tif:
                assert tif.series[0].axes == axes
                np.testing.assert_array_equal(tif.asarray(), array, strict=True)
            files[path.name] = digest(path.read_bytes())
        report["filesSha256"] = files
        (out / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report, indent=2))


if __name__ == "__main__":
    if not __debug__:
        raise RuntimeError("QA assertions must be enabled")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("root", type=Path)
    parser.add_argument("model", choices=em.MODELS)
    parser.add_argument("--out", type=Path)
    args = parser.parse_args()
    verify(args.root, em.MODELS[args.model], args.out)
