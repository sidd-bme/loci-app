import { useMemo } from "react";
import type { ResearchJob, ResearchResult, ResearchSnapshot, ResearchSource } from "../shared/research-contracts";
import { resultReviewState, reviewLabel } from "./ResearchReviewHistory";
import { resultSummary } from "./result-presentation";
import { maskChoiceTitle } from "./result-title";
import { sourceChoiceLabel, sourceLabelForId } from "./source-browser";

export function studyImageName(sources: ResearchSource[], id: string) {
  const path = sourceLabelForId(sources, id);
  return path.includes("/") ? path : sourceChoiceLabel(sources, id);
}

// The same outlines can be measured on several channels. Prefer the signal
// over a timestamp, then disambiguate repeat measurements of that signal.
function byMeasuredChannel(group: ResearchResult[], source: ResearchSource | undefined, labels: Map<string, string>) {
  const count = source?.metadata.dimensions?.c;
  if (!source || !count || !Number.isSafeInteger(count) || count < 2) return [group];
  const channels = new Map<number, ResearchResult[]>();
  for (const result of group) {
    const c = result.selection?.c;
    if (result.kind !== "external-labels" || result.source_id !== source.id ||
        c == null || !Number.isSafeInteger(c) || c < 0 || c >= count) return [group];
    const peers = channels.get(c) ?? [];
    peers.push(result);
    channels.set(c, peers);
  }
  if (channels.size < 2) return [group];
  for (const [c, peers] of channels) {
    const name = source.metadata.channel_names?.[c]?.trim();
    const channel = `C${c + 1}`;
    const title = name && name !== channel && name !== `Channel ${c + 1}` ? `${channel} ${name}` : channel;
    for (const result of peers) labels.set(result.id, [labels.get(result.id), title].filter(Boolean).join(", "));
  }
  return [...channels.values()];
}

// Human labels only. Selection and loading continue to use exact result identities.
export function resultRowDiscriminators(results: ResearchResult[], jobs: ResearchJob[], scope: ResearchSource[] | ResearchSource | null): Map<string, string> {
  const sources = Array.isArray(scope) ? scope : null;
  const current = Array.isArray(scope) ? null : scope;
  const groups = new Map<string, ResearchResult[]>();
  const labels = new Map<string, string>();
  const timepoints = current?.metadata.dimensions?.t ?? 1;
  for (const result of results) {
    const t = result.selection?.t;
    if (timepoints > 1 && t != null && Number.isSafeInteger(t) && t >= 0 && t < timepoints &&
      result.kind !== "temporal-tracking" && result.kind !== "tracking") {
      labels.set(result.id, `T ${t + 1}`);
    }
    const key = JSON.stringify([maskChoiceTitle(result), resultSummary(result, false), labels.get(result.id),
      sources ? studyImageName(sources, result.source_id) : resultReviewState(result)]);
    const group = groups.get(key) ?? [];
    group.push(result);
    groups.set(key, group);
  }
  const formatter = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  const duplicates = [...groups.values()].filter(group => group.length > 1);
  for (const group of duplicates.flatMap(items => byMeasuredChannel(
    items, current ?? sources?.find(s => s.id === items[0].source_id), labels,
  ))) {
    if (group.length < 2) continue;
    const byTime = new Map<string, ResearchResult[]>();
    for (const result of group) {
      const date = new Date(result.created_at);
      const time = Number.isFinite(date.getTime()) ? formatter.format(date) : "";
      const peers = byTime.get(time) ?? [];
      peers.push(result);
      byTime.set(time, peers);
    }
    for (const [time, peers] of byTime) {
      // A deterministic ordinal also covers missing timestamps and equal displayed seconds.
      peers.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id));
      peers.forEach((result, index) => {
        const stamp = peers.length > 1 || !time ? `Result ${index + 1}${time ? `, ${time}` : ""}` : `Created ${time}`;
        labels.set(result.id, [labels.get(result.id), stamp].filter(Boolean).join(", "));
      });
    }
  }
  // A direct recipe and a saved workflow can yield identical masks and counts.
  const byId = new Map(results.map(result => [result.id, result]));
  for (const job of jobs) {
    if (job.operation !== "workflow_run" || job.state !== "succeeded" || job.result_ids.length !== 1) continue;
    const result = byId.get(job.result_ids[0]);
    const request = job.request.task_request as Record<string, unknown> | undefined;
    if (!result?.source_sha256 || request?.source_id !== result.source_id || request.source_sha256 !== result.source_sha256) continue;
    const revision = request.workflow_revision;
    if (typeof revision !== "number" || !Number.isSafeInteger(revision) || revision < 1) continue;
    const time = labels.get(result.id);
    labels.set(result.id, time ? `Workflow v${revision}, ${time}` : `Workflow v${revision}`);
  }
  return labels;
}

export function useStudyRevisions(snapshot: ResearchSnapshot) {
  return useMemo(() => {
    const identity = resultRowDiscriminators(snapshot.results, snapshot.jobs, snapshot.sources);
    return snapshot.results.map(item => {
      const sourceName = studyImageName(snapshot.sources, item.source_id);
      const disposition = resultReviewState(item);
      const status = disposition === "pending" ? null : reviewLabel(item.review);
      const title = [maskChoiceTitle(item), identity.get(item.id)].filter(Boolean).join(", ");
      const detail = [sourceName, resultSummary(item), status].filter(Boolean).join(", ");
      return { item, disposition, title, detail, label: `${title}, ${detail}` };
    });
  }, [snapshot.results, snapshot.jobs, snapshot.sources]);
}
