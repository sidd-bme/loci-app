"""Non-destructive, exact pixel reassignment for one XOA 3.0 field."""

import base64
import hashlib
import math
import re
from collections import Counter
from contextlib import ExitStack
from datetime import UTC, datetime
from pathlib import Path

import numpy as np
from scipy import ndimage as ndi

from .json_export import publish_json, validated_field_destination
from .molecular_software import molecular_software
from .research_cytassist import digest, open_input, signature
from .research_project import MAX_JSON_BYTES, canonical_json, parse_json, timestamp
from .xenium_field import CHANNELS, MAX_LABELS, MAX_SECTION, section
from .xenium_reader import CROP, MAX_POINTS, BundleError, _require

SCHEMA = "loci.boundary-comparison/v1"
METHOD = {
    "mask": "Native 2D cell labels at level zero, compact label = cell row + 1, background = 0",
    "placement": "floor(X_um * pixels_per_um) - x, floor(Y_um * pixels_per_um) - y. "
    "Z retained, not used.",
    "coordinates": "XY in section pixels, zero-based. Mask in row-major order.",
    "quality": "Q >= 20. Gene Expression and other feature types reported separately.",
    "scope": "Proposed boundary. Counts apply to this field. Edge cells are read-only.",
    "image": "URL-safe Base64 little-endian uint16 stain samples and uint8 masks.",
}


def _check(ok):
    _require(ok, "This field comparison is damaged or unsupported. Open an intact copy.")


def _integer(v, a, b):
    return type(v) is int and a <= v <= b


def _string(s):
    return type(s) is str and 0 < len(s) <= 128 and s.isprintable()


def _sha(value):
    return type(value) is str and re.fullmatch(r"[a-f0-9]{64}", value)


def _raster(text, item=1):
    _check(type(text) is str and len(text) == 4 * ((CROP * CROP * item + 2) // 3))
    raw = base64.b64decode(text, altchars=b"-_", validate=True)
    _check(len(raw) == CROP * CROP * item and base64.urlsafe_b64encode(raw).decode("ascii") == text)
    return np.frombuffer(raw, dtype="u1" if item == 1 else "<u2").reshape((CROP, CROP))


def _validate_field(f):
    _check(
        set(f)
        == {
            "sha256",
            "kind",
            "version",
            "pixel_size",
            "pixels_per_um",
            "width",
            "height",
            "center",
            "x",
            "y",
            "size",
            "stains",
            "mask",
            "cells",
            "features",
            "molecules",
        }
    )
    scale, k = f["pixel_size"], f["pixels_per_um"]
    _check(
        f["kind"] == "field"
        and _sha(f["sha256"])
        and re.fullmatch(r"xenium-3\.0\.\d+\.\d+", f["version"])
        and type(scale) is float
        and 0.01 <= scale <= 10
        and type(k) is float
        and abs(k * scale - 1) < 1e-6
        and _integer(f["size"], CROP, CROP)
        and _integer(f["width"], CROP, 150000)
        and _integer(f["height"], CROP, 150000)
        and _integer(f["x"], 0, f["width"] - CROP)
        and _integer(f["y"], 0, f["height"] - CROP)
    )
    _check(set(f["stains"]) == set(CHANNELS))
    for plane in f["stains"].values():
        _raster(plane, 2)
    mask = _raster(f["mask"])
    cells, features, points = f["cells"], f["features"], f["molecules"]
    _check(
        isinstance(cells, list)
        and 0 < len(cells) <= 255
        and isinstance(features, list)
        and 0 < len(features) <= 32768
        and isinstance(points, list)
        and 0 < len(points) <= MAX_POINTS
    )
    ids = {c["id"] for c in cells}
    _check(f["center"] in ids and len(ids) == len(cells) and int(mask.max()) == len(cells))
    _check(
        len({g["id"] for g in features}) == len(features)
        and len({g["label"] for g in features}) == len(features)
        and all(
            set(g) == {"id", "label", "kind"} and all(map(_string, g.values())) for g in features
        )
    )
    original = [Counter() for c in cells]
    seen = set()
    for p in points:
        _check(isinstance(p, list) and len(p) == 7)
        uid, g, c, x, y, z, q = p
        _check(
            type(uid) is str
            and re.fullmatch(r"(?:0|[1-9][0-9]{0,19})", uid)
            and int(uid) < 2**64
            and uid not in seen
            and _integer(g, 0, len(features) - 1)
            and _integer(c, -1, len(cells) - 1)
            and all(type(i) is float and math.isfinite(i) and abs(i) < 2**53 for i in p[3:])
            and 0 <= q <= 100
        )
        seen.add(uid)
        i, j = math.floor(x * k) - f["x"], math.floor(y * k) - f["y"]
        _check(0 <= i < CROP and 0 <= j < CROP and int(mask[j, i]) == c + 1)
        if c >= 0 and q >= 20:
            original[c][g] += 1
    areas = np.bincount(mask.ravel(), minlength=len(cells) + 1)
    edge = set(np.concatenate((mask[0], mask[-1], mask[:, 0], mask[:, -1])))
    prior = 0
    for label, c in enumerate(cells, 1):
        _check(
            _integer(c["label"], prior + 1, MAX_LABELS)
            and re.fullmatch(r"[a-p]{8}-[0-9]{1,10}", c["id"])
            and areas[label] > 0
            and _integer(c["area_px"], int(areas[label]), f["height"] * f["width"])
        )
        prior = c["label"]
        complete = label not in edge and int(areas[label]) == c["area_px"]
        _check(
            c["complete"] is complete
            and set(c)
            == ({"id", "label", "area_px", "complete"} | ({"counts"} if complete else set()))
        )
        if complete and c["id"] == f["center"]:
            yy, xx = np.nonzero(mask == label)
            for pos, origin, extent in ((xx, f["x"], f["width"]), (yy, f["y"], f["height"])):
                # The source centroid lies inside the bounding box. At the
                # section edges the crop origin is clamped to the image.
                _check(origin == 0 or pos.max() >= CROP // 2)
                _check(origin == extent - CROP or pos.min() <= CROP // 2)
        if complete:
            _check(
                canonical_json(c["counts"])
                == canonical_json(sorted([g, v] for g, v in original[label - 1].items()))
            )
    return mask


def _affected(base, proposal, cells, target, allow_transfer):
    _require(
        type(allow_transfer) is bool and int(proposal.max()) <= len(cells), "Invalid proposed mask."
    )
    edit = base != proposal
    _require(edit.any(), "Change a boundary before comparing counts.")
    _require(
        not (edit[0].any() or edit[-1].any() or edit[:, 0].any() or edit[:, -1].any()),
        "Keep the edit inside the field. Open a field centred on this cell.",
    )
    _require(
        np.all((proposal[edit] == target) | ((base[edit] == target) & (proposal[edit] == 0))),
        "Only add to the selected cell or remove its pixels.",
    )
    affected = sorted({int(i) for i in np.unique(base[edit]) if i} | {target})
    _require(
        len(affected) == 1 or allow_transfer,
        "The edit crosses another cell. Enable transfers or redraw the boundary.",
    )
    _require(
        all(cells[i - 1]["complete"] for i in affected),
        "A partial cell cannot be changed. Choose a field with the entire cell.",
    )
    for i in affected:
        before, after = base == i, proposal == i
        _require((after & before).any(), "Keep part of each original cell.")
        if np.array_equal(before, after):
            continue
        old_parts, _ = ndi.label(before)
        parts, n = ndi.label(after)
        # Every new component needs an original pixel. Each surviving
        # original component may belong to at most one proposed component.
        # Counting components alone misses a simultaneous merger and split.
        links = np.unique(
            np.column_stack((old_parts[after & before], parts[after & before])), axis=0
        )
        _require(
            len(np.unique(links[:, 1])) == n and len(np.unique(links[:, 0])) == len(links),
            "The stroke splits a cell or creates an island. Undo it and paint along the edge.",
        )
        holes = ndi.binary_fill_holes(after) & ~after
        _require(
            not np.any(holes & ~ndi.binary_fill_holes(before)) and not np.any(holes & before),
            "The stroke leaves a hole. Undo it and paint from the edge.",
        )
    return affected


def compare(field, edit):
    """Recompute every Q20 tally from the two masks on a common list of detections."""
    cells = field["cells"]
    _check(
        type(edit) is dict
        and set(edit) == {"target", "mask", "allow_transfer", "feature", "focus_channel"}
        and edit["focus_channel"] in CHANNELS
        and edit["target"] in {c["id"] for c in cells}
        and edit["feature"] in {g["id"] for g in field["features"]}
    )
    target = next(i + 1 for i, c in enumerate(cells) if c["id"] == edit["target"])
    base = _validate_field(field)
    proposal = _raster(edit["mask"])
    affected = _affected(base, proposal, cells, target, edit["allow_transfer"])
    changes = []
    before, after = Counter(), Counter()
    totals = [dict(assigned=0, unassigned=0, genes=0, other=0, below_q20=0) for _ in range(2)]
    factor = field["pixels_per_um"]
    for uid, g, ci, x, y, _, q in field["molecules"]:
        col, row = math.floor(x * factor) - field["x"], math.floor(y * factor) - field["y"]
        old = ci + 1
        new = int(proposal[row, col])
        feature = field["features"][g]
        if old != new:
            changes.append(
                dict(
                    transcript=uid,
                    feature=feature["id"],
                    quality=q,
                    before=cells[old - 1]["id"] if old else None,
                    after=cells[new - 1]["id"] if new else None,
                )
            )
        for cell, counts, tally in ((old, before, totals[0]), (new, after, totals[1])):
            if q < 20:
                tally["below_q20"] += 1
            elif not cell:
                tally["unassigned"] += 1
            else:
                tally["assigned"] += 1
                tally["genes" if feature["kind"] == "Gene Expression" else "other"] += 1
                counts[cell, g] += 1
    for t in totals:
        _check(
            t["assigned"] + t["unassigned"] + t["below_q20"] == len(field["molecules"])
            and t["genes"] + t["other"] == t["assigned"]
        )
    impacts = []
    for label in affected:
        row = cells[label - 1]
        keys = sorted({g for c, g in before.keys() | after.keys() if c == label})
        genes = [g for g in keys if field["features"][g]["kind"] == "Gene Expression"]

        def metric(mask, counts, label=label, genes=genes, keys=keys):
            return dict(
                area_px=int(np.count_nonzero(mask == label)),
                genes=sum(counts[label, g] for g in genes),
                other=sum(counts[label, g] for g in keys) - sum(counts[label, g] for g in genes),
            )

        impacts.append(
            dict(
                cell=row["id"],
                before=metric(base, before),
                after=metric(proposal, after),
                features=[
                    dict(
                        feature=field["features"][g]["id"],
                        before=before[label, g],
                        after=after[label, g],
                    )
                    for g in keys
                    if before[label, g] != after[label, g]
                ],
            )
        )
    return dict(
        before=totals[0],
        after=totals[1],
        changed_pixels=int(np.count_nonzero(proposal != base)),
        changes=changes,
        cells=impacts,
    )


def _z_group_stats(values: list[float], missing_count: int) -> dict:
    n = len(values)
    if n == 0:
        return {
            "count": 0,
            "missing_z_count": missing_count,
            "min_um": None,
            "q25_um": None,
            "median_um": None,
            "q75_um": None,
            "max_um": None,
            "iqr_um": None,
            "span_um": None,
        }
    arr = np.sort(np.asarray(values, dtype=np.float64))
    q25, med, q75 = (float(v) for v in np.percentile(arr, [25.0, 50.0, 75.0]))
    lo, hi = float(arr[0]), float(arr[-1])
    return {
        "count": n,
        "missing_z_count": missing_count,
        "min_um": lo,
        "q25_um": q25,
        "median_um": med,
        "q75_um": q75,
        "max_um": hi,
        "iqr_um": q75 - q25,
        "span_um": hi - lo,
    }


def describe_z_distribution(field: dict, result: dict, *, min_group_size: int = 5) -> dict:
    """Descriptive Z-depth summary on changed vs retained Q >= 20 molecules in affected cells.

    Official assignments remain strictly 2D XY mask-based (Z is never used to
    reassign detections, invent nucleus identity, or estimate probabilities).
    """
    from scipy.stats import mannwhitneyu

    affected_ids = {item["cell"] for item in result["cells"]}
    changed_ids = {c["transcript"] for c in result["changes"] if c["quality"] >= 20}
    cells = field["cells"]
    changed_z: list[float] = []
    retained_z: list[float] = []
    changed_missing = 0
    retained_missing = 0
    changed_q20 = 0
    retained_q20 = 0
    below_q20_changed = sum(1 for c in result["changes"] if c["quality"] < 20)

    for uid, _g, ci, _x, _y, z, q in field["molecules"]:
        if q < 20:
            continue
        is_changed = uid in changed_ids
        cell_id = cells[ci]["id"] if ci >= 0 else None
        if is_changed:
            changed_q20 += 1
            if isinstance(z, (int, float)) and not isinstance(z, bool) and math.isfinite(float(z)):
                changed_z.append(float(z))
            else:
                changed_missing += 1
        elif cell_id in affected_ids:
            retained_q20 += 1
            if isinstance(z, (int, float)) and not isinstance(z, bool) and math.isfinite(float(z)):
                retained_z.append(float(z))
            else:
                retained_missing += 1

    changed_stats = _z_group_stats(changed_z, changed_missing)
    retained_stats = _z_group_stats(retained_z, retained_missing)
    out: dict = {
        "placement_mode": "2D-XY-mask-only; Z retained for descriptive inspection only",
        "min_group_size": min_group_size,
        "changed_q20_count": changed_q20,
        "retained_q20_count": retained_q20,
        "affected_q20_total": changed_q20 + retained_q20,
        "below_q20_changed_count": below_q20_changed,
        "changed": changed_stats,
        "retained": retained_stats,
        "status": "insufficient-data",
        "median_shift_um": None,
        "cliffs_delta": None,
        "mann_whitney_p": None,
        "range_overlap": None,
        "iqr_overlap_fraction": None,
        "z_discordance_flagged": False,
        "note": (
            "Need at least "
            f"{min_group_size} finite Z detections (Q >= 20) in both changed and retained groups "
            "for a descriptive Z-depth comparison. Official assignments use 2D XY masks only."
        ),
    }
    if len(changed_z) < min_group_size or len(retained_z) < min_group_size:
        return out

    combined = np.asarray(changed_z + retained_z, dtype=np.float64)
    if float(combined.max() - combined.min()) == 0.0:
        out["status"] = "constant-z"
        out["median_shift_um"] = 0.0
        out["cliffs_delta"] = 0.0
        out["range_overlap"] = True
        out["iqr_overlap_fraction"] = 1.0
        out["note"] = (
            "All finite Z coordinates in changed and retained groups are identical; "
            "no depth separation present. Assignments use 2D XY masks only."
        )
        return out

    c_arr = np.asarray(changed_z, dtype=np.float64)
    r_arr = np.asarray(retained_z, dtype=np.float64)
    # Exact Cliff's delta via sorted search: O((nc + nr) log nr) with bounded memory.
    r_sorted = np.sort(r_arr)
    gt = int(np.searchsorted(r_sorted, c_arr, side="left").sum())
    lt = int((len(r_sorted) - np.searchsorted(r_sorted, c_arr, side="right")).sum())
    cliffs_delta = (gt - lt) / (len(c_arr) * len(r_arr))
    mw = mannwhitneyu(c_arr, r_arr, alternative="two-sided")
    p_val = float(mw.pvalue) if math.isfinite(float(mw.pvalue)) else None

    med_shift = float(changed_stats["median_um"] - retained_stats["median_um"])
    range_overlap = (
        changed_stats["min_um"] <= retained_stats["max_um"]
        and retained_stats["min_um"] <= changed_stats["max_um"]
    )
    iqr_lo = max(changed_stats["q25_um"], retained_stats["q25_um"])
    iqr_hi = min(changed_stats["q75_um"], retained_stats["q75_um"])
    union_lo = min(changed_stats["q25_um"], retained_stats["q25_um"])
    union_hi = max(changed_stats["q75_um"], retained_stats["q75_um"])
    union_span = union_hi - union_lo
    if union_span == 0.0:
        iqr_overlap = 1.0 if iqr_hi >= iqr_lo else 0.0
    else:
        iqr_overlap = max(0.0, iqr_hi - iqr_lo) / union_span

    combined_iqr = float(np.percentile(combined, 75.0) - np.percentile(combined, 25.0))
    flagged = bool(
        abs(cliffs_delta) >= 0.33
        and abs(med_shift) >= max(1.0, 0.5 * combined_iqr)
        and (p_val is None or p_val < 0.05)
    )
    out.update(
        status="compared",
        median_shift_um=med_shift,
        cliffs_delta=float(cliffs_delta),
        mann_whitney_p=p_val,
        range_overlap=bool(range_overlap),
        iqr_overlap_fraction=float(iqr_overlap),
        z_discordance_flagged=flagged,
        note=(
            "Descriptive Z-depth separation detected between changed and retained Q >= 20 "
            "molecules; inspect whether reassigned transcripts occupy a distinct focal plane. "
            "Official counts remain strictly 2D XY mask-based; no nucleus identity or "
            "probabilistic reassignment is inferred."
            if flagged
            else "Descriptive Z-depth distributions overlap without strong shift between changed "
            "and retained Q >= 20 molecules. Official counts remain strictly 2D XY mask-based."
        ),
    )
    return out


def _software():
    return molecular_software(
        (
            "xenium_field.py",
            "xenium_reader.py",
            "xenium_review.py",
            "json_export.py",
        )
    )


def document(field, edit, note):
    _require(
        type(note) is str and len(note) <= 480 and (not note or note.isprintable()),
        "Keep your note to one line of at most 480 characters.",
    )
    body = dict(
        schema=SCHEMA,
        source=field,
        source_field_sha256=digest(field),
        edit=edit,
        result=compare(field, edit),
        method=METHOD,
        note=note,
        created_at=timestamp(),
        software=_software(),
    )
    return dict(**body, content_sha256=digest(body))


def replay(value):
    _check(
        type(value) is dict
        and set(value)
        == {
            "schema",
            "source",
            "source_field_sha256",
            "edit",
            "result",
            "method",
            "note",
            "created_at",
            "software",
            "content_sha256",
        }
    )
    body = dict(value)
    _check(
        body.pop("content_sha256") == digest(body)
        and body["schema"] == SCHEMA
        and body["method"] == METHOD
    )
    sw = body["software"]
    _check(
        type(sw) is dict
        and set(sw) == {"kind", "sha256", "engine_version", "python_version"}
        and sw["kind"] in {"frozen-executable-sha256", "source-modules-sha256"}
        and _sha(sw["sha256"])
        and _string(sw["engine_version"])
        and _string(sw["python_version"])
        and type(body["note"]) is str
        and len(body["note"]) <= 480
        and (not body["note"] or body["note"].isprintable())
        and _string(body["created_at"])
    )
    when = datetime.fromisoformat(body["created_at"])
    _check(when.tzinfo == UTC and when.isoformat() == body["created_at"])
    field = body["source"]
    _check(digest(field) == body["source_field_sha256"])
    _check(canonical_json(compare(field, body["edit"])) == canonical_json(body["result"]))
    return value


def read_document(path):
    try:
        path = Path(path)
        with ExitStack() as stack:
            stream, sig = open_input(stack, path, MAX_JSON_BYTES)
            raw = stream.read(MAX_JSON_BYTES + 1)
            _check(len(raw) <= MAX_JSON_BYTES)
            doc = replay(parse_json(raw.decode("utf-8")))
            _check(signature(path, MAX_JSON_BYTES) == sig)
            return doc, hashlib.sha256(raw).hexdigest()
    except Exception:
        raise BundleError(
            "Choose an intact Loci field comparison. Its counts and masks must agree."
        ) from None


def _read_source(path, expected, center, fresh):
    # A single verified entry suffices for successive previews, independent of
    # the renderer. Saving checks the full input again before publication.
    global _last_field
    sig = signature(path, MAX_SECTION)
    binding = (path, sig, expected, center)
    if not fresh and _last_field and _last_field[0] == binding:
        return _last_field[1], sig
    field = section(path, center=center, expected=expected, fresh=fresh)
    _check(signature(path, MAX_SECTION) == sig)
    _last_field = (binding, field)
    return field, sig


_last_field = None


def dispatch(params, *, study=None):
    action = params.get("action")
    common = {"action", "path", "sha256", "center"}
    extra = {
        "field": set(),
        "verify": {"field_sha256"},
        "compare": {"edit", "field_sha256"},
        "save": {"edit", "field_sha256", "result_sha256", "note", "destination"},
    }
    _check(
        type(action) is str
        and action in extra
        and set(params) == common | extra[action]
        and _sha(params["sha256"])
        and _string(params["center"])
    )
    path = Path(params["path"])
    field, sig = _read_source(
        path, params["sha256"], params["center"], action in {"save", "verify"}
    )
    fingerprint = digest(field)
    if action == "field":
        _validate_field(field)
        return dict(**field, field_sha256=fingerprint)
    _require(
        params["field_sha256"] == fingerprint, "This field changed. Open the original cell again."
    )
    if action == "verify":
        return {"field_sha256": fingerprint}
    edit = params["edit"]
    if action == "compare":
        result = compare(field, edit)
        return dict(result=result, result_sha256=digest([fingerprint, edit, result]))
    target = None if study else validated_field_destination(params["destination"])
    if study:
        _require(params["destination"] == study.meta["project_id"], "Reopen the intended study.")
    doc = document(field, edit, params["note"])
    _require(
        params["result_sha256"] == digest([fingerprint, edit, doc["result"]]),
        "The comparison changed. Inspect the new counts before saving.",
    )
    raw = canonical_json(doc).encode()

    def unchanged():
        _require(signature(path, MAX_SECTION) == sig, "The input changed. No comparison was saved.")

    if study:
        from .boundary_study import retain

        retain(study, doc, unchanged)
        sha = digest(doc)
    else:
        sha = publish_json(target, raw, before_publish=unchanged)
    return dict(sha256=sha, content_sha256=doc["content_sha256"], created_at=doc["created_at"])
