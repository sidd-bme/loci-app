import { checkTrack, digest, trackScope, type TrackMeasurement, type TrackFrame, type TrackScope } from "./track-measurements";

export type RadialSettings = {
  start_frame_id: string; start_label: number; channel: number; width: number; rings: number; unit: string;
};
export type Ring = { count: number; clipped: boolean; mean: number | null };
export type RadialFrame = TrackFrame & { rings: Ring[] | null };
export type RadialProfile = Omit<TrackMeasurement, "frames"> & {
  schema: "loci.radial-profile/v1"; settings: RadialSettings; edges: number[];
  signal_unit: "source-intensity"; frames: RadialFrame[]; profile_sha256: string;
};
export type RadialScope = TrackScope;

export function radialScope(...args: Parameters<typeof trackScope>) {
  const scope = trackScope(...args);
  if (typeof scope !== "string" && scope.plane.c > 255) return "Choose original label results within the first 256 channels.";
  return scope;
}

export function checkedProfile(raw: unknown, scope: RadialScope, settings: RadialSettings): RadialProfile {
  const { plane } = scope;
  const view = raw as RadialProfile;
  const invalid = new Error("The profile differs from this track or its settings. Inspect the graph and measure again.");
  checkTrack(view, scope, settings.channel, invalid);
  if (view.schema !== "loci.radial-profile/v1" || !digest(view.profile_sha256) ||
      view.signal_unit !== "source-intensity" ||
      !view.settings || !(Object.keys(settings) as (keyof RadialSettings)[]).every(k => settings[k] === view.settings[k]) ||
      !Array.isArray(view.edges) || view.edges.length !== settings.rings + 1 ||
      !view.edges.every((d,i) => d === i * settings.width)) throw invalid;
  const [sy, sx] = view.spacing_yx;
  for (const row of view.frames) {
    if (row.status !== "observed") {
      if (row.rings !== null) throw invalid;
      continue;
    }
    if (!Array.isArray(row.rings) || row.rings.length !== settings.rings) throw invalid;
    const [y, x] = row.centre_yx!;
    const clearance = Math.min((x + .5)*sx, (plane.width - .5 - x)*sx, (y + .5)*sy, (plane.height - .5 - y)*sy);
    let remaining = plane.width * plane.height;
    for (const [j, ring] of row.rings.entries()) {
      if (!ring || !Number.isSafeInteger(ring.count) || ring.count < 0 || ring.count > remaining ||
          ring.clipped !== (view.edges[j + 1] > clearance) ||
          (ring.count ? !Number.isFinite(ring.mean) || Math.abs(ring.mean!) > 1e30 : ring.mean !== null)) throw invalid;
      remaining -= ring.count;
    }
  }
  return view;
}
