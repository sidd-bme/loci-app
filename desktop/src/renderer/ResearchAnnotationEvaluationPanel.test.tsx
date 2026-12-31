// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResearchDesktopApi, ResearchResult, ResearchSnapshot, ResearchSource } from "../shared/research-contracts";
import { AnnotationAgreementSummary, canCompareMasks, ResearchAnnotationEvaluationPanel } from "./ResearchAnnotationEvaluationPanel";
import { channelTag } from "./AgreementRanking";

afterEach(cleanup);

it("shortens only auto-generated names that repeat their channel number", () => {
  expect(channelTag({ index: 0, name: "1: Channel 1" })).toBe("Channel 1");
  expect(channelTag({ index: 1, name: "Channel 1" })).toBe("Ch 2 (Channel 1)");
  expect(channelTag({ index: 2, name: "3: DAPI" })).toBe("Ch 3 (3: DAPI)");
});

const source = { id: "a".repeat(32), sha256: "b".repeat(64), name: "Generated annotation fixture", metadata: {} } as ResearchSource;
const selection = { x: 2, y: 3, width: 10, height: 8, c: 1, z: 0, t: 0, level: 0 };
const parent: ResearchResult = { schema: "loci.research-result/v1", id: "c".repeat(32), revision_hash: "d".repeat(64), source_id: source.id, source_sha256: source.sha256,
  kind: "segmentation", created_at: "2026-11-06", object_count: 2, selection, geometry: { axes: "YX", unit: "pixel", frame: "source", affine: [[1, 0, 2], [0, 1, 3], [0, 0, 1]] },
  arrays: { image: { sha256: "e".repeat(64), shape: [8, 10], dtype: "uint8" }, labels: { sha256: "f".repeat(64), shape: [8, 10], dtype: "uint32" } } };
const reference: ResearchResult = { ...parent, id: "1".repeat(32), revision_hash: "2".repeat(64), arrays: { ...parent.arrays, labels: { ...parent.arrays!.labels, sha256: "3".repeat(64) } } };
const declaration = "Manual reference covers the entire saved comparison crop.";
const request = { result_id: parent.id, revision_hash: parent.revision_hash, reference: { result_id: reference.id, revision_hash: reference.revision_hash }, semantics: "instances", iou_thresholds: [0.5], reference_declaration: declaration, working_bytes: 16 * 1024 ** 2 };
function agreement() { return { schema: "loci.annotation-agreement/v1", semantics: "instances", reference_declaration: declaration,
  inputs: { prediction: { result_id: parent.id, revision_hash: parent.revision_hash, labels_sha256: parent.arrays!.labels.sha256! }, reference: { result_id: reference.id, revision_hash: reference.revision_hash, labels_sha256: reference.arrays!.labels.sha256! } },
  metrics: { schema: "loci.annotation-agreement-kernel/v1", semantics: "instances", region: { prediction_pixels: 4, reference_pixels: 4, intersection_pixels: 4, union_pixels: 4, iou: 1 as number | null, dice: 1 as number | null, undefined_reasons: {} as Record<string, string> },
    instances: { prediction_count: 2, reference_count: 2, count_error_signed: 0, count_error_absolute: 0, count_error_relative: 0 as number | null, undefined_reasons: {} as Record<string, string>, split_reference_any_overlap: 0, merge_prediction_any_overlap: 0,
      scores: [{ iou_threshold: 0.5, true_positive: 2, false_positive: 0, false_negative: 0, precision: 1 as number | null, recall: 1 as number | null, f1: 1 as number | null, mean_matched_iou: 1 as number | null, undefined_reasons: {} as Record<string, string>, matches_count: 2, changed_matches_count: 0, unmatched_reference_count: 0, unmatched_prediction_count: 0 }] } } }; }
function saved(record = agreement()): ResearchResult & { annotation_evaluation: ReturnType<typeof agreement> } { return { ...parent, id: "4".repeat(32), revision_hash: "5".repeat(64), parent_id: parent.id, kind: "annotation-agreement", arrays: { ...parent.arrays, reference_labels: reference.arrays!.labels }, annotation_evaluation: record }; }
function response() { const result = saved(); return { result, annotation_evaluation: result.annotation_evaluation,
  job: { id: "6".repeat(32), operation: "annotation_evaluation_run", state: "succeeded", request: { source_id: source.id, task_request: request }, result_ids: [result.id] } }; }
function setup() {
  const execute = vi.fn().mockResolvedValue(response());
  const props = { api: { execute } as unknown as ResearchDesktopApi, snapshot: { project: { project_id: "7".repeat(32) }, results: [parent, reference], sources: [source] } as ResearchSnapshot,
    source, selectedResult: null as ResearchResult | null, active: true, busy: false, workingBytes: 16 * 1024 ** 2,
    onBusyChange: vi.fn(), onPublished: vi.fn().mockResolvedValue(undefined), onInspect: vi.fn() };
  return { ...render(<ResearchAnnotationEvaluationPanel {...props} />), props, execute };
}
function choose() {
  fireEvent.change(screen.getByLabelText("Prediction mask"), { target: { value: `${parent.id}:${parent.revision_hash}` } });
  fireEvent.change(screen.getByLabelText("Saved reference mask"), { target: { value: `${reference.id}:${reference.revision_hash}` } });
  fireEvent.change(screen.getByLabelText("Reference and coverage declaration"), { target: { value: declaration } });
}
function discovery() { return { result_id: parent.id, revision_hash: parent.revision_hash, source_annotations_revision: 3, offset: 0, total: 1, candidates: [{ id: "8".repeat(32), kind: "polygon", z: 0, t: 0, point_count: 4 }] }; }
describe("Exact saved annotation comparison", () => {
  it("lands on the submitted agreement only after its exact report has loaded", async () => {
    const v = setup();
    choose();
    fireEvent.click(screen.getByRole("button", { name: "Compare saved annotations" }));
    await waitFor(() => expect(v.props.onPublished).toHaveBeenCalledOnce());
    const result = saved();
    const entry = { ...result, annotation_evaluation: undefined, annotation_agreement_inputs: result.annotation_evaluation.inputs };
    let finish!: (reply: unknown) => void;
    v.execute.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    v.rerender(<ResearchAnnotationEvaluationPanel {...v.props} selectedResult={entry} />);
    expect(screen.getByText(/Verifying saved annotation agreement/)).toBeVisible();
    expect(screen.queryByRole("region", { name: "Saved annotation agreement" })).toBeNull();
    await act(async () => finish({ result_id: result.id, revision_hash: result.revision_hash,
      annotation_evaluation: result.annotation_evaluation }));
    expect(screen.getByRole("region", { name: "Saved annotation agreement" })).toHaveFocus();
    const other = screen.getByLabelText("Prediction mask");
    other.focus();
    v.rerender(<ResearchAnnotationEvaluationPanel {...v.props} selectedResult={{ ...entry }} />);
    expect(other).toHaveFocus();
  });
  it("requires declarations and submits exact revisions and inclusive thresholds", async () => {
    const v = setup(), run = screen.getByRole("button", { name: "Compare saved annotations" }); expect(run).toBeDisabled(); choose(); fireEvent.click(run);
    await waitFor(() => expect(v.props.onPublished).toHaveBeenCalledWith(response().result)); expect(v.execute).toHaveBeenCalledExactlyOnceWith("annotation_evaluation_run", request); expect(v.props.onBusyChange.mock.calls).toEqual([[true], [false]]);
  });
  it.each(["unfinished", "revision", "request", "source", "result list", "job source", "flat request", "missing source", "extra envelope key"])("refuses incorrect %s bindings", async (change) => {
    const v = setup(), value = response();
    if (change === "unfinished") value.job.state = "running";
    if (change === "revision") value.result.annotation_evaluation.inputs.reference.revision_hash = "9".repeat(64);
    if (change === "request") value.job.request.task_request = { ...request, working_bytes: 1024 ** 2 };
    if (change === "job source") value.job.request.source_id = "9".repeat(32);
    if (change === "flat request") Object.assign(value.job, { request });
    if (change === "missing source") Object.assign(value.job, { request: { task_request: request } });
    if (change === "extra envelope key") Object.assign(value.job.request, { unexpected: true });
    if (change === "source") value.result.source_id = "9".repeat(32);
    if (change === "result list") value.job.result_ids = [parent.id];
    v.execute.mockResolvedValueOnce(value); choose(); fireEvent.click(screen.getByRole("button", { name: "Compare saved annotations" })); expect(await screen.findByRole("alert")).toBeVisible(); expect(v.props.onPublished).not.toHaveBeenCalled();
  });
  it.each(["inactive", "study", "revision"])("ignores delayed completions after %s changes", async (change) => {
    const v = setup(); let settle!: (v: unknown) => void; v.execute.mockImplementationOnce(() => new Promise((resolve) => { settle = resolve; })); choose(); fireEvent.click(screen.getByRole("button", { name: "Compare saved annotations" }));
    v.rerender(<ResearchAnnotationEvaluationPanel {...v.props} active={change !== "inactive"} snapshot={change === "study" ? { ...v.props.snapshot, project: { ...v.props.snapshot.project, project_id: "9".repeat(32) } } : change === "revision" ? { ...v.props.snapshot, results: [{ ...parent, revision_hash: "9".repeat(64) }, reference] } : v.props.snapshot} />);
    await act(async () => { settle(response()); }); expect(v.props.onPublished).not.toHaveBeenCalled(); expect(v.props.onBusyChange).toHaveBeenLastCalledWith(false);
  });
  it("blocks invalid threshold drafts, mismatched grids and tissue instance semantics", () => {
    const v = setup(); choose(); const run = screen.getByRole("button", { name: "Compare saved annotations" });
    fireEvent.change(screen.getByLabelText("Inclusive IoU thresholds"), { target: { value: "0.5, NaN" } }); expect(run).toBeDisabled(); expect(v.execute).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Inclusive IoU thresholds"), { target: { value: "0.5" } });
    v.rerender(<ResearchAnnotationEvaluationPanel {...v.props} snapshot={{ ...v.props.snapshot, results: [parent, { ...reference, selection: { ...selection, c: 0 } }] }} />); expect(run).toBeDisabled(); expect(screen.getByText(/different crop, channel/)).toBeVisible();
    v.rerender(<ResearchAnnotationEvaluationPanel {...v.props} snapshot={{ ...v.props.snapshot, results: [{ ...parent, kind: "tissue-model-regions" }, reference] }} />); expect(run).toBeDisabled(); expect(screen.getByText(/Tissue compartment regions require/)).toBeVisible();
  });
  it("retains actionable backend budget errors without publishing", async () => {
    const v = setup(); v.execute.mockRejectedValueOnce(new Error("Annotation operation exceeds aggregate working-memory budget before decode")); choose(); fireEvent.click(screen.getByRole("button", { name: "Compare saved annotations" })); expect(await screen.findByRole("alert")).toHaveTextContent("working-memory budget"); expect(v.props.onPublished).not.toHaveBeenCalled();
  });
  it.each(["exact", "wrong source", "tampered nested request", "flat request", "missing source", "extra envelope key"])("validates the %s job envelope when freezing explicit source annotations", async (change) => {
    const v = setup(); choose(); fireEvent.click(screen.getByText("Freeze source annotations as a reference")); v.execute.mockResolvedValueOnce(discovery()); fireEvent.click(screen.getByRole("button", { name: "Find eligible source annotations" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "polygon, 88888888" })); fireEvent.change(screen.getByLabelText("Frozen reference coverage"), { target: { value: declaration } });
    const req = { result_id: parent.id, revision_hash: parent.revision_hash, source_annotations_revision: 3, annotation_ids: ["8".repeat(32)], semantics: "instances", coverage_declaration: declaration, working_bytes: 16 * 1024 ** 2 };
    const record = { schema: "loci.annotation-reference/v1", semantics: "instances", source_annotations_revision: 3, coverage_declaration: declaration, labels_sha256: "9".repeat(64), snapshot_sha256: "0".repeat(64), annotation_count: 1 };
    const result = { ...parent, id: "0".repeat(32), revision_hash: "1".repeat(64), parent_id: parent.id, kind: "annotation-reference", arrays: { ...parent.arrays, labels: { ...parent.arrays!.labels, sha256: record.labels_sha256 } }, annotation_reference: record };
    const job = { id: "2".repeat(32), operation: "annotation_reference_run", state: "succeeded", request: { source_id: source.id, task_request: req }, result_ids: [result.id] };
    if (change === "wrong source") job.request.source_id = "9".repeat(32);
    if (change === "tampered nested request") job.request.task_request = { ...req, source_annotations_revision: 4 };
    if (change === "flat request") Object.assign(job, { request: req });
    if (change === "missing source") Object.assign(job, { request: { task_request: req } });
    if (change === "extra envelope key") Object.assign(job.request, { unexpected: true });
    v.execute.mockResolvedValueOnce({ result, annotation_reference: record, job }); fireEvent.click(screen.getByRole("button", { name: "Freeze selected reference" }));
    if (change === "exact") await waitFor(() => expect(v.props.onPublished).toHaveBeenCalledExactlyOnceWith(result));
    else {
      expect(await screen.findByRole("alert")).toHaveTextContent("exact completed job and input revision");
      expect(v.props.onPublished).not.toHaveBeenCalled();
    }
    expect(v.props.onBusyChange).toHaveBeenLastCalledWith(false);
    expect(v.execute).toHaveBeenNthCalledWith(1, "annotation_reference_candidates", { result_id: parent.id, revision_hash: parent.revision_hash, offset: 0, limit: 100 }); expect(v.execute).toHaveBeenNthCalledWith(2, "annotation_reference_run", req);
  });
  it("refuses unbound discovery and shows a useful empty source state", async () => {
    const v = setup(); choose(); fireEvent.click(screen.getByText("Freeze source annotations as a reference")); v.execute.mockResolvedValueOnce({ ...discovery(), revision_hash: "9".repeat(64) }); fireEvent.click(screen.getByRole("button", { name: "Find eligible source annotations" })); expect(await screen.findByRole("alert")).toHaveTextContent("does not match"); expect(screen.queryByRole("checkbox")).not.toBeInTheDocument();
    v.execute.mockResolvedValueOnce({ ...discovery(), total: 0, candidates: [] }); fireEvent.click(screen.getByRole("button", { name: "Find eligible source annotations" })); expect(await screen.findByText(/No closed annotations are available/)).toBeVisible();
  });
  it("uses an empty threshold list for foreground comparison without inferring instances", async () => {
    const v = setup(); choose(); fireEvent.change(screen.getByLabelText("Label meaning"), { target: { value: "foreground-region" } });
    v.execute.mockRejectedValueOnce(new Error("fixture stops after checking request")); fireEvent.click(screen.getByRole("button", { name: "Compare saved annotations" }));
    await screen.findByRole("alert"); expect(v.execute).toHaveBeenCalledWith("annotation_evaluation_run", { ...request, semantics: "foreground-region", iou_thresholds: [] });
    expect(screen.queryByLabelText("Inclusive IoU thresholds")).not.toBeInTheDocument();
  });
  it("retains explicit source-annotation selections across bound discovery pages", async () => {
    const v = setup(); choose(); fireEvent.click(screen.getByText("Freeze source annotations as a reference"));
    const candidates = Array.from({ length: 100 }, (_, i) => ({ ...discovery().candidates[0], id: (i + 100).toString(16).padStart(32, "0") }));
    v.execute.mockResolvedValueOnce({ ...discovery(), total: 101, candidates }); fireEvent.click(screen.getByRole("button", { name: "Find eligible source annotations" }));
    fireEvent.click((await screen.findAllByRole("checkbox"))[0]);
    v.execute.mockResolvedValueOnce({ ...discovery(), offset: 100, total: 101 }); fireEvent.click(screen.getByRole("button", { name: "Next annotations" }));
    fireEvent.click(await screen.findByRole("checkbox", { name: "polygon, 88888888" })); expect(screen.getByText("2 selected across annotation pages.")).toBeVisible();
    expect(v.execute).toHaveBeenLastCalledWith("annotation_reference_candidates", { result_id: parent.id, revision_hash: parent.revision_hash, offset: 100, limit: 100 });
  });

  it("offers controlled-method parents with additional retained arrays", () => {
    const v = setup(); v.rerender(<ResearchAnnotationEvaluationPanel {...v.props} snapshot={{ ...v.props.snapshot, results: [{ ...parent, kind: "controlled-method", arrays: { ...parent.arrays, method_values: { sha256: "9".repeat(64), shape: [2] } } }, reference] }} />);
    choose(); expect(screen.getByRole("button", { name: "Compare saved annotations" })).toBeEnabled();
  });

  it("aligns single-channel model-segmentation without selection.c in both role orders and blocks multi-channel or mismatched models", async () => {
    const { c: _omitted, ...modelSelection } = selection;
    const modelParent: ResearchResult = {
      ...parent,
      kind: "model-segmentation",
      selection: modelSelection as ResearchResult["selection"],
      channel_mapping: [{ model_input_index: 0, model_channel: "nuclei", package_source_slot: 0, source_channel: 1 }],
    };
    const classicalRef: ResearchResult = { ...reference, kind: "adaptive-segmentation" };
    const v = setup();
    // Order 1: prediction=model-segmentation (no c), reference=adaptive-segmentation (c=1)
    v.rerender(<ResearchAnnotationEvaluationPanel {...v.props} snapshot={{ ...v.props.snapshot, results: [modelParent, classicalRef] }} />);
    choose();
    expect(screen.getByRole("button", { name: "Compare saved annotations" })).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "Compare saved annotations" }));
    await waitFor(() => expect(v.props.onPublished).toHaveBeenCalledTimes(1));

    // Order 2: prediction=adaptive-segmentation (c=1), reference=model-segmentation (no c)
    const swappedModel: ResearchResult = {
      ...reference,
      kind: "model-segmentation",
      selection: modelSelection as ResearchResult["selection"],
      channel_mapping: [{ model_input_index: 0, model_channel: "nuclei", package_source_slot: 0, source_channel: 1 }],
    };
    v.rerender(<ResearchAnnotationEvaluationPanel {...v.props} snapshot={{ ...v.props.snapshot, results: [{ ...parent, kind: "adaptive-segmentation" }, swappedModel] }} />);
    expect(screen.getByRole("button", { name: "Compare saved annotations" })).toBeEnabled();

    // Negative: model mapped to c=0 vs classical c=1 -> gridMismatch refused
    v.rerender(<ResearchAnnotationEvaluationPanel {...v.props} snapshot={{ ...v.props.snapshot, results: [{ ...modelParent, channel_mapping: [{ model_input_index: 0, model_channel: "nuclei", package_source_slot: 0, source_channel: 0 }] }, classicalRef] }} />);
    expect(screen.getByRole("button", { name: "Compare saved annotations" })).toBeDisabled();
    expect(screen.getByText(/different crop, channel/)).toBeVisible();

    // Negative: multi-channel model mapping -> ambiguous channel refused
    v.rerender(<ResearchAnnotationEvaluationPanel {...v.props} snapshot={{ ...v.props.snapshot, results: [{ ...modelParent, channel_mapping: [{ model_input_index: 0, model_channel: "nuclei", package_source_slot: 0, source_channel: 1 }, { model_input_index: 1, model_channel: "cyto", package_source_slot: 1, source_channel: 0 }] }, classicalRef] }} />);
    expect(screen.getByRole("button", { name: "Compare saved annotations" })).toBeDisabled();
    expect(screen.getByText(/does not declare one unambiguous scalar source channel/)).toBeVisible();
  });

});
describe("Saved agreement inspection", () => {
  it("offers the shortcut only for two comparable masks on the active grid", () => {
    expect(canCompareMasks([parent, reference], source)).toBe(true);
    expect(canCompareMasks([parent, saved()], source)).toBe(false);
    expect(canCompareMasks([parent, { ...reference, source_sha256: "0".repeat(64) }], source)).toBe(false);
    expect(canCompareMasks([parent, { ...reference, selection: { ...selection, c: 0 } }], source)).toBe(false);
    expect(canCompareMasks([parent, { ...reference, selection: { ...selection, t: 1 } }], source)).toBe(false);
    expect(canCompareMasks([parent, { ...reference, geometry: { ...reference.geometry!, unit: "um" } }], source)).toBe(false);
  });

  it("keeps empty metrics undefined with reasons and opens exact parent revisions", () => {
    const r = agreement(), instance = r.metrics.instances, score = instance.scores[0]; Object.assign(r.metrics.region, { prediction_pixels: 0, reference_pixels: 0, intersection_pixels: 0, union_pixels: 0, iou: null, dice: null, undefined_reasons: { iou: "empty-foreground-union", dice: "empty-foreground-union" } });
    Object.assign(instance, { prediction_count: 0, reference_count: 0, count_error_relative: null, undefined_reasons: { count_error_relative: "no-reference-instances" } }); Object.assign(score, { true_positive: 0, matches_count: 0, precision: null, recall: null, f1: null, mean_matched_iou: null, undefined_reasons: { precision: "no-predicted-instances", recall: "no-reference-instances", f1: "no-reference-or-predicted-instances", mean_matched_iou: "no-matches" } });
    const onInspect = vi.fn(); render(<AnnotationAgreementSummary result={saved(r)} onInspect={onInspect} />); expect(screen.getAllByText("empty foreground union")).toHaveLength(2); expect(screen.getByText("no matches")).toBeVisible(); expect(screen.getAllByText("Undefined")).toHaveLength(6); fireEvent.click(screen.getByRole("button", { name: "Inspect reference revision" })); expect(onInspect).toHaveBeenCalledExactlyOnceWith(reference.id, reference.revision_hash);
  });
  it("rejects missing undefined reasons instead of presenting perfect agreement", () => { const r = agreement(); r.metrics.region.iou = null; render(<AnnotationAgreementSummary result={saved(r)} />); expect(screen.getByRole("alert")).toHaveTextContent("inconsistent"); });
  it("loads retained original IDs and rejects mismatched paged report identity", async () => {
    const result = saved(), execute = vi.fn().mockResolvedValue({ result_id: result.id, revision_hash: result.revision_hash, table: "matches", iou_threshold: 0.5, offset: 0, total: 2, rows: [{ reference_label: 7, prediction_label: 42, intersection_pixels: 2, union_pixels: 2, iou: 1 }, { reference_label: 99, prediction_label: 100, intersection_pixels: 2, union_pixels: 2, iou: 1 }] });
    render(<AnnotationAgreementSummary result={result} api={{ execute } as unknown as ResearchDesktopApi} />); fireEvent.click(screen.getByText("Compare measurements and labels")); expect(await screen.findByRole("region", { name: "Saved annotation match rows" })).toBeVisible(); expect(execute).toHaveBeenCalledWith("annotation_evaluation_get", { result_id: result.id, revision_hash: result.revision_hash, table: "matches", threshold_index: 0, offset: 0, limit: 50 }); expect(within(screen.getByRole("table")).getByText("42")).toBeVisible();
    execute.mockResolvedValueOnce({ result_id: result.id, revision_hash: "9".repeat(64), table: "unmatched_reference", iou_threshold: 0.5, offset: 0, total: 0, rows: [] }); fireEvent.change(screen.getByLabelText("Rows"), { target: { value: "unmatched_reference" } }); expect(await screen.findByRole("alert")).toHaveTextContent("does not belong"); expect(screen.queryByRole("table")).not.toBeInTheDocument();
    execute.mockResolvedValueOnce({ result_id: result.id, revision_hash: result.revision_hash,
      table: "unmatched_reference", iou_threshold: 0.5, offset: 0, total: 0, rows: [] });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("No rows recorded for this table and threshold.")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(execute).toHaveBeenCalledTimes(3);
  });
  it("loads the next saved match page without changing threshold or revision", async () => {
    const record = agreement(), instance = record.metrics.instances, score = instance.scores[0];
    Object.assign(record.metrics.region, { prediction_pixels: 52, reference_pixels: 52, intersection_pixels: 52, union_pixels: 52 });
    instance.prediction_count = instance.reference_count = score.true_positive = score.matches_count = 52;
    const result = saved(record), row = (id: number) => ({ reference_label: id, prediction_label: id + 100, intersection_pixels: 1, union_pixels: 1, iou: 1 });
    const execute = vi.fn().mockResolvedValueOnce({ result_id: result.id, revision_hash: result.revision_hash, table: "matches", iou_threshold: 0.5, offset: 0, total: 52, rows: Array.from({ length: 50 }, (_, i) => row(i + 1)) });
    render(<AnnotationAgreementSummary result={result} api={{ execute } as unknown as ResearchDesktopApi} />); fireEvent.click(screen.getByText("Compare measurements and labels")); await screen.findByText("1–50 of 52");
    execute.mockResolvedValueOnce({ result_id: result.id, revision_hash: result.revision_hash, table: "matches", iou_threshold: 0.5, offset: 50, total: 52, rows: [row(51), row(52)] });
    fireEvent.click(screen.getByRole("button", { name: "Next rows" })); expect(await screen.findByText("51–52 of 52")).toBeVisible(); expect(execute).toHaveBeenLastCalledWith("annotation_evaluation_get", { result_id: result.id, revision_hash: result.revision_hash, table: "matches", threshold_index: 0, offset: 50, limit: 50 }); expect(screen.getByRole("button", { name: "Next rows" })).toBeDisabled();
  });

  it("finds unequal footprints first even with no unmatched objects, and keeps the pair when switching sides", async () => {
    const rec = agreement();
    Object.assign(rec.metrics.region, { intersection_pixels: 3, union_pixels: 5, iou: 0.6, dice: 0.75 });
    Object.assign(rec.metrics.instances.scores[0], { changed_matches_count: 1, mean_matched_iou: 0.75 });
    const result = saved(rec);
    const snapshot = { project: { project_id: "7".repeat(32) }, sources: [source], results: [{ ...parent, kind: "external-labels" }, { ...reference, kind: "external-labels" }, result] } as ResearchSnapshot;
    const row = { reference_label: 91, prediction_label: 3, intersection_pixels: 2, union_pixels: 4, iou: 0.5 };
    const execute = vi.fn().mockResolvedValue({ result_id: result.id, revision_hash: result.revision_hash,
      table: "changed_matches", iou_threshold: 0.5, offset: 0, total: 1, rows: [row] });
    const locate = vi.fn();
    render(<AnnotationAgreementSummary result={result} snapshot={snapshot} api={{ execute } as unknown as ResearchDesktopApi} onLocateDifference={locate} />);
    expect(screen.getByText(/2 matched at IoU ≥ 0.5. 1 mask differs/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Show me the differences" }));
    await waitFor(() => expect(locate).toHaveBeenCalledWith(expect.objectContaining({
      table: "changed_matches", label: 3, pairedLabel: 91, index: 0, total: 1, match: row,
    })));
    expect(screen.getByRole("button", { name: "Changed masks (1)" })).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByRole("button", { name: "Mask B" }));
    await waitFor(() => expect(locate).toHaveBeenLastCalledWith(expect.objectContaining({
      table: "changed_matches", label: 91, pairedLabel: 3, role: "reference", match: row,
    })));
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("uses a single order for the visible rows and Next, including after switching to a measurement rank", async () => {
    const result = saved();
    const rows = [90, 17].map((label, i) => ({
      prediction_label: label, reference_label: i + 1, intersection_pixels: 2, union_pixels: 3, iou: 2 / 3,
      measurements: { reference_mean: 18, prediction_mean: i ? 19 : 8, delta_mean: i ? 1 : -10, intensity_unit: "source-intensity" },
    }));
    const execute = vi.fn(async (_: string, request: Record<string, unknown>) => ({
      result_id: result.id, revision_hash: result.revision_hash, table: "matches", iou_threshold: 0.5,
      offset: 0, total: 2, rank_by: request.rank_by,
      ...(request.rank_by === "abs_mean_delta"
        ? { channel: { index: 0, name: "Blue" }, channels: [{ index: 0, name: "Blue" }], rows }
        : { rows: [...rows].reverse() }),
    }));
    const locate = vi.fn();
    render(<AnnotationAgreementSummary result={result} api={{ execute } as unknown as ResearchDesktopApi} onLocateDifference={locate} />);
    fireEvent.click(screen.getByRole("button", { name: "Show me the differences" }));
    await waitFor(() => expect(locate).toHaveBeenCalledWith(expect.objectContaining({ label: 17 })));
    fireEvent.click(screen.getByText("Compare measurements and labels"));
    const table = await screen.findByRole("region", { name: "Saved annotation match rows" });
    expect(within(table).getAllByRole("button", { name: /Locate prediction label/ })[0]).toHaveTextContent("17");
    expect(screen.queryByLabelText("Rank matched rows by")).toBeNull();
    expect(screen.queryByLabelText("Rows")).toBeNull();
    expect(execute).toHaveBeenCalledTimes(1);
    fireEvent.change(screen.getByLabelText("Rank differences by"), { target: { value: "abs_mean_delta" } });
    await waitFor(() => expect(locate).toHaveBeenLastCalledWith(expect.objectContaining({ index: 0, label: 90 })));
    const body = await screen.findByRole("region", { name: "Saved annotation match rows" });
    expect(within(body).getAllByRole("button", { name: /Locate prediction label/ })[0]).toHaveTextContent("90");
    expect(within(body).getByRole("columnheader", { name: "Δ mean" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Next difference" }));
    await waitFor(() => expect(locate).toHaveBeenLastCalledWith(expect.objectContaining({
      index: 1, label: 17, ranking: expect.objectContaining({ by: "abs_mean_delta", channel: { index: 0, name: "Blue" } }),
    })));
    expect(execute).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Hide differences" }));
    expect(await screen.findByLabelText("Rank matched rows by")).toHaveValue("abs_mean_delta");
    expect(screen.queryByLabelText("Rank differences by")).toBeNull();
  });

  function delayedComparison() {
    const record = agreement();
    const { scores } = record.metrics.instances;
    scores.push({ ...scores[0], iou_threshold: 0.75 });
    const result = saved(record);
    const rows = [3, 90].map((label, i) => ({
      prediction_label: label, reference_label: i + 7, intersection_pixels: 2, union_pixels: 2, iou: 1,
      measurements: { prediction_area: 2, reference_area: 2, delta_area: 0, area_unit: "px" },
    }));
    const execute = vi.fn(async (_: string, request: Record<string, unknown>) => ({
      result_id: result.id, revision_hash: result.revision_hash, table: "matches", iou_threshold: 0.5,
      offset: 0, total: 2, rank_by: request.rank_by, rows,
    }));
    const onLocateDifference = vi.fn();
    const props = { result, api: { execute } as unknown as ResearchDesktopApi, onLocateDifference };
    const { rerender } = render(<AnnotationAgreementSummary {...props} />);
    const commit = () => rerender(<AnnotationAgreementSummary {...props} activeDifference={{
      ...onLocateDifference.mock.lastCall![0], targetResultId: parent.id, targetRevisionHash: parent.revision_hash,
      pointIndex: [3, 4], sourcePointXy: [6, 6], worldPointXyz: [], distanceUnit: "pixel", pixelCount: 2,
    }} showingParentRole="prediction" />);
    return { execute, onLocateDifference, commit };
  }

  it("keeps the row order fixed while a table lookup is in flight and allows a retry", async () => {
    const { execute, onLocateDifference, commit } = delayedComparison();
    let reject!: (e: Error) => void;
    onLocateDifference.mockImplementationOnce(() => new Promise<void>((_, fail) => { reject = fail; }));
    fireEvent.click(screen.getByText("Compare measurements and labels"));
    const locate = await screen.findByRole("button", { name: "Locate prediction label 90" });
    fireEvent.click(locate);
    await waitFor(() => expect(onLocateDifference).toHaveBeenCalledTimes(1));
    for (const label of ["Rows", "Match threshold", "Rank matched rows by"]) expect(screen.getByLabelText(label)).toBeDisabled();
    expect(screen.getByRole("button", { name: "Show me the differences" })).toBeDisabled();
    expect(locate).toBeDisabled();
    await act(async () => reject(new Error("Could not show the object.")));
    expect(screen.getByRole("alert")).toHaveTextContent("Could not show the object");
    expect(locate).toBeEnabled();
    fireEvent.click(locate);
    await waitFor(() => expect(onLocateDifference).toHaveBeenCalledTimes(2));
    commit();
    expect(await screen.findByText("2 of 2")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("restores the current row and details when a table click retries a failed Next", async () => {
    const { execute, onLocateDifference, commit } = delayedComparison();
    fireEvent.click(screen.getByRole("button", { name: "Show me the differences" }));
    await waitFor(() => expect(onLocateDifference).toHaveBeenCalledTimes(1));
    commit();
    fireEvent.click(screen.getByText("Compare measurements and labels"));
    const row = await screen.findByRole("button", { name: "Locate prediction label 90" });
    onLocateDifference.mockRejectedValueOnce(new Error("Cannot show this object yet."));
    fireEvent.click(screen.getByRole("button", { name: "Next difference" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Cannot show this object");
    fireEvent.click(row);
    await waitFor(() => expect(onLocateDifference).toHaveBeenCalledTimes(3));
    commit();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByLabelText("Located difference details")).toHaveAttribute("data-target-label", "90");
    expect(row.closest("tr")).toHaveAttribute("aria-current", "true");
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it("reconnects a failed table to a successful retry of the same order without a duplicate read", async () => {
    const { execute, onLocateDifference, commit } = delayedComparison();
    fireEvent.click(screen.getByRole("button", { name: "Show me the differences" }));
    await waitFor(() => expect(onLocateDifference).toHaveBeenCalledTimes(1));
    commit();
    fireEvent.click(screen.getByText("Compare measurements and labels"));
    await screen.findByRole("button", { name: "Locate prediction label 3" });
    execute.mockRejectedValueOnce(new Error("The sorted page was unavailable."));
    fireEvent.change(screen.getByLabelText("Rank differences by"), { target: { value: "abs_area_delta" } });
    await screen.findAllByText("The sorted page was unavailable.");
    expect(screen.queryByRole("table")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Matched (2)" }));
    await waitFor(() => expect(onLocateDifference).toHaveBeenCalledTimes(2));
    commit();
    expect(await screen.findByRole("button", { name: "Locate prediction label 3" })).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(execute).toHaveBeenCalledTimes(3);
  });

  it("retains the signal-ranked pair and channel across the table, overlay switch and next cell", async () => {
    const result = saved();
    const layer = (entry: ResearchResult, file_name: string) => ({ ...entry, kind: "external-labels",
      label_import: { file_name, producer: null, format: "TIFF", profile: "scalar-native-yx/v1", source_sha256: source.sha256,
        file_sha256: "a".repeat(64), original_dtype: "uint32", shape: [24, 30] } });
    const snapshot = { project: { project_id: "7".repeat(32) }, sources: [source],
      results: [layer(parent, "Outer cells.tif"), layer(reference, "Cores.tif"), result] } as ResearchSnapshot;
    const channels = [{ index: 0, name: "First" }, { index: 2, name: "Reporter" }];
    const row = (id: number, value: number) => ({
      reference_label: id + 1, prediction_label: id, intersection_pixels: 2, union_pixels: 3, iou: 2 / 3,
      measurements: { reference_mean: 10, prediction_mean: value, delta_mean: value - 10, intensity_unit: "source-intensity" },
    });
    const rows = [row(90, 0), row(21, 6)];
    const execute = vi.fn(async (_: string, params: Record<string, unknown>) => {
      const reply = { result_id: result.id, revision_hash: result.revision_hash, table: "matches",
        iou_threshold: 0.5, offset: 0, total: 2, rank_by: params.rank_by };
      if (!params.rank_by) return { ...reply, rows: [...rows].reverse() };
      if (params.channel_index !== 2) return {
        ...reply, channels, channel: null, signal_unavailable_reason: "select-shared-channel",
        rows: rows.map(r => ({ ...r, measurements: { reference_mean: null, prediction_mean: null, delta_mean: null,
          undefined_reasons: { mean: "select-shared-channel" } } })),
      };
      return { ...reply, channels, channel: channels[1], rows };
    });
    const onLocateDifference = vi.fn();
    const props = { result, snapshot, api: { execute } as unknown as ResearchDesktopApi, onLocateDifference };
    const { rerender } = render(<AnnotationAgreementSummary {...props} />);
    fireEvent.click(screen.getByText("Compare measurements and labels"));
    fireEvent.change(await screen.findByLabelText("Rank matched rows by"), { target: { value: "abs_mean_delta" } });
    expect(await screen.findByText(/Choose a shared raw channel/)).toBeVisible();
    expect(screen.queryByRole("table")).toBeNull();
    fireEvent.change(screen.getByLabelText("Match table channel"), { target: { value: "2" } });
    fireEvent.click(await screen.findByRole("button", { name: "Locate mask a label 90" }));
    await waitFor(() => expect(onLocateDifference).toHaveBeenCalledTimes(1));
    const selected = onLocateDifference.mock.calls[0][0];
    expect(selected).toMatchObject({ label: 90, pairedLabel: 91, index: 0, ranking: { by: "abs_mean_delta", channel: channels[1] } });
    rerender(<AnnotationAgreementSummary {...props} activeDifference={{ ...selected, targetResultId: parent.id,
      targetRevisionHash: parent.revision_hash, pointIndex: [3, 4], sourcePointXy: [6, 6], worldPointXyz: [],
      distanceUnit: "pixel", pixelCount: 2 }} showingParentRole="prediction" onEditDifference={vi.fn()} />);
    const edit = await screen.findByRole("button", { name: "Edit object" });
    expect(edit).toHaveAccessibleDescription("Outer cells.tif");
    const name = document.getElementById(edit.getAttribute("aria-describedby")!);
    expect(name).toBeVisible();
    expect(name).toHaveAttribute("title", `Revision ${parent.revision_hash}`);
    expect(name?.closest("details.annotation-object-details")).toBeNull();
    const disclosure = screen.getByText("Compare measurements and labels");
    fireEvent.click(disclosure);
    expect(disclosure.closest("details")).not.toHaveAttribute("open");
    const readout = await screen.findByRole("group", { name: "Paired measurements" });
    expect(readout).toHaveTextContent("Ch 3 (Reporter)");
    expect(readout).toHaveTextContent("Mask A0");
    expect(readout).toHaveTextContent("− Mask B-10");
    fireEvent.click(disclosure);
    expect(disclosure.closest("details")).toHaveAttribute("open");
    expect(screen.getByLabelText("Rank differences by")).toHaveValue("abs_mean_delta");
    expect(screen.getByLabelText("Rank differences by").closest("label")).toHaveTextContent(/^Rank by/);
    expect(screen.queryByLabelText("Rank matched rows by")).toBeNull();
    expect(screen.queryByLabelText("Match table channel")).toBeNull();
    expect(screen.getByLabelText("Difference channel")).toHaveValue("2");
    const current = (await screen.findByRole("button", { name: "Locate mask a label 90" })).closest("tr");
    expect(current).toHaveAttribute("aria-current", "true");
    expect(current?.querySelector(".annotation-pair-delta")).toHaveTextContent("-10");
    const nextRow = screen.getByRole("button", { name: "Locate mask a label 21" }).closest("tr")!;
    expect(nextRow).not.toHaveAttribute("aria-current");
    const tableScroller = screen.getByRole("region", { name: "Saved annotation match rows" });
    tableScroller.scrollIntoView = vi.fn();
    nextRow.scrollIntoView = vi.fn();
    const requests = execute.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "Mask B" }));
    await waitFor(() => expect(onLocateDifference).toHaveBeenLastCalledWith(expect.objectContaining({
      label: 91, pairedLabel: 90, role: "reference", index: 0, match: rows[0],
    })));
    expect(execute).toHaveBeenCalledTimes(requests);
    fireEvent.click(screen.getByRole("button", { name: "Next difference" }));
    await waitFor(() => expect(onLocateDifference).toHaveBeenLastCalledWith(expect.objectContaining({
      label: 22, pairedLabel: 21, role: "reference", index: 1, match: rows[1],
    })));
    expect(execute).toHaveBeenLastCalledWith("annotation_evaluation_get", expect.objectContaining({
      rank_by: "abs_mean_delta", channel_index: 2, threshold_index: 0, table: "matches", revision_hash: result.revision_hash,
    }));
    rerender(<AnnotationAgreementSummary {...props} activeDifference={{ ...onLocateDifference.mock.calls.at(-1)![0],
      targetResultId: reference.id, targetRevisionHash: reference.revision_hash, pointIndex: [8, 9], sourcePointXy: [9, 8],
      worldPointXyz: [], distanceUnit: "pixel", pixelCount: 2 }} showingParentRole="reference" onEditDifference={vi.fn()} />);
    await waitFor(() => expect(nextRow).toHaveAttribute("aria-current", "true"));
    expect(tableScroller.scrollIntoView).toHaveBeenCalledWith({ block: "end", inline: "nearest" });
    expect(nextRow.scrollIntoView).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
  });

  it("refuses identical masks in the changed list and out-of-range changed counts", async () => {
    const rec = agreement();
    const score = rec.metrics.instances.scores[0];
    score.changed_matches_count = 3;
    const invalid = render(<AnnotationAgreementSummary result={saved(rec)} />);
    expect(screen.getByRole("alert")).toHaveTextContent("inconsistent");
    invalid.unmount();
    score.changed_matches_count = 1;
    const result = saved(rec);
    const execute = vi.fn().mockResolvedValue({ result_id: result.id, revision_hash: result.revision_hash,
      table: "changed_matches", iou_threshold: 0.5, offset: 0, total: 1,
      rows: [{ reference_label: 3, prediction_label: 1, intersection_pixels: 2, union_pixels: 2, iou: 1 }] });
    const locate = vi.fn();
    render(<AnnotationAgreementSummary result={result} api={{ execute } as unknown as ResearchDesktopApi} onLocateDifference={locate} />);
    fireEvent.click(screen.getByRole("button", { name: "Show me the differences" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("match table");
    expect(locate).not.toHaveBeenCalled();
  });

  it("handles zero differences, one difference, and multi-page stepping with keyboard controls", async () => {
    // Zero unmatched differences (all matched)
    const zeroRec = agreement();
    const zeroResult = saved(zeroRec);
    const refFrozen: ResearchResult = { ...reference, kind: "annotation-reference" };
    const snap = { project: { project_id: "7".repeat(32) }, results: [parent, refFrozen, zeroResult], sources: [source] } as ResearchSnapshot;
    const locateZero = vi.fn();
    const execZero = vi.fn().mockResolvedValueOnce({
      result_id: zeroResult.id, revision_hash: zeroResult.revision_hash, table: "matches", iou_threshold: 0.5, offset: 0, total: 2,
      rows: [{ reference_label: 1, prediction_label: 11, intersection_pixels: 2, union_pixels: 2, iou: 1 }, { reference_label: 2, prediction_label: 12, intersection_pixels: 2, union_pixels: 2, iou: 1 }],
    });
    const firstRender = render(<AnnotationAgreementSummary result={zeroResult} snapshot={snap} api={{ execute: execZero } as unknown as ResearchDesktopApi} onLocateDifference={locateZero} />);
    expect(screen.getByText(/No unmatched differences at IoU ≥ 0\.5/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Show me the differences" }));
    await waitFor(() => expect(locateZero).toHaveBeenCalledWith(expect.objectContaining({ table: "matches", role: "prediction", label: 11, pairedRole: "reference", pairedLabel: 1, index: 0, total: 2 })));
    // Toggle matched overlay side from Prediction to Reference
    fireEvent.click(screen.getByRole("button", { name: "Reference" }));
    await waitFor(() => expect(locateZero).toHaveBeenLastCalledWith(expect.objectContaining({ table: "matches", role: "reference", label: 1, pairedRole: "prediction", pairedLabel: 11, index: 0 })));
    firstRender.unmount();

    // One unmatched difference: Previous and Next disabled
    const oneRec = agreement();
    Object.assign(oneRec.metrics.region, { prediction_pixels: 5, reference_pixels: 4, intersection_pixels: 4, union_pixels: 5, iou: 4 / 5, dice: 8 / 9 });
    Object.assign(oneRec.metrics.instances, { prediction_count: 3, reference_count: 2, count_error_signed: 1, count_error_absolute: 1, count_error_relative: 0.5 });
    Object.assign(oneRec.metrics.instances.scores[0], { true_positive: 2, false_positive: 1, false_negative: 0, matches_count: 2, unmatched_prediction_count: 1, unmatched_reference_count: 0, precision: 2 / 3, recall: 1, f1: 4 / 5 });
    const oneResult = saved(oneRec);
    const execOne = vi.fn().mockResolvedValueOnce({ result_id: oneResult.id, revision_hash: oneResult.revision_hash, table: "unmatched_prediction", iou_threshold: 0.5, offset: 0, total: 1, rows: [77] });
    const locateOne = vi.fn();
    const oneRender = render(<AnnotationAgreementSummary result={oneResult} snapshot={{ ...snap, results: [parent, refFrozen, oneResult] }} api={{ execute: execOne } as unknown as ResearchDesktopApi} onLocateDifference={locateOne} />);
    fireEvent.click(screen.getByRole("button", { name: "Show me the differences" }));
    await waitFor(() => expect(locateOne).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ table: "unmatched_prediction", role: "prediction", label: 77, index: 0, total: 1 })));
    expect(screen.getByText("1 of 1")).toBeVisible();
    expect(screen.getByRole("button", { name: "Previous difference" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Next difference" })).toBeDisabled();
    oneRender.unmount();

    // Many differences (>50): steps across page boundary and supports ArrowRight / ArrowLeft
    const manyRec = agreement();
    Object.assign(manyRec.metrics.region, { prediction_pixels: 54, reference_pixels: 4, intersection_pixels: 4, union_pixels: 54, iou: 4 / 54, dice: 8 / 58 });
    Object.assign(manyRec.metrics.instances, { prediction_count: 54, reference_count: 2, count_error_signed: 52, count_error_absolute: 52, count_error_relative: 26 });
    Object.assign(manyRec.metrics.instances.scores[0], { true_positive: 2, false_positive: 52, false_negative: 0, matches_count: 2, unmatched_prediction_count: 52, unmatched_reference_count: 0, precision: 2 / 54, recall: 1, f1: 4 / 56 });
    const manyResult = saved(manyRec);
    const execMany = vi.fn(async (_op: string, req: { offset?: number }) => req.offset === 50
      ? { result_id: manyResult.id, revision_hash: manyResult.revision_hash, table: "unmatched_prediction", iou_threshold: 0.5, offset: 50, total: 52, rows: [151, 152] }
      : { result_id: manyResult.id, revision_hash: manyResult.revision_hash, table: "unmatched_prediction", iou_threshold: 0.5, offset: 0, total: 52, rows: Array.from({ length: 50 }, (_, i) => i + 101) });
    const locateMany = vi.fn();
    render(<AnnotationAgreementSummary
      result={manyResult}
      snapshot={{ ...snap, results: [parent, refFrozen, manyResult] }}
      api={{ execute: execMany } as unknown as ResearchDesktopApi}
      activeDifference={{
        agreementId: manyResult.id, agreementRevisionHash: manyResult.revision_hash, table: "unmatched_prediction",
        thresholdIndex: 0, iouThreshold: 0.5, index: 49, total: 52, role: "prediction", label: 150,
        targetResultId: parent.id, targetRevisionHash: parent.revision_hash, targetLabelsSha256: parent.arrays!.labels.sha256!,
        pointIndex: [3, 4], centroidIndex: [3.5, 4.5], bboxStart: [3, 4], bboxStopExclusive: [5, 6], pixelCount: 4,
        sourcePointXy: [6, 6], sourceCentroidXy: [6.5, 6.5], worldPointXyz: [12, 18, 5], distanceUnit: "um",
      }}
      showingParentRole="prediction"
      onLocateDifference={locateMany}
      onReturnToAgreement={vi.fn()}
    />);
    expect(screen.getByText("50 of 52")).toBeVisible();
    expect(screen.getByText("(6, 6) px")).toBeVisible();
    expect(screen.getByText(/origin \(2, 3\)/)).toBeVisible();
    expect(screen.getByText(/Calibrated \(µm\)/)).toBeVisible();
    fireEvent.click(screen.getByText("Compare measurements and labels"));
    expect(await screen.findByText("1–50 of 52")).toBeVisible();
    expect(await screen.findByRole("button", { name: "Locate label 150" })).toBeVisible();
    expect(screen.getByText("(6, 6) px")).not.toBeVisible();
    fireEvent.click(screen.getByText("Footprint & coordinates"));
    expect(screen.getByText("(6, 6) px")).toBeVisible();
    expect(screen.queryByLabelText("Rows")).toBeNull();
    // Keyboard ArrowRight crosses page boundary to offset 50 (label 151)
    fireEvent.keyDown(screen.getByRole("region", { name: "Show me the differences" }), { key: "ArrowRight" });
    await waitFor(() => expect(execMany).toHaveBeenCalledWith("annotation_evaluation_get", expect.objectContaining({ table: "unmatched_prediction", offset: 50, limit: 50 })));
    await waitFor(() => expect(locateMany).toHaveBeenLastCalledWith(expect.objectContaining({ label: 151, index: 50, total: 52 })));
    expect(await screen.findByText("51–52 of 52")).toBeVisible();
    expect(await screen.findByRole("button", { name: "Locate label 151" })).toBeVisible();
    // Keyboard ArrowLeft crosses back to offset 0 (label 150)
    fireEvent.keyDown(screen.getByRole("region", { name: "Show me the differences" }), { key: "ArrowLeft" });
    await waitFor(() => expect(locateMany).toHaveBeenLastCalledWith(expect.objectContaining({ label: 150, index: 49, total: 52 })));
    expect(await screen.findByText("1–50 of 52")).toBeVisible();
    expect(execMany).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Next rows" }));
    expect(await screen.findByText("51–52 of 52")).toBeVisible();
    expect(screen.getByText("50 of 52")).toBeVisible();
    expect(locateMany).toHaveBeenCalledTimes(2);
  });

  it("frames two prediction masks as disagreement (never ground truth) and refuses missing parent revisions", async () => {
    const rec = agreement();
    Object.assign(rec.metrics.region, { prediction_pixels: 5, reference_pixels: 5, intersection_pixels: 4, union_pixels: 6, iou: 4 / 6, dice: 8 / 10 });
    Object.assign(rec.metrics.instances, { prediction_count: 3, reference_count: 3, count_error_signed: 0, count_error_absolute: 0, count_error_relative: 0 });
    Object.assign(rec.metrics.instances.scores[0], { true_positive: 2, false_positive: 1, false_negative: 1, matches_count: 2, unmatched_prediction_count: 1, unmatched_reference_count: 1, precision: 2 / 3, recall: 2 / 3, f1: 2 / 3 });
    const result = saved(rec);
    // Both parents are model/segmentation predictions -> label as disagreement
    const predA: ResearchResult = { ...parent, kind: "cellpose-segmentation" };
    const predB: ResearchResult = { ...reference, kind: "adaptive-segmentation" };
    const snapBoth = { project: { project_id: "7".repeat(32) }, results: [predA, predB, result], sources: [source] } as ResearchSnapshot;
    const execute = vi.fn();
    const locate = vi.fn();
    const view = render(<AnnotationAgreementSummary result={result} snapshot={snapBoth} api={{ execute } as unknown as ResearchDesktopApi} onLocateDifference={locate} />);
    expect(screen.getByRole("heading", { name: "Saved prediction disagreement" })).toBeVisible();
    expect(screen.getByText("Neither mask is ground truth.")).toBeVisible();
    expect(screen.getByText(/does not establish biological ground truth or accuracy/)).toBeVisible();
    expect(screen.getByText(/\+1 only in prediction a, −1 only in prediction b/)).toBeVisible();
    view.unmount();

    // Missing/mismatched parent revision: refuses locate and never jumps on coincident IDs
    const wrongRevParent: ResearchResult = { ...parent, revision_hash: "9".repeat(64) };
    const snapMismatch = { project: { project_id: "7".repeat(32) }, results: [wrongRevParent, predB, result], sources: [source] } as ResearchSnapshot;
    render(<AnnotationAgreementSummary result={result} snapshot={snapMismatch} api={{ execute } as unknown as ResearchDesktopApi} onLocateDifference={locate} />);
    expect(screen.getByText(/missing exact revision/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Show me the differences" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("revision is unavailable");
    expect(execute).not.toHaveBeenCalled();
    expect(locate).not.toHaveBeenCalled();
  });

  it("explains that foreground-region agreements do not support object stepping", () => {
    const rec = agreement();
    rec.semantics = "foreground-region";
    rec.metrics.semantics = "foreground-region";
    (rec.metrics as { instances: unknown }).instances = null;
    const result = saved(rec);
    render(<AnnotationAgreementSummary result={result} api={{ execute: vi.fn() } as unknown as ResearchDesktopApi} onLocateDifference={vi.fn()} />);
    expect(screen.getByText(/Foreground comparisons use the whole region\. Choose Object instances to compare individual labels\./)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Show me the differences" })).not.toBeInTheDocument();
  });

});

it("displays agreement metrics only after the exact saved report is verified", async () => {
  const { annotation_evaluation, ...history } = saved();
  const entry: ResearchResult = {
    ...history,
    annotation_agreement_inputs: {
      prediction: { ...annotation_evaluation.inputs.prediction, labels_sha256: parent.arrays!.labels.sha256! },
      reference: { ...annotation_evaluation.inputs.reference, labels_sha256: reference.arrays!.labels.sha256! },
    },
  };
  let resolve!: (value: unknown) => void;
  const execute = vi.fn(() => new Promise((done) => { resolve = done; }));
  render(<AnnotationAgreementSummary api={{ execute } as unknown as ResearchDesktopApi} result={entry} />);
  expect(screen.getByRole("status")).toHaveTextContent("Verifying saved annotation agreement");
  expect(screen.queryByText("Foreground overlap")).not.toBeInTheDocument();
  expect(execute).toHaveBeenCalledExactlyOnceWith("annotation_evaluation_get", {
    result_id: entry.id, revision_hash: entry.revision_hash, table: "summary",
  });
  await act(async () => resolve({ result_id: entry.id, revision_hash: entry.revision_hash, annotation_evaluation }));
  expect(screen.getByText("Foreground overlap")).toBeVisible();
});

it("keeps agreement metrics hidden when an exact saved report fails verification", async () => {
  const { annotation_evaluation, ...history } = saved();
  const entry: ResearchResult = {
    ...history,
    annotation_agreement_inputs: {
      prediction: { ...annotation_evaluation.inputs.prediction, labels_sha256: parent.arrays!.labels.sha256! },
      reference: { ...annotation_evaluation.inputs.reference, labels_sha256: reference.arrays!.labels.sha256! },
    },
  };
  const execute = vi.fn().mockRejectedValue(new Error("Retained array hash verification failed"));
  render(<AnnotationAgreementSummary api={{ execute } as unknown as ResearchDesktopApi} result={entry} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("Retained array hash verification failed");
  expect(screen.queryByText("Foreground overlap")).not.toBeInTheDocument();
});

it("supports opt-in cross-channel mask comparison on the shared native grid", async () => {
  const crossSource = {
    ...source,
    source_kind: "native" as const,
    metadata: {
      sample_semantics: "none",
      dimensions: { x: 20, y: 20, z: 1, c: 2, t: 1, s: 1 },
    },
  } as ResearchSource;
  const ch0Mask: ResearchResult = {
    ...reference,
    id: "7".repeat(32),
    revision_hash: "8".repeat(64),
    selection: { ...selection, c: 0 },
  };
  expect(canCompareMasks([parent, ch0Mask], crossSource)).toBe(false);
  expect(canCompareMasks([parent, ch0Mask], crossSource, { allowCrossChannel: true })).toBe(true);
  const crossSummary = {
    ...saved().annotation_evaluation,
    reference_declaration: "Cross-channel comparison",
    cross_channel: true,
    alignment_note: "Cross-channel comparison uses one shared native acquisition grid; it does not establish biological co-registration.",
    inputs: {
      prediction: {
        ...saved().annotation_evaluation.inputs.prediction,
        channel: { index: 1, name: "GFP" },
      },
      reference: {
        result_id: ch0Mask.id,
        revision_hash: ch0Mask.revision_hash,
        labels_sha256: ch0Mask.arrays!.labels.sha256!,
        channel: { index: 0, name: "DAPI" },
      },
    },
  };
  const crossSaved = {
    ...saved(),
    annotation_evaluation: crossSummary,
    annotation_agreement_inputs: crossSummary.inputs,
  };
  const execute = vi.fn().mockResolvedValue({
    result: crossSaved,
    annotation_evaluation: crossSummary,
    job: {
      id: "9".repeat(32),
      operation: "annotation_evaluation_run",
      state: "succeeded",
      request: {
        source_id: crossSource.id,
        task_request: {
          result_id: parent.id,
          revision_hash: parent.revision_hash,
          reference: { result_id: ch0Mask.id, revision_hash: ch0Mask.revision_hash },
          semantics: "instances",
          iou_thresholds: [0.5],
          reference_declaration: "Cross-channel comparison",
          working_bytes: 64 * 1024 ** 2,
          allow_cross_channel: true,
        },
      },
      result_ids: [crossSaved.id],
    },
  });
  const onPublished = vi.fn().mockResolvedValue(undefined);
  render(
    <ResearchAnnotationEvaluationPanel
      api={{ execute } as unknown as ResearchDesktopApi}
      snapshot={{ project: { project_id: "7".repeat(32) }, results: [parent, ch0Mask], sources: [crossSource] } as ResearchSnapshot}
      source={crossSource}
      selectedResult={null}
      active
      busy={false}
      workingBytes={64 * 1024 ** 2}
      onBusyChange={vi.fn()}
      onPublished={onPublished}
    />,
  );
  fireEvent.change(screen.getByLabelText("Prediction mask"), { target: { value: `${parent.id}:${parent.revision_hash}` } });
  fireEvent.change(screen.getByLabelText("Saved reference mask"), { target: { value: `${ch0Mask.id}:${ch0Mask.revision_hash}` } });
  fireEvent.change(screen.getByLabelText("Reference and coverage declaration"), { target: { value: "Cross-channel comparison" } });
  // Disabled until explicit cross-channel opt-in is checked.
  expect(screen.getByRole("button", { name: "Compare saved annotations" })).toBeDisabled();
  fireEvent.click(screen.getByLabelText(/Allow cross-channel comparison on this shared native grid/i));
  expect(screen.getByRole("button", { name: "Compare saved annotations" })).toBeEnabled();
  fireEvent.click(screen.getByRole("button", { name: "Compare saved annotations" }));
  await waitFor(() => expect(onPublished).toHaveBeenCalledWith(crossSaved));
  expect(execute).toHaveBeenCalledWith(
    "annotation_evaluation_run",
    expect.objectContaining({ allow_cross_channel: true }),
  );
});

it("supports signal-delta ranking, lazy threshold-independent topology, and restores keyboard focus after stepping", async () => {
  const record = agreement();
  record.metrics.region = {
    prediction_pixels: 200,
    reference_pixels: 180,
    intersection_pixels: 180,
    union_pixels: 200,
    iou: 180 / 200,
    dice: 360 / 380,
    undefined_reasons: {},
  };
  record.metrics.instances.prediction_count = 14;
  record.metrics.instances.reference_count = 12;
  record.metrics.instances.count_error_signed = 2;
  record.metrics.instances.count_error_absolute = 2;
  record.metrics.instances.count_error_relative = 2 / 12;
  record.metrics.instances.scores[0] = {
    ...record.metrics.instances.scores[0],
    true_positive: 12,
    false_positive: 2,
    false_negative: 0,
    precision: 12 / 14,
    recall: 1,
    f1: 24 / 26,
    matches_count: 12,
    unmatched_prediction_count: 2,
  };
  const result = saved(record);
  const execute = vi.fn().mockImplementation(async (_op: string, req: Record<string, unknown>) => {
    if (req.table === "topology") {
      return {
        result_id: result.id,
        revision_hash: result.revision_hash,
        table: "topology",
        channels: [{ index: 0, name: "DAPI" }],
        topology: {
          reference_count: 12, prediction_count: 14,
          rule: "kirillov-2019-strict-iou-gt-0.5",
          counts: { unambiguous_one_to_one: 10, merge: 1, only_prediction: 3, only_reference: 0,
            low_overlap_one_to_one: 0, split: 0, many_to_many: 0 },
          channel: { index: 0, name: "DAPI" },
          category_summary: {
            ...Object.fromEntries(["only_reference", "low_overlap_one_to_one", "split", "many_to_many"].map(name =>
              [name, { component_count: 0, reference_objects: 0, prediction_objects: 0, reference_sum: 0, prediction_sum: 0, delta_sum: 0 }])),
            only_prediction: { component_count: 3, reference_objects: 0, prediction_objects: 3, reference_sum: 0, prediction_sum: 0, delta_sum: 0 },
            unambiguous_one_to_one: { component_count: 10, reference_objects: 10, prediction_objects: 10, reference_sum: 1000, prediction_sum: 1200, delta_sum: 200 },
            merge: { component_count: 1, reference_objects: 2, prediction_objects: 1, reference_sum: 3000, prediction_sum: 2800, delta_sum: -200 },
          },
          totals: { reference_sum: 4000, prediction_sum: 4000, delta_sum: 0 },
        },
      };
    }
    if (req.table === "matches") {
      return {
        result_id: result.id,
        revision_hash: result.revision_hash,
        table: "matches",
        threshold_index: 0,
        iou_threshold: 0.5,
        offset: req.offset ?? 0,
        limit: 50,
        total: 12, rank_by: req.rank_by,
        channels: [{ index: 0, name: "DAPI" }],
        channel: { index: 0, name: "DAPI" },
        rows: [
          {
            reference_label: 90,
            prediction_label: 91,
            intersection_pixels: 20,
            union_pixels: 25,
            iou: 0.8,
            measurements: {
              intensity_unit: "source-intensity", reference_mean: 100,
              prediction_mean: 145,
              delta_mean: 45,
              reference_sum: 2000,
              prediction_sum: 3625,
              delta_sum: 1625,
              reference_area: 20,
              prediction_area: 25,
              delta_area: 5,
              area_unit: "um^2",
            },
          },
          ...Array.from({ length: 11 }, (_, i) => ({
            reference_label: i + 1,
            prediction_label: i + 1,
            intersection_pixels: 10,
            union_pixels: 12,
            iou: 10 / 12,
            measurements: { intensity_unit: "source-intensity", reference_mean: 0, prediction_mean: 0, delta_mean: 0 },
          })),
        ],
      };
    }
    if (req.table === "unmatched_prediction") {
      return {
        result_id: result.id,
        revision_hash: result.revision_hash,
        table: "unmatched_prediction",
        threshold_index: 0,
        iou_threshold: 0.5,
        offset: 0,
        limit: 50,
        total: 2,
        rows: [101, 102],
      };
    }
    return {};
  });
  const onLocateDifference = vi.fn().mockResolvedValue(undefined);
  const snapshot = { project: { project_id: "7".repeat(32) }, results: [parent, reference, result], sources: [source] } as ResearchSnapshot;
  render(
    <AnnotationAgreementSummary
      result={result}
      api={{ execute } as unknown as ResearchDesktopApi}
      snapshot={snapshot}
      onLocateDifference={onLocateDifference}
    />,
  );
  // 1. Signal-delta ranking in AgreementTable
  fireEvent.click(screen.getByText("Compare measurements and labels"));
  const rankSelect = await screen.findByLabelText("Rank matched rows by");
  expect(rankSelect.closest("label")).toHaveTextContent(/^Rank by/);
  fireEvent.change(rankSelect, { target: { value: "abs_mean_delta" } });
  await waitFor(() => expect(execute).toHaveBeenCalledWith(
    "annotation_evaluation_get",
    expect.objectContaining({ table: "matches", rank_by: "abs_mean_delta" }),
  ));
  expect(await screen.findByText(/Shared raw channel: Ch 1 \(DAPI\)/)).toBeVisible();

  // 2. Threshold-independent topology opens lazily
  expect(execute).not.toHaveBeenCalledWith("annotation_evaluation_get", expect.objectContaining({ table: "topology" }));
  fireEvent.click(screen.getByText("Overlap topology (threshold-independent)"));
  expect(await screen.findByText(/Unambiguous 1:1 \(IoU > 0\.50\)/)).toBeVisible();
  expect(screen.getByText(/Merges \(many ref → 1 pred\)/)).toBeVisible();

  // 3. DifferenceStepper preserves keyboard focus inside stepper after async Next click
  fireEvent.click(screen.getByRole("button", { name: "Show me the differences" }));
  await waitFor(() => expect(onLocateDifference).toHaveBeenCalledTimes(1));
  const nextBtn = screen.getByRole("button", { name: "Next difference" });
  nextBtn.focus();
  fireEvent.click(nextBtn);
  await waitFor(() => expect(onLocateDifference).toHaveBeenCalledTimes(2));
  const stepperRegion = screen.getByRole("region", { name: "Show me the differences" });
  expect(stepperRegion.contains(document.activeElement)).toBe(true);
});
