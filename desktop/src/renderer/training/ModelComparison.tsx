import { useEffect, useRef, useState } from "react";
import { type Baseline, type Calibration, type Comparison, type Config, type Decoder, type Desk, type Model,
  type Overlay, type ReviewItem, type Run, baselines, modelNames, fieldName, isDigest, isId, jobKey, prettyError, request,
  safeImage, when } from "./contracts";
import { Empty, ImageSwitch, Info, Numeric } from "./Common";
import { type RunProps, RunPicker, useRun } from "./TrainingRuns";
import { decimal, referenceName, ScoreReview } from "./ScoreReview";

type CompareProps = RunProps & { comparison?: Comparison; setComparison: (value?: Comparison) => void };
type ReviewProps = { desk: Desk; run: Run; comparison?: Comparison; setComparison: CompareProps["setComparison"] };
const detection = (config: Config): Decoder => ({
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
  return <section className="cs-split">
    <div className="cs-pad cs-scroll">
      <RunPicker {...props} />
      {failure ? <p role="alert">{failure} <button onClick={reload}>Read again</button></p> :
        !run ? <p role="status">Reading the run…</p> :
        !run.receipt ? <Empty title="The weights are not ready">
          <button onClick={() => desk.openRun(runId)}>View run</button>
        </Empty> : match ? <Inspection key={match.digest} desk={desk} run={run} comparison={match} /> :
        <Empty title="Compare the same fields">
          <p>Check cell counts, overlap and object boundaries against an existing method. Select a saved comparison or run one locally. Test fields stay sealed.</p>
          {!desk.library.local_inference && <p className="cs-advisory">Install the local model runtime first.</p>}
        </Empty>}
    </div>
    <aside className="cs-aside cs-scroll cs-pad">
      {run?.receipt && active && <ComparisonSetup key={run.id} desk={desk} run={run} comparison={match} setComparison={setComparison} />}
    </aside>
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
  const [baseline, setBaseline] = useState<Baseline>(base_sha256 ? "parent" : adaptation ? "unadapted" : "dark");
  const [scope, setScope] = useState(counts.validation ? "validation" : "development");
  const [reviews, setReviews] = useState<ReviewItem[]>([]);
  const [calibration, setCalibration] = useState<Calibration | null>();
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

  function open(item?: ReviewItem) {
    if (!item) { setComparison(undefined); return; }
    desk.run("Opening the saved comparison…", async () => checked(await request<Comparison>(api, "review",
      { review_id: item.id, review_sha256: item.digest }), run, item), setComparison);
  }
  function suggest() {
    const key = jobKey("calibrate");
    desk.run("Comparing settings on training fields…",
      () => request<{ calibration: Calibration }>(api, "calibrate", { run_id: run.id, weights_sha256: weights }, key),
      data => setCalibration(data.calibration), key);
  }
  const changed = decoder.min_area_px !== original.min_area_px || decoder.foreground_threshold !== original.foreground_threshold;
  const valid = Number.isInteger(decoder.min_area_px) && decoder.min_area_px >= 1 && decoder.min_area_px <= 1e6 &&
    decoder.foreground_threshold >= 0.05 && decoder.foreground_threshold <= 0.95;
  function compare() {
    if (!valid || disabled) return;
    const key = jobKey("compare");
    const args = { run_id: run.id, weights_sha256: weights, baseline, scope, ...(changed ? { decoder } : {}) };
    desk.run("Scoring the same fields with both methods…", async () => {
      const data = checked(await request<Comparison>(api, "compare", args, key), run);
      const got = data.request.decoder ?? original;
      if (data.request.scope !== scope || data.request.baseline !== baseline ||
          got.foreground_threshold !== decoder.foreground_threshold || got.min_area_px !== decoder.min_area_px)
        throw new Error("These scores use different settings. Reopen the comparison.");
      return data;
    }, setComparison, key);
  }
  return <>
    {failure && <p role="alert">{failure} <button onClick={() => refresh(c => c + 1)}>Retry</button></p>}
    {reviews.length > 0 && <label>Saved comparisons
      <select value={comparison?.id ?? ""} disabled={!!desk.pending}
        onChange={e => open(reviews.find(r => r.id === e.target.value))}>
        <option value="">Choose a comparison</option>
        {[...reviews].reverse().map(r => <option key={r.id} value={r.id}>
          {baselines[r.baseline]} · {r.scope} · {when(r.created_at)} · {r.id.slice(0,6)}
        </option>)}
      </select>
    </label>}
    <fieldset className="cs-form" disabled={disabled}>
      <h3>New comparison</h3>
      <label>Compare against<select value={baseline} onChange={e => setBaseline(e.target.value as Baseline)}>
        {(Object.keys(baselines) as Baseline[]).filter(b =>
          b === "unadapted" ? adaptation : b === "parent" ? !!base_sha256 : !b.startsWith("brightfield") || spec.config.diameter_px <= 256
        ).map(b => <option key={b} value={b}>{baselines[b]}</option>)}
      </select></label>
      {baseline === "unadapted" && <p>Compare the fitted layers with the original Cellpose-SAM readout. Both share one encoder pass and use the same Loci decoder and cutoffs. This measures the change in readout, without Cellpose flow tracking.</p>}
      <label>Fields<select value={scope} onChange={e => setScope(e.target.value)}>
        {counts.validation > 0 && <option value="validation">Validation ({counts.validation})</option>}
        <option value="development">Training and validation ({counts.train + counts.validation})</option>
      </select></label>
      <h4>Detection settings</h4>
      <div className="cs-pair">
        <Numeric label="Cutoff" min={0.05} max={0.95} step={0.01} value={decoder.foreground_threshold}
          change={v => setDecoder({ ...decoder, foreground_threshold: v })} />
        <Numeric label="Min area (px²)" min={1} max={1e6} value={decoder.min_area_px}
          change={v => setDecoder({ ...decoder, min_area_px: v })} />
      </div>
      <p>Higher cutoffs require a stronger foreground signal. Minimum area uses native pixels. {changed &&
        <button className="cs-inline" onClick={() => setDecoder(original)}>Reset</button>}</p>
      {calibration === null && <>
        <button onClick={suggest}>Suggest settings</button>
        <p>Test up to 25 settings on at most 15 training fields. This leaves the trained weights unchanged.</p>
      </>}
      {calibration && <TrialList calibration={calibration} choose={setDecoder} />}
      {!valid && <p className="cs-advisory">Use a cutoff from 0.05 to 0.95 and a whole area from 1 to 1,000,000.</p>}
      <button className="cs-primary" disabled={!valid} onClick={compare}>Run comparison</button>
    </fieldset>
    {!desk.library.local_inference && <button onClick={desk.onSetup}>Open Compute</button>}
    {comparison && <p>The saved scores on the left retain their original settings. Run a new comparison to see changes.</p>}
  </>;
}

function TrialList({ calibration: c, choose }: { calibration: Calibration; choose: (d: Decoder) => void }) {
  const [index, setIndex] = useState(0);
  const row = c.trials[index];
  return <div className="cs-confirm">
    <label>Training suggestions<select value={index} onChange={e => setIndex(Number(e.target.value))}>
      {c.trials.map((t,i) => <option key={i} value={i}>{i + 1}. Cutoff {t.foreground_threshold} · {t.min_area_px} px²</option>)}
    </select></label>
    <p>{referenceName(c.reference)}. {c.field_ids.length} training fields in {c.groups} acquisition groups.</p>
    <Info values={[["Mean F1 at 0.50",decimal(row.f1_50)],["Mean F1 at 0.75",decimal(row.f1_75)],
      ["Mean absolute difference", decimal(row.mean_absolute_count_error,1)]]} />
    <details><summary>Ranking formula</summary><p>{c.objective}. Higher scores rank first.</p></details>
    <button onClick={() => choose({ foreground_threshold: row.foreground_threshold, min_area_px: row.min_area_px })}>
      Use these settings</button>
  </div>;
}

function Inspection({ desk, run, comparison: review }: Omit<ReviewProps, "setComparison"> & { comparison: Comparison }) {
  const top = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<Overlay>();
  const [name, setName] = useState("");
  const [strategy, setStrategy] = useState<"suggested" | "random">("suggested");
  const [consent, setConsent] = useState(false);
  const identity = { review_id: review.id, review_sha256: review.digest };
  const baseline = baselines[review.request.baseline];
  const decoder = review.request.decoder ?? detection(run.plan.spec.config);
  const current = view && review.fields.find(r => r.id === view.id);
  const choices = review.priorities;
  function inspect(fieldId: string) {
    setConsent(false);
    setView(undefined);
    desk.run("Verifying both masks on this field…", async () => {
      const data = await request<Overlay>(desk.api, "view", { ...identity, field_id: fieldId, include_detail: true });
      if (data.id !== fieldId || !isDigest(data.inspection_sha256))
        throw new Error("Open the exact field from this comparison.");
      for (const layer of [data.image, data.candidate, data.reference, data.baseline]) safeImage(layer);
      return data;
    }, data => {
      setView(data);
      top.current?.focus({ preventScroll: true });
      top.current?.scrollIntoView?.({ block: "nearest" });
    });
  }
  function adopt() {
    if (!view || !consent || !name.trim() || !current) return;
    desk.run("Verifying the inspected model…", async () => {
      const { model } = await request<{ model: Model }>(desk.api, "adopt", {
        ...identity, field_id: view.id, inspection_sha256: view.inspection_sha256, name: name.trim(), adopt: true,
      });
      if (!isId(model.id) || model.run_id !== run.id || model.review_id !== review.id ||
          model.review_sha256 !== review.digest || model.card?.weights_sha256 !== review.request.weights_sha256 ||
          (model.card.config.foreground_threshold ?? 0.5) !== decoder.foreground_threshold ||
          model.card.config.min_area_px !== decoder.min_area_px)
        throw new Error("Check the saved model against this comparison before using it.");
      return model;
    }, model => { desk.refresh(); desk.openModel(model.id); });
  }
  return <>
    <div ref={top} tabIndex={-1}>
      <h3>{modelNames[run.plan.spec.config.architecture]} compared with {baseline}</h3>
      <p>Cutoff {decoder.foreground_threshold} · minimum {decoder.min_area_px} px² · saved comparison {review.id.slice(0,8)}</p>
    </div>
    {view && current ? <>
      <div className="cs-title"><h4>{fieldName(desk, view.id)}</h4><button onClick={() => desk.onInspect(view.id)}>Open saved mask</button></div>
      <ImageSwitch key={view.inspection_sha256} api={desk.api} detail={view.detail} title={fieldName(desk, view.id)}
        layers={[["Image",view.image],["Candidate",view.candidate],["Reference",view.reference],["Baseline",view.baseline]]} />
      <p>{current.group} · {current.split} · {referenceName(current.reference)}. {current.metrics.reference_count} reference objects,
        {" "}{current.metrics.prediction_count} predicted, {current.baseline.prediction_count} with the baseline.
        Use 1–4 with the preview focused to switch layers.</p>
      <div className="cs-confirm">
        <label>Private model name<input value={name} maxLength={96} placeholder="e.g. Brightfield 20x"
          onChange={e => setName(e.currentTarget.value)} /></label>
        <label className="cs-check"><input type="checkbox" checked={consent} onChange={e => setConsent(e.currentTarget.checked)} />
          I inspected the masks and want to keep this version with these settings.</label>
        <button className="cs-primary" disabled={!!desk.pending || !name.trim() || !consent} onClick={adopt}>Keep model in study</button>
      </div>
    </> : <p>Select a field below to inspect the image, reference and both predictions before keeping a model.</p>}
    {choices.eligible_count > 0 && <details>
      <summary>Choose the next correction</summary>
      <p>The suggested sample favors disagreement, visual novelty and less reviewed groups. It estimates no error probability. Compare with an equal-size random sample from the same machine-labelled fields.</p>
      <div className="cs-segment" role="group" aria-label="Sampling method">
        <button aria-pressed={strategy === "suggested"} onClick={() => setStrategy("suggested")}>Suggested</button>
        <button aria-pressed={strategy === "random"} onClick={() => setStrategy("random")}>Random · seed {choices.seed}</button>
      </div>
      <ol className="cs-priorities">{choices[strategy].map(item => <li key={item.id}>
        <button className="cs-inline" disabled={!!desk.pending} onClick={() => inspect(item.id)}>
          {fieldName(desk,item.id)} · {item.id.slice(0,6)}</button>
        <p>{item.reasons.join(" ")}</p>
      </li>)}</ol>
      <p>Open the saved mask to correct it. Freeze corrections as a new set, keeping the same groups and splits.</p>
    </details>}
    <ScoreReview desk={desk} rows={review.fields} baseline={baseline} selected={view?.id} inspect={inspect} />
  </>;
}
