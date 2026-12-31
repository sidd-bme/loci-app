import "./JobProgress.css";

/** The job state already says when work is active. Draw only progress reported by the worker. */
export function JobProgress({ value, compact = false }: { value: number | null; compact?: boolean }) {
  if (value === null || !Number.isFinite(value) || value < 0 || value > 1) return null;
  const percentage = value === 1 ? 100 : Math.min(99, Math.round(value * 100));
  const bar = <span className={compact ? "loci-job-progress is-compact" : "loci-job-progress"}
    role="progressbar" aria-label={`${percentage} percent`}
    aria-valuemin={0} aria-valuemax={100} aria-valuenow={percentage}>
    <span style={{ transform: `scaleX(${value})` }} />
  </span>;
  return compact ? bar : <div className="loci-job-progress-row">
    {bar}<span aria-hidden="true">{percentage}%</span>
  </div>;
}
