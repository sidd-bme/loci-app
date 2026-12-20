import { useEffect, useRef, useState } from "react";
import { useZooSetupChange } from "./model-zoo/setup-change";
import type { CellposeProfileId, CellposeSettings, CellposeStatus, SegmentationProfile, SegmentationSettingDefinition } from "../shared/contracts";
import type { ResearchDesktopApi, ResearchJob, ResearchResult, ResearchSelection, ResearchSource } from "../shared/research-contracts";
import { useWindowsCudaSetup } from "./use-windows-cuda-setup";
import { ModelPreview, type SharedTaskPreview } from "./AgentPreviewComparison";
import { SegmentationAllowanceControl, type SegmentationEstimate } from "./SegmentationAllowanceControl";
import type { RemoteAnalysisTarget } from "./ResearchCompute";

type ModelSetupOperation = { epoch: number; profileId: CellposeProfileId; download: boolean; cancelPending: boolean };

export interface ResearchCellposeBatchConfiguration {
  configuredSourceId: string;
  profileId: CellposeProfileId;
  settings: CellposeSettings;
  measurementChannels: number[];
  workingBytes: number;
}

type EstimateRequest = {
  source_id: string;
  source_sha256: string;
  selection: ResearchSelection;
  profile_id: CellposeProfileId;
  measurement_channels: number[];
  settings: CellposeSettings;
  working_bytes: number;
};

function checkedEstimate(raw: unknown, request: EstimateRequest): SegmentationEstimate {
  const value = raw as Record<string, unknown> | null;
  const selected = value?.selection as Record<string, unknown> | undefined;
  const validBytes = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n > 0;
  if (value?.schema !== "loci.cellpose-preflight/v1" ||
      value.source_id !== request.source_id || value.source_sha256 !== request.source_sha256 ||
      value.profile_id !== request.profile_id || value.device !== request.settings.device ||
      value.batch_size !== request.settings.batch_size || value.max_edge_px !== request.settings.max_edge_px ||
      value.working_bytes !== request.working_bytes || !selected ||
      Object.keys(selected).length !== Object.keys(request.selection).length ||
      !Object.entries(request.selection).every(([key, field]) => selected[key] === field) ||
      JSON.stringify(value.measurement_channels) !== JSON.stringify(request.measurement_channels) ||
      !validBytes(value.required_working_bytes) || !validBytes(value.checkpoint_bytes) ||
      !validBytes(value.accelerator_preflight_bytes) ||
      value.within_budget !== (value.required_working_bytes <= request.working_bytes) ||
      (value.host_available_bytes !== null && value.host_available_bytes !== 0 && !validBytes(value.host_available_bytes))) {
    throw new Error("Estimate does not match the current Cellpose settings.");
  }
  return {
    requiredBytes: value.required_working_bytes, availableBytes: value.host_available_bytes,
    checkpointBytes: value.checkpoint_bytes,
    acceleratorBytes: value.device === "cpu" ? null : value.accelerator_preflight_bytes,
  };
}

function useCellposeEstimate(api: ResearchDesktopApi, request: EstimateRequest | null) {
  const key = request && JSON.stringify(request);
  const [attempt, setAttempt] = useState(0);
  const [reply, setReply] = useState<{ key: string; estimate: SegmentationEstimate | "unavailable" } | null>(null);
  useEffect(() => {
    setReply(null);
    if (!key) return;
    let active = true;
    const timer = setTimeout(async () => {
      const bound: EstimateRequest = JSON.parse(key);
      try {
        const estimate = checkedEstimate(await api.execute("cellpose_preflight", bound), bound);
        if (active) setReply({ key, estimate });
      } catch {
        if (active) setReply({ key, estimate: "unavailable" });
      }
    }, 200);
    return () => { active = false; clearTimeout(timer); };
  }, [api.execute, key, attempt]);
  return {
    estimate: !key ? undefined : reply?.key === key ? reply.estimate : "checking" as const,
    onRecheck: () => setAttempt(old => old + 1),
  };
}

export function Setting({ definition, value, onChange, onValidity, disabled }: {
  definition: SegmentationSettingDefinition; value: unknown; disabled: boolean;
  onChange: (value: number | string | boolean) => void; onValidity: (valid: boolean) => void;
}) {
  const [draft, setDraft] = useState(String(value));
  const [invalid, setInvalid] = useState(false);
  const applied = useRef(value);
  useEffect(() => {
    // A first edit can arrive before passive effects. Only a changed external
    // value should replace a draft or clear its validation state.
    if (Object.is(value, applied.current)) return;
    applied.current = value;
    setDraft((old) => old.trim() && Number(old) === value ? old : String(value));
    setInvalid(false);
  }, [value]);
  if (definition.valueType === "boolean") return <label className="research-check" title={definition.help}>
    <input type="checkbox" checked={Boolean(value)} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />{definition.label}</label>;
  if (definition.valueType === "choice") return <label title={definition.help}>{definition.label}
    <select aria-label={definition.label} value={String(value)} disabled={disabled} onChange={(event) => onChange(event.target.value)}>{definition.choices
      .filter((item) => !(definition.key === "device" && item === "mps" && window.loci?.platform === "win32"))
      .map((item) => <option key={item}>{item}</option>)}</select></label>;
  const edit = (text: string) => {
    setDraft(text);
    const number = Number(text);
    const valid = Boolean(text.trim()) && Number.isFinite(number) &&
      (definition.valueType !== "integer" || Number.isInteger(number)) &&
      (definition.minimum === null || number >= definition.minimum) &&
      (definition.maximum === null || number <= definition.maximum);
    setInvalid(!valid); onValidity(valid);
    if (valid) onChange(number);
  };
  return <label title={definition.help}>{definition.label}<input aria-label={definition.label} aria-invalid={invalid}
    inputMode="decimal" value={draft} disabled={disabled} onChange={(event) => edit(event.target.value)}
    onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); }} /></label>;
}

export function ResearchCellposePanel({ api, source, selection, profileId, busy, onBusy, onError, onResult, onBatchConfiguration, workingBytes, onWorkingBytesChange, remoteTarget, inputUnavailable }: {
  api: ResearchDesktopApi; source: ResearchSource; selection: ResearchSelection; profileId: CellposeProfileId;
  busy: boolean; onBusy: (value: string | null) => void; onError: (value: string) => void;
  onResult: (result: ResearchResult) => Promise<void>;
  onBatchConfiguration?: (configuration: ResearchCellposeBatchConfiguration | null) => void;
  workingBytes?: number;
  onWorkingBytesChange?: (bytes: number) => void;
  remoteTarget?: RemoteAnalysisTarget;
  inputUnavailable?: boolean;
}) {
  const [profile, setProfile] = useState<SegmentationProfile | null>(null);
  const [status, setStatus] = useState<CellposeStatus | null>(null);
  const [settings, setSettings] = useState<CellposeSettings | null>(null);
  const [measurement, setMeasurement] = useState(selection.c);
  const [manualPreview, setManualPreview] = useState<{ scope: string; preview: SharedTaskPreview } | null>(null);
  const [importing, setImporting] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadStatus, setDownloadStatus] = useState("");
  const setupEpoch = useRef(0);
  const setupOperation = useRef<ModelSetupOperation | null>(null);
  const currentProfile = useRef(profileId); currentProfile.current = profileId;
  const [cancelPending, setCancelPending] = useState(false);
  const isCurrentSetup = (operation: ModelSetupOperation) => setupOperation.current === operation &&
    operation.epoch === setupEpoch.current && operation.profileId === currentProfile.current;
  const [invalidSettings, setInvalidSettings] = useState<Record<string, boolean>>({});
  const [settingsEpoch, setSettingsEpoch] = useState(0);
  const [internalWorkingBytes, setInternalWorkingBytes] = useState(512 * 1024 ** 2);
  // A larger local Cellpose allowance must never leak into a recipe or a remote request.
  const [localAllowance, setLocalAllowance] = useState<number | null>(null);
  const currentWorkingBytes = (!remoteTarget ? localAllowance : null) ?? workingBytes ?? internalWorkingBytes;
  const handleWorkingBytesChange = (bytes: number) => {
    if (!remoteTarget && bytes > 8 * 1024 ** 3) {
      setLocalAllowance(bytes);
      return;
    }
    setLocalAllowance(null);
    setInternalWorkingBytes(bytes);
    onWorkingBytesChange?.(bytes);
  };
  const validity = (key: string, valid: boolean) => setInvalidSettings((old) => old[key] === !valid ? old : { ...old, [key]: !valid });
  // Local results store the normalized plane at source resolution as float64.
  // No model workspace setting changes the 512 MiB per-array study limit.
  const cropRequired = !remoteTarget && selection.width * selection.height * Float64Array.BYTES_PER_ELEMENT > 512 * 1024 ** 2;
  const hasInvalidSettings = cropRequired || Object.values(invalidSettings).some(Boolean);
  const native = window.loci;
  const cuda = useWindowsCudaSetup(api, !remoteTarget && settings?.device === "cuda", busy);
  const rgb = ["RGB", "RGBA"].includes(source.metadata.sample_semantics ?? "");
  const channels = source.metadata.dimensions?.c ?? 1;
  const { z_stop: _depth, ...plane } = selection;
  const estimate = useCellposeEstimate(api, !remoteTarget && !busy && !inputUnavailable &&
    !hasInvalidSettings && selection.z_stop === undefined && profile?.id === profileId && settings
    ? { source_id: source.id, source_sha256: source.sha256, selection: plane, profile_id: profileId,
      settings, measurement_channels: rgb ? [] : [measurement], working_bytes: currentWorkingBytes }
    : null);
  const localPreview = !remoteTarget && !rgb &&
    ["native", "ome_zarr", "whole_slide"].includes(source.source_kind ?? "native") && selection.level === 0 && selection.z_stop === undefined;
  const previewScope = JSON.stringify([source.id, source.sha256, plane, profileId, settings, measurement, currentWorkingBytes,
    localPreview, inputUnavailable, hasInvalidSettings]);
  const currentPreview = useRef(previewScope);
  currentPreview.current = previewScope;
  useEffect(() => { setManualPreview(null); }, [previewScope]);
  const preview = localPreview && !inputUnavailable && !hasInvalidSettings && manualPreview?.scope === previewScope
    ? manualPreview.preview : null;
  useEffect(() => {
    setupEpoch.current += 1; setupOperation.current = null;
    let active = true; setProfile(null); setStatus(null); setSettings(null); setInvalidSettings({});
    setImporting(false); setDownloading(false); setCancelPending(false); setDownloadStatus("");
    if (!native) return;
    void Promise.all([native.listProfiles(), native.getCellposeStatus(profileId)]).then(([profiles, state]) => {
      if (!active) return;
      const selected = profiles.find((item) => item.id === profileId);
      if (!selected) throw new Error("The selected Cellpose profile is unavailable in this build.");
      setProfile(selected); setSettings(selected.recommendedSettings as CellposeSettings); setStatus(state);
    }).catch((error) => { if (active) onError(error.message); });
    return () => { active = false; setupEpoch.current += 1; setupOperation.current = null; };
  }, [native, profileId, onError]);
  // Refresh only checkpoint availability. Reloading the profile would discard edited settings.
  useZooSetupChange(profileId, profile?.id !== profileId || importing || downloading, () => {
    if (!native || !profile || setupOperation.current) return;
    const epoch = ++setupEpoch.current;
    void native.getCellposeStatus(profileId).then(next => {
      if (epoch !== setupEpoch.current || currentProfile.current !== profileId) return;
      if (next.profileId !== profileId || next.model.artifactId !== profile.model.artifactId)
        throw new Error("The installed checkpoint does not match the selected model. Check model setup again.");
      setStatus(next);
    }).catch(error => {
      if (epoch !== setupEpoch.current || currentProfile.current !== profileId) return;
      setStatus(null);
      onError(error instanceof Error ? error.message : "Could not check Cellpose setup.");
    });
  });
  useEffect(() => { setMeasurement(selection.c); }, [source.id, selection.c]);
  useEffect(() => {
    if (cuda.blocked || !settings || (!status?.ready && !remoteTarget) || hasInvalidSettings || selection.z_stop !== undefined) {
      onBatchConfiguration?.(null);
      return;
    }
    onBatchConfiguration?.({
      configuredSourceId: source.id,
      profileId,
      settings: structuredClone(remoteTarget ? { ...settings, device: remoteTarget.device } : settings),
      measurementChannels: rgb ? [] : [measurement],
      workingBytes: currentWorkingBytes,
    });
  }, [cuda.blocked, currentWorkingBytes, hasInvalidSettings, measurement, onBatchConfiguration, profileId, rgb, selection.z_stop, settings, source.id, status?.ready, remoteTarget?.alias, remoteTarget?.device]);
  const run = async () => {
    if (cuda.blocked || !settings || (!status?.ready && !remoteTarget) || busy || hasInvalidSettings || selection.z_stop !== undefined) return;
    onBusy("Cellpose segmentation");
    try {
      if (remoteTarget) {
        await remoteTarget.start([{ operation: "cellpose_run", source: { id: source.id, sha256: source.sha256 },
          request: { source_id: source.id, selection: plane, profile_id: profileId, settings: { ...settings, device: remoteTarget.device },
            measurement_channels: rgb ? [] : [measurement], working_bytes: currentWorkingBytes } }]);
        return;
      }
      const output = await api.execute("cellpose_run", { source_id: source.id, selection: plane,
        profile_id: profileId, settings, measurement_channels: rgb ? [] : [measurement], working_bytes: currentWorkingBytes,
      }) as { result: ResearchResult };
      if (output.result?.source_id !== source.id) throw new Error("The Cellpose result does not match its source.");
      await onResult(output.result);
    } catch (error) { onError(error instanceof Error ? error.message : "Cellpose could not complete this image."); }
    finally { onBusy(null); }
  };
  const showPreview = async () => {
    if (!settings || !localPreview || !status?.ready || busy || hasInvalidSettings || inputUnavailable) return;
    onBusy("Cellpose preview");
    setManualPreview(null);
    try {
      const output = await api.execute("cellpose_preview", { source_id: source.id, selection: plane,
        profile_id: profileId, settings: { ...settings, device: "cpu" }, measurement_channels: [measurement],
        working_bytes: currentWorkingBytes,
      }) as { job?: ResearchJob };
      if (output.job?.state === "cancelled" || currentPreview.current !== previewScope) return;
      const job = output.job;
      if (!job || job.state !== "succeeded" || job.operation !== "cellpose_preview" || job.result_ids.length)
        throw new Error("The Cellpose preview did not complete as a preview task.");
      const { preview } = await api.execute("task_preview_get", { job_id: job.id }) as { preview: SharedTaskPreview };
      if (currentPreview.current !== previewScope) return;
      if (preview.job_id !== job.id || preview.operation !== job.operation || preview.request_sha256 !== job.request_hash ||
          preview.source_id !== source.id || preview.source_sha256 !== source.sha256)
        throw new Error("The Cellpose preview does not match the selected source and task.");
      setManualPreview({ scope: previewScope, preview });
    } catch (error) {
      onError(error instanceof Error ? error.message : "Cellpose could not preview this image.");
    } finally { onBusy(null); }
  };
  const savePreview = async (binding: { preview_id: string; preview_sha256: string }) => {
    if (!preview || currentPreview.current !== previewScope || busy || !status?.ready) return;
    onBusy("Saving inspected Cellpose prediction");
    try {
      const output = await api.execute("cellpose_adopt", binding) as { job?: ResearchJob; result?: ResearchResult };
      if (output.job?.state === "cancelled") return;
      if (output.result?.source_id !== source.id || output.result.source_sha256 !== source.sha256)
        throw new Error("The Cellpose result does not match its inspected preview source.");
      if (currentPreview.current !== previewScope) return;
      setManualPreview(null);
      await onResult(output.result);
    } catch (error) {
      onError(error instanceof Error ? error.message : "Cellpose could not save this prediction.");
    } finally { onBusy(null); }
  };
  const setupModel = async (download: boolean) => {
    if (!native || setupOperation.current || importing || downloading || busy) return;
    const operation = { epoch: ++setupEpoch.current, profileId, download, cancelPending: false };
    setupOperation.current = operation;
    setImporting(!download); setDownloading(download); setCancelPending(false); setDownloadStatus("");
    try {
      const next = await (download ? native.downloadCellposeModel(profileId) : native.importCellposeModel(profileId));
      if (!isCurrentSetup(operation) || !next) return;
      if (next.profileId !== profileId || next.model.artifactId !== (profileId === "cellpose-sam" ? "cpsam" : "cpsam_v2"))
        throw new Error("The installed checkpoint does not match the selected model. Check model setup again.");
      setStatus(next);
    } catch (error) {
      if (isCurrentSetup(operation)) onError(error instanceof Error ? error.message : "Model setup failed.");
    } finally {
      if (isCurrentSetup(operation)) {
        // Settling the setup ends cancellation feedback even if its RPC replies later.
        setupOperation.current = null;
        setImporting(false); setDownloading(false); setCancelPending(false); setDownloadStatus("");
      }
    }
  };
  return <div className="research-panel cellpose-panel">
    {remoteTarget ? <p className="model-ready">{remoteTarget.alias}, {remoteTarget.device === "cuda" ? "CUDA required" : "CPU"}</p> : !status ? <p role="status">Checking local model…</p> : !status.ready ? <div className="model-availability">
      <p>{status.summary}</p>
      {!status.model.verified && <>
        <p>Download the official {profileId === "cellpose-sam" ? "Cellpose-SAM" : "Cellpose-SAM v2"} checkpoint from Hugging Face, {(status.model.expectedSizeBytes / 1e9).toFixed(2)} GB.</p>
        <button disabled={importing || downloading || busy} onClick={() => void setupModel(true)}>{downloading ? "Downloading and verifying…" : "Download verified checkpoint"}</button>
      </>}
      {downloading ? <button disabled={cancelPending} onClick={() => {
        const operation = setupOperation.current;
        if (!native || !operation || !operation.download || operation.cancelPending || !isCurrentSetup(operation)) return;
        operation.cancelPending = true; setCancelPending(true); setDownloadStatus("Requesting cancellation…");
        void native.cancelCellposeDownload(operation.profileId).then((cancelled) => {
          if (isCurrentSetup(operation)) setDownloadStatus(cancelled ? "Cancelling download…" : "Verification is finishing.");
        }).catch((error) => {
          if (!isCurrentSetup(operation)) return;
          operation.cancelPending = false; setCancelPending(false); setDownloadStatus("");
          onError(error instanceof Error ? error.message : "Download cancellation could not be requested.");
        });
      }}>Cancel download</button> : <button disabled={importing || busy} onClick={() => void setupModel(false)}>{importing ? "Verifying model…" : "Import checkpoint…"}</button>}
      {downloadStatus && <p role="status">{downloadStatus}</p>}
    </div> : <p className="model-ready">Ready locally</p>}
    {profile && settings && <>
      <p>{rgb ? "Input: interleaved source RGB" : `Input: ${source.metadata.channel_names?.[selection.c] || `Channel ${selection.c + 1}`}`}, Z {selection.z + 1}, T {selection.t + 1}</p>
      {selection.z_stop !== undefined && <p className="research-derived-notice">Choose a single Z plane to run Cellpose.</p>}
      <div className="research-grid">{profile.settingsContract.filter((item) => ["diameter_px", "flow_threshold", "cellprob_threshold", "min_size_px"].includes(item.key)).map((definition) =>
        <Setting key={`${settingsEpoch}:${definition.key}`} definition={definition} onValidity={(valid) => validity(definition.key, valid)} value={settings[definition.key as keyof CellposeSettings]} disabled={busy}
          onChange={(value) => setSettings((old) => old ? { ...old, [definition.key]: value } : old)} />)}</div>
      {!rgb && <label>Measure raw channel<select aria-label="Cellpose measurement channel" value={measurement} onChange={(event) => setMeasurement(Number(event.target.value))}>
        {Array.from({ length: channels }, (_, index) => <option key={index} value={index}>{source.metadata.channel_names?.[index] || `Channel ${index + 1}`}</option>)}
      </select></label>}
      {cropRequired ? <p className="recipe-resources-warning" role="status">
        Choose a smaller crop in Analysis region. The normalized image would exceed the 512 MiB limit for one saved array.
      </p> : <SegmentationAllowanceControl
        api={api}
        localModel="cellpose"
        extended
        remote={Boolean(remoteTarget)}
        {...estimate}
        workingBytes={currentWorkingBytes}
        onWorkingBytesChange={handleWorkingBytesChange}
        busy={busy}
        accessibleName="Cellpose memory allowance"
      />}
      <details className="cellpose-advanced"><summary>Advanced settings</summary><div className="research-grid">{profile.settingsContract.filter((item) => !["diameter_px", "flow_threshold", "cellprob_threshold", "min_size_px", ...(remoteTarget ? ["device"] : [])].includes(item.key)).map((definition) =>
        <Setting key={`${settingsEpoch}:${definition.key}`} definition={definition} onValidity={(valid) => validity(definition.key, valid)} value={settings[definition.key as keyof CellposeSettings]} disabled={busy}
          onChange={(value) => setSettings((old) => old ? { ...old, [definition.key]: value } : old)} />)}</div>
        {!remoteTarget && native?.platform === "win32" && <p>Windows CPU previews use Float32. Auto runs on CPU. Choose CUDA to run segmentation on NVIDIA. Cell outlines can vary with the device and precision.</p>}
        <button onClick={() => { setSettings(profile.recommendedSettings as CellposeSettings); setInvalidSettings({}); setSettingsEpoch((value) => value + 1); }}>Reset settings</button></details>
      {cuda.setup}
      <details className="cellpose-identity"><summary>Model, licence & validation</summary>
        <dl className="research-kv"><dt>Model</dt><dd>{profile.name.replace(" · Website compatible", " (website compatible)")} {profile.version}</dd><dt>Checkpoint SHA-256</dt><dd>{profile.model.sha256}</dd>
          <dt>Code / model licence</dt><dd>{profile.rights.codeLicense} / {profile.rights.modelLicense}</dd>
          <dt>Commercial use</dt><dd>{profile.rights.commercialUse}</dd></dl>
        <p>{profile.validation.summary}</p>
        <p>{remoteTarget ? "The compute target must already have this exact checkpoint and runtime." : "Download or import the exact checkpoint for this profile. The compatible runtime is installed separately."} Model and runtime memory are additional to the working allowance; GPU batch size affects accelerator memory.</p></details>
      <p role="status" hidden={cropRequired || !hasInvalidSettings}>Correct the highlighted settings before running.</p>
      {localPreview && <button type="button" disabled={busy || hasInvalidSettings || !status?.ready || inputUnavailable}
        onClick={() => void showPreview()}>Preview on CPU</button>}
      <button className="research-primary" disabled={busy || cuda.blocked || hasInvalidSettings || (!status?.ready && !remoteTarget) || selection.z_stop !== undefined} onClick={() => void run()}>{busy ? remoteTarget ? "Preparing remote run…" : "Running…" : remoteTarget ? `Segment on ${remoteTarget.alias}` : "Segment image"}</button>
      {preview && <section aria-label="Cellpose inspection">
        <button type="button" onClick={() => setManualPreview(null)} disabled={busy}>Close Cellpose preview</button>
        <ModelPreview key={`${preview.job_id}:${preview.output_sha256}`} preview={preview} cellposeProfile={profileId} onAdopt={savePreview} adoptDisabled={busy || !status?.ready} />
      </section>}
    </>}
  </div>;
}
