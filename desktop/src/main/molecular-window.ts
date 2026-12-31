import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import type { AnnData, MolecularLocation, MolecularStudy, StudyComparisons } from "../shared/molecular";
import type { ResearchBridge } from "./research-bridge";
import { sanitizedWorkerErrorMessage } from "./worker-client";

type Bridge = Pick<ResearchBridge, "onViewDocumentChanged" | "chooseMolecular" | "clearMolecular" |
  "savedComparisons" | "withBoundaryStudy" | "openComparison" | "visiumAccess" | "boundaryAccess" | "cancelSectionRead" | "readMarker" | "molecularStudy" | "molecularGene" | "executeImageView" | "cancelImageView">;
type Factory = (owner: BrowserWindow) => { window: BrowserWindow; load(): Promise<void> };
type Entry = {
  window: BrowserWindow; id: string; ready: boolean; picking: boolean;
  standalone?: string; dirty?: boolean; saving?: boolean;
  catalog?: StudyComparisons | null; stored?: boolean; detached?: boolean;
  data?: AnnData; study?: MolecularStudy | null; find?: MolecularLocation; refresh?: symbol;
};

function current(condition: unknown): asserts condition {
  if (!condition) throw new Error("The molecular view changed. Reopen it from the current study.");
}

function focus(window: BrowserWindow) {
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

// The child can point to a row, never supply its own barcode, coordinates or counts.
export function molecularLocation(data: AnnData, study: MolecularStudy, request: unknown): MolecularLocation {
  current(request && typeof request === "object" &&
    Object.keys(request).sort().join(",") === "feature,matrix,observation,section,token");
  const { token, matrix, feature, observation, section: id } = request as Record<string, unknown>;
  current(token === data.token && typeof matrix === "string" && data.matrices.includes(matrix));
  const axis = matrix === "raw/X" ? data.raw_features : data.features;
  current(typeof feature === "string" && axis.some(f => f.id === feature));
  const row = data.observations.find(o => o.id === observation);
  const section = study.sections.find(s => s.id === id);
  const projectId = study.project.project_id;
  current(projectId && row && section && row.library === section.library_id &&
    (row.section === null ? study.sections.filter(s => s.library_id === row.library).length === 1
      : row.section === section.section_id) && (row.sample === null || row.sample === section.sample_id));
  current(study.sources.some(s => s.id === section.source_id && s.sha256 === section.source_sha256 &&
    s.locator_state !== "relink-required"));
  return { projectId, section, feature, barcode: row.barcode };
}

// Resolve the direction from the image to the file against both live identities.
// Only return a file row, never a free-form selection supplied by the opener.
function fileRow(data: AnnData, study: MolecularStudy, location: MolecularLocation): MolecularStudy["find"] {
  const { feature, barcode } = location;
  const section = study.sections.find(s => s.id === location.section.id);
  if (study.project.project_id !== location.projectId || !section || !isDeepStrictEqual(section, location.section))
    return { error: "No matching tissue section. Check the file, library and section IDs." };
  const matches = data.observations.filter(o => o.barcode === barcode && o.library === section.library_id &&
    (o.section === null || o.section === section.section_id));
  if (matches.length !== 1)
    return { error: matches.length ? "More than one row matches this spot. Check observation IDs."
      : "This spot is absent from the file for the selected section." };
  const matrix = data.matrices.find(m => (m === "raw/X" ? data.raw_features : data.features).some(f => f.id === feature));
  if (!matrix) return { error: "The selected gene ID is absent from this file." };
  const observation = matches[0].id;
  try {
    molecularLocation(data, study, { token: data.token, matrix, feature, observation, section: section.id });
    return { section: section.id, feature, observation };
  } catch {
    return { error: "Cannot verify this spot. Check the sample, section and linked image." };
  }
}

export class MolecularWindow {
  private owner?: BrowserWindow;
  private entry?: Entry;
  private suspended = false;
  private readonly unsubscribe: () => void;

  constructor(private readonly bridge: Bridge, private readonly create: Factory) {
    this.unsubscribe = bridge.onViewDocumentChanged(() => {
      const entry = this.entry;
      // Keep unsaved strokes from a local file, never a grant from the previous study.
      if (entry?.standalone && !entry.find && !entry.stored) {
        entry.catalog = null;
        entry.detached = true;
        entry.window.webContents.send("loci-molecular:detached");
        return;
      }
      this.close();
    });
  }

  registerMain(owner: BrowserWindow) {
    this.owner = owner;
    const revoke = () => { if (this.owner === owner) this.close(); };
    owner.on("closed", () => { revoke(); if (this.owner === owner) this.owner = undefined; });
    owner.webContents.on("render-process-gone", revoke);
    owner.webContents.on("did-start-navigation", (details, _url, same, top) => {
      if ((details.isMainFrame ?? top) !== false && !(details.isSameDocument ?? same)) revoke();
    });
  }

  private readonly close = () => {
    const entry = this.entry;
    if (!entry) return;
    this.entry = undefined;
    this.bridge.clearMolecular();
    this.bridge.cancelImageView(entry.id);
    if (!entry.window.isDestroyed()) entry.window.destroy();
  };

  confirmLeave(): boolean {
    const entry = this.entry;
    if (!entry || entry.window.isDestroyed()) return true;
    if (entry.saving) {
      focus(entry.window);
      return false;
    }
    return !entry.dirty || dialog.showMessageBoxSync(entry.window, {
      type: "warning", title: "Unsaved boundary", message: "Discard the unsaved comparison?",
      detail: "Keep editing to compare counts or save a copy. The original section is unchanged.",
      buttons: ["Keep editing", "Discard comparison"], defaultId: 0, cancelId: 0, noLink: true,
    }) === 1;
  }

  suspend() { this.suspended = true; }
  resume() { this.suspended = false; }
  dispose() {
    this.suspend();
    this.close();
    this.unsubscribe();
  }

  private async open(owner: BrowserWindow, find?: MolecularLocation) {
    if (this.entry) {
      const entry = this.entry;
      if (find) {
        if (entry.picking || entry.saving || !entry.ready) throw new Error("Finish opening the molecular file first.");
        if (entry.dirty) {
          focus(entry.window);
          throw new Error("Save or discard the boundary comparison before looking up this spot.");
        }
        entry.find = find;
        entry.window.webContents.send("loci-molecular:find");
      }
      if (entry.ready) focus(entry.window);
      return;
    }
    const { window, load } = this.create(owner);
    const entry: Entry = { window, id: randomUUID(), ready: false, picking: false, find };
    this.entry = entry;
    const revoke = () => { if (this.entry === entry) this.close(); };
    window.on("close", event => {
      if (this.entry === entry && !this.suspended && !this.confirmLeave()) event.preventDefault();
    });
    window.on("closed", revoke);
    window.webContents.on("render-process-gone", revoke);
    window.webContents.on("did-start-navigation", (details, _url, same, top) => {
      if (entry.ready && (details.isMainFrame ?? top) !== false && !(details.isSameDocument ?? same)) revoke();
    });
    try {
      await load();
      if (this.entry === entry) {
        entry.ready = true;
        if (!this.suspended) focus(window);
      }
    } catch {
      revoke();
      throw new Error("Could not open the molecular window. Try again.");
    }
  }

  registerIpc() {
    ipcMain.handle("loci-molecular:open", async (event, ...args) => {
      const owner = this.owner;
      current(args.length <= 1 && !this.suspended && owner && !owner.isDestroyed() &&
        owner.webContents === event.sender && event.senderFrame && event.senderFrame === event.sender.mainFrame);
      const [find] = args;
      if (args.length) current(find && typeof find === "object" &&
        Object.keys(find).sort().join(",") === "barcode,feature,projectId,section" &&
        [find.projectId, find.section?.id, find.barcode, find.feature].every(v => typeof v === "string" && v.length > 0));
      await this.open(owner, find);
    });

    const handle = (name: string, count: number,
      action: (entry: Entry, ...args: unknown[]) => Promise<unknown>) => {
      ipcMain.handle("loci-molecular:" + name, async (event: IpcMainInvokeEvent, ...args: unknown[]) => {
        const entry = this.entry;
        current(!this.suspended && entry && !entry.window.isDestroyed() && !event.sender.isDestroyed() &&
          event.sender === entry.window.webContents && event.senderFrame && event.senderFrame === event.sender.mainFrame &&
          args.length === count);
        try {
          const data = entry.data;
          const result = await action(entry, ...args);
          current(this.entry === entry && (name === "choose" || name === "from-study" || entry.data === data));
          return result;
        } catch (error) {
          throw new Error(sanitizedWorkerErrorMessage(error instanceof Error ? error.message : error));
        }
      });
    };
    handle("cancel-read", 0, async entry => !entry.saving && this.bridge.cancelSectionRead());
    handle("leave", 0, async entry => !entry.picking && this.confirmLeave());
    handle("draft", 2, async (entry, token, dirty) => {
      current(entry.standalone && entry.standalone === token && typeof dirty === "boolean");
      entry.dirty = dirty;
    });
    handle("measure-region", 1, async (entry, query) => {
      const { session, worker, current: active } = this.bridge.visiumAccess();
      current(!entry.picking && !entry.stored && session.data.token === entry.standalone);
      const result = await session.measure(worker, query);
      current(active() && session.data.token === entry.standalone && !entry.picking);
      return result;
    });
    handle("region-action", 3, async (entry, token, action, sha) => {
      const { session, worker, current: active } = this.bridge.visiumAccess();
      current(!entry.picking && session.data.token === entry.standalone);
      const catalog = entry.catalog;
      const run = (project?: string) => session.act(worker, entry.window,
        () => active() && this.entry === entry && session.data.token === entry.standalone &&
          (!project || (!entry.detached && catalog === entry.catalog)),
        token, action, sha, project, catalog ?? undefined);
      entry.saving = entry.picking = true;
      try {
        const inStudy = entry.stored || action === "save";
        current(!inStudy || (catalog && !entry.detached));
        const result = inStudy ? await this.bridge.withBoundaryStudy(run) : await run();
        if (result && action === "save" && catalog && this.owner && !this.owner.isDestroyed())
          this.owner.webContents.send("loci-molecular:study-changed", catalog.project_id);
        return result;
      } finally {
        entry.saving = entry.picking = false;
      }
    });
    const boundary = (name: string, count: number,
      run: (access: ReturnType<Bridge["boundaryAccess"]>, entry: Entry, ...args: unknown[]) => Promise<unknown>) => {
      handle(name, count, async (entry, ...args) => {
        current(!entry.picking && entry.standalone);
        const access = this.bridge.boundaryAccess();
        current(access.session.data.token === entry.standalone);
        entry.picking = true;
        entry.saving = ["save", "retain", "export-comparison", "grant-counts"].includes(name);
        try {
          const result = await run(access, entry, ...args);
          current(access.current());
          if (result && (name === "retain" || name === "grant-counts") && entry.catalog &&
              this.entry === entry && this.owner && !this.owner.isDestroyed()) {
            this.owner.webContents.send("loci-molecular:study-changed", entry.catalog.project_id);
          }
          return result;
        } finally {
          entry.picking = false;
          entry.saving = false;
        }
      });
    };
    boundary("field", 2, ({ session, worker }, _, token, center) => session.open(worker, token, center));
    boundary("compare", 1, ({ session, worker }, _, value) => session.compare(worker, value));
    boundary("save", 1, ({ session, worker, current }, entry, value) => session.save(worker, entry.window, value, current));
    boundary("verify", 1, ({ session, worker, current }, entry, token) => session.verify(worker, entry.window, token, current));
    boundary("retain", 1, ({ session, worker, current: active }, entry, value) => {
      const { catalog } = entry;
      current(catalog && !entry.detached && !entry.stored);
      return this.bridge.withBoundaryStudy(project =>
        session.save(worker, entry.window, value, active, { project, catalog }));
    });
    for (const name of ["export-comparison", "grant-counts"] as const) {
      boundary(name, 1, ({ session, worker, current: active }, entry, token) => {
        const { catalog } = entry;
        current(catalog && !entry.detached && (entry.stored || (name === "export-comparison" && session.data.kind === "section")));
        return this.bridge.withBoundaryStudy(async project => name === "export-comparison"
          ? session.exportComparison(worker, entry.window, token, active, project, catalog)
          : session.grantCounts(worker, entry.window, token, active, project, catalog));
      });
    }
    handle("comparisons", 0, async entry => {
      if (entry.find || entry.detached) return null;
      current(!entry.picking);
      const catalog = await this.bridge.savedComparisons();
      current(!entry.detached && !entry.picking);
      entry.catalog = catalog;
      return catalog;
    });
    handle("from-study", 1, async (entry, sha) => {
      const { catalog } = entry;
      current(catalog && !entry.picking && !entry.detached && !entry.find &&
        typeof sha === "string" && catalog.items.some(row => row.content_sha256 === sha));
      if (!this.confirmLeave()) return null;
      entry.picking = true;
      try {
        const file = await this.bridge.openComparison(catalog, sha);
        current(this.entry === entry && !entry.detached);
        this.bridge.cancelImageView(entry.id);
        entry.data = entry.study = undefined;
        entry.standalone = file.token;
        entry.stored = true;
        entry.dirty = false;
        entry.window.setTitle(file.kind === "region" ? file.area.feature.label + " — Tissue region" : file.edit.target + " — Boundary comparison");
        return file;
      } finally { entry.picking = false; }
    });
    handle("choose", 0, async entry => {
      current(!entry.picking);
      if (!this.confirmLeave()) return null;
      entry.picking = true;
      try {
        const file = await this.bridge.chooseMolecular(!!entry.find, () => {
          if (this.entry === entry) entry.window.webContents.send("loci-molecular:section-read");
        });
        current(this.entry === entry);
        if (!file) entry.find = undefined;
        if (file) {
          this.bridge.cancelImageView(entry.id);
          entry.data = file.kind === "anndata" ? file : undefined;
          entry.standalone = ["section", "comparison", "region", "visium"].includes(file.kind) ? file.token : undefined;
          entry.dirty = false;
          entry.stored = false;
          entry.study = undefined;
          entry.window.setTitle(file.name + " — Molecular data");
        }
        return file;
      } finally { entry.picking = false; }
    });
    handle("study", 0, async entry => {
      const data = entry.data;
      current(data);
      const refresh = Symbol();
      entry.refresh = refresh;
      const find = entry.find;
      entry.find = undefined;
      const study = await this.bridge.molecularStudy();
      current(data === entry.data && refresh === entry.refresh);
      if (study) {
        // Retain every candidate for rows without a section, so a repeated library
        // stays ambiguous. Explicit section IDs never grant access to sibling images.
        const libraries = new Map<string, Set<string | null>>();
        for (const row of data.observations) {
          if (row.library === null) continue;
          if (!libraries.has(row.library)) libraries.set(row.library, new Set());
          libraries.get(row.library)!.add(row.section);
        }
        study.sections = study.sections.filter(s => {
          const sections = libraries.get(s.library_id);
          return sections?.has(null) || sections?.has(s.section_id);
        });
        study.sources = study.sources.filter(s => study.sections.some(section => section.source_id === s.id));
      }
      entry.study = study;
      return study && find ? { ...study, find: fileRow(data, study, find) } : study;
    });
    handle("marker", 1, async (entry, request) => {
      current(entry.data);
      return this.bridge.readMarker(request);
    });
    handle("gene", 1, async (entry, request) => {
      const { id, feature_id } = (request ?? {}) as Record<string, unknown>;
      current(entry.study?.sections.some(s => s.id === id) && entry.data &&
        (entry.data.features.some(f => f.id === feature_id) || entry.data.raw_features.some(f => f.id === feature_id)));
      return this.bridge.molecularGene(request);
    });
    handle("image", 2, async (entry, operation, request) => {
      current(operation === "viewer_defaults" || operation === "viewer_tile");
      const source = entry.study?.sources.find(s => s.id === (request as { source_id?: unknown })?.source_id);
      const data = entry.data;
      current(source && data && source.locator_state !== "relink-required");
      return this.bridge.executeImageView({
        viewId: entry.id, sessionEpoch: data.token, generation: 0,
        sourceId: source.id, sourceSha256: source.sha256, resultId: null, resultRevisionHash: null,
      }, operation, request, undefined, "read", () => current(this.entry === entry && entry.data === data));
    });
    handle("focus", 0, async () => {
      current(this.owner && !this.owner.isDestroyed());
      focus(this.owner);
    });
    handle("reveal", 1, async (entry, request) => {
      current(entry.data && entry.study && this.owner && !this.owner.isDestroyed());
      const { data, study } = entry;
      const location = molecularLocation(data, study, request);
      // Registration can add a second section to a formerly unique library
      // without replacing the study or invalidating the open document.
      const fresh = await this.bridge.molecularStudy();
      current(this.entry === entry && entry.data === data && entry.study === study && !this.suspended &&
        this.owner && !this.owner.isDestroyed());
      if (!fresh || fresh.project.project_id !== location.projectId ||
          !isDeepStrictEqual(fresh.sections.find(s => s.id === location.section.id), location.section)) {
        throw new Error("The registered section changed. Refresh tissue links before opening this spot.");
      }
      molecularLocation(data, fresh, request);
      this.owner.webContents.send("loci-molecular:location", location);
      focus(this.owner);
    });
  }
}
