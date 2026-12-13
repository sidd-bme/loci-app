// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TrainingCurve, type TrainingCurvePoint } from "./TrainingCurve";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("TrainingCurve", () => {
  it("renders a quiet pending message with no SVG when curve is empty", () => {
    const { container } = render(<TrainingCurve curve={[]} />);
    expect(screen.getByRole("status")).toHaveTextContent(/No epoch loss recorded yet/i);
    expect(container.querySelector("svg")).toBeNull();
    expect(container.querySelector("h1, h2, h3, h4, h5, h6")).toBeNull();
  });

  it("handles a single epoch point honestly without inventing ticks or line segments", () => {
    const curve: TrainingCurvePoint[] = [
      { epoch: 1, train_loss: 0.4125, validation_loss: null },
    ];
    const { container } = render(<TrainingCurve curve={curve} />);

    const svg = screen.getByRole("slider", { name: "Epoch loss chart" });
    expect(svg).toHaveAttribute("data-epoch-domain", "1,1");
    expect(container.querySelectorAll('path[data-series="train"]')).toHaveLength(0);
    expect(container.querySelectorAll('path[data-series="validation"]')).toHaveLength(0);

    const trainPoint = container.querySelector('circle[data-series="train"][data-epoch="1"]');
    expect(trainPoint).not.toBeNull();
    expect(screen.getByText("Validation loss: not recorded")).toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Train 0.4125");
    expect(screen.getByRole("status")).toHaveTextContent("Validation not recorded");
    expect(screen.getByText("Epoch 1")).toBeInTheDocument();
  });

  it("preserves exact zero loss values and distinguishes train vs validation series in legend and lines", () => {
    const curve: TrainingCurvePoint[] = [
      { epoch: 1, train_loss: 0.8, validation_loss: 0.9 },
      { epoch: 2, train_loss: 0, validation_loss: 0 },
    ];
    const { container } = render(<TrainingCurve curve={curve} />);

    const legend = screen.getByRole("list", { name: "Loss curve legend" });
    expect(within(legend).getByText("Train loss")).toBeInTheDocument();
    expect(within(legend).getByText("Validation loss")).toBeInTheDocument();

    const trainLine = container.querySelector('path.training-curve-line--train[data-series="train"]');
    const valLine = container.querySelector(
      'path.training-curve-line--validation[data-series="validation"]',
    );
    expect(trainLine).not.toBeNull();
    expect(valLine).not.toBeNull();

    const readout = screen.getByRole("status");
    expect(readout).toHaveTextContent("Train 0");
    expect(readout).toHaveTextContent("Validation 0");

    const svg = screen.getByRole("slider", { name: "Epoch loss chart" });
    expect(svg).toHaveAttribute("aria-valuetext", "Epoch 2: train loss 0, validation loss 0");
  });

  it("preserves gaps in epoch numbers and null validation values without interpolation or extrapolation", () => {
    const curve: TrainingCurvePoint[] = [
      { epoch: 1, train_loss: 0.9, validation_loss: 0.95 },
      { epoch: 2, train_loss: 0.7, validation_loss: null },
      { epoch: 5, train_loss: 0.4, validation_loss: 0.45 },
      { epoch: 6, train_loss: 0.3, validation_loss: null },
    ];
    const { container } = render(<TrainingCurve curve={curve} />);

    // Epoch gap between 2 and 5 splits train into two separate segments [1,2] and [5,6].
    const trainPaths = container.querySelectorAll('path[data-series="train"]');
    expect(trainPaths).toHaveLength(2);

    // Validation has two isolated non-null points (epoch 1 and epoch 5) and no connected segments.
    expect(container.querySelectorAll('path[data-series="validation"]')).toHaveLength(0);
    expect(container.querySelector('circle[data-series="validation"][data-epoch="1"]')).not.toBeNull();
    expect(container.querySelector('circle[data-series="validation"][data-epoch="5"]')).not.toBeNull();
    expect(container.querySelector('circle[data-series="validation"][data-epoch="2"]')).toBeNull();
    expect(container.querySelector('circle[data-series="validation"][data-epoch="6"]')).toBeNull();

    // Linear epoch X spacing: epoch 2 is 1/5 across [1..6], not 1/3.
    const pt1 = container.querySelector('circle[data-series="train"][data-epoch="1"]')!;
    const pt2 = container.querySelector('circle[data-series="train"][data-epoch="2"]')!;
    const pt5 = container.querySelector('circle[data-series="train"][data-epoch="5"]')!;
    const pt6 = container.querySelector('circle[data-series="train"][data-epoch="6"]')!;
    const x1 = Number(pt1.getAttribute("cx"));
    const x2 = Number(pt2.getAttribute("cx"));
    const x5 = Number(pt5.getAttribute("cx"));
    const x6 = Number(pt6.getAttribute("cx"));
    expect((x2 - x1) / (x6 - x1)).toBeCloseTo(0.2, 3);
    expect((x5 - x1) / (x6 - x1)).toBeCloseTo(0.8, 3);
  });

  it("renders selectedEpoch marker and defaults readout to selectedEpoch", () => {
    const curve: TrainingCurvePoint[] = [
      { epoch: 1, train_loss: 0.85, validation_loss: 0.92 },
      { epoch: 2, train_loss: 0.5123456, validation_loss: 0.625 },
      { epoch: 3, train_loss: 0.31, validation_loss: 0.44 },
    ];
    const { container, rerender } = render(<TrainingCurve curve={curve} selectedEpoch={2} />);

    expect(container.querySelector('line[data-selected-epoch="2"]')).not.toBeNull();
    const readout = screen.getByRole("status");
    expect(readout).toHaveTextContent("Train 0.5123456");
    expect(readout).toHaveTextContent("Validation 0.625");
    expect(readout).toHaveTextContent("Selected");

    rerender(<TrainingCurve curve={curve} selectedEpoch={1} />);
    expect(container.querySelector('line[data-selected-epoch="1"]')).not.toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Train 0.85");
  });

  it("supports keyboard and pointer inspection of exact numbers across epochs 1..1000", () => {
    const curve: TrainingCurvePoint[] = Array.from({ length: 1000 }, (_, i) => {
      const epoch = i + 1;
      return {
        epoch,
        train_loss: Number((1 / (epoch + 0.123456)).toFixed(8)),
        validation_loss: epoch === 1 ? null : Number((1.15 / (epoch + 0.25)).toFixed(8)),
      };
    });

    const { container } = render(<TrainingCurve curve={curve} />);
    const svg = screen.getByRole("slider", { name: "Epoch loss chart" });
    expect(svg).toHaveAttribute("aria-valuemin", "1");
    expect(svg).toHaveAttribute("aria-valuemax", "1000");

    // Keyboard Home -> epoch 1 (validation is null here, not extrapolated from epoch 2)
    fireEvent.keyDown(svg, { key: "Home" });
    expect(svg).toHaveAttribute("aria-valuenow", "1");
    expect(screen.getByRole("status")).toHaveTextContent(String(curve[0].train_loss));
    expect(screen.getByRole("status")).toHaveTextContent("Validation not recorded");

    // Keyboard ArrowRight -> epoch 2
    fireEvent.keyDown(svg, { key: "ArrowRight" });
    expect(svg).toHaveAttribute("aria-valuenow", "2");
    expect(screen.getByRole("status")).toHaveTextContent(String(curve[1].train_loss));
    expect(screen.getByRole("status")).toHaveTextContent(String(curve[1].validation_loss));

    // Keyboard PageUp -> jumps forward (50 points for 1000-point curve)
    fireEvent.keyDown(svg, { key: "PageUp" });
    expect(svg).toHaveAttribute("aria-valuenow", "52");
    expect(screen.getByRole("status")).toHaveTextContent(String(curve[51].train_loss));

    // Keyboard End -> epoch 1000
    fireEvent.keyDown(svg, { key: "End" });
    expect(svg).toHaveAttribute("aria-valuenow", "1000");
    expect(screen.getByRole("status")).toHaveTextContent(String(curve[999].train_loss));

    // Direct keyboard jump via spinbutton to epoch 537
    const epochInput = screen.getByRole("spinbutton", { name: "Inspect epoch" });
    fireEvent.change(epochInput, { target: { value: "537" } });
    expect(svg).toHaveAttribute("aria-valuenow", "537");
    expect(screen.getByRole("status")).toHaveTextContent(String(curve[536].train_loss));

    // Pointer hover and click over SVG area
    vi.spyOn(svg, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 480,
      bottom: 210,
      width: 480,
      height: 210,
      toJSON: () => ({}),
    });

    // Near left edge of plot -> epoch 1
    fireEvent.pointerMove(svg, { clientX: 60 });
    expect(Number(svg.getAttribute("aria-valuenow"))).toBeLessThan(30);

    // Leaving restores pinned epoch 537
    fireEvent.pointerLeave(svg);
    expect(svg).toHaveAttribute("aria-valuenow", "537");

    // Clicking pins the hovered epoch; Escape resets to latest (1000)
    fireEvent.click(svg, { clientX: 250 });
    const clickedEpoch = Number(svg.getAttribute("aria-valuenow"));
    expect(clickedEpoch).toBeGreaterThan(400);
    expect(clickedEpoch).toBeLessThan(600);
    fireEvent.keyDown(svg, { key: "Escape" });
    expect(svg).toHaveAttribute("aria-valuenow", "1000");

    // Contiguous 1..1000 curve should not bloat DOM with 1000 permanent circle markers
    expect(container.querySelectorAll("circle.training-curve-point").length).toBe(0);
  });

  it("renders isolated sparse validation points without bridging across null epochs", () => {
    const curve: TrainingCurvePoint[] = Array.from({ length: 120 }, (_, i) => {
      const epoch = i + 1;
      return {
        epoch,
        train_loss: 1 / epoch,
        validation_loss: epoch % 20 === 0 ? 1.1 / epoch : null,
      };
    });
    const { container } = render(<TrainingCurve curve={curve} />);
    expect(container.querySelectorAll('path[data-series="validation"]')).toHaveLength(0);
    expect(container.querySelectorAll('circle[data-series="validation"]')).toHaveLength(6);
  });

  it("reports an unrecorded gap epoch honestly when entered directly", () => {
    const curve: TrainingCurvePoint[] = [
      { epoch: 1, train_loss: 0.5, validation_loss: 0.6 },
      { epoch: 2, train_loss: 0.4, validation_loss: 0.5 },
      { epoch: 5, train_loss: 0.2, validation_loss: 0.3 },
    ];
    render(<TrainingCurve curve={curve} />);

    const epochInput = screen.getByRole("spinbutton", { name: "Inspect epoch" });
    fireEvent.change(epochInput, { target: { value: "3" } });
    expect(screen.getByRole("status")).toHaveTextContent("Epoch 3: not recorded");
  });

  it("adapts across 320..850 widths within the 180..235px chart height budget and does not mutate input", () => {
    let resizeCallback: ResizeObserverCallback | null = null;
    class MockResizeObserver {
      constructor(cb: ResizeObserverCallback) {
        resizeCallback = cb;
      }
      observe() {}
      disconnect() {}
      unobserve() {}
    }
    vi.stubGlobal("ResizeObserver", MockResizeObserver);

    const original: TrainingCurvePoint[] = [
      { epoch: 3, train_loss: 0.2, validation_loss: 0.25 },
      { epoch: 1, train_loss: 0.8, validation_loss: 0.9 },
      { epoch: 2, train_loss: 0.5, validation_loss: 0.55 },
    ];
    const snapshot = original.map((p) => ({ ...p }));

    const { container } = render(<TrainingCurve curve={original} />);
    expect(original).toEqual(snapshot);

    const root = container.querySelector(".training-curve") as HTMLDivElement;
    const svg = screen.getByRole("slider", { name: "Epoch loss chart" });

    // Narrow 320px width
    vi.spyOn(root, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 320,
      bottom: 240,
      width: 320,
      height: 240,
      toJSON: () => ({}),
    });
    act(() => {
      resizeCallback?.([], {} as ResizeObserver);
    });
    let [, , vw, vh] = (svg.getAttribute("viewBox") ?? "").split(" ").map(Number);
    expect(vw).toBe(320);
    expect(vh).toBeGreaterThanOrEqual(180);
    expect(vh).toBeLessThanOrEqual(235);

    // Wide 850px width
    vi.spyOn(root, "getBoundingClientRect").mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 850,
      bottom: 240,
      width: 850,
      height: 240,
      toJSON: () => ({}),
    });
    act(() => {
      resizeCallback?.([], {} as ResizeObserver);
    });
    [, , vw, vh] = (svg.getAttribute("viewBox") ?? "").split(" ").map(Number);
    expect(vw).toBe(850);
    expect(vh).toBeGreaterThanOrEqual(180);
    expect(vh).toBeLessThanOrEqual(235);

    vi.unstubAllGlobals();
  });
});
