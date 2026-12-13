import { useEffect, useId, useState } from "react";
import { Laptop, RefreshCw } from "lucide-react";
import { memorySize } from "../shared/recipe-resources";
import type { ResearchDesktopApi } from "../shared/research-contracts";

export type ComputeSettingsApi = Pick<ResearchDesktopApi, "computeTargets" | "recipeResources" | "getStudyStorage">
  & Partial<Pick<ResearchDesktopApi, "getSnapshot" | "execute">>;

export function CheckTime({ value }: { value: string }) {
  const date = new Date(value);
  return <time dateTime={value} title={date.toLocaleString()}>
    {date.toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
  </time>;
}

function jobCounts(rows: unknown, remote: boolean): string {
  const states = remote ? ["prepared", "staged", "submitted", "queued", "running", "finished", "retrieved", "attached",
    "cleaned", "cancelled", "failed", "unknown"] : ["queued", "running", "succeeded", "failed", "cancelled", "interrupted"];
  if (!Array.isArray(rows) || rows.some(row => !states.includes(row?.state))) return "Unavailable";
  const count = (state: string) => rows.filter(row => row.state === state).length;
  const extra = remote ? ["submitted", "unknown"].filter(state => count(state)).map(state => `${count(state)} ${state}`) : [];
  return [`${count("running")} running`, `${count("queued")} queued`, ...extra].join(", ");
}

async function studySize(api: ComputeSettingsApi, projectId: string) {
  const report = await api.getStudyStorage?.(projectId);
  if (!report || report.project_id !== projectId || report.schema !== "loci.study-storage/v1" ||
      !Number.isSafeInteger(report.study_bytes) || report.study_bytes < 0) return "Unavailable";
  const size = report.study_bytes < 1024 ** 2
    ? `${report.study_bytes.toLocaleString()} bytes` : memorySize(report.study_bytes);
  return report.scan_incomplete === false && report.skipped_entries === 0 ? size : `${size} observed (partial)`;
}

// remote_run_list reads the study journal. Never poll a scheduler or advance a run from Settings.
async function studyDetails(api: ComputeSettingsApi, scan: boolean, current: () => boolean) {
  const snapshot = await api.getSnapshot?.();
  const projectId = snapshot?.project.project_id;
  if (!current() || !snapshot || !projectId) return null;
  const [remote, storage] = await Promise.all([
    api.execute?.("remote_run_list", {}).then(response => {
      const runs = (response as { runs?: unknown })?.runs;
      return Array.isArray(runs) && runs.every(run => run?.project_id === projectId)
        ? jobCounts(runs, true) : "Unavailable";
    }).catch(() => "Unavailable"),
    scan ? studySize(api, projectId).catch(() => "Unavailable") : undefined,
  ]);
  return { local: jobCounts(snapshot.jobs, false), remote, storage };
}

export default function ComputeSettingsLocal({ api, hasStudy, pending }: {
  api?: ComputeSettingsApi; hasStudy: boolean; pending: boolean;
}) {
  const [attempt, setAttempt] = useState(0);
  const [memory, setMemory] = useState<string | null>(null);
  const [study, setStudy] = useState<Awaited<ReturnType<typeof studyDetails>>>(null);
  const [checked, setChecked] = useState<string | null>(null);
  const help = useId();
  const canReadStudy = Boolean(hasStudy && api?.getSnapshot);
  const canScan = canReadStudy && Boolean(api?.getStudyStorage);
  const available = Boolean(api?.recipeResources || canReadStudy);

  useEffect(() => {
    if (!api || !available) return;
    let current = true;
    setChecked(null);
    // A snapshot without a bound study could reopen a recovery session. Only
    // inspect an already open study, and scan its folder on explicit request.
    void Promise.all([
      api.recipeResources?.().then(value => value.total_memory_bytes).catch(() => undefined),
      canReadStudy ? studyDetails(api, attempt > 0, () => current).catch(() => null) : null,
    ]).then(([bytes, details]) => {
      if (!current) return;
      setMemory(bytes && Number.isSafeInteger(bytes) && bytes > 0 ? memorySize(bytes) : null);
      setStudy(details);
      setChecked(new Date().toISOString());
    });
    return () => { current = false; };
  }, [api, attempt, available, canReadStudy]);

  return <section className="compute-settings__local" aria-label="Local compute">
    <div className="compute-settings__row">
      <div className="compute-settings__copy">
        <h3><Laptop size={17} aria-hidden="true" />Local <span>This computer</span></h3>
        <p>{!available ? (pending ? "Reading local details…" : "Local details unavailable") : !checked ? "Reading local details…"
          : <>{memory ? `${memory} installed RAM` : "Memory unavailable"} · Last check <CheckTime value={checked} /></>}</p>
      </div>
      {available && <button type="button" aria-describedby={help} disabled={pending || !checked}
        onClick={() => setAttempt(value => value + 1)}>
        <RefreshCw size={14} aria-hidden="true" />{canScan && !attempt ? "Check storage" : "Refresh details"}
      </button>}
    </div>
    {canReadStudy && <div aria-live="polite" aria-busy={!checked}>
      {checked && (study ? <dl>
        <div><dt>Local jobs</dt><dd>{study.local}</dd></div>
        <div><dt>Remote jobs</dt><dd>{study.remote ?? "Unavailable"}</dd></div>
        <div><dt>Study folder</dt><dd>{study.storage ?? (canScan ? "Not scanned" : "Unavailable")}</dd></div>
      </dl> : <p>Study details unavailable. Refresh when the study finishes opening.</p>)}
    </div>}
    <p id={help}>{canReadStudy
      ? <>Job counts use this study’s saved states. {canScan && "Checking storage reads local file sizes."}</>
      : "Choose where to run each analysis under Run on."}</p>
  </section>;
}
