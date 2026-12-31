import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { dialog, type BrowserWindow } from "electron";
import type {
  CaptureGrid, HdArea, Marker, RegionAction, RegionBox, SavedRegion, StudyComparisons,
  VisiumMeasurement, VisiumQuery, VisiumSection,
} from "../shared/molecular";
import type { EngineWorkerClient } from "./worker-client";

type Header = Pick<SavedRegion, "name" | "token">;
type Study = { project: string; project_id: string };
type Document = VisiumSection | SavedRegion;
type Reply = Pick<SavedRegion, "kind" | "area"> | Pick<VisiumSection, "kind" | "overview" | "source" | "features">;
type Selection = { feature: string; region: RegionBox; sha256: string; path: string };

function check(ok: unknown, reason = "The region changed. Open the original file again."): asserts ok {
  if (!ok) throw new Error(reason);
}
function exact(record: unknown, keys: string) {
  check(record && typeof record === "object" && Object.keys(record).sort().join(",") === keys);
}
const hash = (v: string) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);
const label = (v: string, max = 128) => typeof v === "string" && v.length > 0 && v.length <= max &&
  !/[\r\n\0]/u.test(v) && !path.isAbsolute(v) && !path.win32.isAbsolute(v);
const int = (v: number, min = 0, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(v) && v >= min && v <= max;
const pixels = (s: string, bytes: number) => typeof s === "string" && s.length === 4 * Math.ceil(bytes / 3) &&
  /^[a-zA-Z0-9_-]+={0,2}$/.test(s) && Buffer.byteLength(s, "base64url") === bytes;

function marker(value: Marker) {
  exact(value, "id,label");
  check(label(value.id) && label(value.label));
}
function grid(v: CaptureGrid) {
  exact(v, "height,panel,pitch_um,sha256,to_microscope,version,width");
  check(int(v.width, 8, 4096) && int(v.height, 8, 4096) && v.pitch_um === 2 && hash(v.sha256) &&
    label(v.panel, 256) && /^spaceranger-3\.0\.\d+$/.test(v.version) && Array.isArray(v.to_microscope) &&
    v.to_microscope.length === 3 && v.to_microscope.every(row => Array.isArray(row) && row.length === 3 &&
      row.every(n => Number.isFinite(n) && Math.abs(n) < 1e9)));
}
function box(v: RegionBox, source: CaptureGrid) {
  exact(v, "height,width,x,y");
  check(int(v.width, 1, 512) && int(v.height, 1, 512) &&
    int(v.x, 0, source.width - v.width) && int(v.y, 0, source.height - v.height),
  "Choose a region inside the tissue image, up to 512 squares per side.");
}

export function checkArea(v: HdArea) {
  exact(v, "content_sha256,feature,frame,image,levels,method,region,schema,software,source");
  check(v.schema === "loci.hd-region/v1" && v.method === "native-grid/sum-then-mask/half-open-clipped-center/v1" &&
    hash(v.content_sha256));
  const { source, feature, region, frame, software, levels } = v;
  grid(source);
  marker(feature);
  box(region, source);
  exact(software, "engine_version,kind,python_version,sha256");
  check(hash(software.sha256) && label(software.engine_version, 64) && label(software.python_version, 64) &&
    ["frozen-executable-sha256", "source-modules-sha256"].includes(software.kind));
  exact(frame, "height,width,x,y");
  check(frame.x === region.x - region.x % 8 && frame.y === region.y - region.y % 8 &&
    frame.x + frame.width === Math.min(source.width, 8 * Math.ceil((region.x + region.width) / 8)) &&
    frame.y + frame.height === Math.min(source.height, 8 * Math.ceil((region.y + region.height) / 8)) &&
    pixels(v.image, frame.width * frame.height) && Array.isArray(levels) && levels.length === 3);
  for (const [i, level] of levels.entries()) {
    exact(level, "bin_um,bins,counts,excluded,gained,lost,off_mask,positive,tissue,umi");
    const { bin_um, bins, excluded, positive, umi, gained, lost, off_mask } = level;
    const step = [1, 4, 8][i], size = Math.ceil(frame.width / step) * Math.ceil(frame.height / step);
    check(bin_um === 2 * step && int(bins, 0, size) && int(excluded, 0, size - bins) &&
      (bins ? positive !== null && int(positive, 0, bins) && umi !== null && int(umi, positive)
        : positive === null && umi === null) && [gained, lost, off_mask].every(n => int(n)) &&
      (umi ?? 0) === (levels[0].umi ?? 0) + gained + off_mask - lost &&
      pixels(level.counts, 4 * size) && pixels(level.tissue, size));
  }
}

export async function openVisium(worker: EngineWorkerClient, header: Header, ref: string | { study: Study; content_sha256: string }): Promise<Document> {
  const raw = await (typeof ref === "string"
    ? worker.request<Reply>("research_visium_inspect", { path: ref }, 0)
    : worker.request<Reply>("research_visium_get", ref, 0));
  if (typeof ref === "string" && path.extname(ref).toLowerCase() === ".h5") {
    check(raw.kind === "visium");
    const { source, overview, features } = raw;
    grid(source);
    check(typeof overview === "string" && overview.length <= 1600000 && /^iVBOR[a-zA-Z0-9+/=]+$/.test(overview));
    check(Array.isArray(features) && int(features.length, 1, 32768));
    features.forEach(marker);
    check(new Set(features.map(f => f.id)).size === features.length);
    return { ...header, kind: "visium", source, overview, features, sha256: source.sha256 };
  }
  check(raw.kind === "region");
  checkArea(raw.area);
  const sha256 = raw.area.content_sha256;
  check(typeof ref === "string" || sha256 === ref.content_sha256);
  return { ...header, kind: "region", area: raw.area, sha256,
    ...(typeof ref === "string" ? {} : { study_id: ref.study.project_id }) };
}

export class VisiumSession {
  private selection?: { input: Selection; sha: string };
  constructor(readonly data: Document, private readonly file: string) {}

  async measure(worker: EngineWorkerClient, query: unknown) {
    exact(query, "feature,overview,region,token");
    const { token, feature, region, overview } = query as VisiumQuery;
    const data = this.data;
    check(data.kind === "visium" && data.token === token && typeof overview === "boolean");
    box(region, data.source);
    const gene = data.features.find(row => row.id === feature);
    check(gene);
    const input = { path: this.file, sha256: data.sha256, feature, region };
    const reply = await worker.request<VisiumMeasurement>("research_visium_measure", { input, overview }, 0);
    checkArea(reply.area);
    const { area } = reply;
    check(isDeepStrictEqual(area.source, data.source) && isDeepStrictEqual(area.feature, gene) &&
      isDeepStrictEqual(area.region, region));
    if (overview) check(reply.overview && pixels(reply.overview,
      4 * Math.ceil(data.source.width / 8) * Math.ceil(data.source.height / 8)));
    this.selection = { input, sha: area.content_sha256 };
    return { area, ...(overview ? { overview: reply.overview } : {}) };
  }

  async act(worker: EngineWorkerClient, owner: BrowserWindow, active: () => boolean,
    token: unknown, operation: unknown, sha: unknown, project?: string, catalog?: StudyComparisons) {
    const data = this.data;
    const action = operation as RegionAction;
    check(token === data.token && ["save", "export", "csv", "verify"].includes(action));
    const study = project && catalog ? { project, project_id: catalog.project_id } : undefined;
    const stored = data.kind === "region" && data.study_id;
    if (stored) check(stored === study?.project_id);
    const selected = this.selection;
    const input = data.kind === "visium" ? selected?.input :
      stored ? { study, content_sha256: data.sha256 } : { path: this.file };
    check(input && typeof sha === "string" && hash(sha) && sha ===
      (data.kind === "region" ? data.sha256 : selected?.sha));
    const params: Record<string, unknown> = { input, content_sha256: sha };
    if (action === "verify") {
      check(data.kind === "region");
      const picked = await dialog.showOpenDialog(owner, {
        title: "Check the original Visium HD feature slice", properties: ["openFile"],
        filters: [{ name: "Feature slice", extensions: ["h5"] }],
      });
      if (picked.canceled) return false;
      check(picked.filePaths.length === 1 && path.isAbsolute(picked.filePaths[0]));
      params.original = picked.filePaths[0];
    } else if (action === "save") {
      check(study && catalog && !stored);
      const reply = await dialog.showMessageBox(owner, {
        type: "question", message: "Save this region in " + catalog.title + "?",
        detail: "The study will contain the image crop, tissue mask and counts for this gene at all three sizes. The original feature slice stays separate.",
        buttons: ["Cancel", "Save region"], defaultId: 1, cancelId: 0, noLink: true,
      });
      if (reply.response !== 1) return false;
      params.study = study;
    } else {
      const csv = action === "csv", ext = csv ? "csv" : "zarr";
      const gene = data.kind === "region" ? data.area.feature.label :
        data.features.find(f => f.id === selected?.input.feature)?.label;
      const name = gene?.replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 48) || "Gene";
      const picked = await dialog.showSaveDialog(owner, {
        title: csv ? "Export region counts" : "Export SpatialData region",
        defaultPath: `${name}-${sha.slice(0, 8)}.${ext}`,
        filters: [{ name: csv ? "Region counts" : "SpatialData", extensions: [ext] }],
      });
      if (picked.canceled) return false;
      check(picked.filePath && path.isAbsolute(picked.filePath) &&
        path.extname(picked.filePath).toLowerCase() === "." + ext, "Choose a new ." + ext + " destination.");
      params.destination = picked.filePath;
    }
    check(active() && this.selection === selected);
    const reply = await worker.request<{ content_sha256: string }>("research_visium_" + action, params, 0);
    check(active() && reply.content_sha256 === sha);
    return true;
  }
}
