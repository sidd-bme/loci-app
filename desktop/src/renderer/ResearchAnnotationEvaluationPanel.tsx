import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowLeft, ArrowUpRight, ChevronLeft, ChevronRight, Crosshair, Layers, Snowflake } from "lucide-react";
import type { ResearchDesktopApi, ResearchJob, ResearchResult, ResearchSnapshot, ResearchSource } from "../shared/research-contracts";
import { sanitizeRendererError } from "./ContextHelp";
import { AgreementMaskPair, type MaskPair, type Match, validMaskPair } from "./AgreementMaskPair";
import {
  channelTag, channelOptionsValid, ChannelChoice, MeasureValue, metricFor, needsSignal, PairedReadout,
  rankParams, RankControls, rankingMessage, validMeasurements,
  type ChannelBadge, type PairedMeasurements, type Ranking, type RankBy,
} from "./AgreementRanking";
import { ScientificNumber } from "./ScientificNumber";
import { COMPARE_MASK_PARENT_KINDS } from "../shared/producer-capabilities";
import { maskChoiceTitle, resultTitle } from "./result-title";
import "./ResearchAnnotationEvaluationPanel.css";

type Binding = { result_id: string; revision_hash: string };
type Semantics = "instances" | "foreground-region";
type Metric = number | null;
type Score = { iou_threshold: number; true_positive: number; false_positive: number; false_negative: number;
  precision: Metric; recall: Metric; f1: Metric; mean_matched_iou: Metric; undefined_reasons: Record<string, string>;
  matches_count: number; changed_matches_count: number; unmatched_reference_count: number; unmatched_prediction_count: number };
type AgreementInput = Binding & { labels_sha256: string; channel?: ChannelBadge };
type Agreement = { schema: string; semantics: Semantics; reference_declaration: string;
  cross_channel?: boolean; alignment_note?: string;
  inputs: { prediction: AgreementInput; reference: AgreementInput };
  metrics: { schema: string; semantics: Semantics; region: { reference_pixels: number; prediction_pixels: number; intersection_pixels: number; union_pixels: number;
    iou: Metric; dice: Metric; undefined_reasons: Record<string, string> };
    instances: null | { reference_count: number; prediction_count: number; count_error_signed: number; count_error_absolute: number;
      count_error_relative: Metric; undefined_reasons: Record<string, string>; split_reference_any_overlap: number; merge_prediction_any_overlap: number; scores: Score[] } } };
type ReferenceRecord = { schema: string; semantics: Semantics; source_annotations_revision: number; coverage_declaration: string; labels_sha256: string; snapshot_sha256: string };
type AnnotatedResult = ResearchResult & { annotation_evaluation?: unknown; annotation_reference?: unknown };
type Inspect = (resultId: string, revisionHash: string) => void;

export type AgreementDifferenceRole = "prediction" | "reference";
export type AgreementDifferenceTable = "unmatched_prediction" | "unmatched_reference" | "matches" | "changed_matches";
export type AgreementLocateRequest = {
  agreementId: string;
  agreementRevisionHash: string;
  table: AgreementDifferenceTable;
  thresholdIndex: number;
  iouThreshold: number;
  index: number;
  total: number;
  role: AgreementDifferenceRole;
  label: number;
  pairedRole?: AgreementDifferenceRole;
  pairedLabel?: number;
  iou?: number;
  match?: MatchWithMeasurements;
  ranking?: Ranking;
};
export type AgreementDifferenceTarget = AgreementLocateRequest & {
  pair?: MaskPair;
  targetResultId: string;
  targetRevisionHash: string;
  targetLabelsSha256: string;
  pointIndex: [number, number];
  centroidIndex: [number, number];
  bboxStart: [number, number];
  bboxStopExclusive: [number, number];
  pixelCount: number;
  sourcePointXy: [number, number];
  sourceCentroidXy: [number, number];
  worldPointXyz: number[];
  distanceUnit: string;
};
export type AgreementLocateResponse = {
  result_id: string;
  revision_hash: string;
  table: "locate";
  pair?: MaskPair;
  role: AgreementDifferenceRole;
  target: Binding & { labels_sha256: string };
  label: number;
  point_index: [number, number];
  centroid_index: [number, number];
  bbox_start: [number, number];
  bbox_stop_exclusive: [number, number];
  pixel_count: number;
  source_point_xy: [number, number];
  source_centroid_xy: [number, number];
  world_point_xyz: number[];
  distance_unit: string;
  selection: Record<string, unknown>;
  geometry: Record<string, unknown>;
};

const PARENTS = COMPARE_MASK_PARENT_KINDS;
const PREDICTION_KINDS = new Set([
  "segmentation", "cell-segmentation", "adaptive-segmentation", "cellpose-segmentation",
  "model-segmentation", "tissue-model-regions", "controlled-method",
  "stardist-nuclei-2d", "instanseg-nuclei-2d", "instanseg-cells-2d",
  "microsam-box-2d", "livecell-cells-2d", "remeasured-labels",
]);
const PAGE_SIZE = 50;
const isId = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{32}$/u.test(v);
const isSha = (v: unknown): v is string => typeof v === "string" && /^[a-f0-9]{64}$/u.test(v);
const count = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;
const binding = (v: Binding | undefined): v is Binding => Boolean(v && isId(v.result_id) && isSha(v.revision_hash));
const key = (r: ResearchResult) => `${r.id}:${r.revision_hash}`;
const failure = (e: unknown) => sanitizeRendererError(e instanceof Error ? e.message : "Annotation agreement failed. Reload the saved inputs before retrying.");
const reason = (text: string) => text.replaceAll("-", " ").replaceAll("_", " ");
const displayUnit = (unit: string) => unit === "um" ? "µm" : unit;
const same = (a: unknown, b: unknown): boolean => {
  if (a === b) return true;
  if (typeof a !== "object" || !a || typeof b !== "object" || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const left = Object.entries(a), right = Object.entries(b);
  return left.length === right.length && left.every(([k, v]) => Object.hasOwn(b, k) && same(v, (b as Record<string, unknown>)[k]));
};
function ratio(value: unknown, reasons: Record<string, string> | undefined, name: string): boolean {
  return value === null ? typeof reasons?.[name] === "string" && reasons[name].length > 0
    : typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1 && reasons?.[name] === undefined;
}
function checkedAgreement(value: unknown, result: ResearchResult): Agreement {
  const r = value as Agreement | undefined, m = r?.metrics, region = m?.region, instances = m?.instances;
  if (result.kind !== "annotation-agreement" || !isId(result.id) || !isSha(result.revision_hash) || !isId(result.source_id) || !isSha(result.source_sha256) ||
      result.geometry?.axes !== "YX" || result.selection?.level !== 0 ||
      r?.schema !== "loci.annotation-agreement/v1" || !["instances", "foreground-region"].includes(r.semantics) ||
      typeof r.reference_declaration !== "string" || !r.reference_declaration.trim() ||
      !binding(r.inputs?.prediction) || !binding(r.inputs?.reference) || !isSha(r.inputs.prediction.labels_sha256) || !isSha(r.inputs.reference.labels_sha256) ||
      r.inputs.prediction.result_id !== result.parent_id || r.inputs.prediction.labels_sha256 !== result.arrays?.labels?.sha256 ||
      r.inputs.reference.labels_sha256 !== result.arrays?.reference_labels?.sha256 || m?.schema !== "loci.annotation-agreement-kernel/v1" || m.semantics !== r.semantics ||
      !region || ![region.reference_pixels, region.prediction_pixels, region.intersection_pixels, region.union_pixels].every(count) ||
      region.intersection_pixels > Math.min(region.reference_pixels, region.prediction_pixels) ||
      region.union_pixels !== region.reference_pixels + region.prediction_pixels - region.intersection_pixels ||
      !ratio(region.iou, region.undefined_reasons, "iou") || !ratio(region.dice, region.undefined_reasons, "dice") ||
      region.iou !== (region.union_pixels ? region.intersection_pixels / region.union_pixels : null) ||
      region.dice !== (region.union_pixels ? 2 * region.intersection_pixels / (region.reference_pixels + region.prediction_pixels) : null) ||
      (r.semantics === "foreground-region" ? instances !== null : !instances)) throw new Error("Saved annotation agreement has inconsistent identity or metrics. Reload this exact result revision.");
  if (instances) {
    if (![instances.reference_count, instances.prediction_count, instances.count_error_absolute, instances.split_reference_any_overlap, instances.merge_prediction_any_overlap].every(count) ||
        instances.reference_count > region.reference_pixels || instances.prediction_count > region.prediction_pixels ||
        instances.count_error_signed !== instances.prediction_count - instances.reference_count || instances.count_error_absolute !== Math.abs(instances.count_error_signed) ||
        !Array.isArray(instances.scores) || instances.scores.length < 1 || instances.scores.length > 8 ||
        !instances.scores.every((s, i) => typeof s.iou_threshold === "number" && s.iou_threshold > 0 && s.iou_threshold <= 1 &&
          (i === 0 || instances.scores[i - 1].iou_threshold < s.iou_threshold) &&
          [s.true_positive, s.false_positive, s.false_negative, s.matches_count, s.unmatched_reference_count, s.unmatched_prediction_count].every(count) &&
          s.true_positive + s.false_positive === instances.prediction_count && s.true_positive + s.false_negative === instances.reference_count &&
          count(s.changed_matches_count) && s.changed_matches_count <= s.matches_count &&
          s.matches_count === s.true_positive && s.unmatched_reference_count === s.false_negative && s.unmatched_prediction_count === s.false_positive &&
          s.precision === (instances.prediction_count ? s.true_positive / instances.prediction_count : null) &&
          s.recall === (instances.reference_count ? s.true_positive / instances.reference_count : null) &&
          s.f1 === (instances.prediction_count + instances.reference_count ? 2 * s.true_positive / (instances.prediction_count + instances.reference_count) : null) &&
          ["precision", "recall", "f1", "mean_matched_iou"].every((name) => ratio(s[name as keyof Score], s.undefined_reasons, name))))
      throw new Error("Saved instance agreement is inconsistent. Reload this exact result revision.");
  }
  return r;
}

function singleModelChannel(result: ResearchResult): number | null {
  const mapping = result.channel_mapping;
  if (!Array.isArray(mapping) || mapping.length !== 1) return null;
  const entry = mapping[0];
  if (!entry || typeof entry !== "object") return null;
  if (entry.model_input_index !== 0) return null;
  if (entry.package_source_slot !== undefined && entry.package_source_slot !== 0) return null;
  if (typeof entry.model_channel !== "string" || !entry.model_channel.trim()) return null;
  if (!count(entry.source_channel) || entry.source_channel > 255) return null;
  return entry.source_channel;
}

function resolvedSelection(result: ResearchResult | undefined): Record<string, unknown> | null {
  const selection = result?.selection;
  if (!result || !selection || typeof selection !== "object") return null;
  const record = { ...selection };
  if (record.c !== undefined) {
    if (!count(record.c)) return null;
    if (result.channel_mapping !== undefined && singleModelChannel(result) !== record.c) return null;
    return record;
  }
  if (result.kind !== "model-segmentation" && result.kind !== "corrected-labels") return null;
  const channel = singleModelChannel(result);
  return channel === null ? null : { ...record, c: channel };
}

function agreementInputs(result: ResearchResult): Agreement["inputs"] {
  const inputs = result.annotation_agreement_inputs;
  if (!inputs) return checkedAgreement(result.annotation_evaluation, result).inputs;
  if (result.kind !== "annotation-agreement" ||
      !binding(inputs.prediction) || !binding(inputs.reference) ||
      !isSha(inputs.prediction.labels_sha256) || !isSha(inputs.reference.labels_sha256) ||
      inputs.prediction.result_id !== result.parent_id || inputs.prediction.labels_sha256 !== result.arrays?.labels?.sha256 ||
      inputs.reference.labels_sha256 !== result.arrays?.reference_labels?.sha256)
    throw new Error("Saved annotation agreement has inconsistent input bindings.");
  return inputs;
}

function withoutChannel(selection: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!selection) return null;
  const { c: _channel, ...spatial } = selection;
  return spatial;
}

function sameSpatialGrid(a: Record<string, unknown> | null, b: Record<string, unknown> | null): boolean {
  return Boolean(a && b && same(withoutChannel(a), withoutChannel(b)));
}

export function resolveAgreementParents(snapshot: ResearchSnapshot | undefined, result: ResearchResult): {
  prediction: ResearchResult | null;
  reference: ResearchResult | null;
  predictionPair: boolean;
} {
  if (!snapshot) return { prediction: null, reference: null, predictionPair: false };
  try {
    const inputs = agreementInputs(result);
    const agreementSelection = resolvedSelection(result);
    const matchParent = (input: AgreementInput) => snapshot.results.find((candidate) => {
      const candidateSelection = resolvedSelection(candidate);
      const selectionMatches = input.channel
        ? sameSpatialGrid(candidateSelection, agreementSelection) && candidateSelection?.c === input.channel.index
        : Boolean(agreementSelection && candidateSelection && same(candidateSelection, agreementSelection));
      return candidate.id === input.result_id && candidate.revision_hash === input.revision_hash &&
        candidate.source_id === result.source_id && candidate.source_sha256 === result.source_sha256 &&
        candidate.arrays?.labels?.sha256 === input.labels_sha256 &&
        selectionMatches &&
        same(candidate.geometry, result.geometry);
    }) ?? null;
    const prediction = matchParent(inputs.prediction);
    const reference = matchParent(inputs.reference);
    const predictionPair = Boolean(prediction && reference && PREDICTION_KINDS.has(prediction.kind) && PREDICTION_KINDS.has(reference.kind));
    return { prediction, reference, predictionPair };
  } catch {
    return { prediction: null, reference: null, predictionPair: false };
  }
}

export function validateAgreementLocateResponse(
  response: unknown,
  agreement: ResearchResult,
  targetParent: ResearchResult,
  request: AgreementLocateRequest,
): AgreementLocateResponse {
  const { role, label, match } = request;
  const expectedTarget = agreementInputs(agreement)[role];
  const loc = response as AgreementLocateResponse | undefined;
  const shape = targetParent.arrays?.labels?.shape ?? agreement.arrays?.labels?.shape;
  const validCoord = (pair: unknown): pair is [number, number] => Array.isArray(pair) && pair.length === 2 &&
    pair.every((v) => typeof v === "number" && Number.isFinite(v));
  const validIntCoord = (pair: unknown): pair is [number, number] => Array.isArray(pair) && pair.length === 2 &&
    pair.every((v) => typeof v === "number" && Number.isSafeInteger(v));
  if (!loc || loc.result_id !== agreement.id || loc.revision_hash !== agreement.revision_hash ||
      loc.table !== "locate" || loc.role !== role || loc.label !== label ||
      !loc.target || loc.target.result_id !== expectedTarget.result_id || loc.target.revision_hash !== expectedTarget.revision_hash ||
      loc.target.labels_sha256 !== expectedTarget.labels_sha256 ||
      targetParent.id !== expectedTarget.result_id || targetParent.revision_hash !== expectedTarget.revision_hash ||
      targetParent.arrays?.labels?.sha256 !== expectedTarget.labels_sha256 ||
      !shape || shape.length !== 2 || !validIntCoord(loc.point_index) ||
      loc.point_index[0] < 0 || loc.point_index[0] >= shape[0] || loc.point_index[1] < 0 || loc.point_index[1] >= shape[1] ||
      !validCoord(loc.centroid_index) || !validIntCoord(loc.bbox_start) || !validIntCoord(loc.bbox_stop_exclusive) ||
      !count(loc.pixel_count) || loc.pixel_count < 1 || !validIntCoord(loc.source_point_xy) || !validCoord(loc.source_centroid_xy) ||
      !Array.isArray(loc.world_point_xyz) || loc.world_point_xyz.some((v) => typeof v !== "number" || !Number.isFinite(v)) ||
      typeof loc.distance_unit !== "string" || !loc.distance_unit || !same(loc.selection, agreement.selection) || !same(loc.geometry, agreement.geometry)) {
    throw new Error("The located difference does not belong to this exact saved agreement revision.");
  }
  if (match ? !validMaskPair(loc.pair, match, request.iouThreshold, shape, role, loc.point_index, loc.pixel_count) : loc.pair !== undefined) {
    throw new Error("The pair no longer matches this saved comparison. Reopen the agreement.");
  }
  return loc;
}

function MetricValue({ label, value, reasons, name }: { label: string; value: Metric; reasons: Record<string, string>; name: string }) {
  return <div><dt>{label}</dt><dd>{value === null ? <>Undefined <span>{reason(reasons[name])}</span></> : <ScientificNumber value={value} />}</dd></div>;
}
function ExactLink({ role, target, resolved, missing, channel, onInspect }: {
  role: string; target: Binding; resolved?: ResearchResult | null; missing?: boolean; channel?: ChannelBadge; onInspect?: Inspect;
}) {
  return <div className="annotation-agreement-binding">
    <span>{role}{resolved ? `, ${resolved.label_import?.file_name || resultTitle(resolved)}` : ""}{channel ? `, ${channelTag(channel)}` : ""}
      <small>{target.result_id.slice(0, 8)}, rev {target.revision_hash.slice(0, 8)}{missing ? ", missing exact revision" : ""}</small>
    </span>
    {onInspect && <button type="button" disabled={missing} onClick={() => onInspect(target.result_id, target.revision_hash)} aria-label={`Inspect ${role.toLowerCase()} revision`}><ArrowUpRight size={14} aria-hidden="true" /> Inspect</button>}
  </div>;
}

type MatchWithMeasurements = Match & { measurements?: PairedMeasurements };
type TableName = AgreementDifferenceTable;
const isPair = (table: TableName) => table === "matches" || table === "changed_matches";
type Page = Binding & {
  table: TableName; iou_threshold: number; offset: number; total: number;
  rank_by?: RankBy; channel?: ChannelBadge | null; channels?: ChannelBadge[];
  signal_unavailable_reason?: string | null;
  rows: (MatchWithMeasurements | number)[];
};

const defaultRanking = (table: TableName): Ranking => ({ by: table === "changed_matches" ? "differing_pixels" : "saved" });

function rankingFor(page: Page, choice: Ranking): Ranking {
  if (!needsSignal(choice.by)) return choice;
  return { by: choice.by, channel: page.channel ?? undefined, channels: page.channels, unavailable: page.signal_unavailable_reason ?? undefined };
}

async function fetchPage(
  api: ResearchDesktopApi, result: ResearchResult, table: TableName, score: Score,
  threshold: number, offset: number, choice: Ranking,
): Promise<Page> {
  const explicit = choice.by !== defaultRanking(table).by;
  const response = await api.execute("annotation_evaluation_get", {
    result_id: result.id, revision_hash: result.revision_hash, table,
    threshold_index: threshold, offset, limit: PAGE_SIZE, ...(explicit && rankParams(choice)),
  });
  const p = response as Page;
  const total = tableCount(score, table);
  if (!p || p.result_id !== result.id || p.revision_hash !== result.revision_hash || p.table !== table || p.iou_threshold !== score.iou_threshold ||
      (explicit ? p.rank_by !== choice.by : p.rank_by !== undefined && p.rank_by !== choice.by) ||
      (needsSignal(choice.by) && (
        !channelOptionsValid(p.channels ?? [], p.channel) || (!p.channel && !p.signal_unavailable_reason) ||
        (choice.channel && (p.channel?.index !== choice.channel.index || p.channel.name !== choice.channel.name))
      )) ||
      p.offset !== offset || p.total !== total || !Array.isArray(p.rows) || p.rows.length !== Math.min(PAGE_SIZE, Math.max(0, total - offset)) ||
      !p.rows.every((row) => isPair(table) ? typeof row === "object" && row !== null &&
        count(row.reference_label) && row.reference_label > 0 && count(row.prediction_label) && row.prediction_label > 0 &&
        count(row.intersection_pixels) && count(row.union_pixels) && row.union_pixels > 0 && row.intersection_pixels <= row.union_pixels &&
        (table !== "changed_matches" || row.intersection_pixels < row.union_pixels) &&
        validMeasurements(row.measurements, choice.by) &&
        typeof row.iou === "number" && row.iou >= score.iou_threshold && row.iou <= 1 && row.iou === row.intersection_pixels / row.union_pixels
        : count(row) && row > 0)) {
    throw new Error("The match table does not belong to this exact agreement and threshold. Reload the saved result.");
  }
  return p;
}

function defaultDifferenceTable(score: Score): TableName {
  if (score.unmatched_prediction_count > 0) return "unmatched_prediction";
  if (score.unmatched_reference_count > 0) return "unmatched_reference";
  return score.changed_matches_count ? "changed_matches" : "matches";
}

function tableCount(score: Score, table: TableName): number {
  return score[`${table}_count`];
}

function rowToLocateRequest(
  result: ResearchResult,
  table: TableName,
  thresholdIndex: number,
  score: Score,
  index: number,
  row: MatchWithMeasurements | number,
  matchSide: AgreementDifferenceRole,
  ranking: Ranking,
): AgreementLocateRequest {
  const total = tableCount(score, table);
  if (isPair(table)) {
    const m = row as MatchWithMeasurements;
    const role = matchSide;
    const pairedRole: AgreementDifferenceRole = role === "prediction" ? "reference" : "prediction";
    return {
      agreementId: result.id,
      agreementRevisionHash: result.revision_hash,
      table,
      thresholdIndex,
      iouThreshold: score.iou_threshold,
      index,
      total,
      role,
      label: role === "prediction" ? m.prediction_label : m.reference_label,
      pairedRole,
      pairedLabel: pairedRole === "prediction" ? m.prediction_label : m.reference_label,
      iou: m.iou,
      match: m,
      ranking,
    };
  }
  return {
    agreementId: result.id,
    agreementRevisionHash: result.revision_hash,
    table,
    thresholdIndex,
    iouThreshold: score.iou_threshold,
    index,
    total,
    role: table === "unmatched_prediction" ? "prediction" : "reference",
    label: row as number,
  };
}

type MatchOrder = { table: TableName; threshold: number; ranking: Ranking };

function rowOrder(target: AgreementDifferenceTarget): MatchOrder {
  return { table: target.table, threshold: target.thresholdIndex, ranking: target.ranking ?? defaultRanking(target.table) };
}

function matchPageKey({ table, threshold, ranking }: MatchOrder, offset: number) {
  return JSON.stringify([table, threshold, offset, rankParams(ranking), needsSignal(ranking.by) && ranking.channel?.name]);
}

// The table and image navigator share the same verified pages, including
// in-flight reads. Keep at most two pages, scoped to one immutable agreement.
function matchPageReader(api: ResearchDesktopApi, result: ResearchResult, scores: Score[]) {
  const pages = new Map<string, Promise<Page>>();
  return ({ table, threshold, ranking }: MatchOrder, offset: number) => {
    const key = matchPageKey({ table, threshold, ranking }, offset);
    const cached = pages.get(key);
    if (cached) return cached;
    const pending = fetchPage(api, result, table, scores[threshold], threshold, offset, ranking);
    if (pages.size >= 2) pages.delete(pages.keys().next().value!);
    pages.set(key, pending);
    void pending.then(page => {
      // A unique shared channel can be resolved by the first read.
      if (pages.get(key) !== pending || !needsSignal(ranking.by) || ranking.channel || !page.channel) return;
      pages.delete(key);
      const resolved = matchPageKey({ table, threshold, ranking: rankingFor(page, ranking) }, offset);
      if (!pages.has(resolved)) pages.set(resolved, pending);
    }, () => { if (pages.get(key) === pending) pages.delete(key); });
    return pending;
  };
}

function AgreementTable({ result, record, predictionLabel, referenceLabel, busy, onLocateRow,
  order, onOrder, initialOffset, readPage, located, navigatorError }: {
  result: ResearchResult; record: Agreement; predictionLabel: string; referenceLabel: string;
  busy?: boolean; navigatorError?: string;
  onLocateRow?: (index: number, side: AgreementDifferenceRole, ranking: Ranking, row: MatchWithMeasurements | number) => void;
  order: MatchOrder; onOrder?: (next: MatchOrder) => void; initialOffset: number;
  readPage: ReturnType<typeof matchPageReader>; located?: AgreementDifferenceTarget | null;
}) {
  const { table, threshold, ranking } = order;
  const [offset, setOffset] = useState(initialOffset);
  const [loaded, setLoaded] = useState<{ identity: string; page?: Page; error?: string }>();
  const scores = record.metrics.instances!.scores;
  const [attempt, setAttempt] = useState(0);
  const identity = JSON.stringify([result.id, result.revision_hash, table, threshold, offset, rankParams(ranking)]);
  const page = loaded?.identity === identity ? loaded.page : undefined;
  const effective = page ? rankingFor(page, ranking) : ranking;
  const field = metricFor(effective.by);
  const unavailable = page && rankingMessage(effective);
  useEffect(() => {
    let alive = true;
    setLoaded(undefined);
    void readPage(order, offset).then(
      response => { if (alive) setLoaded({ identity, page: response }); },
      e => { if (alive) setLoaded({ identity, error: failure(e) }); },
    );
    return () => { alive = false; };
  }, [identity, readPage, attempt]);

  const isLocated = (row: number | MatchWithMeasurements, index: number) =>
    located && located.index === offset + index && (typeof row === "number" ? row === located.label
      : row.prediction_label === located.match?.prediction_label && row.reference_label === located.match.reference_label);
  const currentRow = useRef<HTMLTableRowElement>(null);
  useLayoutEffect(() => {
    const row = currentRow.current;
    if (!row) return;
    // Make room once for the table. Revealing one row at a time in the
    // outer inspector would move the Next button under the pointer.
    row.closest(".annotation-agreement-table")?.scrollIntoView?.({ block: "end", inline: "nearest" });
    row.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [page, located?.index, located?.label]);
  const labelCell = (row: number | MatchWithMeasurements, index: number, role: AgreementDifferenceRole) => {
    const label = typeof row === "number" ? row : row[`${role}_label`];
    const name = role === "prediction" ? predictionLabel : referenceLabel;
    return <td>
      {onLocateRow ? <button type="button" disabled={busy}
        onClick={() => onLocateRow(offset + index, role, effective, row)}
        aria-label={typeof row === "number" ? `Locate label ${label}` : `Locate ${name.toLowerCase()} label ${label}`}
        title={`Show ${name.toLowerCase()} label ${label} on the image`}>
        <Crosshair size={12} aria-hidden="true" />{label}
      </button> : label}
      {typeof row !== "number" && field && row.measurements && <div>
        <MeasureValue data={row.measurements} field={field} side={role} />
      </div>}
    </td>;
  };
  return <div className="annotation-agreement-report">
    {onOrder && <div className="annotation-agreement-controls">
      {scores.length > 1 && <label>Match threshold<select value={threshold} disabled={busy} onChange={e => {
        onOrder({ table, threshold: Number(e.target.value), ranking: effective }); setOffset(0);
      }}>{scores.map((s, i) => <option key={s.iou_threshold} value={i}>IoU ≥ {s.iou_threshold}</option>)}</select></label>}
      <label>Rows<select value={table} disabled={busy} onChange={e => {
        const next = e.target.value as TableName;
        onOrder({ table: next, threshold,
          ranking: isPair(next) && isPair(table) && effective.by !== "saved" ? effective : defaultRanking(next) });
        setOffset(0);
      }}>
        <option value="matches">Matched pairs</option><option value="changed_matches">Changed masks</option>
        <option value="unmatched_reference">Unmatched {referenceLabel.toLowerCase()}</option>
        <option value="unmatched_prediction">Unmatched {predictionLabel.toLowerCase()}</option>
      </select></label>
      {isPair(table) && <RankControls rows disabled={busy} ranking={effective} changed={table === "changed_matches"}
        onChange={choice => { onOrder({ table, threshold, ranking: choice }); setOffset(0); }} />}
    </div>}
    {page && !unavailable && field && <p className="annotation-agreement-note">
      {needsSignal(effective.by) && page.channel && `Shared raw channel: ${channelTag(page.channel)}, source intensity. `}
      Δ = {predictionLabel} − {referenceLabel}
    </p>}
    {loaded?.identity !== identity && <p role="status">Loading saved rows…</p>}
    {loaded?.identity === identity && loaded.error && loaded.error !== navigatorError && <p role="alert">
      {loaded.error} <button type="button" disabled={busy} onClick={() => setAttempt(n => n + 1)}>Try again</button>
    </p>}
    {onOrder && unavailable && <p role="status">{unavailable}</p>}
    {page && !unavailable && <>
      <div className="annotation-agreement-table" role="region" aria-label="Saved annotation match rows" tabIndex={0}>
        <table>
          <caption>{table === "changed_matches" ? "Changed masks" : table === "matches" ? "Matched original label IDs"
            : `Unmatched ${(table === "unmatched_reference" ? referenceLabel : predictionLabel).toLowerCase()} label IDs`}</caption>
          <thead><tr>{isPair(table) ? <>
            <th scope="col">{predictionLabel}</th><th scope="col">{referenceLabel}</th>
            {field ? <th scope="col">Δ {field}</th> : <><th scope="col">IoU</th><th scope="col" title="Differing pixels">Δ px</th></>}
          </> : <th scope="col">Label ID</th>}</tr></thead>
          <tbody>{page.rows.map((row, index) => {
            const current = isLocated(row, index);
            return <tr key={index} aria-current={current || undefined} ref={current ? currentRow : undefined}>
              {typeof row === "number" ? labelCell(row, index, table === "unmatched_reference" ? "reference" : "prediction") : <>
                {labelCell(row, index, "prediction")}{labelCell(row, index, "reference")}
                {field && row.measurements
                  ? <td className="annotation-pair-delta"><MeasureValue data={row.measurements} field={field} side="delta" /></td>
                  : <><td><ScientificNumber value={row.iou} /></td><td>{(row.union_pixels - row.intersection_pixels).toLocaleString()}</td></>}
              </>}
            </tr>;
          })}</tbody>
        </table>
      </div>
      {!page.total && <p>No rows recorded for this table and threshold.</p>}
      <div className="annotation-agreement-actions">
        <button type="button" disabled={busy || offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE_SIZE))}>Previous rows</button>
        <span>{page.total ? `${offset + 1}–${offset + page.rows.length} of ${page.total}` : "0 rows"}</span>
        <button type="button" disabled={busy || offset + page.rows.length >= page.total} onClick={() => setOffset(offset + PAGE_SIZE)}>Next rows</button>
      </div>
    </>}
  </div>;
}

function roleLabels(parents: ReturnType<typeof resolveAgreementParents>) {
  if (parents.predictionPair) return ["Prediction A", "Prediction B"];
  if (parents.prediction?.kind === "external-labels" && parents.reference?.kind === "external-labels") return ["Mask A", "Mask B"];
  return ["Prediction", "Reference"];
}

export function comparisonRoleNames(parents: ReturnType<typeof resolveAgreementParents>): [string, string] {
  const [left, right] = roleLabels(parents);
  const a = resolvedSelection(parents.prediction ?? undefined)?.c;
  const b = resolvedSelection(parents.reference ?? undefined)?.c;
  return typeof a === "number" && typeof b === "number" && a !== b
    ? [left + ", Ch " + (a + 1), right + ", Ch " + (b + 1)] : [left, right];
}

function AgreementObjects({ api, result, record, snapshot, parents, activeDifference, showingParentRole, busy, onLocateDifference, onEditDifference, onReturnToAgreement }: {
  api: ResearchDesktopApi;
  result: ResearchResult;
  record: Agreement;
  snapshot?: ResearchSnapshot;
  parents: ReturnType<typeof resolveAgreementParents>;
  activeDifference?: AgreementDifferenceTarget | null;
  showingParentRole?: AgreementDifferenceRole | null;
  busy?: boolean;
  onLocateDifference?: (request: AgreementLocateRequest) => Promise<void> | void;
  onEditDifference?: () => void;
  onReturnToAgreement?: () => void;
}) {
  const scores = record.metrics.instances!.scores;
  const boundActive = activeDifference && activeDifference.agreementId === result.id && activeDifference.agreementRevisionHash === result.revision_hash ? activeDifference : null;
  const [open, setOpen] = useState(Boolean(boundActive && onLocateDifference));
  const [showRows, setShowRows] = useState(false);
  const workflow = useRef<HTMLDivElement>(null);
  const inspecting = Boolean(boundActive);
  useLayoutEffect(() => {
    if (inspecting) workflow.current?.scrollIntoView?.({ block: "start" });
  }, [inspecting]);
  const [order, setOrder] = useState<MatchOrder>(() => boundActive ? rowOrder(boundActive)
    : { table: "matches", threshold: 0, ranking: defaultRanking("matches") });
  const { table, threshold: thresholdIndex, ranking } = order;
  const [matchSide, setMatchSide] = useState<AgreementDifferenceRole>(boundActive && isPair(boundActive.table) ? boundActive.role : "prediction");
  const [cursor, setCursor] = useState(boundActive?.index ?? 0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const stepToken = useRef(0);
  const [pageRetry, setPageRetry] = useState(0);
  const mounted = useRef(false);
  const pendingFocusRestore = useRef<string | null>(null);
  const identity = `${result.id}:${result.revision_hash}`;
  const readPage = useMemo(() => matchPageReader(api, result, scores), [api, identity]);
  const current = useRef({ identity, api });
  current.current = { identity, api };

  useLayoutEffect(() => {
    if (loading || !pendingFocusRestore.current) return;
    const targetLabel = pendingFocusRestore.current;
    pendingFocusRestore.current = null;
    const container = workflow.current;
    if (!container) return;
    const activeEl = document.activeElement;
    if (activeEl && activeEl !== document.body && container.contains(activeEl)) return;
    const preferred =
      targetLabel !== "__region__"
        ? container.querySelector<HTMLButtonElement>(`button[aria-label="${targetLabel}"]:not(:disabled)`)
        : null;
    (preferred ?? container).focus({ preventScroll: true });
  }, [loading, cursor]);

  // Establish the request scope before the committed trigger can accept input.
  useLayoutEffect(() => {
    mounted.current = true;
    setLoading(false);
    setError("");
    return () => {
      mounted.current = false;
      stepToken.current++;
    };
  }, [identity, api]);

  useLayoutEffect(() => {
    if (!boundActive || !onLocateDifference) return;
    setOpen(true);
    setOrder(rowOrder(boundActive));
    setCursor(boundActive.index);
    if (isPair(boundActive.table)) setMatchSide(boundActive.role);
  }, [boundActive?.agreementId, boundActive?.agreementRevisionHash, boundActive?.table, boundActive?.thresholdIndex, boundActive?.index, boundActive?.role, boundActive?.label, boundActive?.ranking]);

  const score = scores[Math.min(thresholdIndex, scores.length - 1)] ?? scores[0];
  const [predictionRoleLabel, referenceRoleLabel] = roleLabels(parents);
  const roleLabel = (role: AgreementDifferenceRole) => role === "prediction" ? predictionRoleLabel : referenceRoleLabel;
  const roleParent = (role: AgreementDifferenceRole) => role === "prediction" ? parents.prediction : parents.reference;
  const roleMissing = (role: AgreementDifferenceRole) => Boolean(snapshot && !roleParent(role));
  const total = tableCount(score, table);
  const totalUnmatched = score.unmatched_prediction_count + score.unmatched_reference_count;

  const locateAt = useCallback(async (
    nextTable: TableName, nextThreshold: number, nextIndex: number,
    nextMatchSide: AgreementDifferenceRole, choice?: Ranking, visibleRow?: MatchWithMeasurements | number,
  ) => {
    if (!onLocateDifference) return;
    const nextRank = choice ?? (isPair(nextTable) && isPair(table) && ranking.by !== "saved" ? ranking : defaultRanking(nextTable));
    const token = ++stepToken.current;
    setOrder({ table: nextTable, threshold: nextThreshold, ranking: nextRank });
    if (nextTable !== table || nextThreshold !== thresholdIndex || (choice && visibleRow === undefined)) setCursor(0);
    setLoading(false);
    const nextScore = scores[nextThreshold];
    const nextTotal = tableCount(nextScore, nextTable);
    setMatchSide(nextMatchSide);
    setError("");
    if (nextTotal === 0) {
      setCursor(0);
      return;
    }
    const clamped = Math.max(0, Math.min(nextTotal - 1, nextIndex));
    const role: AgreementDifferenceRole = nextTable === "unmatched_prediction" ? "prediction" : nextTable === "unmatched_reference" ? "reference" : nextMatchSide;
    if (roleMissing(role)) {
      setError(`Exact ${roleLabel(role).toLowerCase()} revision is unavailable in this study. Restore that exact revision before locating its objects.`);
      return;
    }
    const used = api;
    const started = identity;
    const pageOffset = Math.floor(clamped / PAGE_SIZE) * PAGE_SIZE;
    const activeEl = document.activeElement;
    if (workflow.current && activeEl && workflow.current.contains(activeEl)) {
      pendingFocusRestore.current =
        activeEl instanceof HTMLButtonElement && activeEl.getAttribute("aria-label")
          ? activeEl.getAttribute("aria-label")
          : "__region__";
    }
    setLoading(true);
    try {
      // The inspect link may come from any sorted page. Changing overlay
      // must keep the verified pair, not select the same ordinal in another order.
      const samePair = !error && boundActive?.match && boundActive.table === nextTable &&
        boundActive.thresholdIndex === nextThreshold && boundActive.index === clamped &&
        boundActive.ranking?.by === nextRank.by && boundActive.ranking?.channel?.index === nextRank.channel?.index;
      let row = visibleRow ?? (samePair ? boundActive?.match : undefined);
      let resolved = nextRank;
      if (row === undefined) {
        // On a failed read the navigator and table must both attach to the new request.
        if (error) setPageRetry(n => n + 1);
        const page = await readPage({ table: nextTable, threshold: nextThreshold, ranking: nextRank }, pageOffset);
        if (!mounted.current || token !== stepToken.current || current.current.api !== used || current.current.identity !== started) return;
        resolved = rankingFor(page, nextRank);
        setOrder({ table: nextTable, threshold: nextThreshold, ranking: resolved });
        if (rankingMessage(resolved)) { setCursor(0); return; }
        row = page.rows[clamped - pageOffset];
      }
      if (row === undefined) throw new Error("The selected difference row is out of range for this saved agreement.");
      const req = rowToLocateRequest(result, nextTable, nextThreshold, nextScore, clamped, row, nextMatchSide, resolved);
      await onLocateDifference(req);
      if (mounted.current && token === stepToken.current) setCursor(clamped);
    } catch (e) {
      if (mounted.current && token === stepToken.current && current.current.api === used && current.current.identity === started) {
        setError(failure(e));
      }
    } finally {
      if (mounted.current && token === stepToken.current) setLoading(false);
    }
  }, [api, identity, onLocateDifference, readPage, result, scores, snapshot, parents.prediction, parents.reference, parents.predictionPair, ranking, table, thresholdIndex, boundActive, error]);

  const handleOpen = () => {
    if (open) { setOpen(false); stepToken.current++; setLoading(false); return; }
    setOpen(true);
    if (showRows && total) {
      void locateAt(table, thresholdIndex, 0, matchSide, ranking);
    } else if (boundActive) {
      setOrder(rowOrder(boundActive));
      if (isPair(boundActive.table)) setMatchSide(boundActive.role);
      setCursor(boundActive.index);
    } else {
      const next = defaultDifferenceTable(score);
      void locateAt(next, thresholdIndex, 0, matchSide, defaultRanking(next));
    }
  };

  const disabled = Boolean(busy || loading);
  const unavailable = rankingMessage(ranking);
  const canStepPrev = !disabled && !unavailable && total > 1 && cursor > 0;
  const canStepNext = !disabled && !unavailable && total > 1 && cursor < total - 1;
  const cropOriginX = result.selection?.x ?? 0;
  const cropOriginY = result.selection?.y ?? 0;
  const overlayDescription = useId();
  const candidate = boundActive ? roleParent(boundActive.role) : null;
  const activeOverlayParent = candidate && boundActive && candidate.id === boundActive.targetResultId &&
    candidate.revision_hash === boundActive.targetRevisionHash ? candidate : null;

  const pageStart = Math.floor(cursor / PAGE_SIZE) * PAGE_SIZE;
  const showingLocatedObject = boundActive && boundActive.index === cursor && !error && !loading && !unavailable &&
    matchPageKey(rowOrder(boundActive), 0) === matchPageKey(order, 0);
  const objectDetails = showingLocatedObject && <>
    {boundActive.pair && <AgreementMaskPair pair={boundActive.pair} area={boundActive.pixelCount} role={boundActive.role}
      predictionLabel={predictionRoleLabel} referenceLabel={referenceRoleLabel} />}
    <dl className="annotation-difference-coords">
      <div><dt>Native (x, y)</dt><dd>({boundActive.sourcePointXy[0]}, {boundActive.sourcePointXy[1]}) px</dd></div>
      {(cropOriginX !== 0 || cropOriginY !== 0) && <div><dt>Crop local (u, v)</dt>
        <dd>({boundActive.pointIndex[1]}, {boundActive.pointIndex[0]}) px, origin ({cropOriginX}, {cropOriginY})</dd>
      </div>}
      <div><dt>Area</dt><dd>{boundActive.pixelCount.toLocaleString()} px</dd></div>
      {boundActive.iou !== undefined && <div><dt>Pair IoU</dt><dd><ScientificNumber value={boundActive.iou} /></dd></div>}
      {boundActive.distanceUnit && boundActive.distanceUnit !== "pixel" && boundActive.worldPointXyz.length >= 2 && (
        <div><dt>Calibrated ({displayUnit(boundActive.distanceUnit)})</dt><dd>
          (<ScientificNumber value={boundActive.worldPointXyz[0]} />, <ScientificNumber value={boundActive.worldPointXyz[1]} />
          {boundActive.worldPointXyz.length >= 3 && <>, <ScientificNumber value={boundActive.worldPointXyz[2]} /></>}) {displayUnit(boundActive.distanceUnit)}
        </dd></div>
      )}
    </dl>
  </>;
  const navigator = onLocateDifference && <div
    ref={workflow}
    className="annotation-difference-workflow"
    role="region"
    aria-label="Show me the differences"
    tabIndex={-1}
    onKeyDown={(e) => {
      if (!open) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "SELECT" || tag === "INPUT" || tag === "TEXTAREA") return;
      if ((e.key === "ArrowRight" || e.key === "ArrowDown") && canStepNext) {
        e.preventDefault();
        void locateAt(table, thresholdIndex, cursor + 1, matchSide);
      } else if ((e.key === "ArrowLeft" || e.key === "ArrowUp") && canStepPrev) {
        e.preventDefault();
        void locateAt(table, thresholdIndex, cursor - 1, matchSide);
      }
    }}
  >
    <div className="annotation-difference-header">
      <button type="button" className="annotation-difference-trigger" aria-label={open ? "Hide differences" : "Show me the differences"} aria-expanded={open} disabled={disabled} onClick={handleOpen}>
        <Crosshair size={14} aria-hidden="true" />
        {open ? "Collapse" : "Show me the differences"}
      </button>
      {showingParentRole && onReturnToAgreement && (
        <button type="button" className="annotation-difference-return" disabled={Boolean(busy)} onClick={onReturnToAgreement}>
          <ArrowLeft size={14} aria-hidden="true" />
          Return to agreement
        </button>
      )}
    </div>
    <p className="annotation-agreement-note annotation-difference-tally">
      {totalUnmatched === 0 && score.changed_matches_count
        ? `${score.matches_count} matched at IoU ≥ ${score.iou_threshold}. ${score.changed_matches_count} ${score.changed_matches_count === 1 ? "mask differs" : "masks differ"}.`
        : totalUnmatched === 0
          ? `No unmatched differences at IoU ≥ ${score.iou_threshold} (${score.matches_count} matched).`
          : `+${score.unmatched_prediction_count} only in ${predictionRoleLabel.toLowerCase()}, −${score.unmatched_reference_count} only in ${referenceRoleLabel.toLowerCase()} (IoU ≥ ${score.iou_threshold})`}
      {totalUnmatched > 0 && score.changed_matches_count > 0 && `. ${score.changed_matches_count} changed masks`}
    </p>
    {open && <div className="annotation-difference-body">
      <div className="annotation-agreement-controls">
      {scores.length > 1 && (
        <label className="annotation-difference-threshold">
          Threshold
          <select aria-label="Difference IoU threshold" value={thresholdIndex} disabled={disabled} onChange={(e) => {
            const nextThreshold = Number(e.target.value);
            const nextScore = scores[nextThreshold];
            const nextTable = tableCount(nextScore, table) > 0 ? table : defaultDifferenceTable(nextScore);
            void locateAt(nextTable, nextThreshold, 0, matchSide);
          }}>
            {scores.map((s, i) => <option key={s.iou_threshold} value={i}>IoU ≥ {s.iou_threshold}</option>)}
          </select>
        </label>
      )}
      {isPair(table) && total > 0 && <RankControls ranking={ranking} changed={table === "changed_matches"} disabled={disabled}
        onChange={choice => void locateAt(table, thresholdIndex, 0, matchSide, choice)} />}
      </div>
      <div className="annotation-difference-categories" role="group" aria-label="Difference category">
        {score.unmatched_prediction_count > 0 && <button type="button" aria-pressed={table === "unmatched_prediction"} disabled={disabled}
          onClick={() => void locateAt("unmatched_prediction", thresholdIndex, 0, matchSide)}>
          Only in {predictionRoleLabel.toLowerCase()} (+{score.unmatched_prediction_count})
        </button>}
        {score.unmatched_reference_count > 0 && <button type="button" aria-pressed={table === "unmatched_reference"} disabled={disabled}
          onClick={() => void locateAt("unmatched_reference", thresholdIndex, 0, matchSide)}>
          Only in {referenceRoleLabel.toLowerCase()} (−{score.unmatched_reference_count})
        </button>}
        {score.changed_matches_count > 0 && <button type="button" aria-pressed={table === "changed_matches"} disabled={disabled}
          onClick={() => void locateAt("changed_matches", thresholdIndex, 0, matchSide)}>
          Changed masks ({score.changed_matches_count})
        </button>}
        <button type="button" aria-pressed={table === "matches"} disabled={disabled || !score.matches_count}
          onClick={() => void locateAt("matches", thresholdIndex, 0, matchSide)}>
          Matched ({score.matches_count})
        </button>
      </div>
      {unavailable && <p role="status">{unavailable}</p>}
      {!unavailable && isPair(table) && total > 0 && (
        <div className="annotation-difference-side" role="group" aria-label="Matched object overlay side">
          <span>Overlay</span>
          <button type="button" aria-pressed={matchSide === "prediction"} disabled={disabled || roleMissing("prediction")}
            onClick={() => void locateAt(table, thresholdIndex, cursor, "prediction")}>{predictionRoleLabel}</button>
          <button type="button" aria-pressed={matchSide === "reference"} disabled={disabled || roleMissing("reference")}
            onClick={() => void locateAt(table, thresholdIndex, cursor, "reference")}>{referenceRoleLabel}</button>
        </div>
      )}
      {!unavailable && <div className="annotation-difference-stepbar" role="group" aria-label="Step differences">
        <button type="button" aria-label="Previous difference" disabled={!canStepPrev} onClick={() => void locateAt(table, thresholdIndex, cursor - 1, matchSide)}>
          <ChevronLeft size={14} aria-hidden="true" /> Previous
        </button>
        <output className="annotation-difference-counter" aria-live="polite">
          {loading ? "Locating…" : total > 0 ? `${Math.min(cursor + 1, total)} of ${total}` : "0 differences"}
        </output>
        <button type="button" aria-label="Next difference" disabled={!canStepNext} onClick={() => void locateAt(table, thresholdIndex, cursor + 1, matchSide)}>
          Next <ChevronRight size={14} aria-hidden="true" />
        </button>
      </div>}
      {total === 0 && !loading && (
        <p className="annotation-agreement-note">
          {table === "unmatched_prediction" ? `No objects exist only in ${predictionRoleLabel.toLowerCase()} at IoU ≥ ${score.iou_threshold}.`
            : table === "unmatched_reference" ? `No objects exist only in ${referenceRoleLabel.toLowerCase()} at IoU ≥ ${score.iou_threshold}.`
              : `No matched pairs exist at IoU ≥ ${score.iou_threshold}.`}
        </p>
      )}
      {error && <p role="alert">{error}</p>}
      {showingLocatedObject && (
        <div
          className="annotation-difference-readout"
          aria-label="Located difference details"
          data-agreement-id={boundActive.agreementId}
          data-agreement-revision={boundActive.agreementRevisionHash}
          data-difference-table={boundActive.table}
          data-target-role={boundActive.role}
          data-target-result-id={boundActive.targetResultId}
          data-target-revision={boundActive.targetRevisionHash}
          data-target-label={boundActive.label}
          data-point-index={`${boundActive.pointIndex[0]},${boundActive.pointIndex[1]}`}
          data-source-point-xy={`${boundActive.sourcePointXy[0]},${boundActive.sourcePointXy[1]}`}
        >
          <div className="annotation-difference-actions">
            <p className="annotation-difference-identity">
              <strong>
                {boundActive.table === "unmatched_prediction" ? `Only in ${predictionRoleLabel.toLowerCase()}`
                  : boundActive.table === "unmatched_reference" ? `Only in ${referenceRoleLabel.toLowerCase()}`
                    : roleLabel(boundActive.role)}
                {", "}Label {boundActive.label}
              </strong>
              {boundActive.pairedLabel !== undefined && boundActive.pairedRole && (
                <span className="annotation-paired-label">
                  <span className="sr-only"> paired with </span><span aria-hidden="true"> ↔ </span>
                  {roleLabel(boundActive.pairedRole)} {boundActive.pairedLabel}
                </span>
              )}
              {activeOverlayParent && showingParentRole === boundActive.role && <span id={overlayDescription}
                className="annotation-active-mask" title={`Revision ${activeOverlayParent.revision_hash}`}>
                {activeOverlayParent.label_import?.file_name || resultTitle(activeOverlayParent)}
              </span>}
            </p>
            {onEditDifference && activeOverlayParent && showingParentRole === boundActive.role &&
              <button type="button" disabled={disabled} aria-describedby={overlayDescription} onClick={onEditDifference}
                title={`Open ${roleLabel(boundActive.role)} label ${boundActive.label} for editing`}>Edit object</button>}
          </div>
          {boundActive.match?.measurements && <PairedReadout data={boundActive.match.measurements}
            ranking={ranking} prediction={predictionRoleLabel} reference={referenceRoleLabel} />}
          {showRows ? <details className="annotation-object-details">
            <summary>Footprint &amp; coordinates</summary>
            {objectDetails}
          </details> : objectDetails}
        </div>
      )}
    </div>}
  </div>;
  return <>
    {navigator}
    <details className="annotation-matched-rows" onToggle={event => setShowRows(event.currentTarget.open)}>
      <summary>Compare measurements and labels</summary>
      {showRows && <AgreementTable
        key={open ? `${matchPageKey(order, pageStart)}:${pageRetry}` : "standalone"}
        result={result} record={record} predictionLabel={predictionRoleLabel} referenceLabel={referenceRoleLabel}
        busy={disabled} readPage={readPage} navigatorError={open ? error : undefined}
        onLocateRow={onLocateDifference && ((index, side, choice, row) => {
          void locateAt(table, thresholdIndex, index, side, choice, row);
        })}
        order={order} initialOffset={pageStart} located={open && showingLocatedObject ? boundActive : null}
        onOrder={open ? undefined : next => { setOrder(next); setCursor(0); setError(""); }}
      />}
      {!open && error && <p role="alert">{error}</p>}
    </details>
  </>;
}

type TopologyCategorySummary = {
  component_count: number;
  reference_objects: number;
  prediction_objects: number;
  reference_sum: number | null;
  prediction_sum: number | null;
  delta_sum: number | null;
};
type TopologyPayload = {
  reference_count: number;
  prediction_count: number;
  counts: Record<string, number>;
  category_summary: Record<string, TopologyCategorySummary>;
  channel?: { index: number; name: string } | null;
  signal_unavailable_reason?: string | null;
  totals: { reference_sum: number | null; prediction_sum: number | null; delta_sum: number | null };
};

const TOPOLOGY_LABELS: Array<[string, string]> = [
  ["unambiguous_one_to_one", "Unambiguous 1:1 (IoU > 0.50)"],
  ["low_overlap_one_to_one", "Low-overlap 1:1 (IoU ≤ 0.50)"],
  ["split", "Splits (1 ref → many pred)"],
  ["merge", "Merges (many ref → 1 pred)"],
  ["many_to_many", "Many-to-many"],
  ["only_reference", "Only in reference"],
  ["only_prediction", "Only in prediction"],
];

function AgreementTopology({ api, result, predictionLabel, referenceLabel }: {
  api: ResearchDesktopApi; result: ResearchResult; predictionLabel: string; referenceLabel: string;
}) {
  const [channel, setChannel] = useState<ChannelBadge>();
  const [channels, setChannels] = useState<ChannelBadge[]>([]);
  const [topology, setTopology] = useState<TopologyPayload | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const identity = `${result.id}:${result.revision_hash}`;
  useEffect(() => {
    let alive = true;
    setTopology(null); setPending(true); setError("");
    void api.execute("annotation_evaluation_get", {
      result_id: result.id,
      revision_hash: result.revision_hash,
      table: "topology", ...(channel && { channel_index: channel.index }),
    }).then((response) => {
      if (!alive) return;
      const r = response as Binding & { table: string; topology?: TopologyPayload; channels: ChannelBadge[] };
      const t = r?.topology;
      if (r?.result_id !== result.id || r?.revision_hash !== result.revision_hash || r?.table !== "topology" || !t ||
          !channelOptionsValid(r.channels, t.channel) || (channel && (channel.index !== t.channel?.index || channel.name !== t.channel.name))) {
        throw new Error("The overlap topology response does not match this agreement revision.");
      }
      let ref = 0, pred = 0;
      for (const [category] of TOPOLOGY_LABELS) {
        const row = t.category_summary?.[category];
        if (!row || !count(row.component_count) || t.counts?.[category] !== row.component_count ||
            !count(row.reference_objects) || !count(row.prediction_objects) ||
            ![row.prediction_sum, row.reference_sum, row.delta_sum].every(v => v === null || Number.isFinite(v))) {
          throw new Error("The overlap summary is incomplete. Reopen this comparison.");
        }
        ref += row.reference_objects;
        pred += row.prediction_objects;
      }
      if (ref !== t.reference_count || pred !== t.prediction_count) throw new Error("The overlap summary does not cover both masks.");
      setChannels(r.channels);
      setTopology(t);
    }).catch((e) => { if (alive) setError(failure(e)); })
      .finally(() => { if (alive) setPending(false); });
    return () => { alive = false; };
  }, [api, identity, result.id, result.revision_hash, channel]);

  if (pending) return <p role="status">Loading threshold-independent topology…</p>;
  if (error) return <p role="alert">{error}</p>;
  if (!topology) return null;
  return <div className="annotation-agreement-topology">
    <ChannelChoice label="Topology channel" channels={channels} channel={topology.channel} onChange={setChannel} />
    {topology.channel && (
      <p className="annotation-agreement-note">
        Objects and raw sum on {channelTag(topology.channel)}. Δ = {predictionLabel} − {referenceLabel}.
      </p>
    )}
    <div className="annotation-agreement-table" role="region" aria-label="Threshold-independent overlap topology" tabIndex={0}>
      <table>
        <thead>
          <tr>
            <th scope="col">Category</th>
            <th scope="col">Groups</th>
            <th scope="col">{predictionLabel}</th>
            <th scope="col">{referenceLabel}</th>
            {topology.channel && <th scope="col">Δ Sum</th>}
          </tr>
        </thead>
        <tbody>
          {TOPOLOGY_LABELS.map(([cat, label]) => {
            const s = topology.category_summary[cat];
            if (!s) return null;
            return <tr key={cat}>
              <td>{label}</td>
              <td>{s.component_count.toLocaleString()}</td>
              <td>{s.prediction_objects.toLocaleString()}{topology.channel && <div><ScientificNumber value={s.prediction_sum} /></div>}</td>
              <td>{s.reference_objects.toLocaleString()}{topology.channel && <div><ScientificNumber value={s.reference_sum} /></div>}</td>
              {topology.channel && <td>{s.delta_sum !== null && s.delta_sum > 0 && "+"}<ScientificNumber value={s.delta_sum} /></td>}
            </tr>;
          })}
        </tbody>
      </table>
    </div>
    <p className="annotation-agreement-note">Only isolated 1:1 pairs with strict IoU &gt; 0.50 are unambiguous (Kirillov et al. 2019). Categories summarize mask overlap structure, not biological accuracy or concentration.</p>
  </div>;
}

export function AnnotationAgreementSummary({
  result, api, snapshot, activeDifference, showingParentRole, busy, onInspect, onLocateDifference, onEditDifference, onReturnToAgreement, summaryRef,
}: {
  result: ResearchResult;
  summaryRef?: React.Ref<HTMLElement>;
  api?: ResearchDesktopApi;
  snapshot?: ResearchSnapshot;
  activeDifference?: AgreementDifferenceTarget | null;
  showingParentRole?: AgreementDifferenceRole | null;
  busy?: boolean;
  onInspect?: Inspect;
  onLocateDifference?: (request: AgreementLocateRequest) => Promise<void> | void;
  onEditDifference?: () => void;
  onReturnToAgreement?: () => void;
}) {
  const [showTopology, setShowTopology] = useState(false);
  const [saved, setSaved] = useState<{ scope: string; report?: Agreement; error?: string }>();
  const { id, revision_hash, source_id, source_sha256, annotation_agreement_inputs } = result;
  const scope = JSON.stringify([
    snapshot?.project.project_id, id, revision_hash, source_id, source_sha256, annotation_agreement_inputs,
  ]);
  useEffect(() => {
    if (!api || !annotation_agreement_inputs) return;
    let live = true;
    void api.execute("annotation_evaluation_get", { result_id: id, revision_hash, table: "summary" }).then(value => {
      if (!live) return;
      const response = value as { result_id?: string; revision_hash?: string; annotation_evaluation?: Agreement };
      if (response?.result_id !== id || response?.revision_hash !== revision_hash ||
          !response.annotation_evaluation || !same(response.annotation_evaluation.inputs, annotation_agreement_inputs))
        throw new Error("The verified report does not match this saved annotation agreement.");
      setSaved({ scope, report: response.annotation_evaluation });
    }).catch(error => { if (live) setSaved({ scope, error: failure(error) }); });
    return () => { live = false; };
    // The binding scope includes the input contents. A refresh can replace the input object.
  }, [api, scope, id, revision_hash]);
  if (annotation_agreement_inputs && (saved?.scope !== scope || !saved.report)) {
    if (saved?.scope === scope && saved.error) return <p role="alert">{saved.error}</p>;
    return <p role="status">Verifying saved annotation agreement…</p>;
  }
  try {
    const value = annotation_agreement_inputs ? saved?.report : result.annotation_evaluation;
    const r = checkedAgreement(value, result), region = r.metrics.region, instances = r.metrics.instances;
    const parents = resolveAgreementParents(snapshot, result);
    const [predictionRoleLabel, referenceRoleLabel] = roleLabels(parents);
    return <section ref={summaryRef} className="annotation-agreement-summary" aria-label="Saved annotation agreement" tabIndex={-1}>
      {parents.predictionPair && <>
        <h3>Saved prediction disagreement</h3>
        <p className="annotation-agreement-note">Neither mask is ground truth.</p>
      </>}
      <ExactLink role={predictionRoleLabel} target={r.inputs.prediction} resolved={parents.prediction} missing={Boolean(snapshot && !parents.prediction)} channel={r.inputs.prediction.channel} onInspect={onInspect} />
      <ExactLink role={referenceRoleLabel} target={r.inputs.reference} resolved={parents.reference} missing={Boolean(snapshot && !parents.reference)} channel={r.inputs.reference.channel} onInspect={onInspect} />
      {predictionRoleLabel === "Mask A" && <p className="annotation-agreement-note">Mask B is the declared reference.</p>}
      {api && (instances
        ? <AgreementObjects
            key={scope}
            api={api}
            result={result}
            record={r}
            snapshot={snapshot}
            parents={parents}
            activeDifference={activeDifference}
            showingParentRole={showingParentRole}
            busy={busy}
            onLocateDifference={onLocateDifference}
            onEditDifference={onEditDifference}
            onReturnToAgreement={onReturnToAgreement}
          />
        : onLocateDifference && <p className="annotation-agreement-note">Foreground comparisons use the whole region. Choose Object instances to compare individual labels.</p>)}
      {api && instances && <>
        <details onToggle={(e) => setShowTopology(e.currentTarget.open)}><summary>Overlap topology (threshold-independent)</summary>{showTopology && <AgreementTopology key={key(result)} api={api} result={result} predictionLabel={predictionRoleLabel} referenceLabel={referenceRoleLabel} />}</details>
      </>}
      {r.cross_channel && <p className="annotation-agreement-note">{r.alignment_note || "Cross-channel comparison uses one shared native acquisition grid; it does not establish biological co-registration."}</p>}
      <p className="annotation-agreement-declaration">{r.reference_declaration}</p>
      <h4>Foreground overlap</h4><p>{region.prediction_pixels.toLocaleString()} {predictionRoleLabel.toLowerCase()} pixels, {region.reference_pixels.toLocaleString()} {referenceRoleLabel.toLowerCase()} pixels, {region.intersection_pixels.toLocaleString()} shared</p>
      <dl className="annotation-agreement-metrics"><MetricValue label="IoU" value={region.iou} reasons={region.undefined_reasons} name="iou" /><MetricValue label="Dice" value={region.dice} reasons={region.undefined_reasons} name="dice" /></dl>
      {instances && <><h4>{parents.predictionPair ? "Instance disagreement" : "Instance agreement"}</h4><p>{instances.prediction_count.toLocaleString()} {predictionRoleLabel.toLowerCase()}, {instances.reference_count.toLocaleString()} {referenceRoleLabel.toLowerCase()}, count difference {instances.count_error_signed > 0 ? "+" : ""}{instances.count_error_signed}</p>
        {instances.scores.map((s) => <div className="annotation-agreement-score" key={s.iou_threshold}><p>IoU ≥ {s.iou_threshold}, {s.true_positive} matched, {s.false_positive} unmatched {predictionRoleLabel.toLowerCase()}, {s.false_negative} unmatched {referenceRoleLabel.toLowerCase()}</p>
          <dl className="annotation-agreement-metrics"><MetricValue label="Precision" value={s.precision} reasons={s.undefined_reasons} name="precision" /><MetricValue label="Recall" value={s.recall} reasons={s.undefined_reasons} name="recall" /><MetricValue label="F1" value={s.f1} reasons={s.undefined_reasons} name="f1" /><MetricValue label="Mean matched IoU" value={s.mean_matched_iou} reasons={s.undefined_reasons} name="mean_matched_iou" /></dl></div>)}
        <p>{instances.split_reference_any_overlap} {referenceRoleLabel.toLowerCase()} IDs overlap multiple {predictionRoleLabel.toLowerCase()} objects, {instances.merge_prediction_any_overlap} {predictionRoleLabel.toLowerCase()} IDs overlap multiple {referenceRoleLabel.toLowerCase()} objects.</p></>}
      <p className="annotation-agreement-note">Agreement describes these declared annotations on the comparison crop. It does not establish biological ground truth or accuracy.</p>
    </section>;
  } catch (e) { return <p role="alert">{failure(e)}</p>; }
}

// Discovery is bound to an immutable prediction/grid; it never freezes the live canvas implicitly.
type Candidates = Binding & { source_annotations_revision: number; offset: number; total: number;
  candidates: { id: string; kind: "polygon" | "rectangle"; z: number; t: number; point_count: number }[] };
function isMaskCandidate(r: ResearchResult, source: ResearchSource): boolean {
  return r.schema === "loci.research-result/v1" && r.source_id === source.id && r.source_sha256 === source.sha256 &&
    PARENTS.has(r.kind) && r.geometry?.axes === "YX" && r.selection?.level === 0 && isId(r.id) && isSha(r.revision_hash) &&
    isSha(r.arrays?.image?.sha256) && isSha(r.arrays?.labels?.sha256);
}

// Discovery only. Full agreement validation still checks both immutable inputs.
export function canCompareMasks(
  results: ResearchResult[],
  source: ResearchSource,
  options?: { allowCrossChannel?: boolean },
): boolean {
  const allowCrossChannel = Boolean(
    options?.allowCrossChannel &&
      source.source_kind === "native" &&
      (source.metadata.sample_semantics ?? "none") === "none" &&
      (source.metadata.dimensions?.c ?? 1) > 1,
  );
  const grids = new Set<string>();
  for (const result of results) {
    if (!isMaskCandidate(result, source)) continue;
    const plane = resolvedSelection(result);
    if (!plane) continue;
    const keyPlane = allowCrossChannel ? withoutChannel(plane)! : plane;
    const grid = JSON.stringify([Object.keys(keyPlane).sort().map(k => [k, keyPlane[k]]),
      result.arrays!.labels.shape, result.geometry]);
    if (grids.has(grid)) return true;
    grids.add(grid);
  }
  return false;
}

export function ResearchAnnotationEvaluationPanel({
  api, snapshot, source, selectedResult, predictionRef, boundAgreement, activeDifference, showingParentRole, active, busy, workingBytes, onBusyChange, onPublished, onInspect, onLocateDifference, onEditDifference, onReturnToAgreement,
}: {
  api: ResearchDesktopApi; snapshot: ResearchSnapshot; source: ResearchSource; selectedResult: ResearchResult | null;
  predictionRef?: React.Ref<HTMLSelectElement>;
  boundAgreement?: ResearchResult | null; activeDifference?: AgreementDifferenceTarget | null; showingParentRole?: AgreementDifferenceRole | null;
  active: boolean; busy: boolean; workingBytes: number; onBusyChange: (value: boolean) => void; onPublished: (result: ResearchResult) => Promise<void>;
  onInspect?: Inspect; onLocateDifference?: (request: AgreementLocateRequest) => Promise<void> | void; onEditDifference?: () => void;
  onReturnToAgreement?: () => void;
}) {
  const candidates = snapshot.results.filter(r => isMaskCandidate(r, source));
  const [predictionKey, setPrediction] = useState(""), [referenceKey, setReference] = useState("");
  const [allowCrossChannel, setAllowCrossChannel] = useState(false);
  const [semantics, setSemantics] = useState<Semantics>("instances"), [thresholdText, setThresholdText] = useState("0.5"), [declaration, setDeclaration] = useState("");
  const [discovery, setDiscovery] = useState<Candidates | null>(null), [annotationIds, setAnnotationIds] = useState<string[]>([]), [coverage, setCoverage] = useState("");
  const [pending, setPending] = useState(false), [error, setError] = useState("");
  const prediction = candidates.find((r) => key(r) === predictionKey), reference = candidates.find((r) => key(r) === referenceKey);
  const thresholds = thresholdText.split(",").map((s) => s.trim()).map((s) => /^[+]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:e[+-]?[0-9]+)?$/iu.test(s) ? Number(s) : NaN);
  const validThresholds = thresholds.length > 0 && thresholds.length <= 8 && thresholds.every((v, i) => Number.isFinite(v) && v > 0 && v <= 1 && (!i || v > thresholds[i - 1]));
  const semanticsReason = (r: ResearchResult | undefined) => r && semantics === "instances" && (r.kind === "tissue-model-regions" || Boolean(r.tissue_model))
    ? "Tissue compartment regions require foreground-region semantics. Choose Foreground region or an object-instance label mask." :
    r?.kind === "annotation-reference" && (r as AnnotatedResult).annotation_reference && ((r as AnnotatedResult).annotation_reference as ReferenceRecord).semantics !== semantics
      ? "The frozen reference has different semantics. Match its declared semantics or save another reference." :
      r && !resolvedSelection(r)
        ? "This mask does not declare one unambiguous scalar source channel and cannot be compared on a single channel grid." : "";
  const ineligible = semanticsReason(prediction) || semanticsReason(reference);
  const predictionSelection = resolvedSelection(prediction), referenceSelection = resolvedSelection(reference);
  const supportsCrossChannel = source.source_kind === "native" &&
    (source.metadata.sample_semantics ?? "none") === "none" &&
    (source.metadata.dimensions?.c ?? 1) > 1;
  const distinctChannelSameGrid = Boolean(
    supportsCrossChannel &&
      prediction &&
      reference &&
      predictionSelection &&
      referenceSelection &&
      predictionSelection.c !== referenceSelection.c &&
      sameSpatialGrid(predictionSelection, referenceSelection) &&
      same(prediction.geometry, reference.geometry) &&
      same(prediction.arrays?.labels?.shape, reference.arrays?.labels?.shape),
  );
  const crossChannelEnabled = distinctChannelSameGrid && allowCrossChannel;
  const gridMismatch = Boolean(
    prediction &&
      reference &&
      predictionSelection &&
      referenceSelection &&
      !crossChannelEnabled &&
      (!same(predictionSelection, referenceSelection) || !same(prediction.geometry, reference.geometry) || !same(prediction.arrays?.labels?.shape, reference.arrays?.labels?.shape)),
  );
  const identity = JSON.stringify([snapshot.project.project_id, source.id, source.sha256, candidates.map((r) => [r.id, r.revision_hash, r.arrays, r.selection, r.channel_mapping, r.geometry]), predictionKey, referenceKey, allowCrossChannel, semantics, thresholdText, declaration, coverage, annotationIds, workingBytes]);
  const current = useRef({ identity, api, active }); current.current = { identity, api, active };
  const mounted = useRef(true), running = useRef(false);
  const created = useRef<string | null>(null);
  useEffect(() => { setPrediction(""); setReference(""); setAllowCrossChannel(false); setDiscovery(null); setAnnotationIds([]); setDeclaration(""); setCoverage(""); setError(""); }, [snapshot.project.project_id, source.id, source.sha256]);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const discoveryValid = discovery?.result_id === prediction?.id && discovery?.revision_hash === prediction?.revision_hash;
  async function perform(operation: "annotation_evaluation_run" | "annotation_reference_run" | "annotation_reference_candidates", discoveryOffset = 0) {
    if (!prediction || !active || busy || running.current) return;
    const started = identity, used = api, parent = prediction;
    const live = () => mounted.current && current.current.active && current.current.identity === started && current.current.api === used;
    const request = operation === "annotation_evaluation_run" ? { result_id: parent.id, revision_hash: parent.revision_hash,
      reference: { result_id: reference!.id, revision_hash: reference!.revision_hash }, semantics, iou_thresholds: semantics === "instances" ? thresholds : [], reference_declaration: declaration.trim(), working_bytes: workingBytes,
      ...(crossChannelEnabled ? { allow_cross_channel: true } : {}) }
      : operation === "annotation_reference_run" ? { result_id: parent.id, revision_hash: parent.revision_hash, source_annotations_revision: discovery!.source_annotations_revision,
        annotation_ids: annotationIds, semantics, coverage_declaration: coverage.trim(), working_bytes: workingBytes }
        : { result_id: parent.id, revision_hash: parent.revision_hash, offset: discoveryOffset, limit: 100 };
    running.current = true; setPending(true); setError(""); onBusyChange(true);
    try {
      const response = await used.execute(operation, request);
      if (!live()) return;
      if (operation === "annotation_reference_candidates") {
        const d = response as Candidates;
        if (!d || d.result_id !== parent.id || d.revision_hash !== parent.revision_hash ||
            !count(d.source_annotations_revision) || d.source_annotations_revision < 1 || !count(d.offset) || d.offset !== discoveryOffset || !count(d.total) ||
            !Array.isArray(d.candidates) || d.candidates.length !== Math.min(100, Math.max(0, d.total - d.offset)) ||
            !d.candidates.every((a) => isId(a.id) && ["polygon", "rectangle"].includes(a.kind) && count(a.z) && count(a.t) && a.z === parent.selection?.z && a.t === parent.selection?.t && count(a.point_count) && a.point_count >= 3) ||
            new Set(d.candidates.map((a) => a.id)).size !== d.candidates.length ||
            (discoveryOffset > 0 && discovery?.source_annotations_revision !== d.source_annotations_revision)) throw new Error("Annotation discovery does not match this exact source and result revision. Reload the annotations.");
        setDiscovery(d); if (discovery?.source_annotations_revision !== d.source_annotations_revision) setAnnotationIds([]); return;
      }
      const responseRecord = response as { result: AnnotatedResult; job: ResearchJob; annotation_evaluation?: unknown; annotation_reference?: unknown };
      const r = responseRecord.result, job = responseRecord.job;
      if (!r || !isId(r.id) || !isSha(r.revision_hash) || r.id === parent.id || r.kind !== (operation === "annotation_evaluation_run" ? "annotation-agreement" : "annotation-reference") ||
          r.parent_id !== parent.id || r.source_id !== source.id || r.source_sha256 !== source.sha256 || !same(resolvedSelection(r), resolvedSelection(parent)) || !same(r.geometry, parent.geometry) ||
          r.arrays?.image?.sha256 !== parent.arrays?.image?.sha256 || !job || !isId(job.id) || job.operation !== operation || job.state !== "succeeded" || job.owner ||
          !same(job.request, { source_id: source.id, task_request: request }) || !same(job.result_ids, [r.id])) throw new Error("The operation did not return the exact completed job and input revision. Inspect Jobs before retrying.");
      if (operation === "annotation_evaluation_run") {
        const summary = checkedAgreement(r.annotation_evaluation, r);
        if (!same(summary, responseRecord.annotation_evaluation) || summary.inputs.prediction.result_id !== parent.id || summary.inputs.prediction.revision_hash !== parent.revision_hash ||
            summary.inputs.reference.result_id !== reference!.id || summary.inputs.reference.revision_hash !== reference!.revision_hash || summary.inputs.reference.labels_sha256 !== reference!.arrays?.labels?.sha256 ||
            r.arrays?.labels?.sha256 !== parent.arrays?.labels?.sha256 || summary.semantics !== semantics || summary.reference_declaration !== declaration.trim() ||
            !same(summary.metrics.instances?.scores.map((s) => s.iou_threshold) ?? [], semantics === "instances" ? thresholds : [])) throw new Error("The saved agreement differs from the chosen inputs or settings. Reload the exact revisions.");
      } else {
        const record = r.annotation_reference as ReferenceRecord | undefined;
        if (!record || record.schema !== "loci.annotation-reference/v1" || record.semantics !== semantics || record.source_annotations_revision !== discovery!.source_annotations_revision ||
            record.coverage_declaration !== coverage.trim() || !isSha(record.labels_sha256) || !isSha(record.snapshot_sha256) || record.labels_sha256 !== r.arrays?.labels?.sha256 ||
            !same(record, responseRecord.annotation_reference)) throw new Error("The frozen reference differs from the selected annotation revision. Reload the source annotations.");
      }
      if (operation === "annotation_reference_run") setReference(key(r));
      else created.current = key(r);
      await onPublished(r);
    } catch (e) { if (live()) { setError(failure(e)); if (operation === "annotation_reference_candidates") { setDiscovery(null); setAnnotationIds([]); } } }
    finally { running.current = false; if (mounted.current) setPending(false); onBusyChange(false); }
  }
  const disabled = busy || pending || !active;

  const saved = selectedResult?.kind === "annotation-agreement" && selectedResult.source_id === source.id && selectedResult.source_sha256 === source.sha256
    ? selectedResult
    : boundAgreement?.kind === "annotation-agreement" && boundAgreement.source_id === source.id && boundAgreement.source_sha256 === source.sha256
      ? boundAgreement
      : null;
  const options = candidates.map((r) => <option key={key(r)} value={key(r)}>{maskChoiceTitle(r)}, {r.id.slice(0, 8)}, rev {r.revision_hash.slice(0, 8)}</option>);
  return <section className="research-panel research-annotation-evaluation" aria-label="Annotation agreement">
    <h2>Annotation agreement</h2><p>Compare two saved masks on the same source, crop and plane. Choose what the labels mean and declare the reference coverage.</p>
    <label>Prediction mask<select ref={predictionRef} aria-label="Prediction mask" value={prediction ? predictionKey : ""} disabled={disabled} onChange={(e) => { setPrediction(e.target.value); setDiscovery(null); setAnnotationIds([]); setError(""); }}><option value="">Choose a saved prediction…</option>{options}</select></label>
    <label>Label meaning<select value={semantics} disabled={disabled} onChange={(e) => setSemantics(e.target.value as Semantics)}><option value="instances">Object instances</option><option value="foreground-region">Foreground region</option></select></label>
    <p className="annotation-agreement-note">{semantics === "instances" ? "Each positive label ID is one declared instance, including disconnected pixels. No biological identity is inferred." : "All positive labels form one foreground region. Instance identity is discarded for this comparison."}</p>
    {!candidates.length && <p>No eligible saved 2D masks on this source. Save or import a level-zero single-plane label result first; 3D and agreement derivatives cannot be compared here.</p>}
    <label>Saved reference mask<select aria-label="Saved reference mask" value={reference ? referenceKey : ""} disabled={disabled} onChange={(e) => { setReference(e.target.value); setError(""); }}><option value="">Choose a declared reference…</option>{options}</select></label>
    {prediction && <ExactLink role="Prediction" target={{ result_id: prediction.id, revision_hash: prediction.revision_hash }} onInspect={onInspect} />}
    {reference && <ExactLink role="Reference" target={{ result_id: reference.id, revision_hash: reference.revision_hash }} onInspect={onInspect} />}
    {semantics === "instances" && <label>Inclusive IoU thresholds<input aria-label="Inclusive IoU thresholds" value={thresholdText} disabled={disabled} onChange={(e) => setThresholdText(e.target.value)} aria-invalid={!validThresholds} /><small>1–8 increasing values in (0, 1], separated by commas. A pair at the threshold is eligible.</small></label>}
    {semantics === "instances" && !validThresholds && <p role="alert">Enter increasing IoU thresholds above 0 and at most 1, for example 0.5, 0.75.</p>}
    <label>Reference and coverage declaration<textarea maxLength={2048} value={declaration} disabled={disabled} onChange={(e) => setDeclaration(e.target.value)} placeholder="Who or what supplied the reference, and what does its coverage include within this crop?" /></label>
    {ineligible && <p role="alert">{ineligible}</p>}
    {distinctChannelSameGrid && (
      <label className="research-check">
        <input type="checkbox" checked={allowCrossChannel} disabled={disabled} onChange={(e) => setAllowCrossChannel(e.target.checked)} />
        Allow cross-channel comparison on this shared native grid (Ch {Number(predictionSelection?.c) + 1} vs Ch {Number(referenceSelection?.c) + 1}; does not establish biological co-registration)
      </label>
    )}
    {gridMismatch && <p role="alert">These masks have different crop, channel, plane or calibrated geometry. Choose masks saved on the same exact grid; alignment is never inferred.</p>}
    <button type="button" className="primary" disabled={disabled || !prediction || !reference || Boolean(ineligible || gridMismatch) || !declaration.trim() || (semantics === "instances" && !validThresholds)} onClick={() => void perform("annotation_evaluation_run")}><Layers size={15} aria-hidden="true" />{pending ? "Working…" : "Compare saved annotations"}</button>
    <details className="annotation-reference-create"><summary>Freeze source annotations as a reference</summary><p>Save explicit closed polygons or rectangles on the prediction’s exact crop and Z/T plane. The saved reference retains this annotation revision and coverage declaration.</p>
      <button type="button" disabled={disabled || !prediction} onClick={() => void perform("annotation_reference_candidates")}>Find eligible source annotations</button>
      {discoveryValid && discovery && <><p>Source annotation revision {discovery.source_annotations_revision}</p>
        {!discovery.total && <p>No closed annotations are available on this comparison grid. Draw and save a polygon or rectangle within its crop, then refresh this list.</p>}
        <fieldset disabled={disabled}><legend>Annotations to freeze</legend>{discovery.candidates.map((a) => <label key={a.id}><input type="checkbox" checked={annotationIds.includes(a.id)}  onChange={(e) => setAnnotationIds((ids) => e.target.checked ? [...ids, a.id] : ids.filter((id) => id !== a.id))} />{a.kind}, {a.id.slice(0, 8)}</label>)}</fieldset>
        {discovery.total > 100 && <div className="annotation-agreement-actions"><button type="button" disabled={disabled || discovery.offset === 0} onClick={() => void perform("annotation_reference_candidates", Math.max(0, discovery.offset - 100))}>Previous annotations</button><span>{discovery.offset + 1}–{discovery.offset + discovery.candidates.length} of {discovery.total}</span><button type="button" disabled={disabled || discovery.offset + discovery.candidates.length >= discovery.total} onClick={() => void perform("annotation_reference_candidates", discovery.offset + 100)}>Next annotations</button></div>}
        <p>{annotationIds.length} selected across annotation pages.</p>
        <label>Frozen reference coverage<textarea maxLength={2048} value={coverage} onChange={(e) => setCoverage(e.target.value)} disabled={disabled} placeholder="Describe the selected annotations and the coverage they establish within this crop." /></label>
        <button type="button" disabled={disabled || !annotationIds.length || !coverage.trim()} onClick={() => void perform("annotation_reference_run")}><Snowflake size={15} aria-hidden="true" />Freeze selected reference</button></>}
    </details>
    <p className="annotation-agreement-note">Working memory limit: <ScientificNumber value={workingBytes / 1024 ** 2} /> MiB. Use a smaller comparison crop if this limit is exceeded.</p>
    {error && <p role="alert">{error}</p>}
    {saved && (
      <AnnotationAgreementSummary
        summaryRef={node => {
          // The navigation snapshot initially has only bindings. Wait for the verified report.
          if (!node || !active || key(saved) !== created.current) return;
          created.current = null;
          node.focus({ preventScroll: true });
          node.scrollIntoView?.({ block: "start" });
        }}
        key={`${snapshot.project.project_id}:${key(saved)}`}
        result={saved}
        api={api}
        snapshot={snapshot}
        activeDifference={activeDifference}
        showingParentRole={showingParentRole}
        busy={busy}
        onInspect={onInspect}
        onLocateDifference={onLocateDifference}
        onEditDifference={onEditDifference}
        onReturnToAgreement={onReturnToAgreement}
      />
    )}
  </section>;
}
