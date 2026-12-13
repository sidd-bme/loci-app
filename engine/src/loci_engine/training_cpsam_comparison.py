"""Compare two readouts using one verified original and fixed field transforms."""

from __future__ import annotations

import numpy as np

from .training_config import CPSAM, settings
from .training_cpsam_data import NECK, original
from .training_cpsam_ort import create_predictor
from .training_pixels import decode, normalize, tiled_logits


def initial(tensors):
    """Map the original readout to Loci heads, without upstream flow dynamics."""
    weights = {key: tensors[key] for key in NECK}
    for key in ("out.weight", "out.bias"):
        dy, dx, foreground = np.split(tensors[key], 3)
        boundary = np.full_like(foreground, -2.0 if key == "out.bias" else 0.0)
        weights[key] = np.concatenate((foreground, boundary, dx / 5, dy / 5))
    return weights


def pair(config, weights, check):
    settings(config)
    if config["architecture"] != CPSAM:
        raise ValueError("Comparison requires a Cellpose-SAM adaptation")
    tensors = original(check=check)
    prior = initial(tensors)
    forward = create_predictor(tensors, weights, check=check, reference=prior)

    def compare(image, guard):
        logits = tiled_logits(
            normalize(image, config["downsample"]), 256, forward, guard, paired=True
        )
        if guard:
            guard()
        fitted = decode(logits[:4], config, image.shape)
        if guard:
            guard()
        return fitted, decode(logits[4:], config, image.shape)

    return compare
