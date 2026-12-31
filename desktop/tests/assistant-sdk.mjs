import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";

// Reuse the same official Python SDK controller as agent-sessions.qa.mjs. The
// caller verifies the exact generated command and arguments before spawning it.
export function startSdk(python, helper, worker, policy, name, modelHome) {
  const child = spawn(python, [helper, "serve", worker, policy, "--client-name", name, ...(modelHome ? ["--model-home", modelHome] : [])],
    { stdio: ["pipe", "pipe", "pipe"] });
  let diagnostic = "";
  child.stderr.setEncoding("utf8").on("data", (text) => { diagnostic = (diagnostic + text).slice(-4096); });
  child.stdin.on("error", () => {}); // A write callback or the close event reports a dead controller.
  const exited = once(child, "close");
  exited.catch(() => {});
  const responses = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let nextId = 0;
  let pending = false;
  async function read() {
    const signal = AbortSignal.timeout(30_000);
    const result = await Promise.race([
      responses.next(),
      once(signal, "abort").then(() => { throw new Error("MCP controller response timed out"); }),
      exited.then(() => { throw new Error(`MCP controller exited before returning a response: ${diagnostic}`); }),
    ]);
    assert.equal(result.done, false, "MCP controller ended its response stream");
    return JSON.parse(result.value);
  }
  async function request(message) {
    assert.equal(pending, false, "Drive only one outstanding SDK request at a time");
    pending = true;
    try {
      const id = ++nextId;
      await new Promise((resolve, reject) => child.stdin.write(JSON.stringify({ id, ...message }) + "\n",
        (error) => error ? reject(error) : resolve()));
      const response = await read();
      assert.equal(response.id, id, "MCP controller response did not match its command");
      assert.ok(!response.controller_error, response.message ?? response.controller_error);
      return response;
    } finally {
      pending = false;
    }
  }
  return {
    read,
    request,
    async callResponse(name, args = {}, expectedError = false) {
      const response = await request({ action: "call", name, arguments: args });
      assert.equal(response.is_error, expectedError, `Unexpected MCP response for ${name}: ${JSON.stringify(response.content).slice(0, 4096)}`);
      return response;
    },
    async call(name, args = {}) {
      const response = await this.callResponse(name, args);
      assert.ok(response.structured_content, `Missing structured response: ${name}`);
      return response.structured_content;
    },
    async close() {
      // EOF also cancels a call waiting for approval. The SDK reaps its worker.
      child.stdin.end();
      const [code] = await Promise.race([exited, once(AbortSignal.timeout(10_000), "abort").then(() => {
        child.kill();
        throw new Error("MCP controller failed to close");
      })]);
      assert.equal(code, 0, "MCP controller shutdown failed");
    },
  };
}
