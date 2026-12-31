// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { Profiler } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ResearchDesktopApi,
  ResearchResult,
} from "../shared/research-contracts";
import { ResearchCorrectionPanel, type Point } from "./ResearchCorrectionPanel";

afterEach(cleanup);

const parent: ResearchResult = {
  id: "a".repeat(32),
  source_id: "b".repeat(32),
  kind: "segmentation",
  created_at: "now",
  revision_hash: "c".repeat(64),
  object_count: 2,
  parent_id: null,
  review: { disposition: "reviewed" },
};
const child: ResearchResult = {
  ...parent,
  id: "d".repeat(32),
  kind: "corrected-labels",
  revision_hash: "e".repeat(64),
  parent_id: parent.id,
  review: null,
};
const info = {
  result_id: parent.id,
  revision_hash: parent.revision_hash,
  label_sha256: "f".repeat(64),
  shape: [4, 8, 10],
  label_ids: [1, 3],
  parent_id: null,
  measurement_channels: Array.from({ length: 20 }, (_, index) => ({
    index,
    name: `Raw channel ${index + 1}`,
    basis: "raw-source-channel-values",
  })),
  derived_measurement_arrays: null,
};

function bridge(execute: ResearchDesktopApi["execute"]): ResearchDesktopApi {
  return {
    createStudy: vi.fn(),
    openStudy: vi.fn(),
    getSnapshot: vi.fn(),
    addSources: vi.fn(),
    execute,
    reviewResult: vi.fn(),
    exportResult: vi.fn(),
    cancelJob: vi.fn(),
  };
}

function props(api: ResearchDesktopApi, points: Point[] = []) {
  return {
    api,
    result: parent,
    points,
    setPoints: vi.fn(),
    report: async <T,>(work: () => Promise<T>) => {
      try {
        return await work();
      } catch {
        return undefined;
      }
    },
    onResult: vi.fn().mockResolvedValue(true),
    onUndo: vi.fn().mockResolvedValue(undefined),
    onRedo: vi.fn().mockResolvedValue(undefined),
    onViewChange: vi.fn(),
    onPreviewChange: vi.fn(),
    onMutationBusyChange: vi.fn(),
    planeSpacing: { u: 0.5, v: 2, unit: "um" },
    viewReady: true,
    busy: false,
    canUndo: true,
    canRedo: true,
  };
}

describe("ResearchCorrectionPanel", () => {
  it("identifies a corrected layer separately from its imported parent filename", async () => {
    const result: ResearchResult = {
      ...child,
      label_import: { file_name: "Tile 384.tif", producer: null, format: "TIFF", profile: "scalar-native-yx/v1",
        source_sha256: "1".repeat(64), file_sha256: "2".repeat(64), original_dtype: "uint32", shape: [8, 10] },
    };
    const panel = props(bridge(vi.fn().mockResolvedValue({
      ...info, shape: [8, 10], result_id: child.id, revision_hash: child.revision_hash,
    })));
    render(<ResearchCorrectionPanel {...panel} result={result} />);
    const title = await screen.findByText("Tile 384.tif (Corrected segmentation)");
    expect(title).toBeVisible();
    expect(title).toHaveAttribute("title", expect.stringContaining(child.revision_hash));
  });

  it("publishes the image action before a new correction tool becomes interactive", async () => {
    const panel = props(bridge(vi.fn().mockResolvedValue(info)));
    const states: [string, string | null][] = [];
    const readTool = () => {
      const tool = screen.queryByLabelText<HTMLSelectElement>("Correction tool");
      if (tool) states.push([tool.value, panel.onPreviewChange.mock.lastCall?.[0]?.kind ?? null]);
    };
    render(<Profiler id="correction" onRender={readTool}>
      <ResearchCorrectionPanel {...panel} />
    </Profiler>);
    const tool = await screen.findByLabelText("Correction tool");
    for (const value of ["roi", "pick", "merge", "pick"]) {
      fireEvent.change(tool, { target: { value } });
    }
    expect(states[0]).toEqual(["pick", "pick"]);
    expect(states).toContainEqual(["roi", "polygon"]);
    expect(states).toContainEqual(["merge", null]);
    for (const [value, action] of states) {
      expect(action).toBe(value === "pick" ? "pick" : value === "merge" ? null : "polygon");
    }
  });

  it("redacts paths and preserves the reason when correction metadata fails", async () => {
    const execute = vi.fn().mockRejectedValue(new Error("Cannot read /home/alice/private lab/labels.npy: checksum mismatch"));
    render(<ResearchCorrectionPanel {...props(bridge(execute))} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Cannot read [local path redacted]: checksum mismatch");
    expect(document.body.textContent).not.toContain("/home/alice/private lab/labels.npy");
  });

  it("transfers a sparse original label with its exact revision without resetting drafts on repeated population updates", async () => {
    const sparse = 0xfffffffe;
    const execute = vi.fn().mockResolvedValue({ ...info, label_ids: [1, sparse] });
    const initial = props(bridge(execute));
    const target = { result_id: parent.id, revision_hash: parent.revision_hash, label: sparse };
    const view = render(<ResearchCorrectionPanel {...initial} selectedObject={target} />);
    await waitFor(() => expect(screen.getByLabelText("Correction label")).toHaveValue(String(sparse)));
    const resetCalls = initial.setPoints.mock.calls.length;
    view.rerender(<ResearchCorrectionPanel {...initial} selectedObject={{ ...target }} points={[{ u: 2, v: 1 }]} />);
    expect(initial.setPoints).toHaveBeenCalledTimes(resetCalls);
    expect(execute).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByText("Delete selected label"));
    await waitFor(() => expect(execute).toHaveBeenCalledWith("correct_result", expect.objectContaining({ result_id: parent.id, revision_hash: parent.revision_hash,
      operations: [expect.objectContaining({ op: "delete", label: sparse })] })));
  });
  it.each(["missing label", "wrong revision"])("blocks an explicit target with %s without falling back to the first label", async (fault) => {
    const execute = vi.fn().mockResolvedValue(info);
    render(<ResearchCorrectionPanel {...props(bridge(execute))} selectedObject={{ result_id: parent.id, revision_hash: fault === "wrong revision" ? "0".repeat(64) : parent.revision_hash, label: fault === "missing label" ? 99 : 3 }} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("selected object is absent");
    expect(screen.getByLabelText("Correction label")).toHaveValue("");
    expect(screen.getByText("Delete selected label")).toBeDisabled();
    expect(execute).toHaveBeenCalledTimes(1);
  });
  it("uses the smallest unused uint32 ID for polygon add and requires an unreviewed child", async () => {
    const execute = vi.fn((operation: string) =>
      operation === "correction_info"
        ? Promise.resolve(info)
        : operation === "correct_result"
          ? Promise.resolve({ result: child, measurements: [] })
          : Promise.resolve({}),
    );
    render(
      <ResearchCorrectionPanel
        {...props(bridge(execute), [
          { u: 1, v: 1 },
          { u: 5, v: 1 },
          { u: 3, v: 5 },
        ])}
      />,
    );
    await screen.findByLabelText("Correction tool");
    fireEvent.change(screen.getByLabelText("Correction tool"), {
      target: { value: "add" },
    });
    expect(screen.getByLabelText("New unused label ID")).toHaveValue(2);
    fireEvent.click(screen.getByText("Commit add polygon"));
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith(
        "correct_result",
        expect.objectContaining({
          operations: [
            expect.objectContaining({
              op: "polygon_add",
              label: 2,
              expected_input_sha256: info.label_sha256,
            }),
          ],
        }),
      ),
    );
  });

  it("keeps a label chosen as soon as the picker appears until selection is cleared", async () => {
    const panel = props(bridge(vi.fn().mockResolvedValue(info)));
    let picked = false;
    const chooseOnFirstFrame = () => {
      const picker = screen.queryByLabelText<HTMLSelectElement>("Correction label");
      if (picked || !picker) return;
      picked = true;
      picker.value = "3";
      picker.dispatchEvent(new Event("change", { bubbles: true }));
    };
    const target = { result_id: parent.id, revision_hash: parent.revision_hash, label: 3 };
    const editor = (selected: boolean) => (
      <Profiler id="correction" onRender={chooseOnFirstFrame}>
        <ResearchCorrectionPanel {...panel} selectedObject={selected ? target : null} />
      </Profiler>
    );
    const view = render(editor(false));
    const picker = await screen.findByLabelText("Correction label");
    fireEvent.change(screen.getByLabelText("Correction tool"), { target: { value: "paint" } });
    expect(picker).toHaveValue("3");
    expect(screen.getByText("Commit brush")).toBeInTheDocument();
    view.rerender(editor(true));
    view.rerender(editor(false));
    expect(picker).toHaveValue("");
    expect(screen.queryByText("Commit brush")).not.toBeInTheDocument();
  });

  it("preserves a stroke when a researcher clears or re-enters the current plane", async () => {
    const panel = props(bridge(vi.fn().mockResolvedValue(info)), [{ u: 4, v: 5 }]);
    render(<ResearchCorrectionPanel {...panel} currentPlane={{ plane: "XY", index: 2 }} />);
    fireEvent.change(await screen.findByLabelText("Correction label"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Correction tool"), { target: { value: "paint" } });
    panel.setPoints.mockClear();
    panel.onViewChange.mockClear();
    const plane = screen.getByLabelText("Correction plane index");
    const commit = screen.getByText("Commit brush");
    expect(commit).toBeEnabled();
    for (const value of ["", "-1", "1.5", "4"]) {
      fireEvent.change(plane, { target: { value } });
      expect(plane).toHaveAttribute("aria-invalid", "true");
      expect(commit).toBeDisabled();
      expect(screen.getByText("Delete selected label")).toBeDisabled();
    }
    fireEvent.keyDown(plane, { key: "Escape" });
    expect(plane).toHaveValue(2);
    fireEvent.change(plane, { target: { value: "2" } });
    expect(panel.setPoints).not.toHaveBeenCalled();
    expect(panel.onViewChange).not.toHaveBeenCalled();
    expect(commit).toBeEnabled();
    fireEvent.change(plane, { target: { value: "3" } });
    expect(panel.setPoints).toHaveBeenCalledWith([]);
    expect(panel.onViewChange).toHaveBeenCalledWith("XY", 3);
  });

  it("keeps blank and oversized physical brush drafts out of the mask operation", async () => {
    const execute = vi.fn().mockResolvedValue(info);
    const panel = props(bridge(execute), [{ u: 4, v: 5 }]);
    render(<ResearchCorrectionPanel {...panel} />);
    fireEvent.change(await screen.findByLabelText("Correction label"), { target: { value: "3" } });
    fireEvent.change(screen.getByLabelText("Correction tool"), { target: { value: "paint" } });
    const radius = screen.getByLabelText("Physical brush radius");
    const commit = screen.getByText("Commit brush");
    expect(screen.getByText("Delete selected label")).toHaveAccessibleDescription("#3 across all planes");
    for (const value of ["", "0", "256.1"]) {
      fireEvent.change(radius, { target: { value } });
      expect(radius).toHaveAttribute("aria-invalid", "true");
      expect(commit).toBeDisabled();
      expect(panel.onPreviewChange).toHaveBeenLastCalledWith(expect.objectContaining({ radiusU: 2, radiusV: 0.5 }));
    }
    fireEvent.keyDown(radius, { key: "Escape" });
    expect(radius).toHaveDisplayValue("1");
    fireEvent.change(radius, { target: { value: "0.75" } });
    expect(commit).toBeEnabled();
    fireEvent.click(commit);
    await waitFor(() => expect(execute).toHaveBeenCalledWith("correct_result", expect.objectContaining({
      operations: [expect.objectContaining({ op: "brush", label: 3, radius: 0.75 })],
    })));
  });

  it("does not discard 2D split seeds while editing a plane number", async () => {
    const panel = props(bridge(vi.fn().mockResolvedValue(info)), [{ u: 1, v: 2 }, { u: 3, v: 4 }]);
    render(<ResearchCorrectionPanel {...panel} />);
    fireEvent.change(await screen.findByLabelText("Correction label"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Correction tool"), { target: { value: "split" } });
    fireEvent.click(screen.getByText("Use drawn 2D seeds"));
    const plane = screen.getByLabelText("Correction plane index");
    fireEvent.change(plane, { target: { value: "" } });
    expect(screen.getByText("Commit seeded split")).toBeDisabled();
    fireEvent.change(plane, { target: { value: "0" } });
    expect(screen.getByText("Commit seeded split")).toBeEnabled();
  });

  it("starts without an edit target or irrelevant plane controls on a 2D mask", async () => {
    const execute = vi.fn().mockResolvedValue({ ...info, shape: [8, 10] });
    const initial = props(bridge(execute));
    render(<ResearchCorrectionPanel {...initial} />);
    expect(await screen.findByLabelText("Correction tool")).toHaveValue("pick");
    expect(screen.getByLabelText("Correction label")).toHaveValue("");
    expect(screen.getByText("Delete selected label")).toBeDisabled();
    expect(screen.queryByLabelText("Correction plane")).toBeNull();
    expect(screen.queryByLabelText("Correction plane index")).toBeNull();
    expect(screen.queryByText("Commit brush")).toBeNull();
    expect(initial.onPreviewChange).toHaveBeenLastCalledWith({ kind: "pick", savedSeeds: [] });
    fireEvent.change(screen.getByLabelText("Correction tool"), { target: { value: "roi" } });
    expect(screen.queryByLabelText("ROI slab start")).toBeNull();
    expect(screen.queryByLabelText("ROI slab stop")).toBeNull();
  });

  it("makes large sparse IDs editable without mounting every label and keeps selected merge labels visible", async () => {
    const labels = [...Array.from({ length: 10000 }, (_, i) => i + 1), 0xfffffffe];
    const initial = props(bridge(vi.fn().mockResolvedValue({ ...info, label_ids: labels })));
    const onChange = vi.fn();
    render(<ResearchCorrectionPanel {...initial} onLabelChange={onChange} currentPlane={{ plane: "XY", index: 3 }} />);
    const label = await screen.findByLabelText("Correction label");
    expect(screen.getByLabelText("Correction plane index")).toHaveValue(3);
    expect(screen.getAllByRole("option").length).toBeLessThan(32);
    fireEvent.change(label, { target: { value: "12345" } });
    expect(screen.getByText("Delete selected label")).toBeDisabled();
    expect(onChange).toHaveBeenLastCalledWith(null);
    fireEvent.change(label, { target: { value: String(0xfffffffe) } });
    expect(onChange).toHaveBeenLastCalledWith(0xfffffffe);
    expect(screen.getByText("Delete selected label")).toBeEnabled();
    fireEvent.change(screen.getByLabelText("Correction tool"), { target: { value: "merge" } });
    expect(screen.getAllByRole("checkbox")).toHaveLength(100);
    fireEvent.change(screen.getByLabelText("Find label"), { target: { value: String(0xfffffffe) } });
    fireEvent.click(screen.getByLabelText("Merge label " + 0xfffffffe));
    fireEvent.change(screen.getByLabelText("Find label"), { target: { value: "1" } });
    expect(screen.getByLabelText("Merge label " + 0xfffffffe)).toBeChecked();
    expect(screen.getByLabelText("Retained merge label")).toHaveValue(String(0xfffffffe));
  });

  it("merges only explicit labels and retains a target from that selection", async () => {
    const execute = vi.fn((operation: string) =>
      operation === "correction_info"
        ? Promise.resolve(info)
        : operation === "correct_result"
          ? Promise.resolve({ result: child })
          : Promise.resolve({}),
    );
    render(<ResearchCorrectionPanel {...props(bridge(execute))} />);
    await screen.findByLabelText("Correction tool");
    expect(screen.queryByLabelText("Merge label 1")).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText("Correction tool"), { target: { value: "merge" } });
    expect(screen.getByLabelText("Merge label 1")).not.toBeChecked();
    expect(screen.getByLabelText("Merge label 3")).not.toBeChecked();
    expect(screen.getByText("Merge selected labels")).toBeDisabled();
    fireEvent.click(screen.getByLabelText("Merge label 1"));
    expect(screen.getByText("Merge selected labels")).toBeDisabled();
    fireEvent.click(screen.getByLabelText("Merge label 3"));
    fireEvent.change(screen.getByLabelText("Retained merge label"), {
      target: { value: "3" },
    });
    fireEvent.click(screen.getByText("Merge selected labels"));
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith(
        "correct_result",
        expect.objectContaining({
          operations: [
            expect.objectContaining({
              op: "merge",
              source_labels: [1, 3],
              target_label: 3,
            }),
          ],
        }),
      ),
    );
  });

  it("accumulates 3D seeds with the correct XYZ mapping across XY and XZ planes", async () => {
    const execute = vi.fn((operation: string) =>
      operation === "correction_info"
        ? Promise.resolve(info)
        : operation === "correct_result"
          ? Promise.resolve({ result: child })
          : Promise.resolve({}),
    );
    const api = bridge(execute);
    const stable = props(api, [{ u: 4, v: 5 }]);
    const { rerender } = render(<ResearchCorrectionPanel {...stable} />);
    await screen.findByLabelText("Correction tool");
    fireEvent.change(screen.getByLabelText("Correction label"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Correction tool"), {
      target: { value: "split" },
    });
    fireEvent.change(screen.getByLabelText("Split mode"), {
      target: { value: "3D" },
    });
    fireEvent.click(screen.getByText("Add drawn 3D seeds"));
    fireEvent.change(screen.getByLabelText("Correction plane"), {
      target: { value: "XZ" },
    });
    fireEvent.change(screen.getByLabelText("Correction plane index"), {
      target: { value: "6" },
    });
    rerender(<ResearchCorrectionPanel {...stable} points={[{ u: 7, v: 2 }]} />);
    fireEvent.click(screen.getByText("Add drawn 3D seeds"));
    expect(screen.getByText(/2 saved XYZ seeds/)).toBeVisible();
    fireEvent.click(screen.getByText("Commit seeded split"));
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith(
        "correct_result",
        expect.objectContaining({
          operations: [
            expect.objectContaining({
              mode: "3D",
              seeds: [
                { x: 4, y: 5, z: 0 },
                { x: 7, y: 6, z: 2 },
              ],
            }),
          ],
        }),
      ),
    );
  });

  it("uses a one-plane ROI slab and offers no more than 16 explicit raw channels", async () => {
    const twoDimensional = { ...info, shape: [8, 10] };
    const execute = vi.fn((operation: string) =>
      operation === "correction_info"
        ? Promise.resolve(twoDimensional)
        : operation === "roi_add"
          ? Promise.resolve({ result: { ...child, kind: "annotated-result" } })
          : Promise.resolve({}),
    );
    render(
      <ResearchCorrectionPanel
        {...props(bridge(execute), [
          { u: 1, v: 1 },
          { u: 5, v: 1 },
          { u: 3, v: 5 },
        ])}
      />,
    );
    await screen.findByLabelText("Correction tool");
    fireEvent.change(screen.getByLabelText("Correction tool"), {
      target: { value: "roi" },
    });
    expect(screen.queryByLabelText("ROI slab start")).toBeNull();
    expect(screen.queryByLabelText("ROI slab stop")).toBeNull();
    expect(screen.getAllByLabelText(/Measure Raw channel/)).toHaveLength(16);
    fireEvent.click(screen.getByText("Add measured ROI"));
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith(
        "roi_add",
        expect.objectContaining({
          roi: expect.objectContaining({
            slab_start: 0,
            slab_stop_exclusive: 1,
          }),
          measurement_channels: [0],
        }),
      ),
    );
  });

  it("locks every competing revision action while a mutation is pending", async () => {
    let resolve!: (value: unknown) => void;
    const execute = vi.fn((operation: string) =>
      operation === "correction_info"
        ? Promise.resolve(info)
        : operation === "correct_result"
          ? new Promise((done) => {
              resolve = done;
            })
          : Promise.resolve({}),
    );
    render(<ResearchCorrectionPanel {...props(bridge(execute))} />);
    await screen.findByLabelText("Correction tool");
    fireEvent.change(screen.getByLabelText("Correction label"), { target: { value: "1" } });
    fireEvent.click(screen.getByText("Delete selected label"));
    await waitFor(() =>
      expect(screen.getByText("Undo revision")).toBeDisabled(),
    );
    expect(screen.getByText("Redo revision")).toBeDisabled();
    expect(screen.getByLabelText("Correction tool")).toBeDisabled();
    expect(screen.getByLabelText("Correction label")).toBeDisabled();
    expect(screen.getByLabelText("Correction plane")).toBeDisabled();
    resolve({ result: child });
    await waitFor(() =>
      expect(screen.getByText("Undo revision")).toBeEnabled(),
    );
  });

  it("loads an exact label boundary and commits only one selected vertex after preview", async () => {
    const vertices = [
      { u: 2, v: 2 },
      { u: 6, v: 2 },
      { u: 6, v: 6 },
      { u: 2, v: 6 },
    ];
    const execute = vi.fn((operation: string, request: Record<string, unknown>) =>
      operation === "correction_info" && "label" in request
        ? Promise.resolve({
            ...info,
            boundary: {
              label: 1,
              plane: "XY",
              index: 0,
              plane_axes_uv: ["X", "Y"],
              vertices_uv: vertices,
              world_vertices_xyz: vertices.map((point) => [point.u * 0.5, point.v * 2, 0]),
              geometry_sha256: "9".repeat(64),
              distance_unit: "um",
              world_frame: "image",
              coordinate_convention: "zero-based voxel-center UV; world XYZ",
              simplified: false,
            },
          })
        : operation === "correction_info"
          ? Promise.resolve(info)
          : operation === "correct_result"
            ? Promise.resolve({ result: child })
            : Promise.resolve({}),
    );
    const stable = props(bridge(execute));
    const setPoints = vi.mocked(stable.setPoints);
    const { rerender } = render(<ResearchCorrectionPanel {...stable} />);
    await screen.findByLabelText("Correction tool");
    fireEvent.change(screen.getByLabelText("Correction label"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Correction tool"), {
      target: { value: "vertex" },
    });
    await screen.findByText(/Vertex 1 of 4 on XY 0/);
    await waitFor(() => expect(setPoints).toHaveBeenCalledWith(vertices));
    expect(execute).toHaveBeenCalledWith("correction_info", {
      result_id: parent.id,
      revision_hash: parent.revision_hash,
      label: 1,
      plane: "XY",
      index: 0,
    });
    expect(execute).not.toHaveBeenCalledWith("correct_result", expect.anything());

    rerender(<ResearchCorrectionPanel {...stable} points={vertices} />);
    fireEvent.click(screen.getByLabelText("Nudge selected vertex left one voxel"));
    const edited = [
      { u: 1, v: 2 },
      ...vertices.slice(1),
    ];
    expect(setPoints).toHaveBeenLastCalledWith(edited);
    rerender(<ResearchCorrectionPanel {...stable} points={edited} />);
    expect(screen.getByText("Commit boundary vertex")).toBeEnabled();
    fireEvent.click(screen.getByText("Commit boundary vertex"));
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith("correct_result", {
        result_id: parent.id,
        revision_hash: parent.revision_hash,
        operations: [
          {
            op: "move_boundary_vertex",
            expected_input_sha256: info.label_sha256,
            plane: "XY",
            index: 0,
            label: 1,
            source_vertices: vertices,
            vertices: edited,
          },
        ],
      }),
    );
  });

  it("keeps ROI available without labels and names exact registered-derived values", async () => {
    const imageOnly = {
      ...info,
      label_sha256: null,
      label_ids: [],
      measurement_channels: [
        {
          index: 0,
          name: "REGISTERED-DERIVED:image",
          basis: "REGISTERED-DERIVED scalar values",
        },
      ],
      derived_measurement_arrays: ["image"],
    };
    const execute = vi.fn((operation: string) =>
      operation === "correction_info"
        ? Promise.resolve(imageOnly)
        : operation === "roi_add"
          ? Promise.resolve({ result: { ...child, kind: "annotated-result" } })
          : Promise.resolve({}),
    );
    render(
      <ResearchCorrectionPanel
        {...props(bridge(execute), [
          { u: 1, v: 1 },
          { u: 5, v: 1 },
          { u: 3, v: 5 },
        ])}
      />,
    );
    await screen.findByText(/ROI measurements only\. This result has no labels\. 3 drawn points/);
    expect(screen.getByLabelText("Correction tool")).toHaveValue("roi");
    expect(screen.getByRole("option", { name: "Add polygon" })).toBeDisabled();
    expect(screen.getByLabelText("Measure REGISTERED-DERIVED:image")).toBeChecked();
    expect(screen.getByText(/Measurement basis: REGISTERED-DERIVED/)).toBeVisible();
    fireEvent.click(screen.getByText("Add measured ROI"));
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith(
        "roi_add",
        expect.objectContaining({ measurement_channels: [0] }),
      ),
    );
  });

  it.each([[2, 2], [8, 8], [12, 8]])("bounds corrections and ROI edits from a %i GiB result to %i GiB", async (source, editing) => {
    const execute = vi.fn((operation: string) =>
      operation === "correction_info"
        ? Promise.resolve(info)
        : operation === "correct_result"
          ? Promise.resolve({ result: child, measurements: [] })
          : operation === "roi_add"
            ? Promise.resolve({ result: { ...child, kind: "annotated-result" } })
            : Promise.resolve({}),
    );
    const resultWithBudget = {
      ...parent,
      working_bytes: source * 1024 ** 3,
    };
    render(
      <ResearchCorrectionPanel
        {...props(bridge(execute), [
          { u: 1, v: 1 },
          { u: 5, v: 1 },
          { u: 3, v: 5 },
        ])}
        result={resultWithBudget}
      />,
    );
    await screen.findByLabelText("Correction tool");
    fireEvent.change(screen.getByLabelText("Correction label"), { target: { value: "1" } });
    fireEvent.click(screen.getByText("Delete selected label"));
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith(
        "correct_result",
        expect.objectContaining({
          result_id: parent.id,
          working_bytes: editing * 1024 ** 3,
        }),
      ),
    );

    fireEvent.change(screen.getByLabelText("Correction tool"), {
      target: { value: "roi" },
    });
    fireEvent.click(screen.getByText("Add measured ROI"));
    await waitFor(() =>
      expect(execute).toHaveBeenCalledWith(
        "roi_add",
        expect.objectContaining({
          result_id: parent.id,
          working_bytes: editing * 1024 ** 3,
        }),
      ),
    );
    expect(resultWithBudget.working_bytes).toBe(source * 1024 ** 3);
  });
});

it("keeps complete revision fingerprints in a closed technical record", async () => {
  render(<ResearchCorrectionPanel {...props(bridge(vi.fn().mockResolvedValue(info)))} />);
  await screen.findByLabelText("Correction tool");
  expect(screen.getByText(info.label_sha256)).not.toBeVisible();
  expect(screen.getByText(parent.revision_hash)).not.toBeVisible();
  fireEvent.click(screen.getByText("Technical record"));
  expect(screen.getByText(info.label_sha256)).toBeVisible();
  expect(screen.getByText(parent.revision_hash)).toBeVisible();
});
