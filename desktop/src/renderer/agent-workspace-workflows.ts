import { useEffect, useMemo, useState } from "react";
import type { ResearchAgentTargetReference, ResearchDesktopApi, ResearchSnapshot } from "../shared/research-contracts";
import { checkedGraphWorkflow } from "../shared/workflow-graph-contracts";
import { checkedWorkflow } from "./workflow-editor";

export interface AgentWorkflowNavigation {
  requestId: string;
  target: ResearchAgentTargetReference;
  version: 1 | 2;
  current(): boolean;
}
export interface AgentWorkflowNavigationProps {
  agentNavigation?: AgentWorkflowNavigation | null;
  onAgentNavigationComplete?: (requestId: string, error?: string) => void;
}
export function assertAgentWorkflow(record: { id: string; revision: number; data: { definition_sha256: string } }, target: ResearchAgentTargetReference): void {
  if (target.kind !== "workflow" || record.id !== target.id ||
      (target.revision !== undefined && target.revision !== record.revision) ||
      (target.sha256 !== undefined && target.sha256 !== record.data.definition_sha256))
    throw new Error("The recorded workflow revision changed. Refresh its evidence before opening it.");
}

type WorkflowTarget = ResearchAgentTargetReference & { version: 1 | 2 };

function workflowSignature(sessions: ResearchSnapshot["agent_sessions"]): string | null {
  const workflows: ResearchAgentTargetReference[] = [];
  const collect = (item: { targets?: ResearchAgentTargetReference[] }) => {
    for (const target of item.targets ?? []) if (target.kind === "workflow") workflows.push(target);
  };
  sessions?.events?.forEach(collect);
  sessions?.approvals?.forEach(collect);
  for (const task of sessions?.tasks ?? []) {
    collect(task);
    task.steps?.forEach(collect);
    task.assessments?.forEach(collect);
  }
  return workflows.length ? JSON.stringify(workflows) : null;
}

/** Bounded document metadata reads, triggered by retained workflow evidence, never a snapshot poller. */
export function useAgentWorkflowTargets(api: ResearchDesktopApi, snapshot: ResearchSnapshot | null, scope: string, enabled: boolean) {
  const classic = Boolean(snapshot?.operations.workflow_list), graph = Boolean(snapshot?.operations.workflow_graph_list);
  const sessions = enabled && (classic || graph) ? snapshot?.agent_sessions : undefined;
  const signature = useMemo(() => workflowSignature(sessions), [sessions]);
  const projectId = snapshot?.project.project_id;
  // Hide a previous response in the very render that changes its study or evidence.
  const request = useMemo(() => signature ? { api, scope, projectId, classic, graph, signature } : null,
    [api, scope, projectId, classic, graph, signature]);
  const empty = useMemo<WorkflowTarget[]>(() => [], []);
  const [value, setValue] = useState<{ request: NonNullable<typeof request>; targets: WorkflowTarget[] } | null>(null);
  useEffect(() => {
    if (!request) { setValue(null); return; }
    const { api, classic, graph } = request;
    let alive = true;
    void Promise.all(([1, 2] as const).map(async version => {
      if (version === 1 ? !classic : !graph) return [];
      const output = await api.execute(version === 1 ? "workflow_list" : "workflow_graph_list", {}) as { workflows?: unknown[] };
      if (!Array.isArray(output.workflows) || output.workflows.length > 1000) throw new Error("The workflow library is unavailable.");
      return output.workflows.map(raw => {
        const record = version === 1 ? checkedWorkflow(raw) : checkedGraphWorkflow(raw);
        return { kind: "workflow" as const, id: record.id, revision: record.revision, sha256: record.data.definition_sha256, version };
      });
    })).then(groups => { if (alive) setValue({ request, targets: groups.flat() }); })
      .catch(() => { if (alive) setValue(null); });
    return () => { alive = false; };
  }, [request]);
  return value?.request === request ? value.targets : empty;
}
