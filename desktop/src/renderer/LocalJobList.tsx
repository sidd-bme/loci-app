import { memo, useId, useLayoutEffect, useMemo, useRef } from "react";
import { Ban, CheckCircle2, Clock3, LoaderCircle, X, XCircle } from "lucide-react";
import { JobProgress } from "./JobProgress";
import type { ResearchJob, ResearchSource } from "../shared/research-contracts";

const TODAY_TIME_FORMAT = new Intl.DateTimeFormat(undefined, { hour: "2-digit", minute: "2-digit" });
const EARLIER_TIME_FORMAT = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

const states = {
  running: ["Running", "processing", LoaderCircle],
  queued: ["Queued", "neutral", Clock3],
  succeeded: ["Completed", "success", CheckCircle2],
  failed: ["Failed", "danger", XCircle],
  cancelled: ["Cancelled", "neutral", Ban],
  interrupted: ["Interrupted", "danger", XCircle],
} as const;
const methods: Record<string, string> = {
  run_recipe: "Analysis", classical_run: "Classical segmentation", cellpose_run: "Cellpose segmentation",
  workflow_preview: "Workflow preview", large_result_adopt: "Save large result",
};

export interface JobFocus { id: string; requestHash: string }

export const LocalJobList = memo(function LocalJobList({ jobs, sources, focus, onCancel }: {
  jobs: ResearchJob[]; sources: ResearchSource[]; focus: JobFocus | null; onCancel(id: string): void;
}) {
  const prefix = useId();
  const target = useRef<HTMLLIElement>(null);
  useLayoutEffect(() => {
    // Only an explicit navigation should take focus, never a progress update.
    if (!focus || !target.current) return;
    target.current.focus({ preventScroll: true });
    target.current.scrollIntoView({ block: "nearest" });
  }, [focus]);

  const now = new Date().toDateString();
  const today = TODAY_TIME_FORMAT;
  const earlier = EARLIER_TIME_FORMAT;
  const { items, counts } = useMemo(() => {
    const names = new Map(sources.map(source => [source.id, source]));
    const jobCounts = new Map<string, number>();
    // Number repeats in submission order. Progress timestamps reorder the list.
    const mapped = jobs.map(job => {
      const source = typeof job.request.source_id === "string" ? names.get(job.request.source_id) : undefined;
      const name = source && (!job.request.source_sha256 || job.request.source_sha256 === source.sha256) ? source.name : "";
      const key = JSON.stringify([job.operation, name]);
      const run = (jobCounts.get(key) ?? 0) + 1;
      jobCounts.set(key, run);
      return { job, name, key, run };
    });
    mapped.sort(({ job: a }, { job: b }) => b.updated_at.localeCompare(a.updated_at) || a.id.localeCompare(b.id));
    return { items: mapped, counts: jobCounts };
  }, [jobs, sources]);

  return <ul className="workbench-jobs__list">
    {items.map(({ job, name, key, run }, index) => {
      const [state, tone, Icon] = states[job.state];
      const active = job.state === "running" || job.state === "queued";
      const method = methods[job.operation] ?? job.operation.replaceAll("_", " ").replace(/^./, c => c.toUpperCase());
      const time = new Date(job.updated_at);
      const selected = job.id === focus?.id && job.request_hash === focus.requestHash;
      const details = prefix + "-" + index;
      return <li key={job.id} className={`workbench-jobs__row tone-${tone}`} data-job-id={job.id}
        ref={selected ? target : undefined} tabIndex={-1} aria-labelledby={details}>
        <span className="workbench-jobs__icon">
          <Icon size={14} className={job.state === "running" ? "workbench-jobs__spinner" : undefined} aria-hidden="true" />
        </span>
        <div className="workbench-jobs__body" id={details}>
          <div className="workbench-jobs__heading">
            <strong title={method}>{method}</strong><span className={`workbench-jobs__state tone-${tone}`}>{state}</span>
          </div>
          {name && <div className="workbench-jobs__source" title={name}>{name}</div>}
          {job.error && <p className="workbench-jobs__error">{job.error}</p>}
          <div className="workbench-jobs__meta">
            <span>Local</span>
            {job.batch_field && <span>Field {job.batch_field.index + 1} of {job.batch_field.count}</span>}
            {counts.get(key)! > 1 && <span>Run {run}</span>}
            {Number.isFinite(time.valueOf()) && <time dateTime={job.updated_at}>
              {(time.toDateString() === now ? today : earlier).format(time)}
            </time>}
            {active && job.cancel_requested && <span className="workbench-jobs__cancelling">Cancelling</span>}
          </div>
          {job.state === "running" && <JobProgress value={job.progress} />}
        </div>
        {active && !job.cancel_requested && <div className="workbench-jobs__actions">
          <button type="button" className="workbench-jobs__cancel" aria-describedby={details} onClick={() => onCancel(job.id)}>
            <X size={13} aria-hidden="true" />Cancel
          </button>
        </div>}
      </li>;
    })}
  </ul>;
});
