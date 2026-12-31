import type { Assay, AssayResult } from "./plate-assay";
/** The data window can select evidence. It cannot supply file locations or worker methods. */
export const traceRoles = ["amplification", "melting"] as const;
export type TraceRole = typeof traceRoles[number];
export type InstrumentRole = "summary" | "spectra" | "plate" | "rdml" | TraceRole;
export type RunMembers = Partial<Record<InstrumentRole, { sha256: string; bytes: number; encoding: string }>>;
export type RunKey = { sha256: string; revision: number };
export const groupIds = ["1", "2"] as const;
export type GroupId = typeof groupIds[number];
export const differenceLabel = (reference: GroupId) => reference === "2" ? "Group 1 − Group 2" : "Group 2 − Group 1";
export type WellGroup = { wells: number[]; omit: number[] };
export type WellGroups = Partial<Record<GroupId, WellGroup>>;
export type WellSummary = {
  numeric: number; missing: number; overflow: number; mean: number | null; sample_sd: number | null;
};
export type GroupSeries = { all: WellSummary[]; kept?: WellSummary[] };

export type SignalSettings =
  | { wavelength_nm: number }
  | { excitation_nm: number; emission_nm: number; gain: number; direction: "TOP" };
export const signalLabel = (settings: SignalSettings) => "gain" in settings
  ? `Gain ${settings.gain}, Ex ${settings.excitation_nm} nm, Em ${settings.emission_nm} nm`
  : `Absorbance ${settings.wavelength_nm} nm`;

export type InstrumentView = {
  assay?: Assay;
  trace?: TraceRole;
  signal?: number; // One-based block number in source order, independent of well and time.
  interval?: [number, number]; // Inclusive recorded rounds, independent of trace zoom.
  groups?: WellGroups;
  reference_group?: GroupId;
  reading: number;
  compare: number | null;
  cursor: number | null;
  window: [number, number] | null;
};
export const address = (index: number, columns: number) =>
  String.fromCharCode(65 + Math.floor(index / columns)) + (index % columns + 1);

export function selectedWells(count: number, view: Pick<InstrumentView, "reading" | "compare">) {
  const columns = count === 384 ? 24 : 12;
  return [view.reading, view.compare].flatMap(i => i === null ? [] : [address(i, columns)]).join(" and ");
}

type SelectionSignal = { signal?: number; settings?: SignalSettings };
export type InstrumentSelection = SelectionSignal & (
  | Pick<InstrumentView, "reading" | "compare"> & { plate_size: number | null; trace?: TraceRole }
  | { reference_group: GroupId; round: number | null; wells: number; omitted: number; trace?: never }
  | Pick<Assay, "signal" | "unit" | "weighting" | "background"> & {
    assay: true; wells: number; omitted: number; trace?: never;
  }
);

export function selectionLabel(scope?: InstrumentSelection) {
  if (!scope) return "Saved instrument view";
  if ("assay" in scope) {
    const settings = scope.settings ? ` (${signalLabel(scope.settings)})` : "";
    const count = `${scope.wells} assigned well${scope.wells === 1 ? "" : "s"}`;
    const background = scope.background === "mean" ? "blank mean subtracted" : "no subtraction";
    return `Plate assay, signal ${scope.signal}${settings}, ${count} (${scope.omitted} omitted). `
      + `${scope.unit}, ${background}, equal weight per ${scope.weighting}`;
  }
  if ("reference_group" in scope) {
    const time = scope.round === null ? "endpoint" : "round " + scope.round;
    const signal = scope.signal && scope.settings ? `, signal ${scope.signal} (${signalLabel(scope.settings)})` : "";
    const omitted = scope.omitted ? ` (${scope.omitted} omitted)` : "";
    return `${differenceLabel(scope.reference_group)}, ${time}${signal}, ${scope.wells} wells${omitted}`;
  }
  if (scope.plate_size) {
    const wells = selectedWells(scope.plate_size, scope);
    return scope.signal && scope.settings ? `${wells}, signal ${scope.signal} (${signalLabel(scope.settings)})` : wells;
  }
  const { reading, compare } = scope;
  const numbers = compare === null ? String(reading + 1) : `${reading + 1} and ${compare + 1}`;
  if (scope.trace) return `Reaction${compare === null ? "" : "s"} ${numbers}, ${scope.trace} only`;
  return (compare === null ? "Reading " : "Readings ") + numbers;
}

export type InstrumentPin = RunKey & { view_sha256: string; scope?: "plate-groups" | "plate-assay" };
export type InstrumentAccess = { name: string; expires_at: string; policy_sha256: string };
type Source = {
  sha256: string;
  reader: string;
  members: RunMembers;
  file_labels: Partial<Record<InstrumentRole, string>>;
  view: InstrumentView;
  view_sha256: string;
};
export type SavedRun = Source & { signals?: SignalSettings[]; revision: number; count: number; linked: boolean };
export type RunCatalog = {
  project: { project_id: string; title: string; saved: boolean } | null;
  runs: SavedRun[];
};
export type TraceCall = { raw_call: string; state: "reported" | "missing" | "failed" | "unavailable" };
export type Reaction = TraceCall & {
  row: number | null; sample_type: string; target: string; target_type: "toi" | "ref"; dye: string;
  react_id?: number; data_index?: number; excluded?: boolean;
  rdes?: TraceCall & { row: number; agreement: "same" | "different" | "both_missing" | "rdml_only" | "rdes_only" };
};
export type RdesRun = {
  axes: Partial<Record<TraceRole, number>>; raw_axis: string[]; pairing: string | null;
  rdml?: { rows: number; columns: number; xml_sha256: string; comparison: TraceRole | null };
};
export type Reading = {
  reaction?: Reaction;
  well_id?: string | null;
  endpoint?: PlateCell;
  reported_overview: Record<string, string | null> | null;
  sample: string; timestamp: string; summary_row: number | null; spectrum_row: number | null; length: number;
};
export type Ratio = {
  label: string; value: number | null;
  state: "calculated" | "absent-wavelength" | "missing" | "zero-denominator" | "negative-denominator" | "out-of-range";
  rows: (number | null)[];
};
export type Reported = {
  role: InstrumentRole; row: number; column: number | null; name: string; value: string | null;
};
export type PlateCell = {
  raw: string; row: number; column: number; value: number | null;
  time_ms?: number;
  state: "value" | "missing" | "overflow";
};
export type PlateValue = number | null | "overflow";
type SignalCell = PlateCell & { well: string };
export type PlateSignal = {
  settings: SignalSettings; current: SignalCell; comparison: SignalCell | null; overflow: number; missing: number;
};
export type PlateInterval = {
  well: string; start_s: number; end_s: number; rounds: number;
  missing: number; overflow: number; start_reading: string; end_reading: string;
  change: number | null; area_signal_s: number | null; time_mean: number | null;
  start_line: number; end_line: number; source_column: number;
};
export type CompleteIntervalSuggestion = {
  status: "already-complete" | "suggested" | "no-valid-interval";
  scope?: string;
  well_indices: number[];
  wells: string[];
  well_count: number;
  original_bounds: [number, number];
  original_start_s: number;
  original_end_s: number;
  original_rounds: number;
  suggested_interval: [number, number] | null;
  suggested_start_s: number | null;
  suggested_end_s: number | null;
  retained_rounds: number;
  retained_duration_s: number | null;
  truncated_rounds: number;
  first_incomplete_frame: number | null;
  first_incomplete_s: number | null;
  trigger_wells: { well: string; index: number; state: "missing" | "overflow" }[];
  excluded_incomplete_wells: {
    well: string; index: number; overflow: number; missing: number;
    first_frame: number; first_s: number; first_state: "missing" | "overflow";
  }[];
  caveat: string;
};
export type InstrumentPlate = {
  assay?: AssayResult;
  interval?: PlateInterval[];
  complete_interval_suggestion?: CompleteIntervalSuggestion;
  signals?: PlateSignal[];
  groups?: Partial<Record<GroupId, GroupSeries>>;
  difference?: { all: (number | null)[]; kept?: (number | null)[] };
  rows: number; columns: number;
  signal: "Absorbance" | "Fluorescence" | "Luminescence";
  unit: string | null;
  settings: {
    software: string; flashes?: number; settle_ms?: number; integration_us?: number; lag_us?: number;
    excitation_bandwidth_nm?: number; emission_bandwidth_nm?: number; z_position_um?: number;
    gain?: number; direction?: string; wavelength_nm?: number; excitation_nm?: number; emission_nm?: number;
    declared_reads?: number; declared_interval_seconds?: number; actual_interval_seconds?: number | null;
    temperatures?: (number | null)[]; temperature_header_damaged?: boolean;
    declared_rows?: number; declared_columns?: number;
  };
  orientation_warning: boolean; warnings: string[];
  times: number[]; limits: [number, number] | null; grid: PlateValue[][] | null;
};
export type ReadingDetail = Reading & {
  cells?: PlateCell[];
  raw_values?: string[];
  basis: string | null;
  calibration: [string, string, number][];
  points: [number, number | null, number][];
  reported: Reported[];
  calculated: Ratio[];
};
export type InstrumentPage = Source & {
  // One entry per selected point. Null index means absent, null value means a gap.
  trace_difference?: [comparisonIndex: number | null, selectedMinusComparison: string | null][];
  plate?: InstrumentPlate;
  rdes?: RdesRun;
  readings: Reading[] | null;
  current: ReadingDetail;
  comparison: ReadingDetail | null;
};

export type DataIntent = "open" | "save" | "dropped" | RunKey;
export type InstrumentSession = RunCatalog & { binding: string; initial?: DataIntent };
export type ComparisonReceipt = {
  action: "export" | "verify"; sha256: string; revision: number; current_revision?: number;
  view: InstrumentView; view_sha256: string; archive_sha256: string; figure_omitted: string | null;
};
export type InstrumentApi = {
  session(): Promise<InstrumentSession>;
  choose(binding: string): Promise<InstrumentPage | null>;
  drop(binding: string, files: File[]): Promise<InstrumentPage>;
  read(binding: string, key: RunKey, selection: InstrumentView | null): Promise<InstrumentPage>;
  keep(binding: string, key: RunKey, selection: InstrumentView): Promise<InstrumentSession>;
  exportView(binding: string, key: RunKey, savedView: string): Promise<ComparisonReceipt | null>;
  grant(binding: string, key: RunKey, savedView: string): Promise<InstrumentAccess | null>;
  verifyView(binding: string, key: RunKey): Promise<ComparisonReceipt | null>;
  relink(binding: string, key: RunKey): Promise<InstrumentSession | null>;
  saveStudyAs(binding: string): Promise<void>;
  findAssayImages?(binding: string, key: RunKey, savedView: string, index: number): Promise<void>;
  showStudy(): Promise<void>;
  onCopy(listener: () => void): () => void;
  onCommand(listener: (action: DataIntent) => void): () => void;
};

declare global {
  interface Window {
    lociInstrument?: InstrumentApi;
  }
}
