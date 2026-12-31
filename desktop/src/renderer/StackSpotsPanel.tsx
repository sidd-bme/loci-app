import { Slider } from "./Slider";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ResearchDesktopApi, ResearchResult, ResearchSelection, ResearchSource } from "../shared/research-contracts";
import type { SpotPlane } from "../shared/spotiflow";
import { punctaDistanceUnit, UNVERIFIED_DISTANCE_UNIT } from "./puncta-distance-unit";
import { countAbove, loadStack, sameField, sameRegion, STACK_BYTES, STACK_RESULT, STACK_VOXELS,
  stackMarker, surveyStack, type StackPoint, type StackPointOverlay, type StackSurvey } from "./stack-spots";
import { Spotiflow3DControls, type StackActions } from "./Spotiflow3DControls";
import { SPOTIFLOW_3D, isSpotiflow3D } from "../shared/spotiflow3d";
import { SpotAxialProfile } from "./SpotAxialProfile";
import { resolveSpotPair, type SpotPairDraft } from "./spot-comparison";
import { detectionLabel, StackSpotComparison } from "./StackSpotComparison";
import { StackSpotCounts } from "./StackSpotCounts";
import { labelMode, type CountDraft, type SpotReturn } from "./spot-counts";
import "./StackSpotsPanel.css";

const PAGE = 6;
const compact = (value: number) => Number(value.toPrecision(4)).toString();
const asNumber = (text: string) => text.trim() ? Number(text) : NaN;

function ResponseProfile({ points, floor, cutoff, choose, disabled }: {
  points: StackPoint[]; floor: number; cutoff: number; choose: (n: string) => void; disabled: boolean;
}) {
  const top = points[0].response;
  const span = top - floor;
  function adjust(value: number) {
    // Preserve the exact endpoints so the final tied peaks can be removed as a group.
    const bounded = value <= floor ? floor : value >= top ? top :
      Math.min(top, Math.max(floor, Number(value.toPrecision(6))));
    choose(String(bounded));
  }
  // Count is monotone because a weaker peak never suppresses a stronger one.
  // Keep tied responses together, including at the exact threshold.
  const steps = useMemo(() => {
    let path = "M0 2";
    for (let i = points.length - 1; i >= 0; i--) {
      if (i > 0 && points[i - 1].response === points[i].response) continue;
      const x = (points[i].response - floor) / span;
      const y = Math.log1p(i) / Math.log1p(points.length);
      path += `H${(x * 300).toFixed(2)}V${(70 - y * 68).toFixed(2)}`;
    }
    return path;
  }, [points, floor, span]);
  const x = Number.isFinite(cutoff) && cutoff >= floor ? Math.min(300, (cutoff - floor) / span * 300) : null;
  return <div className="stack-profile">
    <div><span>{points.length.toLocaleString()} peaks</span><span>Log count</span></div>
    <svg viewBox="0 0 300 72" preserveAspectRatio="none" aria-hidden="true" onClick={event => {
      if (disabled) return;
      const box = event.currentTarget.getBoundingClientRect();
      const fraction = Math.min(1, Math.max(0, (event.clientX - box.left) / box.width));
      adjust(fraction === 1 ? top : floor + fraction * span);
    }}>
      <path d={steps} fill="none" stroke="var(--accent)" strokeWidth="1.6" />
      {x !== null && <path d={`M${x} 0V72`} stroke="currentColor" strokeWidth="1.2" />}
    </svg>
    <Slider aria-label="Adjust response cutoff" min={floor} max={top} step="any"
      value={x === null ? floor : Math.min(top, cutoff)} disabled={disabled}
      onChange={e => adjust(e.target.valueAsNumber)} />
    <div><span>{compact(floor)}</span><span>LoG response</span><span>{compact(top)}</span></div>
  </div>;
}

export function StackSpotsPanel({ api, source, selection, plane, depth, locked, results, openSaved, openPair, onOverlay,
  onBusy, onLocate, onSaved, onResult, onLabels, onRemember, actions }: {
  actions?: StackActions;
  api: ResearchDesktopApi; source: ResearchSource; selection: ResearchSelection; plane: SpotPlane;
  depth: number; locked: boolean; results: ResearchResult[]; openSaved?: ResearchResult; openPair?: SpotReturn;
  onOverlay: (value: StackPointOverlay | null) => void;
  onBusy: (running: boolean) => void;
  onLocate: (point: Pick<StackPoint, "x_px" | "y_px" | "z_index" | "x" | "y">, z?: number) => void;
  onSaved: (result: ResearchResult) => Promise<void>;
  onResult: (result: ResearchResult, pair?: SpotReturn) => void;
  onLabels?: (selection: ResearchSelection, result: ResearchResult) => void;
  onRemember?: (result?: ResearchResult, choice?: CountDraft) => void;
}) {
  const [countOpen, setCountOpen] = useState<boolean | CountDraft>(false);
  const [pairOpen, setPairOpen] = useState<boolean | SpotPairDraft>(false);
  const [first, setFirst] = useState("1");
  const [last, setLast] = useState(String(depth));
  const [sigma, setSigma] = useState("");
  const [distance, setDistance] = useState("0");
  const [raw, setRaw] = useState("0");
  const [border, setBorder] = useState(false);
  const [margin, setMargin] = useState("");
  const [control, setControl] = useState("");
  const [survey, setSurvey] = useState<StackSurvey | null>(null);
  const [cut, setCut] = useState("");
  const [selected, setSelected] = useState<number | null>(null);
  const [page, setPage] = useState(0);
  const [show, setShow] = useState(true);
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const active = useRef(true);
  const request = useRef(0);
  useLayoutEffect(() => {
    active.current = true;
    return () => { active.current = false; request.current++; };
  }, []);
  const saved = survey?.saved;
  const existing = results.filter(r => r.kind === STACK_RESULT && r.source_id === source.id &&
    r.source_sha256 === source.sha256 && r.selection && sameField(selection, r.selection));
  const currentResult = saved && existing.find(r => r.id === saved.id && r.revision_hash === saved.revision_hash);
  const alternatives = currentResult?.selection ? existing.filter(r => r.id !== currentResult.id &&
    sameRegion(r.selection!, currentResult.selection!)) : [];
  const counting = !!countOpen && !!currentResult;
  const draft = typeof pairOpen === "object" ? pairOpen : undefined;
  const comparing = pairOpen && alternatives.length > 0 && (!draft || resolveSpotPair(draft, existing)?.a === currentResult);
  const range = { ...selection, z: asNumber(first) - 1, z_stop: asNumber(last) };
  const units = punctaDistanceUnit(source, range);
  const blocked = locked || Boolean(pending);
  const cal = source.metadata.levels?.find(level => level.index === 0)?.calibration;
  const spacing = cal?.axes === "ZYX" && cal.spacing ? cal.spacing : units === "px" ? [1] : null;
  const least = spacing ? Math.max(...spacing) / 2 : null;
  const most = spacing ? Math.min(...spacing) * 256 : null;
  const number = asNumber(sigma);
  const edge = border && margin.trim() ? asNumber(margin) : number;
  const problem = units === UNVERIFIED_DISTANCE_UNIT ? "Check Z spacing and XY calibration before detecting spots." :
    !Number.isSafeInteger(range.z) || !Number.isSafeInteger(range.z_stop) ||
    range.z < 0 || range.z_stop > depth || range.z_stop - range.z < 2 ? "Choose two or more Z planes in this stack." :
    range.width * range.height * (range.z_stop - range.z) > STACK_VOXELS ?
      "Choose fewer Z planes or a smaller XY region. This analysis can inspect 8,388,608 voxels at once." :
      !Number.isFinite(number) || number <= 0 ? "Enter a positive spot scale." :
      least !== null && number < least ? `Use at least ${least} ${units} to span half a voxel on every axis.` :
      most !== null && number > most ? `Use at most ${most} ${units} for this voxel spacing.` :
      border && (!Number.isFinite(edge) || edge < 1e-9 || edge > 1e6) ? "Check the edge margin." :
      !Number.isFinite(asNumber(raw)) || !Number.isFinite(asNumber(distance)) || asNumber(distance) < 0 ?
        "Check the raw threshold and separation." : "";

  const cutoff = survey && !cut.trim() ? survey.floor : asNumber(cut);
  const valid = survey && Number.isFinite(cutoff) && cutoff >= survey.floor && cutoff <= 1e30;
  const count = survey && valid ? countAbove(survey.points, cutoff) : 0;
  const chosen = selected && survey && selected <= count ? survey.points[selected - 1] : null;
  const positionRef = useRef<HTMLDivElement>(null);
  const selectedRow = useRef<HTMLButtonElement>(null);
  const navigating = useRef(false);
  useLayoutEffect(() => {
    if (navigating.current) selectedRow.current?.focus({ preventScroll: true });
    navigating.current = false;
    if (chosen) positionRef.current?.scrollIntoView?.({ block: "nearest" });
  }, [chosen]);
  const start = Math.min(page, Math.max(0, Math.ceil(count / PAGE) - 1)) * PAGE;
  const planeRows = useMemo(() => survey ? survey.points.slice(0, count).filter(p => p.z_index === plane.z)
    .map(stackMarker) : [], [survey, count, plane.z]);
  useLayoutEffect(() => {
    if (comparing || counting) return;
    if (!survey || !show || !valid || !planeRows.length || blocked) { onOverlay(null); return; }
    onOverlay({ stack: survey.digest + "/" + count, plane, rows: planeRows, selected: chosen?.label ?? null,
      onPick: id => { setSelected(id); setPage(Math.floor((id - 1) / PAGE)); } });
    return () => onOverlay(null);
  }, [comparing, counting, survey, show, valid, count, plane, planeRows, blocked, chosen, onOverlay]);

  function display(next: StackSurvey | null, resume?: SpotReturn) {
    // Only the explicit return from Review can trigger a count. Restoring
    // the tool later should select the same inputs and await a fresh choice.
    onRemember?.(next?.saved, resume && "labels" in resume ? { ...resume, awaitChoice: true } : undefined);
    setPairOpen(false); setCountOpen(false);
    if (!next && survey?.saved) {
      const { input } = survey;
      setFirst(String(input.selection.z + 1)); setLast(String(input.selection.z_stop));
      if ("model_id" in input) actions?.choose(input.model_id);
      else {
        actions?.choose("log");
        setSigma(String(input.sigma)); setDistance(String(input.minimum_distance));
        setRaw(String(input.raw_threshold)); setBorder(input.exclude_border);
        setMargin(input.aperture_radius === input.sigma ? "" : String(input.aperture_radius));
      }
    }
    setError(""); setSurvey(next); setSelected(null); setPage(0); setShow(true); setCut(""); setControl("");
  }

  async function perform(label: string, task: () => Promise<StackSurvey>, resume?: SpotReturn) {
    if (pending || !active.current) return;
    const ticket = ++request.current;
    setPending(label); setError(""); onBusy(true);
    try {
      const next = await task();
      if (ticket === request.current && active.current) {
        display(next, resume);
        if (resume && "labels" in resume) setCountOpen(resume);
        else if (resume) setPairOpen(resume);
      }
    } catch (e) {
      if (ticket === request.current && active.current) setError(e instanceof Error ? e.message : "Could not load the stack.");
    } finally {
      if (ticket === request.current && active.current) setPending("");
      onBusy(false);
    }
  }

  useEffect(() => {
    if (openSaved && (saved?.id !== openSaved.id || saved.revision_hash !== openSaved.revision_hash)) {
      void perform("Opening points…", () => loadStack(api, openSaved), openPair);
    }
  }, [openSaved?.id, openSaved?.revision_hash, openPair]);

  function preview() {
    if (blocked || problem) { setError(problem); return; }
    void perform("Finding peaks…", () => surveyStack(api, source, {
      source_id: source.id, selection: range, output: "centers", sigma: number, raw_threshold: asNumber(raw),
      minimum_distance: asNumber(distance), aperture_radius: edge, exclude_border: border, working_bytes: STACK_BYTES,
    }));
  }

  function save() {
    if (!survey || saved || blocked || !valid || !cut.trim() || !control.trim()) return;
    void perform("Saving points…", async () => {
      const reply = await api.execute("puncta_run", {
        ...survey.input, response_threshold: cutoff, control: control.trim(), expected_preview_sha256: survey.digest,
      }) as { result: ResearchResult; adopted: boolean };
      const result = reply.result;
      if (!reply.adopted || result.kind !== STACK_RESULT || result.source_id !== source.id ||
          result.source_sha256 !== source.sha256 || !result.selection || !sameRegion(result.selection, survey.input.selection) ||
          result.object_count !== count) throw new Error("The saved result differs from the preview. Check result history.");
      if (active.current) await onSaved(result);
      return { ...survey, points: survey.points.slice(0, count), floor: cutoff,
        control: control.trim(), saved: result, digest: result.revision_hash };
    });
  }

  function choose(value: string) {
    setCut(value); setPage(0); setSelected(null); setError("");
  }
  function locate(p: StackPoint) {
    if (blocked) return;
    setPage(Math.floor((p.label - 1) / PAGE)); setSelected(p.label); onLocate(p);
  }
  const bounds = survey?.input.selection ?? range;
  const method = survey && "model_id" in survey.input ? survey.input : null;
  const radius = survey && "sigma" in survey.input ? survey.input.sigma : null;
  const detector = actions?.detector ?? "log";

  if (counting && currentResult && survey) {
    const canCrossChannel = source.source_kind === "native" &&
      (source.metadata.sample_semantics ?? "none") === "none" &&
      (source.metadata.dimensions?.c ?? 1) > 1;
    const sameChannelCandidates = results.filter(r => labelMode(currentResult, r));
    const crossChannelCandidates = canCrossChannel
      ? results.filter(r => !labelMode(currentResult, r) && labelMode(currentResult, r, { allowCrossChannel: true }))
      : [];
    return <StackSpotCounts key={currentResult.revision_hash}
      api={api} source={source} detection={currentResult} candidates={sameChannelCandidates}
      crossChannelCandidates={crossChannelCandidates} survey={survey}
      plane={plane} locked={blocked} draft={typeof countOpen === "object" ? countOpen : undefined}
      onOverlay={onOverlay} onBusy={onBusy} onLocate={onLocate} onResult={onResult}
      onLabels={onLabels && !bounds.x && !bounds.y && bounds.width === plane.width && bounds.height === plane.height ?
        volume => onLabels({ ...bounds, z: volume ? bounds.z : Math.max(bounds.z, Math.min(plane.z, bounds.z_stop! - 1)),
          z_stop: volume ? bounds.z_stop : undefined }, currentResult) : undefined}
      onChoice={choice => onRemember?.(currentResult, choice)}
      onBack={() => { setCountOpen(false); onRemember?.(currentResult); }} />;
  }

  if (comparing && currentResult) return <StackSpotComparison key={currentResult.revision_hash}
    first={currentResult} others={alternatives} draft={draft} plane={plane} units={units} api={api} locked={blocked}
    onOverlay={onOverlay} onBusy={onBusy} onLocate={onLocate} onResult={onResult} onBack={() => setPairOpen(false)} />;

  return <section className="research-panel stack-spots" aria-label="Stack spots">
    {existing.length > 0 && (!survey || saved) && <label>Saved detections
      <select value={saved?.id ?? ""} disabled={blocked} onChange={e => {
        const result = existing.find(r => r.id === e.target.value);
        if (result) void perform("Opening points…", () => loadStack(api, result));
        else display(null);
      }}>
        <option value="">New detection</option>
        {existing.map(r => <option key={r.id} value={r.id}>{detectionLabel(r)}</option>)}
      </select>
    </label>}
    {!survey ? <>
      <h2>Find bright spots in 3D</h2>
      {actions && <label>Detector
        <select value={detector} disabled={blocked || actions.drawing} onChange={e => {
          const id = e.target.value;
          if (id === "log" || isSpotiflow3D(id)) { setError(""); actions.choose(id); }
        }}>
          <option value="log">Laplacian of Gaussian (LoG)</option>
          {Object.entries(SPOTIFLOW_3D).map(([id, m]) => <option key={id} value={id}>Spotiflow · {m.label}</option>)}
        </select>
      </label>}
      <p className="stack-note">{selection.width} × {selection.height} px per plane.{detector === "log" && " Spots mark local peaks in the filter response."}</p>
      <fieldset disabled={blocked} className="stack-settings">
        <div className="research-grid">
          <label>First Z<input type="number" min="1" max={depth - 1} value={first} onChange={e => setFirst(e.target.value)} /></label>
          <label>Last Z<input type="number" min="2" max={depth} value={last} onChange={e => setLast(e.target.value)} /></label>
        </div>
      </fieldset>
      {actions && detector !== "log" ?
        <Spotiflow3DControls key={detector} modelId={detector} actions={actions} api={api} selection={range}
          source={source} blocked={blocked} onReady={result => void perform("Opening points…", () => loadStack(api, result))} /> :
      <fieldset disabled={blocked} className="stack-settings">
        <label>Spot sigma ({units})<input type="number" min={least ?? 0} step="any" value={sigma}
          onChange={e => setSigma(e.target.value)} /></label>
        <p className="stack-note">Standard deviation of the blur{least !== null ? `, at least ${Number(least.toPrecision(6))} ${units}` : ""}.</p>
        <details>
          <summary>Intensity, spacing and edges</summary>
          <label>Raw intensity above<input type="number" step="any" value={raw} onChange={e => setRaw(e.target.value)} /></label>
          <label>Minimum separation ({units})<input type="number" step="any" min="0" value={distance} onChange={e => setDistance(e.target.value)} /></label>
          <label className="research-check"><input type="checkbox" checked={border} onChange={e => setBorder(e.target.checked)} />Skip centers near an edge</label>
          {border && <label>Edge margin ({units})<input type="number" step="any" min={1e-9} max={1e6}
            placeholder={`One sigma${number > 0 ? " (" + number + ")" : ""}`}
            value={margin} onChange={e => setMargin(e.target.value)} /></label>}
        </details>
        {problem && (sigma || !problem.includes("positive spot")) && <p role="status">{problem}</p>}
        <button className="research-primary stack-action" disabled={!!problem} onClick={preview}>Preview spots</button>
      </fieldset>}
    </> : <>
      <div className="stack-row">
        <h2>{valid ? count.toLocaleString() : "–"} {count === 1 ? "spot" : "spots"}</h2>
        <button disabled={blocked} onClick={() => display(null)}>{saved ? "New detection" : "Change settings"}</button>
      </div>
      {method ? <>
        <p className="stack-note">Spotiflow · {SPOTIFLOW_3D[method.model_id].label}, score &gt; {method.response_threshold}<br />
          Z {bounds.z + 1}–{bounds.z_stop}, {method.shape_zyx.join(" × ")} ZYX</p>
        <details><summary>Detector and spacing</summary>
          <p>Stack ZYX {method.registration.spacing_zyx_um.map(compact).join(" × ")} µm<br />
            Reference {method.registration.reference_spacing_zyx_um.join(" × ")} µm</p>
          <p>CPU, model {method.version}. Raw intensity uses the nearest voxel.</p>
        </details>
        {!count && <p>No candidates above the model cutoff. Try another detector on the same field.</p>}
      </> : <p className="stack-note">Z {bounds.z + 1}–{bounds.z_stop}, σ {radius} {units}. {saved
        ? <span title={String(survey.floor)}>Response above {compact(survey.floor)}.</span> : "Preview only."}</p>}
      {currentResult && <div className="research-actions stack-options">
        <button type="button" disabled={blocked} onClick={() => setCountOpen(true)}>Count by object…</button>
        {alternatives.length > 0 && <button type="button" disabled={blocked}
          onClick={() => setPairOpen(true)}>Compare detections…</button>}
      </div>}
      {!saved && <>
        {!!survey.points.length && <ResponseProfile points={survey.points} floor={survey.floor} cutoff={cutoff} choose={choose} disabled={blocked} />}
        <label className="stack-cutoff">Response above
          <input type="number" step="any" disabled={blocked} value={cut} min={survey.floor} placeholder={compact(survey.floor)}
            onChange={e => choose(e.target.value)} />
        </label>
        {survey.floor > 0 && <p className="stack-note" title={`Preview limited to responses above ${survey.floor}`}>
          Showing the strongest peaks. Narrow the region to see weaker ones.</p>}
        {!valid && <p role="alert">Enter a cutoff between {survey.floor} and 10³⁰.</p>}
        {!survey.points.length && <p>No peaks passed these settings. Check the raw threshold or spot size.</p>}
      </>}
      {!!count && <div className="stack-review">
        <label className="research-check"><input type="checkbox" checked={show} onChange={e => setShow(e.target.checked)} />
          Show points ({planeRows.length} on Z {plane.z + 1})</label>
        <table aria-label="Spot centers">
          <thead><tr><th>Spot</th><th>Z</th><th>Raw</th><th>{method ? "Score" : "Response"}</th></tr></thead>
          <tbody>{survey.points.slice(start, Math.min(count, start + PAGE)).map(p =>
            <tr key={p.label} className={chosen === p ? "selected" : ""} onClick={() => locate(p)}>
              <th scope="row"><button ref={chosen === p ? selectedRow : undefined}
                aria-disabled={blocked} aria-label={`Show spot ${p.label} on Z ${p.z_index + 1}`}
                aria-pressed={chosen === p} onKeyDown={e => {
                  if (blocked || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
                  e.preventDefault();
                  e.stopPropagation();
                  const next = p.label + (e.key === "ArrowDown" ? 1 : -1);
                  if (next < 1 || next > count) return;
                  navigating.current = next !== selected;
                  locate(survey.points[next - 1]);
                }}>#{p.label}</button></th>
              <td>{p.z_index + 1}</td><td title={String(p.raw)}>{compact(p.raw)}</td>
              <td title={String(p.response)}>{compact(p.response)}</td>
            </tr>)}</tbody>
        </table>
        {count > PAGE && <nav className="stack-row" aria-label="Spot pages">
          <button disabled={blocked || start < PAGE} onClick={() => setPage(start / PAGE - 1)}>Previous</button>
          <span>{start + 1}–{Math.min(start + PAGE, count)} of {count}</span>
          <button disabled={blocked || start + PAGE >= count} onClick={() => setPage(start / PAGE + 1)}>Next</button>
        </nav>}
        {chosen ? <div className="stack-position" ref={positionRef} role="status">
          <div className="stack-row">
            <button disabled={blocked} title="Return to this peak" onClick={() => locate(chosen)}>Spot {chosen.label}, Z {chosen.z_index + 1}</button>
            <span>X {chosen.x_px}, Y {chosen.y_px} px (from 0)</span>
          </div>
          {method && <span title={[chosen.z, chosen.y, chosen.x].join(", ")}>
            Center ZYX {[chosen.z!, chosen.y!, chosen.x!].map(v => Number(v.toFixed(4))).join(", ")} (from 0)</span>}
          <span>XYZ {chosen.world_xyz.map(compact).join(", ")} {units}</span>
          <span title={`Raw ${chosen.raw}, response ${chosen.response}`}>Raw {chosen.raw}, {method ? "score" : "response"} {compact(chosen.response)}</span>
          <SpotAxialProfile key={survey.digest + "/" + chosen.label} api={api} plane={plane}
            survey={survey} point={chosen} retained={count} locked={blocked}
            onPlane={z => onLocate(chosen, z)} />
        </div> : <p className="stack-note">Select a ring or a row. Use ↑ and ↓ to step through spots.</p>}
      </div>}
      {saved ? <>
        <p>{survey.control}</p>
        <button className="stack-action" disabled={blocked} onClick={() => onResult(saved)}>Review and export</button>
      </> : <>
        <label>Control or assumption<textarea disabled={blocked} value={control} maxLength={2048} onChange={e => setControl(e.target.value)} /></label>
        {!cut.trim() && <p className="stack-note">Set the response cutoff to save.</p>}
        <button className="research-primary stack-action" disabled={blocked || !valid || !cut.trim() || !control.trim()} onClick={save}>Save {valid ? count : ""} {count === 1 ? "spot" : "spots"}</button>
      </>}
    </>}
    {pending && <p role="status">{pending}</p>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
