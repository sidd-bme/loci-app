import type { ResearchJob, ResearchJobState } from "./research-contracts";

const BATCH_KEY = /^loci-batch:([a-f0-9]{32}):(initial|resume|retry):[a-f0-9]{5,32}$/u;

export function researchBatchIdForJob(job: Pick<ResearchJob, "request_key">): string | null {
  return BATCH_KEY.exec(job.request_key)?.[1] ?? null;
}

export interface ResearchBatchField {
  job: ResearchJob;
  attempts: number;
}

// The engine lists attempts in SQLite rowid order. Equal timestamps and random
// job IDs cannot break ties. Publication and live work protect the entire field.
const priority: Record<ResearchJobState, number> = {
  succeeded: 3, running: 2, queued: 1, interrupted: 0, failed: 0, cancelled: 0,
};

export function researchBatchFields(jobs: readonly ResearchJob[], batchId: string): ResearchBatchField[] {
  const fields = new Map<string, ResearchBatchField>();
  for (const job of jobs) {
    if (researchBatchIdForJob(job) !== batchId) continue;
    const field = fields.get(job.request_hash);
    if (!field) {
      fields.set(job.request_hash, { job, attempts: 1 });
    } else {
      field.attempts++;
      if (priority[job.state] >= priority[field.job.state]) field.job = job;
    }
  }
  return [...fields.values()];
}

export function researchBatchAction(job: ResearchJob): "resume" | "retry" | null {
  if (job.state === "failed" || job.state === "cancelled") return "retry";
  if (job.state === "interrupted" || job.state === "queued") return "resume";
  return null;
}
