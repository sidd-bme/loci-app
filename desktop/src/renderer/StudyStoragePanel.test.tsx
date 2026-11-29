// @vitest-environment jsdom

import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { StudyStorageInventory } from "../shared/study-storage";
import { StudyStoragePanel } from "./StudyStoragePanel";

afterEach(cleanup);

const fixture: StudyStorageInventory = {
  schema: "loci.study-storage/v1", project_id: "a".repeat(32), study_bytes: 4096,
  categories: {
    originals: 0, arrays: 1024, result_indices: 0, database: 3072,
    models: 0, remote_cache: 0, staging: 0, other: 0,
  },
  scan_incomplete: true, skipped_entries: 1, metadata_incomplete: false,
  linked_inputs: {
    registrations: 2, unknown_sizes: 1, known_bytes: 8192,
    largest: [{ id: "b".repeat(32), label: "synthetic.tif", bytes: 8192, role: null }],
  },
  largest_results: [{ id: "c".repeat(32), source_id: "b".repeat(32), source_label: "synthetic.tif",
    files: 1, bytes: 1024 }],
  largest_managed_originals: [],
  job_records: 2,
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
  expect(screen.getByText("Largest saved result references")).toBeVisible();
  expect(api.getStudyStorage).toHaveBeenCalledWith(fixture.project_id);
  fireEvent.click(screen.getByRole("button", { name: "Refresh storage" }));
  await screen.findByText("Observed total");
  expect(api.getStudyStorage).toHaveBeenCalledTimes(2);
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
