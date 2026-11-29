// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResearchDesktopApi } from "../shared/research-contracts";
import type { ObservationBinding, ObservationFeature, ObservationTablePage } from "../shared/observation-contracts";
import { StudyCellScatter } from "./StudyCellScatter";

afterEach(cleanup);

const xTable = "1".repeat(32);
const yTable = "2".repeat(32);
const createdAt = "2026-11-27T14:00:00Z";

function binding(index: number): ObservationBinding {
  return {
    source_id: String(index).repeat(32), source_sha256: String(index).repeat(64), source_name: "Field.tif",
    result_id: String(index + 2).repeat(32), revision_hash: String(index + 2).repeat(64),
    review: { disposition: "reviewed", review_sha256: "c".repeat(64) },
    sample_document: {
      revision: 1,
      data: { study: "Scatter", sample: String(index), condition: "Control", biological_replicate: null, plate: null, well: null },
    },
    shape: [8, 8], geometry: { axes: "YX" }, selection: { x: 0, y: 0, width: 8, height: 8, c: 0, t: 0, z: 0, level: 0 },
    feature_id: String(index + 4).repeat(64),
  };
}

const fields = [binding(1), binding(2)];
const xFeatures: ObservationFeature[] = fields.map((field) => ({
  source_id: field.source_id, id: field.feature_id, channel_index: 0, channel_name: "Signal",
  statistic: "mean", compartment: "object", unit: "source-intensity",
}));
const yFeatures = xFeatures.map((feature, index) => ({ ...feature, id: (index ? "b" : "a").repeat(64), channel_index: 1 }));
const targets = fields.map(({ source_id, source_sha256, result_id, revision_hash }) => ({
  source_id, source_sha256, result_id, revision_hash, label: 1,
}));
const scatter = {
  x_table_id: xTable, y_table_id: yTable, x_features: xFeatures, y_features: yFeatures,
  x_domain: [0, 72], y_domain: [0, 38], total: 3, valid: 2, x_null: 1, x_missing: 0, y_missing: 0, y_null: 0, x_zero: 1, y_zero: 1,
  rows: [
    { target: targets[1], x: 72, y: 0, x_status: "value", y_status: "value" },
    { target: targets[0], x: 0, y: 38, x_status: "value", y_status: "value" },
    { target: { ...targets[0], label: 2 }, x: null, y: 91, x_status: "null", y_status: "value" },
  ],
};
const page: ObservationTablePage = {
  table_id: xTable, created_at: createdAt, total: 3, offset: 0, limit: 25,
  bindings: fields, features: xFeatures, rows: [],
};
const tables = [xTable, yTable].map((table_id) => ({
  table_id, total: 3, created_at: createdAt, report_hash: table_id.repeat(2),
}));

describe("paired raw feature scatter", () => {
  it("locates exact reused labels from both a plotted zero and an accessible numeric row", async () => {
    const execute = vi.fn().mockResolvedValue(scatter);
    const onLocate = vi.fn();
    render(<StudyCellScatter api={{ execute } as unknown as ResearchDesktopApi} tables={tables} page={page} disabled={false} onLocate={onLocate} />);
    fireEvent.change(screen.getByLabelText("Y feature table"), { target: { value: yTable } });
    fireEvent.click(await screen.findByText("Inspect numeric rows"));
    const numeric = await screen.findByRole("cell", { name: "72" });
    expect(execute).toHaveBeenCalledWith("experiment_observations_pair", { x_table_id: xTable, y_table_id: yTable });
    const row = numeric.closest("tr")!;
    expect(within(row).getByRole("cell", { name: "0" })).toBeVisible();
    fireEvent.click(within(row).getByRole("button"));
    expect(onLocate).toHaveBeenLastCalledWith(expect.objectContaining(targets[1]));
    const plot = screen.getByRole("group", { name: "Raw feature scatter plot" });
    expect(within(plot).getAllByRole("button")).toHaveLength(2);
    const plottedZero = within(plot).getByRole("button", { name: /X 0, Y 38/ });
    fireEvent.keyDown(plottedZero, { key: "Enter" });
    expect(onLocate).toHaveBeenLastCalledWith(expect.objectContaining(targets[0]));
  });

  it("rejects a point bound to the other identically named field's fingerprint", async () => {
    const rows = [...scatter.rows];
    rows[0] = { ...rows[0], target: { ...rows[0].target, source_sha256: targets[0].source_sha256 } };
    const execute = vi.fn().mockResolvedValue({ ...scatter, rows });
    const onLocate = vi.fn();
    render(<StudyCellScatter api={{ execute } as unknown as ResearchDesktopApi} tables={tables} page={page} disabled={false} onLocate={onLocate} />);
    fireEvent.change(screen.getByLabelText("Y feature table"), { target: { value: yTable } });
    expect(await screen.findByRole("alert")).toHaveTextContent(/disagree/);
    expect(screen.queryByRole("group", { name: "Raw feature scatter plot" })).toBeNull();
    expect(onLocate).not.toHaveBeenCalled();
  });
});
