// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { LineageReview, ReviewAction, ReviewTip, LineageBinding } from "../../shared/lineage-review";
import type { ResearchDesktopApi, ResearchSource } from "../../shared/research-contracts";
import type { OrganoidGraph } from "../../shared/organoidtracker";
import { ReviewWorkspace } from "./ReviewWorkspace";
import { OrganoidTrackerPanel } from "../OrganoidTrackerPanel";

vi.mock("./LineageTree", () => ({
  LineageTree: ({ onSelectNode, onSelectEdge, selectedEdge, selectedNode, acceptedEdges, layout }:
    import("./LineageTree").LineageTreeProps) => <div aria-label="Mocked family tree">
    {layout.nodes.map(({index}) => <button key={index}
      aria-pressed={index === selectedNode}
      onClick={() => onSelectNode(index)}>Tree node {index + 1}</button>)}
    {layout.edges.map(({index}) => <button key={index}
      aria-pressed={index === selectedEdge} onClick={() => onSelectEdge(index)}>
      Tree edge {index + 1}{acceptedEdges?.has(index) ? " accepted" : ""}</button>)}
  </div>,
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  document.querySelectorAll("[data-lineage-host]").forEach(element => element.remove());
});
const graph: OrganoidGraph = {
  id: "a".repeat(32), graph_sha256: "a".repeat(64),
  file_sha256: "b".repeat(64), source_id: "c".repeat(32), source_sha256: "d".repeat(64),
  origin: "manually-annotated", first: 9, interval_s: 10, spacing_xyz_um: [.31, .32, 2],
  elapsed_s: [0,12.5,53.5], delta_t_origin_s: 100.5, schema: "loci.organoidtracker-aut-v1/2",
  nodes: [[9,1,3,4], [10,2,3,4], [10,5,4,3], [11,1.125,1.987,3], [11,2,3,2]],
  edges: [[0,1,.98,null], [0,2,.9,0], [1,3,null,1]],
};
const binding = { graph_id: graph.id, graph_sha256: graph.graph_sha256,
  source_id: graph.source_id, source_sha256: graph.source_sha256 };
const base: LineageReview = {
  schema: "loci.lineage-review/v1", ...binding, history_sha256: "f".repeat(64), revision: 0, events: [],
  accepted: [], edges: graph.edges, active: [], redo: [], divisions: [0], gaps: [],
};
const savedOne = (action: ReviewAction, updates: Partial<LineageReview> = {}): LineageReview => ({
  ...base, revision: 1, history_sha256: "1".repeat(64), active: [0],
  events: [{...action, before: base.history_sha256, recorded_at: "2026-12-14T03:45:00+00:00"}],
  accepted: [[0,1]], ...updates,
});
const props = () => {
  const initial = vi.fn(async (_binding: LineageBinding) => base);
  const append = vi.fn(async (_binding: LineageBinding, _tip: ReviewTip, action: ReviewAction) => savedOne(action));
  const audit = vi.fn(async (_binding: LineageBinding, _tip: ReviewTip) => ({
    bytes: 4590, sha256: "4".repeat(64), history_sha256: base.history_sha256,
  }));
  const api = { lineageReview: initial, appendLineageEdit: append, exportLineageAudit: audit,
    importOrganoidGraph: vi.fn(async () => graph) } as unknown as ResearchDesktopApi;
  const onPlane = vi.fn();
  const onClearFocus = vi.fn();
  const onClose = vi.fn();
  const host = document.createElement("div");
  host.setAttribute("data-lineage-host", "");
  document.body.append(host);
  return {
    initial, append, audit, onPlane, onClearFocus, host,
    input: { graph, api, onPlane, onClearFocus, onClose, host, busy: false, start: 0, canNavigate: true },
  };
};
const button = (name: string) => screen.getByRole("button", {name});
const click = (name: string) => fireEvent.click(button(name));
const filterBy = (value: string) => fireEvent.change(screen.getByLabelText("Links to review"), {target: {value}});
async function openView() {
  const data = props();
  const view = render(<ReviewWorkspace {...data.input}/>);
  await screen.findByText("Revision 0");
  return { ...data, view };
}

describe("manual link review", () => {
  it("follows the changed link through reroute, undo, redo and a new division", async () => {
    const { append } = await openView();
    const history: LineageReview["events"] = [];
    const rerouted: LineageReview["edges"] = [[0,2,.9,0], [0,4,null,null], graph.edges[2]];
    append.mockImplementation(async (_, tip, action) => {
      history.push({ ...action, before: tip.history_sha256, recorded_at: "2026-12-24T11:20:00Z" });
      const undo = action.edit.op === "undo";
      return {
        ...base, events: [...history], revision: history.length, history_sha256: String(history.length).repeat(64),
        edges: undo ? graph.edges : rerouted, accepted: undo ? [] : [[0,4]],
        active: undo ? [] : [0], redo: undo ? [0] : [],
      };
    });
    click("Reroute…");
    click("Tree node 5");
    click("Assign selected node as Child");
    click("Save edit");
    await screen.findByRole("heading", { name: "#1 → #5" });
    click("Undo");
    await screen.findByRole("heading", { name: "#1 → #2" });
    click("Redo");
    await screen.findByRole("heading", { name: "#1 → #5" });
    click("Undo");
    await screen.findByRole("heading", { name: "#1 → #2" });
    click("Set division…");
    expect(button("Assign selected node as Daughter 1")).toBeVisible();
    expect(append).toHaveBeenCalledTimes(4);
  });

  it("restores the original endpoints on undo and the parent on redo of a broken link", async () => {
    const { append } = await openView();
    const history: LineageReview["events"] = [];
    append.mockImplementation(async (_, tip, action) => {
      history.push({ ...action, before: tip.history_sha256, recorded_at: "2026-12-24T11:20:00Z" });
      const undo = action.edit.op === "undo";
      return { ...base, events: [...history], revision: history.length,
        edges: undo ? graph.edges : graph.edges.slice(1), divisions: undo ? [0] : [],
        active: undo ? [] : [0], redo: undo ? [0] : [] };
    });
    click("Break link");
    await screen.findByRole("heading", { name: "Node #1" });
    click("Undo");
    await screen.findByRole("heading", { name: "#1 → #2" });
    click("Redo");
    await screen.findByRole("heading", { name: "Node #1" });
    expect(button("New link…")).toBeEnabled();
  });

  it("preserves an unrelated link selection when undoing a reroute", async () => {
    const { append } = await openView();
    append.mockImplementationOnce(async (_, _tip, action) =>
      savedOne(action, { edges: [[0,2,.9,0], [0,4,null,null], graph.edges[2]], accepted: [[0,4]] }));
    append.mockResolvedValueOnce({ ...base, revision: 2, redo: [0] });
    click("Reroute…");
    click("Tree node 5");
    click("Assign selected node as Child");
    click("Save edit");
    await screen.findByText("Revision 1");
    click("Tree edge 3");
    click("Undo");
    await screen.findByText("Revision 2");
    expect(screen.getByRole("heading", { name: "#2 → #4" })).toBeVisible();
  });

  it("clears the tree, image marker and edit target when no links match", async () => {
    const { onClearFocus, append } = await openView();
    click("Show node 2 on image");
    filterBy("gaps");
    expect(button("Tree edge 1")).not.toBePressed();
    expect(screen.queryByRole("button", {pressed: true})).toBeNull();
    expect(screen.queryByRole("button", {name: /Accept link|Break link|Reroute|New link|Set division|Show node/})).toBeNull();
    expect(screen.queryByRole("group", {name: "Reported probabilities"})).toBeNull();
    expect(onClearFocus).toHaveBeenCalledOnce();
    expect(button("Previous review link")).toBeDisabled();
    expect(button("Next review link")).toBeDisabled();
    expect(screen.getByRole("status")).toHaveTextContent(/no links match/i);
    expect(append).not.toHaveBeenCalled();
    filterBy("low");
    expect(screen.queryByRole("button", {name: "Accept link"})).toBeNull();
    click("Next review link");
    expect(button("Tree edge 2")).toBePressed();
    filterBy("branches");
    expect(button("Tree edge 2")).toBePressed();
    expect(screen.getByText("Link 2 of 2")).toBeVisible();
  });

  it("keeps both neighbors of an accepted link in the unreviewed queue", async () => {
    const { append, onPlane } = await openView();
    append.mockImplementationOnce((_binding, _tip, action) => Promise.resolve(savedOne(action, {accepted: [[0,2]]})));
    filterBy("unreviewed");
    click("Next review link");
    button("Accept link").focus();
    click("Accept link");
    await screen.findByText("Revision 1");
    expect(append.mock.calls[0][2].edit).toEqual({op:"accept",from:0,to:2});
    expect(button("Tree edge 2 accepted")).not.toBePressed();
    expect(screen.queryByRole("button", {name: "Break link"})).toBeNull();
    expect(button("Previous review link")).toBeEnabled();
    const queue = screen.getByRole("group", {name: "Review link navigation"});
    expect(queue).toHaveFocus();
    fireEvent.keyDown(queue, {key: "ArrowRight"});
    expect(button("Tree edge 3")).toBePressed();
    expect(screen.getByText("Link 2 of 2")).toBeVisible();
    expect(onPlane).toHaveBeenLastCalledWith(1, graph.nodes[1]);
    click("Previous review link");
    expect(button("Tree edge 1")).toBePressed();
  });

  it("does not take focus back from another control while a link is saving", async () => {
    const { append } = await openView();
    let finish!: () => void;
    const saved = new Promise<void>(resolve => { finish = resolve; });
    append.mockImplementationOnce(async (_binding, _tip, action) => {
      await saved;
      return savedOne(action, { accepted: [[0, 2]] });
    });
    filterBy("unreviewed");
    click("Next review link");
    button("Accept link").focus();
    click("Accept link");
    const other = document.body.appendChild(document.createElement("button"));
    try {
      other.focus();
      await act(async () => { finish(); });
      await screen.findByText("Revision 1");
      expect(button("Previous review link")).toBeEnabled();
      expect(other).toHaveFocus();
    } finally {
      other.remove();
    }
  });

  it("keeps the original place when rerouting out of the filter to a later parent", async () => {
    const { append } = await openView();
    append.mockImplementationOnce((_binding, _tip, action) => Promise.resolve(savedOne(action, {
      edges: [graph.edges[0], graph.edges[2], [2,4,null,null]], accepted: [[2,4]], divisions: [],
    })));
    filterBy("unreviewed");
    click("Next review link");
    click("Reroute…");
    expect(screen.getByLabelText("Links to review")).toBeDisabled();
    click("Tree node 3");
    click("Assign selected node as Parent");
    click("Tree node 5");
    click("Assign selected node as Child");
    click("Save edit");
    await screen.findByText("Revision 1");
    expect(append.mock.calls[0][2].edit).toEqual({op:"reroute", from:0, to:2, new_from:2, new_to:4});
    expect(screen.getByLabelText("Links to review")).toHaveValue("unreviewed");
    expect(screen.queryByRole("button", {pressed: true})).toBeNull();
    expect(button("Previous review link")).toBeEnabled();
    click("Next review link");
    expect(screen.getByRole("heading", {name: "#2 → #4"})).toBeVisible();
  });

  it("clears a completed queue on authoritative reload and scopes explicit tree picks to all links", async () => {
    const { initial, input, onClearFocus } = props();
    const single = {edges: [graph.edges[0]], divisions: []};
    initial.mockResolvedValueOnce({...base, ...single});
    render(<ReviewWorkspace {...input} graph={{...graph, edges: single.edges}}/>);
    await screen.findByText("Revision 0");
    filterBy("unreviewed");
    click("Show node 2 on image");
    initial.mockResolvedValueOnce(savedOne({
      request_id: "2".repeat(32), review_ms: null, edit: {op:"accept", from:0, to:1},
    }, single));
    click("Reload review");
    await screen.findByText("All links reviewed.");
    expect(onClearFocus).toHaveBeenCalledOnce();
    expect(button("Next review link")).toBeDisabled();
    expect(button("Previous review link")).toBeDisabled();
    expect(screen.queryByRole("button", {name: "Reroute…"})).toBeNull();
    click("Tree edge 1 accepted");
    expect(screen.getByLabelText("Links to review")).toHaveValue("all");
    expect(screen.getByText("Link 1 of 1")).toBeVisible();
    expect(button("Accept link")).toBeDisabled();
  });

  it("keeps navigation keys on the queue, preserves focus at the ends and identifies both image targets", async () => {
    const { onPlane, append } = await openView();
    const next = button("Next review link");
    const queue = screen.getByRole("group", {name: "Review link navigation"});
    for (const field of [screen.getByLabelText("Links to review"), screen.getByLabelText("Node number"), button("Tree node 1")])
      expect(fireEvent.keyDown(field, {key:"ArrowRight"})).toBe(true);
    next.focus();
    expect(fireEvent.keyDown(next, {key:"ArrowRight", altKey:true})).toBe(true);
    expect(onPlane).not.toHaveBeenCalled();
    fireEvent.keyDown(next, {key:"End"});
    expect(next).toBeDisabled();
    expect(queue).toHaveFocus();
    expect(screen.getByText("Link 3 of 3")).toBeVisible();
    const parent = button("Show node 2 on image"), child = button("Show node 4 on image");
    expect(parent).toHaveTextContent("Parent #2 at frame 2");
    expect(child).toHaveTextContent("Child #4 at frame 3");
    expect(parent).toHaveAccessibleDescription("Parent #2 at frame 2, 12.5 s, XYZ 2, 3, 4 px");
    expect(child).toHaveAccessibleDescription("Child #4 at frame 3, 53.5 s, XYZ 1.125, 1.987, 3 px");
    expect(onPlane).toHaveBeenLastCalledWith(1, graph.nodes[1]);
    fireEvent.keyDown(queue, {key:"ArrowRight"});
    expect(onPlane).toHaveBeenCalledOnce();
    fireEvent.keyDown(queue, {key:"ArrowLeft"});
    expect(button("Tree edge 2")).toBePressed();
    fireEvent.keyDown(queue, {key:"Home"});
    expect(button("Tree edge 1")).toBePressed();
    expect(button("Previous review link")).toBeDisabled();
    expect(append).not.toHaveBeenCalled();
  });

  it("retains the parent and advances past a broken link even when the edge indices shift", async () => {
    const { append, onClearFocus } = await openView();
    append.mockImplementationOnce((_binding, _tip, action) => Promise.resolve(savedOne(action, {
      edges: [graph.edges[0], graph.edges[2]], accepted: [], divisions: [],
    })));
    click("Next review link");
    click("Show node 3 on image");
    click("Break link");
    await screen.findByText("Revision 1");
    // The revision renders before the effect clears the removed endpoint.
    await waitFor(() => expect(onClearFocus).toHaveBeenCalledOnce());
    expect(button("Tree node 1")).toBePressed();
    expect(button("New link…")).toBeEnabled();
    expect(button("Previous review link")).toBeEnabled();
    click("Next review link");
    expect(screen.getByRole("heading", {name: "#2 → #4"})).toBeVisible();
    expect(button("Next review link")).toBeDisabled();
  });

  it("opens measured sequences, locates endpoints on the original grid, and restores the original inspector", async () => {
    const { input, onPlane, host, initial } = props();
    const source: ResearchSource = {
      id: graph.source_id, sha256: graph.source_sha256, name: "series.ome.tif",
      metadata: {dimensions:{t:3,z:5,c:1,y:10,x:12}, format:"OME-TIFF",
        physical_calibration:{unit:"µm", spacing:[2,.32,.31]}, timing:{source:"ome-plane-delta-t"}},
    };
    render(<OrganoidTrackerPanel {...input} treeHost={host} source={source}/>);
    fireEvent.change(screen.getByLabelText(/time point at the first/), {target:{value:"9"}});
    click("Choose .aut graph…");
    fireEvent.click(await screen.findByRole("button", {name: "Review lineage tree"}));
    await screen.findByText("Revision 0");
    expect(initial).toHaveBeenCalledWith(binding);
    expect(host).toContainElement(button("Tree node 4"));
    click("Tree node 4");
    expect(onPlane).toHaveBeenLastCalledWith(2, [11,1.125,1.987,3]);
    expect(screen.getByText("53.5 s")).toBeInTheDocument();
    click("Incoming link");
    expect(onPlane).toHaveBeenLastCalledWith(1, graph.nodes[1]);
    expect(screen.getByText(/generation 2, 41 s/)).toBeVisible();
    click("Show node 4 on image");
    expect(onPlane).toHaveBeenLastCalledWith(2, graph.nodes[3]);
    click("Original graph");
    expect(host).toBeEmptyDOMElement();
    expect(button("Review lineage tree")).toBeEnabled();
  });

  it("separates zero and unavailable probabilities and keeps loops accessible from a detached inspector", async () => {
    const { onPlane, host, input, view } = await openView();
    const select = screen.getByLabelText("Links to review");
    fireEvent.change(select, { target: {value:"low"} });
    click("Next review link");
    expect(button("Tree edge 2")).toBePressed();
    expect(button("Next review link")).toBeDisabled();
    const zero = screen.getByTitle("Marginal probability (full precision): 0");
    expect(zero).toHaveAttribute("value", "0");
    expect(zero).toHaveTextContent(/^0$/);
    expect(zero).toBeVisible();
    fireEvent.change(select,{ target:{value:"missing"} });
    click("Next review link");
    expect(button("Tree edge 1")).toBePressed();
    expect(screen.getByText("Marginal unavailable")).toBeVisible();
    view.rerender(<ReviewWorkspace {...input} host={null} canNavigate={false}/>);
    expect(host).toBeEmptyDOMElement();
    expect(button("Show node 1 on image")).toBeDisabled();
    onPlane.mockClear();
    click("Tree node 3");
    expect(onPlane).not.toHaveBeenCalled();
    expect(button("Tree node 3")).toBePressed();
  });

  it("uses exact revision and graph identities, pauses timing on blur and prevents overlapping saves", async () => {
    const { append, audit } = await openView();
    let finish!: () => void;
    append.mockImplementationOnce((_binding, _tip, action) =>
      new Promise<LineageReview>(res => { finish = () => res(savedOne(action)); }));
    const now = vi.spyOn(performance, "now").mockReturnValue(500);
    click("Time next edit");
    now.mockReturnValue(1800.25);
    fireEvent(window, new Event("blur"));
    now.mockReturnValue(2800);
    click("Resume timer");
    now.mockReturnValue(3900);
    click("Accept link");
    expect(button("Accept link")).toBeDisabled();
    expect(button("Export audit…")).toBeDisabled();
    click("Accept link");
    expect(append).toHaveBeenCalledTimes(1);
    expect(append).toHaveBeenCalledWith(binding, {revision:0, history_sha256:base.history_sha256}, {
      edit:{op:"accept",from:0,to:1}, review_ms:2400, request_id:expect.stringMatching(/^[0-9a-f]{32}$/),
    });
    now.mockRestore();
    await act(async () => { finish(); });
    expect(button("Tree edge 1 accepted")).toBePressed();
    expect(button("Accept link")).toBeDisabled();
    expect(button("Time next edit")).toBeEnabled();
    click("Export audit…");
    await screen.findByText(/Exported revision 1/);
    expect(audit).toHaveBeenCalledWith(binding, {revision:1, history_sha256:"1".repeat(64)});
    fireEvent.click(screen.getByText("History (1)"));
    expect(screen.getByText(/2.4 s recorded across/)).toBeVisible();
  });

  it("prevents conflicting assignments and previews a real gap before submitting one division", async () => {
    const { append } = await openView();
    click("Set division…");
    click("Tree node 2");
    click("Assign selected node as Daughter 1");
    click("Tree node 4");
    click("Assign selected node as Daughter 2");
    expect(screen.getByRole("alert")).toHaveTextContent(/already has a parent/);
    expect(button("Save edit")).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Node number"), {target: {value:"5"}});
    click("Find node");
    click("Assign selected node as Daughter 2");
    expect(screen.getByText(/creates a gap/)).toBeVisible();
    expect(button("Undo")).toBeDisabled();
    click("Save edit");
    await screen.findByText("Revision 1");
    expect(append).toHaveBeenCalledOnce();
    expect(append.mock.calls[0][2]).toMatchObject({review_ms:null,edit:{op:"division",parent:0,daughters:[1,4]}});
  });

  it("preserves current state on a rejected edit and reconciles a lost response before another save", async () => {
    const { append, initial } = await openView();
    append.mockRejectedValueOnce(new Error("That edge has moved"));
    click("Accept link");
    expect(await screen.findByRole("alert")).toHaveTextContent("That edge has moved");
    expect(button("Accept link")).toBeEnabled();
    append.mockRejectedValueOnce(new Error("Disconnected"));
    initial.mockResolvedValueOnce(savedOne(append.mock.calls[0][2]));
    click("Accept link");
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/check saved revision 1/i));
    expect(button("Accept link")).toBeDisabled();
    expect(append).toHaveBeenCalledTimes(2);
    expect(initial).toHaveBeenCalledTimes(3);
  });

  it("requires recovery after a failed authoritative readback, and leaves no dock after closing", async () => {
    const { append, initial, view, host } = await openView();
    append.mockRejectedValueOnce(new Error("Lost response"));
    initial.mockRejectedValueOnce(new Error("Unavailable"));
    click("Accept link");
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(/reload before editing/i));
    expect(button("Accept link")).toBeDisabled();
    expect(button("Export audit…")).toBeDisabled();
    click("Reload review");
    await waitFor(() => expect(button("Accept link")).toBeEnabled());
    view.unmount();
    expect(host).toBeEmptyDOMElement();
  });
});
