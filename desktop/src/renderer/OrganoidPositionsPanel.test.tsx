// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResearchSource } from "../shared/research-contracts";
import {
  ORGANOID_POSITIONS_CHECKPOINT_SHA256, ORGANOID_POSITIONS_MODEL_ID,
  type OrganoidPositionsPreview, type OrganoidPositionsRequest, type OrganoidPositionsSet,
} from "../shared/organoid-positions";
import { OrganoidPositionsPanel } from "./OrganoidPositionsPanel";

const source: ResearchSource = {
  id: "a".repeat(32), sha256: "b".repeat(64), name: "nuclei.ome.tif", source_kind: "native",
  metadata: {
    axes: "TCZYX", format: "OME-TIFF", selected_series: 0,
    dimensions: { t: 3, c: 2, z: 21, y: 160, x: 240, s: 1 },
    channel_names: ["Nuclei", "Membrane"], channel_dtypes: ["uint16", "uint16"], sample_semantics: "none",
    physical_calibration: { axes: "ZYX", unit: "µm", spacing: [2, 0.32, 0.32] },
    timing: { source: "ome-time-increment", interval_unit: "s", uniform_interval: 480 },
  },
};
const view = { level: 0, t: 0, c: 0, z: 0, x: 0, y: 0, width: 240, height: 160 };
const request: OrganoidPositionsRequest = {
  source_id: source.id, source_sha256: source.sha256, series: 0,
  selection: { ...view, level: 0, x: 56, y: 16, width: 128, height: 128, z_stop: 21 },
};
const points = Array.from({ length: 22 }, (_, x) => ({ z: 2, x: x + 60, y: 30, raw_value: 100 * x }));
const preview: OrganoidPositionsPreview = {
  ...request, adopted: false, preview_id: "c".repeat(32), preview_sha256: "d".repeat(64), index: 2,
  image: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB", points,
  spacing_zyx_um: [2, 0.32, 0.32], interval_s: 480, context_frames: [0, 1],
  model_id: ORGANOID_POSITIONS_MODEL_ID, checkpoint_sha256: ORGANOID_POSITIONS_CHECKPOINT_SHA256,
};
const set: OrganoidPositionsSet = { ...preview, id: "e".repeat(32), positions_sha256: "e".repeat(64) };
const ready = { model_id: ORGANOID_POSITIONS_MODEL_ID, model_ready: true, runtime_ready: true, platform_supported: true, ready: true };

function harness() {
  return {
    api: {
      organoidPositionsStatus: vi.fn(async () => ready),
      setupOrganoidPositions: vi.fn(async () => ready),
      revokeOrganoidPositionsPreview: vi.fn(async () => undefined),
      saveOrganoidPositions: vi.fn(async () => set),
      listOrganoidPositions: vi.fn(async () => []),
      loadOrganoidPositions: vi.fn(async () => set),
    },
    source, view, viewScope: "source:time-0:z-0", locked: false, canNavigate: true, drawing: false,
    onActivate: vi.fn(), onAxis: vi.fn(), onCancel: vi.fn(async () => true),
    onPreview: vi.fn(async (_request: OrganoidPositionsRequest, _key: string): Promise<OrganoidPositionsPreview | null> => preview),
    onDraw: vi.fn(), onRegionChange: vi.fn(), onLocate: vi.fn(() => "source:time-0:z-2"), onClearFocus: vi.fn(),
  };
}

describe("OrganoidTracker positions", () => {
  afterEach(cleanup);

  it("keeps setup accessible behind requirements for an incompatible source", async () => {
    const props = harness();
    props.api.organoidPositionsStatus.mockResolvedValue({ ...ready, model_ready: false, ready: false });
    const untimed = { ...source, metadata: { ...source.metadata, timing: undefined } };
    render(<OrganoidPositionsPanel {...props} source={untimed} />);
    const setup = await screen.findByText("Download checkpoint");
    expect(setup).not.toBeVisible();
    fireEvent.click(screen.getByText("OrganoidTracker positions", { selector: "summary" }));
    expect(screen.getByText(/uniform timing/)).toBeVisible();
    expect(setup).toBeVisible();
    expect(screen.getByRole("button", { name: "Preview positions" })).toBeDisabled();
    expect(props.api.setupOrganoidPositions).not.toHaveBeenCalled();
  });

  it("offers explicit setup and time selection with no automatic download", async () => {
    const props = harness();
    props.api.organoidPositionsStatus.mockResolvedValue({ ...ready, model_ready: false, ready: false });
    render(<OrganoidPositionsPanel {...props} />);
    await screen.findByRole("button", { name: "Download checkpoint" });
    expect(props.api.setupOrganoidPositions).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: "Preview positions" })).toBeDisabled();
    fireEvent.change(screen.getByRole("spinbutton", { name: "Detection time point" }), { target: { value: "2" } });
    expect(props.onAxis).toHaveBeenCalledWith("t", 1);
    fireEvent.click(screen.getByRole("button", { name: "Choose checkpoint…" }));
    expect(props.api.setupOrganoidPositions).toHaveBeenCalledExactlyOnceWith("weights");
    await waitFor(() => expect(screen.getByRole("button", { name: "Preview positions" })).toBeEnabled());
  });

  it("leaves the movie clear until editing a region and only marks included sections", async () => {
    const props = harness();
    render(<OrganoidPositionsPanel {...props} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Preview positions" })).toBeEnabled());
    expect(props.onRegionChange).toHaveBeenLastCalledWith(props.viewScope, null);
    const summary = screen.getByText(/^Region 128 × 128/);
    fireEvent.click(summary);
    expect(props.onActivate).toHaveBeenCalledOnce();
    const box = { x: 56, y: 16, width: 128, height: 128 };
    await waitFor(() => expect(props.onRegionChange).toHaveBeenLastCalledWith(props.viewScope, box));
    const z = screen.getByRole("spinbutton", { name: "First Z section" });
    fireEvent.change(z, { target: { value: "2" } });
    expect(props.onRegionChange).toHaveBeenLastCalledWith(props.viewScope, null);
    fireEvent.change(z, { target: { value: "1" } });
    expect(props.onRegionChange).toHaveBeenLastCalledWith(props.viewScope, box);
    fireEvent.click(summary);
    await waitFor(() => expect(props.onRegionChange).toHaveBeenLastCalledWith(props.viewScope, null));
  });

  it("locates a later page without revoking the reviewed crop, then saves and opens the set", async () => {
    const props = harness();
    const { rerender } = render(<OrganoidPositionsPanel {...props} />);
    const run = screen.getByRole("button", { name: "Preview positions" });
    await waitFor(() => expect(run).toBeEnabled());
    fireEvent.click(run);
    expect(await screen.findByTestId("organoid-positions-preview")).toHaveTextContent("Raw section at Z 3");
    expect(props.onPreview).toHaveBeenCalledExactlyOnceWith(request, expect.stringMatching(/^organoid-positions-preview:/u));
    expect(props.onRegionChange).toHaveBeenLastCalledWith(props.viewScope, { x: 56, y: 16, width: 128, height: 128 });
    expect(screen.getAllByTestId("organoid-position-row")).toHaveLength(20);
    fireEvent.click(screen.getByRole("button", { name: "Next positions" }));
    const position = screen.getByRole("button", { name: /Position 22/ });
    expect(position).toHaveTextContent("Native XYZ 25.92, 9.6, 4 µm");
    expect(position).toHaveTextContent("Raw detector value 2100");
    fireEvent.click(position);
    expect(props.onLocate).toHaveBeenCalledWith(preview, points[21]);
    rerender(<OrganoidPositionsPanel {...props} view={{ ...view, z: 2 }} viewScope="source:time-0:z-2" />);
    expect(props.api.revokeOrganoidPositionsPreview).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Save positions" }));
    await screen.findByText("Positions saved to this study.");
    expect(props.api.saveOrganoidPositions).toHaveBeenCalledExactlyOnceWith(request, preview.preview_id, preview.preview_sha256);
    const select = screen.getByRole("combobox", { name: "Saved positions" });
    expect(within(select).getByRole("option")).toHaveTextContent("Time 1, Z 1–21, 22 positions");
    fireEvent.click(screen.getByRole("button", { name: "Open saved positions" }));
    await screen.findByRole("region", { name: "Saved nuclear positions" });
    expect(props.api.loadOrganoidPositions).toHaveBeenCalledExactlyOnceWith({ source_id: source.id, source_sha256: source.sha256 }, set.id);
  });

  it("revokes an in-flight preview on view change and keeps a genuine zero-position preview saveable", async () => {
    const props = harness();
    let finish!: (value: OrganoidPositionsPreview) => void;
    props.onPreview.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    const { rerender } = render(<OrganoidPositionsPanel {...props} />);
    const run = screen.getByRole("button", { name: "Preview positions" });
    await waitFor(() => expect(run).toBeEnabled());
    fireEvent.click(run);
    const key = props.onPreview.mock.calls[0][1];
    rerender(<OrganoidPositionsPanel {...props} view={{ ...view, t: 1 }} viewScope="source:time-1:z-0" />);
    expect(props.api.revokeOrganoidPositionsPreview).toHaveBeenCalledWith(key);
    finish(preview);
    await waitFor(() => expect(run).toBeEnabled());
    expect(screen.queryByRole("button", { name: "Save positions" })).not.toBeInTheDocument();
    rerender(<OrganoidPositionsPanel {...props} />);
    props.onPreview.mockResolvedValueOnce({ ...preview, points: [] });
    fireEvent.click(run);
    await screen.findByRole("heading", { name: "0 positions" });
    expect(screen.getByRole("button", { name: "Save positions" })).toBeEnabled();
  });
});
