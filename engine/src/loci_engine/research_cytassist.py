"""Native Space Ranger 2 CytAssist FFPE spot expression in a local study."""

import csv
import hashlib
import io
import json
import math
import os
import re
import sqlite3
import stat
from contextlib import ExitStack
from pathlib import Path

import numpy as np
from PIL import Image

from . import cytassist_matrix as matrix
from .file_fingerprint import _sha256_stream
from .research_project import canonical_json, checked_id, checked_text, parse_json, timestamp

KIND = "cytassist_section"
ROLE_LIMITS = {"matrix": 512 << 20, "positions": 2 << 20, "scalefactors": 64 << 10}
COLUMNS = (
    "barcode",
    "in_tissue",
    "array_row",
    "array_col",
    "pxl_row_in_fullres",
    "pxl_col_in_fullres",
)
IMPORT = {
    "source_id",
    "library_id",
    "section_id",
    "sample_id",
    "space_ranger_version",
    *(role + "_path" for role in ROLE_LIMITS),
}
# Per-process memo of recent byte verifications only; no expression data cached.
_VERIFIED = {}


class SpatialInputUnavailable(ValueError):
    """A bound original can no longer be verified, so no assay value is returned."""


def digest(obj):
    return hashlib.sha256(canonical_json(obj).encode()).hexdigest()


def identity(st):
    return st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns


def signature(path, limit):
    st = path.lstat()
    if (
        not path.is_absolute()
        or path.resolve(strict=True) != path
        or not stat.S_ISREG(st.st_mode)
        or not 0 < st.st_size <= limit
    ):
        raise ValueError("Choose a plain local input within the supported size budget")
    return identity(st)


def open_input(stack, path, limit):
    sig = signature(path, limit)
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    stream = stack.enter_context(os.fdopen(fd, "rb"))
    if identity(os.fstat(fd)) != sig:
        raise ValueError("Spatial input changed during opening")
    return stream, sig


def geometry(positions, factors, width, height):
    factor_bytes = factors.read(ROLE_LIMITS["scalefactors"] + 1)
    csv_bytes = positions.read(ROLE_LIMITS["positions"] + 1)
    if len(factor_bytes) > ROLE_LIMITS["scalefactors"] or len(csv_bytes) > ROLE_LIMITS["positions"]:
        raise ValueError("Spatial metadata exceeds the input size budget")
    metadata = parse_json(factor_bytes.decode())
    scale = metadata["tissue_hires_scalef"]
    diameter = metadata["spot_diameter_fullres"]
    if not all(type(n) in (float, int) and math.isfinite(n) and n > 0 for n in (scale, diameter)):
        raise ValueError("Invalid Space Ranger geometry")
    if scale > 1 or not math.isfinite(scale * diameter):
        raise ValueError("Invalid hires scale or spot diameter")
    reader = csv.reader(io.StringIO(csv_bytes.decode("utf-8-sig"), newline=""), strict=True)
    if tuple(next(reader, [])) != COLUMNS:
        raise ValueError("Select Space Ranger 2 tissue_positions.csv with its six-column header")
    records = {}
    grids = set()
    for row in reader:
        if len(row) != 6 or len(records) >= matrix.MAX_SPOTS:
            raise ValueError("Invalid tissue position rows or position budget exceeded")
        barcode, tissue, *coords = row
        if (
            not barcode
            or len(barcode) > 64
            or not barcode.isprintable()
            or barcode in records
            or tissue not in {"0", "1"}
            or any(not re.fullmatch(r"[0-9]{1,10}", n) for n in coords[:2])
            or any(not re.fullmatch(r"[+-]?[0-9]{1,10}", n) for n in coords[2:])
        ):
            raise ValueError("Duplicate or malformed tissue position")
        ar, ac, r, c = map(int, coords)
        if (ar, ac) in grids or (
            tissue == "1" and not (0 <= c * scale < width and 0 <= r * scale < height)
        ):
            raise ValueError("Duplicate capture position or in-tissue centre outside hires image")
        grids.add((ar, ac))
        records[barcode] = [int(tissue), ar, ac, r, c]
    return records, scale, diameter


def verify_inputs(project, section, paths, *, check=lambda: None):
    source = project.source(section["source_id"])
    if source["source_kind"] != "native" or source["sha256"] != section["source_sha256"]:
        raise ValueError("Registered histology source conflicts with section")
    if set(paths) != set(ROLE_LIMITS):
        raise ValueError("Missing private spatial input locator")
    for role, name in {**paths, "histology": source["private_path"]}.items():
        path = Path(name)
        limit = ROLE_LIMITS.get(role, 64 << 20)
        sig = signature(path, limit)
        expected = section["input_sha256"][role]
        key = (str(path), sig, expected)
        if key not in _VERIFIED:
            with ExitStack() as stack:
                stream, before = open_input(stack, path, limit)
                if _sha256_stream(stream, check)[0] != expected or before != signature(path, limit):
                    raise ValueError("Spatial input changed; restore an exact local copy")
            if len(_VERIFIED) >= 128:
                _VERIFIED.clear()
            _VERIFIED[key] = True


def import_section(project, req, *, check=lambda: None):
    version = req["space_ranger_version"]
    if not isinstance(version, str) or not re.fullmatch(r"2\.\d{1,3}\.\d{1,3}", version):
        raise ValueError("Select the Space Ranger 2.x.y CytAssist FFPE profile")
    fields = {k: checked_text(req[k], k, 128) for k in ("section_id", "library_id", "sample_id")}
    sid = digest([project.meta["project_id"], fields["library_id"], fields["section_id"]])[:32]
    source = project.source(req["source_id"])
    if source.get("source_kind") != "native" or source["metadata"].get("format") != "PNG":
        raise ValueError("Select the registered hires PNG from this section")
    image = Path(source["private_path"])
    paths = {k: str(Path(req[k + "_path"])) for k in ROLE_LIMITS}
    with ExitStack() as stack, project.connection() as db:
        streams, signatures, hashes = {}, {}, {}
        for role, name in {**paths, "histology": str(image)}.items():
            path = Path(name)
            if path.is_relative_to(project.root):
                raise ValueError("Original spatial inputs must be external to the study")
            stream, signatures[role] = open_input(stack, path, ROLE_LIMITS.get(role, 64 << 20))
            hashes[role] = _sha256_stream(stream, check)[0]
            stream.seek(0)
            streams[role] = stream
        if hashes["histology"] != source["sha256"]:
            raise ValueError("Registered hires PNG changed")
        with Image.open(streams["histology"]) as png:
            width, height = png.size
            if png.format != "PNG" or max(width, height) > 8192:
                raise ValueError("Unsupported hires PNG geometry")
            png.verify()
        pos, scale, diameter = geometry(
            streams["positions"], streams["scalefactors"], width, height
        )
        db.execute("BEGIN IMMEDIATE")
        if db.execute("SELECT 1 FROM documents WHERE kind=? AND id=?", (KIND, sid)).fetchone():
            raise ValueError("Library and section already registered")
        if db.execute("SELECT count(*) FROM documents WHERE kind=?", (KIND,)).fetchone()[0] >= 64:
            raise ValueError("Study exceeds spatial section budget")
        db.execute("""CREATE TABLE IF NOT EXISTS cytassist_blocks
            (section TEXT, stripe INTEGER, feature_group INTEGER, payload BLOB NOT NULL,
             PRIMARY KEY(section,stripe,feature_group)) WITHOUT ROWID""")
        db.execute("""CREATE TABLE IF NOT EXISTS cytassist_private
            (section TEXT PRIMARY KEY, paths TEXT NOT NULL)""")
        db.execute("INSERT INTO cytassist_private VALUES(?,?)", (sid, canonical_json(paths)))
        used = project.database.stat().st_size
        artifacts_size = sum(
            path.stat().st_size
            for path in project.arrays.iterdir()
            if not path.is_symlink() and path.is_file()
        )
        budget = min(project.meta["disk_budget_bytes"] - artifacts_size, used + (320 << 20))
        page_bytes = db.execute("PRAGMA page_size").fetchone()[0]
        if budget < used:
            raise ValueError("Spatial index exceeds study storage budget")
        db.execute(f"PRAGMA max_page_count={budget // page_bytes}")

        def save(stripe, group, blob):
            nonlocal used
            used += len(blob) + 128
            if used > budget:
                raise ValueError("Spatial index exceeds study storage budget")
            db.execute("INSERT INTO cytassist_blocks VALUES(?,?,?,?)", (sid, stripe, group, blob))

        features, barcodes, block_hashes = matrix.build(
            streams["matrix"], version, fields["library_id"], pos, save, check
        )
        section = dict(
            fields,
            id=sid,
            profile="Space Ranger 2 CytAssist FFPE filtered",
            chemistry="Visium V4 Slide",
            space_ranger_version=version,
            source_id=source["id"],
            source_sha256=hashes["histology"],
            input_sha256=hashes,
            in_tissue_count=len(barcodes),
            position_count=len(pos),
            feature_count=len(features),
            hires_scale=scale,
            width=width,
            height=height,
            spot_diameter_fullres_px=diameter,
            spot_diameter_hires_px=diameter * scale,
            frame_id=sid,
            coordinate_mapping="fullres (column,row) to hires (x,y)",
            origin="top-left",
            observation_type="spot",
            unit="UMI",
            association="user-declared section inputs",
        )
        catalog = canonical_json([features, barcodes, pos, block_hashes]).encode()
        save(-1, -1, catalog)
        record = {
            "schema": "loci.cytassist-section/v1",
            "section": section,
            "catalog_sha256": hashlib.sha256(catalog).hexdigest(),
        }
        envelope = {
            "id": sid,
            "kind": KIND,
            "revision": 1,
            "updated_at": timestamp(),
            "data": dict(record, record_sha256=digest(record)),
        }
        db.execute(
            "INSERT INTO documents VALUES(?,?,?,?)", (KIND, sid, 1, canonical_json(envelope))
        )
        check()
        for role, sig in signatures.items():
            path = image if role == "histology" else Path(paths[role])
            if signature(path, ROLE_LIMITS.get(role, 64 << 20)) != sig:
                raise ValueError("Spatial input changed before publication")
        return {"section": section}


def section_metadata(project, db, sid):
    checked_id(sid)
    result = db.execute(
        "SELECT record FROM documents WHERE kind=? AND id=? AND revision=1",
        (KIND, sid),
    ).fetchone()
    if not result:
        raise ValueError("Unknown or incomplete spatial section")
    envelope = parse_json(result[0])
    record = envelope["data"]
    checksum = record.pop("record_sha256")
    section = record["section"]
    if (
        checksum != digest(record)
        or record["schema"] != "loci.cytassist-section/v1"
        or envelope["kind"] != KIND
        or envelope["revision"] != 1
        or section["id"] != sid
        or envelope["id"] != sid
        or digest([project.meta["project_id"], section["library_id"], section["section_id"]])[:32]
        != sid
    ):
        raise ValueError("Spatial section document failed verification")
    return section, record["catalog_sha256"]


def block(db, sid, stripe, group, checksum):
    result = db.execute(
        "SELECT payload FROM cytassist_blocks WHERE section=? AND stripe=? AND feature_group=?",
        (sid, stripe, group),
    ).fetchone()
    if not result or hashlib.sha256(result[0]).hexdigest() != checksum:
        raise ValueError("Spatial index failed integrity verification")
    return result[0]


def values_for(db, sid, index, nf, barcodes, hashes):
    group, local = divmod(index, matrix.GROUP)
    ng = min(matrix.GROUP, nf - group * matrix.GROUP)
    values = np.zeros(len(barcodes), dtype=np.uint32)
    for stripe, group_hashes in enumerate(hashes):
        data = np.frombuffer(block(db, sid, stripe, group, group_hashes[group]), dtype="<u4")
        ptr = data[: ng + 1]
        entries = int(ptr[-1])
        cols = data[ng + 1 : ng + 1 + entries]
        sl = slice(ptr[local], ptr[local + 1])
        values[cols[sl]] = data[ng + 1 + entries :][sl]
    return values


def bounded_int(value, low, high):
    if type(value) is not int or not low <= value <= high:
        raise ValueError("Invalid spatial query page bounds")
    return value


def query(project, action, req):
    with project.connection() as db:
        db.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, 16 << 20)
        db.execute("BEGIN")
        if action == "list":
            ids = db.execute("SELECT id FROM documents WHERE kind=? ORDER BY id LIMIT 65", (KIND,))
            sections = [section_metadata(project, db, sid)[0] for (sid,) in ids]
            if len(sections) > 64:
                raise ValueError("Invalid section count")
            return {"sections": sections}
        sid = req["id"]
        section, checksum = section_metadata(project, db, sid)
        locator = db.execute(
            "SELECT paths FROM cytassist_private WHERE section=?", (sid,)
        ).fetchone()
        if not locator:
            raise SpatialInputUnavailable("Spatial input locators are unavailable")
        try:
            verify_inputs(project, section, parse_json(locator[0]))
        except (ValueError, OSError, RuntimeError):
            raise SpatialInputUnavailable("Spatial input changed or is unavailable") from None
        features, barcodes, pos, hashes = json.loads(block(db, sid, -1, -1, checksum))
        if action == "search":
            needle = checked_text(req["query"], "Gene search", 128, empty=True).casefold()
            limit = bounded_int(req["limit"], 1, 1000)
            matches = []
            for key, symbol in features:
                if needle in key.casefold() or needle in symbol.casefold():
                    matches.append({"feature_id": key, "symbol": symbol})
                    if len(matches) == limit:
                        break
            return {"features": matches}
        feature = checked_text(req["feature_id"], "Feature ID", 128)
        if action == "lookup":
            barcode = checked_text(req["barcode"], "Observation barcode", 64)
        else:
            limit = bounded_int(req["limit"], 1, 1000)
            offset = bounded_int(req["offset"], 0, len(pos))
        index = next((i for i, f in enumerate(features) if f[0] == feature), None)
        base = {"feature_id": feature, "symbol": None if index is None else features[index][1]}
        base.update(id=sid, library_id=section["library_id"], section_id=section["section_id"])
        if index is None:
            return (
                dict(base, state="missing_feature", umi=None)
                if action == "lookup"
                else dict(
                    base, state="missing_feature", rows=[], total=0, next_offset=None, summary=None
                )
            )
        if action == "lookup" and barcode not in pos:
            return dict(base, state="missing_observation", umi=None)
        values = values_for(db, sid, index, len(features), barcodes, hashes)
        columns = {barcode: i for i, barcode in enumerate(barcodes)}

        def spot(key):
            tissue, ar, ac, r, c = pos[key]
            return {
                "barcode": key,
                "array_row": ar,
                "array_col": ac,
                "fullres_col": c,
                "fullres_row": r,
                "x": c * section["hires_scale"],
                "y": r * section["hires_scale"],
                "in_tissue": bool(tissue),
                "state": "measured" if tissue else "excluded",
                "umi": int(values[columns[key]]) if tissue else None,
            }

        if action == "lookup":
            return dict(base, **spot(barcode))
        count = int(np.count_nonzero(values))
        summary = {
            "positive_spots": count,
            "zero_spots": len(values) - count,
            "total_umi": int(values.sum(dtype=np.uint64)),
        }
        end = min(len(pos), offset + limit)
        return dict(
            base,
            state="measured",
            rows=[spot(key) for key in sorted(pos)[offset:end]],
            total=len(pos),
            next_offset=end if end < len(pos) else None,
            summary=summary,
        )


def dispatch(project, action, req):
    fields = {
        "import": IMPORT,
        "list": set(),
        "search": {"id", "query", "limit"},
        "gene": {"id", "feature_id", "offset", "limit"},
        "lookup": {"id", "feature_id", "barcode"},
        "get_view": set(),
        "save_view": {"view", "expected_revision"},
    }
    if action not in fields or set(req) != fields[action]:
        raise ValueError("Invalid CytAssist operation or fields")
    try:
        if action in ("get_view", "save_view"):
            from .cytassist_view import get_view, save_view

            return get_view(project) if action == "get_view" else save_view(project, req)
        return import_section(project, req) if action == "import" else query(project, action, req)
    except (
        OSError,
        KeyError,
        TypeError,
        IndexError,
        RuntimeError,
        OverflowError,
        UnicodeError,
        sqlite3.DatabaseError,
        csv.Error,
    ):
        raise ValueError(
            "Spatial inputs or index are unavailable, malformed or unsupported"
        ) from None
