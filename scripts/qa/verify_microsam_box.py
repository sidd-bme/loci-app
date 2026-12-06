"""Offline one-worker QA for the CC BY 4.0 Marzec DAPI plane and diplomatic-bug v3.

Run reference-dapi, reference-deposited, and compare in separate processes. In both, add engine/src to
PYTHONPATH. For reference also prepend the Meta SAM dca509fe source root and a
directory with the reviewed v3 reference saved as predictor_adaptor.py. Supply
--assets with vit_b.pt and the v3- prefixed publisher files named below, and
--evidence with a local directory for the reference outputs. No automatic downloads.
The reference explicitly loads only the audited, hash-pinned publisher adaptor.
"""

from __future__ import annotations

import argparse
import hashlib
import importlib.util
import json
import resource
from pathlib import Path
from types import MethodType, SimpleNamespace

import numpy as np
import torch
from loci_engine import microsam_prompt as ms
from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
SOURCE = ROOT / "desktop/src/renderer/model-zoo/examples/micro-sam-vit-b-lm/source.png"
SOURCE_SHA = "aab4b392fb41704e30187c0a9fd64264e0a584764f5ba53760af8faeadab0381"
BOX = [414, 820, 555, 995]  # Frozen November 20 on the native section before inference.
DAPI_HASH = "f0a33acf4e966dfb4fe43d52f585851e9a956af5416bc2911d166241b8544614"
PUBLISHER = {
    "input": "81248ee1a4b156b07640d1ca2b3a3c38af712b380331c04f78106d657a6ad057",
    "box_prompts": "ba0ed84525fc250518f8edd6936f94c7454e6f62685c902aaf085dbd0a8150c7",
    "mask": "832c5f091812fd5e2ae308980c9c53aed337c097c83fe1b3524df029ca49ab78",
    "scores": "2370c9bcf373b8ad6d51c05184b22abaa5650ca8e360c82b7c7c5b5326c10353",
    "embeddings": "f36217b95de811226d8d29997a5503db8a055ec5b7ee2fad17b502f3bf703419",
}
ADAPTOR_SHA = "7dad546ee39511a71d4c3c3365687aa9e4f788b29e6a3535c7b66e7b77bc3f51"


def check_file(path, expected):
    with path.open("rb") as file:
        if hashlib.file_digest(file, "sha256").hexdigest() != expected:
            raise ValueError(f"Immutable QA asset has the wrong identity: {path.name}")


# Fixed byte hashes from the separately executed full 12-head upstream run.
FULL_REFERENCE = {
    "dapi": {
        "emb": "fa84a97188a3e759ab07c9703d3e26e28d212cbbc018b9e2a50fc83cf465684d",
        "mask": DAPI_HASH,
        "score": "136c9d11bedb14e06f8550f7a882fdaf16d98d636b0126247a48aec8cd8bae55",
    },
    "deposited": {
        "emb": "3d55e1bb02400e876921ac0b1c8847af10102350fbb8daa94ae04e230341be9e",
        "mask": "a4ba3c89c55b024c7b5eced9c0fd31b0b5917bd9e626671a0352910e5d8ae86d",
        "score": "4d2719e1a903c8e39d2c1a85b5135b4ad4a9fe9bf7e0838f93fe53903f82be2f",
    },
}


def scheduled_upstream_attention(module, image):
    """Run Meta's original attention.forward on two independent heads per call."""
    from segment_anything.modeling.image_encoder import Attention

    b, h, w, _ = image.shape
    qkv = module.qkv(image).reshape(b, h, w, 3, module.num_heads, -1)
    outputs = []
    for part in qkv.split(2, dim=4):
        group = SimpleNamespace(
            qkv=lambda _, part=part: part,
            num_heads=part.shape[4],
            scale=module.scale,
            use_rel_pos=module.use_rel_pos,
            rel_pos_h=module.rel_pos_h,
            rel_pos_w=module.rel_pos_w,
            proj=lambda value: value,
        )
        outputs.append(Attention.forward(group, image))
    return module.proj(torch.cat(outputs, dim=-1))


def reference(assets, out, raw, fixture, name):
    assert ms.SAM_SOURCES[ms._sam_source()] == ms.META_COMMIT
    assert importlib.util.find_spec("mobile_sam") is None
    spec = importlib.util.find_spec("predictor_adaptor")
    if spec is None or spec.origin is None:
        raise ValueError(
            "Put the pinned publisher predictor_adaptor.py on the reference PYTHONPATH"
        )
    check_file(Path(spec.origin), ADAPTOR_SHA)
    from predictor_adaptor import PredictorAdaptor

    with torch.device("meta"):
        model = PredictorAdaptor("vit_b").eval()
    path = assets / "vit_b.pt"
    check_file(path, ms.WEIGHTS_SHA256)
    model.load_state_dict(
        torch.load(path, weights_only=True, mmap=True, map_location="cpu"), assign=True
    )

    # Independent micro_sam.util._to_image scalar preparation.
    rgb = np.repeat(raw[..., None], 3, axis=-1).astype(np.float32)
    rgb -= rgb.min(axis=(0, 1))[None, None]
    rgb /= rgb.max(axis=(0, 1))[None, None] + 1e-7
    dapi = (rgb * 255).astype(np.uint8).transpose(2, 0, 1)[None].copy()
    if name == "dapi":
        input_, boxes = dapi, np.array([[BOX]])
    else:
        input_, boxes = fixture["input"], fixture["box_prompts"]
    for block in model.sam_model.image_encoder.blocks:
        if block.window_size == 0:
            block.attn.forward = MethodType(scheduled_upstream_attention, block.attn)
    with torch.inference_mode():
        values = model(torch.from_numpy(input_), box_prompts=torch.from_numpy(boxes))
    for label, value in zip(("mask", "score", "emb"), values, strict=True):
        np.save(
            out / f"reference-{name}-{label}.npy", value.numpy(), allow_pickle=False
        )


def compare(assets, out, raw, fixture):
    for name, outputs in FULL_REFERENCE.items():
        for label, digest in outputs.items():
            array = np.load(out / f"reference-{name}-{label}.npy", allow_pickle=False)
            if hashlib.sha256(array.tobytes(order="C")).hexdigest() != digest:
                raise ValueError(f"{name} {label} differs from the full 12-head reference")
    weights = (assets / "vit_b.pt").read_bytes()
    output = ms.predict_microsam_box(raw, box_xyxy=BOX, checkpoint=weights)
    mask = np.load(out / "reference-dapi-mask.npy", allow_pickle=False)[0, 0, 0]
    score = np.load(out / "reference-dapi-score.npy", allow_pickle=False).item()
    np.testing.assert_array_equal(output.mask_yx, mask)
    assert output.receipt["predicted_iou"] == score
    assert output.receipt["mask_sha256"] == DAPI_HASH

    # The publisher fixture is already model-encoded uint8 RGB (all channels identical).
    rgb = fixture["input"][0]
    np.testing.assert_array_equal(rgb, np.broadcast_to(rgb[:1], rgb.shape))
    with torch.inference_mode():
        model = ms._model(weights, None)
        masks, scores, embeddings, _ = ms._predict(
            model, rgb[0], fixture["box_prompts"][0]
        )
    pubmask = fixture["mask"][0, :, 0]
    np.testing.assert_array_equal(masks, pubmask)
    for label, actual in (
        ("mask", masks[None, :, None]),
        ("score", scores[None, :, None]),
        ("emb", embeddings),
    ):
        expected = np.load(out / f"reference-deposited-{label}.npy", allow_pickle=False)
        np.testing.assert_array_equal(actual, expected)
    receipt = {
        "dapi": output.receipt,
        "dapi_png_sha256": SOURCE_SHA,
        "dapi_source_doi": "10.5281/zenodo.4462097",
        "dapi_license": "CC-BY-4.0",
        "source_stack_zyx_origin": [9, 0, 204],
        "dapi_compared_pixels": int(mask.size),
        "dapi_mask_differences": 0,
        "publisher_compared_pixels": int(pubmask.size),
        "publisher_mask_differences": 0,
        "publisher_max_abs_score_difference": float(
            np.max(abs(scores - fixture["scores"].ravel()))
        ),
        "publisher_max_abs_embedding_difference": float(
            np.max(abs(embeddings - fixture["embeddings"]))
        ),
        "reference_mask_score_embeddings_exact_on_deposit": True,
        "reference_meta_sam_commit": ms.META_COMMIT,
        "publisher_adaptor_sha256": ADAPTOR_SHA,
        "reference_allocator": "upstream forward two heads at a time, verified against full 12-head replay",
    }
    (out / "comparison.json").write_text(json.dumps(receipt, indent=2) + "\n")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "mode", choices=("reference-dapi", "reference-deposited", "compare")
    )
    parser.add_argument("--assets", required=True, type=Path)
    parser.add_argument("--evidence", required=True, type=Path)
    args = parser.parse_args()
    if not __debug__:
        raise RuntimeError("Run with Python assertions enabled")
    args.evidence.mkdir(exist_ok=True, parents=True)
    check_file(SOURCE, SOURCE_SHA)
    check_file(args.assets / "v3-rdf.yaml", ms.RDF_SHA256)
    check_file(args.assets / "vit_b.pt", ms.WEIGHTS_SHA256)
    with Image.open(SOURCE) as image:
        raw = np.asarray(image)
    assert raw.dtype == np.dtype("<u2") and raw.shape == (1020, 1360)
    fixture = {}
    for name, digest in PUBLISHER.items():
        path = args.assets / f"v3-{name}.npy"
        check_file(path, digest)
        fixture[name] = np.load(path, allow_pickle=False)
    torch.set_num_threads(1)
    torch.set_num_interop_threads(1)
    if args.mode == "compare":
        compare(args.assets, args.evidence, raw, fixture)
    else:
        reference(
            args.assets,
            args.evidence,
            raw,
            fixture,
            args.mode.removeprefix("reference-"),
        )
    print(
        args.mode,
        "passed; process peak RSS (bytes on macOS)",
        resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,
    )


if __name__ == "__main__":
    main()
