// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { FirstStudyGuide } from "./FirstStudyGuide";

afterEach(cleanup);
it("opens the practice guide at the next step without executing or configuring analysis", () => {
  const onNavigate = vi.fn();
  const ui = render(<FirstStudyGuide tab="Display" onNavigate={onNavigate} hasResult={false} />);
  const heading = screen.getByText("Measure three rectangles");
  expect(heading.parentElement).toHaveAttribute("open");
  expect(screen.getByText(/synthetic image/)).toHaveTextContent("0.5 µm");
  expect(screen.queryByRole("button", { name: "Inspect objects" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Export table" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Segment & measure" }));
  ui.rerender(<FirstStudyGuide tab="Analyze" onNavigate={onNavigate} hasResult={false} />);
  expect(heading).toHaveFocus();
  expect(screen.getByText("Above threshold")).toBeVisible();
  expect(screen.getByText("50")).toBeVisible();
  expect(screen.getByText("1")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Segment & measure" })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: "Inspect image" }));
  expect(onNavigate.mock.calls).toEqual([["Analyze"], ["Display"]]);
});
it("folds the practice guide after measuring and separates expected values from the current result", () => {
  const onNavigate = vi.fn();
  const ui = render(<FirstStudyGuide tab="Analyze" onNavigate={onNavigate} hasResult={false} />);
  ui.rerender(<FirstStudyGuide tab="Analyze" onNavigate={onNavigate} hasResult />);
  const heading = screen.getByText("Expected example results");
  expect(heading.parentElement).not.toHaveAttribute("open");
  fireEvent.click(heading);
  const table = screen.getByRole("table", { name: "Expected values for the three synthetic rectangles" });
  expect(within(table).getAllByRole("row").map(row =>
    [...row.querySelectorAll("th, td")].map(cell => cell.textContent))).toEqual([
    ["Label", "Pixels", "Area (µm²)", "Mean"], ["1", "320", "80", "100"],
    ["2", "768", "192", "150"], ["3", "512", "128", "200"],
  ]);
  expect(screen.getByText(/provisional/)).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Inspect objects" }));
  expect(heading.parentElement).not.toHaveAttribute("open");
  fireEvent.click(heading);
  fireEvent.click(screen.getByRole("button", { name: "Export table" }));
  expect(onNavigate.mock.calls).toEqual([["Population"], ["Info"]]);
  expect(heading.parentElement).not.toHaveAttribute("open");
});
