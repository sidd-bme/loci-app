// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { comparedResultFiles, type ResultFileComparison, type StudyStorageInventory } from "../shared/study-storage";
import { StudyStoragePanel } from "./StudyStoragePanel";

afterEach(cleanup);

const fixture: StudyStorageInventory = {
  schema: "loci.study-storage/v1", project_id: "a".repeat(32), study_bytes: 4096,
  categories: {
    originals: 0, arrays: 1024, result_indices: 0, database: 3072,
    models: 0, remote_cache: 0, staging: 0, other: 0,
  },
  scan_incomplete: true, skipped_entries: 1, metadata_incomplete: false,
  artifact_reconciliation: { status: "unavailable", reason: "scan_incomplete" },
  linked_inputs: {
    registrations: 2, unknown_sizes: 1, known_bytes: 8192,
    largest: [{ id: "b".repeat(32), label: "synthetic.tif", bytes: 8192, role: null }],
  },
  largest_results: [{ id: "c".repeat(32), source_id: "b".repeat(32), source_label: "synthetic.tif",
    files: 1, bytes: 1024 }],
  largest_managed_originals: [],
  job_records: 2,
};

const comparison: ResultFileComparison = {
  status: "compared", declared: { files: 3, bytes: 3072 }, shared_files: 1,
  matched: { files: 1, bytes: 512 }, missing: { files: 1, bytes: 1024 },
  size_mismatch: { files: 1, declared_bytes: 1536, observed_bytes: 0 },
  outside_results: { files: 1, bytes: 512 },
};

const complete: StudyStorageInventory = {
  ...fixture, scan_incomplete: false, skipped_entries: 0, artifact_reconciliation: comparison,
};

it("loads on entry and keeps observed, registered, and declared bytes separate", async () => {
  const api = { getStudyStorage: vi.fn().mockResolvedValue(fixture) };
  const view = render(<StudyStoragePanel api={api} projectId={fixture.project_id} active={false} />);
  expect(api.getStudyStorage).not.toHaveBeenCalled();
  view.rerender(<StudyStoragePanel api={api} projectId={fixture.project_id} active />);
  expect(await screen.findByText("Observed total")).toBeVisible();
  expect(screen.getByTitle("4,096 bytes")).toBeVisible();
  expect(screen.getByText("Registrations with unknown size")).toBeVisible();
  expect(screen.getByText(/folder scan is partial/)).toBeVisible();
  expect(screen.getByText(/file comparison unavailable/)).toBeVisible();
  expect(screen.queryByText("Matching names and sizes")).not.toBeInTheDocument();
  expect(screen.getByText("Largest saved result references")).toBeVisible();
  expect(api.getStudyStorage).toHaveBeenCalledWith(fixture.project_id);
  fireEvent.click(screen.getByRole("button", { name: "Refresh storage" }));
  await screen.findByText("Observed total");
  expect(api.getStudyStorage).toHaveBeenCalledTimes(2);
});

it("separates missing files, observed zero lengths and other uses without offering deletion", async () => {
  const api = { getStudyStorage: vi.fn().mockResolvedValue(complete) };
  render(<StudyStoragePanel api={api} projectId={fixture.project_id} active />);
  expect(await screen.findByText("1 of 3 files")).toBeVisible();
  expect(screen.getByText("Missing · 1 file").parentElement).toHaveTextContent("1 KiB declared");
  const different = screen.getByText("Size differs · 1 file").parentElement;
  expect(different).toHaveTextContent("1,536 bytes declared");
  expect(different).toHaveTextContent("0 bytes observed");
  expect(screen.getByText("Outside saved results · 1 file").parentElement).toHaveTextContent("512 B observed");
  expect(screen.getByText(/1 file shared across results/)).toHaveTextContent(/File contents were not checked/);
  expect(screen.getByText(/Keep these files in place/)).toBeVisible();
  expect(screen.queryByText(/orphan|unused|delete|reclaim/i)).not.toBeInTheDocument();
  expect(screen.getAllByRole("button")).toHaveLength(1);
});

it("withdraws a comparison if a refresh finds conflicting declarations", async () => {
  const api = { getStudyStorage: vi.fn().mockResolvedValueOnce(complete).mockResolvedValueOnce({
    ...complete, metadata_incomplete: true,
    artifact_reconciliation: { status: "unavailable", reason: "conflicting_sizes" },
  }) };
  render(<StudyStoragePanel api={api} projectId={fixture.project_id} active />);
  await screen.findByText("1 of 3 files");
  fireEvent.click(screen.getByRole("button", { name: "Refresh storage" }));
  expect(await screen.findByText(/Saved results disagree/)).toBeVisible();
  expect(screen.queryByText(/of 3 files|Size differs|Outside saved results/)).not.toBeInTheDocument();
  expect(screen.getByText("Study folder")).toBeVisible();
});

it("shows a name and length match without suggesting content verification", async () => {
  const total = { files: 1, bytes: 1024 };
  const clean: StudyStorageInventory = {
    ...complete, artifact_reconciliation: {
      status: "compared", declared: total, matched: total, shared_files: 0,
      missing: { files: 0, bytes: 0 }, outside_results: { files: 0, bytes: 0 },
      size_mismatch: { files: 0, declared_bytes: 0, observed_bytes: 0 },
    },
  };
  render(<StudyStoragePanel api={{ getStudyStorage: async () => clean }} projectId={clean.project_id} active />);
  expect(await screen.findByText("Matching names and sizes")).toBeVisible();
  expect(screen.getByText("1 of 1 file")).toBeVisible();
  expect(screen.getByText(/File contents were not checked/)).toBeVisible();
  expect(screen.queryByText(/Missing ·|Size differs|Outside saved results|verified/i)).not.toBeInTheDocument();
});

it("describes an empty study without claiming a successful file check", async () => {
  const none = { files: 0, bytes: 0 };
  const empty: StudyStorageInventory = {
    ...complete, categories: { ...complete.categories, arrays: 0 }, study_bytes: 3072,
    largest_results: [], artifact_reconciliation: {
      status: "compared", declared: none, shared_files: 0, matched: none, missing: none,
      size_mismatch: { files: 0, declared_bytes: 0, observed_bytes: 0 }, outside_results: none,
    },
  };
  render(<StudyStoragePanel api={{ getStudyStorage: async () => empty }} projectId={empty.project_id} active />);
  expect(await screen.findByText(/No saved results declare/)).toBeVisible();
  expect(screen.queryByText("Matching names and sizes")).not.toBeInTheDocument();
});

it("withholds comparisons for partial, obsolete or inconsistent worker responses", () => {
  expect(comparedResultFiles(complete)).toBe(comparison);
  for (const change of [
    { scan_incomplete: true }, { metadata_incomplete: true }, { skipped_entries: 1 },
    { artifact_reconciliation: undefined }, { schema: "unknown" },
    { categories: { ...complete.categories, result_indices: 1 } },
    ...[
      { declared: { files: 4, bytes: 3072 } }, { shared_files: 4 }, { shared_files: -1 },
      { missing: { files: 1, bytes: 1023 } }, { outside_results: { files: 0, bytes: 512 } },
      { outside_results: { files: 1.5, bytes: 512 } }, { matched: { files: 1, bytes: Infinity } },
      { declared: { files: 3, bytes: 2 ** 53 } }, { size_mismatch: null },
      { size_mismatch: { files: 1, declared_bytes: 1536, observed_bytes: -1 } },
    ].map(patch => ({ artifact_reconciliation: { ...comparison, ...patch } })),
  ]) {
    expect(comparedResultFiles({ ...complete, ...change } as StudyStorageInventory)).toBeNull();
  }
});

it("drops obsolete replies and suppresses machine details in error messages", async () => {
  let complete!: (value: StudyStorageInventory) => void;
  const reply = new Promise<StudyStorageInventory>(resolve => { complete = resolve; });
  const api = {
    getStudyStorage: vi.fn().mockReturnValueOnce(reply).mockRejectedValueOnce(new Error("/private/study")),
  };
  const view = render(<StudyStoragePanel api={api} projectId={fixture.project_id} active />);
  view.rerender(<StudyStoragePanel api={api} projectId={"d".repeat(32)} active />);
  expect(await screen.findByRole("alert")).toHaveTextContent(/Study storage is unavailable/);
  await act(async () => { complete(fixture); });
  expect(screen.queryByText("Observed total")).not.toBeInTheDocument();
  expect(screen.queryByText("/private/study")).not.toBeInTheDocument();
});
