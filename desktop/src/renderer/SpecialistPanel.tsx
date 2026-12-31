import { useEffect, useRef, useState } from "react";
import { MODEL_LIBRARY_ENTRIES } from "../shared/model-library";
import type { ResearchDesktopApi, ResearchSelection, ResearchSource } from "../shared/research-contracts";
import {
  specialistAcceptsType, fitRegion, rgbRegionIssue, nativeSpacingUm, nativeXYSpacing, isRGBMap, isSpecialist, regionIssue, specialist, specialistSourceIssue, specialistStatus, specimenChannel,
  type SpecialistId, type SpecialistRequest, type SpecialistStatus,
} from "../shared/specialists";
import { useZooSetupChange } from "./model-zoo/setup-change";
import { ZooSetup, type ZooTransfer } from "./model-zoo/ZooSetup";

const entries = MODEL_LIBRARY_ENTRIES.filter(e => e.workbenchRoute.kind === "specialist");
const areas = [
  ["Cell Painting", "painting"], ["Multiplex markers", "marker"], ["H&E nuclei", "histology"], ["Picrosirius red", "collagen"], ["Roots in soil", "roots"], ["Enteric neurons", "enteric"], ["Tagged structures", "subcell"],
  ["Phase contrast", "phase"], ["Scratch assays", "scratch"], ["Peripheral nerve", "myelin"], ["Signal separation", "scsplit"], ["Axons", "trailmap"], ["Gels", "gel"], ["Microscopy", "biapy"], ["Neurons", "dendrites"], ["Mitochondria", "mitofluo"], ["Plant and embryo", "tissue"], ["Cochlea", "cochlea"], ["Electron microscopy", "em"], ["Plant cell walls", "mgx"], ["Gaussian noise", "dncnn"], ["Noise2Void", "restore"], ["NAFNet denoising", "nafnet"],
] as const;
const explain = (e: unknown) => e instanceof Error ? e.message : "Could not run this model.";

export function SpecialistSetup({ id, api, transfer, busy, children }: {
  id: SpecialistId;
  api: ResearchDesktopApi;
  transfer: ZooTransfer;
  busy: boolean;
  children: React.ReactNode;
}) {
  const [setup, setSetup] = useState<SpecialistStatus>();
  const [attempt, refresh] = useState(0);
  const [error, setError] = useState("");
  useZooSetupChange(id, transfer.busy, () => refresh(v => v + 1));
  useEffect(() => {
    let current = true;
    setSetup(undefined);
    setError("");
    if (!api.specialistStatus) { setError("This version of Loci lacks the model runner."); return; }
    void api.specialistStatus(id).then(value => {
      if (current) setSetup(specialistStatus(id, value));
    }).catch(e => { if (current) setError(explain(e)); });
    return () => { current = false; };
  }, [api, id, attempt]);
  if (error) return <><p role="alert">{error}</p><button type="button" onClick={() => refresh(v => v + 1)}>Check again</button></>;
  if (setup?.model_id !== id) return <small role="status">Checking model…</small>;
  if (!setup.ready) return <ZooSetup key={id} control={transfer} api={api} id={id}
    entry={MODEL_LIBRARY_ENTRIES.find(entry => entry.id === id)!} blocked={busy}/>;
  return <>{children}</>;
}

interface Props {
  profilePanel?: React.ReactNode;
  id: SpecialistId | undefined;
  api: ResearchDesktopApi;
  transfer: ZooTransfer;
  source: ResearchSource;
  selection: ResearchSelection;
  projection: "plane" | "max" | "mean";
  busy: boolean;
  drawing: boolean;
  onModel: (id: SpecialistId) => void;
  onDetails: () => void;
  onRegion: (region: ResearchSelection) => void;
  onDraw: () => void;
  onRun: (request: SpecialistRequest, key: string) => Promise<void>;
  onCancel: (key: string) => Promise<boolean>;
}

function GridSpacing({ source, reference }: { source: ResearchSource; reference: number[] }) {
  if (!reference.length) return null;
  const axes = reference.length === 3 ? "ZYX" : "YX";
  const actual = nativeSpacingUm(source, axes);
  const display = (steps: number[]) => steps.map(v => Number(v.toPrecision(4))).join(" × ");
  return <dl className="specialist-grid" aria-label={"Spacing in " + axes + " order"}>
    <div><dt>Image ({axes})</dt><dd>{actual ? display(actual) + " µm" : "No regular calibration"}</dd></div>
    <div><dt>Model reference</dt><dd>{display(reference)} µm</dd></div>
  </dl>;
}

function ModelChooser({ id, disabled, onModel }: Pick<Props, "id" | "onModel"> & { disabled: boolean }) {
  return (
    <label>Model
      <select value={id ?? ""} disabled={disabled} onChange={event => {
        const key = event.target.value;
        if (isSpecialist(key)) onModel(key);
      }}>
        {!id && <option value="" disabled>Choose a model…</option>}
        {areas.map(([label, family]) => <optgroup label={label} key={family}>
          {entries.filter(e => isSpecialist(e.id) && specialist(e.id).family === family)
            .map(e => <option value={e.id} key={e.id}>{e.title}</option>)}
        </optgroup>)}
      </select>
    </label>
  );
}

export function SpecialistPanel(props: Props) {
  if (props.id === "nimbus-v1" || props.id === "deepprofiler-cell-painting-v1") {
    const { id, busy, transfer, api } = props;
    const issue = props.projection !== "plane" ? "Choose a single plane to compare cells." :
      specialistSourceIssue(specialist(id), props.source, props.selection);
    return <section className="research-panel specialist-panel" aria-label="Image models">
      <ModelChooser id={id} disabled={busy || transfer.busy} onModel={props.onModel} />
      <SpecialistSetup {...{ id, busy, api, transfer }}>
        {issue ? <p>{issue}</p> : props.profilePanel}
      </SpecialistSetup>
      <div className="research-actions"><button type="button" onClick={props.onDetails}>Model details</button></div>
    </section>;
  }
  if (props.id) return <SelectedModel key={props.id} {...props} id={props.id} />;
  return <section className="research-panel specialist-panel" aria-label="Image models">
    <ModelChooser id={undefined} disabled={props.busy || props.transfer.busy} onModel={props.onModel} />
    <div className="research-actions">
      <button type="button" onClick={props.onDetails}>Browse Model Zoo…</button>
    </div>
  </section>;
}

/** The workbench owns the region. A suggestion never silently changes what gets measured. */
function SelectedModel({ id, api, source, transfer, selection: s, projection, busy, drawing, onModel,
  onDetails, onRegion, onDraw, onRun, onCancel }: Props & { id: SpecialistId }) {
  const [invert, setInvert] = useState(false);
  const [declared, setDeclared] = useState("");
  const [error, setError] = useState("");
  const [active, setActive] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const lock = useRef(false);
  const model = specialist(id);
  const histology = model.family === "histology";
  const rgb = histology || isRGBMap(model);
  const fullField = ["scratch", "roots", "phase"].includes(model.family);
  const channel = specimenChannel(id);
  const declarationKey = (index: number) => JSON.stringify([
    id, source.id, source.sha256, source.metadata.selected_series, s.t, s.z, s.z_stop, index,
  ]);
  const needsDeclaration = (rgb || !!channel) && declared !== declarationKey(s.c);
  const spacing = rgb && nativeXYSpacing(source);
  const preparation = histology ? "hematoxylin-eosin" : channel?.value;
  const profile = entries.find(e => e.id === id)!;
  const sourceIssue = rgb && projection !== "plane" ? "Switch to a single RGB plane." :
    !model.kind.endsWith("-3d") && model.family !== "enteric" && projection !== "plane" ? "Choose a single plane instead of a projection." :
    model.family === "enteric" && projection !== "plane" ? "Choose a single Hu plane instead of a projection." :
    specialistSourceIssue(model, source, s);
  const volume = model.fixed_shape.length === 3;
  const { x, y, width, height, c, t, z, level } = s;
  const region = { x, y, width, height, c, t, z, level, ...(volume ? { z_stop: s.z_stop } : {}) };
  const fit = !sourceIssue && level === 0 ? fitRegion(model, source, s) : null;
  const issue = sourceIssue ?? (level === 0 ? regionIssue(model, region) : "Switch to the original image resolution.") ??
    (rgb ? rgbRegionIssue(model, source, region) : null);
  const disabled = busy || Boolean(active) || transfer.busy;
  const name = source.metadata.channel_names?.[c];
  const dims = source.metadata.levels?.[0]?.dimensions;
  const count = volume && region.z_stop != null ? region.z_stop - z : 1;
  const scope = JSON.stringify(region);
  useEffect(() => { setError(""); }, [scope, id, invert]);

  async function run() {
    if (lock.current || issue || disabled || drawing || needsDeclaration) return;
    lock.current = true;
    if (transfer.transfer?.id === id && transfer.transfer.state === "done") transfer.dismiss();
    const key = "specialist-run:" + crypto.randomUUID();
    setActive(key);
    setError("");
    try {
      await onRun({ source_id: source.id, source_sha256: source.sha256, series: source.metadata.selected_series!,
        model_id: id, selection: region, invert: model.family === "gel" && invert,
        ...(histology ? { declared_stain: "hematoxylin-eosin" as const } : {}),
        ...(channel ? { declared_specimen: channel.value } : {}) }, key);
    } catch (e) { setError(explain(e)); }
    finally { setActive(null); setCancelling(false); lock.current = false; }
  }

  async function cancel() {
    if (!active || cancelling) return;
    setCancelling(true);
    try {
      if (!await onCancel(active)) setCancelling(false);
    } catch (e) { setError(explain(e)); setCancelling(false); }
  }
  return <section className="research-panel specialist-panel" aria-label="Image models">
    <ModelChooser id={id} disabled={disabled} onModel={onModel} />
    <p>{profile.cardSummary}</p>
    {!rgb && channel && dims && source.source_kind === "native" && source.metadata.sample_semantics === "none" &&
      <label>{channel.label}
        <select value={needsDeclaration ? "" : String(c)} disabled={disabled || drawing}
          onChange={event => {
            const value = event.target.value;
            if (!value) { setDeclared(""); return; }
            const index = Number(value);
            if (index !== c) onRegion({ ...s, c: index });
            setDeclared(declarationKey(index));
          }}>
          <option value="">Choose channel…</option>
          {source.metadata.channel_dtypes?.map((type, index) =>
            <option key={index} value={index} disabled={!specialistAcceptsType(model, type)}>
              {index + 1}. {source.metadata.channel_names?.[index] || "Channel " + (index + 1)}
            </option>)}
        </select>
      </label>}
    {sourceIssue ? <p role="status">{sourceIssue}</p> : <>
      <div className="specialist-field">
        <span>{rgb ? "Original RGB" : name || "Channel " + (c + 1)}{(dims?.t ?? 0) > 1 ? ", frame " + (t + 1) : ""}</span>
        <span>{width} × {height} px{volume && count > 1 ? ", Z " + (z + 1) + "–" + (z + count) :
          (dims?.z ?? 0) > 1 ? ", Z " + (z + 1) : ""}</span>
      </div>
      {rgb && preparation && <>
        {spacing && <small>At X {x}, Y {y}. Pixel size (X × Y) {spacing[1].toPrecision(6)} × {spacing[0].toPrecision(6)} µm.
          {source.metadata.sample_semantics === "RGBA" && " Alpha must be fully opaque."}</small>}
        <label>Preparation from acquisition records
          <select value={needsDeclaration ? "" : preparation} disabled={disabled || drawing}
            onChange={event => setDeclared(event.target.value === preparation ? declarationKey(c) : "")}>
            <option value="">Choose preparation…</option>
            <option value={preparation}>{histology ? "Hematoxylin & eosin (H&E)" : channel?.label}</option>
          </select>
        </label>
        <small>{histology ? "Experimental. Review candidate outlines on the original RGB field. Changing the region can change the count." :
          model.family === "roots" ? "Check fine roots and soil texture against Original RGB." :
          "Shows tile scores before slide masking. A collagen area fraction requires the full slide."}</small>
      </>}
      {model.family === "myelin" && <small>Thin or split sheaths can look like extra axons. Compare both scores with the source.</small>}
      {model.family === "scsplit" && <small>Signals can leak between estimates. Measure intensity and colocalization on acquired channels.</small>}
      {model.family === "nafnet" && <small>Changing the region changes the estimate. Measure intensities on the original channel.</small>}
      {model.family === "gel" && <label>Band contrast
        <select value={invert ? "dark" : "bright"} disabled={disabled} onChange={e => setInvert(e.target.value === "dark")}>
          <option value="bright">Bright bands on dark</option>
          <option value="dark">Dark bands on light</option>
        </select>
      </label>}
      <GridSpacing source={source} reference={model.spacing_um} />
      {issue && <p role="status">{issue}</p>}
    </>}
    <div className="research-actions">
      {fit && issue && <button type="button" disabled={disabled || drawing} onClick={() => onRegion(fit)}>
        {fullField ? "Use full field" : "Fit region"}</button>}
      {fit && (drawing || !fullField) && <button type="button" disabled={disabled && !drawing} onClick={onDraw}>{drawing ? "Cancel drawing" : "Draw region"}</button>}
      <button type="button" disabled={Boolean(active)} onClick={onDetails}>Model details</button>
    </div>
    <SpecialistSetup api={api} id={id} busy={busy} transfer={transfer}>
      <div className="research-actions">
        <button type="button" className="research-primary" disabled={Boolean(issue) || needsDeclaration || disabled || drawing}
          onClick={() => void run()}>{active ? "Running…" : profile.workbenchRoute.actionLabel}</button>
        {active && <button type="button" disabled={cancelling} onClick={() => void cancel()}>
          {cancelling ? "Cancelling…" : "Cancel"}</button>}
      </div>
    </SpecialistSetup>
    {error && <p role="alert">{error}</p>}
  </section>;
}
