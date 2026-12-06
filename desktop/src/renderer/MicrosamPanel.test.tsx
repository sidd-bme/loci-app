// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MICROSAM_ID, MICROSAM_KIND, type MicrosamBox, type MicrosamRequest, type MicrosamStatus } from "../shared/microsam";
import type { ResearchResult, ResearchSource } from "../shared/research-contracts";
import { MicrosamPanel } from "./MicrosamPanel";

afterEach(cleanup);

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
    microsam: { model: MICROSAM_ID, prompt: { xyxy: request.box_xyxy }, mask_sha256: "f".repeat(64) },
  }));
  const props = {
    source, selection, box: [8, 12, 30, 37] as MicrosamBox, drawing: false, busy: false,
    getStatus: async () => status, setup, cancelDownload: async () => false,
    onBox: vi.fn(), onDraw: vi.fn(), onRun, onCancel: async () => undefined, onOpen, onHandoff: vi.fn(),
  };
  const { rerender } = render(<MicrosamPanel {...props} />);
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
