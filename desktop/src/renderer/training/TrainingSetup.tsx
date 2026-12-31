import { useWindowsCudaSetup } from "../use-windows-cuda-setup";
import { OriginalWeights } from "./OriginalWeights";
import { useMemo, useState } from "react";
import { type Config, type Desk, type Plan, type Spec, bytes, id, isDigest, jobKey, knownOriginal, launch, modelNames, ORIGINAL, originalProfile, request, sameSettings, when } from "./contracts";
import { Empty, Info, Numeric } from "./Common";
import { TrainingAdvice } from "./TrainingAdvice";

export function PlanDetails({ plan }: { plan: Plan }) {
  const { estimate: est, target, spec } = plan;
  const c = spec.config;
  return <>
    <h4>{target?.alias ?? "This computer"} ({c.device === "cpu" ? "CPU" : "CUDA"})</h4>
    <Info values={[
      ["Network", modelNames[c.architecture]],
      ["Examples per epoch", est.samples_per_epoch.toLocaleString()],
      ["Maximum updates", est.max_steps.toLocaleString()],
      ["Cell diameter", c.diameter_px + " px"],
      ["Detection", "Cutoff " + (c.foreground_threshold ?? 0.5) + ", " + c.min_area_px + " px² minimum"],
      ["Estimated working memory", bytes(est.peak_estimate_bytes)],
      ["Local disk budget", bytes(est.disk_upper_bytes)],
    ]} />
    {c.pretrained && <p>Private research. The original Cellpose-SAM encoder stays fixed. Only the neck and output layer change. Recovery uses this run’s checkpoint.</p>}
    {target && <><Info values={[
      ["Maximum upload", bytes(est.transfer_upper_bytes)],
      ["Target disk budget", bytes(est.target_disk_upper_bytes)],
      ["Scheduler",target.scheduler.toUpperCase()],
      ["Allocation", `${target.resources.cpus} CPU, ${target.resources.gpus} GPU, ${bytes(target.resources.memory_mb * 1024**2)}`],
      ["Time limit", target.resources.wall_minutes + " min"],
    ]} />
      <p>Loci sends the prepared training and validation grids, masks, settings{plan.base_sha256 ? " and parent weights" : ""} to {target.alias}.
        {c.pretrained && " The original checkpoint must already be on that computer."} Verify the returned weights locally. Remote files remain until you remove them.</p></>}
    <p>Model memory is an estimate. Allow extra space for the runtime, image decoding and other apps.</p>
    <details><summary>Reproducibility and permissions</summary>
      <Info values={[
        ["Trainable parameters",est.parameters.toLocaleString()],["Sampler", c.augment ? "Cell and background, rotations and reflections" : "Cell and background, no augmentation"],
        ["Optimizer", "AdamW (float32)"],["Seed",c.seed], ["Working limit",bytes(c.working_bytes)],
        ["Export weights",plan.rights.export_weights ? "Allowed" : "Withheld"],["Permission basis",plan.rights.basis],
        ["Data split",plan.split_sha256],["Starting weights",c.pretrained?.sha256 ?? plan.base_sha256 ?? "Random initialization"],["Plan",plan.authorization_sha256],
      ]} />
      {plan.warnings.map(text => <p key={text}>{text}</p>)}
    </details>
  </>;
}

function withModel(config: Config, defaults: Config, parent?: Config, adapt = false): Config {
  // Derive only model-specific settings. Never inherit a different computer's
  // device, training budget or remote allocation from a model card.
  const source = parent ?? defaults;
  if (adapt) return { ...config, architecture: "cpsam_neck", pretrained: originalProfile, patch_size: 256,
    learning_rate: 0.00005 };
  const next = { ...config, architecture: source.architecture, downsample: source.downsample,
    diameter_px: source.diameter_px, min_area_px: source.min_area_px, patch_size: source.patch_size,
    learning_rate: parent ? 0.0001 : defaults.learning_rate };
  delete next.pretrained;
  if (source.foreground_threshold === undefined) delete next.foreground_threshold;
  else next.foreground_threshold = source.foreground_threshold;
  return next;
}

export function TrainingSetup({ desk, datasetId, setDataset, baseId, setBase }: {
  desk: Desk; datasetId: string; setDataset: (value: string) => void; baseId: string; setBase: (value: string) => void;
}) {
  const { library, api } = desk;
  const [target, setTarget] = useState("");
  const [config, setConfig] = useState<Config>(library.defaults);
  const [parent, setParent] = useState("");
  const [review, setReview] = useState<{ data: Plan; identity: string }>();
  const [consent, setConsent] = useState(false);
  const dataset = library.datasets.find(item => item.id === datasetId);
  const adapt = baseId === ORIGINAL;
  const supported = knownOriginal(library.pretrained);
  const base = library.models.find(item => item.id === baseId && item.card.config.architecture !== "cpsam_neck");
  const parentKey = baseId + (adapt ? supported ? originalProfile.sha256 : "unavailable" : base?.card.weights_sha256 ?? "");
  // Selecting a parent in My models and in this form takes the same path.
  // Reconcile before committing controls or exposing a stale approval.
  if (parent !== parentKey) {
    setParent(parentKey);
    setConfig(withModel(config, library.defaults, base?.card.config, adapt));
    setReview(undefined);
    setConsent(false);
  }
  const profile = desk.profiles.find(item => item.alias === target);
  const actual = useMemo<Config>(() => ({
    ...config, architecture: base?.card.config.architecture ?? config.architecture,
    device: profile ? profile.resources.gpus ? "cuda" : "cpu" : config.device,
  }), [profile, config, base]);
  const cuda = useWindowsCudaSetup(api, !target && actual.device === "cuda", !!desk.pending);
  const spec: Spec | undefined = dataset && {
    dataset_id: datasetId, dataset_sha256: dataset.digest, base_model_id: base?.id ?? null,
    target: target || null, config: actual,
  };
  const identity = JSON.stringify([spec, parentKey, profile?.revision, profile?.app_target, profile?.runtime_ready, base?.card.weights_sha256]);
  const plan = review?.identity === identity ? review.data : null;
  const needsConsent = !!plan?.target || adapt;
  if (!library.datasets.length) return <Empty title="Choose training examples">
    <p>Freeze an example set to keep the exact image grids, label revisions, permissions and acquisition groups together.</p>
    <button className="cs-primary" onClick={() => desk.navigate("Examples")}>Choose examples</button>
  </Empty>;
  function update(change: Partial<Config>) { setConfig(c => ({ ...c, ...change })); setReview(undefined); setConsent(false); }
  function numeric(key: keyof Config, label: string, min: number, max: number, step: number | "any" = 1) {
    return <Numeric key={key} label={label} value={config[key] as number} min={min} max={max} step={step}
      change={value => update({ [key]: value })} />;
  }
  function checkPlan() {
    if (cuda.blocked || !spec) return;
    setReview(undefined); setConsent(false);
    desk.run("Checking the training plan…", async () => {
      if (profile?.app_target) {
        if (!api.computeTargets) throw new Error("Open Compute to use this saved target in the current study.");
        await api.computeTargets("use", profile.app_target);
      }
      const data = await request<Plan>(api, "plan", spec);
      if (data.spec?.dataset_id !== spec.dataset_id || data.spec?.dataset_sha256 !== spec.dataset_sha256 ||
          data.spec?.base_model_id !== spec.base_model_id || data.spec?.target !== spec.target ||
          (data.target?.alias ?? null) !== spec.target || !isDigest(data.authorization_sha256) ||
          !sameSettings(spec.config, data.spec.config) || (adapt && data.rights.export_weights !== false) ||
          data.base_sha256 !== (base?.card.weights_sha256 ?? null))
        throw new Error("Training settings changed. Review the plan again.");
      return data;
    }, data => setReview({ data, identity }));
  }
  function submit() {
    if (cuda.blocked || (needsConsent && !consent) || !plan || desk.pending) return;
    const runId = id();
    const key = jobKey("start");
    setConsent(false);
    desk.run(plan.target ? "Preparing the approved transfer…" : "Training cell model…",
      () => request<{ run_id: string }>(api, "start", launch(plan, runId), key),
      result => {
        if (result.run_id !== runId) throw new Error("Check the run list for the intended model.");
        desk.refresh();
      }, key);
    desk.openRun(runId);
  }
  const reason = !dataset ? "Choose a frozen set." :
    adapt && !supported ? "This worker cannot verify the original Cellpose-SAM profile. Check the worker version." :
    baseId && !adapt && !base ? "The selected parent is unavailable." :
    target && !profile ? "Choose an available compute target." :
    profile && (!dataset.rights.remote_training || (base && !base.card.rights.remote_training)) ?
      "The data or parent model only permits local training." :
    profile && !profile.runtime_ready ? "Check this worker in Compute before training." :
    profile && profile.resources.gpus > 1 ? "Choose a target with a single GPU for this trainer." :
    !profile && !library.local_training ? "Enable the optional Torch worker in Capabilities, then restart Loci. A remote target can also train this model." : "";
  return <section className="cs-split">
    <div className="cs-scroll cs-pad">
      <div className="cs-between"><h3>Training plan</h3>
        <button className="cs-inline" onClick={() => desk.navigate("Examples")}>Build another set</button></div>
      <fieldset className="cs-form" disabled={!!desk.pending}>
        <label>Frozen example set<select value={datasetId} onChange={e => { setDataset(e.currentTarget.value); update({}); }}>
          {!dataset && <option value="">Choose a set</option>}
          {[...library.datasets].reverse().map(d => <option value={d.id} key={d.id}>{d.name} ({when(d.created_at)})</option>)}
        </select></label>
        {dataset && <p>{dataset.counts.train} training, {dataset.counts.validation} validation, {dataset.counts.test} sealed test fields.
          {dataset.exploratory && " Exploratory set."}</p>}
        <div className="cs-pair">
          <label>Starting weights<select value={baseId} onChange={e => setBase(e.currentTarget.value)}>
            <option value="">Train from scratch</option>
            {(supported || adapt) && <option value={ORIGINAL}>Adapt Cellpose-SAM (experimental)</option>}
            {library.models.filter(m => m.card.config.architecture !== "cpsam_neck").map(m => <option key={m.id} value={m.id}>Fine-tune {m.card.name} ({m.card.weights_sha256.slice(0, 8)})</option>)}
          </select></label>
          {adapt ? <div className="cs-frozen-model"><span>Trainable layers</span><strong>Neck and output (919k)</strong></div> :
          <label>Residual U-Net<select value={actual.architecture} disabled={!!base}
            onChange={e => update({ architecture: e.target.value as Config["architecture"] })}>
            <option value="compact">Compact (165k parameters)</option><option value="large">Large (5.94M parameters)</option>
          </select></label>}
        </div>
        {adapt ? <section className="cs-adapter-note" aria-label="Cellpose-SAM requirements">
          <p>Start each round from the original checkpoint with all your corrected fields. Loci keeps 24 encoder blocks fixed and trains its own cell readout.</p>
          <p>Private research only. Export is disabled. Predictions use Loci’s instance decoder, so they can differ from standard Cellpose.</p>
          <OriginalWeights desk={desk} />
          <details><summary>Required weights ({bytes(originalProfile.bytes)})</summary>
            <p>In Model Zoo, install the original Cellpose-SAM checkpoint (April 2025) for local training and predictions. Version 2 uses different weights.</p>
            {profile && <p>On {profile.alias}, place the same verified original at <code>~/.cellpose/models/cpsam</code>. Loci checks it before sending images.</p>}
            <Info values={[["Original SHA-256", originalProfile.sha256]]} />
          </details>
        </section> : <p>{base ? "Fine-tune every layer in a copy. Cell scale, patch size and detection settings start from this model." :
          "Train all layers from random weights. Only compatible Loci cell models can supply starting weights."}
          {" "}<button className="cs-inline" onClick={() => desk.navigate("My models")}>Import a model</button></p>}
        <div className="cs-pair">
          <label>Compute target<select value={target} onChange={e => { setTarget(e.target.value); update({}); }}>
            <option value="">This computer</option>
            {target && !profile && <option value={target}>Unavailable target</option>}
            {desk.profiles.map(p => <option key={p.alias} value={p.alias}>{p.alias} ({p.resources.gpus ? p.resources.gpus+" GPU" : "CPU"})</option>)}
          </select></label>
          <label>Device<select value={actual.device} disabled={!!profile}
            onChange={e => update({ device: e.target.value as Config["device"] })}>
            <option value="cpu">CPU</option><option value="cuda">NVIDIA CUDA</option>
          </select></label>
        </div>
        <p>{profile ? "The worker needs Loci training support and Torch 2.13.0. Loci checks before uploading images." :
          "CPU works without a dedicated GPU. CUDA needs a compatible NVIDIA installation."}{" "}
          <button className="cs-inline" onClick={desk.onSetup}>Compute settings</button></p>
        {cuda.setup}
        <h4>Cell scale and sampling</h4>
        <div className="cs-pair">
          {numeric("diameter_px","Typical diameter (px)",6,1024)}
          {numeric("min_area_px","Minimum area (px²)",1,1e6)}
          <label>Training resolution<select value={config.downsample} onChange={e => update({ downsample: Number(e.target.value) })}>
            <option value={1}>Native</option><option value={2}>Half per axis</option><option value={4}>Quarter per axis</option>
          </select></label>
          {numeric("epochs","Maximum epochs",1,1000)}
        </div>
        <p>{Number.isFinite(config.diameter_px) && (config.diameter_px / config.downsample).toLocaleString()} pixels across a typical cell during training. Loci measures the original image grid.</p>
        <details><summary>Sampling and optimization</summary>
          <div className="cs-pair">
            <label>Patch side (px)<select disabled={adapt} value={config.patch_size} onChange={e => update({ patch_size: Number(e.target.value) })}>
              {[64,128,256,512].map(n => <option key={n}>{n}</option>)}</select></label>
            {numeric("patches_per_field","Patches per field",1,512)}
            {numeric("batch_size","Patches per batch",1,64)}
            {numeric("learning_rate","Learning rate",1e-7,0.1,"any")}
            {numeric("seed","Random seed",0,2147483647)}
            {numeric("patience","Epochs without improvement",0,1000)}
          </div>
          <label className="cs-check"><input type="checkbox" checked={config.augment} onChange={e => update({ augment: e.target.checked })} />
            Rotate and reflect images with labels</label>
          <p>Zero patience disables early stopping. Validation selects the lowest loss. With no validation, the last epoch is used.</p>
          <button onClick={() => { setConfig(withModel(library.defaults, library.defaults, base?.card.config, adapt)); setReview(undefined); setConsent(false); }}>Reset settings</button>
        </details>
      </fieldset>
    </div>
    <aside className="cs-aside cs-scroll cs-pad">
      <h3>{target ? "Resources and transfer" : "Resources"}</h3>
      <Numeric label="Working memory limit (MiB)" value={config.working_bytes / 2**20} min={64} max={524288}
        change={n => update({ working_bytes: n * 2**20 })} />
      {adapt && <p>256 px patches. GPU recommended for larger sets. CPU inference runs one patch at a time.
        {config.working_bytes < 4 * 2**30 && <>{" "}<button className="cs-inline" disabled={!!desk.pending}
          onClick={() => update({ working_bytes: 4 * 2**30 })}>Set 4 GiB working limit</button></>}</p>}
      {reason && <p className="cs-advisory">{reason}</p>}
      {!plan && <><p>Estimate the budget and check permissions. {profile?.app_target && "This also connects the saved target to this study. "}No training or upload starts here.</p>
        <button className="cs-primary" disabled={cuda.blocked || !!desk.pending || !!reason} onClick={checkPlan}>Review plan</button></>}
      {plan && <><PlanDetails plan={plan} />
        {needsConsent && <label className="cs-check"><input type="checkbox" checked={consent} onChange={e => setConsent(e.target.checked)} />
          <span>{adapt && "Use the original Cellpose-SAM weights for private research. "}{plan.target ? `I approve sending these inputs to ${plan.target.alias}, running the job and retrieving its model.` :
            "I approve training this model within the reviewed budget."}</span></label>}
        <button className="cs-primary" data-testid="training-start" disabled={cuda.blocked || (needsConsent && !consent) || !!reason || !!desk.pending} onClick={submit}>
          {plan.target ? "Send and train" : adapt ? "Start adaptation" : base ? "Start fine-tuning" : "Start training"}
        </button></>}
      <TrainingAdvice desk={desk} plan={plan} copy={update} clearApproval={() => setConsent(false)} />
    </aside>
  </section>;
}
