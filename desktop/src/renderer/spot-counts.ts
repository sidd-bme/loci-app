import { SPOT_COUNT_LABEL_KINDS } from "../shared/producer-capabilities";
import type { ResearchResult, ResearchSelection } from "../shared/research-contracts";
import type { SpotPlane } from "../shared/spotiflow";
import { spotBinding, type Comparison, type SpotPairDraft } from "./spot-comparison";
import { checkedSpotiflowMethod, sameField, sameRegion, sameSpatialField, sameSpatialRegion, STACK_RESULT, type StackSurvey } from "./stack-spots";

type Binding = ReturnType<typeof spotBinding>;
export type CountDraft = { spots: Binding; labels: Binding; awaitChoice?: boolean };
export type SpotReturn = SpotPairDraft | CountDraft;
export type ObjectRow = { label: number; count: number };
export type ChannelIdentity = { index: number; name: string };
export type SpotCounts = {
  schema: "loci.stack-spot-counts/v1"; mode: "volume" | "footprint"; counts_sha256: string;
  source_id: string; source_sha256: string; image_sha256: string; series: number;
  selection: ResearchSelection; spots: Comparison["a"];
  labels: Binding & { review: string; review_sha256: string | null; selection: ResearchSelection;
    label_sha256: string; artifact_sha256: string };
  objects: ObjectRow[]; assignments: number[]; outside: number;
  cross_channel?: boolean; spots_channel?: ChannelIdentity; labels_channel?: ChannelIdentity;
};
export type ObjectOutline = {
  source_id: string; source_sha256: string; labels: Binding; label_sha256: string;
  object_id: number; z_index: number; pixels: number; anchor_xy: [number, number] | null;
  edges: [number, number, number, number][];
};

const kinds = SPOT_COUNT_LABEL_KINDS;
const hash = (value: unknown) => typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
const bound = (r: ResearchResult, b: Binding) => r.id === b?.result_id && r.revision_hash === b.revision_hash;

export function labelMode(spots: ResearchResult, labels: ResearchResult, options?: { allowCrossChannel?: boolean }) {
  const s = spots.selection, l = labels.selection, grid = labels.arrays?.labels;
  const allowCrossChannel = Boolean(options?.allowCrossChannel);
  const fieldMatch = s && l ? (allowCrossChannel ? sameSpatialField(s, l) && Number.isSafeInteger(s.c) && Number.isSafeInteger(l.c) : sameField(s, l)) : false;
  if (spots.kind !== STACK_RESULT || !s?.z_stop || !l || !fieldMatch ||
      spots.source_id !== labels.source_id || spots.source_sha256 !== labels.source_sha256 ||
      !kinds.has(labels.kind) || labels.channel_mapping?.length || labels.schema !== "loci.research-result/v1" ||
      grid?.dtype !== "uint32" || !hash(grid.sha256) || !grid.shape ||
      grid.shape.at(-1) !== s.width || grid.shape.at(-2) !== s.height) return null;
  if (l.z_stop == null && grid.shape.length === 2 && l.z >= s.z && l.z < s.z_stop) return "footprint";
  const regionMatch = allowCrossChannel ? sameSpatialRegion(s, l) : sameRegion(s, l);
  return grid.shape.length === 3 && grid.shape[0] === s.z_stop - s.z && regionMatch ? "volume" : null;
}

export function resolveCounts(draft: CountDraft, results: ResearchResult[]) {
  const spots = results.find(r => bound(r, draft.spots));
  const labels = results.find(r => bound(r, draft.labels));
  const allowCrossChannel = Boolean(spots?.selection && labels?.selection && spots.selection.c !== labels.selection.c);
  return spots && labels && labelMode(spots, labels, { allowCrossChannel }) ? { spots, labels } : null;
}

export function checkedCounts(raw: unknown, survey: StackSurvey, detection: ResearchResult,
  labels: ResearchResult, plane: SpotPlane) {
  const d = raw as SpotCounts, l = labels.selection;
  const bad = new Error("The counts do not match the saved spots and labels. Count again.");
  const crossChannel = Boolean(detection.selection && l && detection.selection.c !== l.c);
  const mode = labelMode(detection, labels, { allowCrossChannel: crossChannel });
  const channelChecks = crossChannel
    ? d?.cross_channel === true && d.spots_channel?.index === detection.selection?.c && d.labels_channel?.index === l?.c
    : !d?.cross_channel;
  if (!mode || !l || !channelChecks || d?.schema !== "loci.stack-spot-counts/v1" || d.mode !== mode ||
      plane.source_id !== d.source_id || d.source_sha256 !== plane.source_sha256 || plane.series !== d.series ||
      detection.source_id !== d.source_id || detection.source_sha256 !== d.source_sha256 ||
      d.selection?.c !== plane.c || d.selection?.t !== plane.t || !sameRegion(survey.input.selection, d.selection) ||
      !hash(d.counts_sha256) || !hash(d.labels?.label_sha256) || !hash(d.image_sha256) ||
      d.image_sha256 !== detection.arrays?.image?.sha256 || d.labels.artifact_sha256 !== labels.arrays?.labels?.sha256 ||
      !d.labels.selection || !sameRegion(l, d.labels.selection) || !Array.isArray(d.objects) ||
      d.objects.length !== labels.object_count || d.objects.length > 100000 || !Array.isArray(d.assignments) ||
      d.assignments.length !== survey.points.length || d.spots?.settings?.response_threshold !== survey.floor ||
      !Array.isArray(d.spots.points) || d.spots.points.length !== survey.points.length) throw bad;
  for (const [r, b] of [[detection, d.spots], [labels, d.labels]] as const) {
    if (!bound(r, b) || b.review !== (r.review?.disposition ?? "pending") ||
        (!hash(b.review_sha256) && !(b.review === "pending" && b.review_sha256 === null))) throw bad;
  }
  if ("model_id" in d.spots.settings) checkedSpotiflowMethod(d.spots.settings, detection);
  else if (detection.spotiflow3d) throw bad;
  const tally = new Map<number, number>();
  for (const [i, point] of survey.points.entries()) {
    const p = d.spots.points[i], id = d.assignments[i];
    if (p?.label !== point.label || p.x_px !== point.x_px || p.y_px !== point.y_px || p.z_index !== point.z_index ||
        p.x !== point.x || p.y !== point.y || p.z !== point.z || p.probability !== point.probability ||
        p.raw !== point.raw || p.response !== point.response || !Number.isSafeInteger(id) || id < 0 || id > 0xffffffff) throw bad;
    tally.set(id, (tally.get(id) ?? 0) + 1);
  }
  if (d.outside !== (tally.get(0) ?? 0)) throw bad;
  tally.delete(0);
  let previous = 0;
  for (const row of d.objects) {
    if (!row || !Number.isSafeInteger(row.label) || row.label <= previous || row.label > 0xffffffff ||
        row.count !== (tally.get(row.label) ?? 0)) throw bad;
    tally.delete(row.label);
    previous = row.label;
  }
  if (tally.size) throw bad;
  return d;
}

export function checkedOutline(raw: unknown, counts: SpotCounts, id: number, z: number | null) {
  const layer = raw as ObjectOutline, s = counts.labels.selection;
  const inRange = (n: number, a: number, b: number) => Number.isSafeInteger(n) && n >= a && n <= b;
  const bad = new Error("The outline does not match the counted object.");
  if (layer?.source_id !== counts.source_id || layer.source_sha256 !== counts.source_sha256 ||
      layer.labels?.result_id !== counts.labels.result_id || layer.labels.revision_hash !== counts.labels.revision_hash ||
      layer.label_sha256 !== counts.labels.label_sha256 || layer.object_id !== id ||
      (z !== null && z !== layer.z_index) || !inRange(layer.z_index, s.z, s.z_stop == null ? s.z : s.z_stop - 1) ||
      !inRange(layer.pixels, 0, s.width * s.height) || !Array.isArray(layer.edges) || layer.edges.length > 32768 ||
      (layer.pixels === 0) !== (layer.edges.length === 0) || (layer.pixels === 0 ? z === null || layer.anchor_xy !== null :
        !Array.isArray(layer.anchor_xy) || layer.anchor_xy.length !== 2 ||
        !inRange(layer.anchor_xy[0], s.x, s.x+s.width-1) || !inRange(layer.anchor_xy[1], s.y, s.y+s.height-1))) throw bad;
  for (const edge of layer.edges) {
    if (!Array.isArray(edge) || edge.length !== 4) throw bad;
    const [x, y, u, v] = edge;
    if (!inRange(x,s.x,s.x+s.width) || !inRange(u,x,s.x+s.width) ||
        !inRange(y,s.y,s.y+s.height) || !inRange(v,y,s.y+s.height) || (u === x) === (v === y)) throw bad;
  }
  return layer;
}
