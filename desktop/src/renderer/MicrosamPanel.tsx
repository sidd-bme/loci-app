import { SegmentationPreview, type SegmentationPreviewJobs } from "./SegmentationPreview";
import { useEffect, useRef, useState } from "react";
import {
  checkedMicrosamResult, microsamPlane, validMicrosamBox,
  type MicrosamBox, type MicrosamRequest, type MicrosamStatus,
} from "../shared/microsam";
import type { ResearchResult, ResearchSelection, ResearchSource } from "../shared/research-contracts";

interface Props {
  source: ResearchSource;
  selection: ResearchSelection;
  box: MicrosamBox | null;
  drawing: boolean;
  busy: boolean;
  getStatus: () => Promise<MicrosamStatus>;
  setup: (mode: "download" | "weights") => Promise<MicrosamStatus | null>;
  cancelDownload: () => Promise<boolean>;
  onBox: (box: MicrosamBox) => void;
  onDraw: () => void;
  previewJobs?: SegmentationPreviewJobs;
  onRun: (request: MicrosamRequest, key: string) => Promise<ResearchResult | null>;
  onCancel: (key: string) => Promise<void>;
  onOpen: (result: ResearchResult, request: MicrosamRequest) => Promise<void>;
  onHandoff: () => void;
}

const boxFields = ["X start", "Y start", "X end", "Y end"] as const;

export function MicrosamPanel({
  previewJobs, source, selection, box, drawing, busy, getStatus, setup, cancelDownload,
  onBox, onDraw, onRun, onCancel, onOpen, onHandoff,
}: Props) {
  const [status, setStatus] = useState<MicrosamStatus | null>(null);
  const [statusAttempt, setStatusAttempt] = useState(0);
  const [statusError, setStatusError] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pending, setPending] = useState<"download" | "weights" | "run" | "open" | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [saved, setSaved] = useState<{ result: ResearchResult; request: MicrosamRequest } | null>(null);
  const active = useRef<{ key: string | null; cancelled: boolean } | null>(null);

  useEffect(() => {
    let current = true;
    void getStatus().then(value => {
      if (current) setStatus(value);
    }).catch(failure => {
      if (current) setStatusError(failure instanceof Error ? failure.message : "Could not check µSAM setup.");
    });
    return () => { current = false; };
  }, [getStatus, statusAttempt]);

  const plane = microsamPlane(source, selection);
  const request = typeof plane !== "string" && validMicrosamBox(box, plane)
    ? { source_id: source.id, source_sha256: source.sha256, selection: plane, box_xyxy: box }
    : null;
  const displayed = saved && request && JSON.stringify(saved.request) === JSON.stringify(request) ? saved : null;
  const locked = busy || pending !== null;

  async function perform(part: NonNullable<typeof pending>) {
    if (locked || active.current || (part === "run" && (!request || !status?.ready || drawing))) return;
    const operation = { key: part === "run" ? `microsam-run:${crypto.randomUUID()}` : null, cancelled: false };
    active.current = operation;
    setPending(part); setError(""); setNotice("");
    try {
      if (part === "run" && request && operation.key) {
        setSaved(null);
        const result = await onRun(request, operation.key);
        if (result) setSaved({ result: checkedMicrosamResult(result, request), request });
        else if (operation.cancelled) setNotice("Box prompt cancelled.");
      } else if (part === "open" && displayed) {
        await onOpen(displayed.result, displayed.request);
      } else if (part === "download" || part === "weights") {
        const next = await setup(part);
        if (next) setStatus(next);
        else if (operation.cancelled) setNotice("Download cancelled.");
      }
    } catch (failure) {
      if (part === "download" && operation.cancelled) setNotice("Download cancelled.");
      else if (part === "run" && operation.cancelled && failure instanceof Error && /cancel(?:led|ed)/i.test(failure.message))
        setNotice("Box prompt cancelled.");
      else setError(failure instanceof Error ? failure.message : "µSAM could not complete the action.");
    } finally {
      active.current = null; setPending(null); setCancelling(false);
    }
  }

  async function cancel() {
    const operation = active.current;
    if (!operation || operation.cancelled) return;
    operation.cancelled = true;
    setCancelling(true);
    try {
      if (operation.key) await onCancel(operation.key);
      else if (!await cancelDownload() && active.current === operation) {
        operation.cancelled = false; setCancelling(false);
      }
    } catch (failure) {
      if (active.current === operation) {
        operation.cancelled = false; setCancelling(false);
        setError(failure instanceof Error ? failure.message : "Could not cancel µSAM.");
      }
    }
  }

  return <section className="research-panel" aria-label="µSAM box prompt">
    <h2>µSAM box prompt</h2>
    <p>Draw around one object on a native microscopy plane.</p>
    <p>{source.name}, Channel {selection.c + 1}{source.metadata.channel_names?.[selection.c] ? `, ${source.metadata.channel_names[selection.c]}` : ""}
      {", "}Z {selection.z + 1}, T {selection.t + 1}</p>

    {typeof plane === "string" ? <p role="status">{plane}</p> : <>
      <div className="research-actions">
        <button type="button" onClick={onDraw} disabled={locked} aria-pressed={drawing}>
          {drawing ? "Cancel drawing" : "Draw box"}
        </button>
      </div>
      <p>{box ? `XYXY [${box.join(", ")}], zero-based pixel centres`
        : "Use the image or enter zero-based XYXY pixel-centre bounds."}</p>
      {drawing && <p role="status">Drag a rectangle around the object. Press Escape to cancel.</p>}
      <details><summary>Enter box coordinates</summary>
        <form key={box?.join(",") ?? "new"} onSubmit={e => {
          e.preventDefault();
          if (locked || drawing) return;
          const values = new FormData(e.currentTarget);
          const coordinates = boxFields.map(field => {
            const value = values.get(field);
            return typeof value === "string" && value.trim() ? Number(value) : NaN;
          });
          if (!validMicrosamBox(coordinates, plane)) {
            setError("Enter ordered start and end coordinates within the native plane.");
            return;
          }
          setError(""); setNotice(""); onBox(coordinates);
        }}>
          <div className="research-grid">
            {boxFields.map((field, i) => <label key={field}>{field}
              <input name={field} type="number" step={1} min={0} max={(i % 2 ? plane.height : plane.width) - 1}
                defaultValue={box?.[i]} required disabled={locked || drawing}/>
            </label>)}
          </div>
          <button type="submit" disabled={locked || drawing}>Apply box</button>
        </form>
      </details>

      <div role="status">
        {!status && !statusError && <p>Checking local setup…</p>}
        {status && !status.runtime_ready && <p>The verified µSAM CPU runtime is unavailable in this app.</p>}
        {status?.ready && <p>Light microscopy checkpoint ready.</p>}
        {pending === "download" && <p>Downloading and verifying the checkpoint…</p>}
        {notice && <p>{notice}</p>}
      </div>
      {statusError && <div><p role="alert">{statusError}</p>
        <button type="button" disabled={locked} onClick={() => { setStatusError(""); setStatusAttempt(n => n + 1); }}>Retry setup check</button>
      </div>}
      {status?.runtime_ready && !status.model_ready && <>
        <p>The 375 MB checkpoint from BioImage.IO is licensed CC BY 4.0. Inference runs locally after setup.</p>
        <div className="research-actions">
          <button type="button" disabled={locked} onClick={() => void perform("download")}>Download checkpoint (375 MB)</button>
          <button type="button" disabled={locked} onClick={() => void perform("weights")}>Choose checkpoint</button>
          {pending === "download" && <button type="button" disabled={cancelling} onClick={() => void cancel()}>
            {cancelling ? "Cancelling…" : "Cancel download"}
          </button>}
        </div>
      </>}
      {previewJobs && request && <SegmentationPreview jobs={previewJobs} model="microsam" request={request} disabled={locked || drawing || !status?.ready}/>}
      <div className="research-actions">
        <button type="button" className="research-primary" disabled={locked || drawing || !request || !status?.ready}
          onClick={() => void perform("run")}>{pending === "run" ? "Running box prompt…" : "Run box prompt"}</button>
        {pending === "run" && <button type="button" disabled={cancelling} onClick={() => void cancel()}>
          {cancelling ? "Cancelling…" : "Cancel box prompt"}
        </button>}
      </div>
      {displayed && <div role="group" aria-label="Saved µSAM result">
        <p role="status">{displayed.result.object_count ? "Mask saved. Review the predicted boundary on the source." : "Empty mask saved. Draw another box to try again."}</p>
        <button type="button" onClick={() => void perform("open")} disabled={locked || drawing}>Open saved mask</button>
      </div>}
    </>}
    {error && <p role="alert">{error}</p>}
    <button type="button" disabled={locked || drawing} onClick={onHandoff}>Open standalone TIFF handoff</button>
  </section>;
}
