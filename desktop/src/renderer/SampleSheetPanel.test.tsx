// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResearchDesktopApi, ResearchSnapshot } from "../shared/research-contracts";
import type { SampleSheetPreview } from "../shared/intensity-contracts";
import { SampleSheetPanel } from "./SampleSheetPanel";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const source = { id: "a".repeat(32), name: "Image A", sha256: "b".repeat(64), metadata: {} };
const before = { study: "Study", sample: "Field A", condition: "Control", biological_replicate: null, plate: null, well: null };
const after = { ...before, condition: "Treatment", biological_replicate: "R1" };
const snapshot: ResearchSnapshot = { project: { project_id: "c".repeat(32), title: "Study" }, sources: [source], results: [], samples: [{ id: source.id, revision: 1, data: before }], recipes: [], displays: [], selections: [], jobs: [], operations: {} };
const csv = `source_id,study,sample,condition,biological_replicate,plate,well\n${source.id},Study,Field A,Treatment,R1,,\n`;
const sheetPreview = (text = csv): SampleSheetPreview => ({ schema: "loci.sample-sheet-preview/v1", study_id: snapshot.project.project_id!, csv_text: text,
  rows: [{ row_number: 2, source_id: source.id, before, after, match: "matched", issues: [] }], errors: [], bindings: { metadata_revision: 1 }, can_apply: true, preview_sha256: "d".repeat(64) });
function mount(overrides: { execute?: ResearchDesktopApi["execute"]; snapshot?: ResearchSnapshot } = {}) {
  const execute = vi.fn(async (operation: string, request: Record<string, unknown>) => {
    if (overrides.execute) { const result = await overrides.execute(operation, request); if (result !== undefined) return result; }
    if (operation === "sample_sheet_template") return { schema: "loci.sample-sheet-template/v1", study_id: snapshot.project.project_id, csv_text: csv };
    if (operation === "sample_sheet_preview") return sheetPreview(request.csv_text as string);
    if (operation === "sample_sheet_apply") return { schema: "loci.sample-sheet-apply/v1", samples: [] };
    throw new Error(`Unexpected operation ${operation}`);
  });
  const api = { execute, getSnapshot: vi.fn().mockResolvedValue({ ...snapshot, samples: [{ id: source.id, revision: 2, data: after }] }) } as unknown as ResearchDesktopApi;
  const onSnapshot = vi.fn(), props = { api, snapshot: overrides.snapshot ?? snapshot, onSnapshot };
  return { ...render(<SampleSheetPanel {...props} />), api, execute, onSnapshot, props };
}
const showEditor = () => { const summary = screen.getByText("Paste CSV"); if (!(summary.parentElement as HTMLDetailsElement).open) fireEvent.click(summary); };
const setCsv = (value: string) => { showEditor(); fireEvent.change(screen.getByRole("textbox", { name: "Sample sheet CSV" }), { target: { value } }); };
const prepare = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Preview sample sheet" }));
  await screen.findByRole("region", { name: "Sample sheet before and after" });
};

describe("SampleSheetPanel", () => {
  it("places intake before read-only source navigation without changing its preview contract", async () => {
    const onInspectResult = vi.fn(), onEditMetadata = vi.fn();
    const view = mount();
    view.rerender(<SampleSheetPanel {...view.props} onInspectResult={onInspectResult} onEditMetadata={onEditMetadata} />);
    const navigator = screen.getByRole("region", { name: "Sources & samples" });
    showEditor();
    const editor = screen.getByRole("textbox", { name: "Sample sheet CSV" });
    expect(editor.compareDocumentPosition(navigator) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    setCsv(csv); await prepare();
    const prepared = screen.getByRole("region", { name: "Sample sheet before and after" });
    fireEvent.change(within(navigator).getByRole("searchbox"), { target: { value: "Field A" } });
    fireEvent.click(within(navigator).getByRole("button", { name: "Edit metadata" }));
    expect(onEditMetadata).toHaveBeenCalledWith(source);
    expect(onInspectResult).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "Sample sheet CSV" })).toBe(editor);
    expect(editor).toHaveValue(csv); expect(prepared).toBeVisible();
    expect(view.execute.mock.calls.map(([operation]) => operation)).toEqual(["sample_sheet_preview"]);
    expect(screen.getByRole("button", { name: /^Apply (sample sheet|to 1 image)$/ })).toBeEnabled();
    view.rerender(<SampleSheetPanel {...view.props} onEditMetadata={onEditMetadata}
      snapshot={{ ...snapshot, samples: [{ ...snapshot.samples[0], revision: 2 }] }} />);
    expect(editor).toHaveValue(csv);
    expect(screen.getByRole("button", { name: /^Apply (sample sheet|to 1 image)$/ })).toBeDisabled();
  });
  it("keeps format limits and validation visible while disclosing the full CSV column reference", () => {
    mount();
    expect(screen.getByText("UTF-8 CSV, up to 1,000 rows, 1 MiB")).toBeVisible();
    const columns = screen.getByText(/Columns: source_id, study, sample/);
    expect(columns).not.toBeVisible();
    const summary = screen.getByText("CSV columns & source matching");
    summary.focus(); expect(summary).toHaveFocus(); fireEvent.click(summary);
    expect(columns).toBeVisible();
    expect(columns).toHaveTextContent("exact source_id from the template");
    expect(screen.getByRole("button", { name: /^Apply (sample sheet|to 1 image)$/ })).toBeDisabled();
  });
  it("loads an inspectable template, downloads literal CSV and applies only the exact preview", async () => {
    const createObjectURL = vi.fn().mockReturnValue("blob:sample-template"), revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", { createObjectURL, revokeObjectURL });
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
    const view = mount();
    showEditor();
    fireEvent.click(screen.getByRole("button", { name: "Use template text" }));
    await waitFor(() => expect(screen.getByRole("textbox", { name: "Sample sheet CSV" })).toHaveValue(csv));
    fireEvent.click(screen.getByRole("button", { name: "Download template" }));
    await waitFor(() => expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob))); expect(click).toHaveBeenCalledOnce(); click.mockRestore();
    await prepare();
    expect(screen.getByRole("table", { name: "Proposed metadata changes" })).toHaveTextContent("Control");
    expect(screen.getByRole("table", { name: "Proposed metadata changes" })).toHaveTextContent("Treatment");
    fireEvent.click(screen.getByRole("button", { name: /^Apply (sample sheet|to 1 image)$/ }));
    await waitFor(() => expect(view.execute).toHaveBeenCalledWith("sample_sheet_apply", { preview: sheetPreview() }));
    await screen.findByText("Applied sample metadata for 1 image.");
    expect(view.onSnapshot).toHaveBeenCalledWith(expect.objectContaining({ samples: [{ id: source.id, revision: 2, data: after }] }));
    expect(screen.getByRole("button", { name: /^Apply (sample sheet|to 1 image)$/ })).toBeDisabled();
  });
  it("invalidates preview after CSV edits or sample/source revision changes and rejects a stale apply", async () => {
    const view = mount({ execute: async (operation) => { if (operation === "sample_sheet_apply") throw new Error("Preview is stale; no metadata changed"); return undefined; } });
    setCsv(csv); await prepare();
    setCsv(csv.replace("R1", "R2"));
    expect(screen.getByRole("button", { name: /^Apply (sample sheet|to 1 image)$/ })).toBeDisabled();
    expect(screen.getByText(/CSV or study metadata changed/)).toBeVisible();
    await prepare();
    view.rerender(<SampleSheetPanel {...view.props} snapshot={{ ...snapshot, samples: [{ ...snapshot.samples[0], revision: 2 }] }} />);
    expect(screen.getByRole("button", { name: /^Apply (sample sheet|to 1 image)$/ })).toBeDisabled();
    await prepare();
    fireEvent.click(screen.getByRole("button", { name: /^Apply (sample sheet|to 1 image)$/ }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Preview is stale");
    expect(screen.getByRole("button", { name: /^Apply (sample sheet|to 1 image)$/ })).toBeDisabled();
    expect(view.onSnapshot).not.toHaveBeenCalled();
  });
  it("shows every unknown, duplicate and missing-field issue and blocks atomic apply", async () => {
    const invalid = sheetPreview(); invalid.can_apply = false;
    invalid.rows = [
      { ...invalid.rows[0], issues: ["Conflicting duplicate source_id"] },
      { ...invalid.rows[0], row_number: 3, issues: ["Conflicting duplicate source_id"] },
      { row_number: 4, source_id: "unknown", before: null, after: null, match: "unmatched", issues: ["Unknown source_id", "Sample is required"] },
    ];
    const view = mount({ execute: async (operation) => operation === "sample_sheet_preview" ? invalid : undefined });
    setCsv(csv); await prepare();
    expect(screen.getByText("2 matched, 1 unmatched")).toBeVisible();
    expect(screen.getAllByText("Conflicting duplicate source_id")).toHaveLength(2);
    expect(screen.getByText("Unknown source_id")).toBeVisible(); expect(screen.getByText("Sample is required")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /^Apply (sample sheet|to 1 image)$/ }));
    expect(view.execute.mock.calls.some(([operation]) => operation === "sample_sheet_apply")).toBe(false);
  });
  it("checks the 1 MiB bound before file/text preview and reports malformed CSV errors", async () => {
    const view = mount({ execute: async (operation) => { if (operation === "sample_sheet_preview") throw new Error("Malformed CSV quoting"); return undefined; } });
    const file = new File(["x".repeat(1024 * 1024 + 1)], "oversize.csv", { type: "text/csv" });
    fireEvent.change(screen.getByLabelText("Sample sheet file"), { target: { files: [file] } });
    expect(await screen.findByRole("alert")).toHaveTextContent("at most 1 MiB");
    expect(view.execute).not.toHaveBeenCalled();
    setCsv("x".repeat(1024 * 1024 + 1)); expect(screen.getByRole("button", { name: "Preview sample sheet" })).toBeDisabled();
    setCsv('source_id,"unterminated'); fireEvent.click(screen.getByRole("button", { name: "Preview sample sheet" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Malformed CSV quoting");
    expect(screen.getByRole("button", { name: /^Apply (sample sheet|to 1 image)$/ })).toBeDisabled();
  });
});

it("downloads a fresh template in one step while retaining current CSV and exact preview", async () => {
  const createObjectURL = vi.fn().mockReturnValue("blob:sample-template");
  vi.stubGlobal("URL", { createObjectURL, revokeObjectURL: vi.fn() });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const view = mount();
  expect(screen.getByRole("textbox", { name: "Sample sheet CSV" })).not.toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Download template" }));
  await waitFor(() => expect(createObjectURL).toHaveBeenCalledOnce());
  showEditor(); expect(screen.getByRole("textbox", { name: "Sample sheet CSV" })).toHaveValue("");
  const edited = csv.replace("R1", "R2"); setCsv(edited); await prepare();
  const preview = screen.getByRole("region", { name: "Sample sheet before and after" });
  fireEvent.click(screen.getByRole("button", { name: "Download template" }));
  await waitFor(() => expect(createObjectURL).toHaveBeenCalledTimes(2));
  expect(screen.getByRole("textbox", { name: "Sample sheet CSV" })).toHaveValue(edited);
  expect(preview).toBeVisible();
  expect(screen.getByRole("button", { name: "Apply to 1 image" })).toBeEnabled();
  expect(view.execute.mock.calls.filter(([op]) => op === "sample_sheet_template")).toHaveLength(2);
});

it("shows extended declarations before atomic apply and displays authored zero", async () => {
  const design = {
    schema: "loci.study-design/v1" as const, field: "F1", tissue_section: null,
    biological_unit_id: "D1", biological_unit_type: "donor", treatment: "Vehicle",
    dose: 0, dose_unit: "µM", time: null, time_unit: null, technical_replicate_id: "T2",
  };
  const preview = sheetPreview();
  preview.schema = "loci.sample-sheet-preview/v2";
  Object.assign(preview.rows[0], { design_before: null, design_after: design });
  const view = mount({ execute: async operation => operation === "sample_sheet_preview" ? preview : undefined });
  setCsv(csv); await prepare();
  const table = screen.getByRole("region", { name: "Sample sheet before and after" });
  for (const text of ["No design declarations", "Dose", "0", "µM", "T2", "R1", "D1"])
    expect(within(table).getByText(text)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Apply to 1 image" }));
  await waitFor(() => expect(view.execute).toHaveBeenCalledWith("sample_sheet_apply", { preview }));
});

it("reads only an expanded image, replaces an old design on refresh and rejects another field's response", async () => {
  const binding = { study_id: snapshot.project.project_id, source_id: source.id, source_sha256: source.sha256 };
  const design = { schema: "loci.study-design/v1", field: "Edge", tissue_section: null, biological_unit_id: "D2",
    biological_unit_type: "donor", treatment: null, dose: 0, dose_unit: "µM", time: null, time_unit: null, technical_replicate_id: "T2" };
  const read = vi.fn().mockResolvedValueOnce({ ...binding, revision: 1, design });
  let release!: (value: unknown) => void;
  read.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
  const view = mount({ execute: async op => op === "sample_sheet_source_design" ? read() : undefined });
  expect(read).not.toHaveBeenCalled();
  const disclosure = screen.getByText("Study design", { selector: "summary" }).closest("details")!;
  disclosure.open = true; fireEvent(disclosure, new Event("toggle"));
  const details = within(disclosure);
  expect(await details.findByText("D2")).toBeVisible();
  expect(details.getByText("0")).toBeVisible();
  expect(view.execute).toHaveBeenCalledWith("sample_sheet_source_design", binding);
  fireEvent.click(details.getByRole("button", { name: "Refresh design" }));
  await details.findByText("Reading saved design…");
  expect(details.queryByText("D2")).toBeNull();
  release({ ...binding, source_id: "e".repeat(32), revision: 2, design });
  expect(await details.findByRole("alert")).toHaveTextContent("does not match this image");
  expect(details.queryByText("D2")).toBeNull();
  read.mockResolvedValueOnce({ ...binding, revision: 0, design: null });
  fireEvent.click(details.getByRole("button", { name: "Refresh design" }));
  expect(await details.findByText(/No extended study design/)).toBeVisible();
});

it("avoids re-serializing sources/samples or re-encoding CSV on same-reference rerenders while keeping staleness and in-flight checks intact", async () => {
  let resolvePreview!: (value: SampleSheetPreview) => void;
  let holdPreview = false;
  const view = mount({
    execute: async (operation, request) => {
      if (operation === "sample_sheet_preview" && holdPreview) {
        return new Promise((resolve) => { resolvePreview = resolve; });
      }
      if (operation === "sample_sheet_preview") return sheetPreview(request.csv_text as string);
      return undefined;
    },
  });
  const stringifySpy = vi.spyOn(JSON, "stringify");
  const encodeSpy = vi.spyOn(TextEncoder.prototype, "encode");
  const countSnapshotSerializations = () =>
    stringifySpy.mock.calls.filter(([arg]) => Array.isArray(arg) && arg.includes(snapshot.sources)).length;

  setCsv(csv);
  stringifySpy.mockClear();
  encodeSpy.mockClear();
  for (let i = 0; i < 4; i++) {
    view.rerender(<SampleSheetPanel {...view.props} busy={i % 2 === 0} />);
  }
  expect(countSnapshotSerializations()).toBe(0);
  expect(encodeSpy).not.toHaveBeenCalled();

  await prepare();
  stringifySpy.mockClear();
  encodeSpy.mockClear();
  for (let i = 0; i < 4; i++) {
    view.rerender(<SampleSheetPanel {...view.props} busy={i % 2 === 0} />);
  }
  expect(countSnapshotSerializations()).toBe(0);
  expect(encodeSpy).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Apply to 1 image" })).toBeEnabled();

  // Structurally identical snapshot clone preserves preview validity.
  view.rerender(<SampleSheetPanel {...view.props} snapshot={structuredClone(snapshot)} />);
  expect(screen.getByRole("button", { name: "Apply to 1 image" })).toBeEnabled();

  // Revision bump invalidates preview and shows stale caution.
  const updatedSnapshot = { ...snapshot, samples: [{ ...snapshot.samples[0], revision: 2 }] };
  view.rerender(<SampleSheetPanel {...view.props} snapshot={updatedSnapshot} />);
  expect(screen.getByRole("button", { name: /^Apply (sample sheet|to 1 image)$/ })).toBeDisabled();
  expect(screen.getByText(/CSV or study metadata changed/)).toBeVisible();

  // In-flight preview response is discarded if study metadata changes before it resolves.
  holdPreview = true;
  fireEvent.click(screen.getByRole("button", { name: "Preview sample sheet" }));
  view.rerender(<SampleSheetPanel {...view.props} snapshot={{ ...updatedSnapshot, samples: [{ ...snapshot.samples[0], revision: 3 }] }} />);
  resolvePreview(sheetPreview(csv));
  await waitFor(() => expect(screen.queryByText("Previewing sample sheet…")).not.toBeInTheDocument());
  expect(screen.queryByRole("region", { name: "Sample sheet before and after" })).toBeNull();
  expect(screen.getByRole("button", { name: /^Apply (sample sheet|to 1 image)$/ })).toBeDisabled();
});
