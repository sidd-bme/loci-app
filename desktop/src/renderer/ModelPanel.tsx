import type { ResearchDesktopApi, ResearchSource } from "../shared/research-contracts";
import { modelBindings, modelOverrideUnits, modelScaleIssue, scaleText, sourceModelScale } from "./model-package-bindings";
import { NucleiModelInstallControl, type NucleiModelInstallController } from "./NucleiModelInstallControl";
import { MeasurementChannelPicker, channelKey, toggleChannel, MEASUREMENT_CHANNEL_LIMIT } from "./RawMeasurementChannels";
import { ValidatedNumberInput, useNumericValidity } from "./ValidatedNumberInput";

export const MODEL_WORKING_BYTES = [
  512 * 1024 ** 2,
  1024 ** 3,
  2 * 1024 ** 3,
  4 * 1024 ** 3,
  8 * 1024 ** 3,
];
function memoryLabel(bytes: number) {
  return bytes < 1024 ** 3 ? `${bytes / 1024 ** 2} MiB` : `${bytes / 1024 ** 3} GiB`;
}

export type PendingModelPreview = { id: string; sha256: string; overlay: string };
export type ModelRecord = Record<string, unknown>;

export function ModelPanel({
  api,
  source,
  level,
  onOpenMethods,
  models,
  nucleiInstall,
  importing,
  setImporting,
  afterImport,
  report,
  modelId,
  onSelectModel,
  mapping,
  setMapping,
  channelCount,
  scale,
  setScale,
  scaleY,
  setScaleY,
  scaleX,
  setScaleX,
  scaleUnit,
  setScaleUnit,
  declaration,
  setDeclaration,
  probabilityChannel,
  setProbabilityChannel,
  threshold,
  setThreshold,
  method,
  setMethod,
  minSize,
  setMinSize,
  splitHeight,
  setSplitHeight,
  measurementChannels,
  setMeasurementChannels,
  workingBytes,
  setWorkingBytes,
  pending,
  onPreview,
  onAdopt,
  busy,
  onOpenModelLibrary,
  numberKey, onNumberValidity, configurationValid,
}: {
  numberKey: string;
  onNumberValidity: (valid: boolean) => void;
  configurationValid: boolean;
  api: ResearchDesktopApi;
  onOpenMethods: () => void;
  onOpenModelLibrary?: () => void;
  models: ModelRecord[];
  nucleiInstall: NucleiModelInstallController;
  importing: boolean;
  setImporting: (value: boolean) => void;
  afterImport: (outcome: unknown) => Promise<void>;
  report: <T>(work: () => Promise<T>, fallback: string) => Promise<T | undefined>;
  modelId: string;
  onSelectModel: (v: string) => void;
  mapping: Array<{
    model_input_index: number;
    model_channel: string;
    source_channel: number;
  }>;
  setMapping: React.Dispatch<
    React.SetStateAction<
      Array<{
        model_input_index: number;
        model_channel: string;
        source_channel: number;
      }>
    >
  >;
  channelCount: number;
  source: ResearchSource;
  level: number;
  scale: "source" | "override";
  setScale: (v: "source" | "override") => void;
  scaleY: number;
  setScaleY: (v: number) => void;
  scaleX: number;
  setScaleX: (v: number) => void;
  scaleUnit: string;
  setScaleUnit: (v: string) => void;
  declaration: string;
  setDeclaration: (v: string) => void;
  probabilityChannel: number;
  setProbabilityChannel: (v: number) => void;
  threshold: number;
  setThreshold: (v: number) => void;
  method: "components" | "watershed";
  setMethod: (v: "components" | "watershed") => void;
  minSize: number;
  setMinSize: (v: number) => void;
  splitHeight: number;
  setSplitHeight: (v: number) => void;
  measurementChannels: number[];
  setMeasurementChannels: (v: number[]) => void;
  workingBytes: number;
  setWorkingBytes: (v: number) => void;
  pending: PendingModelPreview | null;
  onPreview: () => void;
  onAdopt: () => void;
  busy: boolean;
}) {
  const numbers = useNumericValidity(onNumberValidity);
  const nucleiInstallActive =
    nucleiInstall.state.phase === "installing" ||
    nucleiInstall.state.phase === "cancelling";
  const selected = models.find((item) => item.model_id === modelId);
  const recoverable = (selected?.availability as Record<string, unknown> | undefined)?.state === "reimport-required";
  const bindings = modelBindings(selected);
  const allowOverride = !bindings.scale || modelOverrideUnits.some(unit => unit === bindings.scale?.unit);
  const sourceScale = sourceModelScale(source, level);
  const scaleIssue = scale === "source"
    ? modelScaleIssue(bindings.scale, sourceScale)
    : modelScaleIssue(bindings.scale, { y: scaleY, x: scaleX, unit: scaleUnit }, declaration);
  const sourceChannels = Math.min(channelCount, 256);
  const available = (c: number) => Number.isInteger(c) && c >= 0 && c < sourceChannels;
  const names = Array.from({ length: sourceChannels }, (_, i) =>
    source.metadata.channel_names?.[i] || `Channel ${i + 1}`);
  const channelName = (c: number) => channelKey(c, names[c]);
  const rgb = (source.metadata.dimensions?.s ?? 1) > 1 ||
    ["RGB", "RGBA"].includes(source.metadata.sample_semantics ?? "");
  const mapped = mapping.length === bindings.mapping.length && mapping.every((item, i) =>
    item.model_input_index === i && item.model_channel === bindings.mapping[i].model_channel &&
    available(item.source_channel));
  const inputIssue = rgb ? "Choose a scalar image. RGB components cannot serve as model channels."
    : !mapped ? "Choose an available source channel for each input." : null;
  const outputIssue = bindings.outputs.length && !bindings.outputs.some(c => c.source_index === probabilityChannel)
    ? "Choose a probability channel from this model." : null;
  const measurementIssue = measurementChannels.length < 1 || measurementChannels.length > MEASUREMENT_CHANNEL_LIMIT ||
    !measurementChannels.every(available) ? "Select 1–32 measurement channels available in this image." : null;
  const blocked = busy || !numbers.valid || !configurationValid ||
    Boolean(bindings.issue || inputIssue || scaleIssue || outputIssue || measurementIssue);
  const nucleiControl = <NucleiModelInstallControl
    surface="model-panel" install={nucleiInstall} selectedModelId={modelId} onSelectInstalled={onSelectModel}
  />;
  const importPackage = async (recover = false) => {
    if (!api.importModel || importing || nucleiInstallActive) return;
    setImporting(true);
    try {
      await report(async () => {
        const outcome = await api.importModel!(workingBytes, recover ? modelId : undefined);
        if (outcome != null) await afterImport(outcome);
      }, "Could not import the selected model package.");
    } finally { setImporting(false); }
  };
  const requirements = <details className="model-package-requirements"><summary>Package requirements</summary>
    <p>For local import, supply the model files and reference tensors together.</p>
    <p>Choose a directory with a loci-model.json or BioImage.IO 0.5 rdf.yaml description, ONNX weights and hashed .npy reference tensors. The supported profile uses one static float32 input and output, BCYX axes, batch size one and a 2D probability output on the input grid.</p>
    <p>Channels, physical scale and units must be declared. Loci checks the package against its supported CPU runtime and reference tensors before import. This check does not establish biological accuracy or usage rights.</p>
  </details>;
  const resources = <details className="research-model-resources">
    <summary>{selected && !recoverable ? "Working memory" : "Local import memory"}, {memoryLabel(workingBytes)}</summary>
    <label>
      Memory limit
      <select aria-label="Model working memory" value={workingBytes}
        onChange={(event) => setWorkingBytes(Number(event.target.value))}>
        {MODEL_WORKING_BYTES.map(bytes => <option key={bytes} value={bytes}>{memoryLabel(bytes)}</option>)}
      </select>
    </label>
  </details>;
  const add = <div className="research-actions">
    {onOpenModelLibrary && <button type="button" className={!models.length ? "research-primary" : undefined}
      onClick={onOpenModelLibrary}>Browse Model Zoo…</button>}
    {api.importModel && <button type="button" disabled={busy || importing || nucleiInstallActive}
      className={!models.length && !onOpenModelLibrary ? "research-primary" : undefined}
      onClick={() => void importPackage()}>Import model package…</button>}
  </div>;
  if (!models.length) return <section className="research-panel model-setup">
    <h2>No model packages in this study.</h2>
    {add}
    {api.importModel && <>{resources}{requirements}</>}
    {nucleiControl}
    <div className="model-built-in">
      <h3>Built-in methods</h3>
      <button type="button" onClick={onOpenMethods}>Open Segment &amp; measure</button>
    </div>
  </section>;
  return (
    <div className="research-panel model-setup">
      {nucleiInstallActive && nucleiControl}
      {recoverable && <section className="research-prerequisite"><p>This model’s files are unavailable. Re-import the same package to restore it.</p>
        {api.importModel && <button disabled={busy || importing || nucleiInstallActive} onClick={() => void importPackage(true)}>Re-import model package…</button>}</section>}
      <label>
        Package{" "}
        <select
          aria-label="Model package"
          value={modelId}
          onChange={(event) => onSelectModel(event.target.value)}
        >
          <option value="">Select a package…</option>
          {models.map((item) => (
            <option key={String(item.model_id)} value={String(item.model_id)}>
              {String(
                (item.package as Record<string, unknown> | undefined)?.id ??
                  item.model_id,
              )}, {" "}
              {String(
                (item.package as Record<string, unknown> | undefined)
                  ?.version ?? "",
              )}
            </option>
          ))}
        </select>
      </label>
      {!selected && <p>Choose a model package to configure its channels and scale.</p>}
      {selected && (
        <div className="research-model-records">
          {!recoverable && <p>{bindings.qualified === true ? "Reference check passed." : "Reference check unavailable."}</p>}
          <dl className="research-kv">
            <div><dt>Scientific validation</dt><dd>{String((selected.scientific_validation as Record<string, unknown> | undefined)?.status ?? "Unspecified")}</dd></div>
            <div><dt>Usage rights</dt><dd>Review required</dd></div>
          </dl>
          <details className="research-technical-record">
            <summary>Technical record</summary>
            <dl className="research-kv">
              {bindings.input.description && <div><dt>Input tile</dt><dd>{bindings.input.description}</dd></div>}
              {bindings.output.description && <div><dt>Output tile</dt><dd>{bindings.output.description}</dd></div>}
              <div><dt>Compatibility</dt><dd>{String(selected.technical_compatibility)}</dd></div>
              <div><dt>Reference check</dt><dd>{JSON.stringify(selected.reference_qualification)}</dd></div>
              <div><dt>Scientific validation</dt><dd>{JSON.stringify(selected.scientific_validation)}</dd></div>
              <div><dt>Usage rights</dt><dd>{JSON.stringify(selected.usage_rights)}</dd></div>
            </dl>
          </details>
        </div>
      )}
      {selected && !recoverable && bindings.issue && <p role="alert">{bindings.issue}</p>}
      {selected && !recoverable && !bindings.issue && (
        <>
          <h3>Source channels &amp; scale</h3>
          {inputIssue && <p role="status">{inputIssue}</p>}
          {mapping.map((item, index) => (
            <label key={item.model_input_index}>
              Model input {item.model_input_index + 1}: {item.model_channel}
              <select
                aria-label={
                  "Model input " + (item.model_input_index + 1) + " source channel"
                }
                value={available(item.source_channel) ? item.source_channel : ""}
                disabled={rgb}
                aria-invalid={!available(item.source_channel)}
                onChange={(event) =>
                  setMapping((old) =>
                    old.map((value, i) =>
                      i === index
                        ? {
                            ...value,
                            source_channel: Number(event.target.value),
                          }
                        : value,
                    ),
                  )
                }
              >
                {!available(item.source_channel) && <option disabled value="">Channel {item.source_channel + 1} unavailable</option>}
                {Array.from({ length: sourceChannels }, (_, c) => (
                  <option key={c} value={c}>{channelName(c)}</option>
                ))}
              </select>
            </label>
          ))}
          {bindings.scale && <dl className="research-kv">
            <div><dt>Model (Y × X)</dt><dd>{scaleText(bindings.scale)}</dd></div>
            <div><dt>Source (Y × X)</dt><dd>{sourceScale ? scaleText(sourceScale) : "Checked at preview"}</dd></div>
          </dl>}
          <label>
            Scale{" "}
            <select
              aria-label="Model scale mode"
              value={scale}
              onChange={(event) => {
                const mode = event.target.value as "source" | "override";
                if (mode === "override" && bindings.scale) {
                  setScaleY(bindings.scale.y);
                  setScaleX(bindings.scale.x);
                  setScaleUnit(bindings.scale.unit);
                }
                setDeclaration("");
                setScale(mode);
              }}
            >
              <option value="source">Use declared source calibration</option>
              <option value="override" disabled={!allowOverride}>Explicit compatibility override</option>
            </select>
          </label>
          {scale === "override" && (
            <>
              <p>This declaration applies only to model input. Pixels and measurement calibration stay unchanged.</p>
              <label>
                Override Y{" "}
                <ValidatedNumberInput key={`${numberKey}:Override Y scale`} label="Override Y scale" value={scaleY} minimum={Number.MIN_VALUE}
                  commitOnChange onValidity={(valid) => numbers.setValidity("Override Y scale", valid)}
                  onValue={(value) => { setScaleY(value); return true; }} />
              </label>
              <label>
                Override X{" "}
                <ValidatedNumberInput key={`${numberKey}:Override X scale`} label="Override X scale" value={scaleX} minimum={Number.MIN_VALUE}
                  commitOnChange onValidity={(valid) => numbers.setValidity("Override X scale", valid)}
                  onValue={(value) => { setScaleX(value); return true; }} />
              </label>
              <label>
                Override unit{" "}
                <select
                  aria-label="Override scale unit"
                  value={scaleUnit}
                  onChange={(e) => setScaleUnit(e.target.value)}
                >
                  {modelOverrideUnits.map((unit) => (
                    <option key={unit}>{unit}</option>
                  ))}
                </select>
              </label>
              <label>
                Override declaration{" "}
                <input
                  aria-label="Override declaration"
                  value={declaration}
                  maxLength={2048}
                  onChange={(e) => setDeclaration(e.target.value)}
                />
              </label>
            </>
          )}
          {scaleIssue && <p role="status">{scaleIssue}</p>}
          <h3>Create objects</h3>
          {bindings.outputs.length > 0 ? <label>
            Probability output
            <select aria-label="Probability channel" value={outputIssue ? "" : probabilityChannel}
              onChange={(event) => setProbabilityChannel(Number(event.target.value))}>
              {outputIssue && <option disabled value="">Choose an output…</option>}
              {bindings.outputs.map(({ source_index, name }) => (
                <option key={source_index} value={source_index}>{name} (index {source_index})</option>
              ))}
            </select>
          </label> : <label>
            Probability output channel (zero-based){" "}
            <ValidatedNumberInput key={`${numberKey}:Probability channel`} label="Probability channel" value={probabilityChannel} integer minimum={0}
                  commitOnChange onValidity={(valid) => numbers.setValidity("Probability channel", valid)}
                  onValue={(value) => { setProbabilityChannel(value); return true; }} />
          </label>}
          {outputIssue && <p role="status">{outputIssue}</p>}
          <label>
            Threshold{" "}
            <ValidatedNumberInput key={`${numberKey}:Model threshold`} label="Model threshold" value={threshold} minimum={0} maximum={1}
                  commitOnChange onValidity={(valid) => numbers.setValidity("Model threshold", valid)}
                  onValue={(value) => { setThreshold(value); return true; }} />
          </label>
          <label>
            Method{" "}
            <select
              aria-label="Model segmentation method"
              value={method}
              onChange={(e) =>
                setMethod(e.target.value as "components" | "watershed")
              }
            >
              <option value="components">Components</option>
              <option value="watershed">Watershed</option>
            </select>
          </label>
          <label>
            Physical minimum size{" "}
            <ValidatedNumberInput key={`${numberKey}:Physical minimum size`} label="Physical minimum size" value={minSize} minimum={0}
                  commitOnChange onValidity={(valid) => numbers.setValidity("Physical minimum size", valid)}
                  onValue={(value) => { setMinSize(value); return true; }} />
          </label>
          {method === "watershed" && (
            <label>
              Watershed split height{" "}
              <ValidatedNumberInput key={`${numberKey}:Model watershed split height`} label="Model watershed split height" value={splitHeight} minimum={1e-9} maximum={1e9}
                  commitOnChange onValidity={(valid) => numbers.setValidity("Model watershed split height", valid)}
                  onValue={(value) => { setSplitHeight(value); return true; }} />
            </label>
          )}
          {!rgb && <>
            <MeasurementChannelPicker names={names} selected={measurementChannels} disabled={busy} onAll={setMeasurementChannels}
              onToggle={(index, checked) => setMeasurementChannels(toggleChannel(measurementChannels, index, checked))} />
            {measurementIssue ? <p role="status">{measurementIssue}</p>
              : measurementChannels.length > 1 && <p>Preview overlay on {channelName(measurementChannels[0])}.</p>}
          </>}
          <div className="research-actions">
            <button className={pending ? undefined : "research-primary"} disabled={blocked} onClick={onPreview}>
              Preview model overlay
            </button>
            <button
              className={pending ? "research-primary" : undefined}
              disabled={blocked || !pending}
              onClick={onAdopt}
            >
              Save preview as result
            </button>
          </div>
          {pending && (
            <p data-model-preview-id={pending.id} data-model-preview-sha256={pending.sha256}>
              Preview ready to save as a result.
            </p>
          )}
        </>
      )}
      {resources}
      {add}
      {api.importModel && requirements}
      {!nucleiInstallActive && nucleiControl}
    </div>
  );
}
