"""Offline scalar-plane box prompting with pinned µSAM SAM1 microscopy models.

Archit et al., Nat Methods (10.1038/s41592-024-02580-4). Only the interactive
decoder is used. The published automatic-instance decoders are separate assets.
"""

from __future__ import annotations

import hashlib
import importlib.metadata
import importlib.util
import io
import math
import threading
from dataclasses import dataclass
from pathlib import Path
from types import MethodType

import numpy as np

from . import cpu_torch
from .microsam_variants import DEFAULT_MODEL_ID, Variant, variant

# Preserve the original API and every field of an archived ViT-B receipt.
_BASE = variant()
MODEL_ID = DEFAULT_MODEL_ID
MICROSAM_COMMIT = _BASE.microsam_commit
WEIGHTS_SHA256 = _BASE.weights_sha256
WEIGHTS_BYTES = _BASE.weights_bytes
WEIGHTS_XXH128 = _BASE.weights_xxh128
WEIGHTS_URL = _BASE.weights_url
RDF_SHA256 = _BASE.rdf_sha256
META_COMMIT = "dca509fe793f601edb92606367a655c15ac00fdf"
SAM_SOURCES = {
    "dd5cd74cf67e207661012b61b3989fb8c585cca494b1da29f08e1629087fdb40": "segment-anything 1.0",
    "83ddac05880369e35dd1030b5a469b09ecf898298a3b1a92dc5cc4c516d234fc": META_COMMIT,
}
TORCH_GIT = "cf30153c4c131c8164ee7798e5022d810682e2cb"
_LOCK = threading.Lock()
_MANAGED = object()


@dataclass(frozen=True)
class PromptMask:
    mask_yx: np.ndarray
    receipt: dict


def _hash(array):
    return hashlib.sha256(memoryview(np.ascontiguousarray(array)).cast("B")).hexdigest()


def _cancel(check):
    if check is not None and check():
        raise InterruptedError("µSAM box prediction cancelled")


def _prepare(raw, box_xyxy):
    if (
        not isinstance(raw, np.ndarray)
        or raw.ndim != 2
        or min(raw.shape) < 2
        or max(raw.shape) > 4096
        or raw.size > 4_194_304
        or raw.dtype.kind not in "uif"
        or raw.dtype.itemsize > 4
    ):
        raise ValueError("µSAM requires a bounded scalar YX plane of up to 4,194,304 pixels")
    box = np.asarray(box_xyxy)
    h, w = raw.shape
    if (
        box.shape != (4,)
        or box.dtype.kind not in "iuf"
        or not np.isfinite(box).all()
        or not (0 <= box[0] < box[2] <= w - 1 and 0 <= box[1] < box[3] <= h - 1)
    ):
        raise ValueError("µSAM needs ordered XYXY pixel-centre coordinates inside the source")
    box = box.astype(np.float32)
    if box[0] >= box[2] or box[1] >= box[3]:
        raise ValueError("µSAM XYXY bounds coincide at model coordinate precision")
    snapshot = raw.copy(order="C")
    values = snapshot.astype(np.float32)
    lo, hi = float(values.min()), float(values.max())
    if not math.isfinite(hi - lo) or hi == lo or hi - lo > float(np.finfo(np.float32).max):
        raise ValueError("µSAM needs nonconstant finite float32 source intensities")
    # micro_sam.util._to_image, per scalar channel before conversion to RGB.
    values -= np.float32(lo)
    values /= values.max() + np.float32(1e-7)
    return snapshot, (values * 255).astype(np.uint8), box, (lo, hi)


def _sam_source():
    spec = importlib.util.find_spec("segment_anything")
    if spec is None or spec.origin is None or Path(spec.origin).name != "__init__.py":
        raise ValueError("µSAM needs the verified optional segment-anything runtime")
    root = Path(spec.origin).parent
    digest = hashlib.sha256()
    for file in sorted(root.rglob("*.py")):
        if file.is_symlink() or not file.is_file():
            raise ValueError("µSAM needs the verified segment-anything source files")
        name = file.relative_to(root).as_posix().encode()
        digest.update(name + b"\0" + file.read_bytes() + b"\0")
    identity = digest.hexdigest()
    if identity not in SAM_SOURCES:
        raise ValueError("µSAM segment-anything implementation does not match the verified runtime")
    return identity


def _headwise_attention(module, x):
    # Meta SAM image_encoder.Attention (Apache-2.0), with independent heads
    # evaluated sequentially. Projection and relative positions retain full precision.
    import torch
    from segment_anything.modeling.image_encoder import get_rel_pos

    batch, h, w, channels = x.shape
    heads = module.num_heads
    qkv = module.qkv(x).reshape(batch, h * w, 3, heads, -1).permute(2, 0, 3, 1, 4)
    q, k, v = qkv.unbind(0)
    # Preserve the publisher's batched relative-position contractions. Splitting
    # these contractions as well can select a different BLAS reduction order.
    spatial_q = q.reshape(batch * heads, h, w, -1)
    rel_h = torch.einsum("bhwc,hkc->bhwk", spatial_q, get_rel_pos(h, h, module.rel_pos_h))
    rel_w = torch.einsum("bhwc,wkc->bhwk", spatial_q, get_rel_pos(w, w, module.rel_pos_w))
    rel_h = rel_h.reshape(batch, heads, h, w, h, 1)
    rel_w = rel_w.reshape(batch, heads, h, w, 1, w)
    output = x.new_empty((batch, heads, h * w, channels // heads))
    for head in range(heads):
        logits = (q[:, head] * module.scale) @ k[:, head].transpose(-2, -1)
        scores = logits.reshape(batch, h, w, h, w) + rel_h[:, head] + rel_w[:, head]
        weights = scores.reshape(batch, h * w, h * w).softmax(dim=-1)
        output[:, head] = weights @ v[:, head]
    return module.proj(output.transpose(1, 2).reshape(batch, h, w, channels))


def _model(checkpoint, cancel_check, spec: Variant = _BASE):
    import torch
    from segment_anything import sam_model_registry

    # Use the verified immutable bytes for restricted loading, without reopening a selected path.
    state = torch.load(io.BytesIO(checkpoint), map_location="cpu", weights_only=True)
    _cancel(cancel_check)
    if spec.architecture == "vit_t":
        from .microsam_tiny import build_tiny_sam

        model = build_tiny_sam()
    else:
        with torch.device("meta"):
            model = sam_model_registry[spec.architecture](checkpoint=None)
    model.load_state_dict(state, strict=True, assign=True)
    if any(buffer.device.type != "cpu" for buffer in model.buffers()):
        raise ValueError("µSAM numerical buffers must reside on the CPU")
    if spec.architecture == "vit_t":
        blocks = model.image_encoder.layers
    else:
        blocks = model.image_encoder.blocks
        for block in blocks:
            if block.window_size == 0:
                block.attn.forward = MethodType(_headwise_attention, block.attn)
    for block in blocks:
        block.register_forward_pre_hook(lambda *_: _cancel(cancel_check))
    return model.eval()


@dataclass(frozen=True, slots=True)
class _Encoded:
    # Keep only the small decoder, prompt encoder and one 4 MiB feature plane.
    # No source pixels, image encoder, checkpoint bytes, file handles or job callbacks.
    prompt_encoder: object
    mask_decoder: object
    features: object
    size: tuple[int, int]
    side: int
    threshold: float


@dataclass(slots=True)
class PromptSession:
    """One in-memory entry scoped to an open study's private worker."""

    entry: tuple[tuple, _Encoded] | None = None


def _encode(model, plane):
    import torch
    import torch.nn.functional as f
    from segment_anything.utils.transforms import ResizeLongestSide

    h, w = plane.shape
    side = model.image_encoder.img_size
    size = ResizeLongestSide.get_preprocess_shape(h, w, side)
    image = torch.from_numpy(plane).float()[None, None].expand(1, 3, h, w)
    resized = f.interpolate(image, size=size, mode="bilinear", align_corners=False, antialias=True)
    features = model.image_encoder(model.preprocess(resized))
    if (
        features.shape != (1, 256, 64, 64)
        or features.dtype != torch.float32
        or not torch.isfinite(features).all()
        or side != 1024
        or model.mask_threshold != 0.0
    ):
        raise ValueError("µSAM produced an invalid embedding")
    return _Encoded(
        model.prompt_encoder, model.mask_decoder, features, size, side, model.mask_threshold
    )


def _decode(encoded, shape, boxes):
    import torch
    import torch.nn.functional as f

    h, w = shape
    size = encoded.size
    prompts = torch.as_tensor(boxes, dtype=torch.float32).reshape(-1, 2, 2).clone()
    prompts[..., 0] *= size[1] / w
    prompts[..., 1] *= size[0] / h
    sparse, dense = encoded.prompt_encoder(points=None, boxes=prompts.reshape(-1, 4), masks=None)
    low, scores = encoded.mask_decoder(
        image_embeddings=encoded.features,
        image_pe=encoded.prompt_encoder.get_dense_pe(),
        sparse_prompt_embeddings=sparse,
        dense_prompt_embeddings=dense,
        multimask_output=False,
    )
    # Meta SAM Sam.postprocess_masks (Apache-2.0), without keeping the encoder alive.
    full = f.interpolate(low, (encoded.side, encoded.side), mode="bilinear", align_corners=False)
    logits = f.interpolate(
        full[..., : size[0], : size[1]], (h, w), mode="bilinear", align_corners=False
    )
    if not torch.isfinite(logits).all() or not torch.isfinite(scores).all():
        raise ValueError("µSAM produced a non-finite output")
    return (logits[:, 0] > encoded.threshold).numpy(), scores[:, 0].numpy()


def _predict(model, plane, boxes):
    """Uncached numerical replay for the publisher's single-image tensor fixtures."""
    encoded = _encode(model, plane)
    masks, scores = _decode(encoded, plane.shape, boxes)
    return masks, scores, encoded.features.numpy(), encoded.size


def receipt_identity(spec: Variant) -> dict:
    identity = {
        "schema": "loci.microsam-box/v1"
        if spec.model_id == DEFAULT_MODEL_ID
        else "loci.microsam-box/v2",
        "model": spec.model_id,
        "microsam_commit": spec.microsam_commit,
        "bioimageio_artifact": spec.repository + "/v3",
        "method_doi": "10.1038/s41592-024-02580-4",
        "weights_source": spec.weights_url,
        "rdf_sha256": spec.rdf_sha256,
        "weights_sha256": spec.weights_sha256,
        "registry_xxh128": spec.weights_xxh128,
        "weights_license": "CC-BY-4.0",
    }
    if spec.is_em:
        identity.update(
            registry_name=f"{spec.architecture}_em_organelles",
            model_modality="electron microscopy",
        )
    if spec.architecture == "vit_t":
        identity.update(
            mobilesam_commit="f706ad9c4eb7f219c00d9050e46328518ffb65d2",
            tinyvit_source_sha256="e6432ce8eee4727e921ab5b0530631fd71453f760247734f8fe63604cff4d303",
            tinyvit_implementation="loci.tinyvit-5m/v1" if spec.is_em else "loci.tinyvit-5m-lm/v1",
        )
    return identity


def runtime_installed() -> bool:
    """Check the installed CPU package metadata without loading the numerical libraries."""
    try:
        versions_match = (
            importlib.metadata.version("torch"),
            importlib.metadata.version("torchvision"),
        ) == cpu_torch.BASE and np.__version__ == "2.4.6"
        return versions_match and _sam_source() in SAM_SOURCES
    except (importlib.metadata.PackageNotFoundError, OSError, ValueError):
        return False


def check_runtime() -> str:
    """Verify the explicitly activated numerical runtime and return the SAM source digest."""
    source_code = _sam_source()
    try:
        import torch
        import torchvision
    except (ImportError, OSError, RuntimeError) as exc:
        raise ValueError("µSAM needs the verified optional PyTorch CPU runtime") from exc

    if (
        (str(torch.__version__), str(torchvision.__version__)) != cpu_torch.local_pair()
        or torch.version.cuda is not None
        or torch.version.git_version != TORCH_GIT
        or np.__version__ != "2.4.6"
    ):
        raise ValueError("µSAM needs its verified numerical CPU runtime")
    return source_code


def predict_microsam_box(
    raw_yx, *, box_xyxy, checkpoint: bytes, cancel_check=None, model_id: str = DEFAULT_MODEL_ID
):
    """Verify and use explicitly supplied checkpoint bytes without a study cache."""
    if type(checkpoint) is not bytes:
        raise ValueError("Expected immutable µSAM checkpoint bytes")
    return _predict_box(
        raw_yx,
        box_xyxy=box_xyxy,
        checkpoint=checkpoint,
        cancel_check=cancel_check,
        model_id=model_id,
    )


def predict_study_box(
    raw_yx, *, box_xyxy, cancel_check, model_id: str, session: PromptSession, plane_binding: str
):
    """Recheck the managed checkpoint on every prompt, including embedding hits."""
    return _predict_box(
        raw_yx,
        box_xyxy=box_xyxy,
        checkpoint=_MANAGED,
        cancel_check=cancel_check,
        model_id=model_id,
        session=session,
        plane_binding=plane_binding,
    )


def _predict_box(
    raw_yx,
    *,
    box_xyxy,
    checkpoint,
    cancel_check=None,
    model_id: str = DEFAULT_MODEL_ID,
    session: PromptSession | None = None,
    plane_binding: str | None = None,
):
    """Return one boolean mask in raw_yx pixel centres for one ordered native box."""
    _cancel(cancel_check)
    spec = variant(model_id)
    if session is not None and (
        type(plane_binding) is not str
        or len(plane_binding) != 64
        or any(c not in "0123456789abcdef" for c in plane_binding)
    ):
        raise ValueError("A reusable µSAM embedding needs the registered source and plane identity")
    source, plane, box, intensity = _prepare(raw_yx, box_xyxy)
    if checkpoint is not _MANAGED and (
        type(checkpoint) is not bytes
        or len(checkpoint) != spec.weights_bytes
        or hashlib.sha256(checkpoint).hexdigest() != spec.weights_sha256
    ):
        raise ValueError(f"Select the exact {spec.repository} v3 µSAM interactive checkpoint")
    source_code = check_runtime()
    import torch
    import torchvision

    raw_sha, encoded_sha = _hash(source), _hash(plane)
    key = (
        plane_binding,
        source.shape,
        source.dtype.str,
        raw_sha,
        encoded_sha,
        spec.model_id,
        spec.weights_sha256,
        source_code,
        TORCH_GIT,
        str(torch.__version__),
        str(torchvision.__version__),
        np.__version__,
    )
    with _LOCK:
        _cancel(cancel_check)
        previous = torch.get_num_threads()
        try:
            torch.set_num_threads(1)
            with torch.inference_mode(), torch.autocast("cpu", enabled=False):
                entry = session.entry if session is not None else None
                if entry is not None and entry[0] == key:
                    from .microsam_setup import verify_checkpoint

                    verify_checkpoint(model_id=model_id, cancel_check=cancel_check)
                    encoded = entry[1]
                else:
                    if session is not None:
                        session.entry = None
                    del entry
                    if checkpoint is _MANAGED:
                        from .microsam_setup import require_checkpoint

                        checkpoint = require_checkpoint(
                            model_id=model_id, cancel_check=cancel_check
                        )
                    model = _model(checkpoint, cancel_check, spec)
                    del checkpoint
                    encoded = _encode(model, plane)
                    del model
                _cancel(cancel_check)
                masks, scores = _decode(encoded, plane.shape, box[None])
                size = encoded.size
                _cancel(cancel_check)
                if session is not None:
                    session.entry = key, encoded
        finally:
            torch.set_num_threads(previous)
    _cancel(cancel_check)
    mask = masks[0]
    mask.setflags(write=False)
    return PromptMask(
        mask,
        {
            **receipt_identity(spec),
            "axes": "YX",
            "shape_yx": list(source.shape),
            "source_dtype": source.dtype.str,
            "source_sha256": raw_sha,
            "input_min_max": list(intensity),
            "uint8_sha256": encoded_sha,
            "normalization": "float32 min-max over YX, epsilon 1e-7, truncate uint8, repeat RGB",
            "resized_yx": list(size),
            "encoder_canvas_yx": [1024, 1024],
            "resampling": "bilinear, antialias, align_corners=False; pad bottom/right",
            "prompt": {
                "kind": "box",
                "frame": "zero-based native pixel centres",
                "xyxy": box.tolist(),
            },
            "output": "single prompted binary mask",
            "multimask_output": False,
            "mask_sha256": _hash(mask),
            "foreground_pixels": int(mask.sum()),
            "predicted_iou": float(scores[0]),
            "threshold_logits": 0.0,
            "runtime": {
                "torch": str(torch.__version__),
                "torch_git": TORCH_GIT,
                "torchvision": str(torchvision.__version__),
                "numpy": np.__version__,
                "sam_source_sha256": source_code,
                "device": "cpu",
                "threads": 1,
            },
        },
    )
