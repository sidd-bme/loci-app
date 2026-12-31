import { expect, it, vi } from "vitest";
import { MODEL_LIBRARY_ENTRIES } from "../../shared/model-library";
import { modelSelection } from "../../shared/model-selection";
import { findDestinations } from "../workbench-discovery";
import { BUNDLED_MODEL_ZOO_EXAMPLES } from "./examples";
import { filterModelZooEntries } from "./search";

const selections = MODEL_LIBRARY_ENTRIES.flatMap(entry => {
  const { variants } = modelSelection(entry);
  const choices = variants.length ? variants : [{ id: entry.id, name: entry.title }];
  return choices.map(({ id, name }) => ({ id, name, entry }));
});

it("opens every selectable ID and display name first in workbench search", () => {
  const onModel = vi.fn();
  const first = (query: string) => findDestinations(query, () => null, () => {}, { onModel })[0];
  for (const { id, name } of selections) {
    for (const query of [id, name]) {
      onModel.mockClear();
      const match = first(query);
      expect(match?.id, query).toBe(id);
      match.open();
      expect(onModel, query).toHaveBeenCalledExactlyOnceWith(id);
    }
  }
  expect(first("  CELLPOSE-SAM  ").id).toBe("cellpose-sam");
  expect(first("scratch").id).toBe("Wound");
  expect(first("Scratch U-Net").id).toBe("scratch-unet-v3-seed42");
});

it("ranks exact profile and checkpoint names ahead of descriptive matches in the Zoo", () => {
  for (const { id, name, entry } of selections) {
    for (const query of [id, name]) {
      const matches = filterModelZooEntries(MODEL_LIBRARY_ENTRIES, "all", query, BUNDLED_MODEL_ZOO_EXAMPLES);
      expect.soft(matches[0]?.id, query).toBe(entry.id);
    }
  }
  const matches = filterModelZooEntries(MODEL_LIBRARY_ENTRIES, "local", "  LIVE   cells ");
  expect(matches[0].id).toBe("spotiflow-fluo-live");
  expect(matches.length).toBeGreaterThan(1);
});

it("keeps catalog order without a query and honors execution and task filters even for exact matches", () => {
  expect(filterModelZooEntries(MODEL_LIBRARY_ENTRIES, "all", "  ")).toEqual(MODEL_LIBRARY_ENTRIES);
  const local = filterModelZooEntries(MODEL_LIBRARY_ENTRIES, "local", "n2v2-sem").map(e => e.id);
  expect(local).toContain("n2v2-sem-torch");
  expect(local).not.toContain("n2v2-sem");
  expect(filterModelZooEntries(MODEL_LIBRARY_ENTRIES, "all", "General", undefined, "segment")
    .map(e => e.id)).not.toContain("spotiflow-fluo-live");
});
