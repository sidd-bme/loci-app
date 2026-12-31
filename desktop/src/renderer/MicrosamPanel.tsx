import { useZooSetupChange } from "./model-zoo/setup-change";
import { LARGE_REPLAY_NOTE, MICROSAM_FAMILY, MICROSAM_OPTIONS } from "../shared/microsam-zoo-family";
import "./MicrosamPanel.css";
import { sameBox, type BoxMask, type BoxMaskLayer } from "./microsam-comparison";
import { MicrosamMasks } from "./MicrosamMasks";
import { SegmentationPreview, type SegmentationPreviewJobs } from "./SegmentationPreview";
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import {
  checkedMicrosamResult, isMicrosamId, MICROSAM_ID, MICROSAM_VARIANTS, microsamIsEM, microsamPlane, validMicrosamBox,
  type MicrosamBox, type MicrosamId, type MicrosamRequest, type MicrosamStatus,
} from "../shared/microsam";
import type { ResearchResult, ResearchSelection, ResearchSource } from "../shared/research-contracts";

interface Props {
  source: ResearchSource;
  selection: ResearchSelection;
  box: MicrosamBox | null;
  drawing: boolean;
  busy: boolean;
  modelId?: MicrosamId;
  onModelChange?: (id: MicrosamId) => void;
  getStatus: () => Promise<MicrosamStatus>;
  setup: (mode: "download" | "weights") => Promise<MicrosamStatus | null>;
  cancelDownload: () => Promise<boolean>;
  onBox: (box: MicrosamBox) => void;
  onDraw: () => void;
  onFocusBox?: () => void;
  previewJobs?: SegmentationPreviewJobs;
  onMaskLayer?: (layer: BoxMaskLayer | null) => void;
  onRun: (request: MicrosamRequest, key: string) => Promise<ResearchResult | null>;
  onCancel: (key: string) => Promise<void>;
  onOpen: (result: ResearchResult, request: MicrosamRequest) => Promise<void>;
  onHandoff: () => void;
}

const boxFields = ["X start", "Y start", "X end", "Y end"] as const;

let pendingRadioFocus: MicrosamId | null = null;

function formatCheckpointSize(bytes: number): string {
  if (bytes >= 1_000_000_000) return `${(bytes / 1_000_000_000).toFixed(2)} GB`;
  const megabytes = bytes / 1_000_000;
  return `${megabytes >= 100 ? Math.round(megabytes) : megabytes.toFixed(1)} MB`;
}

function matchesMicrosamStatus(value: unknown, expectedModelId: MicrosamId): value is MicrosamStatus {
  if (!value || typeof value !== "object") return false;
  const status = value as Partial<MicrosamStatus>;
  return (
    status.model_id === expectedModelId &&
    typeof status.runtime_ready === "boolean" &&
    typeof status.model_ready === "boolean" &&
    typeof status.ready === "boolean" &&
    status.ready === (status.runtime_ready && status.model_ready)
  );
}

export function MicrosamPanel({
  previewJobs, onMaskLayer, source, selection, box, drawing, busy, modelId, onModelChange, getStatus, setup, cancelDownload,
  onBox, onDraw, onFocusBox, onRun, onCancel, onOpen, onHandoff,
}: Props) {
  const activeModelId: MicrosamId = isMicrosamId(modelId) ? modelId : MICROSAM_ID;
  const variant = MICROSAM_VARIANTS[activeModelId];
  const em = microsamIsEM(activeModelId);
  const modelOptions = MICROSAM_OPTIONS.filter(item => item.em === em);
  const channel = `Channel ${selection.c + 1}`;
  const channelName = source.metadata.channel_names?.[selection.c]?.trim();
  const sizeLabel = formatCheckpointSize(variant.sizeBytes);
  const modelLabelId = useId();
  const modelDetailId = useId();

  const [status, setStatus] = useState<MicrosamStatus | null>(null);
  const [statusAttempt, setStatusAttempt] = useState(0);
  const [statusErrorState, setStatusErrorState] = useState<{ modelId: MicrosamId; message: string } | null>(null);
  const [errorState, setErrorState] = useState<{ modelId: MicrosamId; message: string } | null>(null);
  const [noticeState, setNoticeState] = useState<{ modelId: MicrosamId; message: string } | null>(null);
  const [pending, setPending] = useState<"download" | "weights" | "run" | "open" | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [previewMask, setPreviewMask] = useState<BoxMask | null>(null);
  useZooSetupChange(activeModelId, pending !== null || previewing, () => setStatusAttempt(n => n + 1));
  const [saved, setSaved] = useState<{ modelId: MicrosamId; result: ResearchResult; request: MicrosamRequest } | null>(null);
  const active = useRef<{ key: string | null; modelId: MicrosamId; cancelled: boolean } | null>(null);
  const mountedRef = useRef(true);
  const liveModelRef = useRef(activeModelId);
  liveModelRef.current = activeModelId;
  const getStatusRef = useRef(getStatus);
  getStatusRef.current = getStatus;
  const radioRefs = useRef<Partial<Record<MicrosamId, HTMLButtonElement | null>>>({});

  const statusError = statusErrorState?.modelId === activeModelId ? statusErrorState.message : "";
  const error = errorState?.modelId === activeModelId ? errorState.message : "";
  const notice = noticeState?.modelId === activeModelId ? noticeState.message : "";

  const setStatusError = (message: string, targetModelId: MicrosamId = activeModelId) =>
    setStatusErrorState(message ? { modelId: targetModelId, message } : null);
  const setError = (message: string, targetModelId: MicrosamId = activeModelId) =>
    setErrorState(message ? { modelId: targetModelId, message } : null);
  const setNotice = (message: string, targetModelId: MicrosamId = activeModelId) =>
    setNoticeState(message ? { modelId: targetModelId, message } : null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useLayoutEffect(() => {
    if (pendingRadioFocus === activeModelId) {
      pendingRadioFocus = null;
      radioRefs.current[activeModelId]?.focus();
    }
  }, [activeModelId]);

  useEffect(() => {
    if (active.current && active.current.modelId !== activeModelId) {
      active.current = null;
      setPending(null);
      setCancelling(false);
    }
    setPreviewing(false);
    setStatus(null);
    setStatusError("");
    setError("");
    setNotice("");
    setSaved(null);
  }, [activeModelId]);

  useEffect(() => {
    let current = true;
    setStatus(null);
    setStatusError("");
    void getStatusRef.current().then(value => {
      if (!current || !mountedRef.current || liveModelRef.current !== activeModelId) return;
      if (!matchesMicrosamStatus(value, activeModelId)) {
        setStatus(null);
        setStatusError(`The µSAM setup status does not match ${variant.name} (${variant.file}).`);
        return;
      }
      setStatus(value);
    }).catch(failure => {
      if (!current || !mountedRef.current || liveModelRef.current !== activeModelId) return;
      setStatus(null);
      setStatusError(failure instanceof Error ? failure.message : "Could not check µSAM setup.");
    });
    return () => { current = false; };
  }, [activeModelId, statusAttempt, variant.name, variant.file]);

  const activeStatus = matchesMicrosamStatus(status, activeModelId) ? status : null;
  const plane = microsamPlane(source, selection);
  const request: MicrosamRequest | null = typeof plane !== "string" && validMicrosamBox(box, plane)
    ? activeModelId === MICROSAM_ID
      ? { source_id: source.id, source_sha256: source.sha256, selection: plane, box_xyxy: box }
      : { source_id: source.id, source_sha256: source.sha256, selection: plane, box_xyxy: box, model_id: activeModelId }
    : null;
  const boxKey = JSON.stringify([source.id, source.sha256, selection.c, selection.t, selection.z, selection.z_stop, selection.level, box]);
  useLayoutEffect(() => { setPreviewMask(null); }, [boxKey, activeModelId]);
  const mask = request && previewMask && previewMask.model === activeModelId && sameBox(previewMask.request, request)
    ? previewMask : null;
  const displayed =
    saved &&
    request &&
    saved.modelId === activeModelId &&
    saved.result.microsam?.model === activeModelId &&
    (!mask || saved.result.microsam.mask_sha256 === mask.digest) && sameBox(saved.request, request)
      ? saved
      : null;
  const locked = busy || pending !== null;
  const actionLocked = locked || previewing;
  const selectionLocked = actionLocked || drawing;

  function selectModel(nextId: MicrosamId) {
    if (selectionLocked || !onModelChange || nextId === activeModelId) return;
    onModelChange(nextId);
  }

  function handleModelKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (selectionLocked || !onModelChange) return;
    if (!["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "Home", "End"].includes(event.key)) return;
    const currentIndex = modelOptions.findIndex(option => option.id === activeModelId);
    const backwards = event.key === "ArrowLeft" || event.key === "ArrowUp";
    const nextIndex = event.key === "Home"
      ? 0
      : event.key === "End"
        ? modelOptions.length - 1
        : (currentIndex + (backwards ? modelOptions.length - 1 : 1)) % modelOptions.length;
    const nextId = modelOptions[nextIndex].id;
    event.preventDefault();
    radioRefs.current[nextId]?.focus();
    if (nextId !== activeModelId) {
      pendingRadioFocus = nextId;
      onModelChange(nextId);
      queueMicrotask(() => {
        if (pendingRadioFocus === nextId) pendingRadioFocus = null;
      });
    }
  }

  async function perform(part: NonNullable<typeof pending>) {
    if (actionLocked || active.current) return;
    if (part === "run" && (!request || !activeStatus?.ready || drawing)) return;
    if (part === "open" && (!displayed || drawing)) return;
    if ((part === "download" || part === "weights") && drawing) return;
    const operationModelId = activeModelId;
    const operationRequest = part === "run"
      ? request && mask ? { ...request, expected_mask_sha256: mask.digest } : request
      : part === "open" ? displayed?.request ?? null : null;
    const operation = {
      key: part === "run" ? `microsam-run:${crypto.randomUUID()}` : null,
      modelId: operationModelId,
      cancelled: false,
    };
    const isCurrent = () =>
      mountedRef.current && liveModelRef.current === operationModelId && active.current === operation;
    active.current = operation;
    setPending(part); setError(""); setNotice("");
    try {
      if (part === "run" && operationRequest && operation.key) {
        setSaved(null);
        const result = await onRun(operationRequest, operation.key);
        if (!isCurrent()) return;
        if (result) {
          setSaved({ modelId: operationModelId, result: checkedMicrosamResult(result, operationRequest), request: operationRequest });
        } else if (operation.cancelled) setNotice("Box prompt cancelled.");
      } else if (part === "open" && displayed) {
        await onOpen(displayed.result, displayed.request);
      } else if (part === "download" || part === "weights") {
        const next = await setup(part);
        if (!isCurrent()) return;
        if (next) {
          if (!matchesMicrosamStatus(next, operationModelId)) {
            setError(`The µSAM setup status does not match ${variant.name} (${variant.file}).`);
          } else {
            setStatus(next);
          }
        } else if (operation.cancelled) setNotice("Download cancelled.");
      }
    } catch (failure) {
      if (!isCurrent()) return;
      if (part === "download" && operation.cancelled) setNotice("Download cancelled.");
      else if (part === "run" && operation.cancelled && failure instanceof Error && /cancel(?:led|ed)/i.test(failure.message))
        setNotice("Box prompt cancelled.");
      else setError(failure instanceof Error ? failure.message : "µSAM could not complete the action.");
    } finally {
      if (active.current === operation) {
        active.current = null;
        if (mountedRef.current) {
          setPending(null);
          setCancelling(false);
        }
      }
    }
  }

  async function cancel() {
    const operation = active.current;
    if (!operation || operation.cancelled) return;
    operation.cancelled = true;
    setCancelling(true);
    try {
      if (operation.key) await onCancel(operation.key);
      else if (!await cancelDownload() && active.current === operation && mountedRef.current) {
        operation.cancelled = false; setCancelling(false);
      }
    } catch (failure) {
      if (active.current === operation && mountedRef.current) {
        operation.cancelled = false; setCancelling(false);
        setError(failure instanceof Error ? failure.message : "Could not cancel µSAM.");
      }
    }
  }

  return <section className="research-panel microsam-panel" aria-label="µSAM box prompt">
    <h2 className="sr-only">µSAM box prompt</h2>
    <p className="microsam-source">{source.name}, {channel}{channelName && channelName !== channel ? `, ${channelName}` : ""}
      {", "}Z {selection.z + 1}, T {selection.t + 1}</p>

    {typeof plane === "string" ? <p role="status">{plane}</p> : <>
      {onModelChange && (
        <div className="microsam-model-picker">
          <label className="microsam-model-label">Microscopy
            <select value={em ? "em" : "lm"} disabled={selectionLocked}
              onChange={event => {
                const nextEM = event.currentTarget.value === "em";
                const next = MICROSAM_OPTIONS.find(item => item.em === nextEM && item.name === variant.name);
                if (next) selectModel(next.id);
              }}>
              <option value="lm">Light microscopy</option>
              <option value="em">Electron microscopy</option>
            </select>
          </label>
          <span className="microsam-model-label" id={modelLabelId}>Model size</span>
          <div
            className="microsam-model-segmented"
            role="radiogroup"
            aria-labelledby={modelLabelId}
            aria-describedby={modelDetailId}
            onKeyDown={handleModelKeyDown}
          >
            {modelOptions.map(({ id, label }) => {
              const selected = id === activeModelId;
              return (
                <button
                  key={id}
                  ref={node => { radioRefs.current[id] = node; }}
                  type="button"
                  className="microsam-model-option"
                  role="radio"
                  aria-checked={selected}
                  tabIndex={selected ? 0 : -1}
                  disabled={selectionLocked}
                  onClick={() => selectModel(id)}
                >
                  {label}
                </button>
              );
            })}
          </div>
          <p className="microsam-model-meta" id={modelDetailId}>
            <span>{variant.name}</span>
            <code>{variant.file}</code>
            <span>{sizeLabel}</span>
          </p>
          {activeModelId === "micro-sam-vit-l-lm" && (
            <p className="microsam-model-note">
              {LARGE_REPLAY_NOTE}
            </p>
          )}
        </div>
      )}

      {em && <p className="microsam-model-note">
        EM organelles · {MICROSAM_FAMILY[activeModelId].artifact} v3. Box one mitochondrion or nucleus on a single section.
      </p>}
      {!onModelChange && activeModelId === "micro-sam-vit-l-lm" && (
        <p className="microsam-model-note">
          {LARGE_REPLAY_NOTE}
        </p>
      )}

      <div role="status" className="microsam-setup">
        {!activeStatus && !statusError && <p>Checking local {variant.name} setup…</p>}
        {activeStatus && !activeStatus.runtime_ready && <p>The verified µSAM CPU runtime is unavailable in this app.</p>}
        {activeStatus?.ready && (
          <p>
            {activeModelId === MICROSAM_ID
              ? "Light microscopy checkpoint ready."
              : `${variant.name} ${em ? "electron" : "light"} microscopy checkpoint (${variant.file}) ready.`}
          </p>
        )}
        {pending === "download" && <p>Downloading and verifying {variant.file}…</p>}
        {pending === "weights" && <p>Verifying {variant.file}…</p>}
        {notice && <p>{notice}</p>}
      </div>
      {statusError && <div><p role="alert">{statusError}</p>
        <button type="button" disabled={actionLocked} onClick={() => { setStatusError(""); setStatusAttempt(n => n + 1); }}>Retry setup check</button>
      </div>}
      {activeStatus?.runtime_ready && !activeStatus.model_ready && <>
        <p>The {sizeLabel} {variant.name} checkpoint (<code>{variant.file}</code>) from BioImage.IO is licensed CC BY 4.0. Inference runs locally after setup.</p>
        <div className="research-actions">
          <button type="button" disabled={selectionLocked} onClick={() => void perform("download")}>Download checkpoint ({sizeLabel})</button>
          <button type="button" disabled={selectionLocked} onClick={() => void perform("weights")}>Choose checkpoint</button>
          {pending === "download" && <button type="button" disabled={cancelling} onClick={() => void cancel()}>
            {cancelling ? "Cancelling…" : "Cancel download"}
          </button>}
        </div>
      </>}

      <div className="research-actions">
        <button type="button" onClick={onDraw} disabled={actionLocked} aria-pressed={drawing}>
          {drawing ? "Cancel drawing" : "Draw box"}
        </button>
        {onFocusBox && box && !drawing && <button type="button" onClick={onFocusBox} disabled={actionLocked}>Focus box</button>}
      </div>
      {box && <p className="microsam-coordinates">{`XYXY [${box.join(", ")}], zero-based pixel centres`}</p>}
      {!box && !drawing && <p>Draw around one object or enter its zero-based XYXY pixel coordinates.</p>}
      {drawing && <p role="status">Drag a rectangle around the object. Press Escape to cancel.</p>}
      <details><summary>Enter box coordinates</summary>
        <form key={box?.join(",") ?? "new"} onSubmit={e => {
          e.preventDefault();
          if (actionLocked || drawing) return;
          const values = new FormData(e.currentTarget);
          const coordinates = boxFields.map(field => {
            const value = values.get(field);
            return typeof value === "string" && value.trim() ? Number(value) : NaN;
          });
          if (!validMicrosamBox(coordinates, plane)) {
            setError("Enter ordered start and end coordinates within the native plane.");
            return;
          }
          const editor = e.currentTarget.closest("details");
          if (editor) {
            editor.open = false;
            editor.querySelector("summary")?.focus();
          }
          setError(""); setNotice(""); onBox(coordinates);
        }}>
          <div className="research-grid">
            {boxFields.map((field, i) => <label key={field}>{field}
              <input name={field} type="number" step={1} min={0} max={(i % 2 ? plane.height : plane.width) - 1}
                defaultValue={box?.[i]} required disabled={actionLocked || drawing}/>
            </label>)}
          </div>
          <button type="submit" disabled={actionLocked || drawing}>Apply box</button>
        </form>
      </details>

      {previewJobs && request && (
        <SegmentationPreview
          key={boxKey + activeModelId}
          onBoxMask={onMaskLayer ? next => {
            setPreviewMask(next);
            if (!next) setSaved(null);
          } : undefined}
          jobs={previewJobs}
          model="microsam"
          request={request}
          disabled={locked || drawing || !activeStatus?.ready}
          onActiveChange={setPreviewing}
        />
      )}
      {onMaskLayer && request && <MicrosamMasks key={boxKey + (em ? "em" : "lm")} mask={mask} selected={activeModelId}
        onLayer={onMaskLayer} locked={actionLocked || drawing} />}
      <div className="research-actions">
        <button type="button" className="research-primary" disabled={actionLocked || drawing || !request || !activeStatus?.ready}
          onClick={() => void perform("run")}>{pending === "run" ? "Running box prompt…" : mask ? `Save ${em ? "EM " : ""}${MICROSAM_FAMILY[activeModelId].label} mask` : "Run box prompt"}</button>
        {pending === "run" && <button type="button" disabled={cancelling} onClick={() => void cancel()}>
          {cancelling ? "Cancelling…" : "Cancel box prompt"}
        </button>}
      </div>
      {displayed && <div role="group" aria-label="Saved µSAM result">
        <p role="status">{displayed.result.object_count ? "Mask saved. Review the predicted boundary on the source." : "Empty mask saved. Draw another box to try again."}</p>
        <button type="button" onClick={() => void perform("open")} disabled={actionLocked || drawing}>Open saved mask</button>
      </div>}
    </>}
    {error && <p role="alert">{error}</p>}
    {!em && <button type="button" disabled={actionLocked || drawing} onClick={onHandoff}>Open standalone TIFF handoff</button>}
  </section>;
}
