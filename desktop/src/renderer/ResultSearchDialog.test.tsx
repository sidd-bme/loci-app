// @vitest-environment jsdom
import { useState } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import type { ResearchResult, ResearchSnapshot, ResearchSource } from "../shared/research-contracts";
import type { ResultHit, ResultPage, ResultQuery } from "../shared/result-search";
import { ResultSearchDialog } from "./ResultSearchDialog";
import { WorkspaceRecordActions } from "./WorkspaceRecordActions";

const project = "f".repeat(32);
const source: ResearchSource = { id: "a".repeat(32), name: "Long same filename.ome.tif", sha256: "7".repeat(64), metadata: {} };
const other = { ...source, id: "b".repeat(32), sha256: "9".repeat(64) };
const stamp = "1".repeat(64);
const hits = Array.from({ length: 51 }, (_, i): ResultHit => ({
  source_id: i === 50 ? other.id : source.id,
  source_sha256: i === 50 ? other.sha256 : source.sha256,
  kind: "segmentation", method_label: "Threshold segmentation", id: (i + 1).toString(16).padStart(32, "0"),
  created_at: "2026-12-12T12:31:05.012430+00:00",
  revision_hash: (i + 512).toString(16).padStart(64, "9"), parent_id: null,
  disposition: i === 50 ? "reviewed" : "pending",
}));
const results = hits.map(({ disposition, ...row }): ResearchResult => ({
  ...row, object_count: 0, review: disposition === "pending" ? null : { disposition },
}));
const snap: ResearchSnapshot = {
  project: { title: "Runs", project_id: project }, sources: [source, other], results, jobs: [],
  operations: {}, recipes: [], displays: [], samples: [], selections: [],
  workspace: { revision: 4, closed_sources: [], hidden_results: [] },
};
function page(items = hits.slice(0, 50), more = false): ResultPage {
  return { project_id: project, workspace_revision: 4, window: stamp, items,
    next_cursor: more ? { before: items.at(-1)!.id, window: stamp, scope: "e".repeat(64) } : null };
}
const origShow = HTMLDialogElement.prototype.showModal, origClose = HTMLDialogElement.prototype.close;
beforeAll(() => {
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});
afterAll(() => {
  HTMLDialogElement.prototype.showModal = origShow;
  HTMLDialogElement.prototype.close = origClose;
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function setup(run: (q: ResultQuery) => Promise<ResultPage> = async q => q.cursor ? page([hits[50]]) : page(undefined, true)) {
  const api = {
    searchResults: vi.fn((_id: string, q: ResultQuery) => run(q)),
    cancelResultSearch: vi.fn(async (_id: string) => {}),
  };
  const props = { api, snapshot: snap, disabled: false, sourceId: source.id,
    onClose: vi.fn(), onInspect: vi.fn(async (_item: ResearchResult) => {}), onRefresh: vi.fn(async () => {}) };
  const view = render(<ResultSearchDialog {...props} />);
  return { api, props, view };
}
const input = () => screen.getByRole("searchbox");
const rows = () => within(screen.getByRole("group", { name: "Matching results" })).queryAllByRole("button", { name: /^Open / });
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

describe("Saved results", () => {
  it("opens a specific revision on another image with identical name and retains only one page of buttons", async () => {
    const { api, props } = setup();
    await screen.findByText("Results 1–50");
    expect(rows()).toHaveLength(50);
    expect(document.activeElement).toBe(input());
    fireEvent.keyDown(input(), { key: "ArrowDown" });
    expect(document.activeElement).toBe(rows()[0]);
    fireEvent.keyDown(rows()[0], { key: "End" });
    expect(document.activeElement).toBe(rows()[49]);
    fireEvent.keyDown(rows()[49], { key: "ArrowUp" });
    expect(document.activeElement).toBe(rows()[48]);
    click("Record");
    expect(screen.getByText(results[48].revision_hash)).toBeTruthy();
    click("Next result page");
    expect(screen.queryByText(results[48].revision_hash)).toBeNull();
    await screen.findByText("Result 51 of 51");
    expect(rows()).toHaveLength(1);
    expect(api.searchResults.mock.calls[1][1].cursor).toEqual(page(undefined, true).next_cursor);
    fireEvent.click(rows()[0]);
    await waitFor(() => expect(props.onClose).toHaveBeenCalledOnce());
    expect(props.onInspect).toHaveBeenCalledWith(results[50]);
    expect(props.onInspect.mock.calls[0][0]).toBe(results[50]);
    expect(api.cancelResultSearch).not.toHaveBeenCalled();
  });

  it("does not rewind onto a new study window even when moving back to page one", async () => {
    let changed = false;
    const { api, props } = setup(async q => q.cursor ? page([hits[50]]) : {
      ...page(undefined, true), window: changed ? "2".repeat(64) : stamp,
      next_cursor: { ...page(undefined, true).next_cursor!, window: changed ? "2".repeat(64) : stamp },
    });
    await screen.findByText("Results 1–50");
    click("Next result page");
    await screen.findByText("Result 51 of 51");
    changed = true;
    click("Previous result page");
    expect((await screen.findByRole("alert")).textContent).toMatch(/changed/);
    expect(rows()).toHaveLength(0);
    expect(api.searchResults.mock.calls[2][1].cursor).toBeNull();
    click("Refresh study");
    await screen.findByText("Results 1–50");
    expect(props.onRefresh).toHaveBeenCalledOnce();
    expect(props.onInspect).not.toHaveBeenCalled();
  });

  it("filters by review, image and search terms and restarts from the newest result", async () => {
    const { api } = setup(async q => !q.source_id ? page([hits[50]]) : page([]));
    await screen.findByText("1 result");
    fireEvent.change(screen.getByLabelText("Search in"), { target: { value: source.id } });
    fireEvent.change(screen.getByLabelText("Review state"), { target: { value: "reviewed" } });
    fireEvent.change(input(), { target: { value: "threshold 2026-12" } });
    await screen.findByText(/No saved results match/);
    expect(api.searchResults.mock.calls.at(-1)?.[1]).toEqual({
      project_id: project, source_id: source.id, query: "threshold 2026-12", cursor: null,
      disposition: "reviewed", limit: 50, visibility: "visible",
    });
    click("Clear filters");
    await screen.findByText("1 result");
    expect(api.searchResults.mock.calls.at(-1)?.[1].source_id).toBeNull();
  });

  it("discards late answers and sends targeted cancellation for abandoned reads and unmount", async () => {
    let resolve!: (result: ResultPage) => void;
    const early = new Promise<ResultPage>(done => { resolve = done; });
    const pending = new Promise<ResultPage>(() => {});
    let count = 0;
    const { api, view } = setup(async () => [early, Promise.resolve(page([hits[49]])), pending][count++]);
    await waitFor(() => expect(api.searchResults).toHaveBeenCalledOnce());
    fireEvent.change(screen.getByLabelText("Search in"), { target: { value: source.id } });
    await screen.findByText("1 result");
    expect(api.cancelResultSearch.mock.calls).toEqual([[api.searchResults.mock.calls[0][0]]]);
    await act(async () => resolve(page([hits[0]])));
    click("Record");
    expect(screen.getByText(results[49].revision_hash)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Review state"), { target: { value: "pending" } });
    await waitFor(() => expect(api.searchResults).toHaveBeenCalledTimes(3));
    view.unmount();
    expect(api.cancelResultSearch).toHaveBeenLastCalledWith(api.searchResults.mock.calls[2][0]);
    expect(new Set(api.searchResults.mock.calls.map(([id]) => id)).size).toBe(3);
  });
  it.each(["revision_hash", "source_sha256", "source_id", "kind", "method_label", "parent_id", "created_at", "review", "workspace"])(
    "blocks opening after %s drift in the live snapshot", async field => {
      const { props, view } = setup(async () => page([hits[0]]));
      await screen.findByText("1 result");
      const next = structuredClone(snap);
      if (field === "workspace") next.workspace!.revision += 1;
      else Object.assign(next.results[0], { [field]: field === "review" ? { disposition: "excluded" } : "other" });
      view.rerender(<ResultSearchDialog {...props} snapshot={next} />);
      expect(screen.getByRole("alert").textContent).toMatch(/changed/);
      expect(rows()).toHaveLength(0);
      click("Open result");
      expect(props.onInspect).not.toHaveBeenCalled();
    });

  it("restores a cleared result only after explicit confirmation and offers exact undo for a closed image", async () => {
    const onChange = vi.fn(), onClose = vi.fn(), onInspect = vi.fn();
    const result = results[50];
    const closed = { ...snap, sources: [source], results: results.slice(0, -1),
      workspace: { revision: 4, closed_sources: [other], hidden_results: [result] } };
    const opened = { ...snap, workspace: { ...snap.workspace!, revision: 5 } };
    const api = {
      searchResults: vi.fn(async (_id: string, q: ResultQuery) => page(q.visibility === "hidden" ? [hits[50]] : [])),
      updateWorkspace: vi.fn(async () => opened),
    };
    const props = { api, source, busy: false, onChange, onBusy: vi.fn(), onError: vi.fn() };
    const view = render(<WorkspaceRecordActions {...props} snapshot={closed} finder={{ onClose, onInspect, onRefresh: vi.fn() }} />);
    await screen.findByText(/No saved results match/);
    fireEvent.change(screen.getByLabelText("Working list"), { target: { value: "hidden" } });
    fireEvent.click(await screen.findByRole("button", { name: /^Select cleared result on closed image/ }));
    expect(api.updateWorkspace).not.toHaveBeenCalled();
    click("Reopen image and restore");
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(onInspect).not.toHaveBeenCalled();
    expect(api.updateWorkspace).toHaveBeenCalledWith({ expected_revision: 4,
      sources: [{ id: other.id, sha256: other.sha256, visible: true }],
      results: [{ id: result.id, revision_hash: result.revision_hash, visible: true }],
    });
    expect(onChange).toHaveBeenCalledWith(opened);
    view.rerender(<WorkspaceRecordActions {...props} snapshot={opened} />);
    click("Undo");
    expect(api.updateWorkspace).toHaveBeenLastCalledWith({ expected_revision: 5,
      sources: [{ id: other.id, sha256: other.sha256, visible: false }],
      results: [{ id: result.id, revision_hash: result.revision_hash, visible: false }],
    });
    await act(async () => {});
  });

  it("recovers to All images on a single refresh when the active image changes during await onRefresh", async () => {
    let revision = 4;
    const nextSnap: ResearchSnapshot = { ...snap, workspace: { ...snap.workspace!, revision: 5 } };
    const { api, props, view } = setup(async q => ({
      ...page(q.source_id === null ? [hits[0], hits[50]] : [hits[0]]),
      workspace_revision: revision,
    }));
    await screen.findByText("Results 1–2 of 2");
    fireEvent.change(screen.getByLabelText("Search in"), { target: { value: source.id } });
    await screen.findByText("1 result");

    let finishRefresh!: () => void;
    props.onRefresh.mockImplementationOnce(() => new Promise<void>(done => { finishRefresh = done; }));
    revision = 5;
    click("Refresh study results");
    await waitFor(() => expect(props.onRefresh).toHaveBeenCalledOnce());

    // Active image changes while onRefresh() is still awaiting.
    view.rerender(<ResultSearchDialog {...props} snapshot={nextSnap} sourceId={other.id} />);
    await act(async () => { finishRefresh(); });

    await screen.findByText("Results 1–2 of 2");
    expect(screen.queryByRole("alert")).toBeNull();
    expect((screen.getByLabelText("Search in") as HTMLSelectElement).value).toBe("");
    expect(screen.getByText(/Current image changed\. Showing all images/)).toBeTruthy();
    const afterRefresh = api.searchResults.mock.calls.slice(2);
    expect(afterRefresh).toHaveLength(1);
    expect(afterRefresh[0][1].source_id).toBeNull();
  });

  it("reconciles post-promise source changes from batched parent state or immediate rerender without retargeting", async () => {
    const nextSnap: ResearchSnapshot = { ...snap, workspace: { ...snap.workspace!, revision: 5 } };
    let revision = 4;
    const api = {
      searchResults: vi.fn(async (_id: string, q: ResultQuery) => ({
        ...page(q.source_id === null ? [hits[0], hits[50]] : [hits[0]]),
        workspace_revision: revision,
      })),
      cancelResultSearch: vi.fn(async (_id: string) => {}),
    };
    const onRefresh = vi.fn(async () => {});
    function ParentHarness() {
      const [state, setState] = useState<{ snapshot: ResearchSnapshot; sourceId: string | null }>({
        snapshot: snap, sourceId: source.id,
      });
      return <ResultSearchDialog api={api} snapshot={state.snapshot} sourceId={state.sourceId} disabled={false}
        onClose={vi.fn()} onInspect={vi.fn(async () => {})}
        onRefresh={async () => {
          await onRefresh();
          revision = 5;
          // Mirrors ResearchWorkbench adopt(next): queues state updates just before resolving.
          setState({ snapshot: nextSnap, sourceId: other.id });
        }} />;
    }
    render(<ParentHarness />);
    await screen.findByText("Results 1–2 of 2");
    fireEvent.change(screen.getByLabelText("Search in"), { target: { value: source.id } });
    await screen.findByText("1 result");

    click("Refresh study results");
    await screen.findByText("Results 1–2 of 2");
    expect(onRefresh).toHaveBeenCalledOnce();
    expect((screen.getByLabelText("Search in") as HTMLSelectElement).value).toBe("");
    expect(screen.getByText(/Current image changed\. Showing all images/)).toBeTruthy();
    const postRefreshCalls = api.searchResults.mock.calls.slice(2);
    expect(postRefreshCalls).toHaveLength(1);
    expect(postRefreshCalls[0][1].source_id).toBeNull();
    expect(postRefreshCalls.some(([, q]) => q.source_id === other.id)).toBe(false);
  });

  it("recovers when source becomes null right after onRefresh resolves and preserves Current image when unchanged", async () => {
    let revision = 4;
    const rev5Snap: ResearchSnapshot = { ...snap, workspace: { ...snap.workspace!, revision: 5 } };
    const rev6Closed: ResearchSnapshot = {
      ...snap, sources: [], results: [],
      workspace: { revision: 6, closed_sources: [source, other], hidden_results: [] },
    };
    const { api, props, view } = setup(async q => ({
      ...page(revision === 6 ? [] : q.source_id ? [hits[0]] : [hits[0], hits[50]]),
      workspace_revision: revision,
    }));
    await screen.findByText("Results 1–2 of 2");
    fireEvent.change(screen.getByLabelText("Search in"), { target: { value: source.id } });
    await screen.findByText("1 result");

    // 1) Snapshot updates just after onRefresh() resolves, with sourceId unchanged -> preserve Current image.
    let finishUnchanged!: () => void;
    props.onRefresh.mockImplementationOnce(() => new Promise<void>(done => { finishUnchanged = done; }));
    revision = 5;
    click("Refresh study results");
    await waitFor(() => expect(props.onRefresh).toHaveBeenCalledTimes(1));
    await act(async () => { finishUnchanged(); });
    view.rerender(<ResultSearchDialog {...props} snapshot={rev5Snap} sourceId={source.id} />);
    await screen.findByText("1 result");
    expect((screen.getByLabelText("Search in") as HTMLSelectElement).value).toBe(source.id);
    expect(screen.queryByText(/Current image changed/)).toBeNull();
    expect(api.searchResults.mock.calls.at(-1)?.[1].source_id).toBe(source.id);

    // 2) Later live drift without clicking refresh still pauses and keeps the drifted filter visible.
    view.rerender(<ResultSearchDialog {...props} snapshot={rev5Snap} sourceId={other.id} />);
    expect(screen.getByRole("alert").textContent).toMatch(/changed/);
    expect((screen.getByLabelText("Search in") as HTMLSelectElement).value).toBe(source.id);
    expect(screen.getByRole("option", { name: "Previous image" })).toBeTruthy();

    // 3) Clicking the alert's Refresh study recovers cleanly to All images while keeping other filters.
    view.rerender(<ResultSearchDialog {...props} snapshot={rev5Snap} sourceId={source.id} />);
    await screen.findByText("1 result");
    fireEvent.change(screen.getByLabelText("Review state"), { target: { value: "pending" } });
    await screen.findByText("1 result");
    let finishClosed!: () => void;
    props.onRefresh.mockImplementationOnce(() => new Promise<void>(done => { finishClosed = done; }));
    revision = 6;
    click("Refresh study results");
    await waitFor(() => expect(props.onRefresh).toHaveBeenCalledTimes(2));
    await act(async () => { finishClosed(); });
    view.rerender(<ResultSearchDialog {...props} snapshot={rev6Closed} sourceId={null} />);
    await screen.findByText(/No saved results match/);
    expect(screen.queryByRole("alert")).toBeNull();
    expect((screen.getByLabelText("Search in") as HTMLSelectElement).value).toBe("");
    expect(screen.getByText(/Current image changed\. Showing all images/)).toBeTruthy();
    expect(api.searchResults.mock.calls.at(-1)?.[1]).toMatchObject({ source_id: null, disposition: "pending" });
  });

  it("turns pasted spreadsheet tabs and line breaks into word separators and keeps visible text accurate", async () => {
    const { api } = setup(async () => page([hits[0]]));
    await screen.findByText("1 result");
    const box = input() as HTMLInputElement;
    fireEvent.paste(box, {
      clipboardData: { getData: (type: string) => type === "text/plain" ? "Threshold\t2026-12\r\nreviewed\r\n" : "" },
    });
    expect(box.value).toBe("Threshold 2026-12 reviewed");
    await waitFor(() => expect(api.searchResults.mock.calls.at(-1)?.[1].query).toBe("Threshold 2026-12 reviewed"));
    expect(screen.queryByRole("alert")).toBeNull();

    // Replacing a selection with a multi-line column paste preserves surrounding words.
    box.setSelectionRange(10, 17);
    fireEvent.paste(box, {
      clipboardData: { getData: (type: string) => type === "text/plain" ? "seg\n2026-12" : "" },
    });
    expect(box.value).toBe("Threshold seg 2026-12 reviewed");
    await waitFor(() => expect(api.searchResults.mock.calls.at(-1)?.[1].query).toBe("Threshold seg 2026-12 reviewed"));
  });

  it("rejects genuine control characters, overlong pastes and >20 terms with actionable input-specific feedback", async () => {
    const { api } = setup(async () => page([hits[0]]));
    await screen.findByText("1 result");
    const box = input() as HTMLInputElement;
    const before = api.searchResults.mock.calls.length;

    // Tab + NUL + CRLF: spreadsheet separators become spaces, but genuine NUL is preserved and rejected.
    fireEvent.paste(box, {
      clipboardData: { getData: () => "Threshold\t\u00002026-12\r\n" },
    });
    expect(box.value).toBe("Threshold \u00002026-12");
    expect(box.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("alert").textContent).toMatch(/control characters/i);
    expect(screen.queryByRole("button", { name: "Refresh study" })).toBeNull();
    expect(screen.getByRole("button", { name: "Clear search" })).toBeTruthy();

    // Vertical tab / ESC via change also remain rejected.
    fireEvent.change(box, { target: { value: "Threshold\u001b2026-12" } });
    expect(screen.getByRole("alert").textContent).toMatch(/control characters/i);

    // Overlong spreadsheet paste is not silently truncated and gives a length-specific error.
    const longPaste = `Threshold\t${"x".repeat(115)}\r\n`;
    box.setSelectionRange(0, box.value.length);
    fireEvent.paste(box, { clipboardData: { getData: () => longPaste } });
    expect(box.value).toBe(`Threshold ${"x".repeat(115)}`);
    expect(box.value.length).toBe(125);
    expect(screen.getByRole("alert").textContent).toMatch(/120 characters/i);

    fireEvent.paste(box, { clipboardData: { getData: () => "large table".repeat(4096) } });
    expect(box.value).toBe(`Threshold ${"x".repeat(115)}`);
    expect(screen.getByRole("alert").textContent).toMatch(/unchanged/i);
    expect((screen.getByRole("button", { name: "Open result" }) as HTMLButtonElement).disabled).toBe(true);

    // More than 20 tab-separated cells gives a term-count-specific error.
    const manyCells = Array.from({ length: 21 }, (_, i) => `c${i + 1}`).join("\t");
    box.setSelectionRange(0, box.value.length);
    fireEvent.paste(box, { clipboardData: { getData: () => manyCells } });
    expect(box.value).toBe(Array.from({ length: 21 }, (_, i) => `c${i + 1}`).join(" "));
    expect(screen.getByRole("alert").textContent).toMatch(/20 search terms/i);

    // None of the invalid inputs triggered an API search call.
    await act(async () => { await new Promise(done => setTimeout(done, 220)); });
    expect(api.searchResults).toHaveBeenCalledTimes(before);

    // Actionable "Clear search" button restores focus and runs a clean search.
    click("Clear search");
    expect(box.value).toBe("");
    expect(document.activeElement).toBe(box);
    await screen.findByText("1 result");
    expect(api.searchResults).toHaveBeenCalledTimes(before + 1);
  });
});
