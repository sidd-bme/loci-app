import path from "node:path";
import { assertResearchRequestBound } from "./research-request-limits";
import {
  checkedStatisticsFigureRequest, checkedFigurePublication, FIGURE_BINDINGS,
  type StatisticsFigureExportRequest, type StatisticsFigureExportReceipt,
} from "../shared/statistics-figure-contracts";
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  return JSON.stringify(value);
}
export function assertStatisticsFigurePopulation(value: unknown, request: StatisticsFigureExportRequest): void {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("The engine did not verify the statistics population.");
  const population = value as Record<string, unknown>;
  if (population.schema !== "loci.population/v1" || FIGURE_BINDINGS.some((key) => population[key] !== request[key]) || canonical(population.query) !== canonical(request.query))
    throw new Error("The statistics source, result, query or membership changed. Refresh the statistics before exporting.");
}
export function checkedStatisticsFigureReceipt(value: unknown, request: StatisticsFigureExportRequest, destination: string): StatisticsFigureExportReceipt {
  return checkedFigurePublication(value, request, path.basename(destination));
}
export async function exportStatisticsFigureBundle(options: {
  request: unknown; applicationVersion: string;
  verifyPopulation: (request: StatisticsFigureExportRequest) => Promise<unknown>;
  pickDestination: () => Promise<string | null>;
  publish: (request: StatisticsFigureExportRequest, destination: string, applicationVersion: string) => Promise<unknown>;
}): Promise<StatisticsFigureExportReceipt | null> {
  if (options.request !== null && typeof options.request === "object") assertResearchRequestBound("export-statistics-figure", options.request);
  const request = checkedStatisticsFigureRequest(options.request);
  assertStatisticsFigurePopulation(await options.verifyPopulation(request), request);
  const destination = await options.pickDestination();
  if (destination === null) return null;
  if (!path.isAbsolute(destination) || /[\u0000-\u001f\u007f]/u.test(path.basename(destination)) || !destination.toLowerCase().endsWith(".loci-figure")) throw new Error("Choose a statistics figure bundle destination.");
  assertStatisticsFigurePopulation(await options.verifyPopulation(request), request);
  return checkedStatisticsFigureReceipt(await options.publish(request, destination, options.applicationVersion), request, destination);
}
