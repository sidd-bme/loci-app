/** Run real model turns in the Codex app-server using a generated local Loci MCP grant. */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createWriteStream } from "node:fs";
import { createInterface } from "node:readline";

export async function startCodexHost({ executable, workspace, serverId, server, transcript }) {
  const child = spawn(executable, ["app-server", "--listen", "stdio://"], {
    cwd: workspace,
    stdio: ["pipe", "pipe", "pipe"],
  });
  const exited = once(child, "close");
  exited.catch(() => {});
  const trace = createWriteStream(transcript, { flags: "wx", mode: 0o600 });
  child.stderr.on("data", (chunk) => trace.write(JSON.stringify({ stderr: String(chunk) }) + "\n"));
  child.stdin.on("error", () => {});
  const lines = createInterface({ input: child.stdout });
  const pending = new Map();
  const turns = new Map();
  let sequence = 0;
  let transportError;
  const send = (message) => child.stdin.write(JSON.stringify(message) + "\n");
  lines.on("line", (line) => {
    trace.write(line + "\n");
    try {
      const message = JSON.parse(line);
      if ("id" in message) {
        if (message.method) {
          send({ id: message.id, error: { code: -32601, message: "Unexpected server request in local MCP QA" } });
        } else {
          const response = pending.get(message.id);
          if (message.error) response?.reject(new Error(JSON.stringify(message.error)));
          else response?.resolve(message.result);
        }
        return;
      }
      if (!["item/started", "item/completed", "turn/completed"].includes(message.method)) return;
      const turnId = message.params.turnId ?? message.params.turn.id;
      const notifications = turns.get(turnId) ?? [];
      notifications.push(message);
      turns.set(turnId, notifications);
      if (message.method === "turn/completed") lines.emit("turn-completed", turnId);
    } catch (error) {
      transportError = error;
      for (const { reject } of pending.values()) reject(error);
    }
  });

  async function request(method, params) {
    if (transportError) throw transportError;
    const id = ++sequence;
    const signal = AbortSignal.timeout(60_000);
    try {
      return await Promise.race([
        new Promise((resolve, reject) => {
          pending.set(id, { resolve, reject });
          send({ method, id, params });
        }),
        once(signal, "abort").then(() => { throw new Error(`Codex request timed out: ${method}`); }),
        exited.then(() => { throw new Error(`Codex exited during ${method}`); }),
      ]);
    } finally {
      pending.delete(id);
    }
  }

  async function close() {
    child.stdin.end();
    const signal = AbortSignal.timeout(10_000);
    await Promise.race([exited, once(signal, "abort").then(async () => {
      child.kill();
      await exited;
    })]);
    trace.end();
  }

  try {
    const init = await request("initialize", {
      clientInfo: { name: "loci-qa-host", title: "Loci QA Host", version: "1.0.0" },
      capabilities: { experimentalApi: true },
    });
    send({ method: "initialized" });
    const thread = await request("thread/start", {
      cwd: workspace,
      config: { mcp_servers: { [serverId]: server }, features: { apps: false, web_search_request: false } },
      sandbox: "read-only",
      approvalPolicy: "never",
      ephemeral: true,
      developerInstructions: "This QA turn may use only Loci MCP tools for the public BBBC034 fixture. Use no shell, app, filesystem, web, or other connector tools.",
    });
    const threadId = thread.thread.id;
    const inventory = await request("mcpServerStatus/list", { threadId, serverName: serverId, detail: "toolsAndAuthOnly" });
    assert.deepEqual(inventory.data.map(item => item.name), [serverId]);
    const tools = Object.keys(inventory.data[0].tools).sort();
    assert.ok(["analysis_context", "inspect_action", "submit_action"].every(name => tools.includes(name)));
    return {
      close,
      info: { host: init.userAgent, model: thread.model, tools },
      async callResponse(name, args = {}, expectedError = false) {
        const response = await request("mcpServer/tool/call", { threadId, server: serverId, tool: name, arguments: args });
        assert.equal(Boolean(response.isError), expectedError, `Unexpected Codex MCP response for ${name}`);
        return {
          is_error: Boolean(response.isError),
          structured_content: response.structuredContent ?? null,
          content: response.content.map(part => part.type === "image"
            ? { ...part, sha256: createHash("sha256").update(Buffer.from(part.data, "base64")).digest("hex") }
            : part),
        };
      },
      async call(name, args = {}) {
        const response = await this.callResponse(name, args);
        assert.ok(response.structured_content, `Missing Codex MCP response for ${name}`);
        return response.structured_content;
      },
      async turn(prompt) {
        const { turn } = await request("turn/start", { threadId, input: [{ type: "text", text: prompt }] });
        const completed = () => turns.get(turn.id)?.find(event => event.method === "turn/completed");
        const signal = AbortSignal.timeout(120_000);
        while (!completed()) {
          await Promise.race([
            once(lines, "turn-completed"),
            once(signal, "abort").then(() => { throw new Error("Codex model turn timed out"); }),
            exited.then(() => { throw new Error("Codex exited during model turn"); }),
          ]);
        }
        assert.equal(completed().params.turn.status, "completed", JSON.stringify(completed().params.turn.error));
        const items = turns.get(turn.id).filter(event => event.method === "item/completed").map(event => event.params.item);
        const calls = items.filter(item => item.type === "mcpToolCall");
        assert.ok(calls.length > 0 && calls.every(item => item.server === serverId), "The model must use the exact Loci MCP grant");
        assert.ok(items.every(item => ["userMessage", "agentMessage", "reasoning", "mcpToolCall", "plan", "contextCompaction"].includes(item.type)),
          "Only model text and scoped MCP calls may run in the host");
        return calls;
      },
    };
  } catch (error) {
    await close();
    throw error;
  }
}
