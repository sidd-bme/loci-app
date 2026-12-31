import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { type Baseline, type Calibration, type Comparison, type Config, type Decoder, type Desk, type Model,
  type Overlay, type ReviewItem, type Run, baselines, modelNames, fieldName, isDigest, isId, jobKey, prettyError, request,
  safeImage, when } from "./contracts";
import { Empty, ImageSwitch, Numeric } from "./Common";
import { type RunProps, RunPicker, useRun } from "./TrainingRuns";
import { decimal, referenceName, ScoreReview } from "./ScoreReview";

type CompareProps = RunProps & { comparison?: Comparison; setComparison: (value?: Comparison) => void };
type ReviewProps = { desk: Desk; run: Run; comparison?: Comparison; setComparison: CompareProps["setComparison"] };
const detection = (config: Config | Decoder): Decoder => ({
  foreground_threshold: config.foreground_threshold ?? 0.5, min_area_px: config.min_area_px,
});

export function ModelComparison(props: CompareProps) {
  const { desk, active, runId, comparison, setComparison } = props;
  const { failure, run, reload } = useRun(props);
  if (!desk.library.runs.length && !runId) return <Empty title="No models to compare">
    <p>Finish a training run to compare its object masks against a baseline.</p>
    <button onClick={() => desk.navigate("Train")}>Set up training</button>
  </Empty>;
  const match = comparison?.run_id === run?.id &&
    comparison?.request.weights_sha256 === run?.receipt?.result.model.sha256 ? comparison : undefined;
  return <section className="cs-split cs-compare">
    <div className="cs-compare-picker"><RunPicker {...props} /></div>
    {run?.receipt && active && !failure
      ? <ComparisonSetup key={run.id} desk={desk} run={run} comparison={match} setComparison={setComparison} />
      : <div className="cs-pad cs-scroll">
          {failure ? <p role="alert">{failure} <button onClick={reload}>Read again</button></p> :
            !run ? <p role="status">Reading the run…</p> :
            <Empty title="The weights are not ready">
              <button onClick={() => desk.openRun(runId)}>View run</button>
            </Empty>}
        </div>}
  </section>;
}

function checked(data: Comparison, run: Run, saved?: ReviewItem) {
  if (!isId(data.id) || !isDigest(data.digest) || data.run_id !== run.id ||
      data.request?.weights_sha256 !== run.receipt?.result.model.sha256 ||
      saved && (data.digest !== saved.digest || data.id !== saved.id) ||
      !Array.isArray(data.fields) || !data.fields.length || data.fields.some(row =>
        row.split === "test" || !isId(row.id) || !row.metrics || !row.baseline))
    throw new Error("The saved comparison does not match this training run.");
  return data;
}

function ComparisonSetup({ desk, run, comparison, setComparison }: ReviewProps) {
  const { api } = desk;
  const { spec, counts, base_sha256 } = run.plan;
  const adaptation = spec.config.architecture === "cpsam_neck";
  const original = detection(spec.config);
  const weights = run.receipt!.result.model.sha256;
  const [baseline, setBaseline] = useState<Baseline | "">(base_sha256 ? "parent" : adaptation ? "unadapted" : "");
  const [scope, setScope] = useState(counts.validation ? "validation" : "development");
  const [reviews, setReviews] = useState<ReviewItem[]>([]);
  const [calibration, setCalibration] = useState<Calibration | null>();
  const [showTrials, setShowTrials] = useState(false);
  const [decoder, setDecoder] = useState<Decoder>(original);
  const [failure, setFailure] = useState("");
  const [cycle, refresh] = useState(0);
  const disabled = !!desk.pending || !desk.library.local_inference;
  useEffect(() => {
    if (desk.pending?.key) return;
    let live = true;
    setFailure("");
    Promise.all([request<{ reviews: ReviewItem[] }>(api, "reviews", { run_id: run.id }),
      request<{ calibration: Calibration | null }>(api, "calibration", { run_id: run.id })]).then(([saved, cal]) => {
      if (!live) return;
      setReviews(saved.reviews);
      setCalibration(cal.calibration);
    }).catch(e => { if (live) setFailure(prettyError(e)); });
    return () => { live = false; };
  }, [api, run.id, comparison?.id, cycle, desk.pending?.key]);

  function showComparison(next?: Comparison) {
    setShowTrials(false);
    setComparison(next);
  }
  function open(item?: ReviewItem) {
    if (!item) { showComparison(); return; }
    desk.run("Opening the saved comparison…", async () => checked(await request<Comparison>(api, "review",
      { review_id: item.id, review_sha256: item.digest }), run, item), showComparison);
  }
  function suggest() {
    const key = jobKey("calibrate");
    desk.run("Comparing settings on training fields…",
      () => request<{ calibration: Calibration }>(api, "calibrate", { run_id: run.id, weights_sha256: weights }, key),
      data => { setCalibration(data.calibration); setShowTrials(true); }, key);
  }
  const changed = decoder.min_area_px !== original.min_area_px || decoder.foreground_threshold !== original.foreground_threshold;
  const valid = Number.isInteger(decoder.min_area_px) && decoder.min_area_px >= 1 && decoder.min_area_px <= 1e6 &&
    decoder.foreground_threshold >= 0.05 && decoder.foreground_threshold <= 0.95;
  function compare() {
    if (!baseline || !valid || disabled) return;
    const key = jobKey("compare");
    const args = { run_id: run.id, weights_sha256: weights, baseline, scope, ...(changed ? { decoder } : {}) };
    desk.run("Scoring the same fields with both methods…", async () => {
      const data = checked(await request<Comparison>(api, "compare", args, key), run);
      const got = data.request.decoder ?? original;
      if (data.request.scope !== scope || data.request.baseline !== baseline ||
          got.foreground_threshold !== decoder.foreground_threshold || got.min_area_px !== decoder.min_area_px)
        throw new Error("These scores use different settings. Reopen the comparison.");
      return data;
    }, showComparison, key);
  }
  const trialsVisible = !!calibration && (showTrials || !comparison);
  return <>
    {calibration && <div className="cs-pad cs-scroll cs-trial-list" hidden={!trialsVisible}>
      <TrialList calibration={calibration} decoder={decoder} choose={setDecoder} disabled={disabled} />
    </div>}
    {comparison ? <div className="cs-pad cs-scroll" hidden={trialsVisible}>
      <Inspection key={comparison.digest} desk={desk} run={run} comparison={comparison} />
    </div> : !calibration && <div className="cs-pad cs-scroll">
      <Empty title="Compare the same fields">
        <p>Check cell counts and overlap against an existing method. Test fields stay sealed.</p>
        {!desk.library.local_inference && <p className="cs-advisory">Install the local model runtime first.</p>}
      </Empty>
    </div>}
    <aside className="cs-aside cs-scroll cs-pad">
      {failure && <p role="alert">{failure} <button onClick={() => refresh(c => c + 1)}>Retry</button></p>}
      {reviews.length > 0 && <label>Saved comparisons
        <select value={comparison?.id ?? ""} disabled={!!desk.pending}
          onChange={e => open(reviews.find(r => r.id === e.target.value))}>
          <option value="">Choose a comparison</option>
          {[...reviews].reverse().map(r => <option key={r.id} value={r.id}>
            {baselines[r.baseline]} on {r.scope}, {when(r.created_at)} ({r.id.slice(0,6)})
          </option>)}
        </select>
      </label>}
      <fieldset className="cs-form" disabled={disabled}>
        <h3>New comparison</h3>
        <label>Compare against<select required value={baseline} onChange={e => setBaseline(e.target.value as Baseline)}>
          {!baseline && <option value="" disabled>Choose a baseline…</option>}
          {(Object.keys(baselines) as Baseline[]).filter(b =>
            b === "unadapted" ? adaptation : b === "parent" ? !!base_sha256 : !b.startsWith("brightfield") || spec.config.diameter_px <= 256
          ).map(b => <option key={b} value={b}>{baselines[b]}</option>)}
        </select></label>
        {!baseline && <p>Choose the method and whether objects look brighter or darker than their surroundings.</p>}
        {baseline === "unadapted" && <p>Compare the fitted layers with the original Cellpose-SAM readout. Both share one encoder pass and use the same Loci decoder and cutoffs. This measures the change in readout, without Cellpose flow tracking.</p>}
        <label>Fields<select value={scope} onChange={e => setScope(e.target.value)}>
          {counts.validation > 0 && <option value="validation">Validation ({counts.validation})</option>}
          <option value="development">Training and validation ({counts.train + counts.validation})</option>
        </select></label>
        <div className="cs-between">
          <h4>Detection settings</h4>
          {changed && <button className="cs-inline" onClick={() => setDecoder(original)}>Reset</button>}
        </div>
        <div className="cs-pair">
          <Numeric label="Cutoff" min={0.05} max={0.95} step={0.01} value={decoder.foreground_threshold}
            change={v => setDecoder({ ...decoder, foreground_threshold: v })} />
          <Numeric label="Min area (px²)" min={1} max={1e6} value={decoder.min_area_px}
            change={v => setDecoder({ ...decoder, min_area_px: v })} />
        </div>
        <p>Higher cutoffs require a stronger foreground signal. Area is measured in native pixels.</p>
        {calibration === null && <>
          <button onClick={suggest}>Suggest settings</button>
          <p>Compare up to 25 settings on training fields. Weights stay unchanged.</p>
        </>}
        {!valid && <p className="cs-advisory">Use a cutoff from 0.05 to 0.95 and a whole area from 1 to 1,000,000.</p>}
        <button className="cs-primary" disabled={!baseline || !valid} onClick={compare}>Run comparison</button>
      </fieldset>
      {!desk.library.local_inference && <button onClick={desk.onSetup}>Open Compute</button>}
      {calibration && comparison && <button disabled={!!desk.pending} onClick={() => setShowTrials(!showTrials)}>
        {showTrials ? "Show saved comparison" : "Show training suggestions"}
      </button>}
      {comparison && <p>Changes apply to a new comparison. Saved scores keep their original settings.</p>}
    </aside>
  </>;
}

function TrialList({ calibration: c, decoder, choose, disabled }: {
  calibration: Calibration; decoder: Decoder; choose: (d: Decoder) => void; disabled: boolean;
}) {
  const [index, setIndex] = useState(0);
  const row = c.trials[index];
  if (!row) return <p role="alert">Training suggestions unavailable.</p>;
  const applied = row.foreground_threshold === decoder.foreground_threshold && row.min_area_px === decoder.min_area_px;
  const n = c.field_ids.length;
  return <>
    <div className="cs-between">
      <div>
        <h3>Training suggestions</h3>
        <p>{referenceName(c.reference)}. {n} training {n === 1 ? "field" : "fields"} in {c.groups} acquisition {c.groups === 1 ? "group" : "groups"}.</p>
      </div>
      <button disabled={disabled || applied} onClick={() => choose(detection(row))}>Use these settings</button>
    </div>
    <div className="cs-scroll cs-table-scroll">
      <table className="cs-table cs-trials" aria-label="Training suggestions">
        <thead><tr>
          <th scope="col">Rank</th><th scope="col">Cutoff</th><th scope="col">Min area<br />px²</th>
          <th scope="col">F1 at<br />IoU ≥ 0.50</th><th scope="col">F1 at<br />IoU ≥ 0.75</th>
          <th scope="col">F1 fields</th><th scope="col">Count<br />difference</th><th scope="col">Absolute<br />difference</th>
        </tr></thead>
        <tbody>{c.trials.map((t, i) =>
          <tr key={i} data-current={i === index} onClick={() => setIndex(i)}>
            <th scope="row"><input type="radio" name="training-suggestion" checked={i === index}
              aria-label={`${i + 1}. Cutoff ${t.foreground_threshold}, minimum ${t.min_area_px} px²`}
              onChange={() => setIndex(i)} /> {i + 1}</th>
            <td>{t.foreground_threshold}</td><td>{t.min_area_px}</td>
            <td>{decimal(t.f1_50)}</td><td>{decimal(t.f1_75)}</td><td>{t.defined_fields}/{n}</td>
            <td>{decimal(t.mean_count_delta, 1)}</td><td>{decimal(t.mean_absolute_count_error, 1)}</td>
          </tr>)}</tbody>
      </table>
    </div>
    <p>Field means. Count difference is predicted minus reference. F1 excludes fields where both masks are empty.</p>
    <details><summary>Ranking formula</summary><p>{c.objective}. Higher scores rank first.</p></details>
  </>;
}

function Inspection({ desk, run, comparison: review }: Omit<ReviewProps, "setComparison"> & { comparison: Comparison }) {
  const top = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<Overlay>();
  const [name, setName] = useState(() => {
    const architecture = modelNames[run.plan.spec.config.architecture];
    const set = desk.library.datasets.find(item => item.id === run.plan.spec.dataset_id)?.name;
    const base = set ? `${architecture} — ${set}` : architecture;
    const used = new Set(desk.library.models.map(model => model.card.name));
    let choice = base.slice(0, 80).trim();
    for (let i = 2; used.has(choice); i++) choice = `${base.slice(0, 72).trim()} ${i}`;
    return choice;
  });
  const [strategy, setStrategy] = useState<"suggested" | "random">("suggested");
  const identity = { review_id: review.id, review_sha256: review.digest };
  const baseline = baselines[review.request.baseline];
  const decoder = review.request.decoder ?? detection(run.plan.spec.config);
  const current = view && review.fields.find(r => r.id === view.id);
  const choices = review.priorities;
  useLayoutEffect(() => {
    if (!view) return;
    // Anchor after the preview has displaced the field list, before the next paint.
    top.current?.focus({ preventScroll: true });
    top.current?.scrollIntoView?.({ block: "start" });
  }, [view]);
  function inspect(fieldId: string) {
    setView(undefined);
    desk.run("Verifying both masks on this field…", async () => {
      const data = await request<Overlay>(desk.api, "view", { ...identity, field_id: fieldId, include_detail: true });
      if (data.id !== fieldId || !isDigest(data.inspection_sha256))
        throw new Error("Open the exact field from this comparison.");
      for (const layer of [data.image, data.candidate, data.reference, data.baseline]) safeImage(layer);
      return data;
    }, setView);
  }
  function adopt() {
    if (desk.pending || !name.trim() || (view && !current)) return;
    desk.run("Saving the model and settings…", async () => {
      const { model } = await request<{ model: Model }>(desk.api, "adopt", {
        ...identity, name: name.trim(), adopt: true,
        ...(view && { field_id: view.id, inspection_sha256: view.inspection_sha256 }),
      });
      if (!isId(model.id) || model.card?.name !== name.trim() || model.run_id !== run.id || model.review_id !== review.id ||
          model.review_sha256 !== review.digest || model.card?.weights_sha256 !== review.request.weights_sha256 ||
          (model.card.config.foreground_threshold ?? 0.5) !== decoder.foreground_threshold ||
          model.card.config.min_area_px !== decoder.min_area_px)
        throw new Error("Check the saved model against this comparison before using it.");
      return model;
    }, model => { desk.refresh(); desk.openModel(model.id); });
  }
  return <>
    <div className={view && current ? "cs-inspected" : undefined}>
      <div ref={top} tabIndex={-1}>
        <h3>{modelNames[run.plan.spec.config.architecture]} compared with {baseline}</h3>
        <p>Cutoff {decoder.foreground_threshold}, minimum {decoder.min_area_px} px²</p>
      </div>
      {view && current && <>
        <div className="cs-title"><h4>{fieldName(desk, view.id)}</h4><button onClick={() => desk.onInspect(view.id)}>Open saved mask</button></div>
        <ImageSwitch key={view.inspection_sha256} api={desk.api} detail={view.detail} title={fieldName(desk, view.id)}
          layers={[["Image",view.image],["Candidate",view.candidate],["Reference",view.reference],["Baseline",view.baseline]]} />
        <div className="cs-overflow">
          <table className="cs-table cs-scores cs-field-comparison" aria-label="Selected field agreement">
            <caption>{current.group} ({current.split}). {referenceName(current.reference)} with {current.metrics.reference_count} objects.</caption>
            <thead><tr><th scope="col">Method</th><th scope="col">Objects</th>
              <th scope="col">F1 at IoU ≥ 0.50</th><th scope="col">F1 at IoU ≥ 0.75</th></tr></thead>
            <tbody>{([["Candidate", current.metrics], [baseline, current.baseline]] as const).map(([label, score]) =>
              <tr key={label}><th scope="row">{label}</th><td>{score.prediction_count}</td>
                <td>{decimal(score.f1_50)}</td><td>{decimal(score.f1_75)}</td></tr>)}</tbody>
          </table>
        </div>
      </>}
    </div>
    <div className="cs-actions">
      <label className="cs-grow">Model name<input aria-label="Private model name" value={name} maxLength={80}
        disabled={!!desk.pending} onChange={e => setName(e.currentTarget.value)} /></label>
      <button className="cs-primary" disabled={!!desk.pending || !name.trim() || !desk.library.local_inference}
        onClick={adopt}>Keep model in study</button>
    </div>
    {choices.eligible_count > 0 && <details>
      <summary>Find fields to improve</summary>
      <p>Suggestions favour disagreement, unusual fields and less sampled groups. Compare with a random sample of the same size.</p>
      <div className="cs-segment" role="group" aria-label="Sampling method">
        <button aria-pressed={strategy === "suggested"} onClick={() => setStrategy("suggested")}>Suggested</button>
        <button aria-pressed={strategy === "random"} onClick={() => setStrategy("random")}>Random (seed {choices.seed})</button>
      </div>
      <ol className="cs-priorities">{choices[strategy].map(item => <li key={item.id}>
        <button className="cs-inline" disabled={!!desk.pending} onClick={() => inspect(item.id)}>
          {fieldName(desk,item.id)} ({item.id.slice(0,6)})</button>
        <p>{item.reasons.join(" ")}</p>
      </li>)}</ol>
      <p>Open the saved mask to correct it. Freeze corrections as a new set, keeping the same groups and splits.</p>
    </details>}
    <ScoreReview desk={desk} rows={review.fields} baseline={baseline} selected={view?.id} inspect={inspect} />
  </>;
}
