/** Advisory capacity policy; neither a reservation nor a process-RSS limit. */
export const RECIPE_BUDGETS = [256 * 1024 ** 2, 512 * 1024 ** 2,
  1024 ** 3, 2 * 1024 ** 3, 4 * 1024 ** 3, 8 * 1024 ** 3];
const GiB = 1024 ** 3;
export const STANDARD_ALLOWANCE = 8 * GiB;

/** Only for local model paths with an extended contract. Match local_memory.py. */
export function localModelBudgets(total?: number): number[] {
  const options = [...RECIPE_BUDGETS];
  if (!total || !Number.isSafeInteger(total) || total <= STANDARD_ALLOWANCE) return options;
  const limit = Math.min(1024, Math.floor(Math.min(total - 2 * GiB, total * 0.9) / GiB));
  // Add intermediate choices without making a long menu on a workstation.
  for (let size = 8; size < limit; size *= 2) {
    for (const multiple of [1.5, 2]) {
      if (size * multiple < limit) options.push(size * multiple * GiB);
    }
  }
  if (limit > 8) options.push(limit * GiB);
  return options;
}
export interface RecipeResources {
  total_memory_bytes: number;
  /** A point-in-time OS observation. Reclaimable cache can make this conservative. */
  free_memory_bytes?: number;
  recommended_working_bytes: number;
  maximum_working_bytes: number;
  recommendation_basis: "quarter-installed-memory/v1";
}
export function recipeResources(totalMemory: number, freeMemory?: number): RecipeResources {
  if (!Number.isSafeInteger(totalMemory) || totalMemory <= 0)
    throw new Error("Installed memory could not be determined.");
  const recommended = RECIPE_BUDGETS.filter((bytes) => bytes <= totalMemory / 4).at(-1)
    ?? RECIPE_BUDGETS[0];
  return { total_memory_bytes: totalMemory, recommended_working_bytes: recommended,
    ...(freeMemory !== undefined && Number.isSafeInteger(freeMemory) &&
      freeMemory >= 0 && freeMemory <= totalMemory ? { free_memory_bytes: freeMemory } : {}),
    maximum_working_bytes: RECIPE_BUDGETS.at(-1)!,
    recommendation_basis: "quarter-installed-memory/v1" };
}
export function memorySize(bytes: number): string {
  const unit = bytes >= 1024 ** 3 ? "GiB" : "MiB";
  const value = bytes / (unit === "GiB" ? 1024 ** 3 : 1024 ** 2);
  return `${value.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${unit}`;
}
