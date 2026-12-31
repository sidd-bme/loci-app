import { checkAssay } from "../shared/plate-assay";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { dialog, ipcMain, type BrowserWindow, type IpcMainInvokeEvent } from "electron";
import { address, differenceLabel, groupIds, selectionLabel, signalLabel, traceRoles } from "../shared/instrument";
import type { DataIntent, InstrumentPlate, InstrumentSession, RunKey, SavedRun, InstrumentView } from "../shared/instrument";
import type { ResearchBridge } from "./research-bridge";
import { sanitizedWorkerErrorMessage } from "./worker-client";
import { assayImageLookup } from "./assay-image-lookup";

export type InstrumentRead =
  | { paths: string[]; expected: string | null; view: InstrumentView | null }
  | RunKey & { project_id: string; view: InstrumentView | null };
export type InstrumentChange =
  | { action: "add"; paths: string[]; sha256: string; view: InstrumentView }
  | RunKey & { action: "pin"; view: InstrumentView }
  | RunKey & { action: "relink"; paths: string[] };
type Bridge = Pick<ResearchBridge, "onViewDocumentChanged" | "instrumentCatalog" | "readInstrument" | "saveInstrument" | "instrumentComparison" | "shareInstrument">;
type Factory = (owner: BrowserWindow) => { window: BrowserWindow; load(): Promise<void> };
type Entry = {
  window: BrowserWindow; ready: boolean; loading: boolean; writing: boolean;
  session?: InstrumentSession;
  initial?: DataIntent;
  dropped?: string[];
  preview?: { paths: string[]; sha256: string };
  lookup?: { id: string; verify(): Promise<void> };
};

function current(ok: unknown): asserts ok {
  if (!ok) throw new Error("The data selection changed. Reopen the run in the active study.");
}

function from(window: BrowserWindow | undefined, event: IpcMainInvokeEvent) {
  current(window && !window.isDestroyed() && !event.sender.isDestroyed() && window.webContents === event.sender &&
    event.senderFrame && event.senderFrame === event.sender.mainFrame);
}

function focus(window: BrowserWindow) {
  if (window.isMinimized()) window.restore();
  window.show();
  window.focus();
}

function view(value: unknown): InstrumentView {
  current(value && typeof value === "object");
  const signal = Object.hasOwn(value, "signal");
  const trace = Object.hasOwn(value, "trace");
  const interval = Object.hasOwn(value, "interval");
  const grouped = Object.hasOwn(value, "groups");
  const difference = Object.hasOwn(value, "reference_group");
  const fields = ["compare", "cursor", "reading", "window"];
  if (Object.hasOwn(value, "assay")) {
    const selection = value as InstrumentView;
    current(!trace && !interval && selection.window === null && selection.cursor === null);
    checkAssay(selection.assay!, selection.signal ?? 1, signal ? 96 : 384);
    fields.push("assay");
  }
  if (signal) fields.push("signal");
  if (trace) fields.push("trace");
  if (interval) fields.push("interval");
  if (grouped) fields.push("groups");
  if (difference) fields.push("reference_group");
  current(Object.keys(value).sort().join(",") === fields.sort().join(","));
  const v = value as InstrumentView;
  const index = (x: unknown) => typeof x === "number" && Number.isSafeInteger(x) && x >= 0;
  current(index(v.reading) && (v.compare === null || index(v.compare) && v.compare !== v.reading) &&
    (v.cursor === null || index(v.cursor)) &&
    (v.window === null || Array.isArray(v.window) && v.window.length === 2 &&
      index(v.window[0]) && index(v.window[1]) && v.window[0] < v.window[1]));
  if (interval) current(!signal && !trace && Array.isArray(v.interval) && v.interval.length === 2 &&
    index(v.interval[0]) && index(v.interval[1]) && v.interval[0] < v.interval[1]);
  if (signal) current(Number.isInteger(v.signal) && v.signal! >= 1 && v.signal! <= 32 && v.cursor === null && v.window === null);
  if (trace) current(!signal && !grouped && traceRoles.some(role => role === v.trace));
  if (difference) current(grouped && v.groups?.["1"] && v.groups["2"] &&
    (v.reference_group === "1" || v.reference_group === "2"));
  if (grouped) {
    const groups = v.groups;
    current(groups && typeof groups === "object" && !Array.isArray(groups) && Object.keys(groups).length &&
      Object.keys(groups).every(k => k === "1" || k === "2"));
    const used = new Set<number>();
    for (const id of groupIds) {
      if (!Object.hasOwn(groups, id)) continue;
      const g = groups[id];
      current(g && Object.keys(g).sort().join(",") === "omit,wells");
      for (const list of [g.wells, g.omit]) {
        current(Array.isArray(list) && list.length <= 384);
        for (const [i, n] of list.entries()) current(index(n) && n < 384 && (!i || n > list[i - 1]));
      }
      current(g.omit.length < g.wells.length && g.omit.every(i => g.wells.includes(i)));
      for (const n of g.wells) { current(!used.has(n)); used.add(n); }
    }
  }
  return v;
}

function comparisonDisclosure(saved: SavedRun, plate: InstrumentPlate) {
  const choice = view(saved.view);
  const reference = choice.reference_group, groups = choice.groups;
  current(reference && groups && plate.columns * plate.rows === saved.count);
  const position = choice.cursor ?? choice.window?.[0] ?? 0;
  const time = plate.times[position];
  current(plate.times.length ? Number.isFinite(time) : choice.cursor === null && !choice.window);
  const when = plate.times.length ? `${time} s (round ${position + 1})` : "endpoint";
  const counts = groupIds.map(id => {
    const group = groups[id]!;
    current(group.wells.every(i => i < saved.count));
    const wells = group.wells.map(i => address(i, plate.columns));
    const list = wells.length <= 8 ? wells.join(", ") : wells.length + " wells";
    const left = group.omit.map(i => address(i, plate.columns));
    const omit = left.length <= 5 ? left.join(", ") : left.length + " wells";
    return `Group ${id} includes ${list}.` + (left.length ? ` Kept leaves out ${omit}.` : "");
  });
  return [
    `${differenceLabel(reference)} at ${when}` + (choice.signal ? `, signal ${choice.signal}` : ""),
    ...counts,
    "Shares all group readings, even those left out, with source positions, means and differences. No other wells, rounds or signals.",
  ].join("\n");
}

function target(entry: Entry, value: unknown): RunKey {
  current(value && typeof value === "object" && Object.keys(value).sort().join(",") === "revision,sha256");
  const { sha256, revision } = value as RunKey;
  current(typeof sha256 === "string" && /^[a-f0-9]{64}$/.test(sha256));
  current(revision === 0 ? entry.preview?.sha256 === sha256
    : entry.session?.runs.some(row => row.sha256 === sha256 && row.revision === revision));
  return { sha256, revision };
}

async function pick(window: BrowserWindow, relink = false) {
  const picked = await dialog.showOpenDialog(window, {
    title: relink ? "Relink the original exports" : "Open instrument data",
    message: relink ? "Choose the same files, in either order." : "Choose a plate, NanoDrop, RDML or RDES file. Select two matching exports to compare.",
    properties: ["openFile", "multiSelections"],
    filters: [{ name: "Instrument exports", extensions: ["csv", "tsv", "txt", "rdml", "rdm"] }],
  });
  return picked.canceled ? null : picked.filePaths;
}

function locations(files: unknown): string[] {
  if (!Array.isArray(files) || !files.length || files.length > 2 ||
      !files.every(p => typeof p === "string" && path.isAbsolute(p) && !p.includes("\0"))) {
    throw new Error("Choose one export or a matching pair from the same run.");
  }
  return files;
}

/** One full-size sandbox. Its only grants are the current picker result and the verified study catalog. */
export class InstrumentWindow {
  private owner?: BrowserWindow;
  private entry?: Entry;
  private suspended = false;
  private readonly unsubscribe: () => void;

  constructor(private readonly bridge: Bridge, private readonly create: Factory) {
    this.unsubscribe = bridge.onViewDocumentChanged(reason => {
      const entry = this.entry;
      if (!entry || (reason === "instrument" && entry.writing)) return;
      if (reason !== "copy") { this.close(); return; }
      this.invalidateLookup(entry);
      entry.session = undefined;
      entry.preview = entry.dropped = entry.initial = undefined;
      entry.window.webContents.send("loci-instrument:copy");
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

  private invalidateLookup(entry: Entry) {
    if (!entry.lookup) return;
    entry.lookup = undefined;
    if (this.owner && !this.owner.isDestroyed() && !this.owner.webContents.isDestroyed())
      this.owner.webContents.send("loci-instrument:assay-images", null);
  }

  private close() {
    const entry = this.entry;
    if (entry) this.invalidateLookup(entry);
    this.entry = undefined;
    if (entry && !entry.window.isDestroyed()) entry.window.destroy();
  }

  confirmLeave() {
    const entry = this.entry;
    if (!entry?.writing || entry.window.isDestroyed()) return true;
    focus(entry.window);
    return false;
  }

  suspend() { this.suspended = true; }
  resume() { this.suspended = false; }
  dispose() { this.suspend(); this.close(); this.unsubscribe(); }

  private async open(owner: BrowserWindow, initial?: DataIntent, dropped?: string[]) {
    if (this.entry) {
      const entry = this.entry;
      if (entry.ready) focus(entry.window);
      if (initial) {
        if (entry.loading || !entry.ready || !entry.session) throw new Error("Finish opening the current run first.");
        entry.dropped = dropped;
        entry.window.webContents.send("loci-instrument:command", initial);
      }
      return;
    }
    const { window, load } = this.create(owner);
    const entry: Entry = { window, ready: false, loading: false, writing: false, initial, dropped };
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
      throw new Error("Could not open Data Analysis. Try again.");
    }
  }

  menu(command: "save" | "open") {
    if (this.suspended || !this.owner || this.owner.isDestroyed()) return false;
    const entry = this.entry;
    if (command === "save" && !entry?.window.isFocused()) return false;
    if (entry?.ready) {
      focus(entry.window);
      entry.window.webContents.send("loci-instrument:command", command);
    } else if (!entry) {
      void this.open(this.owner).catch(() => dialog.showErrorBox("Data Analysis", "Could not open the data window."));
    }
    return true;
  }

  registerIpc() {
    ipcMain.handle("loci-instrument:open", (event, ...args) => {
      const owner = this.owner;
      from(owner, event);
      current(owner && !this.suspended && args.length <= 1);
      if (!args.length) return this.open(owner);
      const [run] = args;
      current(run && typeof run === "object" && Object.keys(run).sort().join(",") === "revision,sha256" &&
        typeof run.sha256 === "string" && /^[a-f0-9]{64}$/.test(run.sha256) &&
        Number.isSafeInteger(run.revision) && run.revision > 0);
      return this.open(owner, { sha256: run.sha256, revision: run.revision });
    });
    ipcMain.handle("loci-instrument:drop-from-study", (event, ...args) => {
      const owner = this.owner;
      from(owner, event);
      current(owner && !this.suspended && args.length === 1);
      return this.open(owner, "dropped", locations(args[0]));
    });
    ipcMain.handle("loci-instrument:list", async (event, ...args) => {
      const owner = this.owner;
      from(owner, event);
      current(owner && !this.suspended && args.length === 1 && typeof args[0] === "string");
      const catalog = await this.bridge.instrumentCatalog();
      current(this.owner === owner && !this.suspended && catalog.project?.project_id === args[0]);
      return catalog.runs;
    });
    ipcMain.handle("loci-instrument:check-images", async (event, ...args) => {
      const owner = this.owner, entry = this.entry, lookup = entry?.lookup;
      from(owner, event);
      current(entry && !this.suspended && !entry.loading && lookup && args.length === 1 && args[0] === lookup.id);
      try {
        await lookup.verify();
        current(this.owner === owner && this.entry === entry && entry.lookup === lookup && !this.suspended);
        entry.lookup = undefined;
      } catch {
        throw new Error("The saved assay could not be verified. Find images again from the current run.");
      }
    });

    const handle = (name: string, count: number,
      action: (entry: Entry, ...args: unknown[]) => Promise<unknown>) => {
      ipcMain.handle("loci-instrument:" + name, async (event, ...args) => {
        const entry = this.entry;
        current(entry && !this.suspended && args.length === count);
        from(entry.window, event);
        if (count) current(entry.session && args.shift() === entry.session.binding);
        if (entry.loading) throw new Error("Wait for the current selection to finish.");
        if (name !== "show-study") this.invalidateLookup(entry);
        entry.loading = true;
        try {
          return await action(entry, ...args);
        } catch (error) {
          throw new Error(sanitizedWorkerErrorMessage(error instanceof Error ? error.message : ""));
        } finally {
          entry.loading = false;
        }
      });
    };

    handle("session", 0, async entry => {
      const catalog = await this.bridge.instrumentCatalog();
      current(this.entry === entry && !this.suspended);
      entry.session = { ...catalog, binding: randomUUID() };
      const { initial } = entry;
      entry.initial = undefined;
      return { ...entry.session, initial };
    });

    handle("show-study", 0, async () => { current(this.owner); focus(this.owner); });
    handle("find-images", 4, async (entry, value, hash, index) => {
      const owner = this.owner, session = entry.session!;
      const projectId = session.project?.project_id;
      const key = target(entry, value);
      const saved = session.runs.find(r => r.sha256 === key.sha256);
      current(owner && projectId && key.revision > 0 && saved?.linked && saved.view_sha256 === hash &&
        saved.view.assay && typeof index === "number" && Number.isSafeInteger(index) && index >= 0 && index < saved.count);
      const read = async () => {
        current(this.entry === entry && session === entry.session && !this.suspended);
        const page = await this.bridge.readInstrument({ ...key, project_id: projectId, view: null });
        current(this.owner === owner && this.entry === entry && session === entry.session && !this.suspended);
        return assayImageLookup(projectId, saved, index, page);
      };
      const lookup = await read();
      const id = randomUUID();
      entry.lookup = { id, verify: async () => { current(JSON.stringify(await read()) === JSON.stringify(lookup)); } };
      owner.webContents.send("loci-instrument:assay-images", { id, ...lookup });
      focus(owner);
    });
    handle("save-as", 1, async entry => {
      current(this.owner && entry.session?.project);
      this.owner.webContents.send("loci:save-project-requested");
    });

    const preview = async (entry: Entry, files?: unknown) => {
      const session = entry.session;
      const dropped = entry.dropped;
      entry.dropped = undefined;
      const paths = files === undefined ? dropped ?? await pick(entry.window) : files;
      if (paths === null) return null;
      current(!this.suspended && this.entry === entry && entry.session === session);
      const page = await this.bridge.readInstrument({ paths: locations(paths), expected: null, view: null });
      current(!this.suspended && this.entry === entry && entry.session === session);
      const originals = locations(paths);
      // Name a paired study after its trace regardless of picker order.
      const primary = originals.find(p => path.basename(p) === (page.file_labels?.rdml ?? page.file_labels?.amplification ?? page.file_labels?.spectra));
      entry.preview = { paths: primary ? [primary, ...originals.filter(p => p !== primary)] : originals, sha256: page.sha256 };
      return page;
    };
    handle("choose", 1, preview);
    handle("drop", 2, preview);

    handle("read", 3, async (entry, value, selection) => {
      const session = entry.session;
      const key = target(entry, value);
      const next = selection === null ? null : view(selection);
      const result = await this.bridge.readInstrument(key.revision === 0
        ? { paths: entry.preview!.paths, expected: key.sha256, view: next }
        : { ...key, project_id: session!.project!.project_id, view: next });
      current(!this.suspended && this.entry === entry && session === entry.session && result.sha256 === key.sha256);
      return result;
    });

    const comparison = async (entry: Entry, value: unknown, operation: "export" | "verify", hash?: unknown) => {
      const session = entry.session!;
      const key = target(entry, value);
      current(session.project && key.revision > 0);
      const saved = session.runs.find(r => r.sha256 === key.sha256)!;
      current(saved.linked && (operation === "verify" || (typeof hash === "string" && hash === saved.view_sha256)));
      const filters = [{ name: "Loci instrument comparison", extensions: ["zip"] }];
      const check = () => current(!this.suspended && this.entry === entry && entry.session === session);
      const numbers = [saved.view.reading, saved.view.compare].flatMap(n => n === null ? [] : [n + 1]);
      const n = saved.view.signal;
      const signal = n && saved.signals?.[n - 1];
      current(!n || !!signal);
      const trace = saved.view.trace;
      current(!trace || (traceRoles.includes(trace) && !!(saved.members.rdml || saved.members[trace]) && !n));
      const caption = trace ? `${saved.members.rdml ? "RDML" : "RDES"} ${trace} ${numbers.join(" and ")}` : n ? "Plate signal " + n : saved.members.plate ? "Plate and wells" : numbers.length > 1 ? "Readings " + numbers.join(" and ") : "Reading " + numbers[0];
      let request: { destination: string; view_sha256: string } | { source: string };
      if (operation === "export") {
        const result = await dialog.showSaveDialog(entry.window, {
          title: "Export " + caption.toLowerCase(), buttonLabel: "Export", filters, defaultPath: caption + ".zip",
          message: (signal ? "Signal " + n + " only (" + signalLabel(signal) + "). " : "")
            + (trace && saved.members.rdml ? `Selected RDML ${trace} traces, exclusion markers, reported calls${saved.members[trace] ? " from both files" : ""} and available figures`
            : trace ? `Selected ${trace} traces, reported ${trace === "amplification" ? "Cq" : "Tm"} and available figures`
            : saved.view.reference_group ? "All wells, group membership, omissions, summaries, differences and available figures"
            : saved.view.groups ? "All wells, group membership, omissions, summaries and available figures"
            : saved.members.plate ? "All wells, the selected map and available traces"
            : saved.members.spectra ? "Full tables and available SVG and PNG figures" : "Reported values and source rows")
            + (saved.view.interval ? ", including a separate interval table" : "")
            + (saved.view.assay ? " with a verification record. Includes all assigned assay codes, levels, exclusions and results. Excludes original labels and paths. Choose a new filename."
              : " with a verification record. Excludes sample names and file paths. Choose a new filename."),
        });
        if (result.canceled || !result.filePath) return null;
        request = { destination: result.filePath, view_sha256: saved.view_sha256 };
      } else {
        const result = await dialog.showOpenDialog(entry.window, {
          title: "Verify exported readings", filters, properties: ["openFile"],
          message: "Reopen a comparison from this run using its original files. Your saved view stays unchanged.",
        });
        if (result.canceled) return null;
        current(result.filePaths.length === 1);
        request = { source: result.filePaths[0] };
      }
      check();
      entry.writing = true;
      try {
        const receipt = await this.bridge.instrumentComparison(session.project.project_id, key, request);
        check();
        current(receipt.sha256 === key.sha256 && receipt.action === operation &&
          (operation === "export" ? receipt.revision === key.revision && receipt.view_sha256 === hash
            : receipt.current_revision === key.revision));
        return receipt;
      } finally { entry.writing = false; }
    };
    handle("export", 3, (entry, key, hash) => comparison(entry, key, "export", hash));
    handle("verify", 2, (entry, key) => comparison(entry, key, "verify"));

    handle("grant", 3, async (entry, value, hash) => {
      const session = entry.session!;
      const key = target(entry, value);
      const project = session.project;
      current(project?.saved && key.revision > 0);
      const saved = session.runs.find(r => r.sha256 === key.sha256);
      current(saved?.linked && typeof hash === "string" && hash === saved.view_sha256);
      const { reading, compare, trace } = saved.view;
      current(!trace || (traceRoles.includes(trace) && !!(saved.members.rdml || saved.members[trace]) && !saved.view.signal));
      current([reading, compare].every(i => i === null || (i >= 0 && i < saved.count)));
      const plate = !!saved.members.plate;
      current(!plate || saved.count === 96 || saved.count === 384);
      const signal = saved.view.signal;
      const settings = signal ? saved.signals?.[signal - 1] : undefined;
      current(!signal || (plate && !!settings));
      const label = selectionLabel({ reading, compare, plate_size: plate ? saved.count : null, signal, settings, trace });
      const selection = plate ? label : label.toLowerCase();
      const check = () => current(!this.suspended && this.entry === entry && session === entry.session);
      let comparison = "";
      if (saved.view.reference_group) {
        current(plate && !trace);
        const page = await this.bridge.readInstrument({ ...key, project_id: project.project_id, view: null });
        check();
        current(page.plate && page.sha256 === key.sha256 && page.view_sha256 === hash);
        comparison = comparisonDisclosure(saved, page.plate);
      }
      const assay = saved.view.assay;
      let results = "";
      if (assay) {
        current(plate && !trace && !saved.view.interval && saved.view.cursor === null && !saved.view.window);
        checkAssay(assay, signal ?? 1, saved.count);
        const summary = selectionLabel({ assay: true, signal: assay.signal, settings, unit: assay.unit,
          background: assay.background, weighting: assay.weighting,
          wells: assay.wells.length, omitted: assay.wells.filter(w => w.omit).length });
        results = `\n\nAssay results\n${summary}. Includes all assigned readings, even omitted ones, `
          + "with source positions, roles, levels, calibration and estimates. Codes, specimen links and group comparisons stay private.";
      }
      const choices = [
        { button: comparison || assay ? "Selected wells…" : "Create access bundle…",
          scope: undefined, schema: "loci.agent-policy/v12", prefix: "Loci-readings-" },
        ...(comparison ? [{ button: "Group comparison…", scope: "plate-groups" as const,
          schema: "loci.agent-policy/v13", prefix: "Loci-groups-" }] : []),
        ...(assay ? [{ button: "Assay results…", scope: "plate-assay" as const,
          schema: "loci.agent-policy/v14", prefix: "Loci-assay-" }] : []),
      ];
      const result = await dialog.showMessageBox(entry.window, {
        type: "question", title: "Assistant access",
        message: assay ? "What may the assistant read for one hour?"
          : comparison ? `Share ${selection} or the group comparison for one hour?`
          : `Let an assistant read ${selection} for one hour?`,
        detail: `Run ${saved.sha256.slice(0, 12)}, revision ${key.revision} in ${project.title}.\n\n`
          + (assay ? `Selected wells\n${selection}. ` : comparison ? "Selected wells\n" : "")
          + (trace && saved.members.rdml
            ? "Includes selected RDML wells, complete traces, reported calls, exclusion flags and source positions. Other traces, labels, notes and RDES calls stay private. "
            : trace ? "Includes the selected wells, complete traces, reported calls and source positions. Sample names, targets, dyes and other traces stay private. "
            : signal ? "Includes the selected endpoint values, source positions and times. Other signals stay private. "
            : saved.view.interval ? "Includes all recorded times for the selected wells. The interval and its summaries stay private. "
            : "Includes all points for this selection, even outside the zoom, and numerical results. ")
          + (saved.view.reference_group ? "Well groups, omissions, summaries and differences stay private. "
            : saved.view.groups ? "Well groups, omissions and group summaries stay private. " : "")
          + (assay ? "Assay assignments, codes and calibration results stay private." : "")
          + (comparison ? `\n\nGroup comparison\n${comparison}` : "")
          + results + (assay || comparison ? "\n\n" : "")
          + "Responses exclude names and paths. A client may forward what it reads.\n\n"
          + "Keep the bundle private. Revoke access in this study’s Agent workspace.",
        buttons: ["Keep private", ...choices.map(choice => choice.button)],
        defaultId: 0, cancelId: 0, noLink: true,
      });
      const choice = choices[result.response - 1];
      if (!choice) return null;
      check();
      const folder = await dialog.showSaveDialog(entry.window, {
        title: "Create private assistant access", defaultPath: choice.prefix + saved.sha256.slice(0, 12),
        message: "Choose a new folder name. The bundle includes private local paths and a connection file.",
        buttonLabel: "Create bundle",
      });
      if (folder.canceled) return null;
      check();
      current(folder.filePath && path.isAbsolute(folder.filePath));
      const expires_at = new Date(Date.now() + 3_600_000).toISOString();
      entry.writing = true;
      try {
        const receipt = await this.bridge.shareInstrument(project.project_id,
          { ...key, view_sha256: hash, ...(choice.scope ? { scope: choice.scope } : {}) }, expires_at, folder.filePath);
        check();
        const pin = receipt.instrument_view;
        current(receipt.schema === choice.schema &&
          pin?.scope === choice.scope && receipt.project_id === project.project_id &&
          receipt.expires_at === expires_at && pin?.sha256 === key.sha256 && pin.revision === key.revision &&
          pin.view_sha256 === hash && /^[a-f0-9]{64}$/.test(receipt.policy_sha256) &&
          receipt.disclosures.length === 1 && receipt.disclosures[0] === "measurements" &&
          receipt.operations.length === 2 && receipt.operations[0] === "inspect_action" && receipt.operations[1] === "validate_action");
        return { name: path.basename(folder.filePath), expires_at, policy_sha256: receipt.policy_sha256 };
      } finally {
        entry.writing = false;
        this.owner?.webContents.send("loci-instrument:study-changed", project.project_id);
      }
    });

    const publish = async (entry: Entry, session: InstrumentSession, command: InstrumentChange) => {
      const check = () => current(!this.suspended && this.entry === entry && entry.session === session);
      check();
      entry.writing = true;
      try {
        const { receipt, created } = await this.bridge.saveInstrument(session.project?.project_id ?? null, command, check);
        const project = created ?? session.project;
        current(project && receipt.sha256 === command.sha256);
        this.owner?.webContents.send("loci-instrument:study-changed", project.project_id);
        check();
        entry.session = { project, runs: [receipt, ...session.runs.filter(r => r.sha256 !== receipt.sha256)],
          binding: randomUUID() };
        entry.preview = undefined;
        return entry.session;
      } finally {
        entry.writing = false;
      }
    };

    handle("keep", 3, async (entry, value, selection) => {
      const key = target(entry, value);
      const next = view(selection);
      return publish(entry, entry.session!, key.revision === 0
        ? { action: "add", paths: entry.preview!.paths, sha256: key.sha256, view: next }
        : { action: "pin", ...key, view: next });
    });
    handle("relink", 2, async (entry, value) => {
      const key = target(entry, value);
      current(key.revision > 0);
      const session = entry.session!;
      const files = await pick(entry.window, true);
      return files === null ? null : publish(entry, session, { action: "relink", ...key, paths: locations(files) });
    });
  }
}
