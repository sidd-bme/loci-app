"""Read the exact native Cells projection through a real generated stdio command."""

import asyncio
import csv
import io
import json
from dataclasses import replace

import pytest
from mcp.client.session import ClientSession
from mcp.client.stdio import StdioServerParameters, stdio_client
from test_experiment_intensity import CHANNEL
from test_experiment_intensity import study as study  # noqa: F401
from test_experiment_observations import CREATE, GET, LIST, creation, key
from test_indexed_observations import CHANNEL as INDEXED_CHANNEL
from test_indexed_observations import ROI
from test_indexed_observations import fields as fields  # noqa: F401
from test_research_agent_setup import access_request

from loci_engine.agent_policy import DISCLOSURES
from loci_engine.agent_sessions import control_agent_session
from loci_engine.research_agent_setup import create_agent_access
from loci_engine.workbench import Workbench


def test_exact_cells_stdio(study, tmp_path):
    project, add, _ = study

    def missing(provenance):
        del provenance["measurements"][3]["intensity"][CHANNEL]["mean"]

    first = add([0, -8, None, 9] + list(range(200)), mutator=missing)
    second = add([12])
    wb = Workbench(project)
    try:
        template = wb.execute("sample_sheet_template", {"version": 2})
        stream = io.StringIO(newline="")
        writer = csv.DictWriter(stream, template["columns"])
        writer.writeheader()
        for row in csv.DictReader(io.StringIO(template["csv_text"])):
            row["study"] = project.meta["title"]
            row["biological_unit_id"] = "private donor declaration"
            writer.writerow(row)
        pending = wb.execute("sample_sheet_preview", {"csv_text": stream.getvalue()})
        wb.execute("sample_sheet_apply", {"preview": pending})
        table = wb.execute(CREATE, creation([first, second]))
        assert "private donor declaration" not in json.dumps(project.documents("observation_table"))
        native = wb.execute(GET, table | {"limit": 200})
        digest = wb.execute(LIST, {})["tables"][0]["report_hash"]
        bindings = [{"id": p["source_id"], "sha256": p["source_sha256"]} for p in [first, second]]
        req = access_request(
            {
                "source_id": first["source_id"],
                "selection": {},
                "recipe": first["provenance"]["recipe"],
            },
            client="codex",
            allow_run=False,
            delegation={
                "client_id": "codex",
                "result_scope": "granted-sources",
                "allow_review": False,
                "expires_at": None,
            },
            source_scope={"mode": "study-sources", "sources": bindings},
            disclosures=sorted(DISCLOSURES),
            actions=[GET],
            saved_table_sha256=digest,
        )
        without_pin = dict(req)
        del without_pin["saved_table_sha256"]
        with pytest.raises(ValueError, match="explicit saved table"):
            create_agent_access(wb, without_pin, tmp_path / "implicit")
        with pytest.raises(PermissionError, match="inputs exceed"):
            create_agent_access(
                wb,
                req | {"source_scope": {"mode": "study-sources", "sources": bindings[:1]}},
                tmp_path / "partial",
            )
        bundle = tmp_path / "access"
        receipt = create_agent_access(wb, req, bundle)
        assert (
            receipt["schema"] == "loci.agent-policy/v9" and receipt["saved_table_sha256"] == digest
        )
        assert any(
            table["table_id"] in path.read_text(encoding="utf-8")
            for path in bundle.rglob("SKILL.md")
        )
        server = json.loads((bundle / "mcp-config.json").read_text())["mcpServers"]["loci-research"]

        async def inspect(revoke=False):
            async with (
                stdio_client(StdioServerParameters(**server)) as streams,
                ClientSession(*streams) as session,
            ):
                await session.initialize()

                async def read(request):
                    return await session.call_tool(
                        "inspect_action", {"operation": GET, "request": request}
                    )

                validated = await session.call_tool(
                    "validate_action", {"operation": GET, "request": table}
                )
                assert (
                    not validated.is_error and json.loads(validated.content[0].text)["authorized"]
                )
                result = await read(table | {"limit": 200})
                assert not result.is_error, result.content
                assert "private donor declaration" not in result.content[0].text
                page = json.loads(result.content[0].text)
                assert set(page) == {
                    "table_id",
                    "report_hash",
                    "total",
                    "offset",
                    "limit",
                    "rows",
                    "features",
                }
                assert page["rows"] == native["rows"]
                assert page["report_hash"] == digest and page["total"] == 205
                assert {row["status"] for row in page["rows"]} == {"value", "missing", "null"}
                assert all(
                    set(f)
                    == {"id", "source_id", "channel_index", "compartment", "statistic", "unit"}
                    for f in page["features"]
                )
                last = await read(table | {"offset": 200})
                tail = json.loads(last.content[0].text)["rows"]
                assert len(tail) == 5
                repeated = next(
                    row for row in (page["rows"] + tail) if row["source_id"] == second["source_id"]
                )
                assert repeated["label"] == 1
                found = await read(table | {"find": key(repeated)})
                assert json.loads(found.content[0].text)["rows"] == [repeated]
                for invalid in (
                    {"table_id": "e" * 32},
                    table | {"limit": 201},
                    table | {"find": key(repeated) | {"source_id": first["source_id"]}},
                ):
                    error = await read(invalid)
                    assert error.is_error and str(tmp_path) not in str(error.content)
                if revoke:
                    control_agent_session(
                        wb, {"action": "revoke_policy", "policy_sha256": receipt["policy_sha256"]}
                    )
                    revoked = await read(table)
                    assert revoked.is_error and revoked.structured_content is None
                    assert revoked.content[0].text.endswith(
                        "The agent policy file is no longer available."
                    )

        asyncio.run(inspect())
        asyncio.run(inspect(revoke=True))
    finally:
        wb.close()


def test_compartment_requires_all_parent_inference_and_raw_channels(tmp_path):
    from test_experiment_intensity import actual_compartment_scene

    from loci_engine.agent_cells import read_page
    from loci_engine.agent_policy import load_policy

    wb, child, _, _ = actual_compartment_scene(tmp_path)
    try:
        table = wb.execute(CREATE, creation([child], compartment="nuclear"))
        digest = wb.execute(LIST, {})["tables"][0]["report_hash"]
        req = access_request(
            {
                "source_id": child["source_id"],
                "selection": {},
                "recipe": {
                    "segmentation": {"method": "components", "threshold": 1},
                    "measurement_channels": [0],
                },
            },
            allow_run=False,
            delegation={
                "client_id": "codex",
                "expires_at": None,
                "result_scope": "granted-sources",
                "allow_review": False,
            },
            source_scope={
                "mode": "study-sources",
                "sources": [{"id": child["source_id"], "sha256": child["source_sha256"]}],
            },
            disclosures=sorted(DISCLOSURES),
            actions=[GET],
            saved_table_sha256=digest,
        )
        bundle = tmp_path / "grant"
        receipt = create_agent_access(wb, req, bundle)
        policy = load_policy(bundle / receipt["policy_filename"])
        page = read_page(policy, wb, table)
        assert page["total"] == 3
        grant = policy.sources[child["source_id"]]
        for limited in (
            replace(grant, c=(0, 1)),  # Nuclear parent inferred from C2.
            replace(grant, measurement_channels=(1, 2)),  # C0 raw values.
            replace(grant, crop=(0, 0, 3, 3)),
        ):
            narrowed = replace(policy, sources={child["source_id"]: limited})
            with pytest.raises(PermissionError, match="inputs exceed"):
                read_page(narrowed, wb, table | {"offset": 100})
        wrong_digest = digest[:32] + ("0" if digest[32] != "0" else "1") + digest[33:]
        with pytest.raises(PermissionError, match="inputs exceed"):
            read_page(replace(policy, saved_table_sha256=wrong_digest), wb, table)
    finally:
        wb.close()


def test_indexed_cells_grant_binds_corrected_table_channel_and_crop(fields, tmp_path):
    from loci_engine.agent_cells import read_page
    from loci_engine.agent_policy import load_policy

    wb, add = fields
    parent, _ = add([(0, 0), (5, 6), (8, 10)])
    second, _ = add([(12, 13)])
    original = wb.execute(CREATE, creation([parent, second], channel=INDEXED_CHANNEL))
    deletion = wb.execute(
        "large_result_delete",
        {"result_id": parent["id"], "revision_hash": parent["revision_hash"], "label": 2},
    )
    child = wb.project.result(deletion["result"]["id"])
    wb.project.review(child["id"], child["revision_hash"], "reviewed")
    table = wb.execute(CREATE, creation([child, second], channel=INDEXED_CHANNEL))
    native = wb.execute(GET, table)
    digest = next(
        item["report_hash"]
        for item in wb.execute(LIST, {})["tables"]
        if item["table_id"] == table["table_id"]
    )
    assert [row["value"] for row in native["rows"]] == [0, 9, 12.5]
    limited_bundle = tmp_path / "indexed-table-only"
    limited_receipt = create_agent_access(wb, table_access(digest), limited_bundle)
    table_policy = load_policy(limited_bundle / limited_receipt["policy_filename"])
    assert read_page(table_policy, wb, table)["rows"] == native["rows"]
    with pytest.raises(PermissionError, match="outside"):
        read_page(table_policy, wb, original)
    request = access_request(
        {
            "source_id": parent["source_id"],
            "selection": ROI,
            "recipe": {
                "segmentation": {"method": "components", "threshold": 20},
                "measurement_channels": [1],
            },
        },
        allow_run=False,
        client="codex",
        delegation={
            "client_id": "codex",
            "result_scope": "granted-sources",
            "allow_review": False,
            "expires_at": None,
        },
        source_scope={
            "mode": "study-sources",
            "sources": [
                {"id": p["source_id"], "sha256": p["source_sha256"]} for p in (parent, second)
            ],
        },
        disclosures=sorted(DISCLOSURES),
        actions=[GET],
        saved_table_sha256=digest,
    )
    bundle = tmp_path / "indexed-grant"
    receipt = create_agent_access(wb, request, bundle)
    policy = load_policy(bundle / receipt["policy_filename"])
    grant = policy.sources[parent["source_id"]]
    for limited in (
        replace(grant, c=(0,)),
        replace(grant, measurement_channels=(0,)),
        replace(grant, crop=(0, 0, ROI["width"], ROI["height"])),
    ):
        narrowed = replace(policy, sources={**policy.sources, parent["source_id"]: limited})
        with pytest.raises(PermissionError, match="inputs exceed"):
            read_page(narrowed, wb, table)
    config = json.loads((bundle / "mcp-config.json").read_text())["mcpServers"]["loci-research"]

    async def inspect():
        async with (
            stdio_client(StdioServerParameters(**config)) as streams,
            ClientSession(*streams) as session,
        ):
            await session.initialize()

            async def read(query):
                return await session.call_tool(
                    "inspect_action", {"operation": GET, "request": query}
                )

            result = await read(table)
            assert not result.is_error, result.content
            page = json.loads(result.content[0].text)
            assert page["rows"] == native["rows"]
            assert set(page) == {
                "table_id",
                "report_hash",
                "total",
                "offset",
                "limit",
                "features",
                "rows",
            }
            assert (await read(original)).is_error
            inspected = await read(table | {"find": key(native["rows"][-1])})
            assert json.loads(inspected.content[0].text)["rows"] == native["rows"][-1:]
            control_agent_session(
                wb, {"action": "revoke_policy", "policy_sha256": receipt["policy_sha256"]}
            )
            revoked = await read(table)
            assert revoked.is_error and revoked.content[0].text.endswith(
                "The agent policy file is no longer available."
            )

    asyncio.run(inspect())


def table_access(digest, client="codex"):
    return {
        "preset": "saved-table-only",
        "client": client,
        "saved_table_sha256": digest,
        "expires_at": None,
        "limits": {"cpu_seconds": 60, "memory_bytes": 4 * 1024**3, "concurrency": 1},
    }


def test_table_only_generated_host_and_stdio(study, tmp_path):
    import tomllib

    from loci_engine.agent_policy import load_policy

    project, add, created = study

    def missing(provenance):
        del provenance["measurements"][3]["intensity"][CHANNEL]["mean"]

    first = add([0, -8, None, 9], condition="hidden condition", mutator=missing)
    second = add([12])
    wb = Workbench(project)
    try:
        table = wb.execute(CREATE, creation([first, second]))
        native = wb.execute(GET, table)
        digest = wb.execute(LIST, {})["tables"][0]["report_hash"]
        for client in ("antigravity", "claude", "codex"):
            bundle = tmp_path / client
            receipt = create_agent_access(wb, table_access(digest, client), bundle)
            path = bundle / receipt["policy_filename"]
            policy = load_policy(path)
            assert receipt["schema"] == "loci.agent-policy/v10"
            assert receipt["saved_table_sha256"] == digest
            assert receipt["permission_mode"] == "inspect_only"
            assert receipt["delegation"]["result_scope"] == "saved-table"
            assert receipt["actions"] == [GET]
            assert receipt["operations"] == ["inspect_action", "validate_action"]
            assert receipt["disclosures"] == ["measurements"]
            assert not {"sources", "selection", "source_id", "recipe_sha256"} & receipt.keys()
            assert not policy.sources and not policy.recipes and not policy.model_packages
            assert not policy.runtimes and not policy.export_root
            with pytest.raises(PermissionError):
                policy.source_grant(project, first["source_id"])
            assert not (bundle / "approved-request.json").exists()
            prompt = receipt["verification_prompt"]
            assert GET in prompt and "validate_action" in prompt
            assert digest in prompt and receipt["policy_sha256"] in prompt
            for file in bundle.rglob("*"):
                if file.is_file():
                    contents = file.read_text()
                    assert not any(
                        private in contents
                        for private in (
                            first["source_id"],
                            "image-0.ome.tif",
                            "hidden condition",
                            "inspect_source",
                            "analysis_context",
                            "recipe_guide",
                            "find_models",
                            "source_image",
                        )
                    )
                    if file.name in ("SKILL.md", "AGENTS.md", "README.txt"):
                        assert digest in contents and "inspect_action" in contents
                        assert receipt["policy_sha256"] in contents
            if client == "antigravity":
                plugin = json.loads((bundle / receipt["antigravity_plugin_filename"]).read_text())
                assert plugin["suggestedPrompts"] == [prompt]

        other = wb.execute(CREATE, creation([second]))
        host = tomllib.loads((bundle / receipt["codex_config_filename"]).read_text())
        ((name, config),) = host["mcp_servers"].items()
        assert name in prompt

        async def inspect():
            async with (
                stdio_client(StdioServerParameters(**config)) as streams,
                ClientSession(*streams) as session,
            ):
                await session.initialize()
                names = {"catalog", "validate_action", "inspect_action"}
                assert {item.name for item in (await session.list_tools()).tools} == names
                assert not (await session.list_resources()).resources
                denied = await session.call_tool("find_models", {"query": "mindgrab"})
                assert denied.is_error and denied.structured_content is None
                catalog = (await session.call_tool("catalog", {})).structured_content
                assert {tool["name"] for tool in catalog["tools"]} == names
                assert "local_capabilities" not in catalog
                assert catalog["policy"] == {
                    "sha256": receipt["policy_sha256"],
                    "saved_table_sha256": digest,
                    "disclosures": ["measurements"],
                    "operations": ["inspect_action", "validate_action"],
                }
                assert first["source_id"] not in json.dumps(catalog)
                args = {"operation": GET, "request": table | {"limit": 1}}
                valid = await session.call_tool("validate_action", args)
                assert valid.structured_content["authorized"]
                assert "rows" not in valid.structured_content
                result = await session.call_tool("inspect_action", args)
                assert not result.is_error, result.content
                page = result.structured_content
                assert set(page) == {
                    "table_id",
                    "report_hash",
                    "total",
                    "offset",
                    "limit",
                    "rows",
                    "features",
                }
                assert page["report_hash"] == digest and page["total"] == 5
                assert page["rows"] == native["rows"][:1]
                assert all(
                    set(feature)
                    == {
                        "source_id",
                        "id",
                        "channel_index",
                        "compartment",
                        "statistic",
                        "unit",
                    }
                    for feature in page["features"]
                )
                tail = await session.call_tool(
                    "inspect_action", args | {"request": table | {"offset": 1}}
                )
                assert tail.structured_content["rows"] == native["rows"][1:]
                assert [r["status"] for r in native["rows"]] == [
                    "value",
                    "value",
                    "null",
                    "missing",
                    "value",
                ]
                assert native["rows"][0]["value"] == 0
                last = key(native["rows"][-1])
                found = await session.call_tool(
                    "inspect_action", args | {"request": table | {"find": last}}
                )
                assert found.structured_content["rows"] == native["rows"][-1:]
                for tool in ["validate_action", "inspect_action"]:
                    for attack in (
                        args | {"request": other},
                        args
                        | {"request": table | {"find": last | {"source_id": first["source_id"]}}},
                        args | {"request": table | {"limit": 201}},
                        args | {"request": table | {"include_geometry": True}},
                        args | {"operation": "model_list", "request": {}},
                        args
                        | {"operation": "correction_info", "request": {"result_id": first["id"]}},
                        args | {"operation": LIST, "request": {}},
                    ):
                        denied = await session.call_tool(tool, attack)
                        assert denied.is_error and denied.structured_content is None
                        assert str(tmp_path) not in str(denied.content)
                for tool in (
                    "inspect_source",
                    "source_image",
                    "result",
                    "study_results",
                    "analysis_context",
                    "review_history",
                    "submit_action",
                    "export_result",
                    "model_setup_offer",
                ):
                    denied = await session.call_tool(tool, {"source_id": first["source_id"]})
                    assert denied.is_error and denied.structured_content is None
                policy_key = {"policy_sha256": receipt["policy_sha256"]}
                control_agent_session(wb, {"action": "pause_session", **policy_key})
                paused = await session.call_tool("inspect_action", args)
                assert paused.is_error and paused.structured_content is None
                control_agent_session(wb, {"action": "resume_session", **policy_key})
                assert not (await session.call_tool("catalog", {})).is_error
                # A changed off-page field must deny both validation and the first page.
                created[-1][1].write_bytes(b"changed")
                for tool in ["validate_action", "inspect_action"]:
                    denied = await session.call_tool(tool, args)
                    assert denied.is_error and denied.structured_content is None
                    assert "image-1.ome.tif" not in str(denied.content)
                control_agent_session(
                    wb, {"action": "revoke_policy", "policy_sha256": receipt["policy_sha256"]}
                )
                for tool, payload in (("catalog", {}), ("inspect_action", args)):
                    revoked = await session.call_tool(tool, payload)
                    assert revoked.is_error and revoked.structured_content is None
                    assert "no longer available" in revoked.content[0].text

        asyncio.run(inspect())
    finally:
        wb.close()


def test_table_only_fails_closed_at_setup_policy_and_session(study, tmp_path):
    from loci_engine.agent_policy import load_policy
    from loci_engine.agent_sessions import agent_sessions_snapshot
    from loci_engine.agent_study import authorize_result
    from loci_engine.research_mcp import PolicyAgent

    project, add, _ = study
    first = add([0, 3])
    wb = Workbench(project)
    try:
        wb.execute(CREATE, creation([first]))
        digest = wb.execute(LIST, {})["tables"][0]["report_hash"]
        request = table_access(digest)
        target = tmp_path / "invalid"
        for changes in (
            {"saved_table_sha256": None},
            {"saved_table_sha256": digest[:32]},
            {"saved_table_sha256": digest[:32] + ("0" if digest[32] != "0" else "1") + digest[33:]},
            {"expires_at": "2000-01-01T00:00:00+00:00"},
            {"limits": request["limits"] | {"concurrency": True}},
            {"source_id": first["source_id"]},
            {"allow_run": True},
            {"allow_export": True},
            {"allow_cellpose_model": True},
            {"permission_mode": "full_access"},
            {"disclosures": ["measurements", "geometry"]},
            {"actions": [GET, "model_list"]},
            {"source_scope": {"mode": "study-sources"}},
        ):
            with pytest.raises((ValueError, PermissionError)):
                create_agent_access(wb, request | changes, target)
            assert not target.exists()
        with pytest.raises(ValueError):
            create_agent_access(wb, request, target, export_root=tmp_path)
        assert not agent_sessions_snapshot(project)["policies"]

        bundle = tmp_path / "valid"
        receipt = create_agent_access(wb, request, bundle)
        path = bundle / receipt["policy_filename"]
        policy = load_policy(path)
        (registration,) = agent_sessions_snapshot(project)["policies"]
        assert registration["saved_table_sha256"] == digest
        assert not registration["source_ids"]
        agent = PolicyAgent(policy)
        for attempt in (
            lambda: agent.analysis_context(),
            lambda: agent.action_guide("model_list"),
            lambda: agent.model_setup_offer("cellpose-sam-v2"),
            lambda: agent.inspect_source(first["source_id"]),
            lambda: agent.result(first["id"]),
            lambda: authorize_result(policy, wb, first["id"]),
            lambda: agent.study_results(),
        ):
            with pytest.raises(PermissionError):
                attempt()
        for mode in ("ask_approval", "full_access"):
            with pytest.raises(ValueError, match="read-only"):
                control_agent_session(
                    wb,
                    {
                        "action": "set_permission_mode",
                        "policy_sha256": policy.content_sha256,
                        "permission_mode": mode,
                    },
                )

        original = json.loads(path.read_text())
        for changes in (
            {"schema": "loci.agent-policy/v9"},
            {"delegation": original["delegation"] | {"result_scope": "granted-sources"}},
            {"permission_mode": "full_access"},
            {"operations": original["operations"] + ["study_results"]},
            {"actions": [GET, "correction_info"]},
            {"disclosures": sorted(DISCLOSURES)},
            {"disclosures": []},
            {"sources": [{"id": first["source_id"]}]},
            {"recipes": [{"preview": True}]},
            {"model_packages": [{"id": "other"}]},
            {"runtimes": [{}]},
            {"remote_grants": [{}]},
            {"experimental_recipes": [{}]},
            {"volume_views": {}},
            {"cellpose_scope": {}},
            {"export": {"root": str(tmp_path)}},
        ):
            path.write_text(json.dumps(original | changes))
            with pytest.raises(ValueError):
                load_policy(path)
            with pytest.raises(PermissionError, match="changed or replaced"):
                policy.recheck()
    finally:
        wb.close()


def test_table_only_checks_compartment_parents_and_reviews(tmp_path):
    import hashlib

    from test_experiment_intensity import actual_compartment_scene

    from loci_engine.agent_cells import read_page
    from loci_engine.agent_policy import load_policy
    from loci_engine.research_project import canonical_json

    wb, child, parents, _ = actual_compartment_scene(tmp_path)
    try:
        table = wb.execute(CREATE, creation([child], compartment="nuclear"))
        digest = wb.execute(LIST, {})["tables"][0]["report_hash"]
        bundle = tmp_path / "private"
        receipt = create_agent_access(wb, table_access(digest), bundle)
        policy = load_policy(bundle / receipt["policy_filename"])
        assert read_page(policy, wb, table)["rows"] == wb.execute(GET, table)["rows"]
        # Replace only a producer, preserving the measured result and saved table.
        parent = parents["nuclei"]
        changed = {k: v for k, v in parent.items() if k != "revision_hash"}
        changed["engine_version"] = "another-version"
        changed["revision_hash"] = hashlib.sha256(canonical_json(changed).encode()).hexdigest()
        with wb.project.connection() as connection:
            connection.execute(
                "UPDATE results SET record=? WHERE id=?",
                (canonical_json(changed), parent["id"]),
            )
        with pytest.raises(PermissionError, match="inputs exceed"):
            read_page(policy, wb, table | {"offset": 100})
        with wb.project.connection() as connection:
            connection.execute(
                "UPDATE results SET record=? WHERE id=?", (canonical_json(parent), parent["id"])
            )
        assert read_page(policy, wb, table)["total"] == 3
        with pytest.MonkeyPatch.context() as patch:
            patch.setattr(wb.project, "review_history", lambda *args, **kwargs: [])
            with pytest.raises(PermissionError, match="inputs exceed"):
                read_page(policy, wb, table)
    finally:
        wb.close()
