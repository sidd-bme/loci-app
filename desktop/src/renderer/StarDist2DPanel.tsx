import { useZooSetupChange } from "./model-zoo/setup-change";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type {
  ResearchDesktopApi,
  ResearchResult,
  ResearchSelection,
  ResearchSource,
} from "../shared/research-contracts";
import {
  STARDIST2D_DEFAULT_ID,
  STARDIST2D_MODELS,
  isStarDist2DId,
  type StarDist2DId,
  STARDIST2D_PILOT_EDGE,
  checkedStarDist2DStatus,
  stardist2DTarget,
  type StarDist2DPreviewResult,
  type StarDist2DRequest,
  type StarDist2DSelection,
  type StarDist2DStatus,
} from "../shared/stardist2d";
import { STAR_CHOICES } from "../shared/stardist-zoo-family";
import { ManagedModelSetupControl } from "./ManagedModelSetupControl";

export function StarDist2DPanel({
  modelId = STARDIST2D_DEFAULT_ID, onModelChange, api,
  source,
  selection,
  busy,
  selected,
  onChannel,
  onPlane,
  onPreview,
  onRun,
  onInspect,
  onEdit,
}: {
  modelId?: StarDist2DId;
  onModelChange?: (id: StarDist2DId) => void;
  api: ResearchDesktopApi;
  source: ResearchSource;
  selection: ResearchSelection;
  busy: boolean;
  selected: ResearchResult | null;
  onChannel: (c: number) => void;
  onPlane: (patch: Partial<Pick<ResearchSelection, "t" | "z">>) => void;
  onPreview: (
    request: StarDist2DRequest,
    requestKey: string,
  ) => Promise<StarDist2DPreviewResult | null>;
  onRun: (request: StarDist2DRequest, requestKey: string) => Promise<ResearchResult | null>;
  onInspect: (result: ResearchResult) => Promise<void>;
  onEdit: (result: ResearchResult) => Promise<void>;
}) {
  const spec = STARDIST2D_MODELS[modelId];
  const alternate = modelId !== STARDIST2D_DEFAULT_ID;
  const [setup, setSetup] = useState<StarDist2DStatus | null>(null);
  const [statusRetry, setStatusRetry] = useState(0);
  const [setupBusy, setSetupBusy] = useState(false);
  const [pending, setPending] = useState<"" | "runtime" | "weights" | "download" | "preview" | "run" | "open" | "edit">("");
  const [cancelling, setCancelling] = useState(false);
  useZooSetupChange(modelId, setupBusy || Boolean(pending), () => setStatusRetry(n => n + 1));
  const [error, setError] = useState("");
  const inputDescriptionId = useId();
  const [probText, setProbText] = useState(String(spec.prob_thresh));
  const [nmsText, setNmsText] = useState(String(spec.nms_thresh));
  const [pilotOnly, setPilotOnly] = useState(
    selection.width > STARDIST2D_PILOT_EDGE || selection.height > STARDIST2D_PILOT_EDGE,
  );
  const [preview, setPreview] = useState<StarDist2DPreviewResult | null>(null);
  const [result, setResult] = useState<ResearchResult | null>(null);
  const alive = useRef(false);
  const operation = useRef(false);
  const setupGeneration = useRef(0);
  const activeTask = useRef<{ operation: "stardist2d_preview" | "stardist2d_segment"; key: string } | null>(null);

  const applySetup = useCallback((next: StarDist2DStatus) => {
    setupGeneration.current++;
    setSetup(next);
  }, []);

  const dimensions = source.metadata.dimensions;
  const probThresh = Number(probText);
  const nmsThresh = Number(nmsText);
  const planeTarget = stardist2DTarget(source, selection);
  const fullTarget = stardist2DTarget(source, selection, {
    ...(alternate ? { model_id: modelId } : {}),
    prob_thresh: probThresh,
    nms_thresh: nmsThresh,
  });
  const previewTarget = stardist2DTarget(source, selection, {
    ...(alternate ? { model_id: modelId } : {}),
    prob_thresh: probThresh,
    nms_thresh: nmsThresh,
    pilot: pilotOnly,
  });

  const refreshStatus = useCallback(async (): Promise<StarDist2DStatus> => {
    if (!api.stardist2dStatus) throw new Error("Could not verify local StarDist 2D setup.");
    return checkedStarDist2DStatus(await (alternate ? api.stardist2dStatus(modelId) : api.stardist2dStatus()), modelId);
  }, [api, alternate, modelId]);

  const installModel = api.installStarDist2DModel
    ? async () => checkedStarDist2DStatus(await (alternate ? api.installStarDist2DModel!(modelId) : api.installStarDist2DModel!()), modelId)
    : undefined;

  useEffect(() => {
    alive.current = true;
    let current = true;
    const generation = setupGeneration.current;
    void refreshStatus()
      .then((value) => {
        if (current && !operation.current && generation === setupGeneration.current) {
          setSetup(value);
        }
      })
      .catch((e) => {
        if (current) setError(e instanceof Error ? e.message : "Could not verify local StarDist 2D setup.");
      });
    return () => {
      current = false;
      alive.current = false;
    };
  }, [refreshStatus, statusRetry]);

  const locked = busy || Boolean(pending) || setupBusy;

  const cancelRunningTask = async () => {
    if (pending === "download") {
      setCancelling(true);
      try {
        await api.cancelStarDist2DDownload?.();
      } catch {
        /* Download cancellation errors surface via the active install promise. */
      }
      return;
    }
    const task = activeTask.current;
    if (!task || cancelling) return;
    const current = () => alive.current && activeTask.current === task;
    setError("");
    setCancelling(true);
    try {
      for (let attempt = 0; attempt < 10; attempt++) {
        if (!current()) return;
        const snapshot = await api.getSnapshot();
        if (!current()) return;
        const job = snapshot?.jobs.find(
          (item) => item.request_key === task.key && item.operation === task.operation,
        );
        if (job) {
          if (job.state === "running" || job.state === "queued") {
            await api.cancelJob(job.id);
          }
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error("The job is still being submitted. Try Cancel again.");
    } catch (e) {
      if (current()) {
        setCancelling(false);
        setError(e instanceof Error ? e.message : "Could not cancel StarDist 2D job. Try Cancel again.");
      }
    }
  };

  const perform = async (
    part: "runtime" | "weights" | "download" | "preview" | "run" | "open" | "edit",
  ) => {
    if (locked || operation.current) return;
    operation.current = true;
    setPending(part);
    setCancelling(false);
    setError("");
    try {
      if (part === "open") {
        if (saved) await onInspect(saved);
      } else if (part === "edit") {
        if (saved) await onEdit(saved);
      } else if (part === "preview") {
        if (typeof previewTarget === "string" || !setup?.ready) return;
        setPreview(null);
        const key = `stardist2d-preview:${crypto.randomUUID()}`;
        activeTask.current = { operation: "stardist2d_preview", key };
        const output = await onPreview(previewTarget, key);
        if (alive.current && output) setPreview(output);
      } else if (part === "run") {
        if (typeof fullTarget === "string" || !setup?.ready) return;
        const key = `stardist2d-run:${crypto.randomUUID()}`;
        activeTask.current = { operation: "stardist2d_segment", key };
        const output = await onRun(fullTarget, key);
        if (alive.current && output) setResult(output);
      } else {
        const status = await (alternate ? api.setupStarDist2D?.(part, modelId) : api.setupStarDist2D?.(part));
        if (alive.current && status) applySetup(checkedStarDist2DStatus(status, modelId));
      }
      if (alive.current && activeTask.current) setError("");
    } catch (e) {
      if (alive.current) {
        setError(e instanceof Error ? e.message : "StarDist 2D could not finish.");
      }
    } finally {
      activeTask.current = null;
      operation.current = false;
      if (alive.current) {
        setPending("");
        setCancelling(false);
      }
    }
  };

  const saved =
    result ??
    (selected?.kind === "stardist-nuclei-2d" && selected.stardist2d?.model_id === modelId &&
    selected.source_id === source.id &&
    selected.source_sha256 === source.sha256 &&
    typeof fullTarget !== "string" &&
    (Object.keys(fullTarget.selection) as (keyof StarDist2DSelection)[]).every(
      (key) => selected.selection?.[key] === fullTarget.selection[key],
    )
      ? selected
      : null);

  const canPilotCrop =
    typeof planeTarget !== "string" &&
    (planeTarget.selection.width > STARDIST2D_PILOT_EDGE ||
      planeTarget.selection.height > STARDIST2D_PILOT_EDGE);

  return (
    <section className="research-panel stardist2d-panel" aria-label="StarDist 2D nuclei">
      <h2>StarDist 2D nuclei</h2>
      <p>
        Detect crowded 2D fluorescence nuclei on the native acquisition plane using{" "}
        <code>{spec.version.split(" · ")[0]}</code> on local CPU.
      </p>
      {onModelChange && <label>
        Checkpoint
        <select aria-label="StarDist checkpoint" value={modelId} disabled={locked}
          onChange={event => {
            const id = event.currentTarget.value;
            if (isStarDist2DId(id) && id !== modelId) onModelChange(id);
          }}>
          {STAR_CHOICES.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
      </label>}

      <div className="research-grid">
        {dimensions && dimensions.c > 1 && (
          <label>
            Nuclear channel
            <select
              disabled={locked}
              value={selection.c}
              onChange={(e) => onChannel(Number(e.target.value))}
            >
              {Array.from({ length: dimensions.c }, (_, c) => (
                <option value={c} key={c}>
                  {source.metadata.channel_names?.[c] || `Channel ${c + 1}`}
                </option>
              ))}
            </select>
          </label>
        )}
        {dimensions && dimensions.z > 1 && (
          <label>
            Z plane
            <input
              type="number"
              min={1}
              max={dimensions.z}
              value={selection.z + 1}
              disabled={locked}
              onChange={(e) => {
                const z = e.target.valueAsNumber - 1;
                if (Number.isSafeInteger(z) && z >= 0 && z < dimensions.z) onPlane({ z });
              }}
            />
          </label>
        )}
        {dimensions && dimensions.t > 1 && (
          <label>
            Time point
            <input
              type="number"
              min={1}
              max={dimensions.t}
              value={selection.t + 1}
              disabled={locked}
              onChange={(e) => {
                const t = e.target.valueAsNumber - 1;
                if (Number.isSafeInteger(t) && t >= 0 && t < dimensions.t) onPlane({ t });
              }}
            />
          </label>
        )}
      </div>

      <ManagedModelSetupControl
        profile="2d"
        api={api}
        status={setup}
        statusError={error}
        busy={busy || Boolean(pending)}
        offlinePending={
          pending === "runtime" || pending === "weights" || pending === "download" ? pending : ""
        }
        offlineCancelling={cancelling}
        canOfflineSetup={Boolean(api.setupStarDist2D)}
        onRetryStatus={() => {
          setError("");
          setStatusRetry((n) => n + 1);
        }}
        onStatus={applySetup}
        refreshStatus={refreshStatus}
        installModel={installModel}
        onOfflineSetup={perform}
        onCancelOfflineDownload={api.cancelStarDist2DDownload ? cancelRunningTask : undefined}
        onBusyChange={setSetupBusy}
        archiveName={spec.archive}
        archiveBytes={spec.sizeBytes}
        archiveSha256={spec.sha256}
        archiveSource="github.com/stardist/stardist-models v0.1"
        termsSummary="Runs on local CPU. StarDist code and weights are BSD-3-Clause; DSB 2018 training data requires separate review before commercial use. Loci verifies exact digests before use."
        unsupportedMessage="This verified CPU profile requires Windows x64 or an Apple silicon Mac."
        readyMessage={(current) =>
          current.runtime_shared
            ? "Shared StarDist CPU environment registered. Checkpoint verified."
            : "StarDist CPU environment registered. Checkpoint verified."
        }
        runtimeReadyBadge={(current) =>
          current.runtime_shared
            ? "Shared StarDist CPU environment registered"
            : "CPU environment registered"
        }
        setupDescription={
          <>
            Reuses the pinned StarDist CPU environment and the publisher’s{" "}
            <code>{spec.archive}</code> ({(spec.sizeBytes / 1024 ** 2).toFixed(1)} MiB,{" "}
            <code>github.com/stardist/stardist-models</code>, BSD-3-Clause weights; DSB 2018
            training data requires separate review before commercial use). Loci verifies exact
            digests before use.
          </>
        }
      />
      {error && <p role="alert">{error}</p>}

      {typeof planeTarget === "string" ? (
        <p role="status">{planeTarget}</p>
      ) : (
        <>
          <h3>Target plane &amp; thresholds</h3>
          <p>
            {source.name}, series {planeTarget.series + 1}, T {selection.t + 1}, Z{" "}
            {selection.z + 1}, C {selection.c + 1}
          </p>
          <p>
            X {planeTarget.selection.x + 1}–
            {planeTarget.selection.x + planeTarget.selection.width}, Y{" "}
            {planeTarget.selection.y + 1}–
            {planeTarget.selection.y + planeTarget.selection.height} ({planeTarget.selection.width} ×{" "}
            {planeTarget.selection.height} px, 1-based)
          </p>
          <div className="research-grid">
            <label>
              Probability threshold
              <input
                type="number"
                step="0.01"
                min="0.01"
                max="0.99"
                value={probText}
                disabled={locked}
                onChange={(e) => { setPreview(null); setProbText(e.target.value); }}
              />
            </label>
            <label>
              NMS threshold
              <input
                type="number"
                step="0.05"
                min="0.01"
                max="0.99"
                value={nmsText}
                disabled={locked}
                onChange={(e) => { setPreview(null); setNmsText(e.target.value); }}
              />
            </label>
          </div>
          {canPilotCrop && (
            <label className="research-check">
              <input
                type="checkbox"
                checked={pilotOnly}
                disabled={locked}
                onChange={(e) => { setPreview(null); setPilotOnly(e.target.checked); }}
              />
              <span>Preview the central {STARDIST2D_PILOT_EDGE} × {STARDIST2D_PILOT_EDGE} px crop</span>
            </label>
          )}
          {typeof fullTarget === "string" && <p role="status">{fullTarget}</p>}
          <p id={inputDescriptionId}>Use a plane from the nuclear fluorescence channel.</p>
          {(pending === "preview" || pending === "run") && !cancelling && (
            <p role="status">The first CPU run can take several minutes, even for a crop.
              {pending === "preview" && " Preview does not save a label layer."}</p>
          )}
          <div className="research-actions">
            <button
              type="button"
              aria-describedby={inputDescriptionId}
              disabled={locked || !setup?.ready || typeof previewTarget === "string"}
              onClick={() => void perform("preview")}
            >
              {pending === "preview"
                ? "Previewing on CPU…"
                : pilotOnly && canPilotCrop
                  ? "Preview pilot crop"
                  : "Preview plane"}
            </button>
            <button
              type="button"
              className="research-primary"
              aria-describedby={inputDescriptionId}
              disabled={locked || !setup?.ready || typeof fullTarget === "string"}
              onClick={() => void perform("run")}
            >
              {pending === "run" ? "Segmenting on CPU…" : "Run and save nuclear labels"}
            </button>
            {(pending === "preview" || pending === "run") && (
              <button
                type="button"
                disabled={cancelling}
                onClick={() => void cancelRunningTask()}
              >
                {cancelling ? "Cancelling…" : "Cancel"}
              </button>
            )}
          </div>
        </>
      )}

      {preview && (
        <section aria-label="StarDist 2D preview">
          <h3>Preview</h3>
          <p>
            {preview.object_count.toLocaleString()} candidate nuclei in a{" "}
            {preview.selection.width} × {preview.selection.height} px region.{" "}
            {preview.foreground_pixels.toLocaleString()} foreground pixels.
          </p>
          <img
            src={preview.preview_overlay}
            alt={`StarDist 2D preview showing ${preview.object_count} candidate nuclei`}
            style={{ maxWidth: "100%", height: "auto", display: "block" }}
          />
          <p>
            Inspect the contours, then choose <strong>Run and save nuclear labels</strong>{" "}
            to measure nuclei in the selected region.
          </p>
        </section>
      )}

      {saved && (
        <section aria-label="Saved StarDist 2D result">
          <p>
            {saved.object_count.toLocaleString()} nuclear instances, revision{" "}
            {saved.revision_hash.slice(0, 8)}
            {saved.review ? `, ${saved.review.disposition}` : ", unreviewed"}
          </p>
          <div className="research-actions">
            <button type="button" disabled={locked} onClick={() => void perform("open")}>
              Review &amp; inspect labels
            </button>
            <button type="button" disabled={locked} onClick={() => void perform("edit")}>
              Edit labels
            </button>
          </div>
        </section>
      )}
    </section>
  );
}
