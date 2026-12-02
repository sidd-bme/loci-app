import { resolveObservationNavigationTarget, type ObservationPlotRepresentative, type ObservationPlotResponse } from "../shared/observation-contracts";
import type { ResearchDesktopApi, ResearchSelection, ResearchSnapshot } from "../shared/research-contracts";
import { matchesSourceCropGeometry, sameGeometry } from "./result-plane-overlay";

const EDGE = 64;
const scopeKeys = ["x", "y", "width", "height", "level", "t", "c", "z", "z_stop"] as const;

export async function readGalleryCrop(api: ResearchDesktopApi, snapshot: ResearchSnapshot,
  plot: ObservationPlotResponse, point: ObservationPlotRepresentative, current: () => boolean) {
  const { source, result, binding, channelIndex, feature } = resolveObservationNavigationTarget(
    snapshot, plot, { ...point, status: "value" },
  );
  const scope = binding.selection;
  const level = source.metadata.levels?.find(item => item.index === scope?.level);
  const labels = result.arrays?.labels?.shape;
  if (!scope || !result.selection || scopeKeys.some(k => scope[k] !== result.selection?.[k]) ||
      !level || feature.channel_index === null || (level.dimensions.s ?? 1) !== 1 ||
      scope.z_stop !== undefined || labels?.length !== 2 || labels[0] !== scope.height || labels[1] !== scope.width ||
      !binding.geometry || !result.geometry || !sameGeometry(binding.geometry, result.geometry) ||
      !matchesSourceCropGeometry(source, level, scope, binding.geometry) ||
      scope.x < 0 || scope.y < 0 || scope.x + scope.width > level.dimensions.x || scope.y + scope.height > level.dimensions.y)
    throw new Error("Requires a scalar channel on a verified 2D source grid.");

  const identity = { result_id: point.result_id, revision_hash: point.revision_hash, label: point.label };
  const located = await api.execute(binding.result_schema === "loci.research-result/v2" ? "large_result_locate" : "population_locate", identity).catch(() => {
    throw new Error("The saved label could not be located on its verified source.");
  }) as typeof identity & { point_index: number[] };
  if (!current()) throw new Error("Gallery closed.");
  const yx = located?.point_index;
  if (located?.result_id !== identity.result_id || located.revision_hash !== identity.revision_hash ||
      located.label !== identity.label || !Array.isArray(yx) || yx.length !== 2 ||
      yx.some((v, i) => !Number.isSafeInteger(v) || v < 0 || v >= labels[i]))
    throw new Error("Object location disagrees with its saved label grid.");

  const [y, x] = yx;
  const width = Math.min(EDGE, scope.width), height = Math.min(EDGE, scope.height);
  const left = Math.max(0, Math.min(scope.width - width, x - Math.floor(width / 2)));
  const top = Math.max(0, Math.min(scope.height - height, y - Math.floor(height / 2)));
  const selection: ResearchSelection = { x: scope.x + left, y: scope.y + top, width, height,
    level: scope.level, t: scope.t, z: scope.z, c: channelIndex };
  const view = await api.execute("view", { source_id: source.id, selection, channels: [{ channel: channelIndex }] },
    { viewer_lane: "cell-gallery" }).catch(() => { throw new Error("The raw source plane could not be read."); }) as {
      selection?: ResearchSelection; source_sha256?: string; image?: string; projection?: string | null;
      display?: { channel: number; basis: string; low: number; high: number; gamma: number; visible: boolean; color: string }[];
    };
  const display = view?.display?.[0];
  if (view?.source_sha256 !== binding.source_sha256 || view.projection !== null ||
      scopeKeys.some(k => view.selection?.[k] !== selection[k]) || view.display?.length !== 1 ||
      !display || display.channel !== channelIndex || display.basis !== "display-only; analysis values unchanged" ||
      !Number.isFinite(display.low) || !Number.isFinite(display.high) || display.low > display.high ||
      display.gamma !== 1 || !display.visible || display.color !== "#ffffff" ||
      typeof view.image !== "string" || view.image.length > 20000 || !/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/u.test(view.image))
    throw new Error("Source crop identity or display range could not be verified.");
  const header = atob(view.image.slice(22, 54));
  const bytes = Uint8Array.from(header, c => c.charCodeAt(0));
  const fields = new DataView(bytes.buffer);
  if (header.length !== 24 || fields.getUint32(0) !== 0x89504e47 || fields.getUint32(4) !== 0x0d0a1a0a ||
      fields.getUint32(12) !== 0x49484452 || fields.getUint32(16) !== width || fields.getUint32(20) !== height)
    throw new Error("Source crop dimensions disagree with the requested grid.");
  return { image: view.image, selection, u: x - left, v: y - top, low: display.low, high: display.high };
}
