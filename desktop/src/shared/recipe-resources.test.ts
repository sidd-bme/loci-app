import { describe, expect, it } from "vitest";
import { localModelBudgets, recipeResources, RECIPE_BUDGETS } from "./recipe-resources";

it("uses installed RAM only for eligible local models and leaves room for the OS", () => {
  const gib = 1024 ** 3;
  for (const total of [undefined, 0, NaN, 8 * gib]) expect(localModelBudgets(total)).toEqual(RECIPE_BUDGETS);
  for (const [installed, maximum] of [[12, 10], [16, 14], [31.4, 28], [64, 57], [2048, 1024]]) {
    const options = localModelBudgets(Math.floor(installed * gib));
    expect(options.at(-1)).toBe(maximum * gib);
    expect([...new Set(options)].sort((a, b) => a - b)).toEqual(options);
  }
  expect(localModelBudgets(32 * gib).slice(RECIPE_BUDGETS.length)).toEqual([12, 16, 24, 28].map(n => n * gib));
  expect(recipeResources(128 * gib).maximum_working_bytes).toBe(8 * gib);
});

describe("advisory recipe capacity", () => {
  it("keeps observed free memory separate from the allowance and from unknown values", () => {
    const ram = 16 * 1024 ** 3;
    expect(recipeResources(ram, 0)).toEqual({ ...recipeResources(ram), free_memory_bytes: 0 });
    expect(recipeResources(ram, 42)).toEqual({ ...recipeResources(ram), free_memory_bytes: 42 });
    for (const invalid of [NaN, Infinity, 1.1, -1, ram + 1]) {
      expect(recipeResources(ram, invalid)).not.toHaveProperty("free_memory_bytes");
    }
  });
  it.each([[4, 1], [8, 2], [16, 4], [32, 8], [128, 8]])(
    "recommends a bounded quarter of %i GiB without capping user choice", (installed, recommended) => {
      expect(recipeResources(installed * 1024 ** 3)).toMatchObject({
        total_memory_bytes: installed * 1024 ** 3,
        recommended_working_bytes: recommended * 1024 ** 3,
        maximum_working_bytes: 8 * 1024 ** 3,
      });
    });
  it.each([NaN, Infinity, -1, 0, 1.5])("rejects an invalid observation %s", (value) => {
    expect(() => recipeResources(value)).toThrow("Installed memory");
  });
});
