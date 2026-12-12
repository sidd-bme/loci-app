// Run with Node 24 and Python 3 on PATH. Writes one JSON receipt to stdout.
// This isolates a single grid. Neither the worker protocol nor Electron is changed.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { cpus } from "node:os";

// Same nearest-neighbour uint16 grid as the packaged volume-displays QA fixture.
const grid = {
  dimensions_xyz: [160, 160, 128], scalar_type: "uint16", byte_length: 160 * 160 * 128 * 2,
  data_sha256: "443545e2da2c7f771ca9866fefa2ca8f9a0f977eb76dc156a52641921985b63a",
};
const worker = String.raw`
import array, base64, hashlib, json, struct, sys

xy = [round(i * 319 / 159) for i in range(160)]
zs = [round(i * 255 / 127) for i in range(128)]
values = array.array("H", (
    ((x*19 + y*37 + z*137) % 49152) + 12000 * ((x-170)**2 + (y-138)**2 + (z-164)**2 < 61**2)
    for z in zs for y in xy for x in xy
))
if sys.byteorder != "little":
    values.byteswap()
raw = memoryview(values).cast("B")
sys.stdout.reconfigure(newline="\n")

def write_all(data):
    view = memoryview(data)
    while view:
        n = sys.stdout.buffer.write(view)
        if not n:
            raise BrokenPipeError
        view = view[n:]

for line in sys.stdin:
    req = json.loads(line)
    info = dict(dimensions_xyz=[160,160,128], scalar_type="uint16", byte_length=len(raw),
                data_sha256=hashlib.sha256(raw).hexdigest())
    response = dict(id=req["id"], result=dict(context=info))
    if req["mode"] == "json":
        info["data_base64"] = base64.b64encode(raw).decode("ascii")
        print(json.dumps(response, separators=(",", ":")), flush=True)
    else:
        header = json.dumps(response, separators=(",", ":")).encode("ascii")
        write_all(struct.pack(">I", len(header)) + header)
        write_all(raw)
    del response, info
`;

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const base64Size = 4 * Math.ceil(grid.byte_length / 3);
const samples = { json: [], binary: [] };
const python = process.platform === "win32" ? "python" : "python3";
const pythonVersion = execFileSync(python, ["-I", "--version"], { encoding: "utf8", timeout: 5_000 }).trim();
const child = spawn(python, ["-I", "-u", "-c", worker], { stdio: ["pipe", "pipe", "inherit"], timeout: 60_000 });
const closed = once(child, "close");
const stream = child.stdout[Symbol.asyncIterator]();

async function sample(id, mode) {
  const json = mode === "json";
  const envelope = { id, result: { context: grid } };
  const headerSize = Buffer.byteLength(JSON.stringify(envelope));
  const wireBytes = headerSize + (json ? Buffer.byteLength(',"data_base64":""\n') + base64Size : 4 + grid.byte_length);
  const request = JSON.stringify({ id, mode }) + "\n";
  const start = performance.now();
  child.stdin.write(request);
  // One outstanding request. Copy incoming segments as the desktop client does.
  // Exact fixture sizes bound reads even for a damaged frame or missing newline.
  const chunks = [];
  let received = 0;
  while (received < wireBytes) {
    const { done, value } = await stream.next();
    assert(!done, "Truncated grid response");
    received += value.length;
    assert(received <= wireBytes, "Oversized grid response");
    if (json) assert.equal(value.indexOf(0x0a), received === wireBytes ? value.length - 1 : -1);
    chunks.push(Buffer.from(value));
  }
  const frame = Buffer.concat(chunks, received);
  if (!json) assert.equal(frame.readUInt32BE(), headerSize);
  const message = JSON.parse(json ? frame.toString("utf8", 0, received - 1) : frame.toString("utf8", 4, 4 + headerSize));
  const context = message.result.context;
  if (json) assert.equal(context.data_base64.length, base64Size);
  const raw = json ? Buffer.from(context.data_base64, "base64") : frame.subarray(4 + headerSize);
  const digest = sha256(raw);
  const elapsed = performance.now() - start;
  if (json) delete context.data_base64;
  assert.deepEqual(message, envelope);
  assert.equal(raw.length, grid.byte_length);
  assert.equal(digest, grid.data_sha256);
  return { wire_bytes: received, elapsed_ms: elapsed };
}

try {
  let id = 100; // fixed-width IDs keep the envelope length constant
  for (let pair = 0; pair < 12; pair++) {
    for (const mode of pair % 2 === 0 ? ["json", "binary"] : ["binary", "json"]) {
      const result = await sample(id++, mode);
      if (pair >= 2) samples[mode].push(result);
    }
  }
  child.stdin.end();
  assert((await stream.next()).done, "Unexpected trailing bytes");
  assert.deepEqual(await closed, [0, null]);
} finally {
  if (child.exitCode === null) child.kill();
}

function summarize(rows) {
  const times = rows.map(row => row.elapsed_ms).sort((a, b) => a - b);
  const mid = times.length / 2;
  return { wire_bytes: rows[0].wire_bytes, median_ms: (times[mid - 1] + times[mid]) / 2, samples_ms: rows.map(row => row.elapsed_ms) };
}

console.log(JSON.stringify({
  harness_sha256: sha256(readFileSync(import.meta.filename)),
  cpu: cpus()[0].model, platform: process.platform, arch: process.arch, node: process.version, python: pythonVersion,
  grid, warmup_pairs: 2, order: "Alternating JSON first and binary first",
  scope: "One warm Python process. From request write through Python hash and encoding, pipe transfer, Node parsing, decoding and SHA-256.",
  limits: "Reduced metadata. Node Buffer decoding. Excludes source reads, Electron IPC, renderer, GPU and display latency.",
  json: { framing: "Compact JSON with base64 followed by LF", ...summarize(samples.json) },
  binary: { framing: "Uint32 BE header length, compact JSON header, raw bytes", ...summarize(samples.binary) },
}, null, 2));
