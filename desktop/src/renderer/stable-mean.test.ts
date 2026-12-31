import { expect, it } from "vitest";
import { stableMean } from "./stable-mean";

it("separates unavailable samples from zero and keeps finite signed residuals", () => {
  expect(stableMean([])).toBeNull();
  expect(stableMean([Infinity, 1])).toBeNull();
  expect(stableMean([NaN])).toBeNull();
  expect(stableMean([1, -1])).toBe(0);
  expect(stableMean([1e100, 1e50, 1, -1e100, -1e50])).toBe(0.2);
  expect(stableMean([1e308, 1, -1e308])).toBe(1 / 3);
  expect(stableMean([Number.MIN_VALUE, Number.MIN_VALUE])).toBe(Number.MIN_VALUE);
  expect(stableMean(Array(7).fill(Number.MAX_VALUE))).toBe(Number.MAX_VALUE);
});
