import { MODEL_LIBRARY_ENTRIES } from "../../shared/model-library";
import { modelSelection } from "../../shared/model-selection";

const titles = new Map<string, string>();
for (const entry of MODEL_LIBRARY_ENTRIES) {
  titles.set(entry.id, entry.title);
  for (const variant of modelSelection(entry).variants) titles.set(variant.id, variant.name);
}

/** Never use a free text job parameter as the model title. */
export function zooTitle(id: unknown): string | undefined {
  return typeof id === "string" ? titles.get(id) : undefined;
}
