// @vitest-environment jsdom
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ResearchAgentTargetReference, ResearchDesktopApi, ResearchSnapshot } from "../shared/research-contracts";
import { assertAgentWorkflow, useAgentWorkflowTargets } from "./agent-workspace-workflows";

afterEach(cleanup);
const target = { kind: "workflow", id: "a".repeat(32), revision: 1, sha256: "b".repeat(64) } as const;
const classic = { id: target.id, revision: 1, data: { definition_sha256: target.sha256,
  definition: { schema: "loci.workflow/v1", nodes: [], edges: [] } } };
const graph = { kind: "workflow", id: "c".repeat(32), revision: 2, data: { schema: "loci.saved-workflow/v2",
  definition_sha256: "d".repeat(64), definition: { schema: "loci.workflow/v2", name: "Graph", inputs: {}, outputs: {},
    nodes: [{ id: "labels", operation: "run_recipe", contract_version: 1, inputs: {}, settings: {} }], working_bytes: 16777216 } } };
const operations = { workflow_list: true, workflow_graph_list: true };
function snapshot(agent_sessions: object, available: object = operations) {
  return { project: { project_id: "1".repeat(32) }, operations: available, agent_sessions } as unknown as ResearchSnapshot;
}
function mount(initial: ResearchSnapshot, read = async (op: string): Promise<unknown> => ({
  workflows: [op === "workflow_list" ? classic : graph],
})) {
  const execute = vi.fn(read), api = { execute } as unknown as ResearchDesktopApi;
  const view = renderHook(({ study, scope, enabled }) => useAgentWorkflowTargets(api, study, scope, enabled),
    { initialProps: { study: initial, scope: "first", enabled: true } });
  return { execute, result: view.result, unmount: view.unmount,
    show: (study: ResearchSnapshot, scope = "first", enabled = true) => view.rerender({ study, scope, enabled }) };
}

it("skips both libraries across idle, unrelated, resumed and reopened studies without workflow evidence", async () => {
  const f = mount(snapshot({}));
  await act(async () => {});
  const counts = [f.execute.mock.calls.length];
  const unrelated = snapshot({ approvals: [{ targets: [{ kind: "job", id: "1".repeat(32) }] }] });
  for (const [scope, enabled] of [["first", true], ["first", false], ["first", true], ["second", true]] as const) {
    f.show(unrelated, scope, enabled);
    await act(async () => {});
    counts.push(f.execute.mock.calls.length);
  }
  expect(counts).toEqual([0, 0, 0, 0, 0]);
  expect(f.result.current).toEqual([]);
});

it.each(["events", "approvals", "tasks", "steps", "assessments"])("finds retained workflow evidence in %s", async location => {
  const entry = { targets: [target] };
  const sessions = location === "steps" || location === "assessments"
    ? { tasks: [{ targets: [], [location]: [entry] }] } : { [location]: [entry] };
  const f = mount(snapshot({}));
  f.show(snapshot(sessions));
  await act(async () => {});
  expect(f.execute.mock.calls).toEqual([["workflow_list", {}], ["workflow_graph_list", {}]]);
  expect(f.result.current).toEqual([{ ...target, version: 1 },
    { kind: "workflow", id: graph.id, revision: graph.revision, sha256: graph.data.definition_sha256, version: 2 }]);
  f.show(snapshot(structuredClone(sessions)));
  expect(f.execute).toHaveBeenCalledTimes(2);
  f.show(snapshot({}));
  expect(f.result.current).toEqual([]);
  expect(f.execute).toHaveBeenCalledTimes(2);
});

it("drops late and stale reads on revision change, study replacement, suspension and close", async () => {
  const study = (reference: ResearchAgentTargetReference) => snapshot({ events: [{ targets: [reference] }] }, { workflow_list: true });
  const replies: Array<(value: unknown) => void> = [];
  const f = mount(study(target), () => new Promise(resolve => replies.push(resolve)));
  const changed = { ...target, revision: 2, sha256: "f".repeat(64) };
  const latest = { ...classic, revision: changed.revision, data: { ...classic.data, definition_sha256: changed.sha256 } };
  f.show(study(changed));
  await act(async () => replies[1]({ workflows: [latest] }));
  await act(async () => replies[0]({ workflows: [classic] }));
  expect(f.result.current).toEqual([{ ...changed, version: 1 }]);
  expect(() => assertAgentWorkflow(latest, target)).toThrow("revision changed");
  expect(() => assertAgentWorkflow(latest, { ...changed, sha256: target.sha256 })).toThrow("revision changed");
  f.show(study(changed), "replacement");
  expect(f.result.current).toEqual([]);
  f.show(study(changed), "replacement", false);
  await act(async () => replies[2]({ workflows: [latest] }));
  expect(f.result.current).toEqual([]);
  f.show(study(changed), "replacement");
  f.show(snapshot({}), "replacement");
  await act(async () => replies[3]({ workflows: [latest] }));
  expect(f.result.current).toEqual([]);
  f.show(study(target), "replacement");
  f.unmount();
  await act(async () => replies[4]({ workflows: [classic] }));
  expect(f.execute.mock.calls.map(([op]) => op)).toEqual(Array(5).fill("workflow_list"));
});

it("checks a graph-only approval again on project replacement and fails closed on invalid records", async () => {
  const evidence = { kind: "workflow", id: graph.id, revision: graph.revision, sha256: graph.data.definition_sha256 };
  const study = snapshot({ approvals: [{ targets: [evidence] }] }, { workflow_graph_list: true });
  const f = mount(study);
  await act(async () => {});
  expect(f.result.current).toEqual([{ ...evidence, version: 2 }]);
  f.execute.mockResolvedValueOnce({ workflows: [graph, { ...graph, revision: 0 }] });
  f.show({ ...study, project: { project_id: "2".repeat(32), title: "Replacement" } });
  expect(f.result.current).toEqual([]);
  await act(async () => {});
  expect(f.result.current).toEqual([]);
  expect(f.execute.mock.calls).toEqual([["workflow_graph_list", {}], ["workflow_graph_list", {}]]);
});
