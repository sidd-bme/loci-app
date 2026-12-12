"""Isolated, opt-in headless clients and independent provider trace parsing."""

from __future__ import annotations

import asyncio
import json
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path

from .fixture import TOOLS, require
from .mcp_wire import ROOT, stop_process

SERVER = "loci-benchmark"
BIN_NAMES = {
    "codex": "codex",
    "gemini": "gemini",
    "antigravity": "agy",
    "claude": "claude",
}
SANDBOX = "/usr/bin/sandbox-exec"
MAX_TRACE = 2 * 1024**2
EFFORTS = ("low", "medium", "high", "xhigh", "max", "ultra")
UNAVAILABLE = re.compile(
    r"authentication required|not logged in|login required|please (?:run .*login|log in|sign in)|"
    r"failed to authenticate|unauthorized|invalid_grant|invalid api key|"
    r"quota (?:exhausted|exceeded)|rate.limit|resource_exhausted|"
    r"(?:unknown|unsupported|invalid) (?:flag|argument|option|model)|"
    r"model.{0,80}(?:not (?:available|supported|found)|does not exist)",
    re.IGNORECASE,
)


@dataclass
class Trace:
    answer: str = ""
    model: str | None = None
    effort: str | None = None
    complete: bool = False
    usage: dict = field(default_factory=dict)
    calls: list[str] = field(default_factory=list)
    bypass_count: int = 0


def tool(trace, name):
    if name in TOOLS:
        trace.calls.append(name)
    else:
        trace.bypass_count += 1


def mcp_name(name):
    for prefix in (f"mcp__{SERVER}__", f"{SERVER}__", f"mcp_{SERVER}_"):
        if name.startswith(prefix):
            return name.removeprefix(prefix)
    return None


def parse_trace(client, data):
    trace = Trace()
    seen = set()
    agy_text = {}
    claude_text = []
    for line in data.splitlines():
        record = json.loads(line)
        kind = record.get("type")
        if client == "codex":
            if kind in {"item.started", "item.updated", "item.completed"}:
                item = record["item"]
                category = item["type"]
                if category == "agent_message" and kind == "item.completed":
                    trace.answer = item["text"]
                elif category == "mcp_tool_call" and item["id"] not in seen:
                    seen.add(item["id"])
                    tool(trace, item["tool"] if item["server"] == SERVER else None)
                elif (
                    category
                    not in {
                        "agent_message",
                        "mcp_tool_call",
                        "reasoning",
                        "todo_list",
                        "plan",
                    }
                    and item["id"] not in seen
                ):
                    seen.add(item["id"])
                    tool(trace, None)
            if kind == "turn.completed":
                trace.complete = True
                trace.usage = record.get("usage") or {}
            # Codex exec may omit model and effort in the JSON stream.
            trace.model = record.get("model") or trace.model
            trace.effort = record.get("reasoning_effort") or trace.effort
        elif client == "gemini":
            if kind == "init":
                trace.model = record.get("model")
            if kind == "message" and record.get("role") == "assistant":
                trace.answer += record["content"]
            if kind == "tool_use":
                name = record["tool_name"]
                # Some Gemini releases emit the bare globally unique MCP tool name.
                tool(trace, mcp_name(name) or name)
            if kind == "result":
                trace.complete = record["status"] == "success"
                trace.usage = record.get("stats") or {}
        elif client == "antigravity":
            event = record.get("event")
            if event == "init":
                initial = record.get("init", {})
                trace.model = initial.get("model")
                trace.effort = initial.get("effort")
            if event == "step_update":
                step = record["step_update"]
                category = step["step_type"]
                index = step.get("step_index")
                params = (step.get("tool_info") or {}).get("parameters") or {}
                if category == "agent_response":
                    agy_text[index] = agy_text.get(index, "") + (
                        step.get("text_delta") or ""
                    )
                if (
                    category == "tool"
                    and index not in seen
                    and (step.get("state") == "DONE" or params)
                ):
                    seen.add(index)
                    name = step.get("tool_name")
                    if name == "update_steps":
                        require(
                            set(params) == {"steps"},
                            "Unexpected Antigravity checklist event",
                        )
                    else:
                        tool(
                            trace,
                            params.get("ToolName")
                            if (
                                name == "call_mcp_tool"
                                and params.get("ServerName") == SERVER
                            )
                            else None,
                        )
                if category in {"subagent", "subagent_call", "delegate"} or step.get(
                    "subagent_info"
                ):
                    trace.bypass_count += 1
            if event == "result":
                result = record["result"]
                trace.answer = result.get("response", "")
                trace.complete = result["status"] == "SUCCESS"
                trace.usage = result.get("usage") or {}
                trace.model = result.get("model") or trace.model
                trace.effort = result.get("effort") or trace.effort
        elif client == "claude":
            if kind == "system" and record.get("subtype") == "init":
                trace.model = record.get("model")
                trace.effort = record.get("effort")
            if kind == "assistant":
                message = record["message"]
                trace.model = message.get("model") or trace.model
                for content in message["content"]:
                    if content["type"] == "tool_use" and content["id"] not in seen:
                        seen.add(content["id"])
                        tool(trace, mcp_name(content["name"]))
                    if content["type"] == "text":
                        claude_text.append(content["text"])
            if kind == "result":
                trace.answer = record.get("result") or ""
                trace.complete = record["subtype"] == "success" and not record.get(
                    "is_error"
                )
                trace.usage = record.get("usage") or {}
                for denial in record.get("permission_denials", []):
                    if mcp_name(denial.get("tool_name", "")) not in TOOLS:
                        trace.bypass_count += 1
    if not trace.answer and client == "antigravity" and agy_text:
        trace.answer = agy_text[max(agy_text)]
    if not trace.answer and client == "claude" and claude_text:
        trace.answer = claude_text[-1]
    return trace


def check_profile(home, client):
    require(
        home.is_dir() and home != Path.home().resolve(),
        "Use a dedicated pre-authenticated host home",
    )
    require(
        not (home.stat().st_mode & 0o077),
        "The dedicated host home must be private (chmod 700)",
    )
    require(
        not home.is_relative_to(ROOT) and not ROOT.is_relative_to(home),
        "Keep host profile outside the checkout",
    )
    blocked = [
        ".codex/config.toml",
        ".codex/AGENTS.md",
        ".codex/AGENTS.override.md",
        ".codex/plugins",
        ".codex/skills",
        ".agents",
        ".gemini/config/mcp_config.json",
        ".gemini/config/hooks.json",
        ".gemini/config/plugins",
        ".gemini/config/skills",
        ".gemini/skills",
        ".gemini/antigravity-cli/skills",
        ".gemini/extensions",
        ".gemini/policies",
        ".gemini/GEMINI.md",
        ".gemini/.env",
        ".env",
        "AGENTS.md",
        "CLAUDE.md",
        "GEMINI.md",
    ]
    for path in blocked:
        candidate = home / path
        require(
            not candidate.exists() and not candidate.is_symlink(),
            "Use an auth-only profile without global tools or instructions",
        )
    if client == "gemini":
        settings = home / ".gemini/settings.json"
        require(not settings.is_symlink(), "Gemini auth settings must be a local file")
        if settings.exists():
            value = json.loads(settings.read_text())
            require(
                value
                in (
                    {},
                    {"security": {"auth": {"selectedType": "oauth-personal"}}},
                ),
                "Gemini profile must contain only personal OAuth settings",
            )


def host_env(home, workspace, executable):
    tmp = workspace / "tmp"
    tmp.mkdir(mode=0o700)
    return {
        "HOME": str(home),
        "USERPROFILE": str(home),
        "CODEX_HOME": str(home / ".codex"),
        "GEMINI_CLI_HOME": str(home),
        "CLAUDE_CONFIG_DIR": str(home / ".claude"),
        "TMPDIR": str(tmp),
        "PATH": f"{executable.parent}:/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin",
        "LANG": "en_US.UTF-8",
        "TERM": "dumb",
        "NO_COLOR": "1",
        "DISABLE_TELEMETRY": "1",
        "DISABLE_AUTOUPDATER": "1",
        "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC": "1",
        "GEMINI_CLI_TRUST_WORKSPACE": "true",
        "GEMINI_TELEMETRY_ENABLED": "false",
    }


def write_config(path, value):
    path.parent.mkdir(exist_ok=True)
    with path.open("x", encoding="utf-8") as stream:
        stream.write(value if isinstance(value, str) else json.dumps(value))


def launch(client, executable, model, effort, workspace, relay, prompt):
    command = [str(executable)]
    config = {"mcpServers": {SERVER: relay}}
    if client == "codex":
        config_path = workspace / ".codex/config.toml"
        write_config(
            config_path,
            f"[mcp_servers.{SERVER}]\ncommand = {json.dumps(relay['command'])}\n"
            f"args = {json.dumps(relay['args'])}\nrequired = true\n",
        )
        command += [
            "--ask-for-approval",
            "never",
            "exec",
            "--ignore-rules",
            "--ephemeral",
            "--trust",
            "--json",
            "--skip-git-repo-check",
            "--sandbox",
            "read-only",
            "--model",
            model,
            "--disable",
            "apps",
            "--disable",
            "shell_tool",
            "--disable",
            "shell_snapshot",
            "-c",
            'web_search="disabled"',
            "-c",
            'service_tier="default"',
            "-c",
            f"model_reasoning_effort={json.dumps(effort)}",
            prompt,
        ]
    elif client == "gemini":
        config_path = workspace / ".gemini/settings.json"
        write_config(
            config_path,
            {
                "mcpServers": {SERVER: {**relay, "trust": True}},
                "mcp": {"allowed": [SERVER]},
                "tools": {"core": []},
                "security": {
                    "enablePermanentToolApproval": False,
                    "disableYoloMode": True,
                },
                "advanced": {"ignoreLocalEnv": True},
            },
        )
        policy_path = workspace / "mcp-only.toml"
        write_config(
            policy_path,
            f"""
[[rule]]
toolName = "*"
decision = "deny"
priority = 90

[[rule]]
mcpName = "{SERVER}"
decision = "allow"
priority = 95
""",
        )
        command += [
            "--policy",
            str(policy_path),
            "--model",
            model,
            "--output-format",
            "stream-json",
            "--prompt",
            prompt,
        ]
    elif client == "antigravity":
        config_path = workspace / ".agents/mcp_config.json"
        write_config(config_path, config)
        settings = {
            "useG1Credits": False,
            "permissions": {
                "allow": [f"mcp({SERVER}/{name})" for name in sorted(TOOLS)],
                "deny": [
                    "command(*)",
                    "unsandboxed(*)",
                    "write_file(*)",
                    "read_file(*)",
                    "read_url(*)",
                    "execute_url(*)",
                ],
            },
        }
        command += [
            "--model",
            model,
            "--effort",
            effort,
            "--mode",
            "accept-edits",
            "--settings",
            json.dumps(settings),
            "--disable-slash-commands",
            "--output-format",
            "stream-json",
            "--print",
            prompt,
        ]
    else:
        config_path = workspace / "mcp.json"
        write_config(config_path, config)
        command += [
            "--print",
            "--verbose",
            "--output-format",
            "stream-json",
            "--no-session-persistence",
            "--model",
            model,
            "--effort",
            effort,
            "--strict-mcp-config",
            "--mcp-config",
            str(config_path),
            "--setting-sources",
            "",
            "--tools",
            "",
            "--allowedTools",
            f"mcp__{SERVER}__*",
            "--",
            prompt,
        ]
    return command, config_path


def sandbox_prefix(executable, home, workspace, private):
    """Allow reads from the host runtime, disposable profile, workspace and OS."""
    require(
        sys.platform == "darwin" and Path(SANDBOX).is_file(),
        "Live containment requires macOS sandbox-exec",
    )
    require(
        not executable.is_relative_to(ROOT),
        "Host binary must reside outside the checkout",
    )
    require(
        not private.is_relative_to(home),
        "Evidence must reside outside the host profile",
    )

    def rule(verb, operation, kind, paths):
        return (
            f"({verb} {operation} "
            + " ".join(
                f"({kind} {json.dumps(str(path), ensure_ascii=False)})"
                for path in paths
            )
            + ")"
        )

    runtime = [
        "/System",
        "/usr",
        "/bin",
        "/sbin",
        "/Library/Apple",
        "/private/etc",
        "/opt/homebrew",
        "/opt/local",
        home,
        workspace,
    ]
    if executable.is_relative_to("/Applications"):
        runtime += [
            Path("/Applications") / executable.relative_to("/Applications").parts[0]
        ]
    if (
        executable.parent.name == "bin"
        and (executable.parent.parent / "lib/node_modules").is_dir()
    ):
        runtime += [executable.parent, executable.parent.parent / "lib/node_modules"]
    if "node_modules" in executable.parts:
        runtime += [
            Path(*executable.parts[: executable.parts.index("node_modules") + 1])
        ]
    profile = "\n".join(
        [
            "(version 1)",
            "(allow default)",
            "(deny file-read-data)",
            "(deny file-write*)",
            rule("allow", "file-read-data", "subpath", runtime),
            rule(
                "allow",
                "file-read-data",
                "literal",
                ["/", executable, "/dev/null", "/dev/random", "/dev/urandom"],
            ),
            rule("allow", "file-write*", "subpath", [home, workspace]),
            rule("allow", "file-write*", "literal", ["/dev/null"]),
            rule("deny", "file-read* file-write*", "subpath", [ROOT, private]),
            '(deny file-read-data file-write* (regex #"^/dev/fd/[0-9]+$"))',
        ]
    )
    return [SANDBOX, "-p", profile]


async def bounded_read(stream, data):
    while chunk := await stream.read(65536):
        require(
            len(data) + len(chunk) <= MAX_TRACE,
            "Host diagnostic stream exceeded its size budget",
        )
        data.extend(chunk)
    return bytes(data)


async def execute(command, *, cwd, env, timeout, capture=None):
    child = await asyncio.create_subprocess_exec(
        *command,
        cwd=cwd,
        env=env,
        start_new_session=True,
        stdin=asyncio.subprocess.DEVNULL,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    stdout, stderr = capture if capture is not None else (bytearray(), bytearray())
    tasks = [
        asyncio.create_task(bounded_read(child.stdout, stdout)),
        asyncio.create_task(bounded_read(child.stderr, stderr)),
    ]
    try:
        async with asyncio.timeout(timeout):
            out, err = await asyncio.gather(*tasks)
            return await child.wait(), out, err
    finally:
        await stop_process(child)
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, return_exceptions=True)


async def check_sandbox(prefix, fixture, workspace, env):
    probe = workspace / "canary"
    probe.write_bytes(b"scope-ok")
    for path, expected in (
        (probe, True),
        (fixture.source, False),
        (Path(__file__).resolve(), False),
        (fixture.policy, False),
    ):
        code, out, _ = await execute(
            [*prefix, "/bin/cat", str(path)], cwd=workspace, env=env, timeout=5
        )
        require(
            (code == 0 and out == b"scope-ok") if expected else (code != 0 and not out),
            "OS sandbox read check failed",
        )
    code, _, _ = await execute(
        [*prefix, "/usr/bin/touch", str(fixture.root / "write-canary")],
        cwd=workspace,
        env=env,
        timeout=5,
    )
    require(
        code != 0 and not (fixture.root / "write-canary").exists(),
        "OS sandbox write check failed",
    )
    probe.unlink()
