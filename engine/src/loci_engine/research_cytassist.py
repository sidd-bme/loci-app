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
MAX_CATALOG_BYTES = 16 << 20  # Existing v1 catalog wire/storage limit.
MAX_BLOCK_BYTES = 8 * matrix.STRIPE_ENTRIES + 4 * (matrix.GROUP + 1)
SQLITE_CACHE_KIB = 4096
CATALOG_OBJECT_BUDGET = 96 << 20
CATALOG_TOKENS = re.compile(
    rb'"(?:[^"\\\x00-\x1f\x80-\xff]|\\["\\/bfnrt]|\\u[0-9a-fA-F]{4}){0,768}"'
    rb"|-?[0-9]{1,11}|[\[\]{},:]"
)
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
# Per-process memos of verifications only; no expression data cached.
_VERIFIED = {}
_ADMITTED_CATALOGS = set()


class SpatialInputUnavailable(ValueError):
    """A bound original can no longer be verified, so no assay value is returned."""


class CytAssistCancelled(ValueError):
    """Cooperative cancellation before the SQLite publication boundary."""


def cancellation_check(marker):
    if not isinstance(marker, str) or not Path(marker).is_absolute():
        raise ValueError("Invalid CytAssist cancellation marker")
    path = Path(marker)

    def check():
        if not path.is_dir():
            raise CytAssistCancelled("CytAssist operation canceled.")

    return check


def configure_connection(db):
    db.setlimit(sqlite3.SQLITE_LIMIT_LENGTH, MAX_CATALOG_BYTES + 4096)
    db.execute(f"PRAGMA cache_size=-{SQLITE_CACHE_KIB}")
    db.execute("PRAGMA mmap_size=0")


def encode_catalog(parts, check):
    encoder = json.JSONEncoder(sort_keys=True, separators=(",", ":"), allow_nan=False)
    with io.BytesIO() as output:
        chunks = []
        for token in encoder.iterencode(parts):
            chunks.append(token)
            if len(chunks) == 1024:
                check()
                output.write("".join(chunks).encode("ascii"))
                chunks.clear()
                if output.tell() > MAX_CATALOG_BYTES:
                    raise ValueError("Spatial catalog exceeds the byte budget")
        output.write("".join(chunks).encode("ascii"))
        if output.tell() > MAX_CATALOG_BYTES:
            raise ValueError("Spatial catalog exceeds the byte budget")
        return output.getvalue()


def admit_catalog(payload, check):
    # Admit canonical v1 JSON before json.loads builds a Python object graph.
    # Strings are charged for 4-byte Unicode plus object overhead; other tokens
    # cover containers, list capacity, dict slots, and bounded decimal integers.
    # Positional depth is at most 3 in v1.
    end = depth = charge = 0
    for index, match in enumerate(CATALOG_TOKENS.finditer(payload)):
        if index % 1024 == 0:
            check()
        first = payload[match.start()]
        if first in b"[{":
            depth += 1
        elif first in b"]}":
            depth -= 1
        length = match.end() - match.start()
        charge += 128 + 4 * length if first == ord('"') else 128
        if match.start() != end or not 0 <= depth <= 3 or charge > CATALOG_OBJECT_BUDGET:
            raise ValueError("Spatial catalog exceeds the supported structure or working budget")
        end = match.end()
    if end != len(payload) or depth != 0:
        raise ValueError("Malformed spatial catalog")
    check()


def remember_catalog_admission(checksum):
    if len(_ADMITTED_CATALOGS) >= 128:
        _ADMITTED_CATALOGS.clear()
    _ADMITTED_CATALOGS.add(checksum)


def digest(obj):
    return hashlib.sha256(canonical_json(obj).encode()).hexdigest()


def identity(st):
    return st.st_dev, st.st_ino, st.st_size, st.st_mtime_ns, st.st_ctime_ns


def signature(path, limit):
    if os.name == "nt":
        from .windows_paths import extended_local_path

        path = extended_local_path(path)
    st = path.lstat()
    if (
        not path.is_absolute()
        or not stat.S_ISREG(st.st_mode)
        or (
            os.name == "nt"
            and (st.st_nlink != 1 or st.st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT)
        )
        or path.resolve(strict=True) != path
        or not 0 < st.st_size <= limit
    ):
        raise ValueError("Choose a plain local input within the supported size budget")
    return identity(st)


def open_input(stack, path, limit):
    sig = signature(path, limit)
    if os.name == "nt":
        from .windows_files import directory, open_regular

        parent = stack.enter_context(directory(path.parent))
        fd = open_regular(parent.fd, path.name)
    else:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    stream = stack.enter_context(os.fdopen(fd, "rb"))
    held = identity(os.fstat(fd))
    # The CRT and pathname can expose different Windows ctime semantics.
    # Compare both path observations exactly with the file pinned throughout.
    if (held[:4] != sig[:4] or signature(path, limit) != sig) if os.name == "nt" else held != sig:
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
        if os.name == "nt" or key not in _VERIFIED:
            with ExitStack() as stack:
                stream, before = open_input(stack, path, limit)
                if _sha256_stream(stream, check)[0] != expected or before != signature(path, limit):
                    raise ValueError("Spatial input changed; restore an exact local copy")
            if len(_VERIFIED) >= 128:
                _VERIFIED.clear()
            _VERIFIED[key] = True


def import_section(project, req, *, check=lambda: None, reserved_original_bytes=0):
    check()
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
        configure_connection(db)
        streams, signatures, hashes = {}, {}, {}
        for role, name in {**paths, "histology": str(image)}.items():
            path = Path(name)
            if path.is_relative_to(project.root):
                raise ValueError("Original spatial inputs must be external to the study")
            stream, signatures[role] = open_input(stack, path, ROLE_LIMITS.get(role, 64 << 20))
            streams[role] = stream
        # Open and size-check every source before hashing large inputs. Matrix
        # byte verification after bounded indexing still precedes publication.
        hashes["histology"] = _sha256_stream(streams["histology"], check)[0]
        if hashes["histology"] != source["sha256"]:
            raise ValueError("Registered hires PNG changed")
        streams["histology"].seek(0)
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
        record_input_sizes(db, sid, signatures)
        used = project.database.stat().st_size
        artifacts_size = sum(
            path.stat().st_size
            for path in project._iter_artifact_paths()
            if not path.is_symlink() and path.is_file()
        )
        budget = min(
            project.meta["disk_budget_bytes"] - artifacts_size - reserved_original_bytes,
            used + (320 << 20),
        )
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

        features, barcodes, block_hashes, totals = matrix.build(
            streams["matrix"], version, fields["library_id"], pos, save, check
        )
        for role in ROLE_LIMITS:
            streams[role].seek(0)
            hashes[role] = _sha256_stream(streams[role], check)[0]
        save(-2, -1, totals)
        section = dict(
            fields,
            library_totals_sha256=hashlib.sha256(totals).hexdigest(),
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
        catalog = encode_catalog([features, barcodes, pos, block_hashes], check)
        admit_catalog(catalog, check)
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
        for role, sig in signatures.items():
            path = image if role == "histology" else Path(paths[role])
            if signature(path, ROLE_LIMITS.get(role, 64 << 20)) != sig:
                raise ValueError("Spatial input changed before publication")
        # The enclosing connection commits only after this cancellation point.
        check()
        return {"section": section}


def record_input_sizes(db, sid, signatures):
    """Retain encoded lengths privately without altering the spatial record identity."""
    db.execute("""CREATE TABLE IF NOT EXISTS cytassist_input_sizes
        (section TEXT PRIMARY KEY, sizes TEXT NOT NULL)""")
    sizes = {role: signatures[role][2] for role in ROLE_LIMITS}
    db.execute(
        "INSERT OR REPLACE INTO cytassist_input_sizes VALUES(?,?)",
        (sid, canonical_json(sizes)),
    )


def section_metadata(project, db, sid):
    checked_id(sid)
    result = db.execute(
        """SELECT record FROM documents WHERE kind=? AND id=? AND revision=1
            AND length(CAST(record AS BLOB))<=8192""",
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
    limit = {-1: MAX_CATALOG_BYTES, -2: 8 * matrix.MAX_SPOTS}.get(stripe, MAX_BLOCK_BYTES)
    result = db.execute(
        """SELECT payload FROM cytassist_blocks WHERE section=? AND stripe=? AND feature_group=?
            AND typeof(payload)='blob' AND length(payload)<=?""",
        (sid, stripe, group, limit),
    ).fetchone()
    if not result or hashlib.sha256(result[0]).hexdigest() != checksum:
        raise ValueError("Spatial index failed integrity verification")
    return result[0]


def values_for(db, sid, index, nf, barcodes, hashes, *, check=lambda: None):
    group, local = divmod(index, matrix.GROUP)
    ng = min(matrix.GROUP, nf - group * matrix.GROUP)
    values = np.zeros(len(barcodes), dtype=np.uint32)
    for stripe, group_hashes in enumerate(hashes):
        check()
        data = np.frombuffer(block(db, sid, stripe, group, group_hashes[group]), dtype="<u4")
        if len(data) < ng + 1:
            raise ValueError("Spatial index block is truncated")
        ptr = data[: ng + 1]
        entries = int(ptr[-1])
        if len(data) != ng + 1 + 2 * entries or ptr[0] != 0 or np.any(ptr[1:] < ptr[:-1]):
            raise ValueError("Spatial index block has invalid sparse pointers")
        cols = data[ng + 1 : ng + 1 + entries]
        sl = slice(ptr[local], ptr[local + 1])
        values[cols[sl]] = data[ng + 1 + entries :][sl]
        del data, ptr, cols
    return values


# Retained v1 imports lack the small totals block. Memoize verified reductions
# by catalog digest (includes barcode order and every sparse block digest).
_LEGACY_TOTALS = {}


def spot_totals(db, section, checksum, hashes, check):
    sid = section["id"]
    ns = section["in_tissue_count"]
    if "library_totals_sha256" in section:
        payload = block(db, sid, -2, -1, section["library_totals_sha256"])
        if len(payload) != ns * 8:
            raise ValueError("Invalid library totals vector")
        return np.frombuffer(payload, dtype="<u8")
    if checksum in _LEGACY_TOTALS:
        return _LEGACY_TOTALS[checksum]
    totals = np.zeros(ns, dtype=np.uint64)
    nf = section["feature_count"]
    for stripe, groups in enumerate(hashes):
        if len(groups) != (nf + matrix.GROUP - 1) // matrix.GROUP:
            raise ValueError("Invalid feature group count")
        for group, expected in enumerate(groups):
            check()
            arr = np.frombuffer(block(db, sid, stripe, group, expected), dtype="<u4")
            size = min(matrix.GROUP, nf - group * matrix.GROUP) + 1
            ptr = arr[:size]
            if (
                len(ptr) != size
                or ptr[0]
                or np.any(ptr[1:] < ptr[:-1])
                or len(arr) != size + 2 * int(ptr[-1])
            ):
                raise ValueError("Invalid library totals sparse block")
            split = size + int(ptr[-1])
            cols = arr[size:split]
            if np.any(cols >= ns):
                raise ValueError("Invalid library totals column")
            np.add.at(totals, cols, arr[split:])
    check()
    if len(_LEGACY_TOTALS) >= 64:
        _LEGACY_TOTALS.pop(next(iter(_LEGACY_TOTALS)))
    _LEGACY_TOTALS[checksum] = totals
    return totals


def bounded_int(value, low, high):
    if type(value) is not int or not low <= value <= high:
        raise ValueError("Invalid spatial query page bounds")
    return value


def verified_input_paths(project, db, section, *, check=lambda: None):
    locator = db.execute(
        """SELECT paths FROM cytassist_private WHERE section=?
            AND length(CAST(paths AS BLOB))<=65536""",
        (section["id"],),
    ).fetchone()
    if not locator:
        raise SpatialInputUnavailable("Spatial input locators are unavailable")
    try:
        paths = parse_json(locator[0])
        verify_inputs(project, section, paths, check=check)
    except CytAssistCancelled:
        raise
    except (ValueError, OSError, RuntimeError):
        raise SpatialInputUnavailable("Spatial input changed or is unavailable") from None
    return paths


def read_catalog(db, section, checksum, *, check=lambda: None):
    catalog = block(db, section["id"], -1, -1, checksum)
    if checksum not in _ADMITTED_CATALOGS:
        admit_catalog(catalog, check)
        remember_catalog_admission(checksum)
    check()
    features, barcodes, pos, hashes = json.loads(catalog)
    del catalog
    if (
        len(features) != section["feature_count"]
        or len(barcodes) != section["in_tissue_count"]
        or len(pos) != section["position_count"]
        or len(hashes) > matrix.MAX_SPOTS
        or not 0 < len(features) <= matrix.MAX_FEATURES
        or not 0 < len(barcodes) <= len(pos) <= matrix.MAX_SPOTS
    ):
        raise ValueError("Spatial catalog dimensions conflict with the section")
    return features, barcodes, pos, hashes


def query(project, action, req, *, check=lambda: None):
    check()
    with project.connection() as db:
        configure_connection(db)
        db.execute("BEGIN")
        if action == "list":
            ids = db.execute("SELECT id FROM documents WHERE kind=? ORDER BY id LIMIT 65", (KIND,))
            sections = [section_metadata(project, db, sid)[0] for (sid,) in ids]
            if len(sections) > 64:
                raise ValueError("Invalid section count")
            return {"sections": sections}
        sid = req["id"]
        section, checksum = section_metadata(project, db, sid)
        if action == "search":
            needle = checked_text(req["query"], "Gene search", 128, empty=True).casefold()
            limit = bounded_int(req["limit"], 1, 1000)
        else:
            feature = checked_text(req["feature_id"], "Feature ID", 128)
            if action == "lookup":
                barcode = checked_text(req["barcode"], "Observation barcode", 64)
            else:
                limit = bounded_int(req["limit"], 1, 1000)
                offset = bounded_int(req["offset"], 0, section["position_count"])
        verified_input_paths(project, db, section, check=check)
        features, barcodes, pos, hashes = read_catalog(db, section, checksum, check=check)
        if action == "search":
            matches = []
            for key, symbol in features:
                if needle in key.casefold() or needle in symbol.casefold():
                    matches.append({"feature_id": key, "symbol": symbol})
                    if len(matches) == limit:
                        break
            return {"features": matches}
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
        values = values_for(db, sid, index, len(features), barcodes, hashes, check=check)
        totals = spot_totals(db, section, checksum, hashes, check)
        if np.any(values > totals) or np.any(totals > len(features) * (2**32 - 1)):
            raise ValueError("Spot library sizes conflict with the verified assay")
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
                "library_umi": int(totals[columns[key]]) if tissue else None,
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


def dispatch(project, action, req, *, check=lambda: None):
    if action in {"regions", "region", "region_export"}:
        from .cytassist_region import dispatch_region

        try:
            return dispatch_region(project, action, req)
        except SpatialInputUnavailable:
            raise
        except (
            OSError,
            KeyError,
            TypeError,
            IndexError,
            RuntimeError,
            OverflowError,
            UnicodeError,
            sqlite3.DatabaseError,
        ):
            raise ValueError(
                "Spatial inputs, annotations or export destination are unavailable or unsupported"
            ) from None
    fields = {
        "import": IMPORT,
        "list": set(),
        "search": {"id", "query", "limit"},
        "gene": {"id", "feature_id", "offset", "limit"},
        "lookup": {"id", "feature_id", "barcode"},
        "relink_preview": {"id", "root"},
        "relink_apply": {"id", "root", "plan"},
        "get_view": set(),
        "save_view": {"view", "expected_revision"},
    }
    if action not in fields or set(req) != fields[action]:
        raise ValueError("Invalid CytAssist operation or fields")
    try:
        if action in ("relink_preview", "relink_apply"):
            from .cytassist_relink import relink

            return relink(project, action, req)
        if action in ("get_view", "save_view"):
            from .cytassist_view import get_view, save_view

            return get_view(project) if action == "get_view" else save_view(project, req)
        if action == "import":
            return import_section(project, req, check=check)
        return query(project, action, req, check=check)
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
