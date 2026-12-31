"""CoCoMASLD raw U-Net scores on one native brightfield PSR liver tile.

The caller binds the level-zero source, acquisition declaration (including
40× scan mode), orthogonal calibration and sample order. No stain or scale
inference. See docs/design/ZOO_COLLAGEN.md for the whole-slide boundary.
"""

from __future__ import annotations

import hashlib
import math
from collections.abc import Callable
from dataclasses import dataclass
from types import MappingProxyType

import numpy as np

REVISION = "342b81daf9eb9d2348d1c6ee2f358c9f182ea60e"
_PATH = f"{REVISION}/histology/collagen-segmentation"
SHAPE = (512, 512)
COLLAGEN = "cocomasld-psr-collagen"
TISSUE = "cocomasld-psr-tissue"


@dataclass(frozen=True, slots=True)
class Profile:
    profile_id: str
    name: str
    artifact_id: str
    sha256: str
    outputs: tuple[str, ...]
    processing: str
    version: str = REVISION[:12]
    domain: str = "Picrosirius red liver sections scanned in brightfield at 40×"
    terms: str = "MIT (repository)"
    rdf_url: str = f"https://github.com/mkatw/decoding-fibrosis/tree/{_PATH}"
    bytes: int = 6_366_648
    shape: tuple[int, int] = SHAPE
    dtypes: tuple[str, ...] = ("uint8",)
    reference_spacing_um: tuple[float, float] = (0.23, 0.23)

    @property
    def filename(self) -> str:
        return self.artifact_id + ".h5"

    @property
    def url(self) -> str:
        root = "https://raw.githubusercontent.com/mkatw/decoding-fibrosis"
        return f"{root}/{_PATH}/models/{self.filename}"


def _profile(key: str, output: str, digest: str, caution: str) -> Profile:
    return Profile(
        profile_id=key,
        name=f"CoCoMASLD PSR {output}",
        artifact_id=f"unet_mini_CoCoMASLD_PSR_{output}",
        sha256=digest,
        outputs=(output,),
        processing=(
            "One calibrated 512 × 512 native uint8 RGB tile at 40×. Divide by 255 without "
            f"resampling. Uncalibrated {output} sigmoid score before slide masking and blending. "
            f"{caution} No area fraction."
        ),
    )


MODELS = MappingProxyType(
    {
        COLLAGEN: _profile(
            COLLAGEN,
            "collagen",
            "e75e500c96109d57b244616cccc9802d59fc8e5b17a0a2977f74d0d3cb691e4f",
            "Staining changes can cause over-segmentation.",
        ),
        TISSUE: _profile(
            TISSUE,
            "tissue",
            "962c673175e7ee36db8798093c5a3db4bad38d46f00dc052660fe8d0ef7e7986",
            "Check tissue voids and edges. No closing or filling.",
        ),
    }
)


def plan_grid(model_id: str, shape_yx, *, spacing_yx_um) -> dict:
    """Require explicit calibration. No validated tolerance around the reference exists."""
    if type(model_id) is not str or model_id not in MODELS:
        raise ValueError("Unknown CoCoMASLD PSR model")
    if (
        not isinstance(shape_yx, (tuple, list))
        or len(shape_yx) != 2
        or any(type(n) is not int for n in shape_yx)
        or tuple(shape_yx) != SHAPE
    ):
        raise ValueError("PSR requires one native 512 × 512 tile")
    error = "Supply finite positive calibrated PSR Y and X spacing in µm/px"
    if (
        not isinstance(spacing_yx_um, (tuple, list))
        or len(spacing_yx_um) != 2
        or any(
            isinstance(v, (bool, np.timedelta64))
            or not isinstance(v, (int, float, np.integer, np.floating))
            for v in spacing_yx_um
        )
    ):
        raise ValueError(error)
    try:
        spacing = list(map(float, spacing_yx_um))
    except OverflowError:
        raise ValueError(error) from None
    if any(not math.isfinite(v) or v <= 0 for v in spacing):
        raise ValueError(error)
    return {
        "native_shape_yx": list(SHAPE),
        "spacing_yx_um": spacing,
        "reference_spacing_yx_um": list(MODELS[model_id].reference_spacing_um),
        "input_resampling": "none",
    }


# Both exact HDF5 files have the same contiguous little-endian float32 layout.
# Name suffix, kernel side, input/output channels, absolute HWIO and bias offsets.
# The offline reference checks every slot against its named HDF5 dataset.
_LAYERS = (
    ("down0_0", 3, 3, 32, 37680, 43184),
    ("down0_1", 3, 32, 32, 47280, 43312),
    ("down1_conv_0", 3, 32, 64, 87408, 43440),
    ("down1_conv_1", 3, 64, 64, 164936, 43696),
    ("down2_conv_0", 3, 64, 128, 317168, 43952),
    ("down2_conv_1", 3, 128, 128, 616400, 44464),
    ("up0_conv_before_concat_0", 3, 128, 64, 1668312, 1512936),
    ("up0_conv_after_concat_0", 3, 128, 64, 1215464, 1512424),
    ("up0_conv_after_concat_1", 3, 64, 64, 1516520, 1512680),
    ("up1_conv_before_concat_0", 3, 64, 32, 2086976, 1513448),
    ("up1_conv_after_concat_0", 3, 64, 32, 1968776, 1513192),
    ("up1_conv_after_concat_1", 3, 32, 32, 2046472, 1513320),
    ("output", 1, 32, 1, 44976, 45104),
)


def _weights(profile: Profile, checkpoint: bytes, check):
    if (
        type(checkpoint) is not bytes
        or len(checkpoint) != profile.bytes
        or hashlib.sha256(checkpoint).hexdigest() != profile.sha256
    ):
        raise ValueError("PSR requires the selected checkpoint's exact size and SHA-256")
    state = {}
    for name, k, inputs, outputs, kernel_offset, bias_offset in _LAYERS:
        check()
        shape = (k, k, inputs, outputs)
        kernel = np.frombuffer(checkpoint, "<f4", math.prod(shape), kernel_offset).reshape(shape)
        bias = np.frombuffer(checkpoint, "<f4", outputs, bias_offset)
        if not np.isfinite(kernel).all() or not np.isfinite(bias).all():
            raise ValueError("Non-finite PSR weights")
        state[name] = (kernel.transpose(3, 2, 0, 1).copy(order="C"), bias.copy())
    return state


def _forward(torch, state, x, check):
    from .zoo_gel_network import _conv as bounded_conv

    f = torch.nn.functional

    def conv(x, name):
        check()
        kernel, bias = state[name]
        y = bounded_conv(x, torch.from_numpy(kernel), torch.from_numpy(bias))
        return y if name == "output" else y.relu_()

    def pair(x, prefix):
        return conv(conv(x, prefix + "_0"), prefix + "_1")

    skip0 = pair(x, "down0")
    skip1 = pair(f.max_pool2d(skip0, 2), "down1_conv")
    x = pair(f.max_pool2d(skip1, 2), "down2_conv")
    for level, skip in enumerate((skip1, skip0)):
        check()
        x = f.interpolate(x, scale_factor=2, mode="bilinear", align_corners=False)
        x = conv(x, f"up{level}_conv_before_concat_0")
        x = pair(torch.cat((x, skip), dim=1), f"up{level}_conv_after_concat")
    return conv(x, "output")


def predict(
    model_id: str,
    checkpoint: bytes,
    image_yxrgb: np.ndarray,
    *,
    spacing_yx_um,
    cancel_check: Callable[[], bool | None] | None = None,
) -> dict[str, np.ndarray]:
    """Return only the selected head's unfiltered, uncalibrated float32 YX scores."""

    def check():
        if cancel_check is not None and cancel_check():
            raise InterruptedError("PSR prediction cancelled")

    check()
    if (
        type(image_yxrgb) not in (np.ndarray, np.memmap)
        or image_yxrgb.ndim != 3
        or image_yxrgb.shape[-1] != 3
        or image_yxrgb.dtype != np.uint8
    ):
        raise ValueError("PSR requires original uint8 YX RGB samples")
    plan_grid(model_id, image_yxrgb.shape[:2], spacing_yx_um=spacing_yx_um)
    profile = MODELS[model_id]
    # Match the slide reader's true division followed by float32 conversion.
    rgb = (np.asarray(image_yxrgb) / 255).astype(np.float32)
    state = _weights(profile, checkpoint, check)
    check()
    from . import instanseg_backend as runtime

    if not runtime._EXECUTION_LOCK.acquire(blocking=False):
        raise ValueError("The CPU prediction worker is busy")
    try:
        torch, _ = runtime._import_and_verify_runtime()
        with runtime._torch_cpu_execution(torch), torch.device("cpu"):
            data = torch.from_numpy(rgb.transpose(2, 0, 1).copy())[None]
            logits = _forward(torch, state, data, check)
            check()
            if (
                not isinstance(logits, torch.Tensor)
                or logits.shape != (1, 1, *SHAPE)
                or logits.device.type != "cpu"
                or logits.dtype != torch.float32
                or not torch.isfinite(logits).all().item()
            ):
                raise ValueError("Invalid PSR network output")
            score = torch.sigmoid(logits[0, 0]).numpy().copy(order="C")
    finally:
        runtime._EXECUTION_LOCK.release()
    check()
    if not np.isfinite(score).all() or score.min() < 0 or score.max() > 1:
        raise ValueError("Invalid PSR scores")
    score.flags.writeable = False
    return {profile.outputs[0]: score}
