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
        assert any(table["table_id"] in path.read_text() for path in bundle.rglob("SKILL.md"))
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
