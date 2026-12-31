"""A study-local bookmark for the selected histology, feature and spot."""

import math

from .research_cytassist import digest, query, section_metadata
from .research_project import SHA_PATTERN, checked_id, checked_text, parse_json

KIND = "cytassist_view"
SCHEMA = "loci.cytassist-view/v1"
FIELDS = {
    "active",
    "comparison",
    "feature_id",
    "barcode",
    "color_transform",
    "scale_scope",
    "opacity",
    "show_overlay",
    "show_excluded",
}


def check_binding(value):
    if not isinstance(value, dict) or set(value) != {"id", "source_id", "source_sha256"}:
        raise ValueError("Invalid saved spatial section binding")
    checked_id(value["id"])
    checked_id(value["source_id"])
    sha = value["source_sha256"]
    if not isinstance(sha, str) or not SHA_PATTERN.fullmatch(sha):
        raise ValueError("Invalid saved histology fingerprint")


def check_view(view):
    if not isinstance(view, dict) or set(view) not in (FIELDS, FIELDS | {"region"}):
        raise ValueError("Invalid saved spatial view")
    if "region" in view:
        from .cytassist_counts import check_reference

        check_reference(view["region"])
    check_binding(view["active"])
    comparison = view["comparison"]
    if comparison is not None:
        check_binding(comparison)
        if comparison["id"] == view["active"]["id"]:
            raise ValueError("Choose distinct spatial sections for comparison")
    for key, limit in (("feature_id", 128), ("barcode", 64)):
        if key == "barcode" and view[key] is None:
            continue
        token = checked_text(view[key], key, limit)
        if token != token.strip() or not token.isprintable():
            raise ValueError("Invalid saved spatial feature or barcode")
    opacity = view["opacity"]
    if (
        view["color_transform"] not in ("log1p", "linear", "per_10000")
        or view["scale_scope"] not in ("section", "shared")
        or (view["scale_scope"] == "shared" and comparison is None)
        or type(opacity) not in (int, float)
        or not math.isfinite(opacity)
        or not 0 <= opacity <= 1
        or type(view["show_overlay"]) is not bool
        or type(view["show_excluded"]) is not bool
    ):
        raise ValueError("Invalid spatial display settings")


def check_section_bindings(project, db, view):
    for binding in (view["active"], view["comparison"]):
        if binding is None:
            continue
        section, _ = section_metadata(project, db, binding["id"])
        if any(section[key] != value for key, value in binding.items()):
            raise ValueError("The saved section and histology identity do not match")


def get_view(project):
    project_id = project.meta["project_id"]
    with project.connection() as db:
        db.execute("BEGIN")
        found = db.execute(
            "SELECT revision,record FROM documents WHERE kind=? AND id=?", (KIND, project_id)
        ).fetchone()
        if not found:
            return {"revision": 0, "view": None}
        revision, raw = found
        envelope = parse_json(raw)
        data = envelope["data"]
        view = data["view"]
        if (
            envelope["revision"] != revision
            or revision < 1
            or envelope["id"] != project_id
            or envelope["kind"] != KIND
            or data["schema"] != SCHEMA
            or data["sha256"] != digest([SCHEMA, project_id, revision, view])
        ):
            raise ValueError("The saved spatial view failed verification")
        check_view(view)
        check_section_bindings(project, db, view)
        if "region" in view:
            from .cytassist_counts import bound_count

            bound_count(db, view["active"]["id"], view["feature_id"], view["region"])
        return {"revision": revision, "view": view}


def check_selection(project, view):
    # A saved spot must exist in the active section. Barcodes may repeat across sections.
    target = {"id": view["active"]["id"], "feature_id": view["feature_id"]}
    if view["barcode"] is None:
        selected = query(project, "gene", dict(target, offset=0, limit=1))
    else:
        selected = query(project, "lookup", dict(target, barcode=view["barcode"]))
    if selected["state"] not in ("measured", "excluded"):
        raise ValueError("The selected feature or barcode is absent from the active section")
    if view["comparison"] is not None:
        comparison = query(
            project, "gene", dict(target, id=view["comparison"]["id"], offset=0, limit=1)
        )
        if view["scale_scope"] == "shared" and comparison["state"] != "measured":
            raise ValueError("A shared scale requires a measured feature in both sections")


def save_view(project, req):
    view = req["view"]
    revision = req["expected_revision"]
    if type(revision) is not int or not 0 <= revision < 2**53 - 1:
        raise ValueError("Invalid saved spatial view revision")
    check_view(view)
    if get_view(project)["revision"] != revision:
        raise ValueError("Study document changed; reload before editing")
    with project.connection() as db:
        check_section_bindings(project, db, view)
    check_selection(project, view)
    project_id = project.meta["project_id"]
    record = {
        "schema": SCHEMA,
        "view": view,
        "sha256": digest([SCHEMA, project_id, revision + 1, view]),
    }
    # put_document checks the expected revision again inside its write transaction.
    saved = project.put_document(KIND, project_id, record, expected_revision=revision)
    return {"revision": saved["revision"], "view": saved["data"]["view"]}
