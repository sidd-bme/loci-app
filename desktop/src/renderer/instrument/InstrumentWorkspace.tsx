import { sameAssay } from "../../shared/plate-assay";
import { useEffect, useEffectEvent, useMemo, useRef, useState, type DragEvent } from "react";
import { ArrowUpLeft, ChartSpline, Download, FilePlus2, FolderOpen, Minus, Plus, RefreshCw, Save, Search, X } from "lucide-react";
import type { DataIntent, InstrumentApi, InstrumentSession, Reading, RunKey, SavedRun, InstrumentPage, InstrumentView } from "../../shared/instrument";
import { sanitizeRendererError } from "../ContextHelp";
import { applyAppearancePreferences, loadPreferences } from "../preferences";
import { Evidence, FileEvidence } from "./Evidence";
import { runNames } from "./run-title";
import { RdesWorkspace, ReactionReview, checkReactionPage } from "./RdesWorkspace";
import { matches, MeasurementTable, readingLabel, ReadingList, SummaryTable } from "./Measurements";
import { TracePlot } from "./TracePlot";
import { DifferenceRange } from "./TraceDifference";
import { checkTraceDifference, readingText } from "./trace-difference";
import { nearestSample } from "./trace-samples";
import { zoomRange, type PointRange } from "./trace-view";
import { PlateWorkspace, WellSelectors } from "./PlateWorkspace";
import { plateView } from "./plate";
import "./instrument.css";
import "./plate.css";

type OpenRun = { key: RunKey; page: InstrumentPage; rows: Reading[]; replay?: string };
function checkedPage(page: InstrumentPage, previous?: InstrumentPage) {
  return plateView(checkTraceDifference(checkReactionPage(page)), previous);
}
const sameView = (a: InstrumentView, b: InstrumentView) => a.reading === b.reading && a.compare === b.compare &&
  sameAssay(a.assay, b.assay) && a.interval?.[0] === b.interval?.[0] && a.interval?.[1] === b.interval?.[1] &&
  a.trace === b.trace && a.signal === b.signal && a.reference_group === b.reference_group && a.cursor === b.cursor && a.window?.[0] === b.window?.[0] && a.window?.[1] === b.window?.[1] &&
  (["1", "2"] as const).every(id => (["wells", "omit"] as const).every(part =>
    a.groups?.[id]?.[part].join(",") === b.groups?.[id]?.[part].join(",")));
const keyOf = (row: SavedRun): RunKey => ({ sha256: row.sha256, revision: row.revision });
const problem = (error: unknown) => sanitizeRendererError(error instanceof Error ? error.message : "Could not read the export.");

function RunTools({ open, table, onTable, onRead, onRange }: {
  open: OpenRun; table: boolean; onTable(b: boolean): void; onRead(view: InstrumentView): void; onRange(x: PointRange | null): void;
}) {
  const { rows, page: { current, view } } = open;
  const { points } = current;
  const zoom = (factor: number) => onRange(zoomRange(points, view.window, view.cursor, factor));
  return <div className="trace-tools">
    <div className="instrument-segment" role="group" aria-label="Display">
      <button type="button" aria-pressed={!table} onClick={() => onTable(false)}>{view.trace ? "Plot" : "Spectrum"}</button>
      <button type="button" aria-pressed={table} onClick={() => onTable(true)}>Table</button>
    </div>
    {rows.length > 1 && <select className="trace-comparison" aria-label="Compare with" value={view.compare ?? ""}
      title={view.compare === null ? undefined : readingLabel(rows[view.compare], view.compare)}
      onChange={e => onRead({ ...view, compare: e.target.value === "" ? null : Number(e.target.value) })}>
      <option value="">{view.compare === null ? "Compare with…" : "Remove comparison"}</option>
      {rows.map((row, i) => i === view.reading ? null :
        <option key={i} value={i}>{readingLabel(row, i)}</option>)}
    </select>}
    {!table && points.length > 1 && <div className="trace-zoom">
      <button type="button" aria-label="Zoom out" title="Zoom out" disabled={!view.window} onClick={() => zoom(2)}><Minus/></button>
      <button type="button" title={view.trace ? "Show full trace" : "Show all wavelengths"} disabled={!view.window} onClick={() => onRange(null)}>Fit</button>
      <button type="button" aria-label="Zoom in" title="Zoom in around selection" disabled={view.window
        ? view.window[1] - view.window[0] <= 1 : points.length <= 2} onClick={() => zoom(.5)}><Plus/></button>
    </div>}
  </div>;
}

export function InstrumentWorkspace({ api }: { api: InstrumentApi }) {
  const [session, setSession] = useState<InstrumentSession | null>(null);
  const [open, setOpen] = useState<OpenRun | null>(null);
  const [unavailable, setUnavailable] = useState<SavedRun | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [filter, setFilter] = useState("");
  const [table, setTable] = useState(false);
  const [tableJump, setTableJump] = useState(0);
  const [drag, setDrag] = useState(false);
  const first = useRef(true);
  const active = useRef(false);
  const copyPending = useRef(false);
  const selected = open?.key.revision ? session?.runs.find(row => row.sha256 === open.key.sha256) : null;
  const changed = !!open && (!selected || !sameView(selected.view, open.page.view));
  const rows = useMemo(() => matches(open?.rows ?? [], filter), [open?.rows, filter]);

  async function perform(label: string, work: () => Promise<void>) {
    if (active.current) return;
    active.current = true;
    setBusy(label); setError(""); setNotice("");
    try { await work(); }
    catch (e) { setError(problem(e)); }
    finally {
      active.current = false; setBusy("");
      if (copyPending.current) {
        copyPending.current = false;
        void initialize("copy");
      }
    }
  }

  function show(page: InstrumentPage, key: RunKey) {
    if (page.sha256 !== key.sha256 || !page.readings?.length) throw new Error("Could not verify the reading list.");
    setOpen({ page: checkedPage(page), rows: page.readings, key });
    setTable(false); setUnavailable(null); setFilter("");
  }

  async function restore(catalog: InstrumentSession, row: SavedRun) {
    const key = keyOf(row);
    setOpen(null); setUnavailable(row);
    if (!row.linked) return;
    const page = await api.read(catalog.binding, key, null);
    if (page.view_sha256 !== row.view_sha256) throw new Error("The pinned view changed. Reload this study.");
    show(page, key);
  }

  async function preview(catalog: InstrumentSession, files?: File[]) {
    const page = files ? await api.drop(catalog.binding, files) : await api.choose(catalog.binding);
    if (!page) return;
    const same = catalog.runs.find(row => row.sha256 === page.sha256);
    if (same) {
      await restore(catalog, same);
      setNotice("This run is already in the study.");
      return;
    }
    show(page, { sha256: page.sha256, revision: 0 });
  }

  function initialize(mode: "start" | "refresh" | "copy" = "start") {
    return perform(mode === "copy" ? "Opening saved copy…" : "Opening data…", async () => {
      const catalog = await api.session();
      setSession(catalog);
      const intent = catalog.initial;
      if (intent === "dropped") { await preview(catalog); return; }
      const requested = typeof intent === "object" ? intent : null;
      const same = catalog.runs.find(run => run.sha256 === (requested?.sha256 ?? open?.key.sha256 ?? unavailable?.sha256));
      if (requested && same?.revision !== requested.revision) throw new Error("The selected run changed. Choose it again.");
      if (mode !== "start") { setOpen(null); setUnavailable(null); }
      if (same || catalog.runs.length) await restore(catalog, same ?? catalog.runs[0]);
      else if (mode === "start") await preview(catalog);
      if (mode === "copy") setNotice("Study copy saved.");
    });
  }

  const copied = useEffectEvent(() => {
    if (active.current) copyPending.current = true;
    else void initialize("copy");
  });
  useEffect(() => {
    const apply = () => applyAppearancePreferences(loadPreferences());
    apply();
    window.addEventListener("storage", apply);
    const stop = api.onCopy(() => copied());
    if (first.current) { first.current = false; void initialize(); }
    return () => { window.removeEventListener("storage", apply); stop(); };
  }, [api]);

  function pick(files?: File[]) {
    if (!session) { void initialize(); return; }
    void perform("Reading exports…", () => preview(session, files));
  }

  function relink(row: SavedRun) {
    if (!session) return;
    void perform("Verifying originals…", async () => {
      const updated = await api.relink(session.binding, keyOf(row));
      if (!updated) return;
      setSession(updated);
      await restore(updated, updated.runs.find(run => run.sha256 === row.sha256)!);
      setNotice("Verified and relinked the original files.");
    });
  }

  function read(next: InstrumentView) {
    if (!open || !session || sameView(next, open.page.view)) return;
    void perform("Reading…", async () => {
      try {
        const page = await api.read(session.binding, open.key, next);
        if (page.sha256 !== open.key.sha256 || !sameView(page.view, next)) throw new Error("Reading changed. Reopen it.");
        setOpen({ ...open, rows: page.readings ?? open.rows, page: checkedPage(page, open.page) });
      } catch (e) {
        setOpen(null); setUnavailable(selected ?? null);
        throw e;
      }
    });
  }

  function reading(index: number) {
    if (!open || index === open.page.view.reading) return;
    const { view, trace_difference: pairs } = open.page;
    const compare = index === view.compare ? view.reading : view.compare;
    if (pairs && !view.trace && index === view.compare) {
      // Reversing the pair changes the index grid. Restore a position or
      // both zoom bounds only when those exact wavelengths exist.
      const mapped = (i: number | null) => i === null ? null : pairs[i][0];
      const low = mapped(view.window?.[0] ?? null), high = mapped(view.window?.[1] ?? null);
      read({ reading: index, compare, cursor: mapped(view.cursor),
        window: low === null || high === null ? null : [low, high] });
      return;
    }
    read(view.trace ? { ...view, reading: index, compare } : { reading: index, compare, cursor: null, window: null });
  }

  function local(next: InstrumentView) {
    if (!open || active.current) return;
    setOpen({ ...open, page: { ...open.page, view: next } });
    setNotice("");
  }

  function select(cursor: number) {
    if (!open) return;
    const view = open.page.view;
    const outside = view.window && (cursor < view.window[0] || cursor > view.window[1]);
    local({ ...view, cursor, window: outside ? null : view.window });
  }

  function jumpToWavelength(index: number) {
    select(index);
    if (table) setTableJump(n => n + 1);
  }

  function range(window: PointRange | null) {
    if (!open) return;
    const view = open.page.view, i = view.cursor;
    local({ ...view, window, cursor: window && i !== null && (i < window[0] || i > window[1]) ? (open.page.plate ? window[0] : null) : i });
  }

  function grantAccess() {
    if (!session?.project?.saved || !open || !selected || changed) return;
    void perform("Preparing assistant access…", async () => {
      const result = await api.grant(session.binding, open.key, selected.view_sha256);
      if (!result) return;
      const until = new Date(result.expires_at).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
      setNotice(`Access until ${until}. Connect with mcp-config.json in “${result.name}”.`);
    });
  }

  function exportView() {
    if (!session || !open || !selected || changed) return;
    void perform("Exporting readings…", async () => {
      const result = await api.exportView(session.binding, open.key, selected.view_sha256);
      if (!result) return;
      setNotice(open.page.plate ? (open.page.view.assay ? "Exported all wells, assigned codes and assay results. " :
        open.page.view.interval ? "Exported all wells and interval results. " :
        open.page.view.reference_group ? "Exported all wells, group summaries and differences. " :
        open.page.view.groups ? "Exported all wells and group summaries. " :
        "Exported all wells and the saved map. ") + (result.figure_omitted ?? "Reopen the ZIP to verify it.")
        : result.figure_omitted ? "Exported tables. " + result.figure_omitted
        : open.page.trace_difference ? "Exported tables, SVG and PNG. Signed differences are in trace_difference.csv."
        : "Exported tables, SVG and PNG. Reopen the ZIP to verify it.");
    });
  }

  function verifyView() {
    if (!session || !open || !selected) return;
    void perform("Checking the ZIP against the original files…", async () => {
      const result = await api.verifyView(session.binding, open.key);
      if (!result) return;
      const page = await api.read(session.binding, open.key, result.view);
      if (page.sha256 !== open.key.sha256 || page.view_sha256 !== result.view_sha256 || !sameView(page.view, result.view))
        throw new Error("The original readings changed. Reopen the run.");
      setOpen({ ...open, rows: page.readings ?? open.rows, page: checkedPage(page, open.page), replay: result.view_sha256 });
      setTable(false); setFilter("");
      const replay = sameView(page.view, selected.view) ? "Reproduced the saved view from the originals."
        : "Reproduced the exported view. Your saved view is unchanged.";
      setNotice(result.figure_omitted ? replay + " " + result.figure_omitted : replay);
    });
  }

  function keep(saveAs = false) {
    if (!session || !open) return;
    void perform("Saving…", async () => {
      let catalog = session;
      if (changed) {
        catalog = await api.keep(session.binding, open.key, open.page.view);
        const saved = catalog.runs.find(r => r.sha256 === open.key.sha256);
        if (!saved) throw new Error("Could not confirm the saved run. Reopen the study.");
        setSession(catalog);
        if (!sameView(saved.view, open.page.view)) {
          await restore(catalog, saved);
          setNotice("This run was already saved. Restored its pinned view.");
          return;
        }
        setOpen({ ...open, key: keyOf(saved), page: { ...open.page, view_sha256: saved.view_sha256 } });
        setNotice(selected ? "View saved." : "Run linked. Keep the original exports available.");
      }
      if (saveAs && catalog.project) await api.saveStudyAs(catalog.binding);
    });
  }

  const page = open?.page;
  // Changing the cursor or comparison does not change an assignment in the saved layout.
  const findImages = session && selected?.linked && open && api.findAssayImages &&
    selected.revision === open.key.revision && selected.view.signal === open.page.view.signal &&
    selected.view.assay && sameAssay(selected.view.assay, open.page.view.assay)
    ? () => void perform("Checking saved assay…", () =>
      api.findAssayImages!(session.binding, open.key, selected.view_sha256, open.page.view.reading))
    : undefined;
  const plot = page?.current.points.length ? page.current : null;
  const project = session?.project;
  const linked = selected ?? unavailable;
  const runTitle = useMemo(() => {
    const runs = session?.runs ?? [];
    return runNames(open?.key.revision === 0 ? [...runs, open.page] : runs);
  }, [session?.runs, open?.key]);
  function onDrop(event: DragEvent) {
    event.preventDefault(); setDrag(false);
    if (event.dataTransfer.files.length) pick([...event.dataTransfer.files]);
  }
  const nav = useEffectEvent((action: DataIntent) => {
    if (action === "open" || action === "dropped") pick();
    else if (action === "save") keep(!project?.saved);
    else if (session) {
      const row = session.runs.find(r => r.sha256 === action.sha256 && r.revision === action.revision);
      if (!row) { void initialize("refresh"); return; }
      if (row.sha256 !== open?.key.sha256) void perform("Opening run…", () => restore(session, row));
    }
  });
  useEffect(() => api.onCommand(action => nav(action)), [api]);
  return <main className="instrument" aria-label="Data Analysis" data-drag={drag || undefined}
    aria-busy={!!busy} onDragOver={e => { e.preventDefault(); if (e.dataTransfer.types.includes("Files")) setDrag(true); }}
    onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrag(false); }}
    onDrop={onDrop}>
    <header className="instrument-bar">
      <div className="instrument-title"><ChartSpline aria-hidden/><h1>Data Analysis</h1></div>
      <button type="button" disabled={!!busy} onClick={() => pick()} title="Open one export or a pair"><FolderOpen aria-hidden/>Open data…</button>
      {project && <button type="button" className="current-study" disabled={!!busy} onClick={() => void api.showStudy()}
        title={"Show study — " + project.title}><ArrowUpLeft aria-hidden/><span>{project.title}</span></button>}
      <div className="trace-actions">
        {open && (changed ? <button type="button" className="instrument-action" disabled={!!busy} onClick={() => keep()}
          title={selected ? page?.view.assay ? "Save the layout, assay settings and plate view" : page?.view.interval ? "Save the interval and plate view" : page?.view.groups ? "Save well groups, omissions, readings and time range" : "Save this reading, cursor, comparison and zoom" : "Link the external export and keep this view"}>
          {selected ? <Save aria-hidden/> : <FilePlus2 aria-hidden/>}{selected ? "Save view" : "Keep in study"}</button> :
          <span className="trace-saved">View saved</span>)}
        {selected && <button type="button" disabled={!!busy || changed} onClick={exportView}
          title={changed ? "Save the view to export these readings" : page?.view.assay ? "Export all wells, assigned codes, assay results and the saved map" : page?.view.interval ? "Export all wells, interval results and the saved plate view" : page?.view.reference_group ? "Export all wells, groups, omissions, summaries and differences" : page?.view.groups ? "Export all wells, groups, omissions and summaries" : page?.plate ? "Export all wells, the saved map and available traces" : plot
            ? "Export the selected readings and figure to a ZIP" : "Export the selected readings to a ZIP"}>
          <Download aria-hidden/>{page?.plate ? "Export plate…" : "Export…"}</button>}
        {project && <button type="button" disabled={!!busy}
          className={!project.saved && !changed ? "instrument-action" : undefined}
          onClick={() => open ? keep(true) : void perform("Saving…", () => api.saveStudyAs(session.binding))}>
          {project.saved ? "Save a copy…" : "Save study as…"}</button>}
      </div>
    </header>

    {error && <div className="instrument-issue" role="alert"><span>{error}</span>
      <button aria-label="Dismiss message" onClick={() => setError("")}><X/></button></div>}

    <div className="instrument-body" data-rdes={!!page?.rdes || undefined} data-plate={!!page?.plate || undefined} data-open={!!page || undefined} data-catalog={!session?.runs.length ? "empty" : undefined}>
      <nav aria-label="Instrument runs" className="instrument-rail">
        <div className="run-switch">
          <span>{open && !selected ? "Preview" : "Study runs"}</span>
          {session?.runs.length ?
            <select aria-label="Study run" disabled={!!busy} value={linked?.sha256 ?? ""}
              title={linked ? runTitle(linked) : page ? runTitle(page) : undefined}
              onChange={e => {
                const item = session.runs.find(r => r.sha256 === e.target.value);
                if (item) void perform("Checking run…", () => restore(session, item));
              }}>
              {!linked && <option value="" disabled>{page ? runTitle(page) : "Choose a run"}</option>}
              {session.runs.map(r => <option key={r.sha256} value={r.sha256}>
                {runTitle(r)}</option>)}
            </select> : page ? <strong title={runTitle(page)}>{runTitle(page)}</strong> : <span>No saved runs</span>}
        </div>
        {open && page?.plate ? <WellSelectors page={page} rows={open.rows} busy={!!busy} onRead={read}/> : open && <>
          <select className="compact-reading" aria-label="Select reading" disabled={!!busy} value={open.page.view.reading}
            onChange={e => reading(Number(e.target.value))}>
            {open.rows.map((row, index) => <option key={index} value={index}>{readingLabel(row, index)}</option>)}
          </select>
          <label className="reading-search"><Search aria-hidden/><input type="search" placeholder={page?.rdes ? "Well, sample or target" : "Find a reading"}
            aria-label={page?.rdes ? "Find a reaction" : "Find a reading"} value={filter} onChange={e => setFilter(e.target.value)}/></label>
          {page?.rdes?.rdml && <ReactionReview page={page} busy={!!busy}
            onSelect={index => { setFilter(""); reading(index); }}/>}
          {page?.rdes && <div className="reaction-columns"><span>Well</span><span>Sample</span>
            <span>{page.rdes.rdml && "RDML "}{page.view.trace === "melting" ? "Tm (°C)" : "Cq"}</span></div>}
          <ReadingList rows={rows} active={open.page.view.reading} compare={open.page.view.compare} onSelect={reading}/>
        </>}
      </nav>

      {open && page?.rdes ? <RdesWorkspace key={open.replay ?? page.sha256} page={page}
        table={table} busy={!!busy} onRead={read} onPick={select} onRange={range}>
        <RunTools open={open} table={table} onTable={setTable} onRead={read} onRange={range}/>
      </RdesWorkspace> : open && page?.plate ? <PlateWorkspace key={open.replay ?? page.sha256} page={page} rows={open.rows} plate={page.plate}
        findImages={findImages}
        busy={!!busy} onRead={read} table={table} onTable={setTable} onPick={select} onRange={range}/> : open && page ? <>
        <section className="instrument-main" aria-label={plot ? "Absorbance spectrum" : "Instrument report"}>
          {plot ? <>
            <RunTools open={open} table={table} onTable={setTable} onRead={read} onRange={range}/>
            <div className="trace-heading">
              <h2>Absorbance <span>10 mm basis</span></h2>
              <div className="trace-legend">
                <span title={plot.sample}>{page.view.reading + 1}. {plot.sample}</span>
                {page.comparison && <span title={page.comparison.sample}>{page.view.compare! + 1}. {page.comparison.sample}</span>}
              </div>
            </div>
            {table ? <MeasurementTable key={page.view.reading + "/" + tableJump} page={page} onPick={select}/> :
              <TracePlot primary={plot.points} other={page.comparison?.points ?? EMPTY} axisLabel="Wavelength (nm)" unit="nm"
                difference={page} pointText={!page.comparison || page.trace_difference
                  ? (i, other) => readingText(other ? page.comparison! : plot, i) : undefined}
                cursor={page.view.cursor} range={page.view.window} onPick={select} onRange={range}/>}
            {page.trace_difference ? <DifferenceRange page={page} busy={!!busy} onPick={jumpToWavelength}/> :
              <p className="trace-guidance">{table ? "Values as exported. Missing and absent measurements are distinct."
                : page.comparison ? "Shared axes. Values compared only at exact wavelengths." : "Click to inspect. Drag to zoom. Use arrow keys to step."}</p>}
          </> : <>
            <div className="trace-heading"><h2>Reported results</h2></div>
            <p className="trace-guidance">Summary only. To include the trace, open both exports together.</p>
            <SummaryTable rows={rows} active={page.view.reading} onSelect={reading}/>
          </>}
        </section>
        <Evidence page={page} onJump={x => { const i = nearestSample(plot?.points ?? EMPTY, x); if (i !== null) jumpToWavelength(i); }}/>
      </> : <section className="instrument-empty">
        {unavailable ? <div>
          <h2>{unavailable.linked ? "Check the original files" : "Relink this run"}</h2>
          <p>Choose the original {Object.keys(unavailable.members).length === 2 ? "pair" : "export"} or an unchanged copy.
            Loci verifies each file before restoring the view.</p>
          <div className="instrument-buttons">
            <button type="button" className="instrument-action" disabled={!!busy} onClick={() => relink(unavailable)}>Relink files…</button>
            <button type="button" disabled={!!busy} onClick={() => void initialize("refresh")}><RefreshCw/>Check again</button>
          </div>
          <FileEvidence run={unavailable}/>
        </div> : <div>
          <ChartSpline size={40} className="trace-empty-icon" aria-hidden/>
          <h2>Inspect an instrument run</h2>
          <p>Drop a plate export, a NanoDrop One report or a qPCR run. Open an RDML file with an RDES trace to compare calls.</p>
          <button type="button" className="instrument-action" disabled={!!busy} onClick={() => pick()}>Choose files…</button>
        </div>}
      </section>}
    </div>
    <footer className="trace-status">
      <span role="status">{busy || notice || (!open ? "Local files" : !selected
        ? "Preview only. Keeping a run links the original files."
        : project?.saved ? "Linked to original files" : "Local recovery copy. Save the study to choose a location.")}</span>
      {selected && changed && session && <button type="button" disabled={!!busy}
        onClick={() => void perform("Restoring…", () => restore(session, selected))}>Restore saved view</button>}
      {selected && !changed && <button type="button" disabled={!!busy}
        title="Check a ZIP against this run and inspect its saved readings" onClick={verifyView}>Reopen export…</button>}
      {selected && project?.saved && <button type="button" disabled={!!busy || changed} onClick={grantAccess}
        title={changed ? "Save the view before sharing" : selected.view.assay
          ? selected.view.reference_group ? "Share selected wells, group comparison or assay results for one hour"
            : "Share selected wells or assay results for one hour"
          : selected.view.reference_group
          ? "Share selected wells or the saved group comparison for one hour"
          : "Allow one hour of read-only access to this selection"}>Assistant access…</button>}
      {selected && <button type="button" disabled={!!busy} title="Relink verified originals" onClick={() => relink(selected)}>Relink…</button>}
      {open && page?.plate ? <span>{open.rows.length} wells</span> : open && <span>{open.rows.length} {page?.rdes ? (open.rows.length === 1 ? "reaction" : "reactions") : open.rows.length === 1 ? "reading" : "readings"}{plot && ", " + plot.length.toLocaleString("en") + " points"}</span>}
    </footer>
    {drag && <div className="instrument-drop">Open instrument data</div>}
  </main>;
}

const EMPTY: [number, number | null, number][] = [];
