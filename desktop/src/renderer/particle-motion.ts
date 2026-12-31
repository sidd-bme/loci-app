import { checkTrack, digest, type TrackFrame, type TrackMeasurement, type TrackScope } from "./track-measurements";

export type MotionSettings = {
  start_frame_id: string; start_label: number; unit: string; lag_by: "seconds" | "schedule";
};
export type MotionFrame = TrackFrame & {
  shift_yx?: number[]; from_start?: number;
  step?: { from_frame: number; dt_s: number; skipped_t: number; dx: number; dy: number; distance: number } | null;
};
export type MotionLag = {
  lag: number; min_s: number; max_s: number; pairs: number; msd: number;
  gap_pairs: number; skipped_t_pairs: number; uncertain_pairs: number;
};
export type MotionView = Omit<TrackMeasurement, "frames"> & {
  schema: "loci.particle-motion/v1"; motion_sha256: string; settings: MotionSettings;
  registration: "none" | "translation"; time_declaration: string; msd_unit: string;
  lag_relative_tolerance: number; frames: MotionFrame[]; lags: MotionLag[];
};

const near = (actual: number | undefined, expected: number) => typeof actual === "number" && Number.isFinite(actual) &&
  Number.isFinite(expected) && Math.abs(actual - expected) <= Math.abs(expected) * 1e-12;

export function checkedMotion(raw: unknown, scope: TrackScope, settings: MotionSettings): MotionView {
  const view = raw as MotionView;
  const invalid = new Error("Motion differs from the saved track or lag settings. Inspect the graph and measure again.");
  checkTrack(view, scope, scope.plane.c, invalid);
  const seconds = settings.lag_by === "seconds";
  const method = (scope.record.settings?.registration as { method?: string } | undefined)?.method;
  if (view.schema !== "loci.particle-motion/v1" || !digest(view.motion_sha256) ||
      view.registration !== method || !["none", "translation"].includes(view.registration) ||
      typeof view.time_declaration !== "string" || !view.time_declaration.trim() ||
      view.time_declaration !== scope.record.settings?.time_declaration || view.msd_unit !== scope.unit + "^2" ||
      view.lag_relative_tolerance !== (seconds ? 1e-12 : 0) ||
      !view.settings || !(Object.keys(settings) as (keyof MotionSettings)[]).every(k => view.settings[k] === settings[k]) ||
      !Array.isArray(view.lags) || !view.lags.length || view.lags.length > 4096) throw invalid;

  const [sy, sx] = view.spacing_yx;
  const observed: { row: MotionFrame; x: number; y: number }[] = [];
  for (const row of view.frames) {
    if (row.status !== "observed") {
      if (row.step !== undefined || row.from_start !== undefined || row.shift_yx !== undefined) throw invalid;
      continue;
    }
    const input = scope.record.inputs![row.frame - 1];
    const registration = input.registration as { moving_to_reference_shift_index: number[] } | null;
    const shift = registration ? registration.moving_to_reference_shift_index : [0, 0];
    if (row.mask_channel !== scope.plane.c || !Array.isArray(row.shift_yx) || row.shift_yx.length !== 2 ||
        !row.shift_yx.every(Number.isFinite) || JSON.stringify(row.shift_yx) !== JSON.stringify(shift)) throw invalid;
    const y = row.centre_yx![0] + shift[0], x = row.centre_yx![1] + shift[1];
    const previous = observed.at(-1);
    observed.push({ row, x, y });
    if (!near(row.from_start, Math.hypot((x - observed[0].x) * sx, (y - observed[0].y) * sy))) throw invalid;
    if (!previous) {
      if (row.step !== null) throw invalid;
      continue;
    }
    const { step } = row;
    const dx = (x - previous.x) * sx, dy = (y - previous.y) * sy;
    if (!step || step.from_frame !== previous.row.frame || step.dt_s !== row.elapsed_s - previous.row.elapsed_s ||
        step.skipped_t !== row.t! - previous.row.t! - 1 || step.dx !== dx || step.dy !== dy ||
        !near(step.distance, Math.hypot(dx, dy))) throw invalid;
  }

  // Check the worker's aggregate without rebuilding its quadratic lag table.
  // The sum over all unordered squared distances is n times the centred sum of squares.
  const n = observed.length;
  const span = observed[n - 1].row.elapsed_s - observed[0].row.elapsed_s;
  const xs = observed.map(p => (p.x - observed[0].x) * sx);
  const ys = observed.map(p => (p.y - observed[0].y) * sy);
  function scatter(values: number[]) {
    const mean = values.reduce((a, b) => a + b, 0) / n;
    return values.reduce((total, value) => total + (value - mean) ** 2, 0);
  }
  let pairs = 0, total = 0, prior = 0;
  for (const row of view.lags) {
    if (!row || ![row.lag, row.min_s, row.max_s, row.msd].every(Number.isFinite) || row.lag <= prior ||
        row.min_s <= 0 || row.min_s > row.max_s || row.max_s > span || row.msd < 0 ||
        !Number.isSafeInteger(row.pairs) || row.pairs < 1 ||
        ![row.gap_pairs, row.skipped_t_pairs, row.uncertain_pairs].every(k => Number.isSafeInteger(k) && k >= 0 && k <= row.pairs) ||
        (seconds ? row.lag !== row.min_s || row.max_s > row.lag + row.lag * view.lag_relative_tolerance
          : !Number.isSafeInteger(row.lag) || row.lag >= view.frames.length)) throw invalid;
    prior = row.lag + row.lag * view.lag_relative_tolerance;
    pairs += row.pairs;
    total += row.msd * row.pairs;
  }
  // If the last flagged link ends at index k, exactly k earlier observations
  // cross that link on the way to the current endpoint.
  function flagTotal(key: "gap_pairs" | "skipped_t_pairs" | "uncertain_pairs", flagged: (r: MotionFrame) => boolean) {
    let last = 0, count = 0;
    observed.forEach(({ row }, i) => {
      if (flagged(row)) last = i;
      count += last;
    });
    return count === view.lags.reduce((sum, row) => sum + row[key], 0);
  }
  if (pairs !== n * (n - 1) / 2 || !near(total, n * (scatter(xs) + scatter(ys))) ||
      !flagTotal("gap_pairs", r => !!r.gap_before) || !flagTotal("skipped_t_pairs", r => !!r.step?.skipped_t) ||
      !flagTotal("uncertain_pairs", r => !!r.uncertain_link)) throw invalid;
  return view;
}
