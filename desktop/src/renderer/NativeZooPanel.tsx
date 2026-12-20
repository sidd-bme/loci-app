import { useZooSetupChange } from "./model-zoo/setup-change";
import { useEffect, useId, useRef, useState } from "react";
import type {
  ResearchDesktopApi,
  ResearchResult,
  ResearchSelection,
  ResearchSource,
} from "../shared/research-contracts";
import {
  nativeZooModels,
  nativeZooSourceIssue,
  type NativeZooModel,
  type NativeZooMode,
  type NativeZooPreview,
  type NativeZooRequest,
  type NativeZooSetup,
} from "../shared/native-zoo";

interface Props {
  model: NativeZooModel;
  api: ResearchDesktopApi;
  source: ResearchSource;
  selection: ResearchSelection;
  busy: boolean;
  selected: ResearchResult | null;
  onRegion: (s: ResearchSelection) => void;
  onDraw: () => void;
  onJob: (
    phase: "preview" | "run",
    request: NativeZooRequest,
    key: string,
  ) => Promise<NativeZooPreview | ResearchResult | null>;
  onCancel: (phase: "preview" | "run", key: string) => Promise<boolean>;
  onOpen: (result: ResearchResult) => Promise<void>;
}

function regionFor(model: NativeZooModel, s: ResearchSelection, source: ResearchSource) {
  const d = source.metadata.levels![0].dimensions,
    volume = model === "embryo";
  const width = volume ? 128 : Math.max(32, Math.min(512, s.width, d.x));
  const height = volume ? 128 : Math.max(32, Math.min(512, s.height, d.y));
  const x = Math.max(0, Math.min(d.x - width, s.x + Math.floor((s.width - width) / 2)));
  const y = Math.max(0, Math.min(d.y - height, s.y + Math.floor((s.height - height) / 2)));
  const z = volume ? Math.max(0, Math.min(d.z - 32, s.z)) : s.z;
  return { x, y, z, t: s.t, c: s.c, width, height, level: 0, ...(volume ? { z_stop: z + 32 } : {}) };
}

export function NativeZooPanel({
  model,
  api,
  source,
  selection,
  busy,
  selected,
  onRegion,
  onDraw,
  onJob,
  onCancel,
  onOpen,
}: Props) {
  const profile = nativeZooModels[model],
    volume = model === "embryo";
  const issue = nativeZooSourceIssue(model, source, selection);
  const target = issue ? null : regionFor(model, selection, source);
  const binding = JSON.stringify([source.id, source.sha256, source.metadata.selected_series, target]);
  const inputDescriptionId = useId();
  const [status, setStatus] = useState<NativeZooSetup | null>(null);
  const [activity, setActivity] = useState<"download" | "weights" | "preview" | "run" | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pilot, setPilot] = useState<{ binding: string; data: NativeZooPreview } | null>(null);
  const [saved, setSaved] = useState<{ binding: string; data: ResearchResult } | null>(null);
  const [retry, setRetry] = useState(0);
  useZooSetupChange(profile.modelId, activity !== null, () => setRetry(n => n + 1));
  const task = useRef<{ phase: "run" | "preview"; key: string; cancelRequested: boolean } | null>(null);
  const [cancelling, setCancelling] = useState(false);
  const mounted = useRef(false),
    latest = useRef(binding),
    working = useRef(false);
  latest.current = binding;
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    let active = true;
    const fetchStatus = async () => {
      try {
        if (!api.nativeZooStatus) throw new Error("This engine does not provide this model.");
        const next = await api.nativeZooStatus(model);
        if (active) {
          setStatus(next);
          setError("");
        }
      } catch (e) {
        if (active) setError(e instanceof Error ? e.message : "Could not check model setup.");
      }
    };
    void fetchStatus();
    return () => {
      active = false;
    };
  }, [api.nativeZooStatus, model, retry]);
  useEffect(() => {
    setPilot(null);
    setSaved(null);
    setError("");
    setNotice("");
  }, [binding]);
  const locked = busy || activity !== null;
  const setup = async (mode: NativeZooMode) => {
    if (!api.setupNativeZoo || working.current || busy) return;
    working.current = true;
    setActivity(mode);
    setError("");
    setNotice("");
    try {
      const next = await api.setupNativeZoo(model, mode);
      if (mounted.current && next) {
        setStatus(next);
      }
    } catch (e) {
      if (mounted.current) setError(e instanceof Error ? e.message : "Checkpoint setup failed.");
    } finally {
      working.current = false;
      if (mounted.current) setActivity(null);
    }
  };
  const run = async (phase: "preview" | "run") => {
    if (!target || !status?.ready || busy || working.current) return;
    const key = (phase === "run" ? profile.runKey : profile.previewKey) + ":" + crypto.randomUUID();
    const activeTask = { phase, key, cancelRequested: false };
    task.current = activeTask;
    working.current = true;
    setActivity(phase);
    setError("");
    setNotice("");
    if (phase === "preview") setPilot(null);
    try {
      const reply = await onJob(
        phase,
        {
          source_id: source.id,
          source_sha256: source.sha256,
          series: source.metadata.selected_series!,
          selection: target,
          ...(volume ? { embryo_membrane_confirmed: true } : {}),
        },
        key,
      );
      if (!mounted.current || latest.current !== binding) return;
      if (!reply) setNotice("Job cancelled.");
      else if ("predicted" in reply) setPilot({ binding, data: reply });
      else setSaved({ binding, data: reply });
    } catch (e) {
      if (mounted.current && latest.current === binding) {
        const message = e instanceof Error ? e.message : "The model job failed.";
        if (activeTask.cancelRequested && /cancelled|canceled|interrupted/i.test(message))
          setNotice("Job cancelled.");
        else setError(message);
      }
    } finally {
      task.current = null;
      working.current = false;
      if (mounted.current) {
        setActivity(null);
        setCancelling(false);
      }
    }
  };
  const cancel = async () => {
    const activeTask = task.current;
    if (!activeTask || activeTask.cancelRequested) return;
    activeTask.cancelRequested = true;
    setCancelling(true);
    try {
      if (await onCancel(activeTask.phase, activeTask.key)) return;
      if (mounted.current && task.current === activeTask)
        setNotice("The job is finishing. Waiting for its result.");
    } catch (e) {
      if (mounted.current && task.current === activeTask)
        setError(e instanceof Error ? e.message : "Could not cancel the job.");
    }
    if (task.current === activeTask) {
      activeTask.cancelRequested = false;
      if (mounted.current) setCancelling(false);
    }
  };
  const dims = source.metadata.levels?.[0].dimensions;
  const current =
    saved?.binding === binding
      ? saved.data
      : selected?.kind === profile.resultKind &&
          selected.source_id === source.id &&
          selected.source_sha256 === source.sha256 &&
          target &&
          Object.entries(target).every(
            ([k, v]) => selected.selection?.[k as keyof ResearchSelection] === v,
          )
        ? selected
        : null;
  return (
    <section className="research-panel" aria-label={profile.name}>
      <h2>{profile.name}</h2>
      <p>
        {volume
          ? "Predict the likelihood of a cell boundary in a membrane-labelled light-sheet volume. Compare it with the original signal at each depth."
          : "Outline individual cells on a phase-contrast image and measure each cell on the original channel."}
      </p>
      {error && <p role="alert">{error}</p>}
      <h3>Local setup</h3>
      {!status ? (
        <>
          <p role="status">{error ? "Setup status unavailable." : "Checking local setup…"}</p>
          <button disabled={locked} onClick={() => setRetry((n) => n + 1)}>
            Check setup
          </button>
        </>
      ) : !status.platform_supported || !status.runtime_ready ? (
        <p>This installation does not include the verified CPU runtime for this model.</p>
      ) : status.ready ? (
        <p>Checkpoint verified. CPU ready.</p>
      ) : (
        <>
          <p>Zenodo, {(profile.artifact.sizeBytes / 1024 ** 2).toFixed(1)} MiB, {profile.weightsLicense}.</p>
          <div className="research-actions">
            <button className="research-primary" disabled={locked} onClick={() => void setup("download")}>
              Download and verify checkpoint
            </button>
            <button disabled={locked} onClick={() => void setup("weights")}>Choose local checkpoint…</button>
          </div>
        </>
      )}
      {activity === "download" && (
        <button onClick={() => void api.cancelNativeZooDownload?.(model)}>Cancel download</button>
      )}
      <h3>Native region</h3>
      {issue || !target || !dims ? (
        <p role="status">{issue ?? "Choose a native source."}</p>
      ) : (
        <>
          <p>
            {source.name}, Series {source.metadata.selected_series! + 1}, T {target.t + 1}, C{" "}
            {target.c + 1}
          </p>
          <p>
            X {target.x + 1}–{target.x + target.width}, Y {target.y + 1}–{target.y + target.height}, Z{" "}
            {target.z + 1}
            {volume ? `–${target.z_stop}` : ""} (1-based)
          </p>
          <details>
            <summary>Edit native region</summary>
            <form
              key={binding}
              onSubmit={(e) => {
                e.preventDefault();
                if (locked) return;
                const form = new FormData(e.currentTarget),
                  num = (k: string) => Number(form.get(k));
                const x = num("First X") - 1,
                  y = num("First Y") - 1,
                  z = num("First Z") - 1;
                const width = volume ? 128 : num("Width"),
                  height = volume ? 128 : num("Height");
                if (x + width > dims.x || y + height > dims.y || z + (volume ? 32 : 1) > dims.z) {
                  setError("The region extends beyond the source.");
                  return;
                }
                onRegion({ ...target, x, y, z, width, height, ...(volume ? { z_stop: z + 32 } : {}) });
              }}
            >
              <div className="research-grid">
                {(
                  [
                    ["First X", target.x + 1, 1, dims.x],
                    ["First Y", target.y + 1, 1, dims.y],
                    ["First Z", target.z + 1, 1, dims.z],
                    ...(!volume
                      ? [
                          ["Width", target.width, 32, Math.min(512, dims.x)],
                          ["Height", target.height, 32, Math.min(512, dims.y)],
                        ]
                      : []),
                  ] as [string, number, number, number][]
                ).map(([label, value, min, max]) => (
                  <label key={label}>
                    {label}
                    <input
                      type="number"
                      name={label}
                      defaultValue={value}
                      min={min}
                      max={max}
                      step={1}
                      disabled={locked}
                      required
                    />
                  </label>
                ))}
              </div>
              <button disabled={locked}>Apply region</button>
            </form>
          </details>
          {!volume && (
            <button disabled={locked} onClick={onDraw}>
              Draw region on source
            </button>
          )}
          {volume && (
            <p id={inputDescriptionId}>
              Input channel: membrane-labelled mouse embryo imaged by light-sheet microscopy.
            </p>
          )}
          <div className="research-actions">
            <button
              aria-describedby={volume ? inputDescriptionId : undefined}
              disabled={locked || !status?.ready}
              onClick={() => void run("preview")}
            >
              Preview region
            </button>
            <button
              className="research-primary"
              aria-describedby={volume ? inputDescriptionId : undefined}
              disabled={locked || !status?.ready}
              onClick={() => void run("run")}
            >
              {profile.action}
            </button>
          </div>
        </>
      )}
      {task.current && (
        <div className="research-actions">
          <span role="status">
            {activity === "preview" ? "Computing preview…" : "Computing result…"}
          </span>
          <button disabled={cancelling} onClick={() => void cancel()}>
            Cancel job
          </button>
        </div>
      )}
      {notice && <p role="status">{notice}</p>}
      {pilot?.binding === binding && (
        <figure aria-label="Model preview" className="model-pilot-comparison">
          {pilot.data.raw && <img src={pilot.data.raw} alt="Acquired signal" />}
          <img
            src={pilot.data.predicted}
            alt={volume ? "Predicted boundary probability" : "Predicted cells over phase contrast"}
          />
          <figcaption>{pilot.data.caption}</figcaption>
        </figure>
      )}
      {current && (
        <button disabled={locked} onClick={() => void onOpen(current)}>
          {volume ? "Open saved boundary volume" : "Open saved cell labels"}
        </button>
      )}
    </section>
  );
}
