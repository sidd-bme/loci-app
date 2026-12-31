// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResearchDesktopApi, ResearchJob, ResearchResult, ResearchSnapshot } from "../shared/research-contracts";
import type { ScientificExportPreview, ScientificExportRequest, ScientificExportReceipt } from "../shared/scientific-export-contracts";
import { ScientificDataExportPanel } from "./ScientificDataExportPanel";

afterEach(cleanup);
const source = { id: "a".repeat(32), sha256: "b".repeat(64), name: "Sample image", metadata: {} };
const result: ResearchResult = {
  id: "c".repeat(32), revision_hash: "d".repeat(64), source_id: source.id, source_sha256: source.sha256,
  kind: "classical", method_label: "Threshold", object_count: 2, created_at: "2026-10-19T00:00:00Z", review: { disposition: "reviewed" },
};
const other: ResearchResult = { ...result, id: "e".repeat(32), revision_hash: "f".repeat(64), method_label: "Watershed" };
const snapshot: ResearchSnapshot = {
  project: { title: "Synthetic test" }, sources: [source], results: [result, other], samples: [], recipes: [], displays: [], selections: [], jobs: [], operations: {},
};
const opaque = '  {"opaque_server_plan":true,"precision":"0.123456789012345678901"}\n';
const receipt: ScientificExportReceipt = {
  schema: "loci.data-export-receipt/v1", basename: "Synthetic.data", purpose: "reviewed", manifest_sha256: "1".repeat(64),
  result_count: 1, source_count: 1, selected_count: 2,
};
function preview(request: ScientificExportRequest, overrides: Partial<ScientificExportPreview["plan"]> = {}): ScientificExportPreview {
  return { plan_json: opaque, plan: {
    schema: "loci.data-export-plan/v1", plan_sha256: "2".repeat(64), request, purpose: request.purpose,
    source_count: new Set(request.bindings.map((binding) => binding.source_id)).size,
    result_count: request.bindings.length, total_count: request.bindings.length * 2, selected_count: request.bindings.length * 2,
    measurement_count: request.bindings.length * 4, group_count: 0, membership_count: 0,
    declared_replicate_count: 0, unassigned_source_count: 1, mixed_units: false, units: [],
    results: request.bindings.map((binding) => ({ result_id: binding.result_id, revision_hash: binding.revision_hash, source_id: binding.source_id,
      name: source.name, review_status: request.purpose === "provisional" ? "pending" : "reviewed", total_count: 2, selected_count: 2,
      measurement_count: 4, group_count: 0, preview: [{ label: "9007199254740993", measure: "0.1234567890123456789012345", measure_unit: "µm²", status: "value" }],
    })), ...overrides,
  } };
}
function api(overrides: Partial<ResearchDesktopApi> = {}): ResearchDesktopApi {
  return {
    createStudy: vi.fn(), openStudy: vi.fn(), getSnapshot: vi.fn().mockResolvedValue(snapshot), addSources: vi.fn(),
    execute: vi.fn().mockResolvedValue({ groups: [] }), reviewResult: vi.fn(), exportResult: vi.fn(), cancelJob: vi.fn(),
    planDataExport: vi.fn().mockImplementation(async (request) => preview(request)),
    exportDataPackage: vi.fn().mockResolvedValue(receipt), cancelDataExport: vi.fn().mockResolvedValue({ cancelled: true }), ...overrides,
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
const choose = (label: string, value: string) => fireEvent.change(screen.getByRole("combobox", { name: label }), { target: { value } });
const prepare = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Preview data" }));
  await screen.findByText("Prepared scope");
  await waitFor(() => expect(screen.getByRole("button", { name: "Export data package…" })).toBeEnabled());
};

describe("ScientificDataExportPanel", () => {
  it("leads prepared evidence with source/method/review/counts and discloses complete selectable identities", async () => {
    const bridge = api();
    render(<ScientificDataExportPanel api={bridge} snapshot={snapshot} result={result} />);
    await prepare();
    const prepared = screen.getByText("Prepared scope").closest<HTMLElement>(".scientific-data-export__preview")!;
    expect(within(prepared).getByRole("heading", { name: "Sample image, reviewed" })).toBeVisible();
    expect(within(prepared).getByText("Threshold", { selector: ".scientific-data-export__method" })).toBeVisible();
    expect(within(prepared).getByText("Threshold", { selector: ".scientific-data-export__method" }).closest("[data-export-result-id]")).toHaveAttribute("data-export-result-id", result.id);
    expect(within(prepared).getByText("Threshold", { selector: ".scientific-data-export__method" }).closest("[data-export-result-id]")).toHaveAttribute("data-revision-hash", result.revision_hash);
    expect(within(prepared).getByText("2 of 2 objects, 4 measurement rows, 0 groups")).toBeVisible();
    const summary = within(prepared).getByText("Technical identity", { selector: "summary" });
    summary.focus(); expect(summary).toHaveFocus(); fireEvent.click(summary);
    for (const identity of [result.id, result.revision_hash, source.id, source.sha256, result.created_at])
      expect(within(prepared).getByText(identity, { selector: "dd" })).toBeVisible();
    fireEvent.click(within(prepared).getByText("Prepared package identity"));
    expect(within(prepared).getByText("2".repeat(64), { selector: "dd" })).toBeVisible();
    const bindings = within(prepared).getByLabelText("Exact prepared export bindings");
    bindings.focus(); expect(bindings).toHaveFocus();
    expect(bindings).toHaveTextContent(source.sha256);
    // Opaque numeric strings retain precision beyond JavaScript's number range.
    expect(screen.getByRole("cell", { name: "0.1234567890123456789012345" })).toBeVisible();
  });
  it("distinguishes processed images from empty object results in the study chooser", () => {
    const image = { ...other, kind: "processed", method_label: "Image processing", object_count: 0 };
    const empty = { ...result, object_count: 0 };
    render(<ScientificDataExportPanel api={api()} snapshot={{ ...snapshot, results: [empty, image] }} result={empty} />);
    choose("Data export result scope", "study");
    const choices = within(screen.getByRole("group", { name: "Exact result revisions" }));
    expect(choices.getByRole("checkbox", { name: /No object table/ })).toBeDisabled();
    expect(choices.getByRole("checkbox", { name: /0 objects/ })).toBeEnabled();
  });
  it("distinguishes duplicate source/method labels and retains each exact result identity", () => {
    const duplicate = { ...other, method_label: result.method_label, created_at: "2026-10-22T01:02:03Z" };
    render(<ScientificDataExportPanel api={api()} snapshot={{ ...snapshot, results: [result, duplicate] }} result={result} />);
    choose("Data export result scope", "study");
    const choices = screen.getByRole("group", { name: "Exact result revisions" });
    expect(within(choices).getByRole("checkbox", { name: /result 1, 2 objects, reviewed/ })).toBeChecked();
    expect(within(choices).getByRole("checkbox", { name: /result 2, 2 objects, reviewed/ })).not.toBeChecked();
    const duplicateChoice = within(choices).getByRole("checkbox", { name: /result 2, 2 objects, reviewed/ });
    expect(duplicateChoice).not.toHaveAccessibleName(new RegExp(duplicate.created_at));
    expect(duplicateChoice.closest("[data-export-result-id]")).toHaveAttribute("data-export-result-id", duplicate.id);
    expect(duplicateChoice.closest("[data-export-result-id]")).toHaveAttribute("data-revision-hash", duplicate.revision_hash);
    fireEvent.click(within(choices).getByText(duplicate.id, { selector: "dd" }).closest<HTMLElement>("details")!.querySelector("summary")!);
    expect(within(choices).getByText(duplicate.revision_hash, { selector: "dd" })).toBeVisible();
    expect(within(choices).getByText(duplicate.created_at, { selector: "dd" })).toBeVisible();
  });
  it("pages exact revisions, preserves global ordinals and exports only the selected bindings across pages", async () => {
    const secondSource = { ...source, id: "1".repeat(32), sha256: "2".repeat(64) };
    const last = { ...other, source_id: secondSource.id, source_sha256: secondSource.sha256, method_label: result.method_label };
    const middle = Array.from({ length: 100 }, (_, index) => ({
      ...result, id: index.toString(16).padStart(32, "0"), method_label: index === 49 ? "Watershed" : "Threshold",
    }));
    // Count an off-page caption read to detect repeated history scans during interaction.
    const readMethod = vi.fn(() => "Threshold");
    Object.defineProperty(middle[80], "method_label", { get: readMethod });
    const history = { ...snapshot, sources: [source, secondSource], results: [result, ...middle, last] };
    const bridge = api(), inspect = vi.fn();
    const view = render(<ScientificDataExportPanel api={bridge} snapshot={history} result={result} onSelectResult={inspect} />);
    choose("Data export result scope", "study");
    const choices = within(screen.getByRole("group", { name: "Exact result revisions" }));
    const pages = within(choices.getByRole("group", { name: "Data export result pages" }));
    const next = pages.getByRole("button", { name: "Next" });
    const previous = pages.getByRole("button", { name: "Previous" });
    expect(previous).toBeDisabled();
    expect(choices.getAllByRole("checkbox")).toHaveLength(50);
    expect(choices.getByRole("checkbox", { name: "Sample image, Threshold, result 1, 2 objects, reviewed" })).toBeChecked();
    next.focus(); expect(next).toHaveFocus(); fireEvent.click(next);
    expect(pages.getByRole("status")).toHaveTextContent("Results 51–100 of 102");
    expect(choices.getAllByRole("checkbox")[0]).toHaveAccessibleName("Sample image, Watershed, 2 objects, reviewed");
    fireEvent.click(next);
    expect(next).toBeDisabled();
    const tail = choices.getAllByRole("checkbox");
    expect(tail).toHaveLength(2);
    expect(tail[0]).toHaveAccessibleName("Sample image, Threshold, result 100, 2 objects, reviewed");
    expect(tail[1]).toHaveAccessibleName("Sample image, Threshold, result 101, 2 objects, reviewed");
    fireEvent.click(choices.getByRole("button", { name: "Inspect result: Sample image, Threshold, result 101" }));
    expect(inspect).toHaveBeenCalledWith(last);
    fireEvent.click(tail[1]);
    await prepare();
    expect(vi.mocked(bridge.planDataExport!).mock.calls[0][0].bindings).toEqual([result, last].map((row) => ({
      result_id: row.id, revision_hash: row.revision_hash, source_id: row.source_id, source_sha256: row.source_sha256, subset: "all", group_ids: [],
    })));
    fireEvent.click(previous); fireEvent.click(previous);
    expect(choices.getAllByRole("checkbox")[0]).toBeChecked();
    expect(readMethod).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Export data package…" }));
    await waitFor(() => expect(bridge.exportDataPackage).toHaveBeenCalledWith(opaque, expect.any(String)));

    const replacement = { ...last, revision_hash: "9".repeat(64) };
    view.rerender(<ScientificDataExportPanel api={bridge} snapshot={{ ...history, results: [result, ...middle, replacement] }}
      result={result} onSelectResult={inspect} />);
    expect(screen.getByRole("button", { name: "Preview data" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Export data package…" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Clear unavailable revisions" }));
    fireEvent.click(next); fireEvent.click(next);
    expect(choices.getAllByRole("checkbox")[1]).not.toBeChecked();
    await prepare();
    expect(vi.mocked(bridge.planDataExport!).mock.calls[1][0].bindings.map((entry) => entry.result_id)).toEqual([result.id]);
  });

  it("distinguishes revisions sharing an ID in the chooser and inspect action", async () => {
    const sibling = { ...result, revision_hash: "4".repeat(64) };
    const bridge = api(), inspect = vi.fn();
    render(<ScientificDataExportPanel api={bridge} snapshot={{ ...snapshot, results: [sibling, result] }}
      result={result} onSelectResult={inspect} />);
    choose("Data export result scope", "study");
    const choices = within(screen.getByRole("group", { name: "Exact result revisions" }));
    const [first, second] = choices.getAllByRole("checkbox");
    expect(first).not.toBeChecked();
    expect(second).toBeChecked();
    fireEvent.click(choices.getByRole("button", { name: "Inspect result: Sample image, Threshold, result 1" }));
    expect(inspect).toHaveBeenCalledWith(sibling);
    fireEvent.click(second); fireEvent.click(first);
    await prepare();
    expect(vi.mocked(bridge.planDataExport!).mock.calls[0][0].bindings.map((binding) => binding.revision_hash)).toEqual([sibling.revision_hash]);
  });

  it.each(["new", "pending", "reviewed"])("exports a %s whole table in one action without creating a review", async (state) => {
    const current: ResearchResult = { ...result, review: state === "new" ? undefined : { disposition: state } };
    const purpose = state === "reviewed" ? "reviewed" : "provisional";
    const bridge = api({ exportDataPackage: vi.fn().mockResolvedValue({ ...receipt, purpose }) });
    render(<ScientificDataExportPanel api={bridge} snapshot={{ ...snapshot, results: [current] }} result={current} />);
    expect(screen.getByLabelText("Data export purpose")).toHaveValue(purpose);
    const save = screen.getByRole("button", { name: "Export data package…" });
    expect(save).toBeEnabled();
    expect(bridge.planDataExport).not.toHaveBeenCalled();
    fireEvent.click(save);
    expect(save).toBeDisabled();
    await screen.findByText("Saved Synthetic.data, 1 result, 1 source, 2 objects.");
    expect(bridge.planDataExport).toHaveBeenCalledExactlyOnceWith({ purpose, bindings: [{
      result_id: current.id, source_id: source.id, source_sha256: source.sha256, revision_hash: current.revision_hash,
      subset: "all", group_ids: [],
    }] }, expect.any(String));
    expect(bridge.exportDataPackage).toHaveBeenCalledExactlyOnceWith(opaque, expect.any(String));
    expect(bridge.reviewResult).not.toHaveBeenCalled();
  });

  it.each(["row", "total", "review", "actor"])("stops before the picker when the prepared %s no longer matches", async (change) => {
    const bridge = api({ planDataExport: vi.fn().mockImplementation(async (request) => {
      const value = preview(request);
      if (change === "row") value.plan.results[0].selected_count = 1;
      if (change === "total") value.plan.total_count = 3;
      if (change === "review") value.plan.results[0].review_status = "excluded";
      if (change === "actor") value.plan.results[0].review_actor = "agent";
      return value;
    }) });
    render(<ScientificDataExportPanel api={bridge} snapshot={snapshot} result={result} />);
    fireEvent.click(screen.getByRole("button", { name: "Export data package…" }));
    await screen.findByText(/object count or review status changed/);
    expect(bridge.exportDataPackage).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Export data package…" })).toBeDisabled();
  });

  it.each(["cancel", "scope"])("drops direct export after a late preview on %s", async (change) => {
    const planning = deferred<ScientificExportPreview>();
    const bridge = api({ planDataExport: vi.fn().mockReturnValue(planning.promise) });
    render(<ScientificDataExportPanel api={bridge} snapshot={snapshot} result={result} />);
    fireEvent.click(screen.getByRole("button", { name: "Export data package…" }));
    const [request, key] = vi.mocked(bridge.planDataExport!).mock.calls[0];
    if (change === "cancel") fireEvent.click(screen.getByRole("button", { name: "Cancel data export" }));
    else choose("Data export result scope", "study");
    await act(async () => { planning.resolve(preview(request)); });
    expect(bridge.cancelDataExport).toHaveBeenCalledWith(key);
    expect(bridge.exportDataPackage).not.toHaveBeenCalled();
    expect(screen.queryByText("Prepared scope")).toBeNull();
    expect(screen.getByRole("button", { name: "Export data package…" })).toBeDisabled();
  });

  it("keeps agent triage separate from approval and requires an explicit provisional preview", () => {
    const triaged: ResearchResult = { ...result, review: { disposition: "reviewed", actor: "agent" } };
    render(<ScientificDataExportPanel api={api()} snapshot={{ ...snapshot, results: [triaged] }} result={triaged} />);
    expect(screen.getByLabelText("Data export purpose")).toHaveValue("reviewed");
    expect(screen.queryByRole("button", { name: "Export data package…" })).toBeNull();
    choose("Data export purpose", "provisional");
    expect(screen.getByRole("button", { name: "Export data package…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Preview data" })).toBeEnabled();
  });

  it("binds the current revision and source exactly and exports only its opaque prepared plan", async () => {
    const bridge = api(), onSnapshot = vi.fn();
    render(<ScientificDataExportPanel api={bridge} snapshot={snapshot} result={result} onSnapshot={onSnapshot} />);
    expect(screen.getByRole("combobox", { name: "Data export purpose" })).toHaveValue("reviewed");
    expect(screen.getByRole("combobox", { name: "Data export result scope" })).toHaveValue("current");
    const exportButton = screen.getByRole("button", { name: "Export data package…" });
    expect(exportButton).toBeEnabled();
    await prepare();
    expect(bridge.exportDataPackage).not.toHaveBeenCalled();
    const request: ScientificExportRequest = { purpose: "reviewed", bindings: [{ result_id: result.id, revision_hash: result.revision_hash,
      source_id: source.id, source_sha256: source.sha256, subset: "all", group_ids: [] }] };
    expect(bridge.planDataExport).toHaveBeenCalledWith(request, expect.stringMatching(/^scientific-export:[0-9a-f-]{36}$/));
    expect(bridge.execute).not.toHaveBeenCalled();
    expect(screen.getByRole("cell", { name: "9007199254740993" })).toBeVisible();
    expect(screen.getByRole("cell", { name: "0.1234567890123456789012345" })).toBeVisible();
    expect(screen.getByRole("cell", { name: "µm²" })).toBeVisible();
    for (const label of ["Results", "Sources", "Objects in revisions", "Objects to export", "Measurement rows", "Groups", "Group memberships", "Declared condition/replicate groups", "Sources without a declared replicate"]) {
      expect(screen.getByText(label, { selector: "dt" })).toBeVisible();
    }
    fireEvent.click(exportButton);
    await screen.findByText("Saved Synthetic.data, 1 result, 1 source, 2 objects.");
    expect(screen.queryByRole("button", { name: "Preview data" })).toBeNull();
    expect(screen.getByRole("button", { name: "Export again…" })).not.toHaveClass("btn-primary");
    expect(screen.getByText(/Assign biological replicates/)).toBeVisible();
    expect(screen.getByText("Exported scope")).not.toBeVisible();
    fireEvent.click(screen.getByText("Saved files & verification"));
    expect(screen.getByText("Objects exported")).toBeVisible();
    expect(screen.getByText(receipt.manifest_sha256)).toBeVisible();
    expect(screen.getByRole("cell", { name: "0.1234567890123456789012345" })).toBeVisible();
    expect(bridge.exportDataPackage).toHaveBeenCalledWith(opaque, expect.stringMatching(/^scientific-export:/));
    expect(vi.mocked(bridge.exportDataPackage!).mock.calls[0][1]).not.toBe(vi.mocked(bridge.planDataExport!).mock.calls[0][1]);
    await waitFor(() => expect(onSnapshot).toHaveBeenCalledWith(snapshot));
  });

  it("exports the same plan with a fresh key and clears the earlier receipt on picker cancellation", async () => {
    const send = vi.fn().mockResolvedValueOnce(receipt).mockResolvedValueOnce(null);
    const bridge = api({ exportDataPackage: send });
    render(<ScientificDataExportPanel api={bridge} snapshot={snapshot} result={result} />);
    await prepare();
    fireEvent.click(screen.getByRole("button", { name: "Export data package…" }));
    fireEvent.click(await screen.findByRole("button", { name: "Export again…" }));
    expect(await screen.findByText(/Destination selection cancelled/)).toBeVisible();
    expect(screen.queryByText("Saved files & verification")).toBeNull();
    expect(screen.queryByText(receipt.manifest_sha256)).toBeNull();
    expect(screen.getByText("Prepared scope")).toBeVisible();
    expect(screen.getByRole("button", { name: "Export data package…" })).toBeEnabled();
    expect(bridge.planDataExport).toHaveBeenCalledTimes(1);
    expect(send.mock.calls.map(([plan]) => plan)).toEqual([opaque, opaque]);
    expect(send.mock.calls[0][1]).not.toBe(send.mock.calls[1][1]);
  });

  it("keeps the study draft when switching from an unrelated selection to the current chart", async () => {
    const bridge = api();
    const view = render(<ScientificDataExportPanel api={bridge} snapshot={snapshot} result={result} />);
    choose("Data export result scope", "study");
    view.rerender(<ScientificDataExportPanel api={bridge} snapshot={snapshot} result={other} />);
    expect(screen.getByText("The current result is outside this selection.")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Use current result" }));
    await prepare();
    expect(vi.mocked(bridge.planDataExport!).mock.calls[0][0].bindings.map(binding => binding.result_id)).toEqual([other.id]);
    choose("Data export result scope", "study");
    const choices = within(screen.getByRole("group", { name: "Exact result revisions" }));
    expect(choices.getAllByRole("checkbox")[0]).toBeChecked();
    expect(choices.getAllByRole("checkbox")[1]).not.toBeChecked();
  });

  it("distinguishes agent triage from researcher signoff and exposes a provisional path", async () => {
    const triage = { ...result, review: { disposition: "reviewed", actor: "agent" as const } };
    const bridge = api({ planDataExport: vi.fn().mockImplementation(async request => {
      const value = preview(request);
      value.plan.results[0].review_status = "reviewed";
      return value;
    }) });
    render(<ScientificDataExportPanel api={bridge} snapshot={{ ...snapshot, results: [triage] }} result={triage} />);
    expect(screen.getByText(/triaged by agent/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Preview data" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Export data package…" })).toBeNull();
    expect(bridge.planDataExport).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Use provisional data" }));
    await prepare();
    expect(screen.getByRole("heading", { name: "Sample image, triaged by agent" })).toBeVisible();
    expect(vi.mocked(bridge.planDataExport!).mock.calls[0][0].purpose).toBe("provisional");
    expect(bridge.reviewResult).not.toHaveBeenCalled();
  });

  it("refuses an inconsistent saved receipt without telling the user to repeat a write", async () => {
    const bridge = api({ exportDataPackage: vi.fn().mockResolvedValue({ ...receipt, selected_count: 5 }) });
    render(<ScientificDataExportPanel api={bridge} snapshot={snapshot} result={result} />);
    await prepare();
    fireEvent.click(screen.getByRole("button", { name: "Export data package…" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Check the destination before retrying");
    expect(screen.queryByText(/^Saved Synthetic/)).toBeNull();
    expect(screen.getByRole("button", { name: "Export data package…" })).toBeDisabled();
  });

  it("disables report rows and leaves a genuine zero-object table selectable", () => {
    const report = { ...result, kind: "annotation-reference", object_count: 0 };
    render(<ScientificDataExportPanel api={api()} snapshot={{ ...snapshot, results: [report, { ...other, object_count: 0 }] }} result={report} />);
    expect(screen.getByRole("button", { name: "Preview data" })).toBeDisabled();
    choose("Data export result scope", "study");
    const choices = within(screen.getByRole("group", { name: "Exact result revisions" })).getAllByRole("checkbox");
    if (choices[0].hasAttribute("checked")) fireEvent.click(choices[0]);
    expect(choices[0]).toBeDisabled();
    fireEvent.click(choices[1]);
    expect(screen.getByRole("button", { name: "Preview data" })).toBeEnabled();
  });

  it("uses explicit study revision checkboxes and never substitutes a newer revision", async () => {
    const bridge = api();
    const view = render(<ScientificDataExportPanel api={bridge} snapshot={snapshot} result={result} />);
    choose("Data export result scope", "study");
    const choices = screen.getByRole("group", { name: "Exact result revisions" });
    const checkboxes = within(choices).getAllByRole("checkbox");
    expect(checkboxes[0]).toBeChecked(); expect(checkboxes[1]).not.toBeChecked();
    fireEvent.click(checkboxes[1]); await prepare();
    expect(vi.mocked(bridge.planDataExport!).mock.calls[0][0].bindings.map((binding) => [binding.result_id, binding.revision_hash])).toEqual([
      [result.id, result.revision_hash], [other.id, other.revision_hash],
    ]);
    fireEvent.click(checkboxes[1]); expect(screen.getByRole("button", { name: "Export data package…" })).toBeDisabled();
    await prepare();
    const updated = { ...result, revision_hash: "3".repeat(64) };
    view.rerender(<ScientificDataExportPanel api={bridge} snapshot={{ ...snapshot, results: [updated, other] }} result={updated} />);
    expect(screen.getByRole("button", { name: "Export data package…" })).toBeDisabled();
    expect(screen.getByText(/A selected revision or its matching source is unavailable/)).toBeVisible();
    expect(within(choices).getAllByRole("checkbox")[0]).not.toBeChecked();
  });

  it("loads only exact revision groups and requires one group per result before forming each union", async () => {
    const groupFor = (entry: ResearchResult, id: string) => ({ id, name: `Group ${entry.method_label}`, result_id: entry.id,
      revision_hash: entry.revision_hash, source_id: source.id, source_sha256: source.sha256, included_count: 1 });
    const firstGroup = groupFor(result, "4".repeat(32)), secondGroup = groupFor(other, "5".repeat(32));
    const bridge = api({ execute: vi.fn().mockImplementation(async (_op, request) => ({ groups: request.result_id === result.id ? [firstGroup] : [secondGroup] })) });
    render(<ScientificDataExportPanel api={bridge} snapshot={snapshot} result={result} />);
    choose("Data export result scope", "study");
    fireEvent.click(within(screen.getByRole("group", { name: "Exact result revisions" })).getAllByRole("checkbox")[1]);
    choose("Data export object scope", "groups");
    expect(screen.getByText("Loading named groups…")).toBeVisible();
    const first = await screen.findByRole("checkbox", { name: "Group Threshold, 1 objects" });
    const second = screen.getByRole("checkbox", { name: "Group Watershed, 1 objects" });
    expect(bridge.execute).toHaveBeenCalledWith("population_group_list", { result_id: result.id, revision_hash: result.revision_hash });
    expect(bridge.execute).toHaveBeenCalledWith("population_group_list", { result_id: other.id, revision_hash: other.revision_hash });
    expect(first).not.toBeChecked(); expect(second).not.toBeChecked();
    fireEvent.click(first); expect(screen.getByRole("button", { name: "Preview data" })).toBeDisabled();
    fireEvent.click(second); await prepare();
    expect(vi.mocked(bridge.planDataExport!).mock.calls[0][0].bindings.map((binding) => [binding.subset, binding.group_ids])).toEqual([
      ["groups", [firstGroup.id]], ["groups", [secondGroup.id]],
    ]);
    fireEvent.click(first); expect(screen.getByRole("button", { name: "Export data package…" })).toBeDisabled();
  });

  it.each(["pending", "excluded"])("honours an explicit reviewed-only scope and preserves %s status in provisional exports", async (disposition) => {
    const unreviewed = { ...result, review: { disposition } };
    const bridge = api({ planDataExport: vi.fn().mockImplementation(async (request) => {
      const value = preview(request); value.plan.results[0].review_status = disposition; return value;
    }) });
    const inspect = vi.fn();
    render(<ScientificDataExportPanel api={bridge} snapshot={{ ...snapshot, results: [unreviewed] }} result={unreviewed} onSelectResult={inspect} />);
    expect(screen.getByLabelText("Data export purpose")).toHaveValue(disposition === "pending" ? "provisional" : "reviewed");
    choose("Data export purpose", "reviewed");
    fireEvent.click(screen.getByRole("button", { name: /^Inspect unreviewed result:/ }));
    expect(inspect).toHaveBeenCalledWith(unreviewed, "review");
    expect(bridge.reviewResult).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Preview data" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Export data package…" })).toBeNull();
    const inspectFirst = screen.getByRole("button", { name: /^Inspect unreviewed result:/ });
    const provisional = screen.getByRole("button", { name: "Use provisional data" });
    expect(inspectFirst.compareDocumentPosition(provisional) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const action of [inspectFirst, provisional]) {
      expect(action).toHaveAccessibleDescription("Reviewed export requires researcher approval for each selected result.");
    }
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(bridge.planDataExport).not.toHaveBeenCalled();
    choose("Data export purpose", "provisional"); await prepare();
    expect(vi.mocked(bridge.planDataExport!).mock.calls[0][0].purpose).toBe("provisional");
    expect(screen.getByText("Export keeps the recorded review status.")).toBeVisible();
    expect(screen.getByRole("heading", { name: `Sample image, ${disposition}` })).toBeVisible();
  });

  it.each(["purpose", "scope", "review", "sample", "source", "revision"])("invalidates a prepared plan after %s changes", async (change) => {
    const bridge = api();
    const view = render(<ScientificDataExportPanel api={bridge} snapshot={snapshot} result={result} />);
    await prepare();
    if (change === "purpose") choose("Data export purpose", "provisional");
    if (change === "scope") choose("Data export object scope", "groups");
    if (change === "review") view.rerender(<ScientificDataExportPanel api={bridge} snapshot={{ ...snapshot, results: [{ ...result, review: { disposition: "excluded" } }, other] }} result={result} />);
    if (change === "sample") view.rerender(<ScientificDataExportPanel api={bridge} snapshot={{ ...snapshot, samples: [{ id: source.id, revision: 1, data: { study: "Study", sample: "A", condition: "Control", biological_replicate: "R1" } }] }} result={result} />);
    if (change === "source") view.rerender(<ScientificDataExportPanel api={bridge} snapshot={{ ...snapshot, sources: [{ ...source, sha256: "6".repeat(64) }] }} result={result} />);
    if (change === "revision") view.rerender(<ScientificDataExportPanel api={bridge} snapshot={{ ...snapshot, results: [{ ...result, revision_hash: "6".repeat(64) }] }} result={result} />);
    if (["purpose", "review", "sample"].includes(change)) {
      expect(screen.getByText("Export settings or review status changed. Preview again.")).toBeVisible();
    }
    if (change === "review") {
      expect(screen.queryByRole("button", { name: "Export data package…" })).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Preview data" })).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole("button", { name: "Use provisional data" }));
      expect(screen.getByRole("button", { name: "Preview data" })).toBeEnabled();
    }
    expect(screen.getByRole("button", { name: "Export data package…" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Export data package…" })); expect(bridge.exportDataPackage).not.toHaveBeenCalled();
  });

  it("provides direct recovery actions for pending revisions, study revision inspection, and empty named groups", async () => {
    const pendingOther: ResearchResult = { ...other, review: { disposition: "pending" } };
    const onSelectResult = vi.fn();
    const onOpenPopulation = vi.fn();
    const bridge = api({
      execute: vi.fn().mockResolvedValue({ groups: [] }),
      planDataExport: vi.fn().mockImplementation(async (request) => preview(request)),
    });
    render(
      <ScientificDataExportPanel
        api={bridge}
        snapshot={{ ...snapshot, results: [result, pendingOther] }}
        result={result}
        onSelectResult={onSelectResult}
        onOpenPopulation={onOpenPopulation}
      />,
    );
    choose("Data export result scope", "study");
    const choices = screen.getByRole("group", { name: "Exact result revisions" });
    const inspectBtn = within(choices).getByRole("button", { name: "Inspect result: Sample image, Watershed" });
    fireEvent.click(inspectBtn);
    expect(onSelectResult).toHaveBeenCalledWith(pendingOther);

    fireEvent.click(within(choices).getAllByRole("checkbox")[1]);
    expect(screen.queryByRole("button", { name: "Preview data" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Export data package…" })).toBeNull();
    const inspectFirst = screen.getByRole("button", { name: /^Inspect unreviewed result:/ });
    const provisional = screen.getByRole("button", { name: "Use provisional data" });
    expect(inspectFirst.compareDocumentPosition(provisional) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    for (const action of [inspectFirst, provisional]) {
      expect(action).toHaveAccessibleDescription("Reviewed export requires researcher approval for each selected result.");
    }
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Inspect unreviewed result: Sample image, Watershed" }));
    expect(onSelectResult).toHaveBeenLastCalledWith(pendingOther, "review");

    fireEvent.click(screen.getByRole("button", { name: "Use provisional data" }));
    expect(screen.getByRole("combobox", { name: "Data export purpose" })).toHaveValue("provisional");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    choose("Data export object scope", "groups");
    expect((await screen.findAllByText("No named groups for this revision. Save a group or choose All objects.")).length).toBe(2);
    fireEvent.click(screen.getAllByRole("button", { name: "Create group in Statistics & objects" })[0]);
    expect(onOpenPopulation).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getAllByRole("button", { name: "Use All objects" })[0]);
    expect(screen.getByRole("combobox", { name: "Data export object scope" })).toHaveValue("all");
  });

  it("cancels obsolete planning by exact key and rejects its late response", async () => {
    const old = deferred<ScientificExportPreview>();
    const bridge = api({ planDataExport: vi.fn().mockImplementationOnce(() => old.promise).mockImplementation(async (request) => preview(request)) });
    render(<ScientificDataExportPanel api={bridge} snapshot={snapshot} result={result} />);
    fireEvent.click(screen.getByRole("button", { name: "Preview data" }));
    expect(screen.getByRole("status")).toHaveTextContent("Checking revisions, objects, metrics and groups…");
    const [oldPayload, oldKey] = vi.mocked(bridge.planDataExport!).mock.calls[0];
    choose("Data export purpose", "provisional");
    await waitFor(() => expect(bridge.cancelDataExport).toHaveBeenCalledWith(oldKey));
    await prepare();
    await act(async () => old.resolve(preview(oldPayload, { selected_count: 0 })));
    expect(screen.getByRole("heading", { name: "Sample image, pending" })).toBeVisible();
    expect(screen.queryByText(/This scope contains zero objects/)).not.toBeInTheDocument();
    expect(bridge.cancelJob).not.toHaveBeenCalled();
  });

  it("keeps cancellation available while busy and ignores late publication responses", async () => {
    const publication = deferred<ScientificExportReceipt | null>();
    const bridge = api({ exportDataPackage: vi.fn().mockReturnValue(publication.promise) });
    const view = render(<ScientificDataExportPanel api={bridge} snapshot={snapshot} result={result} />);
    await prepare(); fireEvent.click(screen.getByRole("button", { name: "Export data package…" }));
    const exportKey = vi.mocked(bridge.exportDataPackage!).mock.calls[0][1];
    view.rerender(<ScientificDataExportPanel api={bridge} snapshot={snapshot} result={result} busy />);
    const cancel = screen.getByRole("button", { name: "Cancel data export" }); expect(cancel).toBeEnabled(); fireEvent.click(cancel);
    await screen.findByText("Cancellation requested. Check Jobs and the destination before retrying.");
    expect(bridge.cancelDataExport).toHaveBeenCalledExactlyOnceWith(exportKey);
    await act(async () => publication.resolve(receipt));
    expect(screen.queryByText(/^Saved Synthetic/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Export data package…" })).toBeDisabled();
    expect(bridge.cancelJob).not.toHaveBeenCalled();
  });

  it("discovers an export started from idle before its receipt so Jobs can cancel it", async () => {
    const publication = deferred<ScientificExportReceipt | null>();
    const onSnapshot = vi.fn();
    const bridge = api({ exportDataPackage: vi.fn().mockReturnValue(publication.promise) });
    const current = () => ({ ...snapshot, jobs: [{ id: "job", operation: "scientific_data_export",
      request_key: vi.mocked(bridge.exportDataPackage!).mock.calls[0][1], state: "running", progress: 0.25 } as ResearchJob] });
    vi.mocked(bridge.getSnapshot).mockImplementation(async () => current());
    const view = render(<ScientificDataExportPanel api={bridge} snapshot={snapshot} result={result} onSnapshot={onSnapshot} />);
    await prepare(); fireEvent.click(screen.getByRole("button", { name: "Export data package…" }));
    await waitFor(() => expect(onSnapshot).toHaveBeenCalledWith(current()));
    expect(screen.queryByText(/^Saved Synthetic/)).not.toBeInTheDocument();
    view.rerender(<ScientificDataExportPanel api={bridge} snapshot={current()} result={result} onSnapshot={onSnapshot} />);
    expect(screen.getByRole("progressbar", { name: "Scientific data export progress" })).toHaveAttribute("value", "0.25");
    expect(bridge.cancelDataExport).not.toHaveBeenCalled();
    await act(async () => publication.resolve(receipt));
    await screen.findByText("Saved Synthetic.data, 1 result, 1 source, 2 objects.");
  });

  it("shows progress only for this exact export job and keeps a preview after picker cancellation", async () => {
    const publication = deferred<ScientificExportReceipt | null>();
    const bridge = api({ exportDataPackage: vi.fn().mockReturnValue(publication.promise) });
    const view = render(<ScientificDataExportPanel api={bridge} snapshot={snapshot} result={result} />);
    await prepare(); fireEvent.click(screen.getByRole("button", { name: "Export data package…" }));
    const key = vi.mocked(bridge.exportDataPackage!).mock.calls[0][1];
    const job = { id: "j", operation: "scientific_data_export", request_key: "unrelated", state: "running", progress: 0.9 } as ResearchJob;
    view.rerender(<ScientificDataExportPanel api={bridge} snapshot={{ ...snapshot, jobs: [job] }} result={result} />);
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    view.rerender(<ScientificDataExportPanel api={bridge} snapshot={{ ...snapshot, project: { ...snapshot.project, counts: { job: 2, document: 1 } }, jobs: [job, { ...job, id: "ours", request_key: key, progress: 0.25 }] }} result={result} />);
    expect(screen.getByRole("progressbar", { name: "Scientific data export progress" })).toHaveAttribute("value", "0.25");
    expect(bridge.cancelDataExport).not.toHaveBeenCalled();
    await act(async () => publication.resolve(null));
    expect(screen.getByText("Destination selection cancelled. The preview is ready to export.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Export data package…" })).toBeEnabled();
  });

  it("explains an existing destination without IPC details and requires a fresh preview", async () => {
    const bridge = api({ exportDataPackage: vi.fn().mockRejectedValue(new Error(
      "Error invoking remote method 'loci-research:data-export-package': Error: ValueError: Data export destination must be absent",
    )) });
    render(<ScientificDataExportPanel api={bridge} snapshot={snapshot} result={result} />);
    await prepare();
    fireEvent.click(screen.getByRole("button", { name: "Export data package…" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("That destination already exists. Choose a new package name or destination. Prepare a new preview before exporting.");
    expect(alert).not.toHaveTextContent(/invoking remote|loci-research|ValueError|Error:/);
    expect(screen.getByRole("button", { name: "Export data package…" })).toBeDisabled();
    await prepare();
    expect(screen.getByRole("button", { name: "Export data package…" })).toBeEnabled();
  });

  it("explains empty studies, unavailable sources, zero objects and mixed units", async () => {
    const bridge = api({ planDataExport: vi.fn().mockImplementation(async (request) => {
      const value = preview(request, { total_count: 0, selected_count: 0, measurement_count: 0, mixed_units: true });
      value.plan.results[0] = { ...value.plan.results[0], total_count: 0, selected_count: 0, measurement_count: 0, preview: [] }; return value;
    }) });
    const view = render(<ScientificDataExportPanel api={bridge} snapshot={{ ...snapshot, results: [] }} result={null} />);
    expect(screen.getByText("Select a result to export its scientific data.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Preview data" })).toBeDisabled();
    choose("Data export result scope", "study"); expect(screen.getByText("This study has no results. Run an analysis first.")).toBeVisible();
    choose("Data export result scope", "current");
    view.rerender(<ScientificDataExportPanel api={bridge} snapshot={{ ...snapshot, sources: [{ ...source, locator_state: "relink-required" }] }} result={result} />);
    expect(screen.getByRole("button", { name: "Preview data" })).toBeDisabled();
    view.rerender(<ScientificDataExportPanel api={bridge} snapshot={snapshot} result={{ ...result, object_count: 0 }} />);
    await prepare();
    expect(screen.getByText(/This scope contains zero objects/)).toBeVisible();
    expect(screen.getByText(/Mixed measurement units are present. Compare rows within the same metric and unit/)).toBeVisible();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("contains long names in semantic controls and gives keyboard access to the preview table", async () => {
    const name = "Long scientific source ".repeat(25);
    const bridge = api({ planDataExport: vi.fn().mockImplementation(async (request) => {
      const value = preview(request); value.plan.results[0].name = name; return value;
    }) });
    render(<ScientificDataExportPanel api={bridge} snapshot={{ ...snapshot, sources: [{ ...source, name }] }} result={result} />);
    const scope = screen.getByRole("combobox", { name: "Data export result scope" }); scope.focus(); expect(scope).toHaveFocus();
    choose("Data export result scope", "study");
    const checkbox = within(screen.getByRole("group", { name: "Exact result revisions" })).getAllByRole("checkbox")[0];
    checkbox.focus(); expect(checkbox).toHaveFocus(); expect(checkbox).toHaveAccessibleName(new RegExp("Long scientific source"));
    await prepare();
    const region = screen.getByRole("region", { name: `Data preview for ${name.trim()}` });
    expect(region).toHaveAttribute("tabindex", "0"); region.focus(); expect(region).toHaveFocus();
    expect(within(region).getByRole("table")).toHaveAccessibleName("First 1 object rows, exact stored values");
  });

  it("rejects mismatched previews and clears a failed publication plan", async () => {
    const bridge = api({ planDataExport: vi.fn().mockImplementationOnce(async (request) => {
      const value = preview(request); value.plan.results[0].revision_hash = "7".repeat(64); return value;
    }).mockImplementation(async (request) => preview(request)), exportDataPackage: vi.fn().mockRejectedValue(new Error("The plan is stale")) });
    render(<ScientificDataExportPanel api={bridge} snapshot={snapshot} result={result} />);
    fireEvent.click(screen.getByRole("button", { name: "Preview data" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Preview does not match the requested exact revisions");
    expect(screen.getByRole("button", { name: "Export data package…" })).toBeDisabled();
    await prepare(); fireEvent.click(screen.getByRole("button", { name: "Export data package…" }));
    await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("The plan is stale Prepare a new preview before exporting."));
    expect(screen.getByRole("button", { name: "Export data package…" })).toBeDisabled();
  });

  it("reports group loading errors and empty groups without enabling an invalid subset", async () => {
    const bridge = api({ execute: vi.fn().mockRejectedValueOnce(new Error("Group lookup failed")).mockResolvedValue({ groups: [] }) });
    render(<ScientificDataExportPanel api={bridge} snapshot={snapshot} result={result} />);
    choose("Data export object scope", "groups");
    expect(await screen.findByRole("alert")).toHaveTextContent("Group lookup failed");
    fireEvent.click(screen.getByRole("button", { name: "Refresh groups" }));
    expect(await screen.findByText("No named groups for this revision. Save a group or choose All objects.")).toBeVisible();
    expect(screen.getByRole("button", { name: "Preview data" })).toBeDisabled();
    choose("Data export object scope", "all"); await prepare();
  });
});
