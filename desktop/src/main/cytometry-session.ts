import { createHash, randomUUID } from "node:crypto";
import path from "node:path";
import { dialog, type BrowserWindow } from "electron";
import {
  sanitizeCytometryResult, validateCytometryRequest, type CytometryDocument, type CytometryRequest,
} from "../shared/cytometry";
import type { EngineWorkerClient } from "./worker-client";

interface Grant {
  path: string; name: string; token: string; sha256: string; panel: string;
  results: Map<string, string>;
}
const batchSize = 32;
const windowSize = 128;
const hash = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
const key = (request: CytometryRequest) => createHash("sha256").update(JSON.stringify(request)).digest("hex");

function check(ok: unknown, message = "The FCS analysis changed. Reopen the sample."): asserts ok {
  if (!ok) throw new Error(message);
}

function local(value: unknown, extension: string): asserts value is string {
  check(typeof value === "string" && value.length <= 32767 && path.isAbsolute(value) &&
    !/^[/\\]{2}/.test(value) && path.normalize(value) === value &&
    path.extname(value).toLowerCase() === "." + extension && !/[\x00-\x1f\x7f]/.test(value) &&
    !/[/\\\u202a-\u202e\u2066-\u2069]/.test(path.basename(value)),
  "Choose a plain local ." + extension + " file.");
}

// A comparison temporarily shows another sample's strategy. Keep the original
// result eligible for export too, without retaining plots or population tables.
function remember(grant: Grant, request: CytometryRequest, digest: unknown) {
  check(hash(digest));
  const id = key(request);
  check(!grant.results.has(id) || grant.results.get(id) === digest);
  grant.results.delete(id);
  grant.results.set(id, digest);
  if (grant.results.size > 128) grant.results.delete(grant.results.keys().next().value!);
}

/** Grants expire with the independent cytometry window. No study path is inherited. */
export class CytometrySession {
  private readonly grants = new Map<string, Grant>();

  constructor(
    private readonly window: BrowserWindow,
    private readonly worker: Pick<EngineWorkerClient, "request">,
    private readonly current: () => void,
  ) {}

  private grant(token: unknown) {
    const grant = typeof token === "string" && this.grants.get(token);
    check(grant, "Reopen the FCS sample in this window.");
    return grant;
  }

  async open(): Promise<CytometryDocument[]> {
    const picked = await dialog.showOpenDialog(this.window, {
      title: "Open FCS", message: "Choose up to 32 FCS 3.0 or 3.1 samples.",
      properties: ["openFile", "multiSelections"], filters: [{ name: "Flow cytometry", extensions: ["fcs"] }],
    });
    this.current();
    if (picked.canceled) return [];
    const paths = picked.filePaths;
    check(paths.length && paths.length <= batchSize && this.grants.size + paths.length <= windowSize,
      "Open up to 32 files at once and 128 samples per window.");
    for (const file of paths) local(file, "fcs");
    const pending: Grant[] = [], files: CytometryDocument[] = [];
    const seen = new Set([...this.grants.values()].map(g => g.sha256));
    for (const file of paths) {
      const raw = await this.worker.request<{ result_sha256: unknown }>("research_cytometry_inspect", { path: file });
      this.current();
      const data = sanitizeCytometryResult(raw);
      check(!seen.has(data.sha256), "This FCS sample is already selected. Choose distinct samples.");
      seen.add(data.sha256);
      const token = randomUUID(), name = path.basename(file);
      const grant = { token, name, path: file, sha256: data.sha256, panel: data.panel_sha256, results: new Map() };
      remember(grant, data.request, raw.result_sha256);
      pending.push(grant);
      files.push({ ...data, token, name });
    }
    // Publish the selection only after every source passed validation.
    for (const grant of pending) this.grants.set(grant.token, grant);
    return files;
  }

  async analyze(token: unknown, value: unknown) {
    const grant = this.grant(token);
    const request = validateCytometryRequest(value);
    check(grant.panel === request.panel_sha256, "Choose samples with a matching FCS panel.");
    return this.read(grant, { request });
  }

  async strategy(token: unknown) {
    const grant = this.grant(token);
    const picked = await dialog.showOpenDialog(this.window, {
      title: "Open gating strategy", buttonLabel: "Apply gates",
      message: "Recalculate this sample using a Loci JSON export. This replaces its current gates and plot settings.",
      properties: ["openFile"], filters: [{ name: "Loci cytometry", extensions: ["json"] }],
    });
    this.current();
    if (picked.canceled) return null;
    check(picked.filePaths.length === 1);
    const [strategy] = picked.filePaths;
    local(strategy, "json");
    return this.read(grant, { strategy });
  }

  private async read(grant: Grant, selection: { request: CytometryRequest } | { strategy: string }) {
    const { path, name, token, sha256, panel } = grant;
    const analysis = "request" in selection;
    const raw = await this.worker.request<{ result_sha256: unknown }>(
      analysis ? "research_cytometry_analyze" : "research_cytometry_strategy", { path, sha256, ...selection });
    this.current();
    const data = sanitizeCytometryResult(raw, analysis ? selection.request : undefined, sha256);
    check(data.panel_sha256 === panel);
    remember(grant, data.request, raw.result_sha256);
    return { ...data, name, token };
  }

  async export(tokens: unknown, value: unknown, format: unknown) {
    check(format === "csv" || format === "json");
    check(Array.isArray(tokens) && tokens.length >= 1 && tokens.length <= batchSize && new Set(tokens).size === tokens.length);
    const request = validateCytometryRequest(value);
    const id = key(request);
    const samples = Array.from(tokens, token => {
      const grant = this.grant(token);
      const result_sha256 = grant.results.get(id);
      check(grant.panel === request.panel_sha256 && result_sha256, "Apply these gates to each selected sample first.");
      return { path: grant.path, sha256: grant.sha256, result_sha256 };
    });
    const label = format.toUpperCase();
    const picked = await dialog.showSaveDialog(this.window, {
      title: "Export cytometry " + label, buttonLabel: "Export", defaultPath: "Cytometry." + format,
      filters: [{ name: "Cytometry " + label, extensions: [format] }],
      message: (format === "json" ? "Gates, plots and measurements" : "Population and channel statistics")
        + " for " + samples.length + (samples.length === 1 ? " sample." : " samples.")
        + " Includes source hashes and excludes filenames. Choose a new filename.",
    });
    this.current();
    if (picked.canceled) return false;
    local(picked.filePath, format);
    const receipt = await this.worker.request<{ format: string; byte_length: number; sha256: string; results: unknown[] }>(
      "research_cytometry_export", { samples, request, format, destination: picked.filePath });
    this.current();
    check(receipt?.format === format && hash(receipt.sha256) && Number.isSafeInteger(receipt.byte_length) &&
      receipt.byte_length > 0 && receipt.byte_length <= 16 * 1024 * 1024 && Array.isArray(receipt.results) &&
      receipt.results.length === samples.length && samples.every((s, i) => receipt.results[i] === s.result_sha256),
    "Could not verify the exported cytometry file.");
    return true;
  }
}
