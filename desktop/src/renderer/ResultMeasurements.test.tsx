// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ContextHelp } from "./ContextHelp";
import { ResultTable } from "./ResultMeasurements";

beforeEach(() => {
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  HTMLElement.prototype.scrollIntoView = vi.fn();
  return () => {
    if (original) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", original);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
  };
});
afterEach(cleanup);

it("keeps integer measurements distinct from decimal measurements in any locale", () => {
  const german = new Intl.NumberFormat("de-DE");
  const grouped = vi.spyOn(Number.prototype, "toLocaleString").mockImplementation(function (this: number) {
    return german.format(this);
  });
  try {
    const rows = [{ label: 7, measure: 1234, intensity: { green: { mean: 1.234, sum: 1234 } } }];
    render(<ResultTable rows={rows} selected={null} onSelect={vi.fn()} />);
    expect(screen.getByRole("gridcell", { name: "1234" })).toBeVisible();
    expect(screen.getByRole("gridcell", { name: "1.234" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Channel statistics for object 7" }));
    expect(screen.getByText("Sum").nextElementSibling).toHaveTextContent(/^1234$/);
  } finally {
    grouped.mockRestore();
  }
});

it("exposes unrounded measurements and coordinates with Control hints off", () => {
  const first = { label: 2, measure: 63.125784, measure_unit: "um^2", measure_kind: "area",
    centroid_index: [17.234567, 8.554321], index_axes: "YX", centroid_world_xyz: [4.2771605, 8.6172835, 0], distance_unit: "um",
    intensity: { "2: measured": { mean: 103.45671, sum: 0 }, "3: measured": { mean: 103.45679, min: null } } };
  const second = { ...first, label: 3, distance_unit: "pixel" };
  const onSelect = vi.fn();
  render(<><ContextHelp enabled={false} /><ResultTable rows={[first, second]} selected={null} onSelect={onSelect} /></>);
  const row = document.querySelector<HTMLElement>('tr[data-preview-row="0"]')!;
  row.focus();
  press("Enter");
  const stats = within(screen.getByRole("group"));
  expect(stats.getAllByText("103.457")).toHaveLength(2);
  const toggle = stats.getByRole("button", { name: "Full precision", pressed: false });
  toggle.focus();
  fireEvent.click(toggle);
  expect(toggle).toHaveAttribute("aria-pressed", "true");
  expect(stats.getByText("103.45671")).toBeVisible();
  expect(stats.getByText("103.45679")).toBeVisible();
  expect(stats.getByText("0")).toBeVisible();
  expect(stats.getAllByText("—")).toHaveLength(1);
  expect(stats.getByText("63.125784 µm²")).toBeVisible();
  expect(stats.getByText("Y = 17.234567, X = 8.554321")).toBeVisible();
  expect(stats.getByText("x = 4.2771605, y = 8.6172835, z = 0 (µm)")).toBeVisible();
  press("Escape");
  expect(document.activeElement).toBe(row);
  expect(screen.queryByRole("group")).toBeNull();
  expect(onSelect).not.toHaveBeenCalled();
});

const longPreview = Array.from({ length: 200 }, (_, index) => ({ label: index + 1, intensity: { red: { mean: index } } }));
function SavedMeasurements() {
  const [selected, select] = useState(0);
  return <ResultTable rows={longPreview} selected={selected} onSelect={select} />;
}

const focusedRow = () => document.activeElement!.getAttribute("data-preview-row");
const press = (key: string) => fireEvent.keyDown(document.activeElement!, { key });

it("keeps a focused region active when navigation starts outside an object row", () => {
  render(<SavedMeasurements />);
  const region = screen.getByRole("region", { name: "Result measurements" });
  region.focus();
  press("ArrowDown");
  expect(document.querySelector('tr[aria-selected="true"]')).toHaveAttribute("data-preview-row", "1");
  expect(document.activeElement).toBe(region);
});

it("keeps focus on the first new object after showing more without changing selection", () => {
  render(<SavedMeasurements />);
  const show = screen.getByRole("button", { name: "Show 150 more rows" });
  show.focus();
  fireEvent.click(show);
  expect(focusedRow()).toBe("50");
  press("Enter");
  expect(screen.getByRole("group")).toHaveAccessibleName("Channel statistics for object 51");
  expect(document.querySelector('tr[aria-selected="true"]')).toHaveAttribute("data-preview-row", "0");
});

it("does not drop focus or hide rows when moving back across the preview boundary", () => {
  render(<SavedMeasurements />);
  document.querySelector<HTMLElement>('tr[data-preview-row="49"]')!.focus();
  for (const [key, index] of [["ArrowDown", "50"], ["ArrowUp", "49"], ["End", "199"], ["Home", "0"]]) {
    press(key);
    expect(focusedRow()).toBe(index);
    expect(document.activeElement).toHaveAttribute("aria-selected", "true");
  }
  expect(document.querySelectorAll("tr[data-preview-row]")).toHaveLength(200);
});

it("inspects a preview by keyboard without requiring a saved image selection", () => {
  render(<ResultTable rows={longPreview} selected={null} />);
  document.querySelector<HTMLElement>('tr[data-preview-row="0"]')!.focus();
  press("ArrowDown");
  expect(focusedRow()).toBe("1");
  expect(document.activeElement?.getAttribute("aria-description")).not.toContain("Space selects");
  press("End");
  expect(focusedRow()).toBe("199");
  press("Enter");
  expect(screen.getByRole("group")).toHaveAccessibleName("Channel statistics for object 200");
  expect(document.querySelector('tr[aria-selected="true"]')).toBeNull();
});

it.each([
  { measure_unit: "µm²", measure_kind: "area" },
  { measure_unit: "um^2", measure_kind: "volume" },
  { measure_unit: null, measure_kind: "area" },
  { measure_unit: "um^2", measure_kind: null },
])("retains per-row units and quantity for differing or missing metadata %o", other => {
  const rows = [
    { label: 4294967295, measure: 0, measure_unit: "um^2", measure_kind: "area" },
    { label: 41, measure: 1, ...other },
  ];
  render(<ResultTable rows={rows} selected={null} onSelect={vi.fn()} />);
  expect(screen.getByRole("gridcell", { name: "4294967295" })).toBeVisible();
  expect(screen.getByRole("gridcell", { name: "0" })).toBeVisible();
  expect(screen.getByRole("columnheader", { name: "Unit" })).toBeVisible();
  expect(screen.getByRole("columnheader", { name: "Quantity" })).toBeVisible();
  expect(screen.getByRole("columnheader", { name: "Measure" })).toBeVisible();
  expect(screen.getAllByRole("row")[1].querySelector('td[data-field="measure_unit"] span')).toHaveAttribute("title", "um^2");
  expect(screen.getAllByRole("row")[2].querySelector('td[data-field="measure_unit"]')).toHaveTextContent(other.measure_unit ? "µm²" : "—");
});

it("shows the empty state without borrowing calibration or a prior table", () => {
  const { rerender } = render(<ResultTable rows={[{ centroid_index: [2, 8], index_axes: "YX" }]} selected={null} onSelect={vi.fn()} />);
  rerender(<ResultTable rows={[]} selected={null} onSelect={vi.fn()} />);
  expect(screen.getByText("No measurements yet.")).toBeVisible();
  expect(screen.queryByRole("grid")).toBeNull();
});

it.each(["YX", "ZYX"])("keeps centroid order and physical distance units explicit for %s results", (axes) => {
  const index = axes === "YX" ? [2.2527, 9] : [4, 2.2527, 9];
  const row = { centroid_index: index, index_axes: axes, centroid_world_xyz: [18, 4.5054, 8], distance_unit: "um" };
  const { rerender } = render(<ResultTable rows={[row]} selected={null} onSelect={vi.fn()} />);
  expect(screen.getByRole("columnheader", { name: `Centroid index (${[...axes].join(", ")})` })).toBeVisible();
  expect(screen.getByRole("columnheader", { name: "Centroid x, y, z (µm)" })).toBeVisible();
  expect(screen.getByTitle(axes === "YX" ? "Y = 2.2527, X = 9" : "Z = 4, Y = 2.2527, X = 9")).toBeVisible();
  expect(screen.getByTitle("x = 18, y = 4.5054, z = 8 (µm)")).toBeVisible();
  const other = { ...row, index_axes: undefined, distance_unit: "pixel" };
  rerender(<ResultTable rows={[row, other]} selected={null} onSelect={vi.fn()} />);
  expect(screen.getByRole("columnheader", { name: "Centroid (index)" })).toBeVisible();
  expect(screen.getByRole("columnheader", { name: "Centroid (x, y, z)" })).toBeVisible();
  expect(screen.getByTitle("x = 18, y = 4.5054, z = 8 (px)")).toBeVisible();
  expect(screen.getByTitle(index.join(", "))).toBeVisible();
});

it.each([50, 51, 200])("expands only the available preview for %i rows", count => {
  const rows = Array.from({ length: count }, (_, i) => ({ label: i + 1, area: i * 0.1 }));
  const onSelect = vi.fn();
  render(<ResultTable rows={rows} selected={null} onSelect={onSelect} />);
  const grid = screen.getByRole("grid", { name: "Measurements and object table" });
  expect(grid.querySelectorAll("tbody tr")).toHaveLength(50);
  if (count > 50) {
    fireEvent.click(screen.getByRole("button", { name: count === 51 ? "Show 1 more row" : "Show 150 more rows" }));
    expect(grid.querySelectorAll("tbody tr")).toHaveLength(count);
  }
  expect(screen.queryByRole("button", { name: /Show/ })).toBeNull();
  fireEvent.click(grid.querySelector("tbody tr:last-child")!);
  expect(onSelect).toHaveBeenCalledWith(count - 1);
});

it("uses one keyboard stop and renders only the requested object's statistics", () => {
  const rows = Array.from({ length: 200 }, (_, i) => ({
    label: 500 + i, intensity: { "3: far red": { mean: i, sum: i * 4 } },
  }));
  const onSelect = vi.fn();
  const { rerender } = render(<ResultTable rows={rows} selected={null} onSelect={onSelect} />);
  const grid = screen.getByRole("grid");
  fireEvent.click(screen.getByRole("button", { name: "Show 150 more rows" }));
  const [first, second] = grid.querySelectorAll<HTMLElement>("tr[data-preview-row]");
  expect(document.activeElement).toHaveAttribute("data-preview-row", "50");
  expect(onSelect).not.toHaveBeenCalled();
  expect(grid.querySelectorAll('[tabindex="0"]')).toHaveLength(1);
  expect(first).toHaveAttribute("tabindex", "0");
  expect(grid.querySelector("table")).toBeNull();
  expect(grid).toHaveAttribute("aria-rowcount", "201");

  fireEvent.keyDown(first, { key: "Enter" });
  const panel = () => within(grid).getByRole("group");
  expect(panel()).toHaveAccessibleName("Channel statistics for object 500");
  expect(within(panel()).getByText("Sum").nextElementSibling).toHaveTextContent("0");
  expect(grid).toHaveAttribute("aria-rowcount", "202");
  expect(second).toHaveAttribute("aria-rowindex", "4");
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.click(within(second).getByRole("button"));
  expect(panel()).toHaveAccessibleName("Channel statistics for object 501");
  expect(within(panel()).getByText("Sum").nextElementSibling).toHaveTextContent("4");
  expect(onSelect).not.toHaveBeenCalled();
  fireEvent.keyDown(second, { key: "Escape" });
  expect(grid.querySelector("table")).toBeNull();
  expect(second).toHaveAttribute("aria-rowindex", "3");
  fireEvent.keyDown(second, { key: " " });
  expect(onSelect).toHaveBeenCalledWith(1);
  fireEvent.keyDown(second, { key: "ArrowDown" });
  expect(onSelect).toHaveBeenLastCalledWith(2);

  fireEvent.keyDown(second, { key: "Enter" });
  rerender(<ResultTable rows={structuredClone(rows)} selected={null} onSelect={onSelect} />);
  expect(grid.querySelector("table")).toBeNull();
  expect(grid.querySelectorAll("tr[data-preview-row]")).toHaveLength(50);
});

it("keeps empty and wide channel sets distinct without an empty disclosure", () => {
  const wide = Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`Channel ${i + 1}`, { mean: i }]));
  render(<ResultTable rows={[{ label: 0, intensity: {} }, { label: 1, intensity: wide }]}
    selected={null} onSelect={vi.fn()} />);
  expect(screen.queryByRole("button", { name: "Channel statistics for object 0" })).toBeNull();
  expect(screen.getByRole("gridcell", { name: "—" })).toBeVisible();
  expect(screen.queryByRole("columnheader", { name: /Mean intensity/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Channel statistics for object 1" }));
  expect(within(screen.getByRole("table", { name: "Channel 33" })).getByText("32")).toBeVisible();
});

it("lines up paired channel statistics by name with missing values distinct from zero", () => {
  const intensity = { "1: reference": { sum: 0, mean: null }, "3: signal": { mean: 4, min: -1.5 } };
  render(<ResultTable rows={[{ label: 4, intensity }]} selected={null} onSelect={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Channel statistics for object 4" }));
  const pair = screen.getByRole("table", { name: "1: reference, 3: signal" });
  expect([...pair.querySelectorAll("tr")].map(row => [...row.cells].map(cell => cell.textContent))).toEqual([
    ["Statistic", "1: reference", "3: signal"],
    ["Mean", "—", "4"], ["Sum", "0", "—"], ["Minimum", "—", "-1.500"],
  ]);
});
