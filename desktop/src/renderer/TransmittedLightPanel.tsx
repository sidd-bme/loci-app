import { useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { memorySize } from "../shared/recipe-resources";
import type { ResearchRecipe } from "../shared/research-contracts";
import type { ResearchAdaptivePanel } from "./ResearchAdaptivePanel";
import { SegmentationAllowanceControl } from "./SegmentationAllowanceControl";
import { SegmentationInputControl } from "./SegmentationInputControl";
import { planeAvailable, selectionKey } from "./source-selection";
import { TransmittedLightDialog } from "./TransmittedLightDialog";
import {
  automaticCenters, checkedPreview, checkedResult, diameterScale, objectCount,
  type CellPreview, type Preview, type SeedEdit,
} from "./TransmittedLightPreview";
import { useNumericValidity, ValidatedNumberInput } from "./ValidatedNumberInput";
import "./TransmittedLightPanel.css";

type AdaptiveProps = ComponentProps<typeof ResearchAdaptivePanel>;
type Props = Omit<AdaptiveProps, "onBatchConfiguration"> & Required<Pick<AdaptiveProps, "workingBytes" | "onWorkingBytesChange">> & {
  onVerifiedRecipe?: (recipe: ResearchRecipe | null) => void;
  onOpenAgent?: () => void;
};
type Action = "preview" | "compare" | "save";

export function TransmittedLightPanel(props: Props) {
  const { source, selection, inputUnavailable } = props;
  const unavailable = Boolean(inputUnavailable || source.locator_state === "relink-required");
  const scale = selection.level === 0 ? diameterScale(source) : null;
  // Remount even on A → B → A. Neither a pending response nor a seed belongs to the new plane.
  const scope = JSON.stringify([source.id, source.sha256, source.metadata.selected_series,
    source.metadata.sample_semantics, selectionKey(selection), scale, unavailable]);
  return <PlanePanel key={scope} {...props} inputUnavailable={unavailable} scale={scale} />;
}

function PlanePanel({ api, source, selection, busy, onBusy, onError, onResult, workingBytes, onWorkingBytesChange,
  channelNames, onSegmentationChannel, inputUnavailable, scale, onVerifiedRecipe, onOpenAgent }: Props & { scale: ReturnType<typeof diameterScale> }) {
  const [modality, setModality] = useState("");
  const [polarity, setPolarity] = useState("");
  const [diameter, setDiameter] = useState(36);
  const [physical, setPhysical] = useState(false);
  const [sensitivity, setSensitivity] = useState(0);
  const [excludeBorder, setExcludeBorder] = useState(false);
  const [edits, setEdits] = useState<SeedEdit[]>([]);
  const [preview, setPreview] = useState<(CellPreview & { recipe: ResearchRecipe }) | null>(null);
  const [baseline, setBaseline] = useState<(Preview & { workingBytes: number }) | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<Action | null>(null);
  const running = useRef(false);
  const revision = useRef(0);
  const opener = useRef<HTMLButtonElement>(null);
  const numbers = useNumericValidity();
  const rgb = ["RGB", "RGBA"].includes(source.metadata.sample_semantics ?? "");
  const locked = busy || !!pending || !!inputUnavailable;
  const unit = physical && scale ? scale : { unit: "px", spacing: 1 };
  const label = `Expected diameter (${unit.unit})`;
  const scopeValid = planeAvailable(source, selection);
  // Keep in sync with the level-zero recipe preflight. The worker also
  // accounts for RGB conversion or the one raw measurement channel.
  const requiredBytes = selection.width * selection.height * (176 + (rgb ? 32 : 8));
  const budgetValid = Number.isSafeInteger(workingBytes) && workingBytes >= Math.max(1024, requiredBytes) && workingBytes <= 8 * 1024 ** 3;
  const ready = !locked && scopeValid && numbers.valid && budgetValid &&
    (modality === "brightfield" || modality === "phase_contrast") && (polarity === "dark" || polarity === "bright");
  const current = !!preview && scopeValid && numbers.valid && preview.diameter === diameter && preview.workingBytes === workingBytes &&
    JSON.stringify(preview.edits) === JSON.stringify(edits);
  const unverified = !current && (edits.length > 0 || !!preview?.edits.length);

  useLayoutEffect(() => () => { revision.current++; }, [api, workingBytes, modality, polarity, diameter, sensitivity, excludeBorder, edits, scopeValid]);

  // Preserve only the verified request across tab changes. Pixel arrays and
  // unfinished edits belong to this inspector and never become an agent grant.
  useLayoutEffect(() => {
    onVerifiedRecipe?.(current && preview ? preview.recipe : null);
  }, [current, preview, onVerifiedRecipe]);

  function reset() {
    setPreview(null); setBaseline(null); setEdits([]); setError(""); setOpen(false);
  }

  async function execute(action: Action) {
    const compare = action === "compare";
    if (running.current || !ready || (compare && !current) || (action === "save" && unverified)) return;
    const token = revision.current;
    const points = (kind: SeedEdit["action"]) => edits.filter(edit => edit.action === kind).map(edit => edit.point);
    const segmentation = compare ? { method: "components", threshold: "otsu", polarity, exclude_border: excludeBorder } : {
      method: "transmitted_light", modality, polarity, diameter_px: diameter, sensitivity, exclude_border: excludeBorder,
      add_seeds: points("add"), remove_seeds: points("remove"),
    };
    const recipe: ResearchRecipe = {
      steps: [], gates: [], measurement_channels: rgb ? [] : [selection.c], ...(rgb ? { input_transform: "rgb_intensity" } : {}),
      working_bytes: workingBytes, segmentation,
    };
    const request = { source_id: source.id, selection, ...(compare ? { include_overlay: true } : {}), recipe };
    running.current = true;
    setPending(action); setError("");
    onBusy(compare ? "Comparing Otsu" : action === "save" ? "Saving segmentation" : "Previewing transmitted light");
    try {
      const reply = await api.execute(action === "save" ? "run_recipe" : "preview_recipe", request);
      if (revision.current !== token) return;
      if (action === "save") {
        await onResult(checkedResult(reply, source, selection));
      } else {
        const view = checkedPreview(reply, source, selection);
        if (compare) setBaseline({ ...view, workingBytes });
        else {
          setPreview({ ...view, recipe, automatic: automaticCenters(reply, selection, edits), diameter, edits, workingBytes });
          if (!open) setOpen(true);
        }
      }
    } catch (cause) {
      if (revision.current !== token) return;
      const reason = cause instanceof Error ? cause.message : "Could not process this plane.";
      const message = reason.includes("Preview exceeds the shared display cache limit")
        ? "This preview is too large. Select a smaller native crop and preview again." : reason;
      if (open) setError(message);
      onError(message);
    } finally {
      running.current = false;
      setPending(null); onBusy(null);
    }
  }

  return <div className="research-panel transmitted-light" data-testid="transmitted-light-panel">
    <p className="tl-scope">Experimental 2D method on local CPU</p>
    <div className="research-property-grid">
      {rgb ? <p>Detect and measure RGB-derived intensity at Z {selection.z + 1}, T {selection.t + 1}</p> :
        <SegmentationInputControl channelCount={source.metadata.levels?.find(item => item.index === 0)?.dimensions.c ?? source.metadata.dimensions?.c ?? 1}
          channelNames={channelNames ?? source.metadata.channel_names} selection={selection}
          disabled={locked} onChange={onSegmentationChannel} />}
      <label>Modality<select disabled={locked} value={modality} onChange={event => { setModality(event.target.value); reset(); }}>
        <option value="">Choose modality</option>
        <option value="brightfield">Brightfield</option>
        <option value="phase_contrast">Phase contrast</option>
      </select></label>
      <label>Cell interior<select disabled={locked} value={polarity} onChange={event => { setPolarity(event.target.value); reset(); }}>
        <option value="">Choose polarity</option>
        <option value="dark">Dark</option>
        <option value="bright">Bright</option>
      </select></label>
      <label>{label}<ValidatedNumberInput key={unit.unit} label={label} value={diameter * unit.spacing}
        disabled={locked} minimum={6 * unit.spacing} maximum={256 * unit.spacing} commitOnChange
        onValidity={valid => numbers.setValidity("diameter", valid)}
        onValue={value => {
          const px = value === 6 * unit.spacing ? 6 : value / unit.spacing;
          if (!Number.isFinite(px) || px < 6 || px > 256) return false;
          setDiameter(px); reset(); return true;
        }} /></label>
      {scale && <div className="tl-scale"><small>{scale.spacing} {scale.unit}/px</small>
        <button type="button" disabled={locked || !numbers.valid} onClick={() => setPhysical(!physical)}>
          Enter in {physical ? "px" : scale.unit}
        </button></div>}
      <label>Sensitivity<ValidatedNumberInput label="Sensitivity" value={sensitivity} disabled={locked}
        minimum={-1} maximum={1} commitOnChange onValidity={valid => numbers.setValidity("sensitivity", valid)}
        onValue={value => { setSensitivity(value); reset(); return true; }} /></label>
      <label className="research-check"><input type="checkbox" checked={excludeBorder} disabled={locked}
        onChange={event => { setExcludeBorder(event.target.checked); reset(); }} />Exclude border cells</label>
    </div>
    <p role="status">{inputUnavailable ? "Wait for the source to be ready or relink it." :
      !scopeValid ? "Choose one 2D plane at level 0 within the source." :
      !budgetValid ? "Check the memory limit below." :
      !numbers.valid ? "Correct the highlighted settings." :
      !modality || !polarity ? "Choose the modality and cell interior." :
      current ? `${objectCount(preview.object_count)} in preview, ${edits.length} seed ${edits.length === 1 ? "edit" : "edits"}` :
      preview ? "Update preview to check your changes." : "Preview to measure diameter or adjust seeds."}</p>
    {!preview && edits.length > 0 && <button type="button" disabled={locked} onClick={reset}>Clear seed edits</button>}
    <div className="research-actions">
      <button type="button" ref={opener} data-testid="transmitted-light-preview" disabled={!ready}
        onClick={() => preview ? setOpen(true) : void execute("preview")}>
        {pending === "preview" ? "Previewing…" : preview ? "Inspect preview" : "Preview"}</button>
      <button type="button" className="research-primary" data-testid="transmitted-light-save" disabled={!ready || unverified}
        onClick={() => void execute("save")}>{pending === "save" ? "Saving…" : "Save result"}</button>
    </div>
    <details className="tl-memory" open={!budgetValid}>
      <summary>Memory <span>{budgetValid ? memorySize(workingBytes) + " limit" : "Check allowance"}</span></summary>
      <SegmentationAllowanceControl api={api} workingBytes={workingBytes} onWorkingBytesChange={onWorkingBytesChange}
        busy={locked} accessibleName="Transmitted light memory allowance"
        estimate={scopeValid ? { requiredBytes, availableBytes: null, checkpointBytes: 0, acceleratorBytes: null } : undefined} />
    </details>
    {current && onOpenAgent && <button type="button" disabled={!ready} onClick={onOpenAgent}>
      Set up Agent with this preview
    </button>}
    {open && preview && <TransmittedLightDialog
      preview={preview} baseline={current && baseline?.workingBytes === workingBytes ? baseline : null}
      current={current} selection={selection} rgb={rgb}
      diameter={diameter} busy={!ready} pending={pending} error={error} opener={opener}
      onClose={() => setOpen(false)} onRefresh={() => void execute("preview")} onCompare={() => void execute("compare")}
      onInvalidImage={comparison => {
        const message = `The ${comparison ? "Otsu" : "preview"} image is unreadable or has the wrong pixel dimensions.`;
        if (comparison) { setBaseline(null); setError(message); }
        else { revision.current++; setPreview(null); setOpen(false); }
        onError(message);
      }}
      onMeasure={value => { if (value !== diameter) { setDiameter(value); setEdits([]); setBaseline(null); setError(""); } }}
      edits={edits} onEdits={next => { setEdits(next); setError(""); }} />}
  </div>;
}
