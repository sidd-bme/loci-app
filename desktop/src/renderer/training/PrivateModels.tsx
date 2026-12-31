import { OriginalWeights } from "./OriginalWeights";
import { useEffect, useState } from "react";
import type { ResearchResult, ResearchSelection, ResearchSource } from "../../shared/research-contracts";
import { type Card, type Desk, type FinalTest, type Model, type PackageChoice, type Prediction, type ResultReply,
  baselines, modelNames, ORIGINAL, bytes, isDigest, isId, jobKey, prettyError, request, safeImage, when } from "./contracts";
import { Empty, ImageSwitch, Info, Numeric, Permissions, ScopeNote, noRights } from "./Common";
import { ScoreReview } from "./ScoreReview";

type Props = {
  desk: Desk; active: boolean; modelId: string; setModelId: (id: string) => void;
  source?: ResearchSource | null; selection?: ResearchSelection | null; rgb: boolean;
  onResult: (result: ResearchResult) => Promise<void>; onAdapt: (id: string) => void;
};
const identity = (m: Model) => ({ model_id: m.id, weights_sha256: m.card.weights_sha256 });

export function PrivateModels(props: Props) {
  const { desk, modelId, setModelId, active, onAdapt } = props;
  const { library, pending } = desk;
  const model = library.models.find(m => m.id === modelId);
  const [choice, setChoice] = useState<PackageChoice>();
  const [rights, setRights] = useState(noRights);
  const [receipt, setReceipt] = useState("");
  const [exporting, setExporting] = useState(false);
  useEffect(() => {
    if (!modelId && library.models.length) setModelId(library.models.at(-1)!.id);
  }, [library, modelId, setModelId]);
  useEffect(() => {
    setReceipt(""); setExporting(false);
    if (!active) { setChoice(undefined); setRights(noRights()); }
  }, [modelId, active]);
  function choose() {
    setChoice(undefined);
    setRights(noRights());
    setExporting(false);
    setReceipt("");
    desk.run("Inspecting the selected package…", () => request<PackageChoice | null>(desk.api, "package_choose"),
      item => { if (item) setChoice(item); });
  }
  function register() {
    if (!choice || !rights.private_training || !rights.basis.trim()) return;
    const { sha256, token, card } = choice;
    setChoice(undefined);
    desk.run("Checking the weights and reference prediction…", async () => {
      const { model: saved } = await request<{ model: Model }>(desk.api, "package_import", {
        sha256, token, rights, confirm: true,
      });
      if (!isId(saved.id) || saved.origin !== "import" || saved.package_sha256 !== sha256 ||
          saved.card.weights_sha256 !== card.weights_sha256)
        throw new Error("The returned model differs from this package. Check the library.");
      return saved;
    }, saved => { setRights(noRights()); setModelId(saved.id); desk.refresh(); });
  }
  function exportModel() {
    if (!model || !exporting || !model.card.rights.export_weights) return;
    setReceipt(""); setExporting(false);
    desk.run("Verifying the package for export…",
      () => request<{ sha256: string } | null>(desk.api, "package_export", { ...identity(model), confirm: true }),
      result => { if (result && isDigest(result.sha256)) setReceipt(result.sha256); });
  }
  return <section className="cs-split">
    <div className="cs-pad cs-scroll">
      <div className="cs-actions">
        {library.models.length > 0 && <label className="cs-grow">Private model
          <select value={modelId} disabled={!!pending} onChange={e => { setChoice(undefined); setModelId(e.currentTarget.value); }}>
            {!model && <option value={modelId}>Choose a model</option>}
            {[...library.models].reverse().map(m => <option value={m.id} key={m.id}>
              {m.card.name}, {when(m.created_at)} ({m.id.slice(0,6)})
            </option>)}
          </select>
        </label>}
        <button disabled={!!pending} onClick={choose}>Import .locicells…</button>
      </div>
      {choice ? <div className="cs-form">
        <h3>Check the source of {choice.card.name}</h3>
        <p>Only import weights you trust. Verify the package digest with its author. A successful integrity check does not establish authorship.</p>
        <Info values={[["Package size", bytes(choice.bytes)],["Package SHA-256", choice.sha256]]} />
        <Permissions value={rights} onChange={setRights} limit={choice.card.rights} />
        <div className="cs-actions"><button onClick={() => setChoice(undefined)}>Cancel</button>
          <button className="cs-primary" disabled={!!pending || !rights.private_training || !rights.basis.trim() || !library.local_inference}
            onClick={register}>Verify and import</button></div>
      </div> : model ? <>
        {active && <ApplyModel key={JSON.stringify([model.id, model.card.weights_sha256,props.source?.id,props.source?.sha256,
          props.selection,props.rgb])} {...props} model={model} />}
        {model.origin === "study" && <HeldOut key={model.id} model={model} desk={desk} active={active} />}
      </> : <Empty title={modelId ? "Reading the selected model…" : "Keep a version here"}>
        <p>Inspect a finished comparison or bring a compatible Loci cell model from another study. Each version has its own weights and settings.</p>
        <button onClick={() => desk.navigate("Compare")}>Open comparisons</button>
      </Empty>}
    </div>
    <aside className="cs-aside cs-pad cs-scroll">
      {!library.local_inference && <><p className="cs-advisory">Model verification and predictions require the local ONNX runtime.</p>
        <button onClick={desk.onSetup}>Open Compute</button></>}
      {(choice || model) && <ModelInfo desk={desk} card={choice?.card ?? model!.card} />}
      {!choice && model && <>
        {model.origin === "worker" && <p>Private worker candidate. Review predictions on your own images before use. This study contains no claim of independent validation.</p>}
        <div className="cs-actions">
          {model.card.config.architecture === "cpsam_neck" ?
            <button disabled={!!pending} onClick={() => onAdapt(ORIGINAL)}>New correction round</button> :
            <button disabled={!!pending} onClick={() => onAdapt(model.id)}>Fine-tune a copy</button>}
          {model.origin === "study" && <button onClick={() => desk.openRun(model.run_id)}>View run</button>}
        </div>
        {model.card.config.architecture === "cpsam_neck" ?
          <p>New rounds restart from the original with your accumulated corrections. Use Runs to resume interrupted training. Private adaptations stay in this study.</p> :
          model.card.rights.export_weights ?
          exporting ? <div className="cs-confirm">
            <p>The file includes the model name, settings, permission basis, weights and a mathematical test. Check that you may export them. It contains no study images.</p>
            <div className="cs-actions"><button onClick={() => setExporting(false)}>Cancel</button>
              <button disabled={!!pending} onClick={exportModel}>Choose destination…</button></div>
          </div> : <button disabled={!!pending || !library.local_inference} onClick={() => setExporting(true)}>Export .locicells…</button> :
          <p>Export was withheld for this model or a parent.</p>}
        {receipt && <div role="status"><Info values={[["Exported SHA-256",receipt]]} /></div>}
      </>}
    </aside>
  </section>;
}

function ModelInfo({ card, desk }: { card: Card; desk: Desk }) {
  const cfg = card.config;
  return <>
    <h3>{card.name}</h3>
    {cfg.architecture === "cpsam_neck" ? <>
      <p>Cellpose-SAM adaptation (experimental)</p>
      <p>Requires the original April 2025 checkpoint from Model Zoo. Loci combines its fixed encoder with this model’s fitted layers for each prediction.</p>
      <OriginalWeights desk={desk} />
    </> : <p>{modelNames[cfg.architecture]} residual U-Net ({card.parent_sha256 ? "fine-tuned" : "trained from scratch"})</p>}
    <ScopeNote teacher={card.teacher_fields} exploratory={card.exploratory} />
    <Info values={[
      ["Training fields", card.train_fields],["Validation fields",card.validation_fields],
      ["Selected epoch",card.epoch],["Diameter", cfg.diameter_px + " px"],
      ["Training scale", cfg.downsample === 1 ? "Native" : "1/" + cfg.downsample + " per axis"],
      ["Foreground cutoff",cfg.foreground_threshold ?? 0.5],["Minimum area",cfg.min_area_px + " px²"],
    ]} />
    <details><summary>Provenance and permissions</summary>
      <Info values={[
        ["Basis",card.rights.basis],["Remote training",card.rights.remote_training ? "Allowed" : "Withheld"],
        ["Export weights",card.rights.export_weights ? "Allowed" : "Withheld"],
        ["Weights SHA-256",card.weights_sha256],["Starting weights",cfg.pretrained?.sha256 ?? card.parent_sha256 ?? "None"],
        ["Data split",card.split_sha256],["Worker plan",card.plan_sha256],["Runtime",card.runtime_sha256],
      ]} />
    </details>
  </>;
}

function ApplyModel({ desk, model, source, selection, rgb, onResult }: Props & { model: Model }) {
  const [whole, setWhole] = useState(false);
  const adaptation = model.card.config.architecture === "cpsam_neck";
  const [limit, setLimit] = useState(2048);
  const [channels, setChannels] = useState<number[]>(!rgb && selection ? [selection.c] : []);
  const [preview, setPreview] = useState<Prediction>();
  const [saved, setSaved] = useState(false);
  const meta = source?.metadata;
  const count = meta?.dimensions?.c ?? meta?.channel_names?.length ?? 1;
  const busy = !!desk.pending;
  if (!source || !selection) return <Empty title="Choose an image in the study">
    <p>Open an image and return to this model to preview a native plane.</p>
  </Empty>;
  if (source.locator_state === "relink-required" || !isDigest(source.sha256))
    return <p className="cs-advisory">Relink the original image before predicting.</p>;
  const full = meta?.dimensions;
  const canExpand = full && full.x > 0 && full.y > 0 && full.x * full.y <= 64 * 1024**2 &&
    Math.max(full.x, full.y) <= 65536 && Math.min(full.x, full.y) >= 8 &&
    (selection.width !== full.x || selection.height !== full.y);
  const { level, t, z, x, y, width, height } = whole && canExpand ?
    { ...selection, x:0, y:0, width:full.x, height:full.y } : selection;
  if (level !== 0 || selection.z_stop != null && selection.z_stop !== z + 1 ||
      width * height > 64 * 1024**2 || Math.max(width,height) > 65536 || Math.min(width,height) < 8)
    return <p className="cs-advisory">Choose one native plane at level zero and a region of 8 to 65,536 pixels per side, up to 64 Mi pixels.</p>;
  const c = rgb ? 0 : selection.c;
  const tileCount = (n: number) => 1 + Math.max(0, Math.ceil((Math.ceil(n / model.card.config.downsample) - 256) / 192));
  const tiles = tileCount(width) * tileCount(height);
  const args = { ...identity(model), source_id: source.id, source_sha256: source.sha256,
    selection: { x, y, width, height, t, z, c, level }, measurement_channels: rgb ? [] : channels,
    working_bytes: limit * 2**20 };
  const valid = Number.isSafeInteger(limit) && limit > 0 && limit <= 8192 && channels.length <= 32;
  function predict() {
    if (!valid || busy) return;
    setPreview(undefined);
    desk.run("Detecting cells on the native image…", async () => {
      const data = await request<Prediction>(desk.api, "predict", { ...args, include_detail:true });
      if (!isDigest(data.preview_sha256) || !isDigest(data.labels_sha256) ||
          !Number.isSafeInteger(data.objects) || data.objects < 0 ||
          data.basis !== (rgb ? "derived-rgb-intensity" : "raw-selected-channel-values-on-result-grid"))
        throw new Error("Check the input plane and its measurement channels before trying again.");
      safeImage(data.image); safeImage(data.overlay);
      return data;
    }, setPreview);
  }
  function save() {
    if (!valid || busy || saved || !desk.library.local_inference) return;
    const key = jobKey("save");
    const binding = preview ? { preview_sha256: preview.preview_sha256 } : { measure_now: true };
    desk.run(preview ? "Verifying the preview…" : "Segmenting and measuring cells…", async () => {
      const data = await request<ResultReply>(desk.api, "save", { ...args, ...binding }, key);
      if (data.result?.source_id !== args.source_id || !isDigest(data.result.revision_hash) || !isId(data.result.id))
        throw new Error("Verify the saved result in this study before continuing.");
      setSaved(true);
      await onResult(data.result);
      return data;
    }, () => setPreview(undefined), key);
  }
  return <>
    <h3>{source.name}</h3>
    {canExpand && <div className="cs-segment" role="group" aria-label="Field extent">
      {["Current region", "Whole plane"].map((label,i) => <button key={label} type="button"
        disabled={busy} aria-pressed={whole === !!i} onClick={() => {
          if (whole !== !!i) { setWhole(!!i); setPreview(undefined); setSaved(false); }
        }}>{label}</button>)}
    </div>}
    <p>{width} × {height} px at X {x}, Y {y}, Z {z + 1}, T {t + 1}, {rgb ? "RGB intensity" : "Channel " + (c + 1)}.
      Check the cell scale and acquisition conditions against this model.</p>
    <fieldset className="cs-form" disabled={busy || !desk.library.local_inference}>
      {rgb ? <p>RGB is converted to a single derived intensity. No individual color is treated as a biological measurement.</p> :
        <details><summary>Raw measurement channels ({channels.length})</summary>
          <p>Choose up to 32 channels, or clear all for morphology only. The detection channel stays fixed.</p>
          <div className="cs-channel-list">{Array.from({ length: count }, (_, index) =>
            <label className="cs-check" key={index}>
              <input type="checkbox" checked={channels.includes(index)} disabled={channels.length >= 32 && !channels.includes(index)}
                onChange={e => { setPreview(undefined); setSaved(false);
                  setChannels(e.target.checked ? [...channels,index].sort((a,b) => a-b) : channels.filter(ch => ch !== index)); }} />
              {index + 1} {meta?.channel_names?.[index]}
            </label>)}</div>
        </details>}
      {adaptation && <p>{tiles.toLocaleString()} {tiles === 1 ? "patch" : "overlapping patches"} on the CPU.
        {tiles > 4 && " For a faster preview, start with a smaller region."}
        {limit < 4096 && <>{" "}<button className="cs-inline" onClick={() => {
          setLimit(4096); setPreview(undefined); setSaved(false);
        }}>Set 4 GiB working limit</button></>}</p>}
      <div className="cs-actions">
        <Numeric label="Working memory limit (MiB)" value={limit} min={1} max={8192}
          change={v => { setLimit(v); setPreview(undefined); setSaved(false); }} />
        <button disabled={!valid || saved} onClick={predict}>Preview cells</button>
        {!preview && <button className="cs-primary" disabled={!valid || saved} onClick={save}>
          {saved ? "Saved in study" : "Segment & measure"}
        </button>}
      </div>
    </fieldset>
    {preview && <>
      <ImageSwitch key={preview.preview_sha256} api={desk.api} detail={preview.detail} title={source.name} layers={[["Image",preview.image],["Prediction",preview.overlay]]} />
      <p>{preview.objects.toLocaleString()} objects, {bytes(preview.estimated_bytes)} estimated working memory.
        Saving repeats the prediction and checks the full-resolution masks and measurements.</p>
      <button className="cs-primary" disabled={busy || saved || !valid || !desk.library.local_inference} onClick={save}>
        {saved ? "Saved in study" : "Save masks and measurements"}
      </button>
    </>}
  </>;
}

function HeldOut({ desk, active, model }: { desk: Desk; active: boolean; model: Model }) {
  const { api } = desk;
  const [test, setTest] = useState<FinalTest>();
  const [failure, setFailure] = useState("");
  const [cycle, reload] = useState(0);
  const evaluating = desk.pending?.key?.startsWith("training-evaluate:");
  useEffect(() => {
    if (!active || evaluating) return;
    let live = true;
    setFailure(""); setTest(undefined);
    request<FinalTest>(api, "holdout", identity(model)).then(data => {
      if (live) setTest(data);
    }).catch(e => { if (live) setFailure(prettyError(e)); });
    return () => { live = false; };
  }, [api, active, model.id, model.card.weights_sha256, evaluating, cycle]);
  function evaluate() {
    if (desk.pending || !desk.library.local_inference || !test ||
        !["ready", "locked"].includes(test.state) || !isDigest(test.choice_sha256)) return;
    const key = jobKey("evaluate");
    desk.run("Evaluating the frozen choice…", () => request(api, "evaluate", {
      ...identity(model), choice_sha256: test.choice_sha256, freeze: true,
    }, key), () => reload(i => i + 1), key);
  }
  if (failure) return <p role="alert">{failure} <button onClick={() => reload(i => i + 1)}>Check final test</button></p>;
  if (!test || test.state === "unavailable") return null;
  if (test.state === "locked_elsewhere") return <p className="cs-advisory">Another model already holds the final test for overlapping data in this study.</p>;
  return <details className="cs-final">
    <summary>Held-out test ({test.state === "complete" ? "results" : test.state === "locked" ? "choice frozen" : "sealed"})</summary>
    <p>{test.fields} reviewed fields in {test.groups} acquisition groups. Baseline {test.baseline && baselines[test.baseline]}. {test.note}</p>
    {test.evaluation ? <>
      <p>Evaluated {when(test.evaluation.evaluated_at)} ({test.evaluation.digest.slice(0,12)})</p>
      <ScoreReview desk={desk} rows={test.evaluation.rows} baseline={baselines[test.baseline!]} />
    </> : <>
      {test.state === "ready" && <p className="cs-advisory">
        This locks the model and settings for these test fields, even if the run stops.
      </p>}
      <button disabled={!!desk.pending || !desk.library.local_inference ||
        !["ready", "locked"].includes(test.state) || !isDigest(test.choice_sha256)} onClick={evaluate}>
        {test.state === "locked" ? "Retry frozen evaluation" : "Freeze choice and evaluate"}
      </button>
    </>}
  </details>;
}
