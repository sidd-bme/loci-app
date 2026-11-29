"""Source-bound native annotation region selection and guarded export for 10x CytAssist sections."""

from __future__ import annotations

import hashlib
import os
import platform
import re
import sqlite3
import stat
import sys
import tempfile
import unicodedata
from contextlib import suppress
from pathlib import Path
from typing import Any

import numpy as np

from . import cytassist_matrix as matrix
from .export import _fsync_directory, _rename_noreplace
from .models import ENGINE_VERSION
from .research_cytassist import (
    SpatialInputUnavailable,
    bounded_int,
    configure_connection,
    digest,
    read_catalog,
    section_metadata,
    values_for,
    verified_input_paths,
    verify_inputs,
)
from .research_interchange import _reject_absolute_strings
from .research_project import (
    SHA_PATTERN,
    ResearchProject,
    canonical_json,
    checked_id,
    checked_text,
    parse_json,
    timestamp,
)
from .source_annotations import SCHEMA as SOURCE_ANNOTATIONS_SCHEMA
from .source_annotations import validate_annotation_data
from .working_result import _sha256_file_stable

EXPORT_SCHEMA = "loci.cytassist-region-export/v1"
RECEIPT_SCHEMA = "loci.cytassist-region-export-receipt/v1"
INCLUSION_RULE = "spot_center_inside_or_on_boundary"
COORDINATE_MAPPING = "fullres (column,row) * hires_scale -> hires (x,y)"
ELIGIBLE_KINDS = frozenset({"rectangle", "polygon"})
MAX_REGION_VERTICES = 2048
MAX_REGION_POSITIONS = matrix.MAX_SPOTS
_SPOT_CHUNK_SIZE = 256
MAX_EXPORT_BYTES = 32 * 1024**2
_RESERVED_BASENAME = re.compile(r"(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\..*)?\Z", re.IGNORECASE)

EXPORT_DICTIONARY: dict[str, Any] = {
    "coordinate_system": {
        "upstream_spec": (
            "10x Genomics Space Ranger 2.1 spatial outputs "
            "(tissue_positions.csv + scalefactors_json.json + tissue_hires_image.png)"
        ),
        "origin": "top-left (0, 0) of registered hires H&E PNG",
        "axes": "x = column rightward, y = row downward",
        "spot_center_mapping": COORDINATE_MAPPING,
        "annotation_coordinate_space": (
            "level0-pixel-edges on the registered hires H&E PNG ([0, width] x [0, height]), "
            "matching ImageViewport screenToSource/sourceToScreen and spot centres without "
            "half-pixel shifts or integer rounding"
        ),
        "rounding": "none (exact IEEE-754 float64 coordinates and exact integer UMI counts)",
        "microns_per_pixel": (
            "null (Space Ranger 2 scalefactors_json.json and uncalibrated hires PNG "
            "do not declare physical pitch; microns are never inferred)"
        ),
    },
    "inclusion_rule": {
        "id": INCLUSION_RULE,
        "definition": (
            "A position is selected when its exact hires centre (x, y) lies strictly inside "
            "or on any vertex/edge of the closed simple polygon or rectangle. "
            "Evaluated with exact rational boundary/ray resolution and no pixel-grid rasterization."
        ),
        "on_boundary": "True when the spot centre lies on a polygon vertex or edge (included).",
    },
    "observation_states": {
        "selected_measured": (
            "In-region, in-tissue position (in_tissue=true, state='measured'); "
            "umi is an exact non-negative integer including 0 for measured zero."
        ),
        "selected_excluded": (
            "In-region, out-of-tissue capture position (in_tissue=false, state='excluded'); "
            "umi is null (absent assay observation, distinct from measured 0)."
        ),
        "not_selected": (
            "Position outside the selected region (in_region=false); omitted from "
            "observations[] and counted in summary.not_selected_count."
        ),
    },
    "feature_states": {
        "measured": "Feature ID exists in the section's filtered feature-barcode matrix.",
        "missing_feature": (
            "Feature ID is absent from the section's matrix; never substituted with zero "
            "and refused for export."
        ),
    },
    "observation_fields": {
        "barcode": (
            "Spot barcode string, scoped only to provenance.section (library_id, section_id)."
        ),
        "library_id": "Embedded 10x H5 library_ids[0] identity for this section.",
        "section_id": "User-declared study section identifier.",
        "in_tissue": "Boolean Space Ranger in_tissue flag (true for 1, false for 0).",
        "in_region": "Always true in observations[] (spot centre inside or on boundary).",
        "on_boundary": (
            "Boolean flag indicating exact spot-centre coincidence with region boundary."
        ),
        "state": "'measured' when in_tissue is true; 'excluded' when in_tissue is false.",
        "selection_state": "'selected_measured' or 'selected_excluded'.",
        "array_row": "Zero-based Visium capture array row index.",
        "array_col": "Zero-based Visium capture array column index.",
        "fullres_col": "Exact integer pxl_col_in_fullres from tissue_positions.csv.",
        "fullres_row": "Exact integer pxl_row_in_fullres from tissue_positions.csv.",
        "x": "Unrounded hires X coordinate (fullres_col * hires_scale).",
        "y": "Unrounded hires Y coordinate (fullres_row * hires_scale).",
        "umi": "Exact integer UMI count (>= 0) from original H5 matrix, or null when excluded.",
    },
}

REGION_FIELDS: dict[str, set[str]] = {
    "regions": {"id"},
    "region": {"id", "feature_id", "annotation_id", "annotation_revision", "region_sha256"},
    "region_export": {
        "id",
        "source_id",
        "source_sha256",
        "feature_id",
        "annotation_id",
        "annotation_revision",
        "region_sha256",
        "destination",
    },
}


def digest_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _software_identity() -> dict[str, str]:
    if getattr(sys, "frozen", False):
        sha256, _ = _sha256_file_stable(Path(sys.executable), reject_symlink=True)
        kind = "frozen-executable-sha256"
    else:
        digests = {
            name: _sha256_file_stable(Path(__file__).with_name(name), reject_symlink=True)[0]
            for name in ("cytassist_region.py", "research_cytassist.py", "cytassist_matrix.py")
        }
        sha256, kind = digest(digests), "source-modules-sha256"
    return {
        "kind": kind,
        "sha256": sha256,
        "engine_version": ENGINE_VERSION,
        "python_version": platform.python_version(),
    }


def _validate_simple_region_points(
    kind: str, points: list[dict[str, Any]], width: int, height: int
) -> list[tuple[float, float]]:
    minimum = 4 if kind == "rectangle" else 3
    if (
        len(points) < minimum
        or len(points) > MAX_REGION_VERTICES
        or (kind == "rectangle" and len(points) != 4)
    ):
        raise ValueError("Choose a bounded rectangle or simple polygon region")
    coords: list[tuple[float, float]] = []
    for item in points:
        x = float(item["x"])
        y = float(item["y"])
        if not (0.0 <= x <= width and 0.0 <= y <= height):
            raise ValueError("Region coordinates lie outside the registered hires H&E image")
        coords.append((x, y))
    # The persisted annotation validator has already checked area and self-intersection.
    if len(set(coords)) != len(coords):
        raise ValueError("Region polygon contains repeated vertices")
    if kind == "rectangle" and any(
        (x == coords[i - 1][0]) == (y == coords[i - 1][1]) for i, (x, y) in enumerate(coords)
    ):
        raise ValueError("Region rectangle must have four ordered axis-aligned corners")
    return coords


def _exact_orientation(ax: float, ay: float, bx: float, by: float, x: float, y: float) -> int:
    # Float64 coordinates are dyadic rationals. Scale each axis to its largest
    # power-of-two denominator and take the exact integer determinant.
    def integral_axis(a: float, b: float, p: float) -> tuple[int, int]:
        (an, ad), (bn, bd), (pn, pd) = (float(v).as_integer_ratio() for v in (a, b, p))
        denominator = max(ad, bd, pd)
        origin = an * (denominator // ad)
        return bn * (denominator // bd) - origin, pn * (denominator // pd) - origin

    dx, px = integral_axis(ax, bx, x)
    dy, py = integral_axis(ay, by, y)
    return dx * py - dy * px


class ExactPolygonSelector:
    """Classify finite binary64 centres, including exact edge and vertex membership."""

    def __init__(self, vertices: list[tuple[float, float]], *, rectangle: bool = False) -> None:
        if not 3 <= len(vertices) <= MAX_REGION_VERTICES:
            raise ValueError("Region vertex count exceeds the supported polygon budget")
        self._ax, self._ay = np.asarray(vertices, dtype=np.float64).T
        if not np.all(np.isfinite(vertices)):
            raise ValueError("Region vertices must be finite coordinates")
        self._rectangle = rectangle
        self._bx, self._by = np.roll(self._ax, -1), np.roll(self._ay, -1)
        self._min_x = self._ax.min()
        self._max_x = self._ax.max()
        self._min_y = self._ay.min()
        self._max_y = self._ay.max()
        # For coordinates bounded by S, both rounded products are bounded by
        # 4*S² plus rounding error. This also covers cancellation and underflow.
        scale = max(1.0, float(np.max(np.abs(vertices))))
        self._error = 64 * np.finfo(np.float64).eps * scale**2

    def classify_many(self, xs: np.ndarray, ys: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
        xs = np.asarray(xs, dtype=np.float64)
        ys = np.asarray(ys, dtype=np.float64)
        if xs.ndim != 1 or ys.shape != xs.shape:
            raise ValueError("Spot coordinate vectors must be matching 1D arrays")
        if xs.size > MAX_REGION_POSITIONS:
            raise ValueError("Region evaluation exceeds the bounded position budget")
        if not (np.all(np.isfinite(xs)) and np.all(np.isfinite(ys))):
            raise ValueError("Spot coordinates must be finite")

        bbox = (xs >= self._min_x) & (xs <= self._max_x) & (ys >= self._min_y) & (ys <= self._max_y)
        if self._rectangle:
            return bbox, bbox & (
                (xs == self._min_x)
                | (xs == self._max_x)
                | (ys == self._min_y)
                | (ys == self._max_y)
            )

        inside = np.zeros(xs.size, dtype=bool)
        boundary = inside.copy()
        candidates = np.flatnonzero(bbox)
        min_x, max_x = np.minimum(self._ax, self._bx), np.maximum(self._ax, self._bx)
        min_y, max_y = np.minimum(self._ay, self._by), np.maximum(self._ay, self._by)
        horizontal = self._ay == self._by
        vertical = self._ax == self._bx
        dx, dy = self._bx - self._ax, self._by - self._ay

        for start in range(0, candidates.size, _SPOT_CHUNK_SIZE):
            batch = candidates[start : start + _SPOT_CHUNK_SIZE]
            x, y = xs[batch, None], ys[batch, None]
            spans_x = (x >= min_x) & (x <= max_x)
            spans_y = (y >= min_y) & (y <= max_y)
            straddles = (y >= min_y) & (y < max_y)
            crossings = straddles & (x < min_x)
            in_edge_box = spans_x & spans_y
            on_edge = in_edge_box & (horizontal | vertical)

            # For a non-axis-aligned edge only points in that edge's box need
            # its determinant. Vertex ray ties use exact coordinate comparisons.
            relevant = in_edge_box & ~(horizontal | vertical)
            cross = dx * (y - self._ay) - dy * (x - self._ax)
            ambiguous = relevant & (np.abs(cross) <= self._error)
            crossings |= relevant & ~ambiguous & straddles & ((cross > 0.0) == (dy > 0.0))
            for row, edge in zip(*np.nonzero(ambiguous), strict=True):
                sign = _exact_orientation(
                    self._ax[edge],
                    self._ay[edge],
                    self._bx[edge],
                    self._by[edge],
                    x[row, 0],
                    y[row, 0],
                )
                on_edge[row, edge] = sign == 0
                crossings[row, edge] = (
                    straddles[row, edge] and sign != 0 and (sign > 0) == (dy[edge] > 0.0)
                )

            boundary[batch] = np.any(on_edge, axis=1)
            inside[batch] = boundary[batch] | ((np.count_nonzero(crossings, axis=1) & 1) == 1)

        return inside, boundary


def _region_descriptor(
    section: dict[str, Any], revision: int, annotation: dict[str, Any]
) -> dict[str, Any]:
    points = [{"x": float(point["x"]), "y": float(point["y"])} for point in annotation["points"]]
    _validate_simple_region_points(annotation["kind"], points, section["width"], section["height"])
    region_sha256 = digest(
        {
            "source_id": section["source_id"],
            "source_sha256": section["source_sha256"],
            "annotation_revision": revision,
            "annotation_id": annotation["id"],
            "kind": annotation["kind"],
            "z": annotation["z"],
            "t": annotation["t"],
            "coordinate_space": "level0-pixel-edges",
            "points": points,
        }
    )
    return {
        "annotation_id": annotation["id"],
        "annotation_revision": revision,
        "kind": annotation["kind"],
        "label": annotation["label"],
        "point_count": len(points),
        "points": points,
        "area": float(annotation["area"]),
        "length": float(annotation["length"]),
        "unit": annotation["unit"],
        "z": annotation["z"],
        "t": annotation["t"],
        "coordinate_space": "level0-pixel-edges",
        "region_sha256": region_sha256,
    }


def _load_section_annotations(
    project: ResearchProject, db: sqlite3.Connection, section: dict[str, Any]
) -> tuple[int, list[dict[str, Any]]]:
    source = project.source(section["source_id"], verify=True)
    if (
        source.get("source_kind") != "native"
        or source.get("metadata", {}).get("format") != "PNG"
        or source["sha256"] != section["source_sha256"]
    ):
        raise ValueError("Registered histology source conflicts with section")
    rows = db.execute(
        "SELECT revision, record FROM documents WHERE kind='annotations' AND id=?",
        (section["source_id"],),
    ).fetchall()
    if len(rows) > 1:
        raise ValueError("Duplicate source annotation records")
    if not rows:
        return 0, []
    db_revision, raw_record = rows[0]
    envelope = parse_json(raw_record)
    if (
        not isinstance(envelope, dict)
        or envelope.get("kind") != "annotations"
        or envelope.get("id") != section["source_id"]
        or type(envelope.get("revision")) is not int
        or envelope["revision"] < 1
        or envelope["revision"] != db_revision
    ):
        raise ValueError("Source annotation document failed verification")
    data = envelope["data"]
    validate_annotation_data(data, source)
    expected_dimensions = {"x": section["width"], "y": section["height"], "z": 1, "t": 1}
    if data["dimensions"] != expected_dimensions:
        raise ValueError("Annotation grid or plane does not match this CytAssist hires H&E section")
    current_annotations = data["history"][data["cursor"]]
    return envelope["revision"], current_annotations


def list_regions(project: ResearchProject, req: dict[str, Any]) -> dict[str, Any]:
    with project.connection() as db:
        configure_connection(db)
        db.execute("BEGIN")
        section, _ = section_metadata(project, db, req["id"])
        revision, annotations = _load_section_annotations(project, db, section)
        regions = [
            _region_descriptor(section, revision, item)
            for item in annotations
            if item.get("kind") in ELIGIBLE_KINDS
            and item.get("z") == 0
            and item.get("t") == 0
            and len(item.get("points", ())) <= MAX_REGION_VERTICES
        ]
        return {
            "id": section["id"],
            "source_id": section["source_id"],
            "source_sha256": section["source_sha256"],
            "annotation_revision": revision,
            "coordinate_space": "level0-pixel-edges",
            "regions": regions,
        }


def _evaluate_region_in_tx(
    project: ResearchProject,
    db: sqlite3.Connection,
    sid: str,
    feature_id: str,
    annotation_id: str,
    expected_revision: int,
    expected_region_sha: str,
) -> tuple[dict[str, Any], dict[str, str], dict[str, Any]]:
    section, catalog_checksum = section_metadata(project, db, sid)
    private_paths = verified_input_paths(project, db, section)

    revision, annotations = _load_section_annotations(project, db, section)
    if revision != expected_revision:
        raise ValueError("Source annotations changed; reload the selected region")
    target_annotation = next((item for item in annotations if item["id"] == annotation_id), None)
    if target_annotation is None:
        raise ValueError("Selected region does not exist on this section's registered H&E image")
    if (
        target_annotation.get("kind") not in ELIGIBLE_KINDS
        or target_annotation.get("z") != 0
        or target_annotation.get("t") != 0
    ):
        raise ValueError("Choose a saved rectangle or simple polygon region on this H&E plane")

    region_desc = _region_descriptor(section, revision, target_annotation)
    if region_desc["region_sha256"] != expected_region_sha:
        raise ValueError("Selected region geometry or revision changed; reload the selected region")
    coords = [(pt["x"], pt["y"]) for pt in region_desc["points"]]
    selector = ExactPolygonSelector(coords, rectangle=region_desc["kind"] == "rectangle")

    features, barcodes, pos, hashes = read_catalog(db, section, catalog_checksum)
    index = next((i for i, f in enumerate(features) if f[0] == feature_id), None)
    base = {
        "id": sid,
        "library_id": section["library_id"],
        "section_id": section["section_id"],
        "sample_id": section["sample_id"],
        "source_id": section["source_id"],
        "source_sha256": section["source_sha256"],
        "feature_id": feature_id,
        "symbol": None if index is None else features[index][1],
        "inclusion_rule": INCLUSION_RULE,
        "coordinate_mapping": COORDINATE_MAPPING,
        "region": region_desc,
    }
    if index is None:
        return (
            section,
            private_paths,
            dict(base, state="missing_feature", summary=None, rows=[]),
        )

    values = values_for(db, sid, index, len(features), barcodes, hashes)
    columns = {barcode: i for i, barcode in enumerate(barcodes)}
    scale = section["hires_scale"]

    ordered_barcodes = sorted(pos)
    xs = np.fromiter(
        (pos[key][4] * scale for key in ordered_barcodes),
        dtype=np.float64,
        count=len(ordered_barcodes),
    )
    ys = np.fromiter(
        (pos[key][3] * scale for key in ordered_barcodes),
        dtype=np.float64,
        count=len(ordered_barcodes),
    )
    in_region_arr, on_boundary_arr = selector.classify_many(xs, ys)

    rows: list[dict[str, Any]] = []
    positive_spots = 0
    zero_spots = 0
    selected_excluded_count = 0
    not_selected_in_tissue_count = 0
    not_selected_excluded_count = 0
    total_umi = 0

    for idx, barcode in enumerate(ordered_barcodes):
        tissue, ar, ac, r, c = pos[barcode]
        in_tissue = bool(tissue)
        if not in_region_arr[idx]:
            if in_tissue:
                not_selected_in_tissue_count += 1
            else:
                not_selected_excluded_count += 1
            continue
        x = float(xs[idx])
        y = float(ys[idx])
        on_boundary = bool(on_boundary_arr[idx])
        if in_tissue:
            umi = int(values[columns[barcode]])
            if umi > 0:
                positive_spots += 1
            else:
                zero_spots += 1
            total_umi += umi
            state = "measured"
            selection_state = "selected_measured"
        else:
            umi = None
            selected_excluded_count += 1
            state = "excluded"
            selection_state = "selected_excluded"
        rows.append(
            {
                "barcode": barcode,
                "in_tissue": in_tissue,
                "in_region": True,
                "on_boundary": on_boundary,
                "state": state,
                "selection_state": selection_state,
                "array_row": ar,
                "array_col": ac,
                "fullres_col": c,
                "fullres_row": r,
                "x": x,
                "y": y,
                "umi": umi,
            }
        )

    selected_in_tissue_count = positive_spots + zero_spots
    selected_position_count = selected_in_tissue_count + selected_excluded_count
    not_selected_count = not_selected_in_tissue_count + not_selected_excluded_count
    summary = {
        "position_count": len(pos),
        "selected_position_count": selected_position_count,
        "selected_in_tissue_count": selected_in_tissue_count,
        "positive_spots": positive_spots,
        "zero_spots": zero_spots,
        "selected_excluded_count": selected_excluded_count,
        "not_selected_count": not_selected_count,
        "not_selected_in_tissue_count": not_selected_in_tissue_count,
        "not_selected_excluded_count": not_selected_excluded_count,
        "total_umi": total_umi,
    }
    return (
        section,
        private_paths,
        dict(base, state="measured", summary=summary, rows=rows),
    )


def query_region(project: ResearchProject, req: dict[str, Any]) -> dict[str, Any]:
    sid = req["id"]
    feature_id = checked_text(req["feature_id"], "Feature ID", 128)
    annotation_id = checked_id(req["annotation_id"])
    expected_revision = bounded_int(req["annotation_revision"], 1, 2**31 - 1)
    expected_region_sha = req["region_sha256"]
    if not isinstance(expected_region_sha, str) or not SHA_PATTERN.fullmatch(expected_region_sha):
        raise ValueError("Invalid region provenance digest")
    with project.connection() as db:
        configure_connection(db)
        db.execute("BEGIN")
        _, _, result = _evaluate_region_in_tx(
            project, db, sid, feature_id, annotation_id, expected_revision, expected_region_sha
        )
        return result


def _validated_export_destination(project: ResearchProject, destination: Any) -> Path:
    if not isinstance(destination, str) or not destination:
        raise ValueError("Choose an absolute export destination path")
    if any(ord(c) < 32 or ord(c) == 127 for c in destination):
        raise ValueError("Export destination contains unsupported control characters")
    raw = Path(destination)
    if not raw.is_absolute():
        raise ValueError("Export destination must be an absolute path")
    basename = raw.name
    if (
        not basename
        or basename != basename.strip()
        or len(basename.encode("utf-8")) > 120
        or basename.startswith(".")
        or basename.endswith(".")
        or any(c in '/\\:<>"|?*' for c in basename)
        or _RESERVED_BASENAME.fullmatch(basename)
        or unicodedata.normalize("NFC", basename) != basename
        or not basename.casefold().endswith(".json")
        or len(basename) <= 5
    ):
        raise ValueError("Choose a portable .json filename of 1-120 UTF-8 bytes")
    parent = raw.parent
    parent_lstat = parent.lstat()
    if stat.S_ISLNK(parent_lstat.st_mode) or not stat.S_ISDIR(parent_lstat.st_mode):
        raise ValueError("Export destination parent must be a plain directory")
    if parent.resolve(strict=True) != parent:
        raise ValueError("Export destination parent must be canonical without symlinks")
    target = parent / basename
    if target == project.root or target.is_relative_to(project.root):
        raise ValueError("Export destination must be outside the study folder")
    if target.exists() or target.is_symlink():
        raise ValueError("Export destination already exists; choose a new filename")
    return target


def export_region(project: ResearchProject, req: dict[str, Any]) -> dict[str, Any]:
    sid = req["id"]
    source_id = checked_id(req["source_id"])
    source_sha256 = req["source_sha256"]
    if not isinstance(source_sha256, str) or not SHA_PATTERN.fullmatch(source_sha256):
        raise ValueError("Invalid registered H&E image SHA-256")
    feature_id = checked_text(req["feature_id"], "Feature ID", 128)
    annotation_id = checked_id(req["annotation_id"])
    expected_revision = bounded_int(req["annotation_revision"], 1, 2**31 - 1)
    expected_region_sha = req["region_sha256"]
    if not isinstance(expected_region_sha, str) or not SHA_PATTERN.fullmatch(expected_region_sha):
        raise ValueError("Invalid region provenance digest")

    target = _validated_export_destination(project, req["destination"])

    with project.connection() as db:
        configure_connection(db)
        # Hold the SQLite writer reservation through publication so the screened
        # annotation and section revision cannot change after evaluation.
        db.execute("BEGIN IMMEDIATE")
        section, private_paths, evaluated = _evaluate_region_in_tx(
            project, db, sid, feature_id, annotation_id, expected_revision, expected_region_sha
        )
        if section["source_id"] != source_id or section["source_sha256"] != source_sha256:
            raise ValueError("Selected section does not match the bound H&E image identity")
        if evaluated["state"] != "measured" or evaluated["summary"] is None:
            raise ValueError("Selected feature is not present in this CytAssist section")

        region_meta = evaluated["region"]
        observations_out = [
            {
                "barcode": row["barcode"],
                "library_id": section["library_id"],
                "section_id": section["section_id"],
                "in_tissue": row["in_tissue"],
                "in_region": row["in_region"],
                "on_boundary": row["on_boundary"],
                "state": row["state"],
                "selection_state": row["selection_state"],
                "array_row": row["array_row"],
                "array_col": row["array_col"],
                "fullres_col": row["fullres_col"],
                "fullres_row": row["fullres_row"],
                "x": row["x"],
                "y": row["y"],
                "umi": row["umi"],
            }
            for row in evaluated["rows"]
        ]

        body = {
            "schema": EXPORT_SCHEMA,
            "exported_at": timestamp(),
            "software": _software_identity(),
            "dictionary": EXPORT_DICTIONARY,
            "provenance": {
                "project_id": project.meta["project_id"],
                "section": {
                    "id": section["id"],
                    "library_id": section["library_id"],
                    "section_id": section["section_id"],
                    "sample_id": section["sample_id"],
                    "profile": section["profile"],
                    "chemistry": section["chemistry"],
                    "space_ranger_version": section["space_ranger_version"],
                    "source_id": section["source_id"],
                    "source_sha256": section["source_sha256"],
                    "input_sha256": section["input_sha256"],
                    "width": section["width"],
                    "height": section["height"],
                    "hires_scale": section["hires_scale"],
                    "spot_diameter_fullres_px": section["spot_diameter_fullres_px"],
                    "spot_diameter_hires_px": section["spot_diameter_hires_px"],
                    "frame_id": section["frame_id"],
                    "coordinate_mapping": section["coordinate_mapping"],
                    "origin": section["origin"],
                    "observation_type": section["observation_type"],
                    "unit": section["unit"],
                    "microns_per_pixel": None,
                    "position_count": section["position_count"],
                    "in_tissue_count": section["in_tissue_count"],
                    "feature_count": section["feature_count"],
                },
                "region": {
                    "source_id": section["source_id"],
                    "source_sha256": section["source_sha256"],
                    "source_annotations_schema": SOURCE_ANNOTATIONS_SCHEMA,
                    "source_annotations_revision": region_meta["annotation_revision"],
                    "coordinate_space": region_meta["coordinate_space"],
                    "dimensions": {"x": section["width"], "y": section["height"], "z": 1, "t": 1},
                    "annotation_id": region_meta["annotation_id"],
                    "kind": region_meta["kind"],
                    "label": region_meta["label"],
                    "z": region_meta["z"],
                    "t": region_meta["t"],
                    "point_count": region_meta["point_count"],
                    "points": region_meta["points"],
                    "area": region_meta["area"],
                    "length": region_meta["length"],
                    "unit": region_meta["unit"],
                    "inclusion_rule": INCLUSION_RULE,
                    "region_sha256": region_meta["region_sha256"],
                },
            },
            "feature": {
                "feature_id": evaluated["feature_id"],
                "symbol": evaluated["symbol"],
                "state": "measured",
                "unit": "UMI",
            },
            "summary": evaluated["summary"],
            "observations": observations_out,
        }
        content_sha256 = digest(body)
        package = {**body, "content_sha256": content_sha256}

        _reject_absolute_strings(package, "cytassist_region_export")

        encoded_text = canonical_json(package) + "\n"
        source_record = project.source(section["source_id"], verify=False)
        for secret in (
            str(project.root),
            str(source_record["private_path"]),
            *(str(p) for p in private_paths.values()),
        ):
            if secret and secret in encoded_text:
                raise ValueError("Refusing to export local filesystem paths")

        encoded = encoded_text.encode("utf-8")
        if len(encoded) > MAX_EXPORT_BYTES:
            raise ValueError("CytAssist region export exceeds the bounded file size")

        parent = target.parent
        parent_before = parent.lstat()
        parent_identity = (parent_before.st_dev, parent_before.st_ino)
        if stat.S_ISLNK(parent_before.st_mode) or parent.resolve(strict=True) != parent:
            raise ValueError("Export destination parent changed before publication")

        descriptor, temporary = tempfile.mkstemp(prefix=".loci-cytassist-region-", dir=parent)
        temporary_path = Path(temporary)
        try:
            with os.fdopen(descriptor, "wb") as stream:
                stream.write(encoded)
                stream.flush()
                os.fsync(stream.fileno())
            try:
                verify_inputs(project, section, private_paths)
            except (ValueError, OSError, RuntimeError):
                raise SpatialInputUnavailable(
                    "Spatial input changed before export publication"
                ) from None
            parent_now = parent.lstat()
            if (
                stat.S_ISLNK(parent_now.st_mode)
                or (parent_now.st_dev, parent_now.st_ino) != parent_identity
                or parent.resolve(strict=True) != parent
            ):
                raise ValueError("Export destination directory changed before publication")
            _rename_noreplace(temporary_path, target)
            _fsync_directory(parent)
        finally:
            with suppress(FileNotFoundError):
                temporary_path.unlink()

        written_sha256, written_size = _sha256_file_stable(target, reject_symlink=True)
        if written_size != len(encoded) or written_sha256 != digest_bytes(encoded):
            raise ValueError("Published CytAssist region export failed readback verification")

        return {
            "schema": RECEIPT_SCHEMA,
            "basename": target.name,
            "sha256": written_sha256,
            "content_sha256": content_sha256,
            "section_id": section["section_id"],
            "library_id": section["library_id"],
            "feature_id": evaluated["feature_id"],
            "symbol": evaluated["symbol"],
            "annotation_id": region_meta["annotation_id"],
            "annotation_revision": region_meta["annotation_revision"],
            "region_sha256": region_meta["region_sha256"],
            "selected_in_tissue_count": evaluated["summary"]["selected_in_tissue_count"],
            "selected_excluded_count": evaluated["summary"]["selected_excluded_count"],
            "total_umi": evaluated["summary"]["total_umi"],
        }


def dispatch_region(project: ResearchProject, action: str, req: dict[str, Any]) -> dict[str, Any]:
    if action not in REGION_FIELDS or set(req) != REGION_FIELDS[action]:
        raise ValueError("Invalid CytAssist region operation or fields")
    if action == "regions":
        return list_regions(project, req)
    if action == "region":
        return query_region(project, req)
    return export_region(project, req)
