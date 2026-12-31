// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ContrastField, ContrastResult } from "../shared/paired-replicate-contracts";
import { PairedDifferenceFigure } from "./PairedDifferenceFigure";

afterEach(cleanup);

function show(changes: (number | null)[], mean: number | null) {
  const onLocate = vi.fn();
  const fields = new Map<string, string>();
  const field = (id: string, value: number | null): ContrastField => {
    fields.set(id, `Field ${id}`);
    return {
      source_id: "source-" + id, result_id: id, revision_hash: "revision-" + id,
      field_mean: value, total_objects: 1, finite_objects: value === null ? 0 : 1,
      null_objects: value === null ? 1 : 0, missing_objects: 0, example_label: value === null ? null : 1,
    };
  };
  const pairs = changes.map((difference, i) => ({
    reference_replicate: `R${i}`, comparison_replicate: `C${i}`,
    reference_mean: 0, comparison_mean: difference, difference,
    reference_fields: [field(`r${i}`, 0)], comparison_fields: [field(`c${i}`, difference)],
  }));
  const result: ContrastResult = {
    schema: "loci.paired-replicate-contrast/v1", table_id: "a".repeat(32), report_hash: "a".repeat(64),
    comparison_sha256: "b".repeat(64), unit: "source-intensity",
    design: {name: "Example", pairing_basis: "Declared", reference_condition: "Before", comparison_condition: "After", pairs},
    pairs, summary: {
      declared_pairs: pairs.length, complete_pairs: changes.filter(v => v !== null).length, mean_difference: mean,
      unpaired_reference: [], unpaired_comparison: [], unassigned_reference_fields: 0, unassigned_comparison_fields: 0,
    },
  };
  render(<PairedDifferenceFigure result={result} fields={fields} disabled={false} onLocate={onLocate} />);
  const figure = screen.getByRole("figure", {name: "Paired replicate differences"});
  return {figure, rows: within(figure).getAllByRole("radio"), onLocate};
}

it("plots equal changes separately, locates only the selected field revision and leaves missing changes blank", () => {
  // Two declines, one large rise and a measured zero yield a positive mean.
  const {figure, rows, onLocate} = show([-2, -2, 16, 0, null], 3);
  expect(figure).toHaveTextContent("After − Before (source-intensity)");
  expect(figure).toHaveTextContent("4 complete of 5 declared pairs");
  expect(rows.map(row => row.querySelector("circle")?.getAttribute("cx")))
    .toEqual(["44.375%", "44.375%", "95%", "50%", undefined]);
  expect(figure.querySelector("[data-mean-difference]")).toHaveTextContent("+3");
  expect(figure.querySelector("svg svg")).toHaveAttribute("x", "58.4375%");
  expect(rows[0]).toBeChecked();
  expect(rows.filter(row => row.tabIndex === 0)).toEqual([rows[0]]);
  fireEvent.click(rows[1].querySelector("circle")!);
  expect(rows[1]).toBeChecked();
  fireEvent.click(screen.getByText("Fields (2)"));
  expect(figure).toHaveTextContent("Field c1");
  fireEvent.keyDown(rows[1], {key: "ArrowDown"});
  expect(rows[2]).toHaveFocus();
  expect(rows[2]).toBeChecked();
  expect(figure).toHaveTextContent("After · C2");
  fireEvent.click(screen.getByText("All pair values"));
  const selectedValues = () => [...figure.querySelectorAll("tr[data-selected=true] > *")].map(cell => cell.textContent);
  expect(selectedValues()).toEqual(["R2", "0", "C2", "16", "+16"]);
  expect(figure).not.toHaveTextContent("Field c1");
  fireEvent.click(screen.getAllByRole("button", {name: "Locate example #1"})[1]);
  expect(onLocate).toHaveBeenCalledExactlyOnceWith({
    source_id: "source-c2", result_id: "c2", revision_hash: "revision-c2", label: 1,
  });
  fireEvent.keyDown(rows[2], {key: "End"});
  expect(rows[4]).toHaveFocus();
  expect(selectedValues()).toEqual(["R4", "0", "C4", "Not estimable", "Missing"]);
  expect(figure).toHaveTextContent("Not estimable");
  expect(figure).toHaveTextContent("1 null, 0 missing");
  expect(screen.getAllByRole("button", {name: "Locate example #1"})).toHaveLength(1);
  fireEvent.keyDown(rows[4], {key: "Home"});
  expect(rows[0]).toHaveFocus();
  expect(rows[0]).toBeChecked();
});

it("distinguishes no complete pair from zero change", () => {
  const {figure} = show([null], null);
  expect(figure.querySelector("circle, path, [data-mean-difference]")).toBeNull();
  expect(figure).toHaveTextContent("No mean difference");
  cleanup();
  const {rows} = show([0], 0);
  expect(rows[0].querySelector("circle")).toHaveAttribute("cx", "50%");
  expect(screen.getByRole("figure").querySelector("svg svg")).toHaveAttribute("x", "50%");
});

it("retains exact values and finite coordinates at the limits of the signed range", () => {
  const {figure, rows} = show([-Number.MAX_VALUE, Number.MAX_VALUE, 1, 0], 0.25);
  expect(rows[0].querySelector("circle")).toHaveAttribute("cx", "5%");
  expect(rows[1].querySelector("circle")).toHaveAttribute("cx", "95%");
  expect(figure.querySelector("dl")).toHaveTextContent(String(-Number.MAX_VALUE));
  expect(figure.querySelector("[data-mean-difference]")).toHaveTextContent("+0.25");
});
