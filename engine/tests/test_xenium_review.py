"""Exact masks, sparse counts, proposals and portable comparison readback."""

import base64
import hashlib
import io
import json
import zipfile
from copy import deepcopy

import h5py
import numpy as np
import pytest
import tifffile
from numcodecs import blosc

from loci_engine.cli import main
from loci_engine.research_cytassist import digest
from loci_engine.research_rpc import dispatch_research
from loci_engine.xenium_field import CHANNELS, FOCUS, encode, inspect, section
from loci_engine.xenium_reader import BundleError
from loci_engine.xenium_review import compare, document, replay

A, B, EDGE = "aaaaaaaa-1", "aaaaaaab-1", "aaaaaaac-1"
X, Y = 56, 26


def pixels(text):
    return np.frombuffer(base64.urlsafe_b64decode(text), "u1").copy().reshape(208, 208)


def array(z, name, arr, order="C", rows=None):
    a = rows or arr.shape[0]
    b = arr.shape[1]
    z.writestr(
        name + "/.zarray",
        json.dumps(
            dict(
                zarr_format=2,
                shape=arr.shape,
                chunks=[a, b],
                dtype=arr.dtype.str,
                filters=None,
                order=order,
                compressor=dict(id="blosc", cname="zstd"),
            )
        ),
    )
    for i in range(0, len(arr), a):
        chunk = np.zeros((a, b), dtype=arr.dtype)
        chunk[: len(arr[i : i + a])] = arr[i : i + a]
        z.writestr(
            f"{name}/{i // a}.0",
            blosc.compress(
                chunk.tobytes(order=order),
                typesize=arr.itemsize,
                clevel=1,
                shuffle=1,
                cname=b"zstd",
            ),
        )


def segmentation():
    buf = io.BytesIO()
    mask = np.zeros((260, 320), "<u4")
    mask[Y + 96 : Y + 110, X + 98 : X + 111] = 1
    mask[Y + 96 : Y + 110, X + 111 : X + 121] = 2
    mask[Y - 1 : Y + 4, X + 80 : X + 86] = 3
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr(
            ".zattrs",
            json.dumps(
                dict(
                    major_version=6,
                    number_cells=3,
                    polygon_set_names=["nucleus", "cell"],
                    spatial_units="microns",
                )
            ),
        )
        z.writestr(
            "cell_summary/.zattrs",
            json.dumps(dict(column_names=["cell_centroid_x", "cell_centroid_y", "cell_area"])),
        )
        array(z, "cell_id", np.array([[0, 1], [1, 1], [2, 1]], "<u4"))
        array(z, "masks/homogeneous_transform", np.diag([2, 2, 1, 1]).astype("<f4"))
        array(z, "masks/1", mask, rows=64)
        array(z, "cell_summary", np.array([[80, 65, 45.5], [86, 65, 35], [69, 14, 7.5]], "<f8"))
    return buf.getvalue()


def transcripts(*, wrong_grid=False):
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as z:
        z.writestr(
            ".zattrs",
            json.dumps(
                dict(
                    major_version=5,
                    spatial_units="micron",
                    coordinate_space="refined-final_global_micron",
                    gene_names=["Gene", "Probe", "Zero"],
                    number_rnas=5,
                )
            ),
        )
        z.writestr(
            "grids/.zattrs",
            json.dumps(
                dict(
                    grid_key_names=["grid_x_loc", "grid_y_loc"],
                    grid_keys=[["0,0"]],
                    grid_number_objects=[[0 if wrong_grid else 5]],
                    grid_size=[500],
                )
            ),
        )
        pos = [(110.875, 99), (111.0, 99), (111.75, 99), (100.2, 95), (98, 105)]
        for key, data, dtype in [
            ("location", [[(x + X) / 2, (y + Y) / 2, i] for i, (x, y) in enumerate(pos)], "<f4"),
            ("gene_identity", [0, 0, 0, 0, 1], "<u2"),
            ("quality_score", [20, 21, 19.99, 30, 40], "<f4"),
            ("uuid", [[i, 2**31] for i in range(5)], "<u4"),
            ("valid", [1] * 5, "u1"),
            ("status", [0] * 5, "u1"),
        ]:
            array(z, "grids/0/0,0/" + key, np.array(data, dtype).reshape(5, -1), "F", rows=3)
    return buf.getvalue()


def matrix(count):
    buf = io.BytesIO()
    with h5py.File(buf, "w") as f:
        m = f.create_group("matrix")
        m["barcodes"] = np.array([A, B, EDGE], "S")
        m["shape"] = [3, 3]
        m["data"], m["indices"], m["indptr"] = [count, 1, 1], [0, 1, 0], [0, 2, 3, 3]
        var = m.create_group("features")
        var["id"], var["name"] = (
            np.array([b"a", b"p", b"z"]),
            np.array([b"Gene", b"Probe", b"Zero"]),
        )
        var["feature_type"] = np.array([b"Gene Expression", b"Control", b"Gene Expression"])
    return buf.getvalue()


def plane(i, scale):
    buf = io.BytesIO()
    channels = "".join(f'<Channel Name="{name}" SamplesPerPixel="1"/>' for name in CHANNELS)
    refs = "".join(
        f'<TiffData FirstC="{j}" PlaneCount="1">'
        f'<UUID FileName="{FOCUS.format(j).split("/")[-1]}">id{j}</UUID></TiffData>'
        for j in range(len(CHANNELS))
    )
    xml = (
        f'<OME UUID="id{i}"><Image><Pixels SizeX="320" SizeY="260" '
        'SizeZ="1" SizeT="1" SizeC="4" Type="uint16" '
        f'PhysicalSizeX="{scale}" PhysicalSizeY="0.5" '
        'PhysicalSizeXUnit="µm" PhysicalSizeYUnit="µm">'
        f"{channels}{refs}</Pixels></Image></OME>"
    )
    values = np.arange(260 * 320, dtype="u2").reshape(260, 320) + i
    values[Y, X] = 65535
    tifffile.imwrite(
        buf, values, bigtiff=True, tile=(64, 64), metadata=None, description=xml.encode()
    )
    return buf.getvalue()


def bundle(tmp_path, *, scale=0.5, count=1, wrong_grid=False):
    path = tmp_path / "example.zip"
    with zipfile.ZipFile(path, "w") as z:
        z.writestr(
            "experiment.xenium",
            json.dumps(
                dict(
                    num_cells=3,
                    analysis_sw_version="xenium-3.0.0.15",
                    pixel_size=0.5,
                    images={"morphology_focus_filepath": FOCUS.format(0)},
                )
            ),
        )
        z.writestr("cells.zarr.zip", segmentation())
        z.writestr("transcripts.zarr.zip", transcripts(wrong_grid=wrong_grid))
        z.writestr("cell_feature_matrix.h5", matrix(count))
        for i in range(len(CHANNELS)):
            z.writestr(FOCUS.format(i), plane(i, scale))
    return path


@pytest.fixture
def field(tmp_path):
    return section(bundle(tmp_path), center=A)


def proposal(field):
    p = pixels(field["mask"])
    p[99, 111] = p[95, 100] = 1
    p[105, 98] = 0
    return dict(target=A, feature="a", focus_channel="18S", allow_transfer=True, mask=encode(p))


def test_crop_reproduces_source_and_proposal_tallies(field):
    assert (field["x"], field["y"]) == (X, Y)
    for i, name in enumerate(CHANNELS):
        plane = np.frombuffer(base64.urlsafe_b64decode(field["stains"][name]), "<u2").reshape(
            208, 208
        )
        expected = np.arange(260 * 320, dtype="u2").reshape(260, 320)[Y : Y + 208, X : X + 208] + i
        expected[0, 0] = 65535
        assert np.array_equal(plane, expected)
        assert field["stains"][name].startswith("_")
    assert [c["complete"] for c in field["cells"]] == [True, True, False]
    assert field["cells"][0]["counts"] == [[0, 1], [1, 1]]
    assert "counts" not in field["cells"][2]
    assert [r[2] for r in field["molecules"]] == [0, 1, 1, -1, 0]
    copy = deepcopy(field)
    result = compare(field, proposal(field))
    assert field == copy
    assert result["changed_pixels"] == 3
    assert result["before"] == dict(assigned=3, unassigned=1, genes=2, other=1, below_q20=1)
    assert result["after"] == dict(assigned=3, unassigned=1, genes=3, other=0, below_q20=1)
    assert [(r["before"], r["after"]) for r in result["changes"]] == [
        (B, A),
        (B, A),
        (None, A),
        (A, None),
    ]
    assert [r["transcript"] for r in result["changes"]] == [str(2**63 + i) for i in range(1, 5)]
    assert result["cells"][0]["features"] == [
        dict(feature="a", before=1, after=3),
        dict(feature="p", before=1, after=0),
    ]
    assert result["cells"][1]["after"] == dict(area_px=139, genes=0, other=0)
    p = pixels(field["mask"])
    p[95, 99] = 1
    assert not compare(field, dict(proposal(field), mask=encode(p)))["changes"]


@pytest.mark.parametrize(
    ("index", "label", "message"),
    [
        ((80, 80), 1, "island"),
        ((100, 101), 0, "hole"),
        ((slice(96, 110), 101), 0, "splits"),
        ((0, 3), 1, "inside"),
        ((2, 84), 1, "partial"),
        ((100, 115), 0, "Only add"),
        ((96, 98), 5, "mask"),
        ((slice(96, 110), slice(98, 111)), 0, "Keep part"),
        ((96, 98), 1, "Change a boundary"),
    ],
)
def test_rejects_impossible_or_unrelated_strokes(field, index, label, message):
    p = pixels(field["mask"])
    p[index] = label
    with pytest.raises(BundleError, match=message):
        compare(field, dict(proposal(field), mask=encode(p)))


def test_focus_is_bound_to_the_saved_review_but_does_not_change_counts(field):
    edit = proposal(field)
    assert compare(field, edit) == compare(field, dict(edit, focus_channel="DAPI"))
    with pytest.raises(BundleError, match="damaged or unsupported"):
        compare(field, dict(edit, focus_channel="unavailable plane"))
    doc = document(field, edit, "")
    doc["edit"]["focus_channel"] = "DAPI"
    with pytest.raises(BundleError):
        replay(doc)


def test_no_silent_transfer_or_clipped_edits(field):
    with pytest.raises(BundleError, match="Enable transfers"):
        compare(field, dict(proposal(field), allow_transfer=False))
    p = pixels(field["mask"])
    p[3, 81] = 0
    with pytest.raises(BundleError, match="partial"):
        compare(field, dict(proposal(field), mask=encode(p), target=EDGE))


@pytest.mark.parametrize(
    ("kwargs", "message"), [({"scale": 1}, "calibration"), ({"count": 2}, "Q20")]
)
def test_original_must_match_source(tmp_path, kwargs, message):
    with pytest.raises(BundleError, match=message):
        section(bundle(tmp_path, **kwargs), center=A)


def test_save_reopen_without_source_and_exact_relink(tmp_path):
    path = bundle(tmp_path)
    source = path.read_bytes()
    overview = section(path)
    assert overview["centers"][0] == [A, 160, 130]
    preview = overview["overview"]
    assert (preview["width"], preview["height"], preview["factor"]) == (320, 260, 1)
    assert len(base64.urlsafe_b64decode(preview["data"])) == 320 * 260
    assert overview["sha256"] == hashlib.sha256(source).hexdigest()
    request = dict(path=str(path), sha256=overview["sha256"], center=A)
    read, save = "research_xenium_field", "research_xenium_save"
    f = dispatch_research(read, dict(request, action="field"))
    request["field_sha256"] = f.pop("field_sha256")
    request["edit"] = proposal(f)
    p = dispatch_research(read, dict(request, action="compare"))
    target = tmp_path / "brain.json"
    args = dict(
        request,
        action="save",
        note="review sample",
        destination=str(target),
        result_sha256=p["result_sha256"],
    )
    with pytest.raises(ValueError, match="matching"):
        dispatch_research(read, args)
    with pytest.raises(ValueError, match="comparison changed"):
        dispatch_research(save, dict(args, result_sha256="d" * 64))
    with pytest.raises(ValueError, match="field changed"):
        dispatch_research(save, dict(args, field_sha256="e" * 64))
    study = tmp_path / "Test.loci-study"
    study.mkdir()
    with pytest.raises(ValueError, match="outside"):
        dispatch_research(save, dict(args, destination=str(study / "bad.json")))
    assert not target.exists()
    receipt = dispatch_research(save, args)
    assert path.read_bytes() == source
    assert receipt["sha256"] == hashlib.sha256(target.read_bytes()).hexdigest()
    with pytest.raises(ValueError, match="already exists"):
        dispatch_research(save, args)
    moved = path.rename(tmp_path / "moved.zip")
    opened = inspect(target)
    assert opened["document"]["result"] == p["result"]
    assert opened["document"]["note"] == "review sample"
    assert str(path) not in target.read_text()
    request.pop("edit")
    verify = dict(request, action="verify", path=str(moved))
    assert dispatch_research(read, verify) == {"field_sha256": digest(f)}
    moved.write_bytes(source + b"!")
    with pytest.raises(ValueError, match="source changed"):
        dispatch_research(read, verify)
    with pytest.raises(ValueError, match="source changed"):
        dispatch_research(
            save, dict(args, path=str(moved), destination=str(tmp_path / "other.json"))
        )
    assert not (tmp_path / "other.json").exists()
    target.write_text(target.read_text().replace("review sample", "replaced"))
    with pytest.raises(BundleError, match="intact"):
        inspect(target)


def test_replay_recomputes_membership_and_result_even_after_rehash(field):
    doc = document(field, proposal(field), "")
    for path, value in [
        (["result", "changes", 0, "after"], None),
        (["result", "before", "assigned"], False),
        (["source", "molecules", 0, 2], -1),
        (["source", "molecules", 0, 0], field["molecules"][1][0]),
        (["source", "cells", 2, "complete"], True),
        (["source", "center"], B),
        (["source", "cells", 0, "counts"], []),
        (["source", "stains", "18S"], ""),
        (["source", "pixels_per_um"], 2.1),
        (["source", "molecules", 0, 6], 19.5),
        (["created_at"], "2020-01-01"),
    ]:
        changed = deepcopy(doc)
        node = changed
        for k in path[:-1]:
            node = node[k]
        node[path[-1]] = value
        changed["source_field_sha256"] = digest(changed["source"])
        del changed["content_sha256"]
        with pytest.raises(ValueError):
            replay(dict(changed, content_sha256=digest(changed)))


def test_zip64_bounds_and_ambiguous_grid(tmp_path, monkeypatch):
    with monkeypatch.context() as m:
        m.setattr(zipfile, "ZIP64_LIMIT", 1024)
        source = bundle(tmp_path)
    assert section(source, center=A)["center"] == A
    with pytest.raises(BundleError):
        section(bundle(tmp_path, wrong_grid=True), center=A)


def test_terminal_summary_compares_counts_without_raw_data(field, tmp_path, capsys):
    saved = tmp_path / "case.json"
    saved.write_text(json.dumps(document(field, proposal(field), "private note")))
    raw = str(tmp_path / "example.zip")

    def run(source, *args):
        assert main(["--json", "molecular", str(source), *args]) == 0
        out = capsys.readouterr().out
        assert str(tmp_path) not in out and "mask" not in out and "private note" not in out
        return json.loads(out)

    assert run(raw, "--center", A, "--feature", "z")["rows"] == [
        dict(id=A, count=0),
        dict(id=B, count=0),
    ]
    summary = run(saved)
    assert summary["original_verified"] is False
    assert summary["focus_channel"] == "18S"
    assert "changes" not in summary and summary["changed_detections"] == 4
    assert run(saved, "--search", "probe")["matches"] == [dict(id="p", label="Probe")]
    selected = run(saved, "--feature", "a", "--id", B, "--verify-source", raw, "--changes")
    assert selected["original_verified"] is True
    assert selected["rows"] == [dict(id=B, count=1, proposed=0)]
    assert selected["changes"][0]["xyz_um"] == [83.5, 62.5, 1.0]
    assert main(["--plain", "molecular", str(saved), "--feature", "p", "--changes"]) == 0
    text = capsys.readouterr().out
    assert "Recomputed" in text and "Proposed" in text and "Control" in text
    for opts in (
        ["--feature", "a", "--id", EDGE],
        ["--sha256", "0" * 64],
        ["--center", A],
        ["--verify-source", str(saved)],
    ):
        assert main(["--json", "molecular", str(saved), *opts]) == 1
        assert "error" in json.loads(capsys.readouterr().err)


def test_study_comparison_roundtrip_without_original(tmp_path):
    from loci_engine.boundary_study import KIND
    from loci_engine.research_interchange import export_project, import_project
    from loci_engine.research_project import ResearchProject
    from loci_engine.workbench import Workbench

    project = ResearchProject.create(tmp_path / "Study.loci-study", "Cortex")
    path = bundle(tmp_path)
    source = dict(path=str(path), sha256=hashlib.sha256(path.read_bytes()).hexdigest(), center=A)
    f = dispatch_research("research_xenium_field", dict(source, action="field"))
    # A leading 0xff in a stain must never become an apparent POSIX path.
    args = dict(source, edit=proposal(f), field_sha256=f["field_sha256"])
    r = dispatch_research("research_xenium_field", dict(args, action="compare"))
    params = dict(
        args,
        action="save",
        note="Review",
        project=str(project.root),
        result_sha256=r["result_sha256"],
    )
    with pytest.raises(ValueError, match="intended"):
        dispatch_research("research_boundary_save", dict(params, destination="0" * 32))
    receipt = dispatch_research(
        "research_boundary_save", dict(params, destination=project.meta["project_id"])
    )
    path.unlink()
    assert not project.list_sources()
    catalog = dispatch_research("research_boundary_list", dict(project=str(project.root)))
    assert catalog == dict(
        project_id=project.meta["project_id"],
        title="Cortex",
        items=[
            dict(
                content_sha256=receipt["content_sha256"], created_at=receipt["created_at"], target=A
            )
        ],
    )
    wb = Workbench(project)
    try:
        assert "molecules" not in json.dumps(wb.snapshot())
        assert wb.snapshot()["project"]["counts"]["boundary_comparisons"] == 1
        navigation = wb.navigation_snapshot()
        assert navigation["project"]["counts"]["boundary_comparisons"] == 1
        assert "molecules" not in json.dumps(navigation)
    finally:
        wb.close()
    archive = tmp_path / "out.loci-project"
    for include in [False, 1, "yes"]:
        with pytest.raises(ValueError, match="include-boundary-fields"):
            export_project(project, archive, include_boundary_fields=include)
        assert not archive.exists()
    manifest = export_project(project, archive, include_boundary_fields=True)
    assert manifest["boundary_fields_included"] is True
    undeclared = tmp_path / "undeclared.zip"
    with zipfile.ZipFile(archive) as src, zipfile.ZipFile(undeclared, "w") as dst:
        for item in src.infolist():
            raw = src.read(item)
            if item.filename == "manifest.json":
                declaration = json.loads(raw)
                del declaration["boundary_fields_included"]
                raw = json.dumps(declaration, separators=(",", ":"), sort_keys=True).encode()
            dst.writestr(item, raw)
    target = tmp_path / "undeclared-study"
    with pytest.raises(ValueError, match="field declaration"):
        import_project(
            undeclared,
            target,
            expected_archive_sha256=hashlib.sha256(undeclared.read_bytes()).hexdigest(),
        )
    assert not target.exists()
    recovered = import_project(
        archive, tmp_path / "restored", expected_archive_sha256=manifest["archive_sha256"]
    )
    reopened = ResearchProject(recovered.root)
    assert reopened.documents(KIND) == project.documents(KIND)
    req = dict(
        project=str(reopened.root),
        project_id=reopened.meta["project_id"],
        content_sha256=receipt["content_sha256"],
    )
    record = dispatch_research("research_boundary_get", req)
    assert record["document"]["result"] == r["result"]
    assert record["document"]["edit"] == args["edit"]
    assert record["sha256"] == receipt["sha256"]
    dst = tmp_path / "Recovered.json"
    assert dispatch_research("research_boundary_export", dict(req, destination=str(dst))) == receipt
    assert inspect(dst) == record
    with pytest.raises(ValueError, match="exists"):
        dispatch_research("research_boundary_export", dict(req, destination=str(dst)))
    with pytest.raises(ValueError):
        dispatch_research("research_boundary_get", dict(req, content_sha256="5" * 64))
    with pytest.raises(ValueError, match="immutable"):
        reopened.put_document(
            KIND, req["content_sha256"][:32], record["document"], expected_revision=1
        )
    with reopened.connection() as db:
        db.execute(
            "UPDATE documents SET record=json_set(record,'$.data.result.before.assigned',27) "
            "WHERE kind=?",
            (KIND,),
        )
    with pytest.raises(ValueError, match="inconsistent"):
        ResearchProject(reopened.root)
    with pytest.raises(ValueError, match="inconsistent"):
        export_project(reopened, tmp_path / "bad.loci-project", include_boundary_fields=True)
    assert not (tmp_path / "bad.loci-project").exists()


def test_expiring_field_only_stdio_and_revocation(field, tmp_path):
    import asyncio
    from datetime import UTC, datetime, timedelta

    from mcp.client.session import ClientSession
    from mcp.client.stdio import StdioServerParameters, stdio_client

    from loci_engine.agent_policy import load_policy
    from loci_engine.agent_sessions import control_agent_session
    from loci_engine.boundary_study import retain
    from loci_engine.research_agent_setup import create_agent_access
    from loci_engine.research_mcp import PolicyAgent
    from loci_engine.research_project import ResearchProject
    from loci_engine.workbench import Workbench

    project = ResearchProject.create(tmp_path / "Molecular", "Study")
    wb = Workbench(project)
    doc = document(field, proposal(field), "private observation")
    retain(project, doc, lambda: None)
    pin = doc["content_sha256"]
    path = tmp_path / "bundle"
    policy_request = dict(
        preset="boundary-counts-only",
        client="other",
        boundary_sha256=pin,
        expires_at=(datetime.now(UTC) + timedelta(hours=1)).isoformat(),
        limits=dict(cpu_seconds=60, memory_bytes=4 * 1024**3, concurrency=1),
    )
    for change in [
        dict(boundary_sha256=pin[:32]),
        dict(boundary_sha256=pin[:32] + "0" * 32),
        dict(expires_at=None),
        dict(expires_at="2021-01-01T00:00:00Z"),
        dict(allow_export=True),
        dict(saved_table_sha256=pin),
        dict(actions=["study_results"]),
        dict(client="codex"),
    ]:
        with pytest.raises((ValueError, PermissionError)):
            create_agent_access(wb, policy_request | change, path)
        assert not path.exists()
    receipt = create_agent_access(wb, policy_request, path)
    assert receipt["schema"] == "loci.agent-policy/v11" and receipt["boundary_sha256"] == pin
    assert receipt["disclosures"] == ["measurements"]
    policy_path = path / receipt["policy_filename"]
    policy = load_policy(policy_path)
    assert policy.boundary_only and not policy.table_only and not policy.sources
    control = dict(policy_sha256=receipt["policy_sha256"])
    args = dict(operation="boundary_counts_get", request=dict(comparison_id=pin[:32]))
    with pytest.raises(PermissionError):
        PolicyAgent(policy).inspect_action(**args)
    with pytest.raises(ValueError, match="read-only"):
        control_agent_session(
            wb, dict(**control, action="set_permission_mode", permission_mode="full_access")
        )
    config = json.loads((path / "mcp-config.json").read_text())["mcpServers"]["loci-research"]

    async def exercise():
        async with (
            stdio_client(StdioServerParameters(**config)) as streams,
            ClientSession(*streams) as session,
        ):
            await session.initialize()
            assert {t.name for t in (await session.list_tools()).tools} == {
                "catalog",
                "validate_action",
                "inspect_action",
            }
            assert not (await session.list_resources()).resources
            meta = (await session.call_tool("catalog", {})).structured_content
            assert meta["operation"] == "boundary_counts_get"
            assert meta["policy"]["boundary_sha256"] == pin
            for key in ["validate_action", "inspect_action"]:
                for invalid in (
                    args | {"request": {}},
                    args | {"request": {"comparison_id": "0" * 32}},
                    args | {"request": args["request"] | {"include_notes": True}},
                    args | {"operation": "experiment_observations_get"},
                    args | {"extra": 1},
                ):
                    denied = await session.call_tool(key, invalid)
                    assert denied.is_error and denied.structured_content is None
            valid = await session.call_tool("validate_action", args)
            assert not valid.is_error, valid.content
            assert (
                valid.structured_content["authorized"] and "before" not in valid.structured_content
            )
            read = await session.call_tool("inspect_action", args)
            assert not read.is_error, read.content
            out = read.structured_content
            assert out == dict(
                content_sha256=pin,
                minimum_quality=20,
                scope="Saved field including visible parts of edge cells. "
                "Original section not checked.",
                before=dict(assigned=3, unassigned=1, genes=2, other=1),
                after=dict(assigned=3, unassigned=1, genes=3, other=0),
                transferred=1,
                newly_assigned=1,
                newly_unassigned=1,
            )
            assert all(
                v not in str(read.content) for v in (A, B, doc["note"], str(tmp_path), "molecules")
            )
            for action in ["pause_session", "resume_session", "revoke_policy"]:
                control_agent_session(wb, dict(**control, action=action))
                checked = await session.call_tool("inspect_action", args)
                if action == "resume_session":
                    assert checked.structured_content == out
                else:
                    assert checked.is_error and checked.structured_content is None

    try:
        asyncio.run(exercise())
    finally:
        wb.close()


@pytest.mark.parametrize("outcome", ["pause", "expire", "registration"])
def test_no_field_disclosure_after_authority_change(field, tmp_path, monkeypatch, outcome):
    import asyncio
    from datetime import UTC, datetime, timedelta
    from types import SimpleNamespace

    from loci_engine import agent_policy, agent_sessions, research_agent_setup, research_mcp
    from loci_engine.boundary_study import retain
    from loci_engine.research_project import ResearchProject
    from loci_engine.workbench import Workbench

    project = ResearchProject.create(tmp_path / "Molecular", "Study")
    wb = Workbench(project)
    doc = document(field, proposal(field), "private observation")
    retain(project, doc, lambda: None)
    pin = doc["content_sha256"]
    path = tmp_path / "bundle"
    request = dict(
        preset="boundary-counts-only",
        client="other",
        boundary_sha256=pin,
        expires_at=(datetime.now(UTC) + timedelta(hours=1)).isoformat(),
        limits=dict(cpu_seconds=60, memory_bytes=4 * 1024**3, concurrency=1),
    )
    try:
        if outcome == "registration":
            long_path = tmp_path / ("x" * 129)
            with pytest.raises(ValueError, match="Bundle name"):
                research_agent_setup.create_agent_access(wb, request, long_path)
            assert not long_path.exists()
            rejected = []

            def fail_registration(project, policy, **kwargs):
                rejected.append(policy)
                raise OSError("registration failed")

            monkeypatch.setattr(research_agent_setup, "register_policy", fail_registration)
            with pytest.raises(OSError, match="registration"):
                research_agent_setup.create_agent_access(wb, request, path)
            assert not (path / "agent-policy.json").exists()
            with pytest.raises(PermissionError, match="saved comparison"):
                agent_sessions.ensure_policy_registered(project, rejected[0])
            return

        receipt = research_agent_setup.create_agent_access(wb, request, path)
        middleware = research_mcp.build_server(path / "agent-policy.json").middleware[-1]
        arguments = dict(operation="boundary_counts_get", request=dict(comparison_id=pin[:32]))
        observed = []

        def change_during_audit(agent, *args, **kwargs):
            if outcome == "pause":
                agent_sessions.control_agent_session(
                    wb, dict(action="pause_session", policy_sha256=receipt["policy_sha256"])
                )
            else:

                class Later(datetime):
                    @classmethod
                    def now(cls, tz=None):
                        return datetime.now(tz) + timedelta(hours=2)

                monkeypatch.setattr(agent_policy, "datetime", Later)
            observed.append(agent.session_id)

        monkeypatch.setattr(research_mcp, "record_agent_activity", change_during_audit)

        async def respond(context):
            return {
                "content": [{"type": "text", "text": "sensitive 123"}],
                "structuredContent": {"assigned": 123},
                "_meta": {"pin": pin},
            }

        async def exercise():
            await middleware(
                SimpleNamespace(method="initialize", params={}, request_id=None), respond
            )
            return await middleware(
                SimpleNamespace(
                    method="tools/call",
                    request_id=2,
                    params=dict(name="inspect_action", arguments=arguments),
                ),
                respond,
            )

        response = asyncio.run(exercise())
        assert observed and observed[0] and response["isError"]
        assert set(response) == {"isError", "content"}
        assert "sensitive" not in str(response) and "123" not in str(response)
    finally:
        wb.close()
