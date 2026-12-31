"""Exact integer accounting for one rectangular area on the native Visium HD grid."""

from __future__ import annotations

import base64
from dataclasses import dataclass

import numpy as np

from .molecular_software import molecular_software
from .research_cytassist import digest
from .research_project import SHA_PATTERN
from .visium_hd import (
    MAX_REGION,
    SCALES,
    RegionError,
    aggregate,
    encode,
    integer,
    label,
    require,
    source_ok,
)

SCHEMA = "loci.hd-region/v1"
METHOD = "native-grid/sum-then-mask/half-open-clipped-center/v1"
INVALID = "This region does not reproduce its stored Visium HD counts."


def frame(source, region):
    """Include the entirety of every intersected parent bin, never re-bin from a crop origin."""
    require(
        isinstance(region, dict) and set(region) == {"x", "y", "width", "height"},
        "Choose one rectangular area.",
    )
    edges = {}
    step = max(SCALES)
    for pos, size in (("x", "width"), ("y", "height")):
        start, n = region[pos], region[size]
        end = source[size]
        require(
            integer(start, 0, end - 1) and integer(n, 1, MAX_REGION) and start + n <= end,
            f"Choose up to {MAX_REGION} × {MAX_REGION} squares inside the image.",
        )
        edges[pos] = start // step * step
        edges[size] = min(end, ((start + n + step - 1) // step) * step) - edges[pos]
    return edges


def selected_centers(region, crop, k):
    def axis(pos, size):
        left = crop[pos] + np.arange(0, crop[size], k)
        twice = left + np.minimum(left + k, crop[pos] + crop[size])
        return (2 * region[pos] <= twice) & (twice < 2 * (region[pos] + region[size]))

    return axis("y", "height")[:, None] & axis("x", "width")[None, :]


def _sum(a):
    return int(a.sum(dtype=np.uint64))


@dataclass
class Grid:
    step: int
    raw: np.ndarray
    tissue: np.ndarray
    selected: np.ndarray
    summary: dict

    def payload(self):
        return dict(**self.summary, counts=encode(self.raw), tissue=encode(self.tissue))


def _grid(box, crop, k, raw, mask, native):
    counts = aggregate(raw, k)
    support = aggregate(mask, k).astype("u1", copy=False)
    selection = selected_centers(box, crop, k)
    included = selection & (support > 0)
    cell_area = raw.shape
    # Back-project selected parent bins onto their *original* constituent squares.
    members = np.repeat(np.repeat(included, k, axis=0), k, axis=1)[: cell_area[0], : cell_area[1]]
    eligible = mask != 0
    inside = native & eligible
    gained = _sum(raw[members & eligible & ~native])
    outside_mask = _sum(raw[members & ~eligible])
    lost = _sum(raw[inside & ~members])
    total = _sum(counts[included])
    require(total == _sum(raw[inside]) + gained + outside_mask - lost, INVALID)
    summary = dict(
        bin_um=2 * k,
        bins=int(included.sum()),
        excluded=int(selection.sum() - included.sum()),
        positive=int(np.count_nonzero(counts[included])) if included.any() else None,
        umi=total if included.any() else None,
        gained=gained,
        off_mask=outside_mask,
        lost=lost,
    )
    return Grid(k, counts, support, selection, summary)


def level_interpretation(grid: Grid, region: dict) -> dict:
    """Calibrated coverage, per-bin, and area-density interpretation for one HD level.

    Uses exact occupied 2 um tissue squares from ``grid.tissue`` so clipped array-edge
    bins and partial tissue bins never overstate area. Single-feature Visium HD slices
    have no full-transcriptome library total, so compositional per-10k is explicitly None.
    """
    summary = grid.summary
    bins = int(summary["bins"])
    excluded = int(summary["excluded"])
    covered_bins = bins + excluded
    included = grid.selected & (grid.tissue > 0)
    occupied_squares = int(grid.tissue[included].sum(dtype=np.uint64))
    occupied_area_um2 = occupied_squares * 4
    region_nominal_area_um2 = int(region["width"]) * int(region["height"]) * 4
    umi = summary["umi"]
    return {
        "bin_um": summary["bin_um"],
        "covered_bins": covered_bins,
        "occupied_bins": bins,
        "excluded_off_tissue_bins": excluded,
        "positive_bins": summary["positive"],
        "raw_umi": umi,
        "occupied_tissue_squares_2um": occupied_squares,
        "occupied_tissue_area_um2": occupied_area_um2,
        "region_nominal_area_um2": region_nominal_area_um2,
        "umi_per_occupied_bin": (umi / bins) if (umi is not None and bins > 0) else None,
        "umi_per_um2_tissue": (
            (umi / occupied_area_um2) if (umi is not None and occupied_area_um2 > 0) else None
        ),
        "library_total_umi": None,
        "compositional_per_10k": None,
        "normalization_note": (
            "Single-feature Visium HD slices do not load a whole-transcriptome library total; "
            "compositional per-10k is undefined here. Area density uses exact occupied 2 um "
            "tissue squares (4 um^2 each) inside included bins."
        ),
    }


@dataclass
class Area:
    metadata: dict
    image: np.ndarray
    grids: list[Grid]

    def payload(self):
        return dict(
            **self.metadata, image=encode(self.image), levels=[g.payload() for g in self.grids]
        )


def measure(source, feature, region, image, mask, raw, *, software=None):
    require(
        isinstance(software, dict)
        and set(software) == {"kind", "sha256", "engine_version", "python_version"}
        and software["kind"] in ("frozen-executable-sha256", "source-modules-sha256")
        and isinstance(software["sha256"], str)
        and SHA_PATTERN.fullmatch(software["sha256"])
        and all(label(software[k], 64) for k in ("engine_version", "python_version")),
        INVALID,
    )
    source_ok(source)
    require(
        isinstance(feature, dict)
        and set(feature) == {"id", "label"}
        and all(label(x) for x in feature.values()),
        INVALID,
    )
    crop = frame(source, region)
    shape = crop["height"], crop["width"]
    require(
        image.shape == mask.shape == raw.shape == shape
        and image.dtype == mask.dtype == np.uint8
        and raw.dtype == np.dtype("<u4")
        and mask.max() <= 1,
        INVALID,
    )
    native = selected_centers(region, crop, 1)
    grids = [_grid(region, crop, k, raw, mask, native) for k in SCALES]
    meta = dict(
        schema=SCHEMA,
        method=METHOD,
        software=software,
        source=source,
        feature=feature,
        region=region,
        frame=crop,
    )
    area = Area(meta, image, grids)
    meta["content_sha256"] = digest(area.payload())
    return area


def from_section(section, key, region, *, software=None):
    if software is None:
        software = molecular_software(
            (
                "visium_hd.py",
                "hd_region.py",
                "hd_session.py",
                "hd_spatialdata.py",
                "cytassist_matrix.py",
            )
        )
    crop = frame(section.source, region)
    rows = slice(crop["y"], crop["y"] + crop["height"])
    cols = slice(crop["x"], crop["x"] + crop["width"])
    raw = section.marker(key)
    feature = dict(id=key, label=section.catalog[key][1])
    return measure(
        section.source,
        feature,
        region,
        section.image[rows, cols],
        section.tissue[rows, cols],
        raw[rows, cols],
        software=software,
    )


def _array(text, crop, dtype):
    n = crop["width"] * crop["height"] * np.dtype(dtype).itemsize
    require(isinstance(text, str) and len(text) == 4 * ((n + 2) // 3), INVALID)
    return np.frombuffer(
        base64.b64decode(text, altchars=b"-_", validate=True), dtype=dtype
    ).reshape(crop["height"], crop["width"])


def replay(record):
    """Validate the native values and every derived number before displaying a saved area."""
    try:
        require(
            isinstance(record, dict) and record["schema"] == SCHEMA and record["method"] == METHOD,
            INVALID,
        )
        source_ok(record["source"])
        crop = frame(record["source"], record["region"])
        raw = record["levels"][0]
        rec = measure(
            record["source"],
            record["feature"],
            record["region"],
            _array(record["image"], crop, "u1"),
            _array(raw["tissue"], crop, "u1"),
            _array(raw["counts"], crop, "<u4"),
            software=record["software"],
        )
        require(digest(rec.payload()) == digest(record), INVALID)
        return rec
    except (
        ValueError,
        AttributeError,
        TypeError,
        OverflowError,
        IndexError,
        KeyError,
        RecursionError,
    ):
        raise RegionError(INVALID) from None
