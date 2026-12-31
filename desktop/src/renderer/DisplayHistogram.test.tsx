// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResearchSource } from "../shared/research-contracts";
import { checkedHistogram, HistogramPlot, type HistogramRecord } from "./DisplayHistogram";

afterEach(cleanup);
const record: HistogramRecord = { component: 0, label: "Channel 1", units: "native scalar sample values", dtype: "uint16",
  sample_count: 100, min: 0, max: 4000, bin_range: [0, 4000], counts: [1, 49, 49, 1], percentile_1: 0, percentile_99: 3000 };
const source = { id: "a".repeat(32), sha256: "b".repeat(64), metadata: { sample_semantics: "none" } } as ResearchSource;
const response = { source_id: source.id, source_sha256: source.sha256, sample: { kind: "deterministic-native-pyramid-level", t: 0, z: 3, level: 1, viewport_dependent: false, shape: [10, 10], sample_count_per_component: 100 }, histograms: [record] };
describe("source histogram contract", () => {
  it("binds RGB histograms to the selected logical channel", () => {
    const rgb = { ...source, metadata: { sample_semantics: "RGB" } };
    expect(() => checkedHistogram(response, rgb, 0, 3, 1)).toThrow(/does not match/);
    expect(() => checkedHistogram({ ...response, sample: { ...response.sample, c: 0 } }, rgb, 0, 3, 1)).toThrow(/does not match/);
    expect(checkedHistogram({ ...response, sample: { ...response.sample, c: 1 } }, rgb, 0, 3, 1).sample.c).toBe(1);
  });
  it("rejects a stale source, different plane, viewport sample, and malformed sample totals", () => {
    expect(checkedHistogram(response, source, 0, 3).histograms[0].sample_count).toBe(100);
    for (const value of [{ ...response, source_sha256: "c".repeat(64) },
      { ...response, sample: { ...response.sample, z: 2 } },
      { ...response, sample: { ...response.sample, viewport_dependent: true } },
      { ...response, histograms: [{ ...record, sample_count: 99 }] },
      { ...response, sample: { ...response.sample, shape: [10, 11] } },
      { ...response, sample: { ...response.sample, sample_count_per_component: NaN } },
      { ...response, histograms: [null] },
      { ...response, histograms: [{ ...record, counts: [NaN, 99] }] }]) {
      expect(() => checkedHistogram(value, source, 0, 3)).toThrow(/does not match/);
    }
  });
  it("requires an explicit action to change the range and keeps log counts display-only", () => {
    const onRange = vi.fn();
    render(<HistogramPlot records={[record]} low={0} high={4000} label="Channel 1" onRange={onRange} />);
    expect(onRange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("checkbox", { name: "Log counts" }));
    expect(onRange).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("slider", { name: "Channel 1 black point" }), { target: { value: "250" } });
    expect(onRange).toHaveBeenLastCalledWith(250, 4000);
    fireEvent.click(screen.getByRole("button", { name: "Trim 1–99%" }));
    expect(onRange).toHaveBeenLastCalledWith(0, 3000);
  });
  it("skips impossible integer bins while retaining real zeros and counts values strictly outside the range", () => {
    const sparse: HistogramRecord = { ...record, min: 20, max: 23, dtype: "uint8", counts: [5, 0, 0, 0, 0, 92, 0, 3],
      bin_range: [20, 23], percentile_1: 20, percentile_99: 23 };
    const change = vi.fn();
    const { container, rerender } = render(<HistogramPlot records={[sparse]} low={20} high={22}
      label="RGB" onRange={change} fitSample />);
    const path = container.querySelector("path")!.getAttribute("d")!;
    expect(path.split("L")).toHaveLength(4);
    expect(path.split("L")[1].trim()).toBe(`${256 / 3},77`);
    expect(screen.getByText("3% of sampled values outside range")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Fit sample" }));
    expect(change).toHaveBeenCalledWith(20, 23);
    rerender(<HistogramPlot records={[sparse]} low={20} high={22} label="RGB" onRange={change} showOutside={false} />);
    expect(screen.queryByText(/outside range/)).toBeNull();
    const plot = (high: number, showOutside = true) => <HistogramPlot records={[sparse]} low={20} high={high}
      label="RGB" onRange={change} showSliders={false} showOutside={showOutside} />;
    rerender(plot(23));
    const coverage = screen.getByText("All sampled values in range");
    rerender(plot(22));
    expect(screen.getByText("3% of sampled values outside range")).toBe(coverage);
    rerender(plot(22, false));
    expect(coverage.textContent).toBe("");
    expect(coverage.isConnected).toBe(true);
  });
  it("distinguishes a partially included bin from known out-of-range values", () => {
    const { rerender } = render(<HistogramPlot records={[record]} low={10} high={4000} label="Ch" onRange={vi.fn()} />);
    expect(screen.getByText("Range cuts through a populated bin")).toBeTruthy();
    rerender(<HistogramPlot records={[record]} low={1200} high={4000} label="Ch" onRange={vi.fn()} />);
    expect(screen.getByText("At least 1% of sampled values outside range")).toBeTruthy();
  });
  it("does not invent a colour stretch by pooling constant red, green and blue", () => {
    const records = [110, 120, 130].map((value, component) => ({
      ...record, component, min: value, max: value, bin_range: [value, value + 1] as [number, number],
      counts: [100, 0], percentile_1: value, percentile_99: value,
    }));
    const onRange = vi.fn();
    render(<HistogramPlot records={records} label="RGB" low={0} high={255} fitSample onRange={onRange} />);
    for (const name of ["Fit sample", "Trim 1–99%"]) {
      const button = screen.getByRole("button", { name }) as HTMLButtonElement;
      expect(button.disabled).toBe(true);
      fireEvent.click(button);
    }
    expect(onRange).not.toHaveBeenCalled();
  });
  it("declines a percentile window for a constant source", () => {
    render(<HistogramPlot records={[{ ...record, percentile_1: 20, percentile_99: 20 }]} low={0} high={4000} label="Flat image" onRange={vi.fn()} />);
    expect((screen.getByRole("button", { name: "Trim 1–99%" }) as HTMLButtonElement).disabled).toBe(true);
  });
});
