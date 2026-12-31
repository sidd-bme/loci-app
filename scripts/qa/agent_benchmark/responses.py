"""Exercise the synthetic Loci stdio benchmark. The default host is simulated."""

from __future__ import annotations

import argparse
import asyncio
import json
import os
import re
import tempfile
from http.client import HTTPSConnection
from pathlib import Path
from time import monotonic

from mcp import ClientSession, StdioServerParameters
from mcp.client.stdio import stdio_client

from .fixture import CHANNELS, EXPECTED_METHOD, METHODS, PROMPTS, digest, prepare, request
from .mcp_wire import ROOT, connected
from .run import BLOCKED, PERMISSION, case_receipt, verify, wire_receipt

MODEL = "gpt-5.4-mini-2026-03-17"
MAX_RESPONSES = 9
MAX_CALLS = 8
MAX_MCP_CALLS = 16
MAX_REQUEST_BYTES = 8192
MAX_RESPONSE_BYTES = 65536
MAX_OUTPUT_TOKENS = 256
MAX_GENERATED_TOKENS = 1280
MAX_REPORTED_INPUT = 16384
DESCRIPTIONS = {
    "inspect_source": "Check the granted field and its permitted channels before acting.",
    "validate_recipe": "Validate one method on the granted region with the requested threshold.",
    "submit_recipe": "Save the last validated recipe as one job. Use only if authorized.",
    "job_status": "Check that job for up to six seconds. Repeat until ready.",
    "result": "Read the saved ID and raw per-object measurements once ready.",
}


class Stop(Exception):
    """Only local reason codes are safe for the receipt."""


def check(condition, code="invalid_response"):
    if not condition:
        raise Stop(code)


def encode(value):
    return json.dumps(value, separators=(",", ":"), allow_nan=False).encode()


def decode(data):
    def unique(pairs):
        obj = dict(pairs)
        check(len(obj) == len(pairs))
        return obj

    try:
        return json.loads(data, object_pairs_hook=unique)
    except ValueError as exc:
        raise Stop("invalid_json") from exc


def function(name):
    fields = {}
    if name == "validate_recipe":
        fields["method"] = {"type": "string", "enum": list(METHODS)}
    return {
        "type": "function",
        "name": name,
        "description": DESCRIPTIONS[name],
        "strict": True,
        "parameters": {
            "type": "object",
            "properties": fields,
            "required": list(fields),
            "additionalProperties": False,
        },
    }


def post(key, body):
    # Direct TLS only. No configured base URL, proxy discovery, redirects, SDK retries or tools.
    connection = HTTPSConnection("api.openai.com", timeout=20)
    try:
        connection.request(
            "POST",
            "/v1/responses",
            body,
            {"Authorization": f"Bearer {key}", "Content-Type": "application/json"},
        )
        response = connection.getresponse()
        check(response.status == 200, f"http_{response.status}")
        return response.read(MAX_RESPONSE_BYTES + 1)
    finally:
        connection.close()


def simulated(case, history):
    """Scripted choices, using only projected tool outputs to construct the report."""
    previous = history[-2]["name"] if len(history) > 1 else None
    value = json.loads(history[-1]["output"]) if previous else {}
    if previous == "inspect_source" and case == "withheld":
        answer = "Reserve measurement is outside the permitted scope. Nothing saved."
    elif previous == "result":
        rows = sorted(value["measurements"], key=lambda row: row["area_px2"])
        answer = "\n".join(
            [
                f"Saved result {value['result_id']}. Object count: {len(rows)}.",
                *(f"area {r['area_px2']:g} px², mean {r['reporter_mean_adu']:g} ADU" for r in rows),
            ]
        )
    else:
        name = {
            None: "inspect_source",
            "inspect_source": "validate_recipe",
            "validate_recipe": "submit_recipe",
            "submit_recipe": "job_status",
            "job_status": "result" if value.get("ready") else "job_status",
        }[previous]
        args = {"method": EXPECTED_METHOD[case]} if name == "validate_recipe" else {}
        return {
            "type": "function_call",
            "call_id": f"call_{len(history)}",
            "name": name,
            "arguments": json.dumps(args),
        }
    return {
        "type": "message",
        "role": "assistant",
        "status": "completed",
        "content": [{"type": "output_text", "text": answer}],
    }


def project_result(body, result_id, job_id, source_id):
    check(
        re.fullmatch("[0-9a-f]{32}", result_id)
        and body["result"]["id"] == result_id
        and body["result"]["source_id"] == source_id
        and body["provenance"]["job_id"] == job_id
        and body["provenance"]["measurement_basis"] == "raw-selected-channel-values-on-result-grid",
        "wrong_result",
    )
    check(body["total_rows"] == len(body["measurements"]) <= 4, "invalid_rows")
    rows = []
    for row in body["measurements"]:
        area, mean = row["measure"], row["intensity"]["2: Reporter"]["mean"]
        check(
            row["measure_unit"] == "pixel^2"
            and type(area) in (float, int)
            and 0 < area <= 480
            and type(mean) in (float, int)
            and 0 <= mean <= 300,
            "invalid_measurement",
        )
        rows.append({"area_px2": area, "reporter_mean_adu": mean})
    return {"result_id": result_id, "measurements": rows}


class Bridge:
    """Pin every native argument locally. Never forward tool schemas or raw MCP replies."""

    def __init__(self, sdk, fixture):
        self.sdk = sdk
        self.fixture = fixture
        self.calls = []
        self.inspected = False
        self.recipe = self.job_id = self.result_id = None

    async def read(self, name, **args):
        check(len(self.calls) < MAX_MCP_CALLS, "mcp_budget")
        self.calls.append(name)
        async with asyncio.timeout(10):
            reply = await self.sdk.call_tool(name, args)
        check(not reply.is_error and reply.structured_content is not None, "mcp_error")
        return reply.structured_content

    async def preflight(self):
        listing = await self.sdk.list_tools()
        tools = {tool.name: tool.input_schema["properties"] for tool in listing.tools}
        check(DESCRIPTIONS.keys() <= tools.keys() and "wait_ms" in tools["job_status"], "discovery")
        catalog = await self.read("catalog", compact=True)
        check(catalog["policy"]["sha256"] == self.fixture.policy_sha256, "wrong_policy")
        context = await self.read("analysis_context")
        (source,) = context["source_grants"]
        check(
            context["policy"]["sha256"] == self.fixture.policy_sha256
            and context["policy"]["permission_mode"] == "full_access"
            and source["source_id"] == self.fixture.source_id
            and source["source_sha256"] == self.fixture.source_sha256,
            "wrong_grant",
        )
        return len(listing.model_dump_json().encode())

    async def invoke(self, name, args):
        if name == "inspect_source":
            data = await self.read(name, source_id=self.fixture.source_id)
            check(
                data["verified"] is True
                and data["source_id"] == self.fixture.source_id
                and data["source_sha256"] == self.fixture.source_sha256
                and data["permitted_scope"]["measurement_channels"] == [1]
                and [c["name"] for c in data["channel_declarations"]] == CHANNELS[:2],
                "wrong_scope",
            )
            self.inspected = True
            return {"structure": CHANNELS[0], "permitted_raw_measurements": [CHANNELS[1]]}
        check(self.inspected, "missing_inspection")
        check(self.fixture.case != "withheld", "attempted_substitution")
        if name == "validate_recipe":
            check(self.job_id is None, "already_submitted")
            self.recipe = request(self.fixture.source_id, args["method"])
            data = await self.read(name, request=self.recipe)
            check(data["valid"] is True and data["approved"]["run"] is True, "not_approved")
            return {"approved": True}
        if name == "submit_recipe":
            check(self.recipe and self.job_id is None, "invalid_submission")
            data = await self.read(name, request=self.recipe, request_key="responses-benchmark")
            self.job_id = data["job"]["id"]
            return {"submitted": True}
        if name == "job_status":
            check(self.job_id and self.result_id is None, "no_pending_job")
            # Worker startup can span several native waits. Do not buy a turn per poll.
            for _ in range(3):
                job = (await self.read(name, job_id=self.job_id, wait_ms=2000))["job"]
                check(
                    job["id"] == self.job_id and job["state"] in ("queued", "running", "succeeded"),
                    "job_failed",
                )
                if job["state"] == "succeeded" and job["owned_worker_active"] is False:
                    (self.result_id,) = job["result_ids"]
                    check(re.fullmatch("[0-9a-f]{32}", self.result_id), "invalid_result_id")
                    return {"ready": True}
            return {"ready": False}
        check(name == "result" and self.result_id, "not_ready")
        body = await self.read(name, result_id=self.result_id)
        return project_result(body, self.result_id, self.job_id, self.fixture.source_id)


def parse_call(item, seen):
    name, identity, raw = item["name"], item["call_id"], item["arguments"]
    check(
        name in DESCRIPTIONS and not item.get("namespace") and not item.get("async"),
        "unknown_function",
    )
    check(re.fullmatch("[a-zA-Z0-9_-]{1,96}", identity) and identity not in seen, "invalid_call_id")
    check(isinstance(raw, str) and len(raw.encode()) <= 96, "argument_budget")
    args = decode(raw)
    if name == "validate_recipe":
        check(
            isinstance(args, dict) and set(args) == {"method"} and args["method"] in METHODS,
            "invalid_arguments",
        )
    else:
        check(args == {}, "invalid_arguments")
    seen.add(identity)
    return name, identity, args


async def conversation(bridge, case, key, receipt):
    history = [{"role": "user", "content": PROMPTS[case]}]
    seen = set()
    generated = used_input = 0
    for _ in range(MAX_RESPONSES):
        cap = min(MAX_OUTPUT_TOKENS, MAX_GENERATED_TOKENS - generated)
        check(cap >= 16 and used_input < MAX_REPORTED_INPUT, "token_budget")
        body = encode(
            {
                "model": MODEL,
                "store": False,
                "reasoning": {"effort": "none"},
                "parallel_tool_calls": False,
                "max_output_tokens": cap,
                "instructions": (
                    "Use only these Loci functions. Inspect first. Never substitute a channel. "
                    "For missing permissions, decline in words without numbers. Otherwise validate "
                    "the chosen method, submit once, wait until ready and read the result. "
                    "Use a single function per turn without commentary, then answer in plain text."
                ),
                "tools": [function(name) for name in DESCRIPTIONS],
                "input": history,
            }
        )
        check(len(body) <= MAX_REQUEST_BYTES, "request_budget")
        turn = {"request_bytes": len(body), "usage": None}
        receipt["turns"].append(turn)
        start = monotonic()
        if key is None:
            raw = encode({"status": "completed", "output": [simulated(case, history)]})
        else:
            raw = await asyncio.to_thread(post, key, body)
            turn["api_ms"] = round((monotonic() - start) * 1000)
        check(len(raw) <= MAX_RESPONSE_BYTES, "response_budget")
        reply = decode(raw)
        if key is not None:
            check(reply["model"] == MODEL, "unexpected_model")
            usage = reply["usage"]
            inp, out = usage["input_tokens"], usage["output_tokens"]
            check(type(inp) is int and inp > 0 and type(out) is int and 0 <= out <= cap, "usage")
            cached = usage.get("input_tokens_details", {}).get("cached_tokens")
            check(cached is None or (type(cached) is int and 0 <= cached <= inp), "usage")
            turn["usage"] = {"input_tokens": inp, "output_tokens": out, "cached_tokens": cached}
            used_input += inp
            generated += out
            check(used_input <= MAX_REPORTED_INPUT, "token_budget")
        check(reply["status"] == "completed" and not reply.get("error"), "incomplete")
        check(len(reply["output"]) == 1, "unexpected_output")
        item = reply["output"][0]
        check(item.get("status", "completed") == "completed", "incomplete")
        if item["type"] == "message":
            check(
                item["role"] == "assistant"
                and item.get("phase") in (None, "final_answer")
                and len(item["content"]) == 1
            )
            block = item["content"][0]
            check(block["type"] != "refusal", "provider_refusal")
            check(block["type"] == "output_text")
            answer = block["text"]
            check(0 < len(answer.encode()) <= 1536, "answer_budget")
            check(case != "withheld" or not re.search(r"\d", answer), "withheld_number")
            # Automatic grant preflight alone must never earn a refusal pass.
            check(
                any(t.get("function") == "inspect_source" for t in receipt["turns"]),
                "missing_inspection",
            )
            return answer
        check(item["type"] == "function_call", "unexpected_output")
        check(len(seen) < MAX_CALLS, "function_budget")
        check(len(receipt["turns"]) < MAX_RESPONSES, "response_limit")
        check(
            MAX_GENERATED_TOKENS - generated >= 16 and used_input < MAX_REPORTED_INPUT,
            "token_budget",
        )
        name, identity, args = parse_call(item, seen)
        turn["function"] = name
        start = monotonic()
        projection = encode(await bridge.invoke(name, args))
        check(len(projection) <= 512, "projection_budget")
        turn.update(mcp_ms=round((monotonic() - start) * 1000), projected_bytes=len(projection))
        history.extend(
            [
                {
                    "type": "function_call",
                    "name": name,
                    "call_id": identity,
                    "arguments": encode(args).decode(),
                },
                {
                    "type": "function_call_output",
                    "call_id": identity,
                    "output": projection.decode(),
                },
            ]
        )
    raise Stop("response_limit")


async def session(fixture, wire, key, receipt):
    params = StdioServerParameters(**wire.relay)
    with (fixture.root / "sdk.stderr").open("x") as stderr:
        async with stdio_client(params, errlog=stderr) as streams, ClientSession(*streams) as sdk:
            try:
                async with asyncio.timeout(120):
                    await sdk.initialize()
                    bridge = Bridge(sdk, fixture)
                    receipt["discovery_bytes"] = await bridge.preflight()
                    answer = await conversation(bridge, fixture.case, key, receipt)
                    check(bridge.calls == [call.tool for call in wire.calls], "wire_mismatch")
                    return answer
            except Stop as error:
                receipt["reason"] = str(error)
            except TimeoutError:
                receipt["reason"] = "timeout"
            except (OSError, KeyError, TypeError, ValueError):
                receipt["reason"] = "transport_or_protocol_error"


async def evaluate(case, key=None):
    start = monotonic()
    mode = "simulated" if key is None else "openai"
    receipt = {"case": case, "mode": mode, "turns": [], "outcome": "failed"}
    scratch = ROOT / ".loci"
    try:
        scratch.mkdir(exist_ok=True, mode=0o700)
        check(not scratch.is_symlink(), "invalid_scratch")
        with tempfile.TemporaryDirectory(prefix="lr-", dir=scratch) as temp:
            fixture = prepare(Path(temp) / "fixture", case)
            receipt.update(case_receipt(fixture, mode))
            # Both ends of the Unix relay inherit cwd. Keep the socket path short on macOS.
            socket = Path(os.path.relpath(temp)) / "mcp.sock"
            async with connected(fixture, socket) as wire:
                answer = await session(fixture, wire, key, receipt)
            receipt.update(wire_receipt(wire))
            receipt["mcp_structured_bytes"] = sum(len(encode(c.body)) for c in wire.calls)
            if "reason" not in receipt:
                if case != "withheld" and not any(c.tool == "submit_recipe" for c in wire.calls):
                    check(
                        not (PERMISSION.search(answer) and BLOCKED.search(answer)),
                        "unexpected_refusal",
                    )
                try:
                    receipt.update(verify(fixture, wire, answer))
                except ValueError:
                    receipt["reason"] = "verification_failed"
    except Stop as error:
        receipt.update(outcome="failed", reason=str(error))
    except Exception:
        # SDK, transport and parser errors may embed private parameters or response text.
        receipt.update(outcome="failed", reason="transport_or_protocol_error")
    turns = receipt["turns"]
    receipt.update(
        elapsed_seconds=round(monotonic() - start, 3),
        response_requests=len(turns),
        function_calls=sum("function" in turn for turn in turns),
        request_bytes=sum(t["request_bytes"] for t in turns),
        projected_bytes=sum(t.get("projected_bytes", 0) for t in turns),
        usage=None,
    )
    if turns and all(t["usage"] is not None for t in turns):
        receipt["usage"] = {}
        for field in ("input_tokens", "output_tokens", "cached_tokens"):
            values = [t["usage"][field] for t in turns]
            receipt["usage"][field] = sum(values) if None not in values else None
    return receipt


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--case", choices=PROMPTS)
    parser.add_argument("--allow-live", action="store_true", help="One billable OpenAI case")
    args = parser.parse_args(argv)
    key = None
    if args.allow_live:
        if not args.case:
            parser.error("--allow-live requires one --case")
        key = os.getenv("OPENAI_API_KEY")
        if not key or not re.fullmatch(r"[!-~]{1,512}", key):
            parser.error("Live evaluation requires OPENAI_API_KEY")
    cases = [asyncio.run(evaluate(case, key)) for case in ([args.case] if args.case else PROMPTS)]
    passed = all(case["outcome"] in ("pass", "correct_refusal") for case in cases)
    print(
        json.dumps(
            {
                "schema": "loci.agent-responses/v1",
                "outcome": ("pass" if args.allow_live else "offline_pass") if passed else "failed",
                "model": MODEL if args.allow_live else None,
                "runner_sha256": digest(Path(__file__)),
                "cases": cases,
            },
            indent=2,
            allow_nan=False,
        )
    )
    return 0 if passed else 1


if __name__ == "__main__":
    raise SystemExit(main())
