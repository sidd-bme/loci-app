import { useEffect, useRef, useState } from "react";
import type {
  ResearchDesktopApi,
  ResearchResult,
  ResearchSelection,
  ResearchSource,
} from "../shared/research-contracts";
import {
  STARDIST2D_ARCHIVE,
  STARDIST2D_DEFAULT_NMS_THRESH,
  STARDIST2D_DEFAULT_PROB_THRESH,
  STARDIST2D_PILOT_EDGE,
  checkedStarDist2DStatus,
  stardist2DTarget,
  type StarDist2DPreviewResult,
  type StarDist2DRequest,
  type StarDist2DSelection,
  type StarDist2DStatus,
} from "../shared/stardist2d";

export function StarDist2DPanel({
  api,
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
  const [setup, setSetup] = useState<StarDist2DStatus | null>(null);
  const [pending, setPending] = useState<"" | "runtime" | "weights" | "download" | "preview" | "run" | "open" | "edit">("");
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [probText, setProbText] = useState(String(STARDIST2D_DEFAULT_PROB_THRESH));
  const [nmsText, setNmsText] = useState(String(STARDIST2D_DEFAULT_NMS_THRESH));
  const [pilotOnly, setPilotOnly] = useState(
    selection.width > STARDIST2D_PILOT_EDGE || selection.height > STARDIST2D_PILOT_EDGE,
  );
  const [preview, setPreview] = useState<StarDist2DPreviewResult | null>(null);
  const [result, setResult] = useState<ResearchResult | null>(null);
  const alive = useRef(false);
  const operation = useRef(false);
  const activeTask = useRef<{ operation: "stardist2d_preview" | "stardist2d_segment"; key: string } | null>(null);

  const dimensions = source.metadata.dimensions;
  const probThresh = Number(probText);
  const nmsThresh = Number(nmsText);
  const planeTarget = stardist2DTarget(source, selection);
  const fullTarget = stardist2DTarget(source, selection, {
    prob_thresh: probThresh,
    nms_thresh: nmsThresh,
  });
  const previewTarget = stardist2DTarget(source, selection, {
    prob_thresh: probThresh,
    nms_thresh: nmsThresh,
    pilot: pilotOnly,
  });

  useEffect(() => {
    alive.current = true;
    let current = true;
    api.stardist2dStatus?.()
      .then((value) => {
        if (current && !operation.current) setSetup(checkedStarDist2DStatus(value));
      })
      .catch((e) => {
        if (current) setError(e instanceof Error ? e.message : "Could not verify local StarDist 2D setup.");
      });
    return () => {
      current = false;
      alive.current = false;
    };
  }, [api]);

  const locked = busy || Boolean(pending);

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
    if (!task) return;
    setCancelling(true);
    try {
      for (let attempt = 0; attempt < 10; attempt++) {
        if (!activeTask.current || activeTask.current.key !== task.key) return;
        const snapshot = await api.getSnapshot();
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
    } catch (e) {
      if (alive.current) {
        setError(e instanceof Error ? e.message : "Could not cancel StarDist 2D job.");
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
        if (typeof previewTarget === "string" || !confirmed || !setup?.ready) return;
        setPreview(null);
        const key = `stardist2d-preview:${crypto.randomUUID()}`;
        activeTask.current = { operation: "stardist2d_preview", key };
        const output = await onPreview(previewTarget, key);
        if (alive.current && output) setPreview(output);
      } else if (part === "run") {
        if (typeof fullTarget === "string" || !confirmed || !setup?.ready) return;
        const key = `stardist2d-run:${crypto.randomUUID()}`;
        activeTask.current = { operation: "stardist2d_segment", key };
        const output = await onRun(fullTarget, key);
        if (alive.current && output) {
          setResult(output);
          setConfirmed(false);
        }
      } else {
        const status = await api.setupStarDist2D?.(part);
        if (alive.current && status) setSetup(checkedStarDist2DStatus(status));
      }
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
    (selected?.kind === "stardist-nuclei-2d" &&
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
        <code>2D_versatile_fluo</code> on local CPU.
      </p>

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

      <h3>Local setup</h3>
      {setup && !setup.platform_supported ? (
        <p>This verified CPU profile requires an Apple silicon Mac.</p>
      ) : setup?.ready ? (
        <p role="status">
          {setup.runtime_shared
            ? "Shared StarDist CPU environment registered. Checkpoint verified."
            : "StarDist CPU environment registered. Checkpoint verified."}
        </p>
      ) : (
        <>
          <p>
            Reuses the pinned StarDist CPU environment and the publisher’s{" "}
            <code>{STARDIST2D_ARCHIVE}</code> (5.1 MiB ·{" "}
            <code>github.com/stardist/stardist-models</code> · BSD-3-Clause weights; DSB 2018
            training data requires separate review before commercial use). Loci verifies exact
            digests before use.
          </p>
          {setup && (
            <div className="research-actions">
              {setup.runtime_ready ? (
                <span>
                  {setup.runtime_shared
                    ? "Shared StarDist CPU environment registered"
                    : "CPU environment registered"}
                </span>
              ) : (
                <button
                  type="button"
                  disabled={locked || !api.setupStarDist2D}
                  onClick={() => void perform("runtime")}
                >
                  Choose CPU environment…
                </button>
              )}
              {setup.model_ready ? (
                <span>Checkpoint verified</span>
              ) : (
                <>
                  <button
                    type="button"
                    disabled={locked || !api.setupStarDist2D}
                    onClick={() => void perform("download")}
                  >
                    {pending === "download"
                      ? "Downloading checkpoint…"
                      : "Download checkpoint (5.1 MiB)"}
                  </button>
                  <button
                    type="button"
                    disabled={locked || !api.setupStarDist2D}
                    onClick={() => void perform("weights")}
                  >
                    Choose checkpoint ZIP…
                  </button>
                </>
              )}
              {pending === "download" && api.cancelStarDist2DDownload && (
                <button
                  type="button"
                  disabled={cancelling}
                  onClick={() => void cancelRunningTask()}
                >
                  {cancelling ? "Cancelling…" : "Cancel download"}
                </button>
              )}
            </div>
          )}
        </>
      )}

      {setup?.runtime_ready && setup.platform_supported && (
        <details>
          <summary>Runtime settings</summary>
          <button type="button" disabled={locked || !api.setupStarDist2D}
            onClick={() => void perform("runtime")}>Change CPU environment…</button>
        </details>
      )}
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
            <label>
              <input
                type="checkbox"
                checked={pilotOnly}
                disabled={locked}
                onChange={(e) => { setPreview(null); setPilotOnly(e.target.checked); }}
              />{" "}
              Preview bounded centered {STARDIST2D_PILOT_EDGE} × {STARDIST2D_PILOT_EDGE} pilot crop
            </label>
          )}
          {typeof fullTarget === "string" && <p role="status">{fullTarget}</p>}
          <label>
            <input
              type="checkbox"
              checked={confirmed}
              disabled={locked || !setup?.ready}
              onChange={(e) => setConfirmed(e.target.checked)}
            />{" "}
            I confirm this channel contains 2D nuclear fluorescence.
          </label>
          <div className="research-actions">
            <button
              type="button"
              disabled={locked || !confirmed || !setup?.ready || typeof previewTarget === "string"}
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
              disabled={locked || !confirmed || !setup?.ready || typeof fullTarget === "string"}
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
            {saved.object_count.toLocaleString()} nuclear instances · revision{" "}
            {saved.revision_hash.slice(0, 8)}
            {saved.review ? ` · ${saved.review.disposition}` : " · unreviewed"}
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
