import path from "node:path";
import { dialog, type BrowserWindow } from "electron";
import { focusChannels, type BoundaryEdit, type BoundaryPreview, type BoundaryReceipt, type BoundaryResult,
  type PreviewRequest, type SaveComparisonRequest, type SavedComparison, type StudyComparisons, type TissueField, type TissueSection,
} from "../shared/molecular";
import type { EngineWorkerClient } from "./worker-client";

function check(ok: unknown, reason = "The field or comparison changed. Open the original again."): asserts ok {
  if (!ok) throw new Error(reason);
}
function exact(row: unknown, keys: string) {
  check(row && typeof row === "object" && Object.keys(row).sort().join(",") === keys);
}
const hash = (v: string) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const id = (v: string) => typeof v === "string" && /^[a-p]{8}-[0-9]{1,10}$/.test(v);
const label = (v: string) => typeof v === "string" && v.length > 0 && v.length <= 128 && !/[\r\n\0]/u.test(v);
const int = (n: number, max: number, min = 0) => Number.isSafeInteger(n) && n >= min && n <= max;
const pixels = (s: string, bytes: number) => typeof s === "string" &&
  s.length === Math.ceil(208 * 208 * bytes / 3) * 4 && /^[A-Za-z0-9_-]+={0,2}$/.test(s);
type Header = Pick<TissueSection, "name" | "token">;

function geometry({ version, width, height, pixel_size, pixels_per_um, sha256 }: TissueSection | TissueField) {
  check(label(version) && /^xenium-3\.0\.\d+\.\d+$/.test(version) && hash(sha256) &&
    int(width, 150000, 208) && int(height, 150000, 208) && Number.isFinite(pixel_size) &&
    pixel_size >= 0.01 && pixel_size <= 10 && Number.isFinite(pixels_per_um) &&
    Math.abs(pixel_size * pixels_per_um - 1) < 1e-6);
  return { version, width, height, pixel_size, pixels_per_um, sha256 };
}

export function tissueSection(header: Header, raw: TissueSection): TissueSection {
  const { centers } = raw;
  check(Array.isArray(centers) && int(centers.length, 200000, 1) &&
    centers.every(c => Array.isArray(c) && c.length === 3 && id(c[0]) &&
      Number.isFinite(c[1]) && c[1] >= 0 && c[1] < raw.width &&
      Number.isFinite(c[2]) && c[2] >= 0 && c[2] < raw.height) &&
    new Set(centers.map(c => c[0])).size === centers.length);
  const { width, height, factor, data } = raw.overview;
  check(int(width, 1600, 1) && int(height, 1600, 1) && int(factor, 256, 1) &&
    width === Math.floor(raw.width / factor) && height === Math.floor(raw.height / factor) &&
    typeof data === "string" && data.length === Math.ceil(width * height / 3) * 4 && /^[A-Za-z0-9_-]+={0,2}$/.test(data));
  return { ...header, ...geometry(raw), kind: "section", centers, overview: { width, height, factor, data } };
}

// Reassignment and matrix validation belong to the engine. Narrow its reply
// to the data the field needs. Neither a worker path nor a write grant crosses IPC.
function tissueField(raw: TissueField, fingerprint: string): TissueField {
  const { center, cells, features, molecules, x, y, size, stains, mask } = raw;
  check(raw.kind === "field" && hash(fingerprint) && size === 208 && int(x, raw.width - size) &&
    int(y, raw.height - size) && pixels(mask, 1) && Array.isArray(cells) && int(cells.length, 255, 1) &&
    Array.isArray(features) && int(features.length, 32768, 1) &&
    Array.isArray(molecules) && int(molecules.length, 50000, 1));
  const planes = {} as TissueField["stains"];
  for (const name of focusChannels) {
    check(pixels(stains[name], 2));
    planes[name] = stains[name];
  }
  for (const point of molecules) {
    check(Array.isArray(point) && point.length === 7 && typeof point[0] === "string" &&
      /^\d{1,20}$/.test(point[0]) && int(point[1], features.length - 1) && int(point[2], cells.length - 1, -1) &&
      point.slice(3).every(Number.isFinite) && point[6] >= 0 && point[6] <= 100);
  }
  check(id(center) && cells.some(c => c.id === center));
  return { ...geometry(raw), kind: "field", field_sha256: fingerprint, x, y, size, center, mask,
    stains: planes, molecules,
    features: features.map(f => {
      check(label(f.id) && label(f.label) && label(f.kind));
      return { id: f.id, label: f.label, kind: f.kind };
    }),
    cells: cells.map(c => {
      check(id(c.id) && int(c.label, 200000, 1) && int(c.area_px, raw.width * raw.height, 1) &&
        typeof c.complete === "boolean" && (c.complete ? Array.isArray(c.counts) &&
          c.counts.length <= features.length && c.counts.every(pair => Array.isArray(pair) &&
            pair.length === 2 && int(pair[0], features.length - 1) && int(pair[1], molecules.length, 1))
          : c.counts === undefined));
      return { id: c.id, label: c.label, area_px: c.area_px, complete: c.complete, counts: c.counts };
    }) };
}

function validateEdit(field: TissueField, edit: BoundaryEdit) {
  exact(edit, "allow_transfer,feature,focus_channel,mask,target");
  check(focusChannels.includes(edit.focus_channel) && field.cells.some(c => c.complete && c.id === edit.target) &&
    field.features.some(f => f.id === edit.feature) && typeof edit.allow_transfer === "boolean" && pixels(edit.mask, 1));
}

function validateResult(field: TissueField, result: BoundaryResult) {
  exact(result, "after,before,cells,changed_pixels,changes");
  const n = field.molecules.length;
  const cells = new Set(field.cells.filter(c => c.complete).map(c => c.id));
  const features = new Set(field.features.map(f => f.id));
  check(int(result.changed_pixels, field.size ** 2, 1) && Array.isArray(result.changes) &&
    result.changes.length <= n && Array.isArray(result.cells) && int(result.cells.length, cells.size, 1));
  for (const totals of [result.before, result.after]) {
    exact(totals, "assigned,below_q20,genes,other,unassigned");
    check(Object.values(totals).every(x => int(x, n)) && totals.genes + totals.other === totals.assigned &&
      totals.assigned + totals.unassigned + totals.below_q20 === n);
  }
  for (const item of result.cells) {
    exact(item, "after,before,cell,features");
    check(cells.has(item.cell) && Array.isArray(item.features) && item.features.length <= features.size);
    for (const c of [item.before, item.after]) {
      exact(c, "area_px,genes,other");
      check(int(c.area_px, field.size ** 2, 1) && int(c.genes, n) && int(c.other, n));
    }
    for (const f of item.features) {
      exact(f, "after,before,feature");
      check(features.has(f.feature) && int(f.before, n) && int(f.after, n));
    }
  }
  const ids = new Set(field.molecules.map(m => m[0]));
  for (const move of result.changes) {
    exact(move, "after,before,feature,quality,transcript");
    check(ids.delete(move.transcript) && features.has(move.feature) && Number.isFinite(move.quality) &&
      move.quality >= 0 && move.quality <= 100 && move.before !== move.after &&
      [move.before, move.after].every(c => c === null || cells.has(c)));
  }
}

export type ComparisonReply = { kind: "comparison"; sha256: string; document:
  Omit<SavedComparison, "kind" | "token" | "name" | "sha256"> & { source_field_sha256: string } };

export function savedComparison(header: Header, raw: ComparisonReply): SavedComparison {
  const { edit, result, note, created_at, content_sha256, software } = raw.document;
  const source = tissueField(raw.document.source, raw.document.source_field_sha256);
  validateEdit(source, edit);
  validateResult(source, result);
  exact(software, "engine_version,kind,python_version,sha256");
  check(hash(raw.sha256) && hash(content_sha256) && typeof note === "string" && note.length <= 960 &&
    label(created_at) && label(software.engine_version) && label(software.python_version) &&
    label(software.kind) && hash(software.sha256));
  return { ...header, kind: "comparison", sha256: raw.sha256, created_at, source, edit, result, note,
    content_sha256, software };
}

export function comparisonCatalog(raw: StudyComparisons): StudyComparisons {
  const { project_id, title, items } = raw;
  check(typeof project_id === "string" && /^[a-f0-9]{32}$/.test(project_id) &&
    typeof title === "string" && title.length > 0 && title.length <= 256 &&
    Array.isArray(items) && items.length <= 4096, "The comparison list could not be opened.");
  return { project_id, title, items: items.map(({ content_sha256, target, created_at, kind }) => {
    check(hash(content_sha256) && (kind === "region" ? label(target) : kind === undefined && id(target)) &&
      label(created_at) && Number.isFinite(Date.parse(created_at)));
    return { content_sha256, target, created_at, ...(kind ? { kind } : {}) };
  }) };
}

async function chooseJson(owner: BrowserWindow, target: string, title: string) {
  const picked = await dialog.showSaveDialog(owner, {
    title, defaultPath: target + "-comparison.json",
    filters: [{ name: "Loci boundary comparison", extensions: ["json"] }],
  });
  if (picked.canceled) return null;
  check(picked.filePath && path.isAbsolute(picked.filePath) &&
    path.extname(picked.filePath).toLowerCase() === ".json", "Choose a new comparison JSON file.");
  return picked.filePath;
}

export class BoundarySession {
  private field?: TissueField;
  private preview?: {
    edit: BoundaryEdit;
    digest: string;
    retained?: Pick<SavedComparison, "study_id" | "sha256" | "content_sha256" | "created_at" | "edit">;
  };
  constructor(readonly data: TissueSection | SavedComparison, private file: string) {}

  async open(worker: EngineWorkerClient, token: unknown, center: unknown) {
    const { data } = this;
    check(data.kind === "section" && token === data.token && typeof center === "string" &&
      data.centers.some(row => row[0] === center));
    const raw = await worker.request<TissueField>("research_xenium_field",
      { action: "field", path: this.file, sha256: data.sha256, center }, 0);
    check(raw.center === center && raw.sha256 === data.sha256 && raw.width === data.width &&
      raw.height === data.height && raw.pixel_size === data.pixel_size && raw.pixels_per_um === data.pixels_per_um);
    this.field = tissueField(raw, raw.field_sha256);
    this.preview = undefined;
    return this.field;
  }

  private binding(request: PreviewRequest | SaveComparisonRequest) {
    const { data, field } = this;
    check(data.kind === "section" && field && request.token === data.token &&
      request.field_sha256 === field.field_sha256);
    return { path: this.file, sha256: data.sha256, field_sha256: field.field_sha256, center: field.center };
  }

  async compare(worker: EngineWorkerClient, value: unknown) {
    exact(value, "edit,field_sha256,token");
    const request = value as PreviewRequest;
    const source = this.binding(request);
    const field = this.field!;
    const { edit } = request;
    validateEdit(field, edit);
    this.preview = undefined;
    const reply = await worker.request<BoundaryPreview>("research_xenium_field",
      { ...source, action: "compare", edit }, 0);
    check(field === this.field && hash(reply.result_sha256));
    validateResult(field, reply.result);
    this.preview = { edit, digest: reply.result_sha256 };
    return { result: reply.result, result_sha256: reply.result_sha256 };
  }

  async save(worker: EngineWorkerClient, owner: BrowserWindow, value: unknown, current: () => boolean,
    study?: { project: string; catalog: StudyComparisons }) {
    exact(value, "field_sha256,note,result_sha256,token");
    const request = value as SaveComparisonRequest;
    const source = this.binding(request);
    const preview = this.preview;
    check(preview && request.result_sha256 === preview.digest && typeof request.note === "string" &&
      request.note.length <= 960 && !/[\r\n\0]/.test(request.note));
    const destination = study?.catalog.project_id ??
      await chooseJson(owner, preview.edit.target, "Save a new boundary comparison");
    if (!destination) return null;
    check(current() && this.preview === preview);
    const { sha256, content_sha256, created_at } = await worker.request<BoundaryReceipt>(
      study ? "research_boundary_save" : "research_xenium_save",
      { ...source, ...(study && { project: study.project }), action: "save", edit: preview.edit,
        result_sha256: preview.digest, note: request.note, destination }, 0);
    check(hash(sha256) && hash(content_sha256) && label(created_at));
    // Keep a receipt on this preview alone. Opening another field or comparing
    // again retires it. Export reads the immutable study copy, never a draft.
    if (study && current() && this.preview === preview) {
      preview.retained = { study_id: study.catalog.project_id, sha256, content_sha256, created_at, edit: preview.edit };
    }
    return { name: study?.catalog.title ?? path.basename(destination), sha256, content_sha256, created_at };
  }

  private stored(token: unknown, project: string, catalog: StudyComparisons, intent: "export" | "grant") {
    const data = this.data.kind === "comparison" ? this.data : intent === "export" ? this.preview?.retained : undefined;
    check(data && token === this.data.token && data.study_id === catalog.project_id &&
      catalog.items.some(row => row.kind !== "region" && row.content_sha256 === data.content_sha256 && row.target === data.edit.target &&
        row.created_at === data.created_at));
    return { pin: { project, project_id: data.study_id, content_sha256: data.content_sha256 }, data };
  }

  async exportComparison(worker: EngineWorkerClient, owner: BrowserWindow, token: unknown, current: () => boolean,
    project: string, catalog: StudyComparisons) {
    const { pin, data } = this.stored(token, project, catalog, "export");
    const destination = await chooseJson(owner, data.edit.target, "Export boundary comparison");
    if (!destination) return null;
    check(current() && this.stored(token, project, catalog, "export").data === data);
    const { sha256, content_sha256, created_at } = await worker.request<BoundaryReceipt>(
      "research_boundary_export", { ...pin, destination }, 0);
    check(sha256 === data.sha256 && content_sha256 === data.content_sha256 && created_at === data.created_at);
    return { name: path.basename(destination), sha256, content_sha256, created_at };
  }

  async grantCounts(worker: EngineWorkerClient, owner: BrowserWindow, token: unknown, current: () => boolean,
    project: string, catalog: StudyComparisons) {
    const { pin, data } = this.stored(token, project, catalog, "grant");
    const choice = await dialog.showMessageBox(owner, {
      type: "question", title: "Share field counts?",
      message: "Allow an assistant to read this field’s totals for one hour?",
      detail: `Comparison ${pin.content_sha256.slice(0, 12)} in ${catalog.title}. A connected client can read Q20 totals and movement counts. Images, coordinates, cell and molecule IDs and notes stay private. Revoke access in the Agent workspace.`,
      buttons: ["Keep private", "Create access bundle…"], defaultId: 0, cancelId: 0, noLink: true,
    });
    if (choice.response !== 1) return null;
    check(current());
    const picked = await dialog.showSaveDialog(owner, { title: "Create private field counts access bundle",
      defaultPath: "Loci-field-" + data.content_sha256.slice(0, 12) });
    if (picked.canceled) return null;
    const destination = picked.filePath;
    check(current() && destination && path.isAbsolute(destination));
    const expires_at = new Date(Date.now() + 3600000).toISOString();
    const receipt = await worker.request<{ schema: string; boundary_sha256: string; policy_sha256: string }>(
      "research_boundary_access", { ...pin, expires_at, destination }, 0);
    check(receipt.schema === "loci.agent-policy/v11" && receipt.boundary_sha256 === pin.content_sha256 &&
      hash(receipt.policy_sha256));
    return { name: path.basename(destination), expires_at, policy_sha256: receipt.policy_sha256 };
  }

  async verify(worker: EngineWorkerClient, owner: BrowserWindow, token: unknown, current: () => boolean) {
    const { data } = this;
    check(data.kind === "comparison" && data.token === token);
    const picked = await dialog.showOpenDialog(owner, { title: "Match the original Xenium section",
      properties: ["openFile"], filters: [{ name: "Original XOA output", extensions: ["zip"] }] });
    if (picked.canceled) return false;
    const [file] = picked.filePaths;
    check(current() && picked.filePaths.length === 1 && path.isAbsolute(file) && path.extname(file).toLowerCase() === ".zip");
    const { sha256, center, field_sha256 } = data.source;
    const reply = await worker.request<{ field_sha256: string }>("research_xenium_field",
      { action: "verify", path: file, sha256, center, field_sha256 }, 0);
    check(reply.field_sha256 === field_sha256);
    return true;
  }
}
