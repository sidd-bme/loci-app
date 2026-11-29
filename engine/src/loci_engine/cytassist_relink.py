"""Preview and atomically recover the private locators for one registered section."""

import os
import stat
import uuid
from contextlib import ExitStack
from pathlib import Path

from .file_fingerprint import _sha256_stream
from .research_cytassist import (
    KIND,
    ROLE_LIMITS,
    digest,
    open_input,
    record_input_sizes,
    section_metadata,
    signature,
)
from .research_project import SHA_PATTERN, canonical_json, parse_json

HISTOLOGY_LIMIT = 64 << 20
ROLES = {
    "histology": ("tissue_hires_image.png", ".png", HISTOLOGY_LIMIT),
    "positions": ("tissue_positions.csv", ".csv", ROLE_LIMITS["positions"]),
    "scalefactors": ("scalefactors_json.json", ".json", ROLE_LIMITS["scalefactors"]),
    "matrix": ("filtered_feature_bc_matrix.h5", ".h5", ROLE_LIMITS["matrix"]),
}
MAX_ENTRIES = 256


def directory_identity(path):
    st = path.lstat()
    if not stat.S_ISDIR(st.st_mode) or path.resolve(strict=True) != path:
        raise ValueError("Choose a plain local acquisition folder without symbolic links")
    return st.st_dev, st.st_ino


def entries(directory):
    with os.scandir(directory) as listing:
        names = []
        for entry in listing:
            if len(names) == MAX_ENTRIES:
                raise ValueError("The selected acquisition folder exceeds the entry limit")
            names.append(entry.name)
    return names


def fingerprint(file, limit):
    with ExitStack() as stack:
        stream, sig = open_input(stack, file, limit)

        def check_size():
            if stream.tell() > sig[2]:
                raise ValueError("The candidate grew during verification")

        sha256, size = _sha256_stream(stream, check_size)
        if size != sig[2] or sig != signature(file, limit):
            raise ValueError("The candidate changed during verification")
        return sha256, sig


def match(directory, names, role, original_name, expected, expected_size=None):
    preferred, extension, limit = ROLES[role]
    candidates = sorted(
        (name for name in names if Path(name).suffix.lower() == extension),
        key=lambda name: (name != original_name, name != preferred, name),
    )
    fallback = "missing"
    remaining = 2 * limit
    for name in candidates:
        file = directory / name
        try:
            size = signature(file, limit)[2]
            if expected_size is not None and size != expected_size:
                fallback = "changed"
                continue
            if size > remaining:
                fallback = "unreadable"
                continue
            remaining -= size
            sha256, sig = fingerprint(file, size)
        except (OSError, RuntimeError, ValueError):
            if fallback == "missing" or name in (preferred, original_name):
                fallback = "unreadable"
            continue
        if sha256 == expected:
            return "matched", (str(file), sig)
        if fallback != "unreadable":
            fallback = "changed"
    return fallback, None


def binding(project, db, sid):
    section, catalog_sha256 = section_metadata(project, db, sid)
    locators = db.execute("SELECT paths FROM cytassist_private WHERE section=?", (sid,)).fetchone()
    raw_source = db.execute(
        "SELECT record FROM sources WHERE id=?", (section["source_id"],)
    ).fetchone()
    if not locators or not raw_source:
        raise ValueError("The registered section is missing its original locator records")
    paths, source = parse_json(locators[0]), parse_json(raw_source[0])
    hashes = section["input_sha256"]
    metadata = source["metadata"]
    dimensions = metadata.get("dimensions", {})
    if (
        set(paths) != set(ROLE_LIMITS)
        or set(hashes) != set(ROLES)
        or any(
            not isinstance(value, str) or not SHA_PATTERN.fullmatch(value)
            for value in hashes.values()
        )
        or source.get("id") != section["source_id"]
        or source.get("source_kind") != "native"
        or source.get("identity_kind") != "full-file-sha256"
        or metadata.get("format") != "PNG"
        or metadata.get("sha256", source["sha256"]) != source["sha256"]
        or dimensions.get("x", section["width"]) != section["width"]
        or dimensions.get("y", section["height"]) != section["height"]
        or type(source["size_bytes"]) is not int
        or not 0 < source["size_bytes"] <= HISTOLOGY_LIMIT
        or source["sha256"] != section["source_sha256"]
        or source["sha256"] != hashes["histology"]
    ):
        raise ValueError("The registered histology source no longer matches the section")
    siblings = []
    for (other_id,) in db.execute(
        "SELECT id FROM documents WHERE kind=? AND id<>? ORDER BY id LIMIT 64", (KIND, sid)
    ):
        other, _ = section_metadata(project, db, other_id)
        if other["source_id"] == source["id"]:
            if (
                other["source_sha256"] != source["sha256"]
                or other["input_sha256"]["histology"] != source["sha256"]
            ):
                raise ValueError("The shared histology source conflicts with another section")
            siblings.append(other_id)
    return (
        section,
        paths,
        source,
        siblings,
        digest([section, catalog_sha256, locators[0], raw_source[0], siblings]),
    )


def retained_histology(project, source, siblings, replacement):
    """Keep a shared source at its verified current location when possible."""
    if not siblings or source["private_path"] == replacement[0]:
        return replacement
    current = Path(source["private_path"])
    if not current.is_absolute() or current.is_relative_to(project.root):
        return replacement
    try:
        sha256, sig = fingerprint(current, HISTOLOGY_LIMIT)
    except (OSError, RuntimeError, ValueError):
        return replacement
    return (
        (str(current), sig)
        if sha256 == source["sha256"] and sig[2] == source["size_bytes"]
        else replacement
    )


def plan(project, db, sid, root):
    section, paths, source, siblings, bound = binding(project, db, sid)
    if (
        not root.is_absolute()
        or root.is_relative_to(project.root)
        or project.root.is_relative_to(root)
    ):
        raise ValueError("Choose a separate acquisition folder outside the study")
    root_identity = directory_identity(root)
    root_names = entries(root)
    spatial = root / "spatial" if "spatial" in root_names else root
    spatial_identity = root_identity
    spatial_names = root_names
    if spatial != root:
        try:
            spatial_identity = directory_identity(spatial)
            spatial_names = entries(spatial)
        except (ValueError, OSError, RuntimeError):
            spatial_identity, spatial_names = None, []

    states, matched = {}, {}
    originals = {**paths, "histology": source["private_path"]}
    for role in ROLES:
        if role != "matrix" and spatial_identity is None:
            states[role] = "unreadable"
            continue
        directory, names = (root, root_names) if role == "matrix" else (spatial, spatial_names)
        states[role], candidate = match(
            directory,
            names,
            role,
            Path(originals[role]).name,
            section["input_sha256"][role],
            source["size_bytes"] if role == "histology" else None,
        )
        if candidate is not None:
            matched[role] = candidate

    preview = {"id": sid, "roles": states, "plan": None}
    if len(matched) != len(ROLES):
        return preview, None
    histology = retained_histology(project, source, siblings, matched["histology"])
    new_paths = {role: matched[role][0] for role in ROLE_LIMITS}
    if paths != new_paths or source["private_path"] != histology[0]:
        preview["plan"] = digest(
            [bound, str(root), root_identity, spatial_identity, matched, histology]
        )
    return preview, (
        source,
        new_paths,
        matched,
        histology,
        spatial,
        root_identity,
        spatial_identity,
    )


def relink(project, action, request):
    sid, root = request["id"], Path(request["root"])
    with project.connection() as db:
        db.execute("BEGIN IMMEDIATE" if action == "relink_apply" else "BEGIN")
        meta = db.execute("SELECT value FROM metadata WHERE key='project'").fetchone()
        if meta is None or parse_json(meta[0]).get("project_id") != project.meta["project_id"]:
            raise ValueError("The active study identity changed during spatial relink")
        preview, proposed = plan(project, db, sid, root)
        if action == "relink_preview":
            return preview
        if preview["plan"] is None or preview["plan"] != request["plan"]:
            raise ValueError(
                "The verified relink preview is no longer current. Preview the folder again."
            )

        source, new_paths, matched, histology, spatial, root_id, spatial_id = proposed
        source["private_path"] = histology[0]
        source.pop("locator_state", None)
        # Include a private revision in the binding so an A-to-B-to-A edit cannot
        # revive an old plan, including when the shared PNG locator stayed put.
        source["private_cytassist_relink_revision"] = uuid.uuid4().hex
        db.execute(
            "UPDATE cytassist_private SET paths=? WHERE section=?", (canonical_json(new_paths), sid)
        )
        db.execute("UPDATE sources SET record=? WHERE id=?", (canonical_json(source), source["id"]))
        record_input_sizes(db, sid, {role: item[1] for role, item in matched.items()})
        if (
            directory_identity(root) != root_id
            or directory_identity(spatial) != spatial_id
            or any(
                signature(Path(file), ROLES[role][2]) != sig
                for role, (file, sig) in matched.items()
            )
            or signature(Path(histology[0]), HISTOLOGY_LIMIT) != histology[1]
        ):
            raise ValueError("A spatial original changed before relink publication")
        return {"id": sid, "source_id": source["id"]}
