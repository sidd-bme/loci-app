"""The flat, scalar ImageJ 1.x TIFF calibration profile. No pixel reads."""

from __future__ import annotations

import re
from dataclasses import dataclass
from fractions import Fraction
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    import tifffile

IMAGEJ_TIFF = "ImageJ-TIFF"
_MAX_CHANNELS = 64
_MAX_DESCRIPTION = 4096
_UM = {
    "micron": 1,
    "um": 1,
    r"\u00B5m": 1,
    r"\u00b5m": 1,
    r"\u03BCm": 1,
    r"\u03bcm": 1,
    "nm": Fraction(1, 1000),
    "mm": 1000,
    "cm": 10_000,
}
# Allow only ordinary scalar strip tags, display metadata and ImageJ annotations.
# This excludes SubIFDs, positions, GeoTIFF, vendor and transform extensions.
_TAGS = frozenset((254, 256, 257, 258, 259, 262, 270, 273, 274, 277, 278, 279, 282, 283, 284))
_TAGS |= {296, 305, 306, 317, 339, 50838, 50839}
_FIELDS = frozenset(
    ("ImageJ", "images", "channels", "hyperstack", "mode", "unit", "loop", "min", "max")
)


class ImageJCalibrationError(ValueError):
    """A declared scale cannot be safely represented on the native grid."""


def _description(page: tifffile.TiffPage) -> str | None:
    tags = page.tags.getall(270, [])
    if not tags:
        return None
    tag = tags[0]
    if (
        len(tags) != 1
        or tag.dtype != 2  # ASCII
        or tag.count > _MAX_DESCRIPTION
        or not isinstance(tag.value, str)
        or not tag.value.isascii()
        or not 1 <= tag.count - len(tag.value) <= 3  # trailing newline and NUL
        or re.search(r"[^ -~\r\n]", tag.value)
    ):
        raise ImageJCalibrationError("Ambiguous or unsupported ImageJ description.")
    return tag.value


def _resolution(page: tifffile.TiffPage, code: int) -> Fraction:
    tags = page.tags.getall(code, [])
    if len(tags) != 1 or tags[0].dtype != 5 or tags[0].count != 1:  # RATIONAL
        raise ImageJCalibrationError("ImageJ requires one unsigned X and Y resolution per plane.")
    numerator, denominator = tags[0].value
    if numerator <= 0 or denominator <= 0:
        raise ImageJCalibrationError("ImageJ X and Y resolution ratios must be positive.")
    return Fraction(numerator, denominator)


@dataclass(frozen=True)
class ImageJScale:
    description: str
    channels: int
    x_resolution: Fraction
    y_resolution: Fraction
    spacing_yx: tuple[float, float]
    resolution_unit: int

    def check_series(self, tif: tifffile.TiffFile, series: tifffile.TiffPageSeries) -> None:
        if (
            tif.is_bigtiff
            or len(tif.series) != 1
            or series.kind != "imagej"
            or len(series.levels) != 1
            or series.axes != ("YX" if self.channels == 1 else "CYX")
            or len(series) != self.channels
            or series.dtype.name not in {"uint8", "uint16", "float32"}
        ):
            raise ImageJCalibrationError("ImageJ calibration requires one scalar YX or CYX series.")
        # ImageJ may describe a virtual stack or ignore trailing IFDs. Require
        # exactly one real directory per plane without walking an unbounded tail.
        try:
            tif.pages[self.channels - 1]
        except IndexError as exc:
            raise ImageJCalibrationError("Missing ImageJ calibration plane.") from exc
        try:
            tif.pages[self.channels]
        except IndexError:
            return
        raise ImageJCalibrationError("Unexpected additional ImageJ planes.")

    def check_plane(self, page: tifffile.TiffPage, index: int, start: int | None) -> None:
        # A virtual ImageJ series can advertise contiguous bytes from just
        # its first IFD. Its actual directories must agree with that layout.
        if page.index != index or (
            start is not None
            and (
                not page.dataoffsets
                or not page.is_final
                or page.dataoffsets[0] != start + index * page.nbytes
            )
        ):
            raise ImageJCalibrationError("ImageJ plane offsets disagree with the series.")
        codes = {tag.code for tag in page.tags}
        if (
            page.axes != "YX"
            or page.photometric != 1  # MINISBLACK
            or len(codes) != len(page.tags)
            or not codes <= _TAGS
            or page.tags.valueof(254, 0) != 0
            or _description(page) not in {None, self.description}
        ):
            raise ImageJCalibrationError("Conflicting or unsupported ImageJ plane metadata.")
        units = page.tags.getall(296, [])
        if (
            len(units) != 1
            or units[0].dtype != 3  # SHORT
            or units[0].count != 1
            or units[0].value != self.resolution_unit
        ):
            raise ImageJCalibrationError(
                "ImageJ requires an explicit ResolutionUnit matching its declared length unit."
            )
        if (
            _resolution(page, 282) != self.x_resolution
            or _resolution(page, 283) != self.y_resolution
        ):
            raise ImageJCalibrationError("ImageJ resolution differs between planes.")


def declared_scale(tif: tifffile.TiffFile) -> ImageJScale | None:
    """Called only for non-OME ImageJ candidates, before constructing the series."""
    page = tif.pages[0]
    # tifffile also recognizes SCIFIO and folds duplicate properties. ImageJ
    # reads Java Properties, so admit only simple unambiguous assignments.
    if not (page.imagej_description or "").startswith("ImageJ="):
        return None
    description = _description(page)
    if not description:
        return None
    fields: dict[str, str] = {}
    for line in description.splitlines():
        key, sep, value = line.partition("=")
        if not sep or key in fields or key != key.strip() or value != value.strip():
            raise ImageJCalibrationError("Ambiguous or repeated ImageJ property.")
        fields[key] = value
    unit = fields.get("unit")
    if unit in {None, "", "pixel", "pixels", "px"}:
        return None
    if unit not in _UM:
        raise ImageJCalibrationError("ImageJ length unit must be micron, um, nm, mm or cm.")
    if not re.fullmatch(r"1\.\d{2}[a-z]?", fields["ImageJ"]) or fields.keys() - _FIELDS:
        raise ImageJCalibrationError(
            "Unsupported ImageJ version, axes, origin, unit override or additional properties."
        )
    if any("\\" in value for key, value in fields.items() if key != "unit"):
        raise ImageJCalibrationError("Unsupported ImageJ property escape.")
    count = fields.get("channels", "1")
    if (
        not re.fullmatch(r"[1-9][0-9]?", count)
        or int(count) > _MAX_CHANNELS
        or fields.get("images", "1") != count
    ):
        raise ImageJCalibrationError("ImageJ requires one scalar plane per channel (1–64).")
    x, y = _resolution(page, 282), _resolution(page, 283)
    # Tiff writers can insert two 1/1 placeholders even when no scale was supplied.
    if page.tags[282].value == page.tags[283].value == (1, 1):
        raise ImageJCalibrationError("ImageJ resolution is indistinguishable from TIFF defaults.")
    dy, dx = float(_UM[unit] / y), float(_UM[unit] / x)
    if not (1e-9 <= dy <= 1e9 and 1e-9 <= dx <= 1e9 and dy * dx > 1e-15):
        raise ImageJCalibrationError("ImageJ spacing is outside the supported geometry range.")
    # ImageJ writes RESUNIT.CENTIMETER for cm and RESUNIT.NONE for
    # microscopy units. Never apply the TIFF and ImageJ conversions twice.
    return ImageJScale(description, int(count), x, y, (dy, dx), 3 if unit == "cm" else 1)
