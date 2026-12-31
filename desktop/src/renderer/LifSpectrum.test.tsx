// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LifEmissionScan } from "../shared/lif-emission";
import { LifSpectrum } from "./LifSpectrum";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const scan: LifEmissionScan = {
  schema: "loci.lif-emission/v1", source_sha256: "d".repeat(64),
  width: 400, height: 200, bit_depth: 12, display_max: 128, roi: [0, 0, 400, 200],
  bands: [80000, 280000, 0].map((sum, i) => ({
    start_nm: 420 + 10 * i, end_nm: 440 + 10 * i, sum, minimum: 0,
    maximum: sum ? 7 : 0, at_ceiling: 0, preview: "data:image/png;base64," + btoa(String(i)),
  })),
};
const area: LifEmissionScan = {
  ...scan, roi: [10, 20, 3, 2],
  bands: [
    { ...scan.bands[0], sum: 10, minimum: 1, maximum: 3 },
    { ...scan.bands[1], sum: 4095, maximum: 4095, at_ceiling: 1 },
    scan.bands[2],
  ],
};

function mount(initial = scan) {
  const onRegion = vi.fn();
  const view = (value: LifEmissionScan, busy = false) =>
    <LifSpectrum sourceName="private-name.lif" scan={value} busy={busy} onRegion={onRegion} />;
  const { rerender } = render(view(initial));
  return { onRegion, update: (value: LifEmissionScan, busy = false) => rerender(view(value, busy)) };
}

const preview = () => screen.getByRole("img", { name: "Emission preview" });
const trace = () => screen.getByRole("slider", { name: "Emission band" });
const button = (name: string) => screen.getByRole("button", { name });
const pointer = (clientX: number, clientY: number) => ({ clientX, clientY, isPrimary: true, button: 0, pointerId: 7 });

function sizePreview() {
  const image = preview();
  vi.spyOn(image, "getBoundingClientRect").mockReturnValue(new DOMRect(12.5, 20.25, 160, 80));
  return image;
}

describe("LifSpectrum", () => {
  it("links measured band centers, hover, click and keyboard to native means and the full-field preview", () => {
    const { onRegion } = mount();
    const slider = trace();
    vi.spyOn(slider, "getBoundingClientRect").mockReturnValue(new DOMRect(30, 100, 200, 90));
    expect(screen.getByText("Whole field")).toBeVisible();
    expect(screen.getByText(`n = ${(80000).toLocaleString()} px`)).toBeVisible();
    expect(screen.getByText(/Bands overlap/)).toHaveTextContent("Means use native 12-bit pixels");
    expect(screen.getByText("Shared display 0–128")).toBeVisible();
    expect(slider).toHaveAttribute("aria-valuetext", "430–450 nm, raw mean 3.5");
    fireEvent.keyDown(slider, { key: "Home" });
    expect(slider).toHaveAttribute("aria-valuetext", "420–440 nm, raw mean 1");
    expect(slider.querySelector("polyline")?.getAttribute("points")?.split(" ").map(p => p.split(",")[0]))
      .toEqual(["0", "50", "100"]);
    fireEvent.pointerMove(slider, pointer(128, 120));
    expect(preview()).toHaveAttribute("src", scan.bands[1].preview);
    expect(slider).toHaveAttribute("aria-valuetext", "430–450 nm, raw mean 3.5");
    fireEvent.pointerLeave(slider);
    expect(slider).toHaveAttribute("aria-valuenow", "1");
    fireEvent.click(slider, { clientX: 130 });
    expect(slider).toHaveFocus();
    fireEvent.pointerMove(slider, pointer(225, 120));
    fireEvent.pointerLeave(slider);
    expect(slider).toHaveAttribute("aria-valuenow", "2");
    fireEvent.keyDown(slider, { key: "ArrowRight" });
    expect(slider).toHaveAttribute("aria-valuetext", "440–460 nm, raw mean 0");
    expect(preview()).toHaveAttribute("src", scan.bands[2].preview);
    fireEvent.keyDown(slider, { key: "ArrowUp" });
    expect(slider).toHaveAttribute("aria-valuenow", "3");
    fireEvent.keyDown(slider, { key: "ArrowLeft" });
    expect(slider).toHaveAttribute("aria-valuenow", "2");
    fireEvent.keyDown(slider, { key: "Home" });
    expect(slider).toHaveAttribute("aria-valuenow", "1");
    fireEvent.keyDown(slider, { key: "End" });
    expect(slider).toHaveAttribute("aria-valuenow", "3");
    expect(onRegion).not.toHaveBeenCalled();
  });

  it("keeps the clicked band when an update interrupts hover on a 29-band trace", () => {
    const full = {
      ...scan,
      bands: Array.from({ length: 29 }, (_, i) => ({
        ...scan.bands[0], start_nm: 420 + 10 * i, end_nm: 440 + 10 * i,
        sum: i * 80000, minimum: i, maximum: i,
      })),
    };
    const { update } = mount(full);
    const slider = trace();
    vi.spyOn(slider, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 5, 196, 84));
    fireEvent.click(slider, { clientX: 118 });
    expect(slider).toHaveAttribute("aria-valuetext", "560–580 nm, raw mean 14");
    fireEvent.pointerMove(slider, pointer(214, 50));
    expect(slider).toHaveAttribute("aria-valuetext", "700–720 nm, raw mean 28");
    update(full, true);
    expect(screen.getByRole("status")).toHaveTextContent("Updating scan");
    update({ ...full, roi: area.roi, bands: full.bands.map((b, i) => ({ ...b, sum: i * 6 })) });
    expect(trace()).toHaveAttribute("aria-valuetext", "560–580 nm, raw mean 14");
    expect(trace()).toHaveAttribute("aria-valuemax", "29");
  });

  it("maps reversed drags on the downsampled field to half-open native pixel bounds", () => {
    const { onRegion } = mount();
    const image = sizePreview();
    fireEvent.pointerDown(image, pointer(112.5, 60.25));
    fireEvent.pointerMove(image, pointer(25, 25));
    const outline = image.parentElement!.querySelector("rect");
    expect(outline).toHaveAttribute("x", "31");
    expect(outline).toHaveAttribute("y", "11");
    expect(outline).toHaveAttribute("width", "219");
    expect(outline).toHaveAttribute("height", "89");
    expect(onRegion).not.toHaveBeenCalled();
    fireEvent.pointerUp(image, pointer(25, 25));
    expect(onRegion).toHaveBeenCalledWith([31, 11, 219, 89]);
    expect(screen.getByText("Whole field")).toBeVisible();
    fireEvent.pointerDown(image, pointer(52.5, 40.25));
    fireEvent.pointerUp(image, pointer(500, -10));
    expect(onRegion).toHaveBeenLastCalledWith([100, 0, 300, 50]);
    fireEvent.pointerDown(image, pointer(172.4, 100.2));
    fireEvent.pointerUp(image, pointer(173, 101));
    expect(onRegion).toHaveBeenLastCalledWith([399, 199, 1, 1]);
  });

  it("drops clicks, foreign pointers, cancelled drags and gestures interrupted by a busy transition", () => {
    const { onRegion, update } = mount();
    const image = sizePreview();
    const start = pointer(52.5, 40.25), end = pointer(100, 90);
    fireEvent.pointerDown(image, start);
    fireEvent.pointerUp(image, start);
    fireEvent.pointerDown(image, start);
    fireEvent.pointerUp(image, { ...end, pointerId: 8 });
    fireEvent.pointerCancel(image, start);
    fireEvent.pointerUp(image, end);
    fireEvent.pointerDown(image, start);
    fireEvent.keyDown(image, { key: "Escape" });
    fireEvent.pointerUp(image, end);
    fireEvent.pointerDown(image, start);
    fireEvent.lostPointerCapture(image, start);
    fireEvent.pointerUp(image, end);
    fireEvent.pointerDown(image, start);
    fireEvent.blur(image);
    fireEvent.pointerUp(image, end);
    fireEvent.pointerDown(image, start);
    update(scan, true);
    fireEvent.pointerUp(sizePreview(), end);
    fireEvent.pointerDown(preview(), start);
    update(scan);
    fireEvent.pointerUp(sizePreview(), end);
    expect(onRegion).not.toHaveBeenCalled();
  });

  it("rejects invalid drafts, restores on Escape and measures only the submitted area", () => {
    const { onRegion, update } = mount();
    fireEvent.keyDown(trace(), { key: "Home" });
    fireEvent.keyDown(trace(), { key: "ArrowRight" });
    fireEvent.click(screen.getByText("Area coordinates"));
    const edit = (name: string, value: string) => fireEvent.change(screen.getByLabelText("Area " + name), { target: { value } });
    for (const invalid of ["", "-1", "1.5", "1e-", "401", "0"]) {
      edit("Width", invalid);
      expect(screen.getByLabelText("Area Width")).toHaveValue(invalid);
      expect(button("Measure area")).toBeDisabled();
    }
    fireEvent.keyDown(screen.getByLabelText("Area Width"), { key: "Escape" });
    expect(screen.getByLabelText("Area Width")).toHaveValue("400");
    edit("X", "10");
    edit("Y", "20");
    expect(button("Measure area")).toBeDisabled();
    edit("Width", "3");
    edit("Height", "2");
    fireEvent.click(button("Measure area"));
    expect(onRegion).toHaveBeenCalledExactlyOnceWith([10, 20, 3, 2]);
    update(scan, true);
    expect(screen.queryByRole("slider")).toBeNull();
    expect(screen.queryByText(/Raw mean/)).toBeNull();
    expect(button("Copy table")).toBeDisabled();
    expect(screen.getByLabelText("Area Width")).toBeDisabled();
    update(area);
    expect(trace()).toHaveAttribute("aria-valuetext", "430–450 nm, raw mean 682.5");
    expect(screen.getByText("n = 6 px")).toBeVisible();
    expect(screen.getByText("1 at the digital ceiling.")).toBeVisible();
    expect(preview().parentElement!.querySelector("rect")).toHaveAttribute("x", "10");
    fireEvent.click(button("Reset to field"));
    expect(onRegion).toHaveBeenLastCalledWith([0, 0, 400, 200]);
    update(scan);
    expect(button("Reset to field")).toBeDisabled();
    expect(trace()).toHaveAttribute("aria-valuenow", "2");
    expect(screen.getByLabelText("Area Width")).toHaveValue("400");
    update({ ...scan, source_sha256: "f".repeat(64), bands: scan.bands.map((b, i) => i === 1 ? { ...b, sum: 0 } : b) });
    expect(trace()).toHaveAttribute("aria-valuenow", "1");
  });

  it("writes an unrounded, source-bound TSV only on demand and drops old copy feedback", async () => {
    let finish!: () => void;
    const writeText = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    const { update } = mount(area);
    expect(writeText).not.toHaveBeenCalled();
    fireEvent.click(button("Copy table"));
    expect(button("Copy table")).toBeDisabled();
    expect(writeText).toHaveBeenCalledExactlyOnceWith([
      "source_sha256\troi_x\troi_y\troi_width\troi_height\tn\tstart_nm\tend_nm\tsum\tmean\tminimum\tmaximum\tat_ceiling",
      `${scan.source_sha256}\t10\t20\t3\t2\t6\t420\t440\t10\t1.6666666666666667\t1\t3\t0`,
      `${scan.source_sha256}\t10\t20\t3\t2\t6\t430\t450\t4095\t682.5\t0\t4095\t1`,
      `${scan.source_sha256}\t10\t20\t3\t2\t6\t440\t460\t0\t0\t0\t0\t0`,
    ].join("\n"));
    update(scan);
    await act(async () => finish());
    expect(screen.queryByText("Copied as TSV")).toBeNull();
    fireEvent.click(button("Copy table"));
    await act(async () => finish());
    expect(screen.getByText("Copied as TSV")).toBeVisible();
  });

  it("shows clipboard refusal without leaking local error details", async () => {
    vi.stubGlobal("navigator", { clipboard: { writeText: vi.fn().mockRejectedValue(new Error("/private/sample.lif")) } });
    mount();
    fireEvent.click(button("Copy table"));
    expect(await screen.findByRole("alert")).toHaveTextContent("Check clipboard access");
    expect(document.body).not.toHaveTextContent("/private/");
    expect(button("Copy table")).toBeEnabled();
  });

  it("draws a finite zero baseline for all-zero data and handles absent bands", () => {
    const { update } = mount({ ...scan, bands: scan.bands.map(b => ({ ...b, sum: 0, maximum: 0 })) });
    expect(trace().querySelector("polyline")).toHaveAttribute("points", "0,98 50,98 100,98");
    expect(trace()).toHaveAttribute("aria-valuetext", "420–440 nm, raw mean 0");
    update({ ...scan, bands: [] });
    expect(screen.getByRole("status")).toHaveTextContent("No emission bands available.");
    expect(screen.queryByRole("button")).toBeNull();
  });
});
