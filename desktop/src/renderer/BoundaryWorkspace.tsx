import { useEffect, useRef, useState } from "react";
import { ArrowRight, Crosshair, Search } from "lucide-react";
import type { MolecularWindowApi, SavedComparison, TissueField, TissueSection } from "../shared/molecular";
import { sanitizeRendererError } from "./ContextHelp";
import { bytes, grayscale, nearest } from "./boundary";
import { FieldReview, type FieldStudy } from "./FieldReview";

type Task = "Opening field" | "Comparing counts" | "Checking original and saving" | "Checking original" | "Exporting comparison" | "Creating access bundle";
export type RunBoundaryTask = (task: Task, execute: () => Promise<void>) => Promise<void>;

function SectionMap({ data, last, open }: { data: TissueSection; last?: string; open: (id: string) => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const { overview, centers } = data;
  const [chosen, setChosen] = useState(() => centers.find(c => c[0] === last)
    ?? nearest(centers, data.width/2, data.height/2));
  const [query, setQuery] = useState("");
  const [show, setShow] = useState(false);
  const term = query.trim().toLowerCase();
  const matches = term ? centers.filter(c => c[0].includes(term)) : [];
  const selected = term ? matches.find(c => c[0] === term) ?? matches[0] : chosen;
  const w = overview.width * overview.factor, h = overview.height * overview.factor;

  useEffect(() => {
    const node = canvas.current!;
    grayscale(node, bytes(overview.data));
    const ctx = node.getContext("2d");
    if (show && ctx) {
      ctx.fillStyle = "#7ce6d098";
      for (const [, x, y] of centers) ctx.fillRect(x/overview.factor - 0.5, y/overview.factor - 0.5, 1.3, 1.3);
    }
  }, [overview, centers, show]);
  const pick = (c: typeof chosen) => { setQuery(""); setChosen(c); };

  return <div className="field-grid section-map">
    <section className="field-stage" aria-label="Section overview">
      <div className="field-tools">
        <strong>DAPI focus</strong>
        <span>Overview at 1/{overview.factor} scale</span>
        <label className="mol-spots"><input type="checkbox" checked={show}
          onChange={e => setShow(e.target.checked)}/>Cell centres</label>
      </div>
      <div className="field-viewport">
        <div className="map-image" style={{ width: `min(100cqw, ${100*w/h}cqh)`, aspectRatio: `${w} / ${h}` }}>
          <canvas ref={canvas} width={overview.width} height={overview.height}
            aria-label="DAPI overview. Click tissue to locate the nearest cell, or search by cell ID."
            onClick={e => {
              const r = e.currentTarget.getBoundingClientRect();
              pick(nearest(centers, w*(e.clientX-r.left)/r.width, h*(e.clientY-r.top)/r.height));
            }}/>
          {selected && <Crosshair aria-hidden className="section-target" size={29}
            style={{ left: 100*selected[1]/w+"%", top: 100*selected[2]/h+"%" }}/>}
        </div>
      </div>
      <div className="field-footer">{data.width.toLocaleString()} × {data.height.toLocaleString()} px
        <span>{data.pixel_size} µm/px at full resolution</span></div>
    </section>
    <form className="mol-panel field-inspector" onSubmit={e => { e.preventDefault(); if (selected) open(selected[0]); }}>
      <h3>Choose a field</h3>
      <p>Click the tissue to select the nearest cell, or enter a cell ID.</p>
      <label className="section-search"><Search aria-hidden size={15}/>
        <input type="search" autoComplete="off" aria-label="Find cell ID" value={query}
          onChange={e => setQuery(e.target.value)} placeholder="Find cell ID…"/></label>
      {term && !matches.length && <span role="status">No matching cell in this section.</span>}
      {matches.length > 1 && <div className="field-results">
        {matches.slice(0,12).map(c => <button key={c[0]} type="button" aria-pressed={selected === c}
          onClick={() => pick(c)}>{c[0]}</button>)}
        {matches.length > 12 && <small>Showing 12 of {matches.length.toLocaleString()}. Refine the ID.</small>}
      </div>}
      {selected && <div className="section-choice">
        <strong>{selected[0]}</strong>
        <span>X {selected[1].toFixed(1)}, Y {selected[2].toFixed(1)} px</span>
        <button className="field-primary" type="submit">Open field <ArrowRight size={15} aria-hidden/></button>
        <p>Inspect a {(208*data.pixel_size).toFixed(1)} µm square at native resolution. Only complete cells can be edited.</p>
      </div>}
    </form>
  </div>;
}

export function BoundaryWorkspace({ data, api, paused, onBusy, ...study }: FieldStudy & {
  data: TissueSection | SavedComparison; api: MolecularWindowApi; paused: boolean; onBusy: (value: boolean) => void;
}) {
  const [field, setField] = useState<TissueField | undefined>(data.kind === "comparison" ? data.source : undefined);
  const [last, setLast] = useState<string>();
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState<Task>();
  const running = useRef(false);
  const run: RunBoundaryTask = async (task, execute) => {
    if (running.current || paused) return;
    running.current = true;
    setProblem(""); setBusy(task); onBusy(true);
    try { await execute(); }
    catch (e) { setProblem(sanitizeRendererError(e instanceof Error ? e.message : "Could not read this field.")); }
    finally { setBusy(undefined); onBusy(false); running.current = false; }
  };
  function open(id: string) {
    void run("Opening field", async () => {
      const next = await api.openField(data.token, id);
      setLast(id);
      setField(next);
    });
  }
  return <>
    {busy && <div className="mol-file-busy" role="status">
      <span>{busy}…</span>
      {busy.startsWith("Checking") && <span>The entire section is being verified.</span>}
      {["Checking original","Opening field","Comparing counts"].includes(busy) &&
        <button type="button" onClick={() => void api.cancelRead()}>Stop reading</button>}
    </div>}
    {problem && <div role="alert" className="mol-notice">{problem}
      <button type="button" onClick={() => setProblem("")}>Dismiss</button></div>}
    <div className="field-document" inert={paused || !!busy}>
      {field ? <FieldReview {...study} key={field.field_sha256} field={field} data={data} api={api} run={run}
        clearProblem={() => setProblem("")} open={open} back={() => { setField(undefined); setProblem(""); }}/>
        : data.kind === "section" && <SectionMap data={data} open={open} last={last}/>}
    </div>
  </>;
}
