"""Local analysis engine for Loci."""

from __future__ import annotations

import os
from typing import TYPE_CHECKING

# The binding's runtime API is too late to prevent the native 1DS uploader
# from starting. Set this before any optional provider can import ONNX Runtime.
os.environ["ORT_DISABLE_TELEMETRY"] = "1"

from .models import ENGINE_VERSION, CellposeSettings, SegmentationSettings
from .profiles import CELLPOSE_PROFILE_ID, CLASSICAL_PROFILE, SegmentationProfile

if TYPE_CHECKING:
    import numpy as np

    from .segment import SegmentationOutput


def segment_image(
    image: np.ndarray,
    settings: SegmentationSettings,
    *,
    working_bytes: int | None = None,
) -> SegmentationOutput:
    """Load the numerical backend only when an image analysis is requested."""
    from .segment import segment_image as execute_segment

    return execute_segment(image, settings, working_bytes=working_bytes)


__all__ = [
    "CLASSICAL_PROFILE",
    "CELLPOSE_PROFILE_ID",
    "CellposeSettings",
    "ENGINE_VERSION",
    "SegmentationProfile",
    "SegmentationSettings",
    "segment_image",
]
