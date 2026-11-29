"""Verified recovery through the same engine RPCs used by the desktop."""

import json
import shutil
from pathlib import Path

import pytest
from test_research_cytassist import inputs as inputs

from loci_engine import cytassist_relink, research_project
from loci_engine import research_cytassist as spatial
from loci_engine.research_project import ResearchProject
from loci_engine.research_rpc import dispatch_research
from loci_engine.workbench import Workbench


def rpc(project, action, **fields):
    return dispatch_research(
        "research_cytassist_" + action, {"project": str(project.root), **fields}
    )


def stage(root, project, request, *, flat=False):
    spatial_dir = root if flat else root / "spatial"
    spatial_dir.mkdir(parents=True)
    src = project.source(request["source_id"])
    targets = {
        "histology": (src["private_path"], spatial_dir / "renamed.png"),
        "positions": (request["positions_path"], spatial_dir / "renamed.csv"),
        "scalefactors": (request["scalefactors_path"], spatial_dir / "renamed.json"),
        "matrix": (request["matrix_path"], root / "renamed.h5"),
    }
    for file, target in targets.values():
        shutil.copyfile(file, target)
    return targets


def immutable(project):
    with project.connection() as db:
        return (
            db.execute("SELECT * FROM documents ORDER BY kind,id").fetchall(),
            db.execute(
                "SELECT * FROM cytassist_blocks ORDER BY section,stripe,feature_group"
            ).fetchall(),
            project.list_sources(),
        )


def locators(project):
    with project.connection() as db:
        return (
            db.execute("SELECT * FROM cytassist_private ORDER BY section").fetchall(),
            db.execute("SELECT * FROM sources ORDER BY id").fetchall(),
        )


def test_relink_hash_wins_and_only_private_locations_change(inputs):
    project, request = inputs
    section = rpc(project, "import", **request)["section"]
    root = project.root.parent / "moved"
    files = stage(root, project, request)
    sid = section["id"]
    view = {
        "active": {key: section[key] for key in ("id", "source_id", "source_sha256")},
        "comparison": None,
        "feature_id": "g1",
        "barcode": "A",
        "color_transform": "linear",
        "scale_scope": "section",
        "opacity": 0.5,
        "show_excluded": False,
        "show_overlay": True,
    }
    rpc(project, "save_view", view=view, expected_revision=0)
    first = immutable(project)
    old_links = locators(project)
    lookup = {"id": sid, "feature_id": "g1", "barcode": "A"}
    before = rpc(project, "lookup", **lookup)
    for original, _ in files.values():
        Path(original).unlink()
    (root / "filtered_feature_bc_matrix.h5").write_bytes(b"wrong same filename")
    (root / "counts.h5").write_bytes(b"wrong original filename")
    with pytest.raises(spatial.SpatialInputUnavailable):
        rpc(project, "lookup", **lookup)
    preview = rpc(project, "relink_preview", id=sid, root=str(root))
    assert preview["roles"] == dict.fromkeys(files, "matched")
    assert str(root) not in json.dumps(preview)
    assert locators(project) == old_links

    receipt = rpc(project, "relink_apply", id=sid, root=str(root), plan=preview["plan"])
    assert receipt == {"id": sid, "source_id": section["source_id"]}
    assert immutable(project) == first
    assert project.source(section["source_id"], verify=True)["private_path"] == str(
        files["histology"][1]
    )
    reopened = ResearchProject(project.root)
    assert spatial.dispatch(reopened, "lookup", lookup) == before
    assert spatial.dispatch(reopened, "get_view", {}) == {"revision": 1, "view": view}
    with pytest.raises(ValueError, match="no longer current"):
        rpc(project, "relink_apply", id=sid, root=str(root), plan=preview["plan"])
    assert rpc(project, "relink_preview", id=sid, root=str(root))["plan"] is None


def test_partial_unsafe_and_stale_previews_leave_no_locator_changes(inputs):
    project, request = inputs
    sid = rpc(project, "import", **request)["section"]["id"]
    root = project.root.parent / "candidate"
    files = stage(root, project, request)
    old_links = locators(project)
    original, path = files["histology"]
    path.unlink()
    path.symlink_to(original)
    files["positions"][1].unlink()
    files["scalefactors"][1].write_text("wrong")
    preview = rpc(project, "relink_preview", id=sid, root=str(root))
    assert preview == {
        "id": sid,
        "roles": dict(
            histology="unreadable", positions="missing", scalefactors="changed", matrix="matched"
        ),
        "plan": None,
    }
    with pytest.raises(ValueError, match="no longer current"):
        rpc(project, "relink_apply", id=sid, root=str(root), plan="a" * 64)
    assert locators(project) == old_links

    inside = project.root / "selected"
    stage(inside, project, request)
    with pytest.raises(ValueError, match="outside the study"):
        rpc(project, "relink_preview", id=sid, root=str(inside))
    shortcut = root.with_name("shortcut")
    shortcut.symlink_to(root, target_is_directory=True)
    with pytest.raises(ValueError, match="without symbolic links"):
        rpc(project, "relink_preview", id=sid, root=str(shortcut))
    real_spatial = root / "spatial"
    moved_spatial = real_spatial.rename(root / "elsewhere")
    real_spatial.symlink_to(moved_spatial, target_is_directory=True)
    assert rpc(project, "relink_preview", id=sid, root=str(root))["roles"] == {
        **dict.fromkeys(("histology", "positions", "scalefactors"), "unreadable"),
        "matrix": "matched",
    }
    exact = {
        role: candidate
        for role, (_, candidate) in stage(root.with_name("exact"), project, request).items()
    }
    root = exact["matrix"].parent
    preview = rpc(project, "relink_preview", id=sid, root=str(root))
    assert preview["plan"]
    replacement = exact["histology"].with_name("replacement.png")
    shutil.copyfile(exact["histology"], replacement)
    replacement.replace(exact["histology"])
    with pytest.raises(ValueError, match="no longer current"):
        rpc(project, "relink_apply", id=sid, root=str(root), plan=preview["plan"])
    assert locators(project) == old_links


def test_concurrent_locator_change_and_atomic_rollback(inputs, monkeypatch):
    project, request = inputs
    sid = rpc(project, "import", **request)["section"]["id"]
    roots = [project.root.parent / name for name in ("a", "b")]
    stage(roots[0], project, request)
    stage(roots[1], project, request, flat=True)
    plans = [rpc(project, "relink_preview", id=sid, root=str(root))["plan"] for root in roots]
    rpc(project, "relink_apply", id=sid, root=str(roots[0]), plan=plans[0])
    links = locators(project)
    with pytest.raises(ValueError, match="no longer current"):
        rpc(project, "relink_apply", id=sid, root=str(roots[1]), plan=plans[1])
    assert locators(project) == links

    latest = rpc(project, "relink_preview", id=sid, root=str(roots[1]))["plan"]
    directory_identity = cytassist_relink.directory_identity
    calls = 0

    def change_at_publication(directory):
        nonlocal calls
        calls += 1
        return (-1, -1) if calls == 3 else directory_identity(directory)

    monkeypatch.setattr(cytassist_relink, "directory_identity", change_at_publication)
    with pytest.raises(ValueError, match="changed before relink publication"):
        rpc(project, "relink_apply", id=sid, root=str(roots[1]), plan=latest)
    assert locators(project) == links


def test_shared_png_retained_when_valid_and_recovered_when_missing(inputs):
    project, request = inputs
    first = rpc(project, "import", **request)["section"]
    second = rpc(project, "import", **dict(request, section_id="shared"))["section"]
    src = project.source(request["source_id"])
    root = project.root.parent / "first"
    first_files = stage(root, project, request)
    # Both sections bind the same image ID, but only the first section's assay locators move.
    preview = rpc(project, "relink_preview", id=first["id"], root=str(root))
    rpc(project, "relink_apply", id=first["id"], root=str(root), plan=preview["plan"])
    assert project.source(src["id"], verify=True)["private_path"] == src["private_path"]
    second_root = root.with_name("second")
    stage(second_root, project, request)
    Path(src["private_path"]).unlink()
    preview = rpc(project, "relink_preview", id=second["id"], root=str(second_root))
    rpc(project, "relink_apply", id=second["id"], root=str(second_root), plan=preview["plan"])
    assert project.source(src["id"], verify=True)["private_path"] != str(
        first_files["histology"][1]
    )
    for section in (first, second):
        assert rpc(project, "lookup", id=section["id"], feature_id="g1", barcode="A")["umi"] == 9


def test_relink_reopens_warm_native_reader_at_new_locator(inputs):
    project, request = inputs
    original = project.source(request["source_id"])
    workbench = Workbench(project)
    root = project.root.parent / "moved"
    try:
        # The minimal source in the fixture already occupies the original path.
        # Use an independently named copy to start with full native metadata.
        fresh = root.with_suffix(".png")
        shutil.copyfile(original["private_path"], fresh)
        source = workbench.import_native(str(fresh), name="QA histology")
        request = dict(request, source_id=source["id"])
        section = rpc(project, "import", **request)["section"]
        old = workbench._session(source["id"])
        files = stage(root, project, request)
        fresh.unlink()
        preview = rpc(project, "relink_preview", id=section["id"], root=str(root))
        rpc(project, "relink_apply", id=section["id"], root=str(root), plan=preview["plan"])
        new = workbench._session(source["id"])
        assert new is not old
        assert new._path == files["histology"][1]
        assert new.metadata.sha256 == source["sha256"]
    finally:
        workbench.close()


def test_individual_png_relink_cannot_overwrite_newer_folder_relink(inputs, monkeypatch):
    project, request = inputs
    section = rpc(project, "import", **request)["section"]
    root = project.root.parent / "moved"
    files = stage(root, project, request)
    sid = section["id"]
    preview = rpc(project, "relink_preview", id=sid, root=str(root))
    candidate = project.root.parent / "standalone.png"
    shutil.copyfile(files["histology"][0], candidate)
    stable_hash = research_project._sha256_file_stable

    def finish_folder_relink(path, **options):
        identity = stable_hash(path, **options)
        rpc(project, "relink_apply", id=sid, root=str(root), plan=preview["plan"])
        return identity

    monkeypatch.setattr(research_project, "_sha256_file_stable", finish_folder_relink)
    with pytest.raises(ValueError, match="source changed while verifying"):
        project.relink(section["source_id"], candidate)
    assert project.source(section["source_id"])["private_path"] == str(files["histology"][1])
