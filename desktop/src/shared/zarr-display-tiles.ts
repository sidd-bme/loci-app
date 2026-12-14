import type { DisplayChannel } from "./display-inspector-api";
import type { ResearchSelection } from "./research-contracts";

export const TILE_GROUP_LIMIT = 8;
export type ZarrTileGroup = {
  source_id: string;
  source_sha256: string;
  selections: ResearchSelection[];
  channels: DisplayChannel[];
};
const coordinates = ["x", "y", "width", "height", "level", "t", "z", "c"] as const;
const plane = ["level", "t", "z", "c"] as const;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function checkZarrGroup(group: unknown): asserts group is ZarrTileGroup {
  const fail = () => new Error("Choose at most eight distinct display tiles from one OME-Zarr plane.");
  if (!record(group) || Object.keys(group).length !== 4 ||
      typeof group.source_id !== "string" || !/^[0-9a-f]{32}$/u.test(group.source_id) ||
      typeof group.source_sha256 !== "string" || !/^[0-9a-f]{64}$/u.test(group.source_sha256) ||
      !Array.isArray(group.channels) || group.channels.length < 1 || group.channels.length > 16 ||
      !Array.isArray(group.selections) || !group.selections.length || group.selections.length > TILE_GROUP_LIMIT) throw fail();
  const selections = group.selections;
  for (const tile of selections) {
    if (!record(tile) || Object.keys(tile).length !== coordinates.length ||
        coordinates.some(k => typeof tile[k] !== "number" || !Number.isSafeInteger(tile[k]) || tile[k] < 0) ||
        plane.some(k => tile[k] !== selections[0][k]) ||
        (tile.width as number) < 1 || (tile.height as number) < 1 ||
        (tile.width as number) > 512 || (tile.height as number) > 512) throw fail();
  }
  // Source bounds, overlap, display mapping and registered image identity are
  // verified again by the engine before entering the inventory transaction.
}

export function checkedTileImages(payload: unknown, group: ZarrTileGroup): string[] {
  const fail = () => new Error("The displayed tiles do not match the requested source and coordinates.");
  if (!record(payload) || !Array.isArray(payload.tiles) || payload.tiles.length !== group.selections.length) throw fail();
  return group.selections.map((expected, i) => {
    const tile = (payload.tiles as unknown[])[i];
    if (!record(tile) || tile.source_sha256 !== group.source_sha256 || tile.projection !== null ||
        typeof tile.image !== "string" || tile.image.length > 2 * 1024 * 1024 ||
        !tile.image.startsWith("data:image/png;base64,")) throw fail();
    const selection = tile.selection;
    if (!record(selection) || Object.keys(selection).length !== coordinates.length ||
        coordinates.some(key => selection[key] !== expected[key])) throw fail();
    return tile.image;
  });
}
