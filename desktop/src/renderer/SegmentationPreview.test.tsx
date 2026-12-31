// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { INSTANSEG_MODEL_ID, INSTANSEG_WEIGHTS_SHA256 } from "../shared/instanseg";
import { MICROSAM_ID, MICROSAM_VARIANTS, type MicrosamId, type MicrosamRequest } from "../shared/microsam";
import { PLANTSEG_WEIGHTS } from "../shared/plantseg";
import { TAPENADE_ARCHIVE_SHA256, TAPENADE_MODEL_ID } from "../shared/tapenade";
import { checkedSegmentationPreview, SegmentationPreview, type PreviewModel } from "./SegmentationPreview";

afterEach(cleanup);

const overlay = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB";
const plane = { t: 0, c: 0, z: 2, x: 0, y: 0, width: 64, height: 48, level: 0 };

function makeMicrosamRequest(modelId?: MicrosamId): MicrosamRequest {
  const base = {
    source_id: "a".repeat(32),
    source_sha256: "b".repeat(64),
    selection: plane,
    box_xyxy: [4, 6, 30, 34] as [number, number, number, number],
  };
  return modelId ? { ...base, model_id: modelId } : base;
}

function makeReply(
  model: PreviewModel,
  request: { source_id: string; source_sha256: string; selection: { z: number; z_stop?: number } },
  key: string,
  receipt: unknown,
  layers: Array<{ name: string; objects_on_plane: number; overlay: string }>,
) {
  const z =
    request.selection.z +
    (typeof request.selection.z_stop === "number"
      ? Math.floor((request.selection.z_stop - request.selection.z) / 2)
      : 0);
  return {
    job: {
      id: "4".repeat(32),
      owner: null,
      operation: `${model}_preview`,
      request_key: key,
      request: { source_id: request.source_id, task_request: request },
      state: "succeeded",
      cancel_requested: false,
      result_ids: [],
    },
    request,
    receipt,
    source_z: z,
    layers,
  };
}

describe("checkedSegmentationPreview", () => {
  it("binds legacy omitted-model_id µSAM preview requests to ViT-B and its digest", () => {
    const request = makeMicrosamRequest();
    const key = "microsam-preview:test-base";
    const variant = MICROSAM_VARIANTS[MICROSAM_ID];
    const reply = makeReply(
      "microsam",
      request,
      key,
      { model: variant.id, weights_sha256: variant.sha256 },
      [{ name: "Box mask", objects_on_plane: 1, overlay }],
    );

    expect(checkedSegmentationPreview("microsam", request, key, reply)).toEqual({
      views: [{ name: "Box mask", objects_on_plane: 1, overlay }],
      z: 2,
    });
  });

  it.each<MicrosamId>(Object.values(MICROSAM_VARIANTS).map(model => model.id))(
    "accepts matching µSAM model ID and digest for %s",
    (modelId) => {
      const request = makeMicrosamRequest(modelId);
      const key = `microsam-preview:${modelId}`;
      const variant = MICROSAM_VARIANTS[modelId];
      const reply = makeReply(
        "microsam",
        request,
        key,
        { model: variant.id, weights_sha256: variant.sha256 },
        [{ name: "Box mask", objects_on_plane: 1, overlay }],
      );

      expect(checkedSegmentationPreview("microsam", request, key, reply)).toEqual({
        views: [{ name: "Box mask", objects_on_plane: 1, overlay }],
        z: 2,
      });
    },
  );

  it("rejects mismatched µSAM model ID, mismatched digest, unknown model_id and altered reply request", () => {
    const tinyReq = makeMicrosamRequest("micro-sam-vit-t-lm");
    const key = "microsam-preview:mismatch";
    const emReq = makeMicrosamRequest("micro-sam-vit-t-em-organelles");
    expect(() => checkedSegmentationPreview("microsam", emReq, key,
      makeReply("microsam", emReq, key, {
        model: emReq.model_id, weights_sha256: MICROSAM_VARIANTS["micro-sam-vit-t-lm"].sha256,
      }, [{ name: "Box mask", objects_on_plane: 1, overlay }]))).toThrow();

    // Wrong receipt model ID (Base receipt for Tiny request)
    expect(() =>
      checkedSegmentationPreview(
        "microsam",
        tinyReq,
        key,
        makeReply(
          "microsam",
          tinyReq,
          key,
          { model: MICROSAM_ID, weights_sha256: MICROSAM_VARIANTS[MICROSAM_ID].sha256 },
          [{ name: "Box mask", objects_on_plane: 1, overlay }],
        ),
      ),
    ).toThrow(/differs from the selected model/i);

    // Right model ID, wrong weights digest (Tiny ID + Large digest)
    expect(() =>
      checkedSegmentationPreview(
        "microsam",
        tinyReq,
        key,
        makeReply(
          "microsam",
          tinyReq,
          key,
          { model: "micro-sam-vit-t-lm", weights_sha256: MICROSAM_VARIANTS["micro-sam-vit-l-lm"].sha256 },
          [{ name: "Box mask", objects_on_plane: 1, overlay }],
        ),
      ),
    ).toThrow(/differs from the selected model/i);

    // Unknown model_id in request fails closed even if receipt echoes it
    const badReq = { ...makeMicrosamRequest(), model_id: "micro-sam-vit-h-lm" as MicrosamId };
    expect(() =>
      checkedSegmentationPreview(
        "microsam",
        badReq,
        key,
        makeReply(
          "microsam",
          badReq,
          key,
          { model: "micro-sam-vit-h-lm", weights_sha256: MICROSAM_VARIANTS[MICROSAM_ID].sha256 },
          [{ name: "Box mask", objects_on_plane: 1, overlay }],
        ),
      ),
    ).toThrow(/differs from the selected model/i);

    // Reply request mismatches model_id
    const swappedReply = makeReply(
      "microsam",
      tinyReq,
      key,
      { model: "micro-sam-vit-t-lm", weights_sha256: MICROSAM_VARIANTS["micro-sam-vit-t-lm"].sha256 },
      [{ name: "Box mask", objects_on_plane: 1, overlay }],
    );
    swappedReply.request = makeMicrosamRequest("micro-sam-vit-l-lm");
    expect(() => checkedSegmentationPreview("microsam", tinyReq, key, swappedReply)).toThrow(
      /differs from the selected model/i,
    );
  });

  it("preserves checkpoint validation for instanseg, plantseg and tapenade", () => {
    const instansegReq = { source_id: "a".repeat(32), source_sha256: "b".repeat(64), series: 0, selection: plane };
    expect(
      checkedSegmentationPreview(
        "instanseg",
        instansegReq,
        "instanseg-preview:1",
        makeReply(
          "instanseg",
          instansegReq,
          "instanseg-preview:1",
          { model_id: INSTANSEG_MODEL_ID, weights_sha256: INSTANSEG_WEIGHTS_SHA256 },
          [
            { name: "Nuclei", objects_on_plane: 3, overlay },
            { name: "Cells", objects_on_plane: 3, overlay },
          ],
        ),
      ),
    ).toEqual({
      views: [
        { name: "Nuclei", objects_on_plane: 3, overlay },
        { name: "Cells", objects_on_plane: 3, overlay },
      ],
      z: 2,
    });

    const stackSelection = { ...plane, z: 2, z_stop: 6 };
    const plantsegReq = { source_id: "a".repeat(32), source_sha256: "b".repeat(64), series: 0, selection: stackSelection };
    expect(
      checkedSegmentationPreview(
        "plantseg",
        plantsegReq,
        "plantseg-preview:1",
        makeReply(
          "plantseg",
          plantsegReq,
          "plantseg-preview:1",
          { decoder: { boundary: { weights_sha256: PLANTSEG_WEIGHTS.sha256 } } },
          [{ name: "Cells", objects_on_plane: 4, overlay }],
        ),
      ),
    ).toEqual({ views: [{ name: "Cells", objects_on_plane: 4, overlay }], z: 4 });

    const tapenadeReq = { source_id: "a".repeat(32), source_sha256: "b".repeat(64), series: 0, selection: stackSelection };
    expect(
      checkedSegmentationPreview(
        "tapenade",
        tapenadeReq,
        "tapenade-preview:1",
        makeReply(
          "tapenade",
          tapenadeReq,
          "tapenade-preview:1",
          { model_id: TAPENADE_MODEL_ID, archive_sha256: TAPENADE_ARCHIVE_SHA256 },
          [{ name: "Nuclei", objects_on_plane: 5, overlay }],
        ),
      ),
    ).toEqual({ views: [{ name: "Nuclei", objects_on_plane: 5, overlay }], z: 4 });

    expect(() =>
      checkedSegmentationPreview(
        "tapenade",
        tapenadeReq,
        "tapenade-preview:1",
        makeReply(
          "tapenade",
          tapenadeReq,
          "tapenade-preview:1",
          { model_id: TAPENADE_MODEL_ID, archive_sha256: "0".repeat(64) },
          [{ name: "Nuclei", objects_on_plane: 5, overlay }],
        ),
      ),
    ).toThrow(/differs from the selected model/i);
  });
});

describe("SegmentationPreview component", () => {
  it.each(["tapenade", "plantseg"] as const)("explains %s volume cost and keeps cancellation available", (model) => {
    const request = { source_id: "a".repeat(32), source_sha256: "b".repeat(64), series: 0,
      selection: { t: 0, z: 2, z_stop: 6, c: 0, x: 0, y: 0, width: 64, height: 64, level: 0 } };
    const jobs = { run: vi.fn(() => new Promise(() => {})), cancel: vi.fn(async () => undefined) };
    render(<SegmentationPreview model={model} request={request} disabled={false} jobs={jobs} />);
    expect(screen.getByRole("status").textContent).toContain("Saving runs the model again");
    fireEvent.click(screen.getByRole("button", { name: "Preview segmentation" }));
    expect(screen.getByRole("status").textContent).toContain("Processing the selected volume");
    fireEvent.click(screen.getByRole("button", { name: "Cancel preview" }));
    expect(jobs.cancel).toHaveBeenCalledWith(model, expect.stringMatching(new RegExp("^" + model + "-preview:")));
  });
  it("clears prior previews/errors and ignores stale replies when request.model_id changes", async () => {
    const tinyReq = makeMicrosamRequest("micro-sam-vit-t-lm");
    const largeReq = makeMicrosamRequest("micro-sam-vit-l-lm");
    let resolveTiny!: (value: unknown) => void;
    const onActiveChange = vi.fn();
    const run = vi.fn((_model, request, key) => {
      if ((request as MicrosamRequest).model_id === "micro-sam-vit-t-lm") {
        return new Promise((resolve) => {
          resolveTiny = resolve;
        });
      }
      return Promise.resolve(
        makeReply(
          "microsam",
          largeReq,
          key,
          { model: "micro-sam-vit-l-lm", weights_sha256: MICROSAM_VARIANTS["micro-sam-vit-l-lm"].sha256 },
          [{ name: "Box mask", objects_on_plane: 1, overlay }],
        ),
      );
    });
    const jobs = { run, cancel: vi.fn(async () => undefined) };

    const { rerender } = render(
      <SegmentationPreview
        model="microsam"
        request={tinyReq}
        disabled={false}
        jobs={jobs}
        onActiveChange={onActiveChange}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Preview segmentation" }));
    expect(onActiveChange).toHaveBeenCalledWith(true);

    // Switch request to Large while Tiny preview is still in flight.
    rerender(
      <SegmentationPreview
        model="microsam"
        request={largeReq}
        disabled={false}
        jobs={jobs}
        onActiveChange={onActiveChange}
      />,
    );

    const tinyKey = run.mock.calls[0][2];
    resolveTiny(
      makeReply(
        "microsam",
        tinyReq,
        tinyKey,
        { model: "micro-sam-vit-t-lm", weights_sha256: MICROSAM_VARIANTS["micro-sam-vit-t-lm"].sha256 },
        [{ name: "Box mask", objects_on_plane: 1, overlay }],
      ),
    );
    await waitFor(() => expect(onActiveChange).toHaveBeenLastCalledWith(false));
    expect(screen.queryByRole("region", { name: "Segmentation preview" })).toBeNull();

    // Running preview for Large now succeeds and renders.
    fireEvent.click(screen.getByRole("button", { name: "Preview segmentation" }));
    await screen.findByRole("region", { name: "Segmentation preview" });

    // Switching back to Tiny hides the Large preview immediately.
    rerender(
      <SegmentationPreview
        model="microsam"
        request={tinyReq}
        disabled={false}
        jobs={jobs}
        onActiveChange={onActiveChange}
      />,
    );
    expect(screen.queryByRole("region", { name: "Segmentation preview" })).toBeNull();

    // A preview failure on Tiny does not leak onto Large after switching.
    run.mockRejectedValueOnce(new Error("Tiny preview failed."));
    fireEvent.click(screen.getByRole("button", { name: "Preview segmentation" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Tiny preview failed.");
    rerender(
      <SegmentationPreview
        model="microsam"
        request={largeReq}
        disabled={false}
        jobs={jobs}
        onActiveChange={onActiveChange}
      />,
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
