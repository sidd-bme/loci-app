"""Qualify the generated Codex stdio entry against the Cells driver's native and oracle files.

The selected-policy run signals its UI driver to revoke the grant, waits for acknowledgment
on stdin, then checks refusal on that same open session. Stdout carries path-free JSONL.
"""

import argparse
import asyncio
import hashlib
import json
import sys
from importlib.metadata import version
from pathlib import Path

import tomllib
from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

ACTION = "experiment_observations_get"
KEY = ("source_id", "result_id", "revision_hash", "label")
REFUSAL = "The operation, source scope, disclosure or resource limit is not authorized by the active policy."


def emit(**data):
    print(json.dumps(data, allow_nan=False), flush=True)


def load(file):
    return json.loads(file.read_bytes())


def sha(file):
    return hashlib.sha256(file.read_bytes()).hexdigest()


def generated_server(bundle, worker):
    config = bundle / "codex-workspace/.codex/config.toml"
    policy = (bundle / "agent-policy.json").resolve(strict=True)
    servers = tomllib.loads(config.read_text(encoding="utf-8"))["mcp_servers"]
    digest = sha(policy)
    assert set(servers) == {"loci-research-" + digest[:12]}
    server = next(iter(servers.values()))
    assert server == load(bundle / "mcp-config.json")["mcpServers"]["loci-research"]
    # Validate before executing. This read-only, model-free packaged setup needs no overrides.
    assert server == {
        "command": str(worker),
        "args": ["--cli", "mcp", "--policy", str(policy)],
    }
    return (
        StdioServerParameters(**server),
        load(policy),
        {
            "policy_sha256": digest,
            "config_sha256": sha(config),
            "sdk_version": version("mcp"),
        },
    )


def public_value(response):
    record = response.model_dump(by_alias=True)
    assert not record.get("isError", False)
    assert len(response.content) == 1 and response.content[0].type == "text"
    value = json.loads(response.content[0].text)
    assert value == record["structuredContent"]
    return value


def denied(response, *reasons):
    record = response.model_dump(by_alias=True)
    assert record.get("isError") and record.get("structuredContent") is None
    assert len(response.content) == 1 and response.content[0].type == "text"
    message = response.content[0].text
    assert any(message.endswith(reason) for reason in reasons), "Unexpected denial"
    prefix = message.removesuffix(
        next(reason for reason in reasons if message.endswith(reason))
    )
    assert not any(c in prefix for c in ("/", "\\", "\n")), "Unexpected denial detail"


async def verify_table_only(
    session, policy, bundle, policy_sha, digest, original, other
):
    assert policy["schema"] == "loci.agent-policy/v10"
    assert policy["delegation"]["result_scope"] == "saved-table"
    assert policy["delegation"]["client_id"] == "codex"
    assert policy["actions"] == [ACTION] and policy["export"] is None
    for key in (
        "sources",
        "recipes",
        "model_packages",
        "runtimes",
        "remote_grants",
        "experimental_recipes",
    ):
        assert policy[key] == []
    assert not (bundle / "approved-request.json").exists()
    assert digest in (bundle / "codex-workspace/AGENTS.md").read_text(encoding="utf-8")
    ops = ["inspect_action", "validate_action"]
    assert policy["operations"] == ops and policy["disclosures"] == ["measurements"]
    names = {"catalog", *ops}
    tools = await session.list_tools()
    assert not tools.next_cursor
    assert sorted(t.name for t in tools.tools) == sorted(names)
    resources = await session.list_resources()
    templates = await session.list_resource_templates()
    assert not resources.resources and not resources.next_cursor
    assert not templates.resource_templates and not templates.next_cursor
    catalog = public_value(await session.call_tool("catalog", {}))
    assert (
        catalog["dataset_contents_included"] is False and catalog["operation"] == ACTION
    )
    assert sorted(t["name"] for t in catalog["tools"]) == sorted(names)
    assert catalog["policy"] == {
        "sha256": policy_sha,
        "saved_table_sha256": digest,
        "disclosures": ["measurements"],
        "operations": ops,
    }
    request = {"operation": ACTION, "request": {"table_id": original, "limit": 1}}
    ok = public_value(await session.call_tool("validate_action", request))
    assert ok["authorized"] is True and "rows" not in ok
    denials = 0
    for tool in ops:
        for operation, payload in (
            (ACTION, {"table_id": other}),
            ("experiment_observations_list", {}),
            ("model_list", {}),
        ):
            arguments = {"operation": operation, "request": payload}
            denied(await session.call_tool(tool, arguments), REFUSAL)
            denials += 1
    for tool in ("source_image", "submit_action", "export_result"):
        denied(
            await session.call_tool(tool, {}), "Only saved record reads are granted."
        )
        denials += 1
    return {
        "tools": sorted(names),
        "no_resources": True,
        "no_templates": True,
        "denials": denials,
        "policy_schema": policy["schema"],
        "validated_without_rows": True,
    }


async def verify(args):
    server, policy, record = generated_server(args.bundle, args.worker)
    native = load(args.output / "table-original.json")
    original = native["table_id"]
    corrected = load(args.output / "table-corrected.json")
    assert (
        native["total"] == 172
        and corrected["total"] == 171
        and original != corrected["table_id"]
    )
    assert policy["permission_mode"] == "inspect_only"
    async with stdio_client(server) as streams, ClientSession(*streams) as session:
        await session.initialize()
        assert (
            public_value(await session.call_tool("catalog"))["policy"]["sha256"]
            == record["policy_sha256"]
        )

        async def read(table_id=original, **fields):
            return await session.call_tool(
                "inspect_action",
                {"operation": ACTION, "request": {"table_id": table_id, **fields}},
            )

        if args.phase == "default":
            assert (
                ACTION not in policy["actions"] and "saved_table_sha256" not in policy
            )
            denied(await read(), REFUSAL)
            emit(**record, unselected_denied=True)
            return

        digest = load(args.output / "plot-original.json")["report_hash"]
        assert digest[:32] == original and policy["saved_table_sha256"] == digest
        if args.phase == "table-only":
            record.update(
                await verify_table_only(
                    session,
                    policy,
                    args.bundle,
                    record["policy_sha256"],
                    digest,
                    original,
                    corrected["table_id"],
                )
            )
        else:
            assert (
                policy["schema"] == "loci.agent-policy/v9"
                and ACTION in policy["actions"]
            )
            assert original in (args.bundle / "codex-workspace/AGENTS.md").read_text(
                encoding="utf-8"
            )
        oracle_fields = load(args.output / "oracle-original.json")["fields"]
        expected = {
            (
                field["source_id"],
                field["result_id"],
                field["revision_hash"],
                row["label"],
            ): row["mean"]
            for field in oracle_fields
            for row in field["rows"]
        }
        assert len(expected) == native["total"] and len(oracle_fields) == 2
        features = [
            {
                k: f[k]
                for k in (
                    "id",
                    "source_id",
                    "channel_index",
                    "compartment",
                    "statistic",
                    "unit",
                )
            }
            for f in native["features"]
        ]

        def check_page(response, offset, limit):
            page = public_value(response)
            rows = native["rows"][offset : offset + limit]
            assert page == {
                "rows": rows,
                "features": features,
                "total": native["total"],
                "table_id": original,
                "report_hash": digest,
                "offset": offset,
                "limit": limit,
            }
            for row in page["rows"]:
                assert set(row) == {*KEY, "feature_id", "status", "value"}
                assert (
                    row["status"] == "value"
                    and row["value"] == expected[tuple(row[k] for k in KEY)]
                )

        for offset in range(0, native["total"], 64):
            check_page(await read(offset=offset, limit=64), offset, 64)
        repeats = [
            (i, row) for i, row in enumerate(native["rows"]) if row["label"] == 1
        ]
        assert len(repeats) == 2 and len({row["source_id"] for _, row in repeats}) == 2
        for i, row in repeats:
            check_page(await read(find={k: row[k] for k in KEY}), i, 1)
        denied(await read(corrected["table_id"]), REFUSAL)
        emit(event="revoke", policy_sha256=record["policy_sha256"])
        assert await asyncio.to_thread(sys.stdin.readline) == "revoked\n"
        denied(
            await read(),
            "The agent policy was revoked or paused by the user.",
            "The agent policy file is no longer available.",
        )
        emit(
            **record,
            table_id=original,
            report_hash=digest,
            rows=172,
            pages=3,
            fields=2,
            repeated_label_lookups=2,
            native_and_oracle_match=True,
            other_table_denied=True,
            revoked_session_denied=True,
        )


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "phase", choices=("preflight", "default", "selected", "table-only")
    )
    for name in ("output", "bundle", "worker"):
        parser.add_argument("--" + name, type=Path)
    args = parser.parse_args()
    if not __debug__:
        raise RuntimeError("QA assertions must be enabled")
    if args.phase == "preflight":
        from mcp.types import CallToolResult, TextContent

        ok = CallToolResult(
            content=[TextContent(type="text", text="{}")], structuredContent={}
        )
        assert public_value(ok) == {}
        denied(
            CallToolResult(
                content=[TextContent(type="text", text=REFUSAL)], isError=True
            ),
            REFUSAL,
        )
        emit(sdk_version=version("mcp"))
    else:
        asyncio.run(verify(args))
