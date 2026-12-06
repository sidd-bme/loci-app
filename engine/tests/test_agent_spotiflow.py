import asyncio
import tempfile

import pytest
from mcp.client.session import ClientSession
from mcp.client.stdio import stdio_client
from test_research_mcp import stdio_parameters
from test_spotiflow import dual  # noqa: F401

from loci_engine.agent_actions import inspect_action
from loci_engine.agent_policy import DISCLOSURES, load_policy, write_policy
from loci_engine.research_mcp import PolicyAgent
from loci_engine.research_review import review_sha256


@pytest.fixture
def authorized(dual, tmp_path):  # noqa: F811
    w, b, table, result = dual
    spec = dict(
        sources=[
            dict(
                id=b["source_id"],
                sha256=b["source_sha256"],
                crop={"x": 0, "y": 0, "width": 8, "height": 8},
                t=[0],
                c=[0, 1],
                z=[0],
                level=[0],
                measurement_channels=[0, 1],
            )
        ],
        recipes=[],
        operations=["inspect_action", "validate_action"],
        model_packages=[],
        runtimes=[],
        export=None,
        limits={"cpu_seconds": 60, "memory_bytes": 1024**3, "concurrency": 1},
        disclosures=sorted(DISCLOSURES),
        remote_grants=[],
        actions=["spotiflow_object_counts"],
        experimental_recipes=[],
        delegation={
            "id": "d" * 32,
            "client_id": "spot-counter",
            "expires_at": None,
            "result_scope": "granted-sources",
        },
    )
    request = dict(
        source_id=b["source_id"],
        source_sha256=b["source_sha256"],
        table_sha256=table["document_sha256"],
        result_id=result["id"],
        revision_hash=result["revision_hash"],
        review_sha256=review_sha256(w.project.review_state(result["id"])),
        offset=1,
        limit=1,
    )
    path = tmp_path / "agent.json"
    write_policy(path, w.project, spec)
    return w, request, path, spec


def test_scoped_real_mcp_stdio(authorized):
    w, request, path, _ = authorized

    async def query():
        with tempfile.TemporaryFile(mode="w+") as log:
            async with (
                stdio_client(stdio_parameters(path), errlog=log) as streams,
                ClientSession(*streams) as client,
            ):
                await client.initialize()
                result = await client.call_tool(
                    "inspect_action", {"operation": "spotiflow_object_counts", "request": request}
                )
                assert not result.is_error, result
                page = result.structured_content
                assert page["rows"] == [{"object_id": 123, "spot_count": 0}]
                assert (page["point_channel"], page["label_channel"], page["point_count"]) == (
                    1,
                    0,
                    2,
                )
                assert "table" not in page and "model" not in page

    asyncio.run(query())


@pytest.mark.parametrize(
    "invalid",
    [
        "point-channel",
        "mask-channel",
        "crop",
        "action",
        "disclosure",
        "table",
        "source",
        "label",
        "review",
        "page",
        "path",
    ],
)
def test_both_parents_scope_and_denials(authorized, invalid):
    w, r, path, spec = authorized
    if invalid == "point-channel":
        spec["sources"][0]["measurement_channels"] = [0]
    elif invalid == "mask-channel":
        spec["sources"][0]["measurement_channels"] = [1]
    elif invalid == "crop":
        spec["sources"][0]["crop"]["width"] = 7
    elif invalid == "action":
        spec["actions"] = []
    elif invalid == "disclosure":
        spec["disclosures"] = []
    elif invalid == "table":
        r["table_sha256"] = r["table_sha256"][:32] + "0" * 32
    elif invalid == "source":
        r["source_sha256"] = "f" * 64
    elif invalid == "label":
        r["revision_hash"] = "f" * 64
    elif invalid == "review":
        w.project.review(r["result_id"], r["revision_hash"], "excluded")
    elif invalid == "page":
        r["limit"] = 101
    else:
        r["path"] = "/tmp/spots.csv"
    with pytest.raises((PermissionError, ValueError)):
        write_policy(path, w.project, spec)
        inspect_action(PolicyAgent(load_policy(path)), w, "spotiflow_object_counts", r)


def test_denied_mask_channel_precedes_geometry_read(authorized, monkeypatch):
    w, request, path, spec = authorized
    inspect_action(PolicyAgent(load_policy(path)), w, "spotiflow_object_counts", request)
    spec["sources"][0]["measurement_channels"] = [1]
    write_policy(path, w.project, spec)

    def unexpected(*args, **kwargs):
        pytest.fail("The ungranted mask channel reached native geometry validation")

    agent = PolicyAgent(load_policy(path))
    monkeypatch.setattr(agent, "_authorize_result", unexpected)
    monkeypatch.setattr(w, "_native_geometry", unexpected)
    with pytest.raises(PermissionError, match="label channel"):
        inspect_action(agent, w, "spotiflow_object_counts", request)
