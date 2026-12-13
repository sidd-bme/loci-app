// Package authority comes only from the app's sealed resources. An offline
// file supplies compressed bytes, never a key, a hook, a path or a URL.
import { createHash, createPublicKey, verify } from "node:crypto";
import path from "node:path";

export const runtimeSchema = "loci.worker-distribution/v1";
export const engineAbi = "loci.worker-stdio/1";
export const frameBytes = 1024 * 1024;
export const sha256 = (value: string | Buffer) => createHash("sha256").update(value).digest("hex");
const digest = /^[0-9a-f]{64}$/;
export type WorkerFile = { path: string; size: number; sha256: string; executable: boolean; offset: number; packed: number };
export type WorkerLink = { path: string; link: string };
export type WorkerEntry = WorkerFile | WorkerLink;
export interface RuntimeRelease {
  schema: typeof runtimeSchema;
  generation: number;
  build: number;
  platform: string;
  arch: string;
  abi: typeof engineAbi;
  expires: string;
  components: Array<{ id: string; requires: string[]; conflicts: string[] }>;
  features: string[];
  licenses: string[];
  selfTest: "local-torch";
  artifact: { sizeBytes: number; sha256: string; url: string | null; installedBytes: number };
  entries: WorkerEntry[];
}
type Host = { platform: string; arch: string; build: number; minimumGeneration?: number };
const invalid = (): never => { throw new Error("The runtime catalog is invalid or incompatible with this build."); };
function bounded(value: number, limit: number) { return Number.isSafeInteger(value) && value >= 0 && value <= limit; }
function member(value: string) {
  if (typeof value !== "string" || !value || value.length > 800 || value !== value.normalize("NFC")) return false;
  return !value.split("/").some(part => !part || /[ .]$|[<>:"\\|?*\x00-\x1f]/u.test(part) ||
    /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(part));
}
export function validateComponents(components: RuntimeRelease["components"]) {
  if (!Array.isArray(components) || components.length > 64) invalid();
  const byId = new Map(components.map(c => [c.id, c]));
  if (byId.size !== components.length || !byId.has("core") || !byId.has("local-torch")) invalid();
  const seen = new Set<string>(), active = new Set<string>();
  function visit(id: string) {
    if (seen.has(id)) return;
    const c = byId.get(id);
    if (!c || !/^[a-z][a-z0-9-]{0,62}$/.test(id) || active.has(id) ||
        !Array.isArray(c.requires) || !Array.isArray(c.conflicts) ||
        c.conflicts.some(key => byId.has(key))) return invalid();
    active.add(id);
    c.requires.forEach(visit);
    active.delete(id);
    seen.add(id);
  }
  byId.forEach(c => visit(c.id));
  if (!byId.get("local-torch")?.requires.includes("core") || byId.get("core")?.requires.length) invalid();
}

// Verify the exact signed bytes. The signed catalog is also pinned to this
// edition of the app. A newer app can rotate keys without trusting the cache.
export function readRuntimeRelease(rootText: string, catalogText: string, host: Host): RuntimeRelease {
  if (rootText.length > 16_384 || catalogText.length > 12 * 1024 ** 2) invalid();
  const root = JSON.parse(rootText);
  if (root.schema !== "loci.worker-root/v1" || !Array.isArray(root.keys) || root.keys.length > 8 ||
      !bounded(root.minimumGeneration, Number.MAX_SAFE_INTEGER) || root.minimumGeneration < 1 ||
      root.catalogSha256 !== sha256(catalogText)) invalid();
  const envelope = JSON.parse(catalogText);
  const key = root.keys.find((candidate: { id: string }) => candidate.id === envelope.keyId);
  if (!key || sha256(key.spki) !== key.id || typeof envelope.payload !== "string" || typeof envelope.signature !== "string") invalid();
  const pk = createPublicKey({ key: Buffer.from(key.spki, "base64"), format: "der", type: "spki" });
  if (pk.asymmetricKeyType !== "ed25519" ||
      !verify(null, Buffer.from(envelope.payload), pk, Buffer.from(envelope.signature, "base64")))
    throw new Error("The runtime catalog signature could not be verified.");
  const release: RuntimeRelease = JSON.parse(envelope.payload);
  if (release.schema !== runtimeSchema || release.abi !== engineAbi ||
      release.platform !== host.platform || release.arch !== host.arch || release.build !== host.build ||
      !Number.isSafeInteger(release.generation) || release.generation < Math.max(root.minimumGeneration, host.minimumGeneration ?? 1) ||
      !Number.isFinite(Date.parse(release.expires)) || release.selfTest !== "local-torch" ||
      !Array.isArray(release.features) || !release.features.includes("local-torch") ||
      !Array.isArray(release.licenses) || !release.licenses.length ||
      !release.licenses.every(s => typeof s === "string" && s.length > 0 && s.length < 256)) invalid();
  validateComponents(release.components);
  const artifact = release.artifact;
  if (!artifact || !digest.test(artifact.sha256) || !bounded(artifact.sizeBytes, 4 * 1024 ** 3) ||
      !bounded(artifact.installedBytes, 8 * 1024 ** 3) || !artifact.sizeBytes ||
      !Array.isArray(release.entries) || release.entries.length > 30_000) invalid();
  if (artifact.url !== null) {
    const url = new URL(artifact.url);
    if (url.protocol !== "https:" || url.username || url.password || url.hash) invalid();
  }
  const names = new Map<string, WorkerEntry>();
  let bytes = 0, offset = 0;
  const executable = host.platform === "win32" ? "loci-engine.exe" : "loci-engine";
  for (const file of release.entries) {
    if (!member(file.path) || names.has(file.path.toLowerCase()) ||
        (file.path !== executable && !file.path.startsWith("_internal/"))) invalid();
    names.set(file.path.toLowerCase(), file);
    if ("link" in file) {
      if (!member(file.link) || host.platform === "win32") invalid();
      continue;
    }
    if (typeof file.executable !== "boolean" || !digest.test(file.sha256) ||
        !bounded(file.size, 2 * 1024 ** 3) || !bounded(file.packed, artifact.sizeBytes) ||
        file.offset !== offset || (file.size === 0) !== (file.packed === 0)) invalid();
    bytes += file.size;
    offset += file.packed;
  }
  const binary = names.get(executable);
  if (!binary || !("executable" in binary) || !binary.executable || !binary.size ||
      bytes !== artifact.installedBytes || offset !== artifact.sizeBytes) invalid();
  for (const file of release.entries) {
    for (let parent = path.posix.dirname(file.path); parent !== "."; parent = path.posix.dirname(parent))
      if (names.has(parent.toLowerCase())) invalid();
    if ("link" in file) {
      const target = path.posix.join(path.posix.dirname(file.path), file.link);
      const original = names.get(target.toLowerCase());
      if (!original || "link" in original || original.path !== target) invalid();
    }
  }
  return release;
}
