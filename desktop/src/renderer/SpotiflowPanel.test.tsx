// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ResearchDesktopApi, ResearchResult, ResearchSelection, ResearchSource } from "../shared/research-contracts";
import { checkedSpotPlane, compatibleSpotMask, spotPlane, type SpotPage, type SpotTable } from "../shared/spotiflow";
import { SpotiflowPanel } from "./SpotiflowPanel";

afterEach(cleanup);
const binding = { source_id: "a".repeat(32), source_sha256: "b".repeat(64), series: 1, t: 0, c: 1, z: 2, width: 40, height: 30 };
const source: ResearchSource = { id: binding.source_id, sha256: binding.source_sha256, name: "test.tif", source_kind: "native",
  metadata: { dimensions: { x: 40, y: 30, c: 2, t: 1, z: 3, s: 1 }, selected_series: 1, sample_semantics: "none" } };
const selection: ResearchSelection = { x: 0, y: 0, t: 0, c: 1, z: 2, width: 40, height: 30, level: 0 };
const table: SpotTable = { ...binding, id: "c".repeat(32), document_sha256: "c".repeat(64), file_sha256: "d".repeat(64),
  point_count: 26, software_version: "0.6.5", model: "fluo_live" };
const rows = Array.from({ length: 26 }, (_, i) => ({ point_id: i + 1, x: i+.25, y: .5, x_text: String(i+.25), y_text: "0.500",
  pixel_x: i, pixel_y: 1, raw_value: 0, detector_probability: null, upstream_intensity: 9.75 }));
const mask: ResearchResult = { id: "e".repeat(32), revision_hash: "f".repeat(64), selection: { ...selection, c: 0 }, kind: "segmentation", created_at: "now",
  schema: "loci.research-result/v1", source_id: source.id, source_sha256: source.sha256, arrays: { labels: { shape: [30,40] } }, object_count: 2, review: { disposition: "reviewed" } };
const batch = { table, total: rows.length, offset: 0, rows };
const returnedCounts = { table, result_id: mask.id, revision_hash: mask.revision_hash, review_revision: 1, review_sha256: "0".repeat(64),
  point_channel: 1, label_channel: 0, offset: 0, total: 2, point_count: 26, background_count: 24, rows: [{ object_id: 7, spot_count: 2 }, { object_id: 199, spot_count: 0 }] };
function setup(overrides: Partial<ResearchDesktopApi> = {}) {
  const api = { listSpotiflow: vi.fn().mockResolvedValue({ tables: [table] }), spotiflowPoints: vi.fn().mockResolvedValue(batch),
    spotiflowCounts: vi.fn().mockResolvedValue(returnedCounts), importSpotiflow: vi.fn().mockResolvedValue(table), ...overrides } as unknown as ResearchDesktopApi;
  const props = { api, binding, name: source.name, results: [mask], busy: false, onOverlay: vi.fn(), onLocate: vi.fn() };
  return { props, ...render(<SpotiflowPanel {...props} />) };
}

it("binds the full native series, channel and plane, excluding crops, projections and other mask revisions", () => {
  expect(spotPlane(source, selection, "plane")).toEqual(binding);
  for (const change of [{ level: 1 }, { x: 1 }, { z_stop: 3 }, { c: 2 }]) expect(typeof spotPlane(source, { ...selection, ...change }, "plane")).toBe("string");
  expect(typeof spotPlane(source, selection, "max")).toBe("string");
  expect(typeof spotPlane({ ...source, source_kind: "whole_slide" }, selection, "plane")).toBe("string");
  expect(compatibleSpotMask(binding, mask)).toBe(true);
  for (const change of [{ kind: "registered-derived" }, { channel_mapping: [{ model_input_index: 0, model_channel: "input", source_channel: 0 }] }, { schema: "loci.research-result/v2" as const }, { source_sha256: "0".repeat(64) }, { selection: { ...selection, t: 1 } },
    { review: { disposition: "pending" } }, { review: { disposition: "reviewed", revision_hash: "1".repeat(64) } }, { arrays: {} }])
    expect(compatibleSpotMask(binding, { ...mask, ...change })).toBeFalsy();
  expect(() => checkedSpotPlane({ ...binding, path: "/a.csv" })).toThrow();
  expect(() => checkedSpotPlane({ ...binding, width: "40" })).toThrow();
});

it("pages rows without changing the overlay, locates fractional centres and retains measured zero and missing score", async () => {
  const { props } = setup();
  await screen.findByRole("button", { name: "Select point 25" });
  fireEvent.click(screen.getByRole("button", { name: "Next" }));
  fireEvent.click(screen.getByRole("button", { name: "Select point 26" }));
  const row = within(screen.getByRole("region", { name: "Point 26 measurements" }));
  expect(row.getByText(/Detector probability unreported · Upstream intensity 9.75/)).toBeVisible();
  expect(row.getByText("Raw source value 0 at Y 1, X 25")).toBeVisible();
  fireEvent.click(row.getByRole("button", { name: "Locate point" }));
  expect(props.onLocate).toHaveBeenCalledWith(rows[25]);
  expect(props.onOverlay).toHaveBeenLastCalledWith({ table, rows, selected: 26 });
  fireEvent.change(screen.getByLabelText("Reviewed mask"), { target: { value: mask.id } });
  expect(await screen.findByText("Background: 24 · Assigned: 2")).toBeVisible();
  expect(screen.getByText("Detection C 2 · Mask C 1")).toBeVisible();
  expect(screen.getByRole("table", { name: "Points per reviewed object" }).lastElementChild?.lastElementChild).toHaveTextContent("1990");
  expect(props.api.spotiflowCounts).toHaveBeenCalledWith(binding, table.id, mask.id, mask.revision_hash, 0, 25);
});

it("requires registration confirmation, human control and a valid import response", async () => {
  const { props, rerender } = setup({ listSpotiflow: async () => ({ tables: [] }) });
  const button = screen.getByRole("button", { name: "Import Spotiflow CSV…" });
  expect(button).toBeDisabled();
  fireEvent.click(screen.getByRole("checkbox"));
  rerender(<SpotiflowPanel {...props} busy />);
  expect(button).toBeDisabled();
  rerender(<SpotiflowPanel {...props} />);
  fireEvent.click(button);
  await screen.findByRole("button", { name: "Select point 1" });
  expect(props.api.importSpotiflow).toHaveBeenCalledWith(binding, "unspecified");
});

it("discards a delayed point read after changing to another plane", async () => {
  let resolve!: (p: SpotPage) => void;
  const { props, rerender } = setup({ spotiflowPoints: () => new Promise(r => { resolve = r; }) });
  await waitFor(() => expect(resolve).toBeTypeOf("function"));
  const next = { ...binding, c: 0 };
  rerender(<SpotiflowPanel key="new plane" {...props} binding={next} />);
  await act(async () => resolve(batch));
  expect(screen.queryByRole("table", { name: "Detected point coordinates" })).toBeNull();
  expect(props.onOverlay).not.toHaveBeenCalledWith(expect.objectContaining({ table }));
});
