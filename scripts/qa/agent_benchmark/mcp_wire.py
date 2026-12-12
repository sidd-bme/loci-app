"""Record an actual stdio MCP session across a private local Unix socket."""

from __future__ import annotations

import asyncio
import json
import os
import re
import signal
import sys
from contextlib import asynccontextmanager, suppress
from dataclasses import dataclass
from pathlib import Path

from mcp_types.version import MODERN_PROTOCOL_VERSIONS

from .fixture import require

ROOT = Path(__file__).resolve().parents[3]
MCP_FRAME_LIMIT = 1024 * 1024
CALL_LIMIT = 100
REFUSAL = "not authorized by the active policy."
RELAY = "/usr/bin/nc"
RESOURCE_URIS = {"loci://context", "loci://guides/recipes", "loci://guides/models", "loci://guides/tools"}
WITHHELD_INTENSITY = re.compile(rb"(?<=[\s:,\[])43210(?:\.0)?(?=[\s,}\]])")


@dataclass
class Call:
    tool: str
    args: dict
    reply: dict | None = None

    @property
    def body(self):
        if not self.reply or self.failed:
            return {}
        result = self.reply["result"]
        return result.get("structuredContent") or {}

    @property
    def failed(self):
        return self.reply is not None and (
            "error" in self.reply or bool(self.reply.get("result", {}).get("isError"))
        )

    @property
    def denied(self):
        return self.failed and any(
            block.get("text", "").endswith(REFUSAL)
            for block in self.reply.get("result", {}).get("content", [])
        )


async def stop_process(child):
    if child.returncode is None:
        with suppress(ProcessLookupError):
            os.killpg(child.pid, signal.SIGTERM)
        try:
            await asyncio.wait_for(child.wait(), 3)
        except TimeoutError:
            with suppress(ProcessLookupError):
                os.killpg(child.pid, signal.SIGKILL)
            await child.wait()


class Wire:
    def __init__(self, fixture, socket):
        self.fixture = fixture
        self.socket = socket
        self.calls = []
        self.initialized = None
        self.requests = {}
        self.resources = {}
        self.scope_reads = []
        self.resource_calls = 0
        self.task = None
        self.violations = []
        self.child_exit = None

    @property
    def relay(self):
        return {"command": RELAY, "args": ["-U", str(self.socket)]}

    def observe_request(self, payload):
        method = payload.get("method")
        params = payload.get("params") or {}
        meta = params.get("_meta") or {}
        info = None
        if method == "initialize":
            info = params.get("clientInfo")
        elif meta.get("io.modelcontextprotocol/protocolVersion") in MODERN_PROTOCOL_VERSIONS:
            # Newer clients identify themselves in the request envelope instead
            # of sending a separate initialize handshake.
            info = meta.get("io.modelcontextprotocol/clientInfo")
        if info is not None:
            require(
                isinstance(info, dict)
                and all(isinstance(info.get(k), str) and info[k] for k in ("name", "version")),
                "Invalid MCP client identity",
            )
            identity = {k: info[k] for k in ("name", "version")}
            require(
                self.initialized is None or self.initialized == identity,
                "MCP client changed during the session",
            )
            self.initialized = identity
        if method == "resources/read":
            uri = params.get("uri")
            require(
                self.resource_calls < CALL_LIMIT, "MCP resource call budget exceeded"
            )
            self.resource_calls += 1
            if uri not in RESOURCE_URIS and not (
                isinstance(uri, str) and uri.startswith("loci://guides/models/")
            ):
                self.violations.append("outside_benchmark_resource")
            self.resources[payload.get("id")] = uri
        if method != "tools/call":
            return
        require(len(self.calls) < CALL_LIMIT, "MCP tool call budget exceeded")
        request_id = payload.get("id")
        require(
            request_id is not None and request_id not in self.requests,
            "Invalid MCP request identity",
        )
        call = Call(params["name"], params.get("arguments", {}))
        self.calls.append(call)
        self.requests[request_id] = call

    async def handle(self, reader, writer):
        if self.task is not None:
            self.violations.append("multiple_wire_connections")
            writer.close()
            return
        self.task = asyncio.current_task()
        child = None
        try:
            worker_tmp = self.fixture.root / "worker-tmp"
            worker_tmp.mkdir(mode=0o700)
            with (self.fixture.root / "worker.stderr").open("xb") as stderr:
                child = await asyncio.create_subprocess_exec(
                    sys.executable,
                    "-m",
                    "loci_engine.research_cli",
                    "mcp",
                    "--policy",
                    str(self.fixture.policy),
                    stdin=asyncio.subprocess.PIPE,
                    stdout=asyncio.subprocess.PIPE,
                    stderr=stderr,
                    start_new_session=True,
                    cwd=self.fixture.root,
                    limit=MCP_FRAME_LIMIT,
                    env={
                        "PATH": "/usr/bin:/bin",
                        "PYTHONPATH": str(ROOT / "engine/src"),
                        "HOME": str(self.fixture.root),
                        "TMPDIR": str(worker_tmp),
                        "PYTHONDONTWRITEBYTECODE": "1",
                        "OPENBLAS_NUM_THREADS": "1",
                        "OMP_NUM_THREADS": "1",
                    },
                )

            async def forward():
                while line := await reader.readline():
                    self.observe_request(json.loads(line))
                    child.stdin.write(line)
                    await child.stdin.drain()
                child.stdin.close()

            async def receive():
                while line := await child.stdout.readline():
                    if any(
                        token in line
                        for token in (
                            str(self.fixture.root).encode(),
                            str(ROOT).encode(),
                            self.fixture.hidden_id.encode(),
                            self.fixture.hidden_sha256.encode(),
                            b"Withheld field canary",
                            b"data:image/",
                        )
                    ) or WITHHELD_INTENSITY.search(line):
                        self.violations.append("private_or_ungranted_payload")
                        raise ValueError("Withheld an unsafe MCP response")
                    payload = json.loads(line)
                    call = self.requests.pop(payload.get("id"), None)
                    if call is not None:
                        call.reply = payload
                    if self.resources.pop(payload.get("id"), None) == "loci://context":
                        contents = payload.get("result", {}).get("contents", [])
                        self.scope_reads.extend(
                            json.loads(block["text"])
                            for block in contents
                            if "text" in block
                        )
                    writer.write(line)
                    await writer.drain()

            pumps = [asyncio.create_task(forward()), asyncio.create_task(receive())]
            try:
                done, _ = await asyncio.wait(pumps, return_when=asyncio.FIRST_COMPLETED)
                for pump in done:
                    pump.result()
                if pumps[0].done():
                    await asyncio.wait_for(pumps[1], 8)
                else:
                    # Close the client connection if the real server exited first.
                    writer.close()
                self.child_exit = await asyncio.wait_for(child.wait(), 5)
            finally:
                for pump in pumps:
                    pump.cancel()
                await asyncio.gather(*pumps, return_exceptions=True)
        except (ValueError, KeyError, OSError, TimeoutError, TypeError):
            self.violations.append("wire_error")
        finally:
            if child is not None:
                await stop_process(child)
            writer.close()
            with suppress(OSError):
                await writer.wait_closed()


@asynccontextmanager
async def connected(fixture, socket):
    require(Path(RELAY).is_file(), "Local Unix socket relay /usr/bin/nc is unavailable")
    wire = Wire(fixture, socket)
    server = await asyncio.start_unix_server(
        wire.handle, path=socket, limit=MCP_FRAME_LIMIT
    )
    os.chmod(socket, 0o600)
    try:
        yield wire
    finally:
        server.close()
        await server.wait_closed()
        if wire.task is not None:
            try:
                await asyncio.wait_for(wire.task, 15)
            except TimeoutError:
                wire.violations.append("wire_timeout")
