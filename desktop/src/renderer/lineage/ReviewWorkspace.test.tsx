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
async function openView() {
  const data = props();
  const view = render(<ReviewWorkspace {...data.input}/>);
  await screen.findByText("Revision 0");
  return { ...data, view };
}

describe("manual link review", () => {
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
