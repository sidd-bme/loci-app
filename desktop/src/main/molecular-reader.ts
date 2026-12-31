import { openVisium, VisiumSession } from "./visium-session";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { dialog } from "electron";
import type { AnnData, Marker, MarkerRequest, MolecularDocument, Xenium } from "../shared/molecular";
import type { EngineWorkerClient } from "./worker-client";
import { BoundarySession, savedComparison, tissueSection, type ComparisonReply } from "./boundary-session";
import type { StudyComparisons, TissueSection } from "../shared/molecular";

function check(ok: unknown, message = "The molecular data do not match the requested file."): asserts ok {
  if (!ok) throw new Error(message);
}
function text(s: unknown): s is string {
  return typeof s === "string" && s.length > 0 && s.length <= 128 && !/[\r\n\0]/u.test(s);
}
const integer = (x: number, min: number, max: number) => Number.isSafeInteger(x) && x >= min && x <= max;
const value = (x: number) => Number.isFinite(x) && Math.abs(x) <= Number.MAX_SAFE_INTEGER;
function features(rows: Marker[]) {
  check(Array.isArray(rows) && rows.length <= 32768 &&
    rows.every(row => text(row?.id) && text(row?.label)) && new Set(rows.map(row => row.id)).size === rows.length);
  return rows.map(({ id, label }) => ({ id, label }));
}

type Header = Pick<MolecularDocument, "name" | "token">;
function annData(header: Header, data: AnnData): AnnData {
  const { observations, matrices, sha256 } = data;
  check(Array.isArray(observations) && integer(observations.length, 1, 12000) &&
    new Set(observations.map(row => row.id)).size === observations.length);
  check(Array.isArray(matrices) && integer(matrices.length, 1, 16) &&
    matrices.every(key => key === "X" || key === "raw/X" || (key.startsWith("layers/") && text(key.slice(7)))));
  const embeddings: AnnData["embeddings"] = {};
  for (const [key, points] of Object.entries(data.embeddings)) {
    check(["X_pca", "X_umap", "X_tsne", "X_diffmap"].includes(key) &&
      Array.isArray(points) && points.length === observations.length &&
      points.every(pair => Array.isArray(pair) && pair.length === 2 && pair.every(value)));
    embeddings[key] = points;
  }
  const catalog = features(data.features);
  const raw = features(data.raw_features);
  check(catalog.length && (matrices.includes("raw/X") === Boolean(raw.length)));
  return { ...header, kind: "anndata", sha256, features: catalog, raw_features: raw, matrices, embeddings,
    observations: observations.map(({ id, sample, library, section, barcode }) => {
      check(text(id) && text(barcode) && [sample, library, section].every(s => s === null || text(s)));
      return { id, sample, library, section, barcode };
    }) };
}

function xenium(header: Header, data: Xenium): Xenium {
  const { sha256, version, pixel_size, pixels_per_um, molecules } = data;
  check(/^xenium-3\.0\.\d+\.\d+$/.test(version) && pixel_size > 0 && Math.abs(pixel_size * pixels_per_um - 1) < 1e-6);
  check(Array.isArray(data.cells) && integer(data.cells.length, 1, 256));
  const cells = data.cells.map(({ id, x, y, width, height, png, edge, clipped }) => {
    check(text(id) && integer(x, 0, 12000) && integer(y, 0, 12000) &&
      integer(width, 1, 208) && integer(height, 1, 208) && typeof edge === "boolean" && typeof clipped === "boolean" &&
      typeof png === "string" && png.startsWith("iVBOR") && png.length <= 200000 && /^[a-zA-Z0-9+/=]+$/u.test(png));
    return { id, x, y, width, height, png, edge, clipped };
  });
  check(new Set(cells.map(c => c.id)).size === cells.length);
  const markers = features(data.features);
  check(Array.isArray(molecules) && integer(molecules.length, 1, 50000));
  const actual = new Map<number, number>();
  for (const row of molecules) {
    check(Array.isArray(row) && row.length === 7 && text(row[0]) &&
      integer(row[1], 0, markers.length - 1) && integer(row[2], -1, cells.length - 1) &&
      row.slice(3).every(v => typeof v === "number" && value(v)) && row[6] >= 0 && row[6] <= 100);
    const key = row[1] * cells.length + row[2];
    if (row[2] >= 0 && row[6] >= 20) actual.set(key, (actual.get(key) ?? 0) + 1);
  }
  const catalog = markers.map((f, i) => {
    const { kind, counts } = data.features[i];
    check(text(kind) && Array.isArray(counts));
    for (const pair of counts) {
      check(Array.isArray(pair) && pair.length === 2 && integer(pair[0], 0, cells.length - 1));
      const key = i * cells.length + pair[0];
      check(actual.get(key) === pair[1] && actual.delete(key));
    }
    return { ...f, kind, counts };
  });
  check(!actual.size && new Set(molecules.map(r => r[0])).size === molecules.length);
  return { ...header, kind: "xenium", sha256, version, pixel_size, pixels_per_um, cells, features: catalog, molecules };
}

export class MolecularReader {
  private active?: { path: string; data: AnnData };
  private generation = 0;
  boundary?: BoundarySession;
  visium?: VisiumSession;
  clear() { this.generation++; this.active = undefined; this.boundary = undefined; this.visium = undefined; }

  async open(worker: EngineWorkerClient, annDataOnly = false, sectionWorker = () => worker): Promise<MolecularDocument | null> {
    const generation = ++this.generation;
    const picked = await dialog.showOpenDialog({
      title: annDataOnly ? "Find study spot in AnnData" : "Open molecular data",
      properties: !annDataOnly && process.platform === "darwin" ? ["openFile", "openDirectory"] : ["openFile"],
      filters: [annDataOnly ? { name: "AnnData", extensions: ["h5ad"] }
        : { name: "AnnData, Xenium, Visium HD or saved field", extensions: ["h5ad", "zip", "h5", "json", "zarr"] }],
    });
    if (picked.canceled) return null;
    check(picked.filePaths.length === 1 && generation === this.generation);
    const pickedPath = picked.filePaths[0];
    // Platforms with file-only pickers can select the store's root zarr.json.
    const file = path.basename(pickedPath) === "zarr.json" && path.extname(path.dirname(pickedPath)).toLowerCase() === ".zarr"
      ? path.dirname(pickedPath) : pickedPath;
    const ext = path.extname(file).toLowerCase();
    check(!annDataOnly || ext === ".h5ad", "Choose an AnnData H5AD for this spot.");
    check(path.isAbsolute(file) && [".h5ad", ".zip", ".json", ".h5", ".zarr"].includes(ext),
      "Choose an AnnData H5AD, Xenium ZIP, Visium HD feature slice H5 or a saved JSON or Zarr region.");
    const header = { token: randomUUID(), name: path.basename(file) };
    let data: MolecularDocument;
    if (ext === ".h5" || ext === ".zarr") {
      data = await openVisium(sectionWorker(), header, file);
    } else if (ext === ".h5ad") {
      const raw = await worker.request<AnnData>("research_anndata_inspect", { path: file }, 0);
      data = annData(header, raw);
    } else {
      const raw = await sectionWorker().request<Xenium | TissueSection | ComparisonReply>(
        "research_xenium_inspect", { path: file }, 0);
      check((ext === ".json") === (raw?.kind === "comparison"));
      data = raw.kind === "section" ? tissueSection(header, raw)
        : raw.kind === "comparison" ? savedComparison(header, raw) : xenium(header, raw);
    }
    check(generation === this.generation && /^[a-f0-9]{64}$/.test(data.sha256));
    this.visium = data.kind === "visium" || data.kind === "region" ? new VisiumSession(data, file) : undefined;
    this.active = data.kind === "anndata" ? { path: file, data } : undefined;
    this.boundary = data.kind === "section" || data.kind === "comparison" ? new BoundarySession(data, file) : undefined;
    return data;
  }

  async openStored(worker: EngineWorkerClient, project: string, catalog: StudyComparisons, sha: string) {
    const generation = ++this.generation;
    const item = catalog.items.find(row => row.content_sha256 === sha);
    check(item);
    if (item.kind === "region") {
      const data = await openVisium(worker, { token: randomUUID(), name: catalog.title },
        { study: { project, project_id: catalog.project_id }, content_sha256: sha });
      check(generation === this.generation && data.kind === "region" && data.area.feature.label === item.target);
      this.active = this.boundary = undefined;
      this.visium = new VisiumSession(data, "");
      return data;
    }
    const raw = await worker.request<ComparisonReply>("research_boundary_get",
      { project, project_id: catalog.project_id, content_sha256: sha }, 0);
    check(generation === this.generation && raw?.kind === "comparison");
    const data = savedComparison({ token: randomUUID(), name: catalog.title }, raw);
    check(data.content_sha256 === sha && data.edit.target === item.target && data.created_at === item.created_at);
    data.study_id = catalog.project_id;
    this.visium = undefined;
    this.active = undefined;
    this.boundary = new BoundarySession(data, "");
    return data;
  }

  close(token: unknown) {
    check(typeof token === "string");
    if (token === this.active?.data.token || token === this.boundary?.data.token || token === this.visium?.data.token) this.clear();
  }

  async marker(worker: EngineWorkerClient, selection: unknown) {
    const grant = this.active;
    check(grant && selection && typeof selection === "object" &&
      Object.keys(selection).sort().join(",") === "feature,matrix,token", "Reopen the AnnData file.");
    const { token, matrix, feature } = selection as MarkerRequest;
    const { data } = grant;
    const axis = matrix === "raw/X" ? data.raw_features : data.features;
    check(token === data.token && data.matrices.includes(matrix) && axis.some(row => row.id === feature));
    const result = await worker.request<{ sha256: string; matrix: string; feature: string; values: number[] }>(
      "research_anndata_marker", { path: grant.path, sha256: data.sha256, matrix, feature }, 0);
    check(grant === this.active && result?.sha256 === data.sha256 && result.feature === feature &&
      result.matrix === matrix && Array.isArray(result.values) && result.values.length === data.observations.length &&
      result.values.every(value), "The AnnData source or feature changed. Reopen the file.");
    return result.values;
  }
}
