import { ChevronLeft, ChevronRight } from "lucide-react";
import { useZooSetupChange } from "./model-zoo/setup-change";
import { useRuntimeInstallPlan } from "./use-runtime-install-plan";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { ResearchDesktopApi, ResearchResult } from "../shared/research-contracts";
import {
  checkedSpotiflowStatus, compatibleSpotMask, isSpotiflowId, sameSpotPlane,
  SPOTIFLOW_DEFAULT_ID, SPOTIFLOW_MODELS, SPOT_MODEL_NAME,
  type SpotCounts, type SpotPage, type SpotPlane, type SpotPointOverlay, type SpotRow, type SpotTable,
  type SpotiflowId, type SpotiflowInstallPlan, type SpotiflowInstallProgress, type SpotiflowPreview, type SpotiflowStatus,
} from "../shared/spotiflow";

const TABLE_PAGE = 25;
const OVERLAY_PAGE = 1000;
const megabytes = (bytes: number) => `${(bytes / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 1 })} MB`;
const shortError = (e: unknown) => e instanceof Error ? e.message : "Could not load the detected points.";

function Pager({ page, total, size, label, onChange }: { page: number; total: number; size: number; label: string; onChange: (n: number) => void }) {
  const pages = Math.max(1, Math.ceil(total / size));
  if (pages === 1) return null;
  return <nav className="spotiflow-pages" aria-label={label}>
    <button type="button" title="Previous page" aria-label="Previous" disabled={page === 0} onClick={() => onChange(page - 1)}>
      <ChevronLeft aria-hidden size={15} />
    </button>
    <form onSubmit={event => {
      event.preventDefault();
      const next = Number(new FormData(event.currentTarget).get("page"));
      if (Number.isSafeInteger(next) && next >= 1 && next <= pages) onChange(next - 1);
    }}><label>Page <input key={page} type="number" name="page" min={1} max={pages} required defaultValue={page + 1}
      aria-label={label + " page"} /> of {pages}</label> <button type="submit">Go</button></form>
    <button type="button" title="Next page" aria-label="Next" disabled={page + 1 >= pages} onClick={() => onChange(page + 1)}>
      <ChevronRight aria-hidden size={15} />
    </button>
  </nav>;
}

type SetupPart = "runtime" | "weights";
type NativeAction = SetupPart | "preview" | "save";
type SpotiflowAction = NativeAction | "import" | "install";

const installPhaseLabel: Record<SpotiflowInstallProgress["phase"], string> = {
  pending: "Preparing",
  download: "Downloading",
  unpack: "Unpacking",
  install: "Installing",
  verify: "Verifying",
  ready: "Finishing",
};

interface SpotiflowPanelProps {
  api: ResearchDesktopApi; binding: SpotPlane; name: string; results: ResearchResult[]; busy: boolean;
  modelId?: SpotiflowId;
  onModelChange?: (id: SpotiflowId) => void;
  onOverlay: (value: SpotPointOverlay | null) => void; onLocate: (row: SpotRow) => void;
  onPreviewOverlay?: (preview: SpotiflowPreview | null) => void;
  native?: {
    status: NonNullable<ResearchDesktopApi["spotiflowStatus"]>;
    setup: NonNullable<ResearchDesktopApi["setupSpotiflow"]>;
    preview: NonNullable<ResearchDesktopApi["previewSpotiflow"]>;
    save: NonNullable<ResearchDesktopApi["saveSpotiflow"]>;
    planInstall?: () => Promise<SpotiflowInstallPlan>;
    installRuntime?: () => Promise<SpotiflowStatus>;
    installModel?: ResearchDesktopApi["installSpotiflowModel"];
    installProgress?: () => Promise<SpotiflowInstallProgress | null>;
    cancelInstall?: () => Promise<boolean>;
    unavailable?: string;
  };
}

export function SpotiflowPanel(props: SpotiflowPanelProps) {
  const { source_id, source_sha256, series, t, c, z, width, height } = props.binding;
  return <SpotiflowPlanePanel key={JSON.stringify([source_id, source_sha256, series, t, c, z, width, height])} {...props} />;
}

function SpotiflowPlanePanel({ api, binding, name, results, busy, onOverlay, onLocate, onPreviewOverlay, native, modelId, onModelChange }: SpotiflowPanelProps) {
  const [localModel, setLocalModel] = useState<SpotiflowId>(SPOTIFLOW_DEFAULT_ID);
  const checkpoint = modelId ?? localModel;
  const spec = SPOTIFLOW_MODELS[checkpoint];
  const alternate = checkpoint !== SPOTIFLOW_DEFAULT_ID;
  // Keep the original detector's no-ID bridge contract, including its shorter status DTO.
  const modelArgs: [] | [SpotiflowId] = alternate ? [checkpoint] : [];
  const checkStatus = (value: SpotiflowStatus) => alternate || value.model_id !== undefined
    ? checkedSpotiflowStatus(value, checkpoint) : value;
  const matchesModel = (value: SpotiflowPreview | SpotTable) =>
    value.native_receipt ? value.native_receipt.model_id === checkpoint : !alternate;
  const [tables, setTables] = useState<SpotTable[]>([]);
  const [id, setId] = useState("");
  const [model, setModel] = useState("unspecified");
  const csvDescriptionId = useId();
  const [action, setAction] = useState<SpotiflowAction | null>(null);
  const [error, setError] = useState("");
  const [nativeError, setNativeError] = useState("");
  const [status, setStatus] = useState<SpotiflowStatus | null>(null);
  const [statusRetry, setStatusRetry] = useState(0);
  const [installPart, setInstallPart] = useState<SetupPart | null>(null);
  useZooSetupChange(checkpoint, action !== null || installPart !== null, () => {
    if (!status) setNativeError("");
    setStatusRetry(n => n + 1);
  });
  const [installProgress, setInstallProgress] = useState<SpotiflowInstallProgress | null>(null);
  const [installNotice, setInstallNotice] = useState("");
  const [cancellingInstall, setCancellingInstall] = useState(false);
  const installControl = useRef<{ stopAfterPart: boolean; cancelPending: boolean } | null>(null);
  const [draft, setDraft] = useState<SpotiflowPreview | null>(null);
  const [previewPage, setPreviewPage] = useState(0);
  const [page, setPage] = useState(0);
  const previewScroll = useRef<HTMLDivElement>(null);
  const tableScroll = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (previewScroll.current) previewScroll.current.scrollTop = 0; }, [previewPage]);
  useLayoutEffect(() => { if (tableScroll.current) tableScroll.current.scrollTop = 0; }, [page, id]);
  const [batch, setBatch] = useState<SpotPage | null>(null);
  const [selected, setSelected] = useState<number | null>(null);
  const [maskId, setMaskId] = useState("");
  const [objectPage, setObjectPage] = useState(0);
  const [counts, setCounts] = useState<SpotCounts | null>(null);
  const previousCheckpoint = useRef(checkpoint);
  const generation = useRef(0);
  const changing = previousCheckpoint.current !== checkpoint;
  const table = changing ? undefined : tables.find(t => t.id === id);
  const block = Math.floor(page * TABLE_PAGE / OVERLAY_PAGE) * OVERLAY_PAGE;
  const activeBatch = batch && table && sameSpotPlane(batch.table, binding) && batch.table.document_sha256 === table.document_sha256 && batch.offset === block ? batch : null;
  const row = activeBatch?.rows.find(r => r.point_id === selected);
  const masks = results.filter(r => compatibleSpotMask(binding, r));
  const mask = masks.find(r => r.id === maskId);
  const alive = useRef(false), activeOperation = useRef(false), listRevision = useRef(0);
  useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
  const readStatus = native?.status;
  const unavailable = native?.unavailable;
  const readInstallProgress = native?.installProgress;
  const canPlanInstall = Boolean(status && native?.planInstall && (status.runtime_ready || native.installRuntime) &&
    (status.model_ready || native.installModel));
  const { plan, error: planError, retry: retryPlan } = useRuntimeInstallPlan(
    status?.platform_supported && !status.ready && canPlanInstall && !unavailable ? native?.planInstall : undefined,
  );
  const archiveBytes = status?.model_ready ? 0 : spec.sizeBytes;
  const planFits = Boolean(plan?.platform_supported &&
    plan.available_bytes >= (status?.runtime_ready ? 0 : plan.required_free_bytes) + archiveBytes);
  const activeDraft = !changing && draft && matchesModel(draft) && native && !unavailable && status?.ready && sameSpotPlane(draft.binding, binding) ? draft : null;
  useLayoutEffect(() => {
    if (previousCheckpoint.current === checkpoint) return;
    previousCheckpoint.current = checkpoint;
    generation.current++;
    setStatus(null); setDraft(null); setPreviewPage(0); setNativeError(""); setInstallNotice("");
    // Historical tables and the independent CLI producer field survive. Require
    // a deliberate table selection before drawing another detector's points.
    setId(""); setPage(0); setSelected(null); setMaskId(""); setObjectPage(0);
  }, [checkpoint]);
  useEffect(() => {
    if (!readStatus || unavailable) return;
    let current = true;
    readStatus(...modelArgs).then(value => { if (current) setStatus(checkStatus(value)); })
      .catch(e => { if (current) { setStatus(null); setNativeError(shortError(e)); } });
    return () => { current = false; };
  }, [readStatus, unavailable, statusRetry, checkpoint]);

  useEffect(() => {
    if (!readInstallProgress || !installPart) return;
    let current = true;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const next = await readInstallProgress();
        if (current) setInstallProgress(next);
      } catch {
        if (current) setInstallProgress(null);
      }
      if (current) timer = window.setTimeout(() => void poll(), 500);
    };
    void poll();
    return () => { current = false; window.clearTimeout(timer); };
  }, [readInstallProgress, installPart]);

  useEffect(() => {
    let current = true;
    const revision = listRevision.current;
    api.listSpotiflow?.(binding).then(output => {
      if (!current || revision !== listRevision.current) return;
      if (!output.tables.every(t => sameSpotPlane(t, binding))) throw new Error("Point table belongs to a different source plane.");
      setTables(output.tables);
      if (generation.current === 0 && !alternate) setId(output.tables[0]?.id ?? "");
    }).catch(e => { if (current && revision === listRevision.current) setError(shortError(e)); });
    return () => { current = false; };
  }, [api, binding]);
  useEffect(() => {
    let current = true;
    setError(""); setBatch(null);
    if (table) api.spotiflowPoints?.(binding, table.id, block, OVERLAY_PAGE).then(value => {
      if (!current) return;
      if (!sameSpotPlane(value.table, binding) || value.table.id !== table.id || value.table.document_sha256 !== table.document_sha256 ||
          value.total !== table.point_count || value.offset !== block || value.rows.length !== Math.min(OVERLAY_PAGE, value.total - block) ||
          value.rows.some((p, i) => p.point_id !== block + i + 1 ||
            !Number.isFinite(p.x) || !Number.isFinite(p.y) || !Number.isSafeInteger(p.pixel_x) || !Number.isSafeInteger(p.pixel_y) ||
            p.pixel_x < 0 || p.pixel_x >= binding.width || p.pixel_y < 0 || p.pixel_y >= binding.height))
        throw new Error("The point page did not match the registered table.");
      setBatch(value);
    }).catch(e => { if (current) setError(shortError(e)); });
    return () => { current = false; };
  }, [api, binding, table, block]);
  useEffect(() => {
    onOverlay(activeBatch && !activeDraft ? { table: activeBatch.table, rows: activeBatch.rows, selected } : null);
    return () => onOverlay(null);
  }, [activeBatch, activeDraft, selected, onOverlay]);
  useEffect(() => {
    onPreviewOverlay?.(activeDraft);
    return () => onPreviewOverlay?.(null);
  }, [activeDraft, onPreviewOverlay]);
  const maskChannel = mask?.selection?.c, maskRevision = mask?.revision_hash, reviewEvent = mask?.review?.event_id;
  useEffect(() => {
    let current = true;
    setCounts(null);
    if (table && maskId && maskRevision) api.spotiflowCounts?.(binding, table.id, maskId, maskRevision, objectPage * TABLE_PAGE, TABLE_PAGE).then(value => {
      if (!current) return;
      if (value.table.id !== table.id || value.table.document_sha256 !== table.document_sha256 || !sameSpotPlane(value.table, binding) ||
          value.result_id !== maskId || value.revision_hash !== maskRevision || value.offset !== objectPage * TABLE_PAGE ||
          value.point_count !== table.point_count || value.point_channel !== binding.c || value.label_channel !== maskChannel ||
          !Number.isSafeInteger(value.background_count) || value.background_count < 0 || value.background_count > value.point_count ||
          !Number.isSafeInteger(value.total) || value.total < 0 || value.rows.length !== Math.min(TABLE_PAGE, value.total - value.offset) ||
          value.rows.some(r => !Number.isSafeInteger(r.object_id) || r.object_id <= 0 || !Number.isSafeInteger(r.spot_count) || r.spot_count < 0) ||
          (value.total === value.rows.length && value.rows.reduce((sum, r) => sum + r.spot_count, value.background_count) !== value.point_count)) throw new Error("Counts do not match the selected table and mask revision.");
      setCounts(value);
    }).catch(e => { if (current) setError(shortError(e)); });
    return () => { current = false; };
  }, [api, binding, table, maskId, maskRevision, maskChannel, reviewEvent, objectPage]);
  const chooseTable = (next: string) => { setId(next); setPage(0); setSelected(null); setMaskId(""); setObjectPage(0); };
  const showTable = (receipt: SpotTable) => {
    listRevision.current++;
    setTables(old => [receipt, ...old.filter(t => t.id !== receipt.id)]);
    chooseTable(receipt.id);
  };
  const locked = busy || action !== null;
  const choose = async () => {
    if (activeDraft || locked || activeOperation.current || !api.importSpotiflow || !SPOT_MODEL_NAME.test(model.trim())) return;
    activeOperation.current = true; setAction("import"); setError("");
    try {
      const receipt = await api.importSpotiflow(binding, model.trim());
      if (!alive.current || !receipt) return;
      if (!sameSpotPlane(receipt, binding)) throw new Error("The imported point table belongs to a different plane.");
      showTable(receipt);
    } catch (e) { if (alive.current) setError(shortError(e)); }
    finally { activeOperation.current = false; if (alive.current) setAction(null); }
  };
  const runNative = async (part: NativeAction) => {
    if (!native || unavailable || !status?.platform_supported || locked || activeOperation.current) return;
    if ((part === "preview" || part === "save") && !status.ready) return;
    const started = generation.current;
    const current = () => alive.current && started === generation.current;
    activeOperation.current = true; setAction(part); setNativeError("");
    try {
      if (part === "runtime" || part === "weights") {
        const response = await native.setup(part, ...modelArgs);
        if (!current() || !response) return;
        const checked = checkStatus(response);
        setStatus(checked);
        setInstallNotice("");
        if (part === "runtime" && !checked.runtime_ready)
          setNativeError("Loci couldn’t register the CPU runtime. Choose the verified Spotiflow environment again.");
        if (part === "weights" && !checked.model_ready)
          setNativeError(`Loci couldn’t verify the model. Choose the original ${spec.filename} archive.`);
      } else if (part === "preview") {
        setDraft(null); setPreviewPage(0);
        const preview = await native.preview(binding, ...modelArgs);
        if (!current()) return;
        if (!matchesModel(preview)) throw new Error("The preview does not match the selected checkpoint.");
        if (!sameSpotPlane(preview.binding, binding)) throw new Error("The preview belongs to a different source plane.");
        setDraft(preview);
      } else if (activeDraft) {
        const receipt = await native.save(binding, activeDraft.preview_id, activeDraft.preview_sha256, ...modelArgs);
        if (!current()) return;
        if (!matchesModel(receipt) || !sameSpotPlane(receipt, binding) || receipt.point_count !== activeDraft.point_count ||
            ((alternate || receipt.preview_id !== undefined || receipt.preview_sha256 !== undefined) &&
              (receipt.preview_id !== activeDraft.preview_id || receipt.preview_sha256 !== activeDraft.preview_sha256)))
          throw new Error("The saved table does not match the detection preview.");
        showTable(receipt); setDraft(null);
      }
    } catch (e) { if (current()) setNativeError(shortError(e)); }
    finally { activeOperation.current = false; if (alive.current) setAction(null); }
  };
  const install = async () => {
    if (!canPlanInstall || !planFits || !native || !status || unavailable || locked || activeOperation.current) return;
    const started = generation.current;
    const current = () => alive.current && started === generation.current;
    activeOperation.current = true;
    const control = { stopAfterPart: false, cancelPending: false };
    installControl.current = control;
    setAction("install"); setNativeError(""); setInstallNotice("");
    let installed = status;
    try {
      if (!installed.runtime_ready && native.installRuntime) {
        setInstallPart("runtime"); setInstallProgress(null);
        installed = await native.installRuntime();
        if (!current()) return;
        // The shared runtime installer reports the original archive. Recheck
        // the selected checkpoint before considering a second transfer.
        installed = checkStatus(alternate ? await native.status(checkpoint) : installed);
        if (!current()) return;
        setStatus(installed);
        if (!installed.runtime_ready && !control.stopAfterPart) throw new Error("The Spotiflow CPU runtime was not registered.");
      }
      if (!control.stopAfterPart && !status.model_ready && !installed.model_ready && native.installModel) {
        setInstallPart("weights"); setInstallProgress(null);
        installed = checkStatus(await native.installModel(...modelArgs));
        if (!current()) return;
        setStatus(installed);
      }
      if (!control.stopAfterPart && !installed.ready) throw new Error("Spotiflow setup is incomplete. Check setup and try again.");
    } catch (e) {
      if (current() && !control.stopAfterPart) setNativeError(shortError(e));
    } finally {
      installControl.current = null;
      activeOperation.current = false;
      if (alive.current) {
        if (current() && control.stopAfterPart && !installed.ready) setInstallNotice("Installation stopped. You can resume setup at any time.");
        setInstallPart(null); setInstallProgress(null); setCancellingInstall(false); setAction(null);
      }
    }
  };
  const cancelInstall = async () => {
    const control = installControl.current;
    if (!control || control.cancelPending || !native?.cancelInstall) return;
    control.stopAfterPart = true;
    control.cancelPending = true;
    setCancellingInstall(true);
    try {
      if (await native.cancelInstall()) return;
      if (alive.current && installControl.current === control) setInstallNotice("Waiting for the current step to finish.");
    } catch (e) {
      if (alive.current && installControl.current === control) setNativeError(shortError(e));
    }
    if (alive.current && installControl.current === control) {
      control.cancelPending = false;
      setCancellingInstall(false);
    }
  };
  const currentCounts = mask && counts && counts.result_id === mask.id && counts.revision_hash === mask.revision_hash &&
    counts.table.document_sha256 === table?.document_sha256 && counts.offset === objectPage * TABLE_PAGE ? counts : null;
  const localSetup = status && <>
    <p>Choose the pinned CPU runtime and the publisher’s <code>{spec.filename}</code> from release 0.6.0. Loci verifies both before use.</p>
    <div className="research-actions">
      {status.runtime_ready ? <span>CPU runtime registered</span> : <button disabled={locked} onClick={() => void runNative("runtime")}>
        {action === "runtime" ? "Setting up CPU runtime…" : "Choose CPU runtime…"}
      </button>}
      {status.model_ready ? <span>Model archive verified</span> : <button disabled={locked} onClick={() => void runNative("weights")}>
        {action === "weights" ? "Setting up model archive…" : "Choose model archive…"}
      </button>}
    </div>
  </>;
  const downloadTotal = plan ? (status?.runtime_ready ? 0 : plan.download_bytes) + archiveBytes : 0;
  const downloadProgress = installProgress?.phase === "download" && installProgress.total_bytes > 0 ? installProgress : null;
  return <section className="research-panel spotiflow-panel" aria-label="Detected points">
    <h2>{native ? "Spotiflow" : "Detected points"}</h2>
    <p>{name}, {binding.width} × {binding.height} px, series {binding.series + 1}, T {binding.t + 1}, C {binding.c + 1}, Z {binding.z + 1}</p>
    {native && <section aria-label="Spotiflow detection">
      <label>Checkpoint
        <select aria-label="Spotiflow checkpoint" value={checkpoint} disabled={locked}
          onChange={event => {
            const next = event.target.value;
            if (locked || activeOperation.current || !isSpotiflowId(next)) return;
            if (modelId === undefined) setLocalModel(next);
            onModelChange?.(next);
          }}>
          {Object.entries(SPOTIFLOW_MODELS).map(([key, item]) => <option key={key} value={key}>{item.label}</option>)}
        </select>
      </label>
      <p>{spec.version}{!status?.ready && ` · ${megabytes(spec.sizeBytes)}`}{activeDraft && ". Switching checkpoints discards this preview."}</p>
      {unavailable && <p role="status">{unavailable}</p>}
      {!unavailable && !status && (
        nativeError ? <button disabled={locked} onClick={() => { setNativeError(""); setStatusRetry(n => n + 1); }}>Check setup again</button> :
          <p role="status">Checking local Spotiflow setup…</p>
      )}
      {!unavailable && status && !status.platform_supported && <p role="status">Local Spotiflow detection requires Windows x64 or an Apple silicon Mac.</p>}
      {!unavailable && status?.platform_supported && !status.ready && <>
        {canPlanInstall && <>
          {action === "install" ? <>
            <p role="status">{cancellingInstall ? "Stopping installation…" : `${installProgress ? installPhaseLabel[installProgress.phase] : "Preparing"} ${installPart === "weights" ? "the model archive" : "the CPU runtime"}…`}</p>
            <div className="research-actions">
              <progress aria-label="Spotiflow installation" max={downloadProgress?.total_bytes ?? 1} value={downloadProgress?.completed_bytes} />
              {downloadProgress && <span>{megabytes(downloadProgress.completed_bytes)} of {megabytes(downloadProgress.total_bytes)}</span>}
              {native.cancelInstall && <button disabled={cancellingInstall} onClick={() => void cancelInstall()}>Cancel installation</button>}
            </div>
          </> : plan ? <>
            <p>{downloadTotal > 0 ? `${megabytes(downloadTotal)} download.` : "Uses the files already cached on this computer."} The detector runs on the CPU.{!alternate && " The fluo_live model is licensed under BSD-3-Clause."}</p>
            {!status.runtime_ready && <p>CPU runtime needs {megabytes(plan.required_free_bytes)} free. {megabytes(plan.available_bytes)} available.</p>}
            {!plan.platform_supported && <p role="status">This computer does not support the local Spotiflow installer.</p>}
            {plan.platform_supported && !planFits && <p role="status">{!status.runtime_ready && plan.available_bytes < plan.required_free_bytes
              ? "Free up space for the CPU runtime and check again."
              : `Free up space for the ${megabytes(archiveBytes)} checkpoint and check again.`}</p>}
            <div className="research-actions">
              <button className="research-primary" disabled={locked || !planFits} onClick={() => void install()}>{downloadTotal > 0 ? "Download and install" : "Install from cache"}</button>
              {!planFits && <button disabled={locked} onClick={retryPlan}>Check again</button>}
            </div>
          </> : planError ? <><p role="alert">{planError}</p><button disabled={locked} onClick={retryPlan}>Check again</button></>
            : <p role="status">Checking disk space…</p>}
          {installNotice && <p role="status">{installNotice}</p>}
        </>}
        {canPlanInstall ? <details><summary>Use local files</summary>{localSetup}</details> : localSetup}
      </>}
      {!unavailable && status?.ready && <>
        {!activeDraft && <div className="research-actions">
          <button className="research-primary" disabled={locked} onClick={() => void runNative("preview")}>
            {action === "preview" ? "Detecting spots…" : "Preview detections"}
          </button>
        </div>}
        <div role="status">
          {action === "preview" && <p>Track or cancel this run in Job Center.</p>}
          {activeDraft && <h3>{activeDraft.point_count.toLocaleString()} {activeDraft.point_count === 1 ? "detection" : "detections"} in preview</h3>}
        </div>
        {activeDraft && <>
          {activeDraft.rows.length > 0 && <>
            <p>Zero-based Y and X. Intensity is interpolated at each spot centre.{activeDraft.rows.length < activeDraft.point_count && ` Showing the first ${activeDraft.rows.length.toLocaleString()} detections. Saving keeps the full set.`}</p>
            <div className="spotiflow-coordinates" ref={previewScroll}><table aria-label="Spotiflow preview coordinates"><thead><tr>
              <th scope="col">Point</th><th scope="col">Y (px)</th><th scope="col">X (px)</th>
              <th scope="col" aria-label="Interpolated intensity" title="Interpolated intensity">Intensity</th>
              <th scope="col" aria-label="Detector probability" title="Detector probability">Prob.</th>
            </tr></thead><tbody>{activeDraft.rows.slice(previewPage * TABLE_PAGE, (previewPage + 1) * TABLE_PAGE).map(p => <tr key={p.point_id}>
              <td>{p.point_id}</td><td>{p.y}</td><td>{p.x}</td><td>{p.intensity}</td><td>{p.probability}</td>
            </tr>)}</tbody></table></div>
            <Pager label="Spotiflow preview" total={activeDraft.rows.length} size={TABLE_PAGE} page={previewPage} onChange={setPreviewPage} />
          </>}
          <div className="research-actions">
            <button className="research-primary" disabled={locked} onClick={() => void runNative("save")}>
              {action === "save" ? "Saving detections…" : "Save detections to study"}
            </button>
            <button disabled={locked} onClick={() => { setDraft(null); setNativeError(""); }}>Discard preview</button>
          </div>
        </>}
      </>}
      {!unavailable && nativeError && <p role="alert">{nativeError}</p>}
    </section>}
    {!activeDraft && <details open={!tables.length && (!native || Boolean(unavailable) || status?.platform_supported === false) || undefined}><summary>Import Spotiflow CLI table</summary>
      <label>Model reported by producer <input aria-label="Spotiflow model" value={model} maxLength={80} onChange={e => setModel(e.target.value)} /></label>
      <p id={csvDescriptionId}>Import a CSV whose native pixel coordinates refer to the full source plane shown above.</p>
      <button aria-describedby={csvDescriptionId} disabled={locked || !api.importSpotiflow || !SPOT_MODEL_NAME.test(model.trim())}
        onClick={() => void choose()}>Import Spotiflow CSV…</button>
    </details>}
    {error && <p role="alert">{error}</p>}
    {!activeDraft && tables.length > 0 && (tables.length > 1 || !table) && <label>Point table <select value={id} onChange={e => chooseTable(e.target.value)}>
      {!table && <option value="">Choose a saved table…</option>}
      {tables.map(t => <option key={t.id} value={t.id}>{t.model}, {t.point_count} points, {t.file_sha256.slice(0, 8)}, {t.id.slice(0, 8)}</option>)}
    </select></label>}
    {!activeDraft && table && <><h3>{table.point_count.toLocaleString()} detected points</h3>
      <p>{table.model}, CSV SHA-256 {table.file_sha256.slice(0, 12)}</p>
      {row && <section aria-label={`Point ${row.point_id} measurements`}><h3>Point {row.point_id}</h3>
        <p>Detector probability {row.detector_probability ?? "unreported"}, {table.preview_id ? "Interpolated intensity" : "Upstream intensity"} {row.upstream_intensity ?? "unreported"}</p>
        <p>Raw source value {row.raw_value ?? "unavailable"} at Y {row.pixel_y}, X {row.pixel_x}</p>
        <button disabled={busy} onClick={() => onLocate(row)}>Locate point</button></section>}
      {activeBatch && <><p>Y and X are zero-based pixel centres.</p>{table.point_count > OVERLAY_PAGE && <p>Overlay shows points {block + 1}–{block + activeBatch.rows.length}.</p>}
        <div className="spotiflow-coordinates" ref={tableScroll}><table aria-label="Detected point coordinates"><thead><tr><th>Point</th><th>Y (px)</th><th>X (px)</th></tr></thead>
          <tbody>{activeBatch.rows.slice(page * TABLE_PAGE - block, (page + 1) * TABLE_PAGE - block).map(p => <tr key={p.point_id}>
            <td><button aria-label={`Select point ${p.point_id}`} aria-pressed={p.point_id === selected} disabled={busy} onClick={() => setSelected(p.point_id)}>{p.point_id}</button></td>
            <td>{p.y_text}</td><td>{p.x_text}</td></tr>)}</tbody></table></div>
        <Pager label="Detected points" size={TABLE_PAGE} total={table.point_count} page={page} onChange={n => { setPage(n); setSelected(null); }} />
      </>}
      <h3>Counts per object</h3>
      {masks.length ? <label>Reviewed mask <select aria-label="Reviewed mask" value={mask?.id ?? ""} disabled={busy} onChange={e => { setError(""); setMaskId(e.target.value); setObjectPage(0); }}>
        <option value="">Choose a mask revision</option>{masks.map(r => <option key={r.id} value={r.id}>{r.kind}, C {(r.selection?.c ?? 0) + 1}, {r.object_count} objects, {r.revision_hash.slice(0, 8)}</option>)}</select></label> :
        <p>Review a segmentation mask on this exact plane to count detections per object.</p>}
      {currentCounts && <><p>Detection C {currentCounts.point_channel + 1}, Mask C {currentCounts.label_channel + 1}</p><p>Background: {currentCounts.background_count}, Assigned: {currentCounts.point_count - currentCounts.background_count}</p>
        <table aria-label="Points per reviewed object"><thead><tr><th>Object</th><th>Points</th></tr></thead>
        <tbody>{currentCounts.rows.map(r => <tr key={r.object_id}><td>{r.object_id}</td><td>{r.spot_count}</td></tr>)}</tbody></table>
        <Pager label="Reviewed objects" total={currentCounts.total} size={TABLE_PAGE} page={objectPage} onChange={setObjectPage} /></>}
    </>}
  </section>;
}
