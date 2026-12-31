"""Selected acquisition fields use the same raw rectangular reads as the workbench.

Browsing touches only the directory and requested samples. Its ephemeral stat token
is never a scientific fingerprint. A durable open verifies the entire file.
"""

from __future__ import annotations

import base64
import hashlib
import math
import os
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from pathlib import Path
from typing import TYPE_CHECKING, BinaryIO

import numpy as np

from .czi_codecs import CziError
from .lif_scenes import LifScene, inspect_lif_scenes
from .native_image import (
    DEFAULT_NATIVE_READ_BUDGET_BYTES,
    NativeCapabilities,
    NativeDimensions,
    NativeImageError,
    NativeImageMetadata,
    NativeLevel,
    NativeSelection,
    NativeSourceChangedError,
    NativeTimeCalibration,
    PhysicalCalibration,
    _canonical_shape,
    _file_identity,
    _identity_from_stat,
    _require_budget,
    _rgb_policy_without_profile,
)

if TYPE_CHECKING:
    from .czi_scenes import CziScene

_CHANGED = "The acquisition changed. Open the file again to refresh its series."
# Only the most recent preview index. No paths, handles, raw values or XML.
# A cache miss during concurrent browsing only costs another directory read.
_preview_index: tuple[str, str, tuple[LifScene | CziScene, ...]] | None = None


@contextmanager
def _opened(path: Path, expected: str | None = None) -> Iterator[tuple[BinaryIO, int, str]]:
    if path.is_symlink() or path.suffix.lower() not in {".czi", ".lif"}:
        raise NativeImageError("Choose a local Leica LIF or Zeiss CZI file.")
    identity = _file_identity(path)
    token = hashlib.sha256(repr(identity).encode()).hexdigest()
    if expected is not None and expected != token:
        raise NativeSourceChangedError(_CHANGED)
    try:
        with path.open("rb") as stream:
            if _identity_from_stat(os.fstat(stream.fileno())) != identity:
                raise NativeSourceChangedError(_CHANGED)
            yield stream, identity.size, token
            if path.is_symlink() or _file_identity(path) != identity:
                raise NativeSourceChangedError(_CHANGED)
    except OSError:
        raise NativeImageError("Could not read the selected acquisition.") from None
    except CziError as exc:
        raise NativeImageError(str(exc)) from exc


def _index(path: Path, stream: BinaryIO, size: int) -> tuple[LifScene | CziScene, ...]:
    try:
        if path.suffix.lower() == ".lif":
            return inspect_lif_scenes(stream, size)
        from .czi_scenes import inspect_czi

        scenes = inspect_czi(stream, size)
        if not 1 <= len(scenes) <= 4096 or any(s.index != i for i, s in enumerate(scenes)):
            raise NativeImageError("Choose Convert vendor images for this CZI layout.")
        return scenes
    except ValueError as exc:
        reason = str(exc)
        if path.suffix.lower() == ".czi" and "Convert vendor images" not in reason:
            reason += " For other CZI layouts choose Convert vendor images."
        raise NativeImageError(reason) from exc


def _select(scenes: tuple[LifScene | CziScene, ...], index: int) -> LifScene | CziScene:
    if type(index) is not int or not 0 <= index < len(scenes):
        raise NativeImageError("Select an available acquisition series.")
    return scenes[index]


def _describe(s: LifScene | CziScene) -> dict:
    return {
        "index": s.index,
        "width": s.width,
        "height": s.height,
        "channels": s.channels,
        "depth": s.depth,
        "frames": s.frames,
        "dtype": s.dtype,
        "spacing_um": list(s.spacing_um),
        "interval_s": s.interval_s,
        "field": s.field if isinstance(s, LifScene) else s.index,
        "tile": s.tile if isinstance(s, LifScene) else None,
    }


def browse(source: str) -> dict:
    global _preview_index
    path = Path(source)
    with _opened(path) as (stream, size, token):
        scenes = _index(path, stream, size)
        _preview_index = path.suffix.lower(), token, scenes
        return {
            "format": path.suffix[1:].upper(),
            "size_bytes": size,
            "identity": token,
            "series": [_describe(s) for s in scenes],
        }


def preview(
    source: str,
    identity: str,
    series: int,
    c: int,
    z: int,
    t: int,
    thumbnail: bool,
    detail: dict | None = None,
) -> dict:
    """Return a regular grid of *actual* pixels, in little-endian row order.

    Bounded rectangular reads avoid both whole-stack decompression and resampling
    ambiguity when probing an individual point in the browser.
    """
    if type(thumbnail) is not bool or not isinstance(identity, str):
        raise NativeImageError("Choose a valid preview size and acquisition.")
    path = Path(source)
    with _opened(path, identity) as (stream, size, _):
        cached = _preview_index
        scenes = (
            cached[2]
            if cached and cached[:2] == (path.suffix.lower(), identity)
            else _index(path, stream, size)
        )
        scene = _select(scenes, series)
        for i, n in ((c, scene.channels), (z, scene.depth), (t, scene.frames)):
            if type(i) is not int or not 0 <= i < n:
                raise NativeImageError("Choose a channel, plane and frame in this series.")
        x = y = 0
        width, height = scene.width, scene.height
        if detail is not None:
            # A detail is a fixed-size native patch, never an arbitrary read
            # request. Smaller axes include the entire available dimension.
            if thumbnail or not isinstance(detail, dict) or set(detail) != {"x", "y"}:
                raise NativeImageError("Choose a valid pixel detail.")
            x, y = detail["x"], detail["y"]
            width, height = min(width, 160), min(height, 160)
            if (
                type(x) is not int
                or type(y) is not int
                or not 0 <= x <= scene.width - width
                or not 0 <= y <= scene.height - height
            ):
                raise NativeImageError("Choose a pixel detail inside this field.")
        edge = 128 if thumbnail else 640
        dtype = np.dtype(scene.dtype).newbyteorder("<")
        step = max(
            1,
            math.ceil(max(width, height) / edge),
            math.ceil(width * height * dtype.itemsize / (32 << 20)),
        )
        args = dict(c=c, z=z, t=t, x=x, width=width)
        if not isinstance(scene, LifScene):
            # Plan the whole grid, so a compressed tile is decompressed only
            # once even when the preview samples hundreds of its rows.
            plan = scene.plan_read(**args, y=y, height=height, step=step)
            _require_budget(plan.peak_bytes, DEFAULT_NATIVE_READ_BUDGET_BYTES)
            values = plan.read(stream)
        elif step == 1:
            values = scene.read(stream, **args, y=y, height=height)
        else:
            rows = range(y, y + height, step)
            values = np.empty((len(rows), len(range(0, width, step))), dtype=dtype)
            for target, row in zip(values, rows, strict=True):
                target[:] = scene.read(stream, **args, y=row, height=1)[0, ::step]
        return {
            "series": series,
            "c": c,
            "z": z,
            "t": t,
            "step": step,
            **({"detail": {"x": x, "y": y}} if detail is not None else {}),
            "width": values.shape[1],
            "height": values.shape[0],
            "samples": base64.b64encode(values.astype(dtype, copy=False).tobytes()).decode("ascii"),
        }


@dataclass(frozen=True, slots=True)
class AcquisitionReader:
    scene: LifScene | CziScene
    identity: str
    series_count: int

    def metadata(self, digest: str) -> NativeImageMetadata:
        s = self.scene
        fmt = "LIF" if isinstance(s, LifScene) else "CZI"
        dims = NativeDimensions(s.frames, s.channels, s.depth, s.height, s.width)
        axes, shape = _canonical_shape(dims)
        order = s.source_axes if isinstance(s, LifScene) else axes
        x, y, z = s.spacing_um
        cal = None
        if x is not None and y is not None:
            if z is not None and s.depth > 1:
                cal = PhysicalCalibration("ZYX", (z, y, x), "µm")
            else:
                cal = PhysicalCalibration("YX", (y, x), "µm")
        timing = None
        if s.frames > 1 and s.interval_s is not None:
            timing = NativeTimeCalibration(
                source="lif-time-axis" if fmt == "LIF" else "czi-time-increment",
                uniform_interval=s.interval_s,
            )
        return NativeImageMetadata(
            format=fmt,
            axes=axes,
            shape=shape,
            source_axes=order,
            source_shape=tuple(getattr(dims, k.lower()) for k in order),
            dimensions=dims,
            levels=(NativeLevel(0, dims, cal),),
            channel_names=s.names,
            channel_dtypes=(s.dtype,) * s.channels,
            sample_semantics="none",
            physical_calibration=cal,
            sha256=digest,
            selected_series=s.index,
            series_count=self.series_count,
            capabilities=NativeCapabilities(
                region_read=True,
                select_t=s.frames > 1,
                select_c=s.channels > 1,
                select_z=s.depth > 1,
                pyramid_levels=False,
                tiled=not isinstance(s, LifScene) and s.tiled,
                read_modes=(fmt.lower() + "-region",),
            ),
            timing=timing,
            rgb_color_policy=_rgb_policy_without_profile("none"),
        )

    def read(self, path: Path, selection: NativeSelection) -> tuple[np.ndarray, str, int]:
        s = self.scene
        region = dict(
            c=selection.c,
            z=selection.z,
            t=selection.t,
            x=selection.x,
            y=selection.y,
            width=selection.width,
            height=selection.height,
        )
        with _opened(path, self.identity) as (stream, _, _):
            if isinstance(s, LifScene):
                peak = selection.width * selection.height * np.dtype(s.dtype).itemsize * 2
                _require_budget(peak, selection.budget_bytes)
                pixels = s.read(stream, **region)
            else:
                plan = s.plan_read(**region)
                peak = plan.peak_bytes
                _require_budget(peak, selection.budget_bytes)
                pixels = plan.read(stream)
        if str(pixels.dtype) != s.dtype:
            raise NativeImageError("The acquisition reader returned a different pixel type.")
        return pixels, path.suffix[1:].lower() + "-region", peak


def inspect_acquisition(path: Path, series: int) -> AcquisitionReader:
    with _opened(path) as (stream, size, identity):
        scenes = _index(path, stream, size)
        return AcquisitionReader(_select(scenes, series), identity, len(scenes))
