"""A saved instrument view is an expiring read grant, including in an image-free study."""

from __future__ import annotations

import asyncio
import hashlib
import json
from datetime import UTC, datetime, timedelta

import pytest
from mcp.client.session import ClientSession
from mcp.client.stdio import StdioServerParameters, stdio_client
from test_instrument_runs import TRACE1, TRACE2, VIEW

from loci_engine import agent_policy, agent_sessions, research_agent_setup
from loci_engine import instrument_runs as runs
from loci_engine.research_mcp import PolicyAgent
from loci_engine.research_project import ResearchProject
from loci_engine.workbench import Workbench

ACTION = "instrument_comparison_get"


@pytest.fixture
def study(tmp_path):
    project = ResearchProject.create(tmp_path / "Study", "Private title")
    wb = Workbench(project)
    path = tmp_path / "Personal label.tsv"
    hidden = TRACE2.replace("12:32:18", "09:22:01").replace("230\t9", "230\t73.8151")
    path.write_text((TRACE1 + "\n" + TRACE2 + "\n" + hidden).replace("Same", "Canary name"))
    data = runs.inspect([str(path)])
    saved = runs.keep(project, data, VIEW)
    pin = {k: saved[k] for k in ("sha256", "revision", "view_sha256")}
    request = dict(
        preset="instrument-view-only",
        client="other",
        instrument_view=pin,
        expires_at=(datetime.now(UTC) + timedelta(minutes=55)).isoformat(),
        limits=dict(cpu_seconds=60, memory_bytes=4 * 1024**3, concurrency=1),
    )
    try:
        yield wb, path, request, tmp_path / "Access"
    finally:
        wb.close()


def test_selection_required_before_setup(study, monkeypatch):
    wb, source, request, target = study
    pin = request["instrument_view"]
    for change in (
        {"instrument_view": pin | {"revision": True}},
        {"instrument_view": pin | {"sha256": "b" * 64}},
        {"instrument_view": pin | {"view_sha256": "1" * 64}},
        {"instrument_view": pin | {"revision": 2}},
        {"instrument_view": pin | {"reading": 1}},
        {"expires_at": None},
        {"expires_at": "2020-01-01T00:00:00Z"},
        {"expires_at": (datetime.now(UTC) + timedelta(days=1)).isoformat()},
        {"client": "codex"},
        {"saved_table_sha256": pin["sha256"]},
        {"operations": ["analysis_context"]},
        {"allow_export": True},
    ):
        with pytest.raises((ValueError, PermissionError)):
            research_agent_setup.create_agent_access(wb, request | change, target)
        assert not target.exists()
    initial = source.read_bytes()
    source.write_bytes(initial.replace(b"0.052", b"0.051"))
    with pytest.raises((ValueError, PermissionError)):
        research_agent_setup.create_agent_access(wb, request, target)
    assert not target.exists()
    source.write_bytes(initial)
    attempted = []

    def fail(project, policy, **kwargs):
        attempted.append(policy)
        raise OSError("registration failed")

    monkeypatch.setattr(research_agent_setup, "register_policy", fail)
    with pytest.raises(OSError, match="registration"):
        research_agent_setup.create_agent_access(wb, request, target)
    assert not (target / "agent-policy.json").exists()
    with pytest.raises(PermissionError):
        agent_sessions.ensure_policy_registered(wb.project, attempted[0])


def test_generated_toolset_and_live_selection(study):
    wb, source, request, target = study
    pin = request["instrument_view"]
    receipt = research_agent_setup.create_agent_access(wb, request, target)
    assert receipt["schema"] == "loci.agent-policy/v12" and receipt["instrument_view"] == pin
    assert receipt["disclosures"] == ["measurements"]
    policy = agent_policy.load_policy(target / "agent-policy.json")
    assert policy.instrument_only and not policy.sources and not policy.export_root
    control = dict(policy_sha256=receipt["policy_sha256"])
    args = dict(operation=ACTION, request={**pin, "offset": 0, "limit": 5})
    with pytest.raises(PermissionError):
        PolicyAgent(policy).inspect_action(**args)
    with pytest.raises(ValueError, match="read-only"):
        agent_sessions.control_agent_session(
            wb, dict(**control, action="set_permission_mode", permission_mode="full_access")
        )
    config = json.loads((target / "mcp-config.json").read_text())["mcpServers"]["loci-research"]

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
            assert meta["operation"] == ACTION
            assert meta["policy"]["instrument_view"] == pin
            assert meta["policy"]["sha256"] == policy.content_sha256
            for key in ("validate_action", "inspect_action"):
                for invalid in (
                    {},
                    pin | {"view_sha256": "b" * 64},
                    pin | {"revision": True},
                    pin | {"limit": 0},
                    pin | {"offset": -1},
                    pin | {"limit": 101},
                    pin | {"reading": 2},
                    pin | {"reference_group": "2"},
                    pin | {"difference": True},
                    pin | {"sha256": "c" * 64},
                    pin | {"offset": 1.5},
                    pin | {"offset": True},
                    pin | {"source": str(source)},
                ):
                    denied = await session.call_tool(key, dict(operation=ACTION, request=invalid))
                    assert denied.is_error and not denied.structured_content
                    assert "Personal label" not in str(denied.content)
                assert (
                    await session.call_tool(key, dict(operation="boundary_counts_get", request={}))
                ).is_error
            checked = await session.call_tool("validate_action", args)
            assert checked.structured_content["authorized"] is True
            assert "0.052" not in str(checked.content) and "Canary" not in str(checked.content)
            page = await session.call_tool("inspect_action", args)
            assert not page.is_error
            out = page.structured_content
            assert out["instrument_view"] == pin
            assert set(out["measurements"]) == {
                "schema",
                "reader",
                "selection",
                "series",
                "instrument",
                "paging",
            }
            assert hashlib.sha256(source.read_bytes()).hexdigest() not in json.dumps(out)
            assert "members" not in str(page.content)
            assert "file_labels" not in str(page.content)
            assert "0.052" in str(out) and "0.019" in str(out) and "2.673" in str(out)
            for token in (
                "Canary",
                "Private title",
                "Personal label",
                "73.8151",
                "12:31:04",
                str(source.parent),
            ):
                assert token not in str(page.content) and token not in str(meta)
            for action in ("pause_session", "resume_session"):
                agent_sessions.control_agent_session(wb, dict(**control, action=action))
                result = await session.call_tool("inspect_action", args)
                if action == "resume_session":
                    assert result.structured_content == out
                else:
                    assert result.is_error and result.structured_content is None
            original = source.read_bytes()
            source.write_bytes(original.replace(b"73.8151", b"72.8151"))
            for key in ("validate_action", "inspect_action"):
                result = await session.call_tool(key, args)
                assert result.is_error and not result.structured_content
                assert "Personal label" not in str(result.content)
            source.write_bytes(original)
            assert (await session.call_tool("inspect_action", args)).structured_content == out
            newer = runs.save_view(wb.project, pin["sha256"], pin["revision"], runs.initial_view())
            runs.save_view(wb.project, pin["sha256"], newer["revision"], VIEW)
            for key in ("validate_action", "inspect_action"):
                assert (await session.call_tool(key, args)).is_error
            agent_sessions.control_agent_session(wb, dict(**control, action="revoke_policy"))
            assert (await session.call_tool("inspect_action", args)).is_error

    asyncio.run(exercise())


def test_policy_requires_the_original_bundle_and_study_record(study):
    wb, _, request, target = study
    receipt = research_agent_setup.create_agent_access(wb, request, target)
    path = target / "agent-policy.json"
    copied = target / "a-copy.json"
    copied.write_bytes(path.read_bytes())
    copied.chmod(0o600)
    clone = agent_policy.load_policy(copied)
    with pytest.raises(PermissionError):
        agent_sessions.start_session(wb.project, clone)
    policy = agent_policy.load_policy(path)
    key = agent_sessions._policy_key(receipt["policy_sha256"])
    record = agent_sessions.ensure_policy_registered(wb.project, policy)
    with wb.project.connection() as connection:
        connection.execute(
            "UPDATE metadata SET value=? WHERE key=?",
            (
                json.dumps(
                    record | {"instrument_view": record["instrument_view"] | {"revision": True}}
                ),
                key,
            ),
        )
    with pytest.raises(PermissionError):
        agent_sessions.start_session(wb.project, policy)


def _group_study(study):
    from test_gen5_reader import _build_synthetic_gen5

    wb, source, request, target = study
    path = source.with_name("Private plate.txt")
    path.write_bytes(
        _build_synthetic_gen5(
            frame_times=[0, 150, 450],
            reading_overrides={
                (0, "A1"): "0.052",
                (1, "A1"): "0.135",
                (1, "A2"): "0.144",
                (1, "A3"): "0.143",
                (1, "A4"): "0.14",
                (1, "A5"): "0.1400",
                (1, "B1"): "87.1234",
                (2, "A1"): "85.4321",
            },
        )
    )
    view = dict(
        runs.initial_view(),
        reading=12,
        compare=13,
        window=[1, 2],
        groups={"1": {"wells": [0, 1, 2], "omit": [2]}, "2": {"wells": [3, 4], "omit": []}},
        reference_group="2",
    )
    data = runs.inspect([str(path)])
    saved = runs.keep(wb.project, data, view)
    pin = {k: saved[k] for k in request["instrument_view"]} | {"scope": "plate-groups"}
    return wb, path, dict(request, preset="plate-groups-only", instrument_view=pin), target


def test_plate_group_consent_cannot_be_inferred_from_an_existing_grant(study):
    from loci_engine.research_rpc import dispatch_research

    wb, _, old, target = study
    _, _, request, _ = _group_study(study)
    pin = request["instrument_view"]
    plain = {k: v for k, v in pin.items() if k != "scope"}
    for forged in (
        dict(old, instrument_view=pin),
        dict(request, instrument_view=plain),
        dict(request, instrument_view=old["instrument_view"] | {"scope": "plate-groups"}),
        dict(request, instrument_view=pin | {"scope": "instrument-view"}),
        dict(request, expires_at=(datetime.now(UTC) + timedelta(minutes=61)).isoformat()),
    ):
        with pytest.raises((ValueError, PermissionError)):
            research_agent_setup.create_agent_access(wb, forged, target)
        assert not target.exists()
    params = dict(project=str(wb.project.root), destination=str(target))
    with pytest.raises(ValueError, match="Data Analysis"):
        dispatch_research(
            "research_agent_access", dict(**params, request=request, export_root=None)
        )
    scoped = dict(
        **params,
        instrument_view=pin,
        project_id=wb.project.meta["project_id"],
        expires_at=request["expires_at"],
    )
    with pytest.raises(ValueError):
        dispatch_research("research_share_instrument", scoped)
    assert not target.exists()
    receipt = dispatch_research("research_share_plate_groups", scoped)
    assert receipt["schema"] == "loci.agent-policy/v13"
    assert receipt["instrument_view"] == pin
    path = target / "agent-policy.json"
    policy = agent_policy.load_policy(path)
    assert policy.record_only and policy.instrument_only
    document = json.loads(path.read_text())
    for change in (
        {"schema": "loci.agent-policy/v12"},
        {"instrument_view": plain},
        {"delegation": dict(document["delegation"], result_scope="instrument-view")},
        {"actions": document["actions"] + ["model_run"]},
    ):
        with pytest.raises(ValueError):
            agent_policy._validated_document(document | change)
    (record,) = agent_sessions.agent_sessions_snapshot(wb.project)["policies"]
    assert record["instrument_selection"] == dict(reference_group="2", round=2, wells=5, omitted=1)
    assert not record["revoked"]
    with pytest.raises(ValueError, match="read-only"):
        agent_sessions.control_agent_session(
            wb,
            dict(
                policy_sha256=receipt["policy_sha256"],
                action="set_permission_mode",
                permission_mode="full_access",
            ),
        )


def test_one_saved_round_over_mcp_matches_cli_and_withholds_other_evidence(study, capsys):
    from loci_engine.cli import main

    wb, source, request, target = _group_study(study)
    pin = request["instrument_view"]
    receipt = research_agent_setup.create_agent_access(wb, request, target)
    assert receipt["disclosures"] == ["measurements"]
    config = json.loads((target / "mcp-config.json").read_text())["mcpServers"]["loci-research"]
    cli = [
        "instrument",
        "comparison",
        "--project",
        str(wb.project.root),
        "--run",
        pin["sha256"],
        "--revision",
        "1",
        "--expect-view",
        pin["view_sha256"],
    ]
    assert main(["--json", *cli]) == 0
    result = json.loads(capsys.readouterr().out)
    assert result["instrument_view"] == pin
    values = result["measurements"]
    assert values["difference"] == {"all": 1 / 1500, "kept": -0.0005}
    assert values["sampling_unit"] == "well" and values["biological_replicates"] is None
    assert values["elapsed_s"] == 150 and values["round"] == 2
    assert values["evidence"] == {"traces": "withheld", "spectrum": "not_linked"}
    assert [
        (w["well"], w["omitted"], w["raw"]) for g in values["groups"].values() for w in g["wells"]
    ] == [
        ("A1", False, "0.135"),
        ("A2", False, "0.144"),
        ("A3", True, "0.143"),
        ("A4", False, "0.14"),
        ("A5", False, "0.1400"),
    ]
    assert main(["--plain", *cli]) == 0
    plain = capsys.readouterr().out
    assert all(k in plain for k in ("0.1400", "A3", "150 s", "Group 1 minus Group 2"))
    assert main(["--json", *cli[:-1], "1" * 64]) == 1
    assert "0.1400" not in str(capsys.readouterr())

    async def exercise():
        async with (
            stdio_client(StdioServerParameters(**config)) as streams,
            ClientSession(*streams) as session,
        ):
            await session.initialize()
            catalog = (await session.call_tool("catalog", {})).structured_content
            assert catalog["policy"]["instrument_view"] == pin
            assert catalog["request_schema"]["properties"] == {
                k: {"const": v} for k, v in pin.items()
            }
            args = dict(operation=ACTION, request=pin)
            for method in ("validate_action", "inspect_action"):
                for change in (
                    {"offset": 0},
                    {"limit": 1},
                    {"scope": None},
                    {"revision": True},
                    {"seconds": 0},
                    {"groups": {}},
                    {"sequence": "A"},
                ):
                    denied = await session.call_tool(method, dict(args, request=pin | change))
                    assert denied.is_error and not denied.structured_content
            checked = await session.call_tool("validate_action", args)
            assert checked.structured_content["authorized"]
            assert "0.1400" not in str(checked.content)
            response = await session.call_tool("inspect_action", args)
            assert response.structured_content == result
            for value in (
                "87.1234",
                "85.4321",
                "0.052",
                "Private plate",
                "Private title",
                "B1",
                "B2",
                "reported",
                "grid",
                "series",
                str(source.parent),
            ):
                assert value not in str(response.content) and value not in str(catalog)
            data, view = runs.load(wb.project, pin["sha256"], 1)
            runs.save_view(wb.project, data.sha256, 1, dict(view, cursor=2))
            denied = await session.call_tool("inspect_action", args)
            assert denied.is_error and not denied.structured_content
            assert "0.1400" not in str(denied.content)

    asyncio.run(exercise())
    (record,) = agent_sessions.agent_sessions_snapshot(wb.project)["policies"]
    assert record["revoked"] and record["revoke_reason"] == "Saved instrument view changed"


def _assay_study(study):
    from test_kaleido_reader import _build_v2
    from test_plate_assay import layout

    wb, source, request, target = study
    path = source.with_name("Private assay.csv")
    values = ("0", "2", "12", "22", "32", "17", "12", "32", "11", "33", "", "Overflow")
    path.write_bytes(_build_v2(cell_fn=lambda r, c: "0.052" if r else values[c]))
    assay = layout()
    assay["wells"][6]["omit"] = True
    assay["wells"][11]["omit"] = True
    view = dict(
        runs.initial_view(),
        reading=12,
        groups={"1": {"wells": [12], "omit": []}, "2": {"wells": [13], "omit": []}},
        reference_group="2",
        assay=assay,
    )
    saved = runs.keep(wb.project, runs.inspect([str(path)]), view)
    pin = {k: saved[k] for k in request["instrument_view"]} | {"scope": "plate-assay"}
    return wb, path, dict(request, preset="plate-assay-only", instrument_view=pin), target


def test_assay_pages_follow_assignments_and_preserve_unavailable_results(tmp_path):
    from test_kaleido_reader import _build_v2
    from test_plate_assay import layout, named

    from loci_engine.instrument_observations import assay_page

    path = tmp_path / "Private plate.csv"
    path.write_bytes(_build_v2(nrows=16, ncols=24, cell_fn=lambda r, c: "0" if r else "1"))
    data = runs.inspect([str(path)])
    assay = layout()
    assay["wells"] = [named(i) for i in range(0, 48, 2)] + [named(383)]
    view = dict(runs.initial_view(), assay=assay)
    first = assay_page(data, view, limit=24)
    assert first["paging"]["next_offset"] == 24 and first["paging"]["total"] == 25
    assert first["fit_status"] == "unavailable" and first["fit"] is None
    assert first["blanks"] == 0 and first["blank_mean"] is None
    assert "problem" not in first and "Code 001" not in str(first)
    last = assay_page(data, view, offset=24)
    assert last["paging"]["next_offset"] is None
    (row,) = last["rows"]
    assert row["well"] == "P24" and row["value"] == 0 and row["status"] == "no fit"
    assert row["estimate"] is None and row["response"] is None
    assay["background"] = "none"
    assert assay_page(data, view, offset=24)["rows"][0]["response"] == 0
    with pytest.raises(ValueError):
        assay_page(data, view, offset=25)


def test_separate_assay_authority_for_the_same_saved_view(study):
    from loci_engine.research_action_registry import ACTION_NAMES
    from loci_engine.research_rpc import dispatch_research

    wb, _, request, target = _assay_study(study)
    pin = request["instrument_view"]
    plain = {k: v for k, v in pin.items() if k != "scope"}
    assert "plate_assay_get" not in ACTION_NAMES
    for change in (
        {"preset": "instrument-view-only"},
        {"preset": "plate-groups-only"},
        {"instrument_view": plain},
        {"instrument_view": pin | {"scope": "plate-groups"}},
        {"instrument_view": study[2]["instrument_view"] | {"scope": "plate-assay"}},
        {"expires_at": None},
        {"expires_at": (datetime.now(UTC) + timedelta(hours=2)).isoformat()},
        {"allow_export": True},
    ):
        with pytest.raises((ValueError, PermissionError)):
            research_agent_setup.create_agent_access(wb, request | change, target)
        assert not target.exists()
    params = dict(project=str(wb.project.root), destination=str(target))
    with pytest.raises(ValueError, match="Data Analysis"):
        dispatch_research(
            "research_agent_access", dict(**params, request=request, export_root=None)
        )
    scoped = dict(
        **params,
        instrument_view=pin,
        project_id=wb.project.meta["project_id"],
        expires_at=request["expires_at"],
    )
    for method in ("research_share_instrument", "research_share_plate_groups"):
        with pytest.raises(ValueError):
            dispatch_research(method, scoped)
    with pytest.raises(ValueError):
        dispatch_research("research_share_plate_assay", scoped | {"project_id": "c" * 32})
    assert not target.exists()
    receipt = dispatch_research("research_share_plate_assay", scoped)
    assert receipt["schema"] == "loci.agent-policy/v14"
    assert receipt["instrument_view"] == pin
    doc = json.loads((target / "agent-policy.json").read_text())
    assert doc["actions"] == ["plate_assay_get"] and doc["permission_mode"] == "inspect_only"
    for change in (
        {"schema": "loci.agent-policy/v13"},
        {"instrument_view": plain},
        {"actions": [ACTION]},
        {"actions": [ACTION, "plate_assay_get"]},
        {"operations": ["inspect_action", "validate_action", "submit_action"]},
        {"delegation": dict(doc["delegation"], result_scope="plate-groups")},
    ):
        with pytest.raises(ValueError):
            agent_policy._validated_document(doc | change)
    (policy,) = agent_sessions.agent_sessions_snapshot(wb.project)["policies"]
    assert policy["instrument_selection"] == dict(
        assay=True, wells=12, omitted=2, signal=1, background="mean", weighting="well", unit="ng/mL"
    )
    with pytest.raises(ValueError, match="read-only"):
        agent_sessions.control_agent_session(
            wb,
            dict(
                policy_sha256=receipt["policy_sha256"],
                action="set_permission_mode",
                permission_mode="full_access",
            ),
        )


def test_assay_transport_matches_cli_and_keeps_other_grants_separate(study, capsys):
    from loci_engine.cli import main

    wb, source, request, target = _assay_study(study)
    pin = request["instrument_view"]
    project = str(wb.project.root)
    cli = [
        "instrument",
        "assay-results",
        "--project",
        project,
        "--run",
        pin["sha256"],
        "--revision",
        "1",
        "--expect-view",
        pin["view_sha256"],
    ]
    assert main(["--plain", *cli, "--limit", "6"]) == 0
    plain = capsys.readouterr().out
    assert "A6" in plain and "1.5" in plain and "--offset 6" in plain and "Code 001" not in plain
    assert main(["--json", *cli[:-1], "9" * 64]) == 1
    assert "Code 001" not in str(capsys.readouterr())
    assert main(["--json", *cli, "--offset", "6", "--limit", "6"]) == 0
    last = json.loads(capsys.readouterr().out)
    assert (
        main(
            [
                "--json",
                "agent-access",
                "--project",
                project,
                "--destination",
                str(target),
                "--request",
                json.dumps(request),
            ]
        )
        == 0
    )
    receipt = json.loads(capsys.readouterr().out)
    control = dict(policy_sha256=receipt["policy_sha256"])
    guidance = (target / "README.txt").read_text()
    assert "plate_assay_get" in guidance and "paging.next_offset" in guidance
    assert "Code 001" not in guidance and ACTION not in guidance

    async def exercise(folder, current):
        config = json.loads((folder / "mcp-config.json").read_text())["mcpServers"]["loci-research"]
        async with (
            stdio_client(StdioServerParameters(**config)) as streams,
            ClientSession(*streams) as session,
        ):
            await session.initialize()
            tools = {t.name: t for t in (await session.list_tools()).tools}
            assert set(tools) == {"catalog", "validate_action", "inspect_action"}
            assert not (await session.list_resources()).resources
            catalog = (await session.call_tool("catalog", {})).structured_content
            args = dict(operation="plate_assay_get", request=pin)
            if current != pin:
                assert catalog["operation"] == ACTION and "plate_assay_get" not in str(tools)
                for bad in (args, dict(operation=ACTION, request=pin)):
                    assert (await session.call_tool("inspect_action", bad)).is_error
                original = await session.call_tool(
                    "inspect_action", dict(operation=ACTION, request=current)
                )
                assert not original.is_error
                assert "0.052" in str(original.content)
                assert not any(k in str(original.content) for k in ("assay", "ng/mL", "Code 001"))
                return
            assert catalog["operation"] == "plate_assay_get"
            assert catalog["policy"]["instrument_view"] == pin
            assert catalog["policy"]["sha256"] == receipt["policy_sha256"]
            assert "next_offset" in tools["inspect_action"].description
            assert catalog["request_schema"]["properties"]["limit"]["maximum"] == 24
            assert not catalog["request_schema"]["additionalProperties"]

            async def denied(arguments, method="inspect_action"):
                error = await session.call_tool(method, arguments)
                assert error.is_error and not error.structured_content
                assert "Private" not in str(error.content) and "Code 001" not in str(error.content)

            for method in ("validate_action", "inspect_action"):
                await denied(dict(operation=ACTION, request=pin), method)
                for extra in (
                    {"revision": True},
                    {"view_sha256": "d" * 64},
                    {"scope": "plate-groups"},
                    {"sha256": "c" * 64},
                    {"offset": -1},
                    {"offset": True},
                    {"offset": 12},
                    {"limit": 0},
                    {"limit": 25},
                    {"limit": 1.0},
                    {"signal": 1},
                    {"name": "Code 001"},
                    {"source": str(source)},
                    {"groups": {}},
                    {"assay": {}},
                ):
                    await denied(dict(args, request=pin | extra), method)
            checked = await session.call_tool("validate_action", args)
            assert checked.structured_content["authorized"] and "measurements" not in str(
                checked.content
            )
            pages = []
            for start in (0, 6):
                result = await session.call_tool(
                    "inspect_action", dict(args, request=pin | {"offset": start, "limit": 6})
                )
                assert not result.is_error and result.structured_content["instrument_view"] == pin
                (mirror,) = result.content
                assert (
                    "\n" not in mirror.text and json.loads(mirror.text) == result.structured_content
                )
                for token in (
                    "Code 001",
                    "Check",
                    "0.052",
                    "SYNTH",
                    str(source.parent),
                    "Private",
                    "specimens",
                    "groups",
                    "raw",
                    "alternate",
                    "problem",
                ):
                    assert token not in str(result.content) and token not in json.dumps(
                        result.structured_content
                    )
                pages.append(result.structured_content["measurements"])
            assert result.structured_content == last
            first, second = pages
            assert first["paging"]["next_offset"] == 6 and second["paging"]["next_offset"] is None
            assert first["omitted"] == 2 and first["paging"]["total"] == 12
            assert (
                first["fit"] == second["fit"] == dict(slope=10, intercept=1, low=1, high=3, rmse=0)
            )
            assert first["fit_status"] == "available" and first["blank_mean"] == 1
            assert first["level_unit"] == "ng/mL" and first["signal_unit"] is None
            rows = first["rows"] + second["rows"]
            assert [r["well"] for r in rows] == [f"A{i}" for i in range(1, 13)]
            assert (
                rows[0]["value"] == 0
                and rows[0]["state"] == "measured"
                and rows[0]["response"] == -1
            )
            assert rows[5]["residual"] == 0 and rows[5]["estimate"] == rows[5]["level"] == 1.5
            assert rows[6]["value"] == 12 and rows[6]["omitted"] and rows[6]["estimate"] is None
            assert rows[10]["state"] == "missing" and rows[10]["value"] is None
            assert (
                rows[11]["state"] == "overflow"
                and rows[11]["omitted"]
                and rows[11]["value"] is None
            )
            assert [r["status"] for r in rows[8:]] == [
                "below range",
                "above range",
                "missing",
                "excluded",
            ]
            sessions = agent_sessions.agent_sessions_snapshot(wb.project)["sessions"]
            live = next(s for s in sessions if s["policy_sha256"] == receipt["policy_sha256"])
            assert live["last_operation"] == "plate_assay_get"
            original = source.read_bytes()
            source.write_bytes(original.replace(b"0.052", b"0.051"))
            await denied(args)
            source.write_bytes(original)
            agent_sessions.control_agent_session(wb, dict(**control, action="pause_session"))
            await denied(args)
            agent_sessions.control_agent_session(wb, dict(**control, action="resume_session"))
            assert (await session.call_tool("inspect_action", args)).structured_content[
                "measurements"
            ]["rows"] == rows
            agent_sessions.control_agent_session(wb, dict(**control, action="revoke_policy"))
            await denied(args)

    for preset in ("instrument-view-only", "plate-groups-only"):
        current = {k: v for k, v in pin.items() if k != "scope"}
        if preset == "plate-groups-only":
            current["scope"] = "plate-groups"
        folder = target.with_name(preset)
        research_agent_setup.create_agent_access(
            wb, dict(request, preset=preset, instrument_view=current), folder
        )
        asyncio.run(exercise(folder, current))
    asyncio.run(exercise(target, pin))
    events = [
        event
        for event in agent_sessions.agent_sessions_snapshot(wb.project)["events"]
        if event.get("operation") == "plate_assay_get"
    ]
    assert any(e["summary"] == "Prepared saved plate assay page." for e in events)
    assert any(e["summary"] == "Withheld saved plate assay page." for e in events)
    assert "Code 001" not in str(events) and str(source) not in str(events)


@pytest.mark.parametrize("scope", ["wells", "groups", "assay"])
@pytest.mark.parametrize(
    "change",
    ["revoke", "pause", "expire", "unregister", "view", "file", "sdk", "raise", "audit", "missing"],
)
def test_late_change_or_worker_error_redacts_all_channels(study, monkeypatch, change, scope):
    from types import SimpleNamespace

    from loci_engine import research_mcp

    wb, source, request, target = (
        _assay_study(study)
        if scope == "assay"
        else _group_study(study)
        if scope == "groups"
        else study
    )
    action = "plate_assay_get" if scope == "assay" else ACTION
    pin = request["instrument_view"]
    receipt = research_agent_setup.create_agent_access(wb, request, target)
    sha = receipt["policy_sha256"]
    middleware = research_mcp.build_server(target / "agent-policy.json").middleware[-1]
    events = []

    def when_recording(agent, name, arguments, result, *, failed):
        events.append((agent.session_id, name, failed))
        if change == "audit":
            raise OSError("private audit failure")
        agent_sessions.record_agent_activity(agent, name, arguments, result, failed=failed)
        if failed:
            return
        if change in {"revoke", "pause"}:
            action = "revoke_policy" if change == "revoke" else "pause_session"
            agent_sessions.control_agent_session(wb, dict(policy_sha256=sha, action=action))
        elif change == "expire":

            class Later(datetime):
                @classmethod
                def now(cls, tz=None):
                    return datetime.now(tz) + timedelta(hours=2)

            monkeypatch.setattr(agent_policy, "datetime", Later)
        elif change == "unregister":
            with wb.project.connection() as connection:
                connection.execute(
                    "DELETE FROM metadata WHERE key=?", (agent_sessions._policy_key(sha),)
                )
        elif change == "view":
            runs.save_view(wb.project, pin["sha256"], pin["revision"], runs.initial_view())
        elif change == "file":
            source.write_bytes(source.read_bytes().replace(b"0.052", b"0.051"))

    monkeypatch.setattr(research_mcp, "record_agent_activity", when_recording)

    async def respond(context):
        if context.method == "initialize":
            return {}
        assert change != "missing"
        if change == "raise":
            raise RuntimeError(f"private {source}")
        return {
            "isError": change == "sdk",
            "content": [{"type": "text", "text": f"private {source}"}],
            "structuredContent": {"redacted": "private 0.052"},
            "_meta": {"reader": "private name"},
        }

    async def exercise():
        await middleware(SimpleNamespace(method="initialize", params={}, request_id=None), respond)
        return await middleware(
            SimpleNamespace(
                method="tools/call",
                request_id=2,
                params={
                    "name": "inspect_action",
                    "arguments": {"operation": action, "request": pin},
                },
            ),
            respond,
        )

    if change == "missing":
        source.unlink()
    response = asyncio.run(exercise())
    assert events and events[0][0]
    assert events[0][1:] == ("inspect_action", change in {"sdk", "raise", "missing"})
    if change != "audit":
        activity = [
            event
            for event in agent_sessions.agent_sessions_snapshot(wb.project)["events"]
            if event.get("operation") == action
        ]
        assert activity and activity[0]["kind"] == "operation_failed"
        assert "private" not in str(activity) and "0.052" not in str(activity)
    assert response["isError"] and set(response) == {"isError", "content"}
    assert "private" not in str(response) and str(source) not in str(response)


@pytest.mark.parametrize("direction_only", [False, True])
def test_group_only_edit_expires_a_two_well_grant(study, direction_only):
    from test_kaleido_reader import _build_v2

    from loci_engine.agent_instrument import read_page

    wb, source, request, target = study
    plate = source.with_name("Plate.csv")
    plate.write_bytes(_build_v2(cell_fn=lambda r, c: "974321" if (r, c) == (2, 2) else "7"))
    data = runs.inspect([str(plate)])
    view = dict(runs.initial_view(), compare=1, groups={"1": {"wells": [0, 1, 26], "omit": [26]}})
    if direction_only:
        view["groups"]["2"] = {"wells": [27], "omit": []}
        view["reference_group"] = "2"
    saved = runs.keep(wb.project, data, view)
    pin = request["instrument_view"] = {key: saved[key] for key in request["instrument_view"]}
    research_agent_setup.create_agent_access(wb, request, target)
    policy = agent_policy.load_policy(target / "agent-policy.json")
    result = read_page(policy, wb.project, {**pin, "offset": 0, "limit": 10})
    assert [row["well"] for row in result["measurements"]["series"]] == ["A1", "A2"]
    assert not any(
        k in json.dumps(result["measurements"])
        for k in (
            '"groups"',
            '"omit"',
            '"sample_sd"',
            '"reference_group"',
            '"difference"',
            "974321",
            '"C3"',
        )
    )
    changed = (
        dict(view, reference_group="1")
        if direction_only
        else {**view, "groups": {"1": {"wells": [0, 1, 26], "omit": []}}}
    )
    updated = runs.save_view(wb.project, data.sha256, 1, changed)
    assert updated["view_sha256"] != pin["view_sha256"]
    (ended,) = agent_sessions.agent_sessions_snapshot(wb.project)["policies"]
    assert ended["revoked"] and ended["revoke_reason"] == "Saved instrument view changed"
    with pytest.raises(ValueError, match="changed"):
        read_page(policy, wb.project, {**pin, "offset": 0, "limit": 10})


def test_saved_view_replacement_ends_operator_grant_without_source_io(study):
    wb, source, request, target = study
    receipt = research_agent_setup.create_agent_access(wb, request, target)
    assert receipt["expires_at"] == request["expires_at"]
    source.unlink()
    (active,) = agent_sessions.agent_sessions_snapshot(wb.project)["policies"]
    assert not active["revoked"]
    assert active["instrument_selection"] == dict(reading=0, compare=1, plate_size=None)
    assert active["instrument_view"] == request["instrument_view"]
    assert not any(key.startswith("private") for key in active)
    pin = active["instrument_view"]
    with wb.project.connection() as conn:
        conn.execute("DELETE FROM documents WHERE kind=? AND id=?", (runs.KIND, pin["sha256"][:32]))
    (ended,) = agent_sessions.agent_sessions_snapshot(wb.project)["policies"]
    assert ended["revoked"] and ended["revoke_reason"] == "Saved instrument view changed"


@pytest.mark.parametrize("change", ["source", "view"])
def test_change_between_verification_and_registration_cannot_issue_access(
    study, monkeypatch, change
):
    wb, source, request, target = study
    pin = request["instrument_view"]
    register = research_agent_setup.register_policy

    def register_after_change(project, policy, **kwargs):
        if change == "source":
            source.write_bytes(source.read_bytes().replace(b"0.052", b"0.051"))
        else:
            runs.save_view(project, pin["sha256"], pin["revision"], runs.initial_view())
        return register(project, policy, **kwargs)

    monkeypatch.setattr(research_agent_setup, "register_policy", register_after_change)
    with pytest.raises((ValueError, PermissionError)):
        research_agent_setup.create_agent_access(wb, request, target)
    assert not (target / "agent-policy.json").exists()
    assert not agent_sessions.agent_sessions_snapshot(wb.project)["policies"]


def test_scoped_rpc_and_cli_cannot_grant_an_unconfirmed_view(study, capsys):
    from loci_engine.cli import main
    from loci_engine.research_rpc import dispatch_research

    wb, _, request, target = study
    params = dict(project=str(wb.project.root), destination=str(target))
    pin = request["instrument_view"]
    scoped = params | dict(
        instrument_view=pin,
        project_id=wb.project.meta["project_id"],
        expires_at=request["expires_at"],
    )
    with pytest.raises(ValueError, match="Data Analysis"):
        dispatch_research(
            "research_agent_access", dict(**params, request=request, export_root=None)
        )
    for change in (
        {"project_id": "e" * 32},
        {"operations": ["open"]},
        {"instrument_view": pin | {"view_sha256": "6" * 64}},
    ):
        with pytest.raises((PermissionError, ValueError)):
            dispatch_research("research_share_instrument", scoped | change)
        assert not target.exists()
    base = [
        "--json",
        "agent-access",
        "--project",
        params["project"],
        "--destination",
        str(target),
        "--request",
    ]
    assert main([*base, json.dumps(request | {"instrument_view": pin | {"revision": 2}})]) == 1
    assert "error" in json.loads(capsys.readouterr().err)
    assert not target.exists()
    assert main([*base, json.dumps(request)]) == 0
    receipt = json.loads(capsys.readouterr().out)
    assert receipt["instrument_view"] == pin and receipt["permission_mode"] == "inspect_only"
    assert not (target / "plugin").exists()
    assert receipt["expires_at"] == request["expires_at"]
    assert (target / "README.txt").is_file()
    (visible,) = agent_sessions.agent_sessions_snapshot(wb.project)["policies"]
    assert visible["policy_sha256"] == receipt["policy_sha256"]
    agent_sessions.control_agent_session(
        wb, dict(policy_sha256=receipt["policy_sha256"], action="revoke_policy")
    )
    assert not (target / "agent-policy.json").exists()
