"""Offline Root Foundation parity check. Inputs and interpretation in docs/design/ZOO_ROOTS.md."""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import os
import platform
import sys
import tempfile
import time
from pathlib import Path
from unittest.mock import patch

import numpy as np
import tifffile
import torch
from loci_engine import microsam_prompt, microsam_tiny
from loci_engine import zoo_roots as roots
from loci_engine import zoo_roots_network as network
from loci_engine.pinned_checkpoint import MODEL_HOME_ENV, PinnedCheckpoint
from PIL import Image
from torch.nn import functional as f

CHECKPOINT = "a9c34bd8313d8c2792c98963205bbfd66ea34f8a73658f5ca797cb232823b48b"
SAM_SOURCE = "dd5cd74cf67e207661012b61b3989fb8c585cca494b1da29f08e1629087fdb40"
IMAGE = "Papaya_T095_L013_2013.08.09_104223_CIV_DPI150.jpg"
ANNOTATION = "GT_Papaya_T095_L013_2013.08.09_104223_CIV_DPI150.png"
METADATA = "Papaya_736x552_DPI150_test.json"
FILES = {
    IMAGE: (65097, "697b083c1dc9aa6cc13b07736dfe182244ff83912183da27f010ae68ba56a23e"),
    ANNOTATION: (6478, "83f9ac63b5f4344bf7ed0de687c5dadcd0abe2b825cc365ec627e6280a50455e"),
    METADATA: (35245, "198e2de1daae0b77d08af067e2017461081d363cbe6b3410062a47d9e4bc7c4a"),
}
PIXELS = "7f5c61f0fe9b2ec45162acbf63961c5a58caa58ab9cc16a71166581f83504bb9"


def sha(data):
    return hashlib.sha256(data).hexdigest()


def read_verified(path, size, digest):
    with path.open("rb") as fp:
        data = fp.read(size + 1)
    if len(data) != size or sha(data) != digest:
        raise ValueError(f"Wrong fixture {path.name}")
    return data


def field(folder):
    members = {name: read_verified(folder / name, *pin) for name, pin in FILES.items()}
    first = json.loads(members[METADATA])[0]
    if first["image_name"] != IMAGE or first["binary_mask"] != ANNOTATION:
        raise ValueError("Unexpected PRMI field or mask")
    with Image.open(io.BytesIO(members[IMAGE])) as image:
        if image.mode != "RGB" or image.info["dpi"] != (150, 150):
            raise ValueError("Expected the original RGB JPEG")
        raw = np.array(image)
    if raw.shape != (552, 736, 3) or raw.dtype != np.uint8 or sha(raw) != PIXELS:
        raise ValueError("Unexpected PRMI source pixels")
    raw.setflags(write=False)
    with Image.open(io.BytesIO(members[ANNOTATION])) as mask:
        rgba = np.array(mask)
    if (
        rgba.shape != (552, 736, 4)
        or not (rgba[:, :, 3] == 255).all()
        or not (rgba[:, :, :3] == rgba[:, :, :1]).all()
        or set(np.unique(rgba[:, :, 0])) != {0, 255}
    ):
        raise ValueError("Expected a paired opaque binary annotation")
    return raw, rgba[:, :, 0] == 255


def reference_encoder(encoder, x):
    """Recompute TinyViT with the loaded primitive layers and an independent window layout."""
    x = encoder.patch_embed.seq(x)
    for block in encoder.layers[0].blocks:
        branch = f.gelu(block.conv1(x))
        x = f.gelu(x + block.conv3(f.gelu(block.conv2(branch))))
    for index, (side, size) in enumerate(((128, 7), (64, 14), (64, 7)), start=1):
        merge = encoder.layers[index - 1].downsample
        x = merge.conv3(f.gelu(merge.conv2(f.gelu(merge.conv1(x)))))
        k = torch.arange(size * size)
        dy = (k[:, None] // size - k[None, :] // size).abs()
        dx = (k[:, None] % size - k[None, :] % size).abs()
        padded = side + (-side % size)
        count = padded // size
        for block in encoder.layers[index].blocks:
            channels = x.shape[1]
            attention = block.attn
            edge = padded - side
            tiles = f.pad(x, (0, edge, 0, edge)).unfold(2, size, size).unfold(3, size, size)
            parts = tiles.permute(0, 2, 3, 4, 5, 1).reshape(-1, size**2, channels)
            data = attention.qkv(attention.norm(parts))
            q, key, v = data.reshape(-1, size**2, channels // 32, 3, 32).transpose(1, 2).unbind(3)
            bias = attention.attention_biases[:, dy * size + dx]
            attention_map = ((q @ key.transpose(-2, -1)) * (32**-0.5) + bias).softmax(-1)
            values = attention.proj((attention_map @ v).transpose(1, 2).flatten(2))
            grid = values.view(count, count, size, size, channels)
            residual = grid.permute(0, 2, 1, 3, 4).reshape(1, padded, padded, channels)
            xy = x.permute(0, 2, 3, 1) + residual[:, :side, :side]
            local = block.local_conv(xy.permute(0, 3, 1, 2)).permute(0, 2, 3, 1)
            mlp = block.mlp
            x = (local + mlp.fc2(f.gelu(mlp.fc1(mlp.norm(local))))).permute(0, 3, 1, 2)
    return encoder.neck(x)


def reference(checkpoint, raw, observed):
    """Use Loci's verified SAM 1.0 runtime only here, after both native runs."""
    if microsam_prompt._sam_source() != SAM_SOURCE:
        raise ValueError("Reference requires the pinned Segment Anything 1.0 Python sources")
    if len(checkpoint) != 40_747_868 or sha(checkpoint) != CHECKPOINT:
        raise ValueError("Wrong reference checkpoint")
    state = torch.load(io.BytesIO(checkpoint), map_location="cpu", weights_only=True)
    model = microsam_tiny.build_tiny_sam()
    weights = {name.removeprefix("model._orig_mod."): value for name, value in state.items()}
    model.load_state_dict(weights, strict=True, assign=True)
    model.eval()

    # Independent RootPainter padding, normalization, mask decode and inverse.
    rgb = np.pad(raw.astype("f") / 255, ((236, 236), (144, 144), (0, 0)))
    tensor = torch.from_numpy(rgb).permute(2, 0, 1)[None]
    mean = torch.tensor([0.485, 0.456, 0.406], dtype=torch.float32)[:, None, None]
    sd = torch.tensor([0.229, 0.224, 0.225], dtype=torch.float32)[:, None, None]
    tile = (tensor - mean) / sd
    torch.testing.assert_close(tile, observed["tile"], atol=0, rtol=0)
    features = reference_encoder(model.image_encoder, tile)
    torch.testing.assert_close(features, observed["features"], atol=2e-5, rtol=2e-6)
    sparse, dense = model.prompt_encoder(None, None, None)
    logits, _ = model.mask_decoder(
        features, model.prompt_encoder.get_dense_pe(), sparse, dense, False
    )
    torch.testing.assert_close(logits, observed["logits"], atol=2e-5, rtol=2e-6)
    full = f.interpolate(logits, size=(1024, 1024), mode="bilinear", align_corners=False)[0, 0]
    scores = full.sigmoid().numpy()[236:-236, 144:-144]
    binary = (full >= 0).numpy()[236:-236, 144:-144]
    actual = observed["scores"]
    np.testing.assert_allclose(actual, scores, atol=3e-6, rtol=2e-6)
    np.testing.assert_array_equal(actual >= 0.5, binary)
    return {
        "segment_anything_source": SAM_SOURCE,
        "normalized_tile_exact": True,
        "max_abs_embedding": (features - observed["features"]).abs().max().item(),
        "max_abs_logits": (logits - observed["logits"]).abs().max().item(),
        "max_abs_scores": float(np.abs(actual - scores).max()),
        "reference_score_sha256": sha(scores.copy()),
        "mask_exact": True,
    }


def native(checkpoint, raw):
    observed = {}
    encode, decode = network._encode, network._decode

    def record_input(tile, *args):
        observed["tile"] = tile
        return encode(tile, *args)

    def record_mask(features, *args):
        observed["features"] = features
        observed["logits"] = decode(features, *args)
        return observed["logits"]

    model = roots.MODEL
    rng = torch.get_rng_state()
    with (
        patch.object(network, "_encode", record_input),
        patch.object(network, "_decode", record_mask),
    ):
        start = time.perf_counter()
        result = roots.predict(model.profile_id, checkpoint, raw)
        print(f"Native prediction in {time.perf_counter() - start:.3f} s")
    if set(result) != {"foreground"}:
        raise ValueError("Expected only root scores")
    scores = result["foreground"]
    if scores.shape != raw.shape[:2] or scores.dtype != np.float32 or not np.isfinite(scores).all():
        raise ValueError("Unexpected prediction")
    observed["scores"] = scores
    # Request cancellation after the real encoder, then repeat without instrumentation.
    with patch.object(network, "_decode", wraps=decode) as decoder:
        try:
            roots.predict(model.profile_id, checkpoint, raw, cancel_check=lambda: decoder.called)
        except InterruptedError:
            if not decoder.called:
                raise
        else:
            raise AssertionError("Native prediction ignored cancellation")
    again = roots.predict(model.profile_id, checkpoint, raw)
    np.testing.assert_array_equal(again["foreground"], scores)
    if (
        sha(raw) != PIXELS
        or torch.get_num_threads() != 1
        or not torch.equal(rng, torch.get_rng_state())
        or any(s in sys.modules for s in ("segment_anything", "mobile_sam", "seg", "root_painter"))
    ):
        raise ValueError("Input, runtime or import contract changed")
    return observed


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("fixtures", type=Path)
    parser.add_argument("output", type=Path, help="New directory for native TIFFs and receipt")
    args = parser.parse_args()
    torch.set_num_threads(1)
    raw, annotation = field(args.fixtures)
    model = roots.MODEL
    pin = PinnedCheckpoint(model.profile_id, model.filename, 40_747_868, CHECKPOINT)
    args.output.mkdir()
    with (
        tempfile.TemporaryDirectory(dir=args.output) as store,
        patch.dict(os.environ, {MODEL_HOME_ENV: str(Path(store).resolve())}),
    ):
        pin.install((args.fixtures / model.filename).absolute())
        if not pin.ready():
            raise ValueError("Managed installation failed")
        observed = native(pin.read(), raw)
        with torch.inference_mode(), torch.autocast("cpu", enabled=False):
            comparison = reference(pin.read(), raw, observed)

    scores = observed["scores"]
    predicted = scores >= 0.5

    def count(mask):
        return int(np.count_nonzero(mask))

    receipt = {
        "model": model.profile_id,
        "checkpoint_sha256": CHECKPOINT,
        "processing": model.processing,
        "source": IMAGE,
        "source_sha256": FILES[IMAGE][1],
        "pixels_sha256": sha(raw),
        "foreground_sha256": sha(scores),
        "cpu_reference": comparison,
        "managed_install": True,
        "cancelled_after_encoder": True,
        "repeat_exact": True,
        "annotation_comparison": {
            "annotation_sha256": FILES[ANNOTATION][1],
            "native_pixels": int(predicted.size),
            "predicted_only": count(predicted & ~annotation),
            "annotated_only": count(annotation & ~predicted),
            "both": count(predicted & annotation),
            "neither": count(~predicted & ~annotation),
        },
        "runtime": {
            "python": platform.python_version(),
            "platform": platform.system(),
            "machine": platform.machine(),
            "torch": str(torch.__version__),
            "torch_git": torch.version.git_version,
            "numpy": np.__version__,
            "tifffile": tifffile.__version__,
            "Pillow": Image.__version__,
        },
    }
    for name, array, mode in (("raw.tif", raw, "rgb"), ("foreground.tif", scores, "minisblack")):
        path = args.output / name
        tifffile.imwrite(
            path,
            array,
            photometric=mode,
            metadata=None,
            resolution=(150, 150),
            resolutionunit="INCH",
            software=False,
        )
        np.testing.assert_array_equal(tifffile.imread(path), array)
    text = json.dumps(receipt, indent=2, allow_nan=False) + "\n"
    (args.output / "receipt.json").write_text(text)
    print(text)


if __name__ == "__main__":
    main()
