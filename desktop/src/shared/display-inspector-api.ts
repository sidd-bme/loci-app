import type { PanelOpenOptions } from "./panel-open-options";
import type { MarkerRow, Scores } from "./marker-scores";
import type { ResearchSelection, ResearchSource } from "./research-contracts";
import type { PreprocessInspectorEdit, PreprocessInspectorSnapshot } from "./preprocess-inspector-api";

export type DisplayProjection = "plane" | "max" | "mean";
export type SourceInterpretation = "auto" | "generic" | "histology" | "fluorescence" | "volume" | "medical";

export type DisplayChannel = {
  channel: number;
  low?: number;
  high?: number;
  gamma: number;
  visible: boolean;
  color: string;
  opacity?: number;
};
export type HistogramRecord = {
  component: number; label: string; units: string; dtype: string;
  sample_count: number; min: number; max: number; bin_range: [number, number];
  counts: number[]; percentile_1: number; percentile_99: number;
};
export type SourceHistogram = {
  source_id: string; source_sha256: string; sample_semantics: string;
  sample: { kind: string; level: number; t: number; z: number; c?: number; shape: [number, number];
    sample_count_per_component: number; viewport_dependent: false };
  histograms: HistogramRecord[]; display_revision: string;
};

export type DisplaySections = { channels: number[]; levels: number[] };
export type DisplayHistogram = SourceHistogram | "unavailable" | null;
export type DisplayPlane = Pick<ResearchSelection, "t" | "c" | "z">;
export type ChannelEdit =
  | { field: "range"; value: [number, number]; plane: DisplayPlane }
  | { field: "visible"; value: boolean }
  | { field: "color"; value: string }
  | { field: "low" | "high" | "window" | "level" | "gamma" | "opacity"; value: number };

export function scoreIdentity(data: Scores) {
  return { kind: "scores" as const, sourceId: data.source_id, sourceSha256: data.source_sha256,
    resultId: data.result_id, resultRevisionHash: data.revision_hash,
    channel: data.channel, modelId: data.model_id, modelSha256: data.model_sha256 };
}

export type DisplayInspectorTarget = {
  sourceId: string;
  sourceSha256: string;
  studyGeneration: number;
  documentGeneration: number;
} & ({ kind?: "preprocess" } | ReturnType<typeof scoreIdentity>);
export type DisplayInspectorBinding = DisplayInspectorTarget & { generation: number };

/** The owner keeps the previous ranges. The inspector can only undo this exact change. */
export type AutoRangeStatus = {
  serial: number;
  channel?: number;
  changed: boolean;
  sample?: { total: number; clipped: number; limited: boolean; neutral: boolean };
};

export type DisplayInspectorSnapshot = {
  kind?: never;
  source: Pick<ResearchSource, "id" | "sha256" | "name" | "source_kind"> & {
    metadata: Pick<ResearchSource["metadata"], "dimensions" | "axes" | "sample_semantics" |
      "physical_calibration" | "palette" | "channel_names" | "channel_dtypes">;
  };
  selection: ResearchSelection;
  channels: DisplayChannel[];
  projection: DisplayProjection;
  interpretation: SourceInterpretation;
  rgbMapping: [number, number, number] | null;
  viewReady: boolean;
  autoStatus?: AutoRangeStatus;
  sections?: DisplaySections;
  histogram?: DisplayHistogram;
};

export type DisplayInspectorAction =
  | { kind: "channel"; channel: number; edit: ChannelEdit }
  | { kind: "plane"; axis: "z" | "t" | "c"; value: number }
  | { kind: "projection"; value: DisplayProjection }
  | { kind: "auto"; channel?: number; plane: DisplayPlane }
  | { kind: "sections"; sections: DisplaySections; sampling: boolean }
  | { kind: "undo-auto"; serial: number }
  | { kind: "reset" }
  | { kind: "compare"; active: boolean };

export type ScoreSort = { by: keyof MarkerRow; direction: 1 | -1 };
export type ScoreInspectorSnapshot = {
  kind: "scores";
  source: Pick<ResearchSource, "id" | "sha256" | "name">;
  data: Scores;
  selected: number | null;
  busy: boolean;
  initialSort: ScoreSort;
};
export type LocateLabel = { kind: "locate-label"; label: number };
export type InspectorAction = DisplayInspectorAction | LocateLabel | { kind: "preprocess"; request: number; edit: PreprocessInspectorEdit };
export type InspectorSnapshot = DisplayInspectorSnapshot | PreprocessInspectorSnapshot | ScoreInspectorSnapshot;

export type DisplayInspectorState = {
  binding: DisplayInspectorBinding;
  sequence: number;
  rejectedSequence?: number;
  acknowledgedRequest?: number;
  dockRequested?: boolean;
  snapshot: InspectorSnapshot;
};
export type DisplayInspectorLifecycle = {
  binding: DisplayInspectorBinding;
  status: "opening" | "open" | "closed";
  reason?: "dock" | "native-close" | "unavailable" | "display-removed" | "revoked";
};

export const DISPLAY_INSPECTOR_IPC = "loci-display-inspector:";

export interface DisplayInspectorApi {
  state(): Promise<DisplayInspectorState>;
  edit(binding: DisplayInspectorBinding, action: InspectorAction): Promise<void>;
  dock(binding: DisplayInspectorBinding, interrupted?: true): Promise<void>;
  onState(listener: (state: DisplayInspectorState) => void): () => void;
}

export interface DisplayInspectorOwnerApi {
  open(target: DisplayInspectorTarget, snapshot: InspectorSnapshot, options?: PanelOpenOptions): Promise<DisplayInspectorBinding>;
  publish(binding: DisplayInspectorBinding, snapshot: InspectorSnapshot, rejected?: boolean, request?: number): Promise<void>;
  focus(binding: DisplayInspectorBinding): Promise<void>;
  dock(binding: DisplayInspectorBinding): Promise<void>;
  revoke(binding: DisplayInspectorBinding): Promise<void | "unavailable">;
  onLifecycle(listener: (value: DisplayInspectorLifecycle) => void): () => void;
  onEdit(listener: (value: { binding: DisplayInspectorBinding; action: InspectorAction }) => void): () => void;
}

export function sameDisplayTarget(a: DisplayInspectorTarget | null, b: DisplayInspectorTarget | null): boolean {
  return a !== null && b !== null && a.kind === b.kind && a.sourceId === b.sourceId && a.sourceSha256 === b.sourceSha256 &&
    a.studyGeneration === b.studyGeneration && a.documentGeneration === b.documentGeneration &&
    (a.kind !== "scores" || (b.kind === "scores" && a.resultId === b.resultId && a.resultRevisionHash === b.resultRevisionHash &&
      a.channel === b.channel && a.modelId === b.modelId && a.modelSha256 === b.modelSha256));
}

declare global {
  interface Window {
    lociDisplayInspector?: DisplayInspectorApi;
    lociDisplayInspectorOwner?: DisplayInspectorOwnerApi;
  }
}
