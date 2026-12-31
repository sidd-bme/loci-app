// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { AssayImageLookup as Lookup } from "../shared/assay-image-lookup";
import type { ResearchDesktopApi, ResearchSnapshot } from "../shared/research-contracts";
import { AssayImageLookup } from "./AssayImageLookup";
import { imageFields, resolveImageField } from "./assay-image-fields";

afterEach(cleanup);

const lookup: Lookup = { id: "request", projectId: "project", sha256: "7".repeat(64), revision: 3,
  view_sha256: "8".repeat(64), signal: 5, rows: 8, columns: 12, well: "C4", specimen: "Check 4",
  status: "excluded", state: "overflow", warnings: ["Check orientation."] };
function study(n = 2): ResearchSnapshot {
  const sources = Array.from({ length: n }, (_, i) => ({
    id: String(i).padStart(32, "a"), sha256: String(i).padStart(64, "b"), name: "same.tif", metadata: {},
  }));
  return {
    project: { project_id: lookup.projectId, title: "Test" }, sources, jobs: [], operations: {}, results: [],
    samples: sources.map(({ id }, i) => ({ id, revision: i + 1,
      data: { study: "Trial", plate: "01", sample: "Check 4", well: i ? "c04" : "C4", condition: "C" } })),
    recipes: [], displays: [], selections: [],
  };
}

it("separates declared study and plate exactly and never joins by specimen, filename or well alone", () => {
  const snapshot = study(7);
  const samples = snapshot.samples.map(s => s.data);
  samples[2].sample = "check 4";
  samples[2].study = "trial";
  samples[3].plate = "1";
  samples[3].sample = "Other";
  samples[4].well = "D4";
  samples[5].well = "not a well";
  samples[6].plate = null;
  const { fields, unmapped } = imageFields(snapshot, lookup);
  expect(unmapped).toBe(2);
  expect(fields.map(f => f.id)).toEqual(snapshot.sources.slice(0, 4).map(s => s.id));
  expect(fields.map(f => !!f.conflict)).toEqual([false, false, true, true]);
  expect(resolveImageField(snapshot, lookup, fields, fields[1])).toEqual(snapshot.sources[1]);
  expect(() => resolveImageField(snapshot, lookup, fields, fields[2])).toThrow();
});

it.each([
  { sample: "Other" }, { sample: "" }, { condition: "Other" }, { biological_replicate: "B" }, { well: "P24" },
])("surfaces contradictory declarations for the entire plate and well, including closed images (%o)", change => {
  const snapshot = study();
  snapshot.samples[0].data.biological_replicate = "A";
  Object.assign(snapshot.samples[1].data, change);
  snapshot.workspace = { revision: 1, closed_sources: [snapshot.sources.pop()!], hidden_results: [] };
  const { fields } = imageFields(snapshot, lookup);
  expect(fields[0].conflict).toBeTruthy();
  expect(() => resolveImageField(snapshot, lookup, fields, fields[0])).toThrow();
});

it("rejects stale study, fingerprint, visibility, metadata revision, new ambiguity and duplicate identity", () => {
  const original = study();
  const { fields } = imageFields(original, lookup);
  for (const mutate of [
    (s: ResearchSnapshot) => { s.project.project_id = "different"; },
    (s: ResearchSnapshot) => { s.sources[0].sha256 = "f".repeat(64); },
    (s: ResearchSnapshot) => { s.sources[0].locator_state = "relink-required"; },
    (s: ResearchSnapshot) => { s.samples[0].revision++; },
    (s: ResearchSnapshot) => { s.samples[0].data.plate = "02"; },
    (s: ResearchSnapshot) => { s.samples[1].data.sample = "Other"; },
    (s: ResearchSnapshot) => { s.sources.pop(); },
    (s: ResearchSnapshot) => { s.sources.push(s.sources[0]); },
    (s: ResearchSnapshot) => { s.samples.push(s.samples[0]); },
  ]) {
    const observed = structuredClone(original);
    mutate(observed);
    expect(() => resolveImageField(observed, lookup, fields, fields[0])).toThrow(/changed/);
  }
});

function setup(snapshot = study()) {
  let send!: (lookup: Lookup | null) => void;
  const check = vi.fn().mockResolvedValue(undefined);
  const api = { getSnapshot: vi.fn().mockResolvedValue(snapshot), checkAssayImageLookup: check,
    onAssayImageLookup: (listener: typeof send) => { send = listener; return () => {}; },
  } as unknown as ResearchDesktopApi;
  const props = { api, snapshot, show: vi.fn(), flush: vi.fn().mockResolvedValue(undefined), ready: true };
  const { rerender } = render(<AssayImageLookup {...props}/>);
  act(() => send(lookup));
  return { ...props, check, send, replace: (next: ResearchSnapshot) => rerender(<AssayImageLookup {...props} snapshot={next}/>) };
}

it("labels exclusions, overflow, orientation, unavailable records and ambiguity without opening anything", () => {
  const snapshot = study(5);
  snapshot.sources[0].locator_state = "relink-required";
  snapshot.workspace = { revision: 2, closed_sources: [snapshot.sources.pop()!], hidden_results: [] };
  snapshot.samples[1].data.plate = snapshot.samples[2].data.plate = "02";
  snapshot.samples[2].data.sample = "Other";
  snapshot.samples[3].data.well = null;
  const { show, api } = setup(snapshot);
  const dialog = screen.getByRole("dialog");
  expect(dialog).toHaveTextContent("Signal 5, excluded, overflow");
  expect(dialog).toHaveTextContent("revision 3");
  expect(dialog).toHaveTextContent("Check orientation.");
  expect(dialog).toHaveTextContent("Relink this image");
  expect(dialog).toHaveTextContent("Closed in this study");
  expect(dialog).toHaveTextContent("codes disagree");
  expect(screen.queryByRole("button", { name: /Show field/ })).toBeNull();
  expect(api.getSnapshot).not.toHaveBeenCalled();
  expect(show).not.toHaveBeenCalled();
  fireEvent.keyDown(dialog, { key: "Escape" });
  expect(dialog).not.toBeInTheDocument();
});

it("stops at the selected field if the fresh snapshot or pinned assay has changed", async () => {
  const { check, show, api, send } = setup();
  vi.mocked(api.getSnapshot).mockResolvedValueOnce(study(3));
  fireEvent.click(screen.getAllByRole("button", { name: /Show field/ })[0]);
  expect(await screen.findByRole("alert")).toHaveTextContent("sample records changed");
  expect(check).not.toHaveBeenCalled();
  act(() => send({ ...lookup, id: "again" }));
  check.mockRejectedValueOnce(new Error("No longer current"));
  fireEvent.click(screen.getAllByRole("button", { name: /Show field/ })[0]);
  expect(await screen.findByRole("alert")).toHaveTextContent("saved assay");
  expect(show).not.toHaveBeenCalled();
});

it.each(["close", "replace", "refresh", "expire"])("drops late checks on %s, even after paging", async action => {
  const { check, show, replace, send } = setup(study(21));
  let finish!: () => void;
  check.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve; }));
  expect(screen.getAllByRole("listitem")).toHaveLength(20);
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  fireEvent.click(screen.getByRole("button", { name: /Show field/ }));
  await waitFor(() => expect(check).toHaveBeenCalledExactlyOnceWith("request"));
  if (action === "close") fireEvent.click(screen.getByLabelText("Close image lookup"));
  if (action === "replace") act(() => send({ ...lookup, id: "new", well: "D4" }));
  if (action === "refresh") replace(study(1));
  if (action === "expire") act(() => send(null));
  await act(async () => finish());
  expect(show).not.toHaveBeenCalled();
  if (action === "replace") expect(screen.getByRole("dialog")).toHaveTextContent("No image is mapped to D4");
  if (action === "refresh") expect(screen.getByRole("alert")).toHaveTextContent("sample records changed");
  if (action === "expire") expect(screen.getByRole("alert")).toHaveTextContent("saved assay");
});
