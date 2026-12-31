// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, render, screen, fireEvent } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { Slider, rangeProgress } from "./Slider";

afterEach(cleanup);

it("uses the real bounds for a controlled range and keeps native input semantics", () => {
  const onChange = vi.fn();
  const props = { min: 10, max: 100, step: 1, value: 50, onChange, "aria-label": "Volume quality" };
  const view = render(<Slider {...props} />);
  const handle = screen.getByRole("slider", { name: "Volume quality" });
  const fill = () => handle.style.getPropertyValue("--range-progress");
  expect(parseFloat(fill())).toBeCloseTo(44.444444);
  expect(handle).toHaveAttribute("type", "range");
  fireEvent.change(handle, { target: { value: "75" } });
  expect(onChange).toHaveBeenCalledTimes(1);
  view.rerender(<Slider {...props} min={50} />);
  expect(fill()).toBe("0%");
  view.rerender(<Slider {...props} max={50} disabled />);
  expect(fill()).toBe("100%");
  expect(handle).toBeDisabled();
});

it("bounds fill for negative ranges, degenerate spans and extreme raw values", () => {
  expect(rangeProgress(0, -3, 1)).toBe("75%");
  expect(rangeProgress(-4, -3, 1)).toBe("0%");
  expect(rangeProgress(0, -Number.MAX_VALUE, Number.MAX_VALUE)).toBe("50%");
  expect(rangeProgress(Number.NaN, 0, 1)).toBe("0%");
  expect(rangeProgress(10, 10, 10)).toBe("0%");
});
