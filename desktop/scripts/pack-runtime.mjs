/** Build an offline worker pack and a catalog for inclusion in the same core app.
 * Node 24. The default one-use development signing key never leaves memory.
 * Keep a separately issued trust root for a release distribution.
 */
import { generateKeyPairSync, sign, createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { gzipSync } from "node:zlib";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { runtimeSchema, frameBytes, engineAbi, readRuntimeRelease, sha256 } from "../src/main/runtime-catalog.ts";

export function sealCatalog(release, keys = generateKeyPairSync("ed25519")) {
  const payload = JSON.stringify(release);
  const spki = keys.publicKey.export({ type: "spki", format: "der" }).toString("base64");
  const keyId = sha256(spki);
  const signature = sign(null, Buffer.from(payload), keys.privateKey).toString("base64");
  const catalog = JSON.stringify({ payload, keyId, signature });
  const root = JSON.stringify({ schema: "loci.worker-root/v1", minimumGeneration: release.generation,
    keys: [{ id: keyId, spki }], catalogSha256: sha256(catalog) });
  return { catalog, root };
}

export async function packRuntime(worker, output, host, expires, url = null) {
  await fs.mkdir(output, { mode: 0o700 });
  const entries = [], streamHash = createHash("sha256");
  let installedBytes = 0, offset = 0;
  const filename = path.join(output, "local-torch.locipack");
  const archive = await fs.open(filename, "wx", 0o600);
  async function write(buffer) {
    streamHash.update(buffer);
    let written = 0;
    while (written < buffer.length) {
      const result = await archive.write(buffer, written, buffer.length - written);
      if (!result.bytesWritten) throw new Error("Incomplete runtime pack write.");
      written += result.bytesWritten;
    }
    offset += written;
  }
  async function visit(relative) {
    const absolute = path.join(worker, relative);
    const stat = await fs.lstat(absolute);
    if (stat.isDirectory()) {
      for (const child of (await fs.readdir(absolute)).sort()) {
        if (child !== ".DS_Store") await visit(path.posix.join(relative, child));
      }
    } else if (stat.isSymbolicLink()) {
      entries.push({ path: relative, link: await fs.readlink(absolute) });
    } else if (stat.isFile()) {
      const start = offset, hash = createHash("sha256");
      const input = await fs.open(absolute, "r");
      let size = 0;
      try {
        const buffer = Buffer.allocUnsafe(frameBytes);
        while (size < stat.size) {
          const { bytesRead } = await input.read(buffer, 0, Math.min(frameBytes, stat.size - size));
          if (!bytesRead) throw new Error("The frozen worker changed during packaging.");
          const raw = buffer.subarray(0, bytesRead);
          hash.update(raw);
          const frame = gzipSync(raw, { level: 5 });
          const header = Buffer.alloc(4);
          header.writeUInt32LE(frame.length);
          await write(header);
          await write(frame);
          size += bytesRead;
        }
      } finally { await input.close(); }
      entries.push({ path: relative, size, sha256: hash.digest("hex"), offset: start, packed: offset - start,
        executable: Boolean(stat.mode & 0o111) || relative === "loci-engine.exe" });
      installedBytes += size;
    } else throw new Error("A worker package can include only regular files and internal library links.");
  }
  try { await visit(""); await archive.sync(); } finally { await archive.close(); }
  const release = {
    schema: runtimeSchema, abi: engineAbi, platform: host.platform, arch: host.arch,
    build: host.build, generation: host.build, expires, selfTest: "local-torch",
    components: [{ id: "core", requires: [], conflicts: [] }, { id: "local-torch", requires: ["core"], conflicts: [] }],
    features: ["local-torch", "cellpose", ...(entries.some(entry => entry.path.startsWith("_internal/bioimage_cpp/")) ? ["livecell"] : [])],
    licenses: ["Loci · Apache-2.0", "PyTorch and torchvision · BSD-3-Clause", "Cellpose · BSD-3-Clause", "Bundled third-party notices apply. Model terms are separate."],
    artifact: { sizeBytes: offset, sha256: streamHash.digest("hex"), url, installedBytes }, entries,
  };
  const { root, catalog } = sealCatalog(release);
  readRuntimeRelease(root, catalog, host);
  await fs.writeFile(path.join(output, "runtime-catalog.json"), catalog, { flag: "wx" });
  await fs.writeFile(path.join(output, "runtime-trust.json"), root, { flag: "wx" });
  return release;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { worker: { type: "string" }, output: { type: "string" }, url: { type: "string" } } });
  if (!values.worker || !values.output) throw new Error("Specify --worker FULL_FROZEN_DIRECTORY --output NEW_DIRECTORY");
  const { buildNumber: build } = JSON.parse(await fs.readFile(new URL("../development-build.json", import.meta.url)));
  const release = await packRuntime(path.resolve(values.worker), path.resolve(values.output),
    { platform: process.platform, arch: process.arch, build }, new Date(Date.now() + 180 * 86400000).toISOString(), values.url);
  console.log(JSON.stringify({ build, files: release.entries.length, ...release.artifact }));
}
