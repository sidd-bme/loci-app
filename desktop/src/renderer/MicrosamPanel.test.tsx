// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { createHash, webcrypto } from "node:crypto";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, it, vi } from "vitest";
import {
  MICROSAM_ID, MICROSAM_KIND, MICROSAM_VARIANTS,
  type MicrosamBox, type MicrosamId, type MicrosamRequest, type MicrosamStatus,
} from "../shared/microsam";
import type { ResearchResult, ResearchSource } from "../shared/research-contracts";
import { MicrosamPanel } from "./MicrosamPanel";
import type { SegmentationPreviewJobs } from "./SegmentationPreview";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const baseSource: ResearchSource = {
  id: "a".repeat(32), sha256: "b".repeat(64), source_kind: "native", name: "Original",
  metadata: {
    dimensions: { x: 64, y: 48, t: 3, c: 2, z: 4 }, sample_semantics: "none",
    channel_dtypes: ["uint8", "float32"],
  },
};
const baseSelection = { t: 2, c: 1, z: 3, x: 0, y: 0, width: 64, height: 48, level: 0 };
const baseBox: MicrosamBox = [8, 12, 30, 37];
const pngOverlay = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB";

function makeResult(request: MicrosamRequest, model: MicrosamId = request.model_id ?? MICROSAM_ID): ResearchResult {
  return {
    schema: "loci.research-result/v1",
    id: model === "micro-sam-vit-t-lm" ? "1".repeat(32) : model === "micro-sam-vit-l-lm" ? "2".repeat(32) : "c".repeat(32),
    revision_hash: "e".repeat(64),
    kind: MICROSAM_KIND,
    source_id: request.source_id,
    source_sha256: request.source_sha256,
    selection: request.selection,
    object_count: 1,
    created_at: "2026-12-14",
    arrays: { labels: { dtype: "uint32", shape: [48, 64], sha256: "1".repeat(64) } },
    microsam: { model, weights_sha256: MICROSAM_VARIANTS[model].sha256, prompt: { xyxy: request.box_xyxy }, mask_sha256: "f".repeat(64) },
  };
}

function makePreviewReply(request: MicrosamRequest, key: string, model: MicrosamId = request.model_id ?? MICROSAM_ID, sha256 = MICROSAM_VARIANTS[model].sha256) {
  return {
    job: {
      id: "4".repeat(32),
      owner: null,
      operation: "microsam_preview",
      request_key: key,
      request: { source_id: request.source_id, task_request: request },
      state: "succeeded",
      cancel_requested: false,
      result_ids: [],
    },
    request,
    receipt: { model, weights_sha256: sha256 },
    source_z: request.selection.z,
    layers: [{ name: "Box mask", objects_on_plane: 1, overlay: pngOverlay }],
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

it("requires an explicit setup action and opens the exact saved mask for each prompt", async () => {
  const source: ResearchSource = {
    id: "a".repeat(32), sha256: "b".repeat(64), source_kind: "native", name: "Original",
    metadata: { dimensions: { x: 64, y: 48, t: 3, c: 2, z: 4 }, sample_semantics: "none",
      channel_dtypes: ["uint8", "float32"] },
  };
  const selection = { t: 2, c: 1, z: 3, x: 0, y: 0, width: 64, height: 48, level: 0 };
  const status: MicrosamStatus = { model_id: MICROSAM_ID, runtime_ready: true, model_ready: false, ready: false };
  const setup = vi.fn(async () => ({ ...status, model_ready: true, ready: true }));
  const onOpen = vi.fn(async () => undefined);
  const onRun = vi.fn(async (request: MicrosamRequest, _key: string): Promise<ResearchResult> => ({
    schema: "loci.research-result/v1", id: request.box_xyxy[0] === 8 ? "c".repeat(32) : "d".repeat(32),
    revision_hash: "e".repeat(64), kind: MICROSAM_KIND,
    source_id: request.source_id, source_sha256: request.source_sha256, selection: request.selection,
    object_count: request.box_xyxy[0] === 8 ? 1 : 0, created_at: "2026-12-06",
    arrays: { labels: { dtype: "uint32", shape: [48, 64], sha256: "1".repeat(64) } },
    microsam: { model: MICROSAM_ID, weights_sha256: MICROSAM_VARIANTS[MICROSAM_ID].sha256, prompt: { xyxy: request.box_xyxy }, mask_sha256: "f".repeat(64) },
  }));
  const props = {
    source, selection, box: [8, 12, 30, 37] as MicrosamBox, drawing: false, busy: false,
    getStatus: async () => status, setup, cancelDownload: async () => false,
    onBox: vi.fn(), onDraw: vi.fn(), onRun, onCancel: async () => undefined, onOpen, onHandoff: vi.fn(),
  };
  const { rerender } = render(<MicrosamPanel {...props} />);
  for (const [name, expected] of [["Channel 2", "Channel 2"], ["DAPI", "Channel 2, DAPI"]]) {
    rerender(<MicrosamPanel {...props} source={{ ...source, metadata: { ...source.metadata, channel_names: ["Channel 1", name] } }} />);
    expect(screen.getByText(`Original, ${expected}, Z 4, T 3`)).toBeVisible();
  }
  rerender(<MicrosamPanel {...props} />);
  expect(screen.queryByRole("radiogroup", { name: "Model size" })).toBeNull();
  const download = await screen.findByRole("button", { name: "Download checkpoint (375 MB)" });
  expect(screen.getByText(/licensed CC BY 4\.0/)).toBeVisible();
  expect(screen.getByRole("button", { name: "Run box prompt" })).toBeDisabled();
  expect(setup).not.toHaveBeenCalled();
  fireEvent.click(download);
  expect(setup).toHaveBeenCalledExactlyOnceWith("download");
  await screen.findByText("Light microscopy checkpoint ready.");
  fireEvent.click(screen.getByRole("button", { name: "Run box prompt" }));
  fireEvent.click(await screen.findByRole("button", { name: "Open saved mask" }));
  expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: "c".repeat(32) }),
    expect.objectContaining({ source_id: source.id, selection, box_xyxy: props.box }));
  expect("model_id" in onRun.mock.calls[0][0]).toBe(false);
  await waitFor(() => expect(screen.getByRole("button", { name: "Open saved mask" })).toBeEnabled());

  rerender(<MicrosamPanel {...props} box={[10, 12, 31, 37]} />);
  expect(screen.queryByRole("button", { name: "Open saved mask" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Run box prompt" }));
  await screen.findByText(/Empty mask saved/);
  expect(onRun.mock.calls[0][1]).not.toBe(onRun.mock.calls[1][1]);
  fireEvent.click(screen.getByRole("button", { name: "Open saved mask" }));
  expect(onOpen).toHaveBeenLastCalledWith(expect.objectContaining({ id: "d".repeat(32), object_count: 0 }),
    expect.objectContaining({ box_xyxy: [10, 12, 31, 37] }));
});

it("switches between Tiny, Base and Large with file-specific labels, deliberate setup, pinned requests and ViT-L note", async () => {
  const readyState: Record<MicrosamId, boolean> = {
    "micro-sam-vit-t-lm": false,
    "micro-sam-vit-b-lm": true,
    "micro-sam-vit-l-lm": false,
    "micro-sam-vit-t-em-organelles": false,
    "micro-sam-vit-b-em-organelles": false,
    "micro-sam-vit-l-em-organelles": false,
  };
  const setupCalls: Array<{ id: MicrosamId; mode: "download" | "weights" }> = [];
  const onRun = vi.fn(async (request: MicrosamRequest) => makeResult(request));
  const onOpen = vi.fn(async () => undefined);
  const previewJobs: SegmentationPreviewJobs = {
    run: vi.fn(async (_model, request, key) => makePreviewReply(request as MicrosamRequest, key)),
    cancel: vi.fn(async () => undefined),
  };

  function Harness() {
    const [modelId, setModelId] = useState<MicrosamId>(MICROSAM_ID);
    const [box, setBox] = useState<MicrosamBox | null>(baseBox);
    return (
      <MicrosamPanel
        key={`scope:${modelId}`}
        source={baseSource}
        selection={baseSelection}
        box={box}
        drawing={false}
        busy={false}
        modelId={modelId}
        onModelChange={setModelId}
        getStatus={async () => ({
          model_id: modelId,
          runtime_ready: true,
          model_ready: readyState[modelId],
          ready: readyState[modelId],
        })}
        setup={async (mode) => {
          setupCalls.push({ id: modelId, mode });
          readyState[modelId] = true;
          return { model_id: modelId, runtime_ready: true, model_ready: true, ready: true };
        }}
        cancelDownload={async () => false}
        onBox={setBox}
        onDraw={vi.fn()}
        previewJobs={previewJobs}
        onRun={onRun}
        onCancel={async () => undefined}
        onOpen={onOpen}
        onHandoff={vi.fn()}
      />
    );
  }

  render(<Harness />);
  const group = () => screen.getByRole("radiogroup", { name: "Model size" });
  expect(within(group()).getByRole("radio", { name: "Base" })).toHaveAttribute("aria-checked", "true");
  expect(screen.getByText("ViT-B")).toBeVisible();
  expect(screen.getByText("vit_b.pt")).toBeVisible();
  expect(screen.getByText("375 MB")).toBeVisible();
  expect(screen.queryByText(/one boundary pixel/i)).toBeNull();
  await screen.findByText("Light microscopy checkpoint ready.");

  // Base request omits model_id to preserve legacy contract.
  fireEvent.click(screen.getByRole("button", { name: "Run box prompt" }));
  await screen.findByRole("button", { name: "Open saved mask" });
  expect(onRun).toHaveBeenLastCalledWith(
    { source_id: baseSource.id, source_sha256: baseSource.sha256, selection: baseSelection, box_xyxy: baseBox },
    expect.any(String),
  );
  expect("model_id" in onRun.mock.calls[0][0]).toBe(false);

  // Switching to Tiny keeps the selected box, clears saved Base mask, and does NOT auto-download or auto-run.
  fireEvent.click(within(group()).getByRole("radio", { name: "Tiny" }));
  expect(screen.queryByRole("button", { name: "Open saved mask" })).toBeNull();
  expect(screen.getByText("XYXY [8, 12, 30, 37], zero-based pixel centres")).toBeVisible();
  expect(screen.getByText("ViT-T")).toBeVisible();
  expect(screen.getByText("40.7 MB")).toBeVisible();
  expect(screen.queryByText(/one boundary pixel/i)).toBeNull();
  const tinyDownload = await screen.findByRole("button", { name: "Download checkpoint (40.7 MB)" });
  expect(screen.getByText(/The 40\.7 MB ViT-T checkpoint/)).toBeVisible();
  expect(screen.getAllByText("vit_t.pt").length).toBeGreaterThanOrEqual(2);
  expect(screen.getByRole("button", { name: "Run box prompt" })).toBeDisabled();
  expect(setupCalls).toEqual([]);
  expect(onRun).toHaveBeenCalledTimes(1);

  fireEvent.click(tinyDownload);
  expect(setupCalls).toEqual([{ id: "micro-sam-vit-t-lm", mode: "download" }]);
  await screen.findByText("ViT-T light microscopy checkpoint (vit_t.pt) ready.");

  fireEvent.click(screen.getByRole("button", { name: "Preview segmentation" }));
  await screen.findByRole("region", { name: "Segmentation preview" });
  expect(previewJobs.run).toHaveBeenLastCalledWith(
    "microsam",
    expect.objectContaining({ model_id: "micro-sam-vit-t-lm", box_xyxy: baseBox }),
    expect.any(String),
  );

  fireEvent.click(screen.getByRole("button", { name: "Run box prompt" }));
  await screen.findByRole("button", { name: "Open saved mask" });
  expect(onRun).toHaveBeenLastCalledWith(
    {
      source_id: baseSource.id,
      source_sha256: baseSource.sha256,
      selection: baseSelection,
      box_xyxy: baseBox,
      model_id: "micro-sam-vit-t-lm",
    },
    expect.any(String),
  );

  // Switching to Large shows exact ViT-L size/file and concise one-pixel disclosure.
  fireEvent.click(within(group()).getByRole("radio", { name: "Large" }));
  expect(screen.queryByRole("region", { name: "Segmentation preview" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Open saved mask" })).toBeNull();
  expect(screen.getByText("ViT-L")).toBeVisible();
  expect(screen.getByText("1.25 GB")).toBeVisible();
  expect(
    screen.getByText(/On one publisher example, Loci and the upstream model agreed with each other\. Both differed from the deposited mask by one boundary pixel\./i),
  ).toBeVisible();
  await screen.findByRole("button", { name: "Download checkpoint (1.25 GB)" });
  expect(screen.getByText(/The 1\.25 GB ViT-L checkpoint/)).toBeVisible();
  expect(screen.getAllByText("vit_l.pt").length).toBeGreaterThanOrEqual(2);
  fireEvent.click(screen.getByRole("button", { name: "Choose checkpoint" }));
  expect(setupCalls[1]).toEqual({ id: "micro-sam-vit-l-lm", mode: "weights" });
  await screen.findByText("ViT-L light microscopy checkpoint (vit_l.pt) ready.");
  fireEvent.click(screen.getByRole("button", { name: "Run box prompt" }));
  await screen.findByRole("button", { name: "Open saved mask" });
  expect(onRun).toHaveBeenLastCalledWith(
    expect.objectContaining({ model_id: "micro-sam-vit-l-lm" }),
    expect.any(String),
  );
  fireEvent.change(screen.getByRole("combobox", { name: "Microscopy" }), { target: { value: "em" } });
  expect(within(group()).getByRole("radio", { name: "Large" })).toHaveAttribute("aria-checked", "true");
  expect(screen.queryByText(/one boundary pixel/i)).toBeNull();
  expect(screen.queryByText("Open standalone TIFF handoff")).toBeNull();
  expect(screen.queryByRole("button", { name: "Open saved mask" })).toBeNull();
  await screen.findByRole("button", { name: "Download checkpoint (1.25 GB)" });
  expect(screen.getByText(/EM organelles · humorous-crab v3/)).toBeVisible();
  expect(setupCalls).toHaveLength(2);
  fireEvent.click(within(group()).getByRole("radio", { name: "Base" }));
  fireEvent.click(await screen.findByRole("button", { name: "Download checkpoint (375 MB)" }));
  expect(setupCalls[2]).toEqual({ id: "micro-sam-vit-b-em-organelles", mode: "download" });
  await screen.findByText("ViT-B electron microscopy checkpoint (vit_b.pt) ready.");
  fireEvent.click(screen.getByRole("button", { name: "Run box prompt" }));
  await screen.findByRole("button", { name: "Open saved mask" });
  expect(onRun).toHaveBeenLastCalledWith(expect.objectContaining({
    model_id: "micro-sam-vit-b-em-organelles", box_xyxy: baseBox,
  }), expect.any(String));
  fireEvent.change(screen.getByRole("combobox", { name: "Microscopy" }), { target: { value: "lm" } });
  await screen.findByText("Light microscopy checkpoint ready.");
  expect(screen.getByRole("button", { name: "Open standalone TIFF handoff" })).toBeVisible();
});

it("supports keyboard navigation and preserves focus across keyed model remounts", async () => {
  function KeyedHarness() {
    const [modelId, setModelId] = useState<MicrosamId>(MICROSAM_ID);
    return (
      <MicrosamPanel
        key={`scope:${modelId}`}
        source={baseSource}
        selection={baseSelection}
        box={baseBox}
        drawing={false}
        busy={false}
        modelId={modelId}
        onModelChange={setModelId}
        getStatus={async () => ({ model_id: modelId, runtime_ready: true, model_ready: true, ready: true })}
        setup={async () => null}
        cancelDownload={async () => false}
        onBox={vi.fn()}
        onDraw={vi.fn()}
        onRun={async () => null}
        onCancel={async () => undefined}
        onOpen={async () => undefined}
        onHandoff={vi.fn()}
      />
    );
  }

  render(<KeyedHarness />);
  await screen.findByText("Light microscopy checkpoint ready.");

  const baseRadio = screen.getByRole("radio", { name: "Base" });
  expect(baseRadio).toHaveAttribute("tabindex", "0");
  expect(screen.getByRole("radio", { name: "Tiny" })).toHaveAttribute("tabindex", "-1");
  expect(screen.getByRole("radio", { name: "Large" })).toHaveAttribute("tabindex", "-1");

  baseRadio.focus();
  fireEvent.keyDown(baseRadio, { key: "ArrowRight" });
  const largeRadio = screen.getByRole("radio", { name: "Large" });
  expect(largeRadio).toHaveAttribute("aria-checked", "true");
  expect(largeRadio).toHaveFocus();
  await screen.findByText("ViT-L light microscopy checkpoint (vit_l.pt) ready.");

  // Wrap around from Large to Tiny.
  fireEvent.keyDown(largeRadio, { key: "ArrowRight" });
  const tinyRadio = screen.getByRole("radio", { name: "Tiny" });
  expect(tinyRadio).toHaveAttribute("aria-checked", "true");
  expect(tinyRadio).toHaveFocus();
  await screen.findByText("ViT-T light microscopy checkpoint (vit_t.pt) ready.");

  // Wrap backward from Tiny to Large, then Home back to Tiny, End to Large.
  fireEvent.keyDown(tinyRadio, { key: "ArrowLeft" });
  expect(screen.getByRole("radio", { name: "Large" })).toHaveFocus();
  fireEvent.keyDown(screen.getByRole("radio", { name: "Large" }), { key: "Home" });
  expect(screen.getByRole("radio", { name: "Tiny" })).toHaveFocus();
  fireEvent.keyDown(screen.getByRole("radio", { name: "Tiny" }), { key: "End" });
  expect(screen.getByRole("radio", { name: "Large" })).toHaveFocus();
});

it("disables model selection while drawing, busy, downloading, previewing or running", async () => {
  const onModelChange = vi.fn();
  const downloadGate = deferred<MicrosamStatus | null>();
  const previewGate = deferred<unknown>();
  const runGate = deferred<ResearchResult | null>();
  const status: MicrosamStatus = { model_id: MICROSAM_ID, runtime_ready: true, model_ready: false, ready: false };

  const baseProps = {
    source: baseSource,
    selection: baseSelection,
    box: baseBox,
    drawing: false,
    busy: false,
    modelId: MICROSAM_ID as MicrosamId,
    onModelChange,
    getStatus: async () => status,
    setup: vi.fn(() => downloadGate.promise),
    cancelDownload: async () => false,
    onBox: vi.fn(),
    onDraw: vi.fn(),
    previewJobs: { run: vi.fn(() => previewGate.promise), cancel: vi.fn(async () => undefined) },
    onRun: vi.fn(() => runGate.promise),
    onCancel: async () => undefined,
    onOpen: async () => undefined,
    onHandoff: vi.fn(),
  };

  const { rerender } = render(<MicrosamPanel {...baseProps} drawing={true} />);
  await screen.findByRole("button", { name: "Download checkpoint (375 MB)" });
  const radios = () => screen.getAllByRole("radio");
  for (const radio of radios()) expect(radio).toBeDisabled();
  fireEvent.click(screen.getByRole("radio", { name: "Tiny" }));
  fireEvent.keyDown(screen.getByRole("radio", { name: "Base" }), { key: "ArrowLeft" });
  expect(onModelChange).not.toHaveBeenCalled();

  rerender(<MicrosamPanel {...baseProps} drawing={false} busy={true} />);
  for (const radio of radios()) expect(radio).toBeDisabled();

  rerender(<MicrosamPanel {...baseProps} drawing={false} busy={false} />);
  for (const radio of radios()) expect(radio).toBeEnabled();

  // Active download disables selection and shows file-specific download progress.
  fireEvent.click(screen.getByRole("button", { name: "Download checkpoint (375 MB)" }));
  await screen.findByText("Downloading and verifying vit_b.pt…");
  for (const radio of radios()) expect(radio).toBeDisabled();
  downloadGate.resolve({ model_id: MICROSAM_ID, runtime_ready: true, model_ready: true, ready: true });
  await screen.findByText("Light microscopy checkpoint ready.");
  for (const radio of radios()) expect(radio).toBeEnabled();

  // Active preview disables selection until preview finishes.
  fireEvent.click(screen.getByRole("button", { name: "Preview segmentation" }));
  await screen.findByRole("button", { name: "Cancel preview" });
  for (const radio of radios()) expect(radio).toBeDisabled();
  const previewKey = (baseProps.previewJobs.run as ReturnType<typeof vi.fn>).mock.calls[0][2] as string;
  previewGate.resolve(
    makePreviewReply(
      { source_id: baseSource.id, source_sha256: baseSource.sha256, selection: baseSelection, box_xyxy: baseBox },
      previewKey,
    ),
  );
  await screen.findByRole("region", { name: "Segmentation preview" });
  for (const radio of radios()) expect(radio).toBeEnabled();

  // Active inference run disables selection until run settles.
  fireEvent.click(screen.getByRole("button", { name: "Run box prompt" }));
  await screen.findByRole("button", { name: "Cancel box prompt" });
  for (const radio of radios()) expect(radio).toBeDisabled();
  runGate.resolve(null);
  await waitFor(() => expect(screen.getByRole("radio", { name: "Tiny" })).toBeEnabled());
});

it("rejects mismatched setup status, mismatched setup replies, stale async status and mismatched previews/results", async () => {
  // 1. Mismatched getStatus reply for Tiny (returns Base status) is rejected.
  const wrongStatus = vi.fn(async (): Promise<MicrosamStatus> => ({
    model_id: MICROSAM_ID, runtime_ready: true, model_ready: true, ready: true,
  }));
  const { rerender } = render(
    <MicrosamPanel
      source={baseSource}
      selection={baseSelection}
      box={baseBox}
      drawing={false}
      busy={false}
      modelId="micro-sam-vit-t-lm"
      onModelChange={vi.fn()}
      getStatus={wrongStatus}
      setup={async () => null}
      cancelDownload={async () => false}
      onBox={vi.fn()}
      onDraw={vi.fn()}
      onRun={async () => null}
      onCancel={async () => undefined}
      onOpen={async () => undefined}
      onHandoff={vi.fn()}
    />,
  );
  expect(await screen.findByRole("alert")).toHaveTextContent(/does not match ViT-T \(vit_t\.pt\)/);
  expect(screen.getByRole("button", { name: "Run box prompt" })).toBeDisabled();
  expect(screen.queryByText(/ready/i)).toBeNull();

  // 2. Stale getStatus from previous model does not adopt after model changes without remount.
  const slowBase = deferred<MicrosamStatus>();
  const fastTiny = deferred<MicrosamStatus>();
  rerender(
    <MicrosamPanel
      source={baseSource}
      selection={baseSelection}
      box={baseBox}
      drawing={false}
      busy={false}
      modelId={MICROSAM_ID}
      onModelChange={vi.fn()}
      getStatus={() => slowBase.promise}
      setup={async () => null}
      cancelDownload={async () => false}
      onBox={vi.fn()}
      onDraw={vi.fn()}
      onRun={async () => null}
      onCancel={async () => undefined}
      onOpen={async () => undefined}
      onHandoff={vi.fn()}
    />,
  );
  rerender(
    <MicrosamPanel
      source={baseSource}
      selection={baseSelection}
      box={baseBox}
      drawing={false}
      busy={false}
      modelId="micro-sam-vit-t-lm"
      onModelChange={vi.fn()}
      getStatus={() => fastTiny.promise}
      setup={async () => ({ model_id: MICROSAM_ID, runtime_ready: true, model_ready: true, ready: true })}
      cancelDownload={async () => false}
      onBox={vi.fn()}
      onDraw={vi.fn()}
      previewJobs={{
        run: async (_model, request, key) =>
          makePreviewReply(request as MicrosamRequest, key, MICROSAM_ID, MICROSAM_VARIANTS[MICROSAM_ID].sha256),
        cancel: async () => undefined,
      }}
      onRun={async (request) => makeResult(request, MICROSAM_ID)}
      onCancel={async () => undefined}
      onOpen={async () => undefined}
      onHandoff={vi.fn()}
    />,
  );
  slowBase.resolve({ model_id: MICROSAM_ID, runtime_ready: true, model_ready: true, ready: true });
  fastTiny.resolve({ model_id: "micro-sam-vit-t-lm", runtime_ready: true, model_ready: false, ready: false });
  await screen.findByRole("button", { name: "Download checkpoint (40.7 MB)" });

  // 3. Mismatched setup() reply is rejected and does not mark Tiny ready.
  fireEvent.click(screen.getByRole("button", { name: "Download checkpoint (40.7 MB)" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/does not match ViT-T \(vit_t\.pt\)/);
  expect(screen.getByRole("button", { name: "Run box prompt" })).toBeDisabled();

  // 4. When Tiny is ready, mismatched preview receipt AND mismatched run receipt are both rejected.
  cleanup();
  render(
    <MicrosamPanel
      source={baseSource}
      selection={baseSelection}
      box={baseBox}
      drawing={false}
      busy={false}
      modelId="micro-sam-vit-t-lm"
      onModelChange={vi.fn()}
      getStatus={async () => ({ model_id: "micro-sam-vit-t-lm", runtime_ready: true, model_ready: true, ready: true })}
      setup={async () => null}
      cancelDownload={async () => false}
      onBox={vi.fn()}
      onDraw={vi.fn()}
      previewJobs={{
        run: async (_model, request, key) =>
          makePreviewReply(request as MicrosamRequest, key, "micro-sam-vit-t-lm", MICROSAM_VARIANTS[MICROSAM_ID].sha256),
        cancel: async () => undefined,
      }}
      onRun={async (request) => makeResult(request, MICROSAM_ID)}
      onCancel={async () => undefined}
      onOpen={async () => undefined}
      onHandoff={vi.fn()}
    />,
  );
  await screen.findByText("ViT-T light microscopy checkpoint (vit_t.pt) ready.");
  fireEvent.click(screen.getByRole("button", { name: "Preview segmentation" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/differs from the selected model/i);
  expect(screen.queryByRole("region", { name: "Segmentation preview" })).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Run box prompt" }));
  await waitFor(() => expect(screen.getAllByRole("alert").some(el => /does not match/i.test(el.textContent ?? ""))).toBe(true));
  expect(screen.queryByRole("button", { name: "Open saved mask" })).toBeNull();
});

it("keeps status stable when parent passes fresh bound closures on box updates", async () => {
  const getStatusSpy = vi.fn(async (): Promise<MicrosamStatus> => ({
    model_id: "micro-sam-vit-t-lm", runtime_ready: true, model_ready: true, ready: true,
  }));
  const makeProps = (box: MicrosamBox) => ({
    source: baseSource,
    selection: baseSelection,
    box,
    drawing: false,
    busy: false,
    modelId: "micro-sam-vit-t-lm" as MicrosamId,
    onModelChange: vi.fn(),
    getStatus: () => getStatusSpy(),
    setup: async () => null,
    cancelDownload: async () => false,
    onBox: vi.fn(),
    onDraw: vi.fn(),
    onRun: async () => null,
    onCancel: async () => undefined,
    onOpen: async () => undefined,
    onHandoff: vi.fn(),
  });
  const { rerender } = render(<MicrosamPanel {...makeProps(baseBox)} />);
  await screen.findByText("ViT-T light microscopy checkpoint (vit_t.pt) ready.");
  expect(getStatusSpy).toHaveBeenCalledTimes(1);

  rerender(<MicrosamPanel {...makeProps([10, 12, 31, 37])} />);
  expect(screen.getByText("ViT-T light microscopy checkpoint (vit_t.pt) ready.")).toBeVisible();
  expect(getStatusSpy).toHaveBeenCalledTimes(1);
});

it("compares two deliberate previews on the same native box, switches layers and saves the active digest", async () => {
  vi.stubGlobal("crypto", webcrypto);
  const layer = vi.fn();
  let changed = false;
  const onRun = vi.fn(async (request: MicrosamRequest) => {
    const result = makeResult(request);
    result.microsam!.mask_sha256 = request.expected_mask_sha256!;
    return result;
  });
  const run: SegmentationPreviewJobs["run"] = vi.fn(async (_, value, key) => {
    const request = value as MicrosamRequest;
    const output = makePreviewReply(request, key);
    const data = Buffer.alloc(64 * 48);
    data[changed ? 3 : 0] = data[1] = 1;
    if (request.model_id) data[2] = 1;
    const packed = Buffer.alloc(data.length / 8);
    packed[0] = (request.model_id ? 6 : 2) + (changed ? 8 : 1);
    return { ...output, mask_yx_lsb: packed.toString("base64"),
      receipt: { ...output.receipt, shape_yx: [48, 64], axes: "YX", source_sha256: "4".repeat(64),
        mask_sha256: createHash("sha256").update(data).digest("hex"), foreground_pixels: request.model_id ? 3 : 2,
        prompt: { xyxy: request.box_xyxy, kind: "box", frame: "zero-based native pixel centres" } } };
  });
  function Subject({ box }: { box: MicrosamBox }) {
    const [modelId, setId] = useState<MicrosamId>(MICROSAM_ID);
    return <MicrosamPanel source={baseSource} selection={baseSelection} box={box} drawing={false} busy={false}
      modelId={modelId} onModelChange={setId} onMaskLayer={layer}
      getStatus={async () => ({ model_id: modelId, ready: true, runtime_ready: true, model_ready: true })}
      setup={vi.fn()} cancelDownload={vi.fn()} onBox={vi.fn()} onDraw={vi.fn()} previewJobs={{ run, cancel: vi.fn() }}
      onRun={onRun} onCancel={vi.fn()} onOpen={vi.fn()} onHandoff={vi.fn()} />;
  }
  const { rerender } = render(<Subject box={baseBox} />);
  const preview = async () => {
    const button = screen.getByRole("button", { name: "Preview segmentation" });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
  };
  await preview();
  fireEvent.click(await screen.findByRole("button", { name: "Pin Base for comparison" }));
  fireEvent.click(screen.getByRole("radio", { name: "Tiny" }));
  expect(screen.queryByRole("region", { name: "Segmentation preview" })).toBeNull();
  expect(screen.getByText(/Base pinned/)).toBeInTheDocument();
  expect(run).toHaveBeenCalledTimes(1);
  expect(layer).toHaveBeenLastCalledWith(null);
  await preview();
  const comparison = within(await screen.findByRole("region", { name: "Mask comparison" }));
  expect(comparison.getByText("1 pixel differs")).toBeVisible();
  const masks = layer.mock.calls.at(-1)![0];
  expect(masks.reference.model).toBe(MICROSAM_ID);
  expect(masks.current.model).toBe("micro-sam-vit-t-lm");
  fireEvent.click(comparison.getByRole("button", { name: "Image" }));
  expect(layer).toHaveBeenLastCalledWith(null);
  fireEvent.click(comparison.getByRole("button", { name: "Base" }));
  expect(layer).toHaveBeenLastCalledWith({ current: masks.reference, reference: null, solo: "reference" });
  fireEvent.click(screen.getByRole("button", { name: "Save Tiny mask" }));
  expect(onRun).toHaveBeenCalledWith(expect.objectContaining({
    model_id: "micro-sam-vit-t-lm", expected_mask_sha256: masks.current.digest,
  }), expect.any(String));
  expect(await screen.findByRole("button", { name: "Open saved mask" })).toBeEnabled();
  fireEvent.click(comparison.getByRole("button", { name: "Unpin Base" }));
  fireEvent.click(screen.getByRole("button", { name: "Pin Tiny for comparison" }));
  changed = true;
  await preview();
  expect(await screen.findByRole("button", { name: "Pin Tiny for comparison" })).toBeVisible();
  expect(screen.queryByRole("button", { name: "Open saved mask" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Pin Tiny for comparison" }));
  rerender(<Subject box={[8, 12, 32, 42]} />);
  expect(layer).toHaveBeenLastCalledWith(null);
  expect(screen.queryByText(/pinned/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Open saved mask" })).toBeNull();
  rerender(<Subject box={baseBox} />);
  expect(screen.queryByRole("region", { name: "Mask comparison" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Segmentation preview" })).toBeNull();
});
