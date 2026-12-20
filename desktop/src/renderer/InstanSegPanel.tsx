import { useZooSetupChange } from "./model-zoo/setup-change";
import { SegmentationPreview, type SegmentationPreviewJobs } from "./SegmentationPreview";
import { useEffect, useRef, useState } from "react";
import type { ResearchResult, ResearchSelection, ResearchSource } from "../shared/research-contracts";
import {
  INSTANSEG_ARCHIVE,
  instanSegTarget,
  type InstanSegPair,
  type InstanSegRequest,
  type InstanSegStatus,
} from "../shared/instanseg";

export interface InstanSegPanelProps {
  source: ResearchSource;
  selection: ResearchSelection;
  busy: boolean;
  getStatus: () => Promise<InstanSegStatus>;
  setup: (mode: "download" | "weights") => Promise<InstanSegStatus | null>;
  cancelDownload: () => Promise<unknown>;
  previewJobs?: SegmentationPreviewJobs;
  onRun: (request: InstanSegRequest, key: string) => Promise<InstanSegPair | null>;
  onCancel: (key: string) => Promise<unknown>;
  onOpen: (result: ResearchResult) => Promise<unknown>;
}

function acquisitionScale(source: ResearchSource): string {
  const calibration = source.metadata.levels?.find((level) => level.index === 0)?.calibration;
  if (!calibration) return "Acquisition pixel size is unknown. Inference uses the native pixel grid.";
  const axes = calibration.axes?.toUpperCase() ?? "";
  const x = calibration.spacing?.[axes.indexOf("X")];
  const y = calibration.spacing?.[axes.indexOf("Y")];
  const unit = calibration.unit;
  if (unit && unit !== "pixel" && x !== undefined && y !== undefined &&
      Number.isFinite(x) && Number.isFinite(y) && x > 0 && y > 0) {
    return `Acquisition pixel size is ${x} × ${y} ${unit === "um" ? "µm" : unit}/px (X × Y).`;
  }
  return "No physical XY pixel size is reported in the image metadata.";
}

export function InstanSegPanel({
  previewJobs, source, selection, busy, getStatus, setup, cancelDownload, onRun, onCancel, onOpen,
}: InstanSegPanelProps) {
  const [status, setStatus] = useState<InstanSegStatus | null>(null);
  const [statusAttempt, setStatusAttempt] = useState(0);
  const [extraChannels, setExtraChannels] = useState<number[]>([]);
  const [pending, setPending] = useState<"download" | "weights" | "run" | "open" | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const [outcome, setOutcome] = useState("");
  const [error, setError] = useState("");
  const [staged, setStaged] = useState<{ target: string; pair: InstanSegPair } | null>(null);
  const active = useRef<{ key?: string } | null>(null);
  const cancelPending = useRef(false);
  useZooSetupChange("instanseg-fluorescence", pending !== null, () => setStatusAttempt(n => n + 1));

  useEffect(() => {
    let current = true;
    void getStatus().then((result) => {
      if (current) setStatus(result);
    }).catch((failure: unknown) => {
      if (current) setError(failure instanceof Error ? failure.message : "Could not verify InstanSeg setup.");
    });
    return () => { current = false; };
  }, [getStatus, statusAttempt]);

  const channelName = (channel: number) => {
    const name = source.metadata.channel_names?.[channel];
    return name ? `Channel ${channel + 1}, ${name}` : `Channel ${channel + 1}`;
  };
  const channels = [selection.c, ...extraChannels.filter((channel) => channel !== selection.c)];
  const target = instanSegTarget(source, selection, channels);
  const targetKey = typeof target === "string" ? null : JSON.stringify(target);
  const saved = staged?.target === targetKey ? staged.pair : null;
  const parameters = saved?.nuclei.instanseg.parameters;
  const locked = busy || pending !== null;

  async function perform(part: NonNullable<typeof pending>, result?: ResearchResult) {
    if (locked || active.current) return;
    if (part === "run" && (typeof target === "string" || !status?.ready)) return;
    const operation = part === "run" ? { key: `instanseg-run:${crypto.randomUUID()}` } : {};
    active.current = operation;
    setPending(part);
    setError("");
    setOutcome("");
    try {
      if (part === "open") {
        if (result) await onOpen(result);
      } else if (part === "run" && typeof target !== "string" && operation.key) {
        setStaged(null);
        const pair = await onRun(target, operation.key);
        if (pair) setStaged({ target: JSON.stringify(target), pair });
        else if (cancelPending.current) setOutcome("Segmentation cancelled.");
      } else if (part === "download" || part === "weights") {
        const result = await setup(part);
        if (result) setStatus(result);
        else if (cancelPending.current) setOutcome("Download cancelled.");
      }
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "InstanSeg could not complete the action.");
    } finally {
      active.current = null;
      cancelPending.current = false;
      setPending(null);
      setCancelling(false);
    }
  }

  async function cancel() {
    const operation = active.current;
    if (!operation || cancelPending.current) return;
    cancelPending.current = true;
    setCancelling(true);
    try {
      if (pending === "download") await cancelDownload();
      else if (operation.key) await onCancel(operation.key);
    } catch (failure) {
      if (active.current === operation) {
        cancelPending.current = false;
        setCancelling(false);
        setError(failure instanceof Error ? failure.message : "Could not cancel InstanSeg.");
      }
    }
  }

  return (
    <section className="research-panel instanseg-panel" aria-label="InstanSeg nuclei and cells">
      <h2>InstanSeg nuclei and cells</h2>
      <p>Segment a 2D fluorescence region on local CPU. Review nuclear and whole-cell labels separately.</p>

      <h3>Local model</h3>
      <div role="status">
        {!status && !error && <p>Checking local setup…</p>}
        {status && !status.runtime_ready && <p>The pinned InstanSeg CPU runtime is unavailable in this app.</p>}
        {status?.ready && <p>CPU runtime ready. InstanSeg model verified.</p>}
        {status?.model_present && !status.model_ready && <p>The installed model failed verification.</p>}
      </div>
      {!status && error && (
        <button type="button" disabled={locked} onClick={() => {
          setError("");
          setStatusAttempt((attempt) => attempt + 1);
        }}>Check setup again</button>
      )}
      {status?.runtime_ready && !status.model_ready && (
        <>
          <p>Official fluorescence model <code>{INSTANSEG_ARCHIVE}</code> (19,173,946 bytes, Apache-2.0) from GitHub.</p>
          <div className="research-actions">
            <button type="button" disabled={locked} onClick={() => void perform("download")}>
              {pending === "download" ? "Downloading model…" : "Download model"}
            </button>
            <button type="button" disabled={locked} onClick={() => void perform("weights")}>
              {pending === "weights" ? "Verifying model ZIP…" : "Choose model ZIP…"}
            </button>
            {pending === "download" && (
              <button type="button" disabled={cancelling} onClick={() => void cancel()}>
                {cancelling ? "Cancelling…" : "Cancel download"}
              </button>
            )}
          </div>
        </>
      )}

      <h3>Region and channels</h3>
      <p>{source.name}, Series {(source.metadata.selected_series ?? 0) + 1}, T {selection.t + 1}, Z {selection.z + 1}</p>
      <p>
        {selection.width} × {selection.height} px, X {selection.x + 1}–{selection.x + selection.width},
        {" "}Y {selection.y + 1}–{selection.y + selection.height}
      </p>
      <p>{acquisitionScale(source)}</p>
      <p>First input follows the displayed channel ({channelName(selection.c)}).</p>
      {Array.from({ length: source.metadata.dimensions?.c ?? 0 }, (_, channel) => channel)
        .filter((channel) => channel !== selection.c)
        .map((channel) => (
          <label className="research-check" key={channel}>
            <input
              type="checkbox"
              checked={extraChannels.includes(channel)}
              disabled={locked}
              onChange={(event) => {
                const checked = event.currentTarget.checked;
                setExtraChannels((previous) => checked
                  ? [...previous, channel]
                  : previous.filter((index) => index !== channel));
              }}
            />
            <span>{channelName(channel)}</span>
          </label>
        ))}
      {channels.length > 1 && <p>Input order, {channels.map((channel) => channel + 1).join(", ")}</p>}
      <p>Both results measure the selected channels from this slice in their original intensity units.</p>
      {typeof target === "string" && <p role="status">{target}</p>}

      {previewJobs && typeof target !== "string" && <SegmentationPreview jobs={previewJobs} model="instanseg" request={target} disabled={locked || !status?.ready}/>}
      <div className="research-actions">
        <button
          type="button"
          className="research-primary"
          disabled={locked || !status?.ready || typeof target === "string"}
          onClick={() => void perform("run")}
        >{pending === "run" ? "Segmenting on CPU…" : "Run and save both label layers"}</button>
        {pending === "run" && (
          <button type="button" disabled={cancelling} onClick={() => void cancel()}>
            {cancelling ? "Cancelling…" : "Cancel segmentation"}
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {outcome && <p role="status">{outcome}</p>}

      {saved && (
        <section aria-label="Saved InstanSeg pair">
          <p role="status">Saved {saved.nuclei.object_count} nuclear and {saved.cells.object_count} whole-cell instances.</p>
          <div className="research-actions">
            <button type="button" disabled={locked} onClick={() => void perform("open", saved.nuclei)}>Open nuclear labels</button>
            <button type="button" disabled={locked} onClick={() => void perform("open", saved.cells)}>Open whole-cell labels</button>
          </div>
        </section>
      )}

      <details>
        <summary>Model and measurement details</summary>
        <p>
          InstanSeg 0.1.1 normalizes each selected channel for inference on CPU.
          If acquisition calibration supports resampling, labels are returned to the original pixel grid.
          The result receipt records normalization, scale, and model identity.
        </p>
        {parameters && (
          <>
            <p>
              Inference grid, {parameters.working_shape_yx[1]} × {parameters.working_shape_yx[0]} px
              {" "}({parameters.resampled_for_inference ? "resampled" : "native"}).
            </p>
            <p>Per-channel normalization windows (0.1–99.9th percentiles)</p>
            <ul>
              {parameters.channel_percentile_windows.map(([low, high], index) => (
                <li key={channels[index]}>{channelName(channels[index])}, {low}–{high}</li>
              ))}
            </ul>
          </>
        )}
        <p>Nuclear and whole-cell instance IDs belong to their respective layers.</p>
      </details>
    </section>
  );
}
