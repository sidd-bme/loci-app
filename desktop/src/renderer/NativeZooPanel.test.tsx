// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { nativeZooModels } from "../shared/native-zoo";
import type { ResearchDesktopApi, ResearchSource } from "../shared/research-contracts";
import { NativeZooPanel } from "./NativeZooPanel";

afterEach(cleanup);

it("previews and runs the currently selected embryo channel after setup", async () => {
  const dimensions = { t: 1, c: 2, z: 40, y: 160, x: 160, s: 1 };
  const source: ResearchSource = {
    id: "a".repeat(32),
    sha256: "b".repeat(64),
    name: "Embryo stack",
    source_kind: "native",
    metadata: {
      axes: "TCZYX",
      selected_series: 2,
      dimensions,
      levels: [{ index: 0, dimensions }],
      sample_semantics: "none",
      channel_dtypes: ["uint16", "uint16"],
    },
  };
  const selection = { level: 0, t: 0, c: 0, z: 2, y: 8, x: 16, height: 128, width: 128 };
  const api = {
    nativeZooStatus: vi.fn().mockResolvedValue({
      model_id: nativeZooModels.embryo.modelId,
      platform_supported: true,
      model_ready: true,
      runtime_ready: true,
      ready: true,
    }),
  } as unknown as ResearchDesktopApi;
  const onJob = vi.fn().mockResolvedValue(null);
  const props = {
    model: "embryo" as const, source, selection, api, selected: null, busy: false,
    onJob, onRegion: vi.fn(), onDraw: vi.fn(), onCancel: vi.fn(), onOpen: vi.fn(),
  };
  const { rerender } = render(<NativeZooPanel {...props} />);
  const preview = screen.getByRole("button", { name: "Preview region" });
  expect(preview).toBeDisabled();
  expect(preview).toHaveAccessibleDescription(/membrane-labelled mouse embryo/);
  await waitFor(() => expect(preview).toBeEnabled());
  expect(onJob).not.toHaveBeenCalled();

  fireEvent.click(preview);
  const request = {
    source_id: source.id,
    source_sha256: source.sha256,
    series: 2,
    selection: { ...selection, z_stop: 34 },
    embryo_membrane_confirmed: true,
  };
  expect(onJob).toHaveBeenCalledExactlyOnceWith("preview", request, expect.stringMatching(/^embryo-preview:/));
  await waitFor(() => expect(preview).toBeEnabled());

  rerender(<NativeZooPanel {...props} selection={{ ...selection, c: 1 }} />);
  const run = screen.getByRole("button", { name: "Run and save boundary volume" });
  expect(run).toBeEnabled();
  expect(run).toHaveAccessibleDescription(/membrane-labelled mouse embryo/);
  fireEvent.click(run);
  expect(onJob).toHaveBeenLastCalledWith("run", {
    ...request, selection: { ...request.selection, c: 1 },
  }, expect.stringMatching(/^embryo-run:/));
  await waitFor(() => expect(run).toBeEnabled());
});
