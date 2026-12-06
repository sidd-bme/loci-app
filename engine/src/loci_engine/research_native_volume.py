"""Common level-zero scalar ZYX selection and regular-grid checks for native models."""

import numpy as np

from .quantitative import integer
from .research_result_context import _native_level0

SELECTION = {"t", "c", "z", "z_stop", "level", "x", "y", "width", "height"}


def selection_shape_zyx(selection):
    return selection["z_stop"] - selection["z"], selection["height"], selection["width"]


def native_scalar_level(source, series, selection, method):
    metadata = source["metadata"]
    if (
        source.get("source_kind") != "native"
        or source.get("derivation") is not None
        or metadata.get("sample_semantics") != "none"
        or metadata.get("palette") is not None
        or "S" in metadata["axes"]
        or "Z" not in metadata["axes"]
        or type(series) is not int
        or series != metadata["selected_series"]
    ):
        raise ValueError(f"{method} requires an original scalar native series with a Z axis")
    level = _native_level0(metadata["levels"][0])
    if level is None or level.dimensions.s != 1:
        raise ValueError("Invalid scalar acquisition grid")
    if not isinstance(selection, dict) or set(selection) != SELECTION:
        raise ValueError(f"Incomplete or unsupported {method} selection")
    dims = level.dimensions
    for name in ("x", "y", "z", "t", "c"):
        integer(selection[name], name, 0, getattr(dims, name) - 1)
    integer(selection["level"], "native level", 0, 0)
    for size, axis in (("width", "x"), ("height", "y")):
        integer(selection[size], size, 1, getattr(dims, axis) - selection[axis])
    integer(selection["z_stop"], "z_stop", selection["z"] + 1, dims.z)
    return level


def spacing_zyx_um(geometry, method):
    scale = {"nm": 0.001, "um": 1, "mm": 1000, "m": 1_000_000}.get(geometry.unit)
    if scale is None or geometry.axes != "ZYX":
        raise ValueError(f"{method} requires calibrated native ZYX")
    return tuple(value * scale for value in geometry.orthogonal_spacing())


def validate_stage_positions(metadata, selection, spacing, method):
    # Stage coordinates can corroborate the grid. They have no defined pixel anchor.
    stage = {}
    for item in metadata.get("plane_positions", []):
        z = item["z"]
        if (
            item["t"] == selection["t"]
            and item["c"] == selection["c"]
            and selection["z"] <= z < selection["z_stop"]
        ):
            for axis, (raw, value) in enumerate(
                zip(item["position_xyz"], item["position_micrometres_xyz"], strict=True)
            ):
                if raw is not None and value is None:
                    raise ValueError(
                        f"{method} requires physical units on declared OME plane positions"
                    )
                if value is not None:
                    stage.setdefault(axis, []).append((z, value))
    for axis, values in stage.items():
        values.sort()
        for (z0, a), (z1, b) in zip(values, values[1:], strict=False):
            expected = 0 if axis < 2 else (z1 - z0) * spacing[0]
            if axis == 2 and b < a:
                raise ValueError(
                    f"Descending OME Z positions are unsupported by this {method} grid"
                )
            if not np.isclose(b - a, expected, atol=1e-6, rtol=0):
                raise ValueError("OME plane positions disagree with the declared native ZYX grid")
