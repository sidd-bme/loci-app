// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { DYNACELL_NUCLEUS } from "../shared/dynacell";
import { mindGrabArchive } from "../shared/mindgrab";
import type { AgentZooModel, ResearchDesktopApi, ResearchSelection, ResearchSource } from "../shared/research-contracts";
import { AgentZooGrant } from "./AgentZooGrant";

const cases: Array<{
  model: AgentZooModel;
  source: ResearchSource;
  selection: ResearchSelection;
  declaration: RegExp;
}> = [
  {
    model: { id: "dynacell-ipsc-nucleus", sha256: DYNACELL_NUCLEUS.sha256, declaration: "healthy-unperturbed-ipsc-phase3d" },
    source: {
      id: "a".repeat(32), sha256: "b".repeat(64), name: "Time lapse", source_kind: "native",
      metadata: {
        format: "OME-TIFF", sample_semantics: "none", dimensions: { x: 512, y: 512, z: 15, t: 2, c: 2, s: 1 },
        channel_names: ["Nuclei", "Phase3D"], channel_dtypes: ["float32", "float32"],
        physical_calibration: { axes: "ZYX", unit: "µm", spacing: [0.29, 0.108, 0.108] },
      },
    },
    selection: { x: 0, y: 0, width: 512, height: 512, z: 0, z_stop: 15, t: 1, c: 1, level: 0 },
    declaration: /reconstructed Phase3D from healthy, unperturbed WTC-11 iPSCs/,
  },
  {
    model: { id: "mindgrab", sha256: mindGrabArchive("darwin").sha256, declaration: "structural-head-mri" },
    source: {
      id: "e".repeat(32), sha256: "f".repeat(64), name: "MRI", source_kind: "medical",
      metadata: { format: "nifti", shape: [4, 6, 5], geometry: {
        axes: "ZYX", unit: "mm", frame: "LPS", affine: [[-1,0,0,4],[0,1,0,5],[0,0,2,6],[0,0,0,1]],
      } },
    },
    selection: { x: 0, y: 0, width: 5, height: 6, z: 0, z_stop: 4, t: 0, c: 0, level: 0 },
    declaration: /uncropped structural head MRI/,
  },
];

afterEach(cleanup);

it.each(cases)("confirms one complete installed $model.id volume without running or installing", async ({ model, source, selection, declaration }) => {
  const status = vi.fn().mockResolvedValue("ready"), install = vi.fn(), onChange = vi.fn();
  const api = {
    dynacellStatus: status, cancelDynacellInstall: vi.fn(), installDynacell: install,
    mindGrabSupported: true, mindGrabRuntimeStatus: status, cancelMindGrabDownload: vi.fn(), installMindGrabRuntime: install,
  } as unknown as ResearchDesktopApi;
  const props = { api, source, selection, pumaIssue: null, study: false, busy: false, browsing: false, available: [model], selected: [], onChange };
  const { rerender } = render(<AgentZooGrant {...props} study />);
  fireEvent.click(screen.getByText("Share an image model"));
  fireEvent.change(screen.getByLabelText("Model Zoo"), { target: { value: model.id } });
  expect(screen.getByText(/single image/)).toBeVisible();
  rerender(<AgentZooGrant {...props} selection={{ ...selection, z_stop: 2 }} />);
  expect(screen.getByText(/include all Z sections/)).toBeVisible();
  rerender(<AgentZooGrant {...props} selection={{ ...selection, width: selection.width - 1 }} />);
  expect(screen.getByText(/full field/)).toBeVisible();
  expect(status).not.toHaveBeenCalled();
  rerender(<AgentZooGrant {...props} />);
  expect(await screen.findByText(declaration)).toBeVisible();
  expect(screen.getByText(/middle section/)).toBeVisible();
  expect(onChange).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Confirm specimen and add" }));
  expect(onChange).toHaveBeenCalledExactlyOnceWith([model]);
  expect(install).not.toHaveBeenCalled();
});
