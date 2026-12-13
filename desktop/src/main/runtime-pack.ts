import { createHash, randomUUID } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import type { RuntimeInfo, RuntimeAction, SetupProgress } from "../shared/setup";
import { downloadModelArtifact } from "./model-download";
import { frameBytes, type RuntimeRelease, type WorkerEntry } from "./runtime-catalog";

const unpackFrame = promisify(gunzip);
const READ = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
const equalPath = (a: string, b: string) => process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
const absent = (error: unknown) => (error as NodeJS.ErrnoException)?.code === "ENOENT";
const binary = process.platform === "win32" ? "loci-engine.exe" : "loci-engine";
type Progress = (event: SetupProgress) => void;
type State = {
  schema: "loci.runtime-selection/v1"; generation: number; digest: string; slot: string | null;
  enabled: boolean; pinned: boolean;
};
export class PackError extends Error {}
const repair = () => new PackError("Runtime verification failed. Core is available. Repair from a matching pack.");
function sameIdentity(a: { dev: number; ino: number }, b: { dev: number; ino: number }) {
  return a.dev === b.dev && a.ino === b.ino;
}
export async function privateFolder(folder: string) {
  try { await fs.mkdir(folder, { mode: 0o700 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
  const stat = await fs.lstat(folder);
  if (!stat.isDirectory() || !equalPath(await fs.realpath(folder), folder) ||
      (process.platform !== "win32" && ((stat.mode & 0o022) !== 0 || stat.uid !== process.getuid?.()))) throw repair();
  return folder;
}
export async function replaceRecord(file: string, value: object) {
  const scratch = path.join(path.dirname(file), ".record-" + randomUUID());
  const stream = await fs.open(scratch, "wx", 0o600);
  try {
    try { await stream.writeFile(JSON.stringify(value)); await stream.sync(); }
    finally { await stream.close(); }
    await fs.rename(scratch, file);
  } finally { await fs.unlink(scratch).catch(() => {}); }
}
async function plain(file: string): Promise<FileHandle> {
  const before = await fs.lstat(file);
  if (!before.isFile() || before.nlink !== 1) throw repair();
  const stream = await fs.open(file, READ);
  try {
    const stat = await stream.stat();
    if (!stat.isFile() || !sameIdentity(before, stat) || stat.nlink !== 1) throw repair();
    return stream;
  } catch (error) { await stream.close(); throw error; }
}
export async function readRecord(file: string): Promise<unknown> {
  let h;
  try { h = await plain(file); }
  catch (error) { if (absent(error)) return null; throw error; }
  try {
    if ((await h.stat()).size > 16384) throw repair();
    return JSON.parse(await h.readFile("utf8"));
  } finally { await h.close(); }
}
async function hashFile(file: string, size: number, signal?: AbortSignal, notify?: (n: number) => void) {
  const h = await plain(file);
  try {
    const stat = await h.stat();
    if (stat.size !== size) throw repair();
    const hash = createHash("sha256");
    let total = 0;
    if (size) for await (const chunk of h.createReadStream({ autoClose: false, highWaterMark: frameBytes })) {
      signal?.throwIfAborted();
      if ((total += chunk.length) > size) throw repair();
      hash.update(chunk); notify?.(total);
    }
    const final = await fs.lstat(file);
    if (total !== size || !sameIdentity(stat, final) || stat.ctimeMs !== final.ctimeMs || stat.mtimeMs !== final.mtimeMs) throw repair();
    return hash.digest("hex");
  } finally { await h.close(); }
}
async function verifyTree(directory: string, release: RuntimeRelease, signal?: AbortSignal, progress?: Progress) {
  const expected = new Map<string, WorkerEntry | null>();
  for (const file of release.entries) {
    expected.set(file.path, file);
    for (let parent = path.posix.dirname(file.path); parent !== "."; parent = path.posix.dirname(parent)) expected.set(parent, null);
  }
  let received = 0;
  async function visit(folder: string, prefix: string) {
    signal?.throwIfAborted();
    const st = await fs.lstat(folder);
    if (!st.isDirectory() || (process.platform !== "win32" && (st.mode & 0o022))) throw repair();
    for (const name of await fs.readdir(folder)) {
      const key = prefix + name;
      const file = expected.get(key);
      if (file === undefined) throw repair();
      expected.delete(key);
      const dest = path.join(folder, name);
      if (file === null) await visit(dest, key + "/");
      else if ("link" in file) {
        if ((await fs.readlink(dest)) !== file.link) throw repair();
      } else {
        const mode = (await fs.lstat(dest)).mode;
        if (process.platform !== "win32" && ((mode & 0o022) || Boolean(mode & 0o111) !== file.executable)) throw repair();
        if (await hashFile(dest, file.size, signal) !== file.sha256) throw repair();
        received += file.size;
        progress?.({ phase: "checking", received, total: release.artifact.installedBytes });
      }
    }
  }
  await visit(directory, "");
  if (expected.size || received !== release.artifact.installedBytes || !equalPath(await fs.realpath(directory), directory)) throw repair();
}
async function writeAll(handle: FileHandle, data: Buffer) {
  let n = 0;
  while (n < data.length) {
    const written = await handle.write(data, n, data.length - n);
    if (!written.bytesWritten) throw repair();
    n += written.bytesWritten;
  }
}
async function readBytes(handle: FileHandle, offset: number, size: number) {
  const data = Buffer.allocUnsafe(size);
  let n = 0;
  while (n < size) {
    const read = await handle.read(data, n, size - n, offset + n);
    if (!read.bytesRead) throw repair();
    n += read.bytesRead;
  }
  return data;
}
// Each compressed frame has independent output bounds. The archive cannot
// supply a path. Only the app's authenticated member table can name a file.
async function expand(archive: string, stage: string, release: RuntimeRelease, signal: AbortSignal, progress: Progress) {
  const h = await plain(archive);
  let received = 0;
  try {
    for (const file of release.entries) {
      signal.throwIfAborted();
      const dest = path.join(stage, file.path);
      await fs.mkdir(path.dirname(dest), { recursive: true, mode: 0o700 });
      if ("link" in file) continue;
      const out = await fs.open(dest, "wx", file.executable ? 0o700 : 0o600);
      try {
        const end = file.offset + file.packed;
        let offset = file.offset, written = 0;
        while (offset < end) {
          signal.throwIfAborted();
          if (end - offset < 4) throw repair();
          const length = (await readBytes(h, offset, 4)).readUInt32LE();
          offset += 4;
          if (length < 1 || length > frameBytes + 4096 || offset + length > end || written >= file.size) throw repair();
          const data = await unpackFrame(await readBytes(h, offset, length), { maxOutputLength: Math.min(frameBytes, file.size - written) });
          offset += length;
          if (!data.length) throw repair();
          await writeAll(out, data);
          written += data.length; received += data.length;
          progress({ phase: "installing", received, total: release.artifact.installedBytes });
        }
        if (written !== file.size) throw repair();
      } finally { await out.close(); }
    }
    // All approved link targets are regular files within this private stage.
    for (const entry of release.entries) if ("link" in entry) await fs.symlink(entry.link, path.join(stage, entry.path));
  } finally { await h.close(); }
}

export class RuntimeStore {
  private state: State;
  private readonly folder: string;
  private readonly catalog: RuntimeRelease;
  private readonly probe: (exe: string, signal: AbortSignal) => Promise<void>;
  private readonly cache: string;
  private readonly record: string;
  private valid = false;
  private cached = false;
  private loaded: string | null = null;
  private issue: string | null = null;
  private active?: AbortController;
  constructor(folder: string, catalog: RuntimeRelease, probe: (exe: string, signal: AbortSignal) => Promise<void>) {
    this.folder = folder; this.catalog = catalog; this.probe = probe;
    this.cache = path.join(folder, catalog.artifact.sha256 + ".locipack");
    this.record = path.join(folder, "selection.json");
    this.state = { schema: "loci.runtime-selection/v1", digest: catalog.artifact.sha256,
      generation: catalog.generation, slot: null, enabled: false, pinned: false };
  }
  private directory(slot: string) { return path.join(this.folder, "worker-" + slot); }
  private expired() { return Date.parse(this.catalog.expires) <= Date.now(); }
  private async save(next: State) {
    await replaceRecord(this.record, next);
    this.state = next;
  }
  async open(): Promise<string | null> {
    await privateFolder(this.folder);
    const saved = await readRecord(this.record) as State | null;
    if (saved) {
      if (saved.schema !== this.state.schema || !Number.isSafeInteger(saved.generation) ||
          saved.generation > this.catalog.generation || (saved.slot !== null && !/^[0-9a-f-]{36}$/.test(saved.slot)) ||
          typeof saved.enabled !== "boolean" || typeof saved.pinned !== "boolean" ||
          (saved.generation === this.catalog.generation && saved.digest !== this.state.digest)) throw repair();
      if (saved.digest === this.state.digest) {
        this.state = { ...saved, generation: this.catalog.generation };
        if (saved.generation < this.catalog.generation && !this.expired()) await this.save(this.state);
      }
      else if (saved.enabled) this.issue = "A new worker is available for this build. The previous version is retained.";
    }
    try { this.cached = (await fs.lstat(this.cache)).isFile(); } catch (error) { if (!absent(error)) throw error; }
    if (!this.state.slot) return null;
    const directory = this.directory(this.state.slot);
    try {
      await verifyTree(directory, this.catalog);
      this.valid = true;
      if (this.state.enabled) {
        const executable = path.join(directory, binary);
        await this.probe(executable, new AbortController().signal);
        this.loaded = this.state.slot;
        return executable;
      }
    } catch { this.valid = false; this.issue = "The optional worker could not be verified. Core is active. Repair the installation."; }
    return null;
  }
  async info(): Promise<RuntimeInfo> {
    const artifact = this.catalog.artifact;
    const stat = await fs.statfs(this.folder);
    const retained = (await fs.readdir(this.folder, { withFileTypes: true })).filter(item =>
      item.isDirectory() && /^worker-[0-9a-f-]{36}$/.test(item.name) &&
      item.name !== "worker-" + this.state.slot && item.name !== "worker-" + this.loaded).length;
    const required = artifact.installedBytes + (this.cached ? 0 : artifact.sizeBytes) +
      this.catalog.entries.length * Math.max(stat.bsize, 4096) + 32 * 1024 ** 2;
    return { version: this.catalog.generation, installed: this.valid, enabled: this.state.enabled && this.valid,
      running: this.loaded !== null, bundled: false, pinned: this.state.pinned,
      availableBytes: stat.bavail * stat.bsize, downloadBytes: artifact.sizeBytes, installedBytes: artifact.installedBytes,
      retained, requiredBytes: required, cached: this.cached, online: Boolean(artifact.url), licenses: this.catalog.licenses,
      issue: this.issue ?? (this.expired() ? "This catalog has expired. Update Loci before installing new packages." : null) };
  }
  cancel() { this.active?.abort(); }
  busy() { return !!this.active; }
  async apply(action: RuntimeAction, localFile: string | null, onProgress: Progress) {
    if (this.active) throw new PackError("Wait for the current setup task to finish.");
    const abort = new AbortController();
    this.active = abort;
    let last = 0, phase = "";
    const progress: Progress = event => {
      const now = Date.now();
      if (event.phase !== phase || now - last > 100 || event.received === event.total) {
        onProgress(event); phase = event.phase; last = now;
      }
    };
    try {
      await privateFolder(this.folder);
      await this.change(action, localFile, abort.signal, progress);
      return await this.info();
    } finally { this.active = undefined; }
  }
  private async change(action: RuntimeAction, localFile: string | null, signal: AbortSignal, progress: Progress) {
    const state = this.state;
    if (action === "disable") return this.save({ ...state, enabled: false });
    if (action === "pin" || action === "unpin") {
      if (!state.slot) throw repair();
      return this.save({ ...state, pinned: action === "pin" });
    }
    if (action === "clear-cache") {
      if (this.cached) await fs.unlink(this.cache);
      this.cached = false;
      return;
    }
    if (action === "remove") {
      if (state.pinned || state.enabled || this.loaded || !state.slot)
        throw new PackError("Unpin and disable this worker, then reopen Loci before removing it.");
      const target = this.directory(state.slot);
      await verifyTree(target, this.catalog, signal, progress);
      signal.throwIfAborted();
      await this.save({ ...state, slot: null });
      this.valid = false;
      await fs.rm(target, { recursive: true });
      return;
    }
    if (action === "enable") {
      if (!state.slot || !this.valid) throw repair();
      const target = this.directory(state.slot);
      await verifyTree(target, this.catalog, signal, progress);
      signal.throwIfAborted();
      await this.probe(path.join(target, binary), signal);
      signal.throwIfAborted();
      return this.save({ ...state, enabled: true });
    }
    if (this.expired()) throw new PackError("The runtime catalog expired. Update Loci before installing.");
    if (action !== "repair" && action !== "offline" && action !== "download") throw repair();
    const { artifact } = this.catalog;
    const info = await this.info();
    const extra = this.cached && action !== "repair" ? artifact.sizeBytes : 0;
    if (info.availableBytes! < info.requiredBytes! + extra) throw new PackError("There is not enough space to stage and verify the runtime.");
    if (action === "repair" && !this.cached) throw new PackError("Select an offline pack or download the runtime again.");
    if (action !== "repair") await this.acquire(action, localFile, signal, progress);
    try {
      if (await hashFile(this.cache, artifact.sizeBytes, signal, received =>
        progress({ phase: "checking", received, total: artifact.sizeBytes })) !== artifact.sha256) throw repair();
    } catch (error) {
      if (!signal.aborted) {
        this.cached = false;
        if ((await fs.lstat(this.cache).catch(() => null))?.isFile()) await fs.unlink(this.cache);
      }
      throw error;
    }
    if (state.slot && this.valid) {
      // Rechecking an intact package is idempotent. In particular, never
      // allocate a second gigabyte just to re-enable the same worker.
      const existing = this.directory(state.slot);
      try { await verifyTree(existing, this.catalog, signal, progress); }
      catch (error) {
        if (signal.aborted) throw error;
        this.valid = false;
      }
      if (this.valid) {
        signal.throwIfAborted();
        await this.probe(path.join(existing, binary), signal);
        signal.throwIfAborted();
        return this.save({ ...state, enabled: true });
      }
    }
    const slot = randomUUID(), directory = this.directory(slot);
    await fs.mkdir(directory, { mode: 0o700 });
    let committed = false;
    try {
      await expand(this.cache, directory, this.catalog, signal, progress);
      await verifyTree(directory, this.catalog, signal, progress);
      signal.throwIfAborted();
      await this.probe(path.join(directory, binary), signal);
      signal.throwIfAborted();
      await this.save({ ...state, slot, enabled: true });
      committed = true; this.valid = true; this.issue = null;
    } finally {
      if (!committed) await fs.rm(directory, { recursive: true, force: true });
    }
  }
  private async acquire(action: "offline" | "download", source: string | null, signal: AbortSignal, progress: Progress) {
    const { artifact } = this.catalog;
    const candidate = path.join(this.folder, ".incoming-" + randomUUID());
    try {
      if (action === "download") {
        if (!artifact.url) throw new PackError("This build supports offline runtime packs only.");
        await downloadModelArtifact("local-torch", [{ ...artifact, id: "local-torch", url: artifact.url }], candidate,
          { signal, onProgress: received => progress({ phase: "downloading", received, total: artifact.sizeBytes }) });
      } else {
        if (!source) throw repair();
        const input = await plain(source);
        try {
          if ((await input.stat()).size !== artifact.sizeBytes) throw new PackError("Select the matching runtime pack for this build and device.");
          const output = await fs.open(candidate, "wx", 0o600);
          try {
            let received = 0;
            for await (const chunk of input.createReadStream({ autoClose: false, highWaterMark: frameBytes })) {
              signal.throwIfAborted();
              if ((received += chunk.length) > artifact.sizeBytes) throw repair();
              await writeAll(output, chunk);
              progress({ phase: "reading", received, total: artifact.sizeBytes });
            }
            await output.sync();
          } finally { await output.close(); }
        } finally { await input.close(); }
      }
      if (await hashFile(candidate, artifact.sizeBytes, signal) !== artifact.sha256) throw repair();
      signal.throwIfAborted();
      await fs.rename(candidate, this.cache);
      this.cached = true;
    } finally { await fs.unlink(candidate).catch(() => {}); }
  }
}
