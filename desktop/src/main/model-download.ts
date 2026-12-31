/** Explicit main-process downloads from a reviewed, code-owned artifact registry.
 * Never pass a renderer-supplied registry, URL, redirect policy, or output path.
 * Downloading verifies bytes only; the existing model importer must still qualify
 * and atomically adopt the artifact before any model execution.
 */
import { createHash } from "node:crypto";
import { constants, promises as fs, type Stats } from "node:fs";
import type { FileHandle } from "node:fs/promises";
import https from "node:https";
import path from "node:path";
import type { Readable } from "node:stream";

export interface PinnedModelArtifact {
  id: string;
  url: string;
  sha256: string;
  sizeBytes: number;
  /** Exact HTTPS origins, reviewed alongside the pinned source URL. No wildcards. */
  redirectOrigins?: readonly string[];
}

export interface ModelDownloadResponse {
  statusCode: number;
  headers: Readonly<Record<string, string | string[] | undefined>>;
  body: Readable;
}

export interface ModelDownloadRequestOptions {
  /** Optional HTTP Range header value for bounded in-session recovery. */
  range?: string;
}

/** Test seam; implementations must honor the signal and return an unencoded body. */
export type ModelDownloadTransport = (
  url: URL,
  signal: AbortSignal,
  options?: ModelDownloadRequestOptions,
) => Promise<ModelDownloadResponse>;

const MAX_BYTES = 8 * 1024 ** 3;
const MAX_REDIRECTS = 3;
const MAX_RANGE_RECOVERIES = 3;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

class DownloadError extends Error {}

// Demand-driven snapshots avoid sending IPC for every network chunk. Only the
// identity of a pinned public artifact and its byte counts are exposed.
const transfers = new Set<{ sha256: string; received: number; total: number }>();
export function modelDownloadProgress() {
  return Array.from(transfers, value => ({ ...value }));
}

function cancelled(signal: AbortSignal): void {
  if (signal.aborted) throw new DownloadError("Model download cancelled.");
}

function httpsUrl(value: string, base?: URL): URL {
  let url: URL;
  try {
    if (typeof value !== "string" || /[\u0000-\u0020\u007f]/u.test(value)) throw new Error();
    url = base ? new URL(value, base) : new URL(value);
  } catch { throw new DownloadError("The registry download URL is invalid."); }
  if (url.protocol !== "https:" || url.username || url.password || url.hash) {
    throw new DownloadError("Model downloads require HTTPS without URL credentials or fragments.");
  }
  return url;
}

function resolveArtifact(id: string, registry: readonly PinnedModelArtifact[]) {
  if (typeof id !== "string" || !Array.isArray(registry)) throw new DownloadError("Select a registered model artifact.");
  const matches = registry.filter((entry) => entry.id === id);
  if (matches.length !== 1) throw new DownloadError("Select one exact registered model artifact.");
  const entry = matches[0];
  const url = httpsUrl(entry.url);
  if (!/^[a-f0-9]{64}$/u.test(entry.sha256) || !Number.isSafeInteger(entry.sizeBytes) ||
      entry.sizeBytes < 1 || entry.sizeBytes > MAX_BYTES) {
    throw new DownloadError("The registered model requires an exact SHA-256 and bounded byte size.");
  }
  const origins = new Set([url.origin]);
  if (entry.redirectOrigins !== undefined && !Array.isArray(entry.redirectOrigins)) {
    throw new DownloadError("Registry redirect origins must be explicit HTTPS origins.");
  }
  for (const value of entry.redirectOrigins ?? []) {
    const allowed = httpsUrl(value);
    if (allowed.href !== `${allowed.origin}/`) throw new DownloadError("Registry redirect origins must be exact origins.");
    origins.add(allowed.origin);
  }
  // Snapshot all authority before awaiting transport or filesystem operations.
  return { id, url, sha256: entry.sha256, sizeBytes: entry.sizeBytes, origins };
}

type ResolvedArtifact = ReturnType<typeof resolveArtifact>;

const requestHttps: ModelDownloadTransport = (url, signal, options) => new Promise((resolve, reject) => {
  const headers: Record<string, string> = {
    Accept: "*/*",
    "Accept-Encoding": "identity",
    "User-Agent": "LociWorkbench/0.2 (+https://github.com/sidd-bme/loci-app)",
  };
  if (options?.range) headers.Range = options.range;
  let activeResponse: Readable | undefined;
  const request = https.get(url, {
    signal,
    agent: false,
    rejectUnauthorized: true,
    // Repositories negotiate different media types for the same pinned file.
    // The byte count and digest below establish the identity of the payload.
    headers,
  }, (response) => {
    activeResponse = response;
    resolve({ statusCode: response.statusCode ?? 0, headers: response.headers, body: response });
  });
  request.setTimeout(60_000, () => {
    const error = new DownloadError("Model download connection timed out.");
    activeResponse?.destroy(error);
    request.destroy(error);
  });
  request.on("error", reject);
});

function sameFile(left: Stats, right: Stats): boolean {
  return left.dev === right.dev && left.ino === right.ino;
}

async function privateDirectory(directory: string, expected?: Stats): Promise<Stats> {
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink() || await fs.realpath(directory) !== directory ||
      (process.platform !== "win32" && ((stat.mode & 0o777) !== 0o700 || stat.uid !== process.getuid?.())) ||
      (expected && !sameFile(expected, stat))) {
    throw new DownloadError("The private model download directory changed or is unsafe.");
  }
  return stat;
}

async function absent(filename: string): Promise<void> {
  try { await fs.lstat(filename); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  throw new DownloadError("The model download target already exists.");
}

async function unlinkOwned(filename: string, expected: Stats): Promise<void> {
  let stat: Stats;
  try { stat = await fs.lstat(filename); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
  if (!stat.isFile() || stat.isSymbolicLink() || !sameFile(stat, expected)) throw new DownloadError("The owned model download file changed.");
  await fs.unlink(filename);
}

function header(response: ModelDownloadResponse, name: string): string | undefined {
  const value = response.headers[name];
  if (value !== undefined && typeof value !== "string") throw new DownloadError("The download returned ambiguous HTTP headers.");
  return value;
}

function verifyResponse(response: ModelDownloadResponse, expectedStart: number, totalSize: number): void {
  if (response.statusCode === 403) {
    throw new DownloadError("The model host declined this download (HTTP 403). You can choose a verified local copy.");
  }
  if (expectedStart > 0) {
    if (response.statusCode !== 206) {
      throw new DownloadError("The resumed model download did not return an HTTP 206 partial response.");
    }
    const contentType = header(response, "content-type");
    if (contentType?.toLowerCase().startsWith("multipart/byteranges")) {
      throw new DownloadError("Multipart range model download responses are unsupported.");
    }
    if (header(response, "content-range")?.toLowerCase() !== `bytes ${expectedStart}-${totalSize - 1}/${totalSize}`) {
      throw new DownloadError("The resumed model download returned an unexpected Content-Range.");
    }
  } else if (response.statusCode !== 200 || header(response, "content-range") !== undefined) {
    throw new DownloadError("The model download did not return a complete HTTP 200 response.");
  }
  const encoding = header(response, "content-encoding");
  if (encoding && encoding.toLowerCase() !== "identity") {
    throw new DownloadError("Encoded model download responses are unsupported.");
  }
  const expectedLength = totalSize - expectedStart;
  const length = header(response, "content-length");
  if (length !== undefined && (!/^(0|[1-9][0-9]*)$/u.test(length) || Number(length) !== expectedLength)) {
    throw new DownloadError("The model download declared a different byte size.");
  }
}

function truncatedHttpBody(body: Readable): boolean {
  return "complete" in body && (body as { complete?: unknown }).complete === false;
}

async function fetchApprovedResponse(
  artifact: ResolvedArtifact,
  signal: AbortSignal,
  transport: ModelDownloadTransport,
  range?: string,
): Promise<ModelDownloadResponse> {
  let url = artifact.url;
  const visited = new Set<string>();
  const options = range ? { range } : undefined;
  for (let redirects = 0; ; redirects++) {
    cancelled(signal);
    if (visited.has(url.href)) throw new DownloadError("The model download redirect loop was rejected.");
    visited.add(url.href);
    const response = options
      ? await transport(new URL(url.href), signal, options)
      : await transport(new URL(url.href), signal);
    if (signal.aborted) {
      response.body.destroy();
      throw new DownloadError("Model download cancelled.");
    }
    if (!REDIRECTS.has(response.statusCode)) return response;
    let location: string | undefined;
    try {
      location = header(response, "location");
    } finally {
      response.body.destroy();
    }
    if (redirects >= MAX_REDIRECTS || !location) throw new DownloadError("The model download redirect limit or location is invalid.");
    const next = httpsUrl(location, url);
    if (!artifact.origins.has(next.origin)) throw new DownloadError("The model download redirected outside its reviewed origins.");
    url = next;
  }
}

async function syncDirectory(directory: string): Promise<void> {
  if (process.platform === "win32") return;
  const handle = await fs.open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await handle.sync(); } finally { await handle.close(); }
}

/**
 * The caller supplies an absent file in an existing private canonical directory.
 * POSIX owner/mode and directory identities are checked, with no symlink parents.
 * Windows callers must supply an app-owned directory with appropriate ACLs.
 * This protects against unsafe paths, not a hostile process with the same UID:
 * Node does not expose directory-relative openat/linkat operations.
 */
export async function downloadModelArtifact(
  artifactId: string,
  registry: readonly PinnedModelArtifact[],
  targetFile: string,
  { signal = new AbortController().signal, transport = requestHttps, onProgress }: {
    signal?: AbortSignal; transport?: ModelDownloadTransport; onProgress?: (received: number) => void;
  } = {},
): Promise<{ artifactId: string; path: string; sha256: string; sizeBytes: number }> {
  cancelled(signal);
  const artifact = resolveArtifact(artifactId, registry);
  if (typeof targetFile !== "string" || targetFile.includes("\0") || !path.isAbsolute(targetFile) ||
      path.resolve(targetFile) !== targetFile) throw new DownloadError("Choose an absolute canonical model download target.");
  const parent = path.dirname(targetFile);
  let stage: string | undefined;
  let stageStat: Stats | undefined;
  let file: FileHandle | undefined;
  let fileStat: Stats | undefined;
  let published = false;
  let response: ModelDownloadResponse | undefined;
  let completed = false;
  const transfer = { sha256: artifact.sha256, received: 0, total: artifact.sizeBytes };
  try {
    const parentStat = await privateDirectory(parent);
    await absent(targetFile);
    const space = await fs.statfs(parent);
    if (space.bavail * space.bsize < artifact.sizeBytes) {
      throw new DownloadError("There isn’t enough free space for this download.");
    }
    transfers.add(transfer);
    stage = await fs.mkdtemp(path.join(parent, ".loci-model-download-"));
    stageStat = await privateDirectory(stage);
    await privateDirectory(parent, parentStat);
    file = await fs.open(path.join(stage, "artifact.part"),
      constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0), 0o600);
    await file.chmod(0o600);
    fileStat = await file.stat();
    if (!fileStat.isFile() || fileStat.nlink !== 1 ||
        (process.platform !== "win32" && ((fileStat.mode & 0o777) !== 0o600 || fileStat.uid !== process.getuid?.()))) {
      throw new DownloadError("The private model download file is unsafe.");
    }
    const digest = createHash("sha256");
    let sizeBytes = 0;
    let recoveries = 0;
    while (true) {
      cancelled(signal);
      const range = sizeBytes > 0 ? `bytes=${sizeBytes}-` : undefined;
      response = await fetchApprovedResponse(artifact, signal, transport, range);
      verifyResponse(response, sizeBytes, artifact.sizeBytes);
      const body = response.body;
      const abort = () => body.destroy(new DownloadError("Model download cancelled."));
      signal.addEventListener("abort", abort, { once: true });
      let interrupted = false;
      try {
        cancelled(signal);
        const iterator = body[Symbol.asyncIterator]();
        while (true) {
          let step: IteratorResult<unknown>;
          try {
            step = await iterator.next();
          } catch {
            // Only a read failure can resume. Writes, metadata and integrity
            // failures leave this loop through the normal cleanup path.
            interrupted = true;
            break;
          }
          if (step.done) {
            interrupted = truncatedHttpBody(body);
            break;
          }
          const chunk = step.value;
          cancelled(signal);
          if (!(chunk instanceof Uint8Array) || chunk.byteLength > 1024 ** 2) {
            throw new DownloadError("The model download returned an invalid or oversized chunk.");
          }
          if (chunk.byteLength === 0) continue;
          if (chunk.byteLength > artifact.sizeBytes - sizeBytes) {
            throw new DownloadError("The model download exceeded its exact byte size.");
          }
          let offset = 0;
          while (offset < chunk.byteLength) {
            const { bytesWritten } = await file.write(chunk, offset, chunk.byteLength - offset, null);
            if (bytesWritten < 1) throw new DownloadError("The model download could not be written completely.");
            offset += bytesWritten;
          }
          digest.update(chunk);
          sizeBytes += chunk.byteLength;
          transfer.received = sizeBytes;
          onProgress?.(sizeBytes);
        }
      } finally {
        signal.removeEventListener("abort", abort);
        body.destroy();
        response = undefined;
      }
      if (!interrupted) break;
      cancelled(signal);
      if (sizeBytes === 0 || sizeBytes === artifact.sizeBytes || recoveries >= MAX_RANGE_RECOVERIES) {
        throw new DownloadError("The model download failed; no model was imported.");
      }
      recoveries++;
    }
    cancelled(signal);
    if (sizeBytes !== artifact.sizeBytes || digest.digest("hex") !== artifact.sha256) throw new DownloadError("The model download failed exact size or SHA-256 verification.");
    await file.sync();
    await privateDirectory(parent, parentStat);
    await privateDirectory(stage, stageStat);
    const partial = await fs.lstat(path.join(stage, "artifact.part"));
    if (!partial.isFile() || !sameFile(partial, fileStat) || partial.nlink !== 1 || partial.size !== sizeBytes) throw new DownloadError("The verified model download file changed.");
    cancelled(signal);
    // A hard link on the same filesystem publishes all bytes atomically and
    // fails with EEXIST for every existing target, including dangling symlinks.
    await fs.link(path.join(stage, "artifact.part"), targetFile);
    published = true;
    await privateDirectory(parent, parentStat);
    if (!sameFile(await fs.lstat(targetFile), fileStat)) throw new DownloadError("The published model download identity changed.");
    await syncDirectory(parent);
    await privateDirectory(parent, parentStat);
    cancelled(signal);
    completed = true;
    return { artifactId, path: targetFile, sha256: artifact.sha256, sizeBytes };
  } catch (error) {
    if (signal.aborted) throw new DownloadError("Model download cancelled.");
    if (error instanceof DownloadError) throw error;
    if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new DownloadError("The model download target already exists.");
    throw new DownloadError("The model download failed; no model was imported.");
  } finally {
    transfers.delete(transfer);
    response?.body.destroy();
    let cleanupFailed = false;
    try { await file?.close(); } catch { cleanupFailed = true; }
    try {
      if (published && !completed && fileStat) {
        await unlinkOwned(targetFile, fileStat);
      }
    } catch { cleanupFailed = true; }
    try {
      if (stage && stageStat) {
        await privateDirectory(stage, stageStat);
        const partialPath = path.join(stage, "artifact.part");
        if (fileStat) await unlinkOwned(partialPath, fileStat);
        await fs.rmdir(stage);
      } else if (stage) cleanupFailed = true;
    } catch { cleanupFailed = true; }
    if ((cleanupFailed || signal.aborted) && published && completed && fileStat) {
      try { await unlinkOwned(targetFile, fileStat); } catch { cleanupFailed = true; }
    }
    if (cleanupFailed) throw new DownloadError("The model download could not safely clean up its owned temporary files.");
    cancelled(signal);
  }
}
