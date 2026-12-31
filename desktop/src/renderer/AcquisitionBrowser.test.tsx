// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkedCatalogue, checkedSamples, type Acquisition, type AcquisitionRequest } from "../shared/acquisition";
import type { ResearchDesktopApi } from "../shared/research-contracts";
import { AcquisitionBrowser, comparisonScale, decodeSamples } from "./AcquisitionBrowser";

const fields: Acquisition = {
  acquisition_id: "grant", format: "LIF", source_name: "test.lif", size_bytes: 1_000_000,
  series: [0,1,2].map(index => ({
    index, width: 2, height: 1, depth: index === 2 ? 1 : 5, frames: 2, channels: 2,
    field: index, tile: null, dtype: "uint16", spacing_um: [.5,.4,null], interval_s: .1,
  })),
};

function sample({ series, c, z, t }: AcquisitionRequest) {
  return { series, c, z, t, step: 1, width: 2, height: 1, samples: series ? "AAEAAA==" : "AQACAA==" };
}

function show(preview = vi.fn(async (r: AcquisitionRequest) => sample(r))) {
  const onOpen = vi.fn(async () => {}), onClose = vi.fn();
  const api = { previewAcquisition: preview } as unknown as ResearchDesktopApi;
  render(<AcquisitionBrowser acquisition={fields} api={api} busy={false} onOpen={onOpen} onClose={onClose}/>);
  return { onOpen, onClose, preview };
}

beforeEach(() => { vi.spyOn(HTMLCanvasElement.prototype,"getContext").mockReturnValue(null); });
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

describe("acquisition browsing", () => {
  it("fits a shared physical extent only for two calibrated XY grids", () => {
    const a = fields.series[0], b = { ...a, width: 1, height: 3 };
    expect(comparisonScale(a, b)).toEqual({ width: 1, height: 3 * .4 });
    expect(comparisonScale(a, { ...a, spacing_um: [null, .2, 1] })).toBeNull();
    expect(comparisonScale(a, { ...a, width: 4, spacing_um: [.25, .4, 2] })).toBeNull();
    expect(comparisonScale(a, { ...a, spacing_um: [Number.MAX_VALUE, 1, 1] })).toBeNull();
  });

  it("compares original values with matched limits and opens only the selected plane", async () => {
    const { onOpen } = show();
    expect(await screen.findByText("Display 0–2")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Compare series" }));
    await waitFor(() => expect(screen.getAllByText("Display 0–256")).toHaveLength(2));
    fireEvent.change(screen.getByLabelText("Frame"), { target: { value: "2" } });
    fireEvent.change(screen.getByLabelText("Channel"), { target: { value: "2" } });
    fireEvent.click(screen.getByRole("button", { name: "Select Series 3" }));
    expect(screen.queryByRole("slider", { name: "Z" })).toBeNull();
    const open = screen.getByRole("button", { name: "Open series 3" });
    await waitFor(() => expect(open).toBeEnabled());
    fireEvent.click(open);
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(2, { c: 1, z: 0, t: 1 });
  });

  it("keeps the selected field unavailable until the matching request completes", async () => {
    let resume!: () => void;
    const { onClose } = show(vi.fn(async (r: AcquisitionRequest) => {
      if (r.series === 0 && !r.thumbnail) await new Promise<void>(resolve => { resume = resolve; });
      return sample(r);
    }));
    await waitFor(() => expect(resume).toBeTypeOf("function"));
    fireEvent.click(screen.getByLabelText("Next series"));
    expect(screen.getByRole("button", { name: "Open series 2" })).toBeDisabled();
    resume();
    expect(await screen.findByText("Display 0–256")).toBeVisible();
    expect(screen.queryByText("Display 0–2")).toBeNull();
    fireEvent.click(screen.getByText("Cancel"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("reads native details independently, keeps the requested centre on plane changes and opens the full field", async () => {
    const large = { ...fields, series: fields.series.map(field => ({ ...field, width: 800, height: 600 })) };
    const api = { previewAcquisition: vi.fn(async (r: AcquisitionRequest) => {
      const { c, z, t, series, detail } = r;
      const step = detail ? 1 : r.thumbnail ? 8 : 2;
      const width = detail ? 160 : 800 / step, height = detail ? 160 : 600 / step;
      return { series, c, z, t, step, detail, width, height, samples: btoa("\0".repeat(2 * width * height)) };
    }) } as unknown as ResearchDesktopApi;
    const onOpen = vi.fn(async () => {});
    render(<AcquisitionBrowser acquisition={large} api={api} busy={false} onOpen={onOpen} onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "Compare series" }));
    await waitFor(() => expect(screen.getAllByText("Every 2 px")).toHaveLength(2));
    fireEvent.click(screen.getByRole("button", { name: "Pixel detail" }));
    await waitFor(() => expect(screen.getAllByText("X 320–479 Y 220–379")).toHaveLength(2));
    const map = screen.getByRole("button", { name: "Move pixel detail for Series 2" });
    fireEvent.keyDown(map, { key: "ArrowLeft", shiftKey: true });
    expect(await screen.findByText("X 319–478 Y 220–379")).toBeVisible();
    expect(screen.getByText("X 320–479 Y 220–379")).toBeVisible();
    fireEvent.change(screen.getByLabelText("Frame"), { target: { value: "2" } });
    expect(await screen.findByText("X 319–478 Y 220–379")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Open series 2" }));
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(1, { c: 0, z: 2, t: 1 });
  });

  it("omits series navigation and thumbnail reads on a single field", async () => {
    const previewAcquisition = vi.fn(async (r: AcquisitionRequest) => sample(r));
    const api = { previewAcquisition } as unknown as ResearchDesktopApi;
    render(<AcquisitionBrowser acquisition={{ ...fields, series: fields.series.slice(0,1) }} api={api}
      busy={false} onOpen={vi.fn()} onClose={vi.fn()} />);
    expect(await screen.findByText("Display 0–2")).toBeVisible();
    expect(screen.queryByLabelText("Go to series")).toBeNull();
    expect(screen.queryByText("Local contrast")).toBeNull();
    expect(previewAcquisition).toHaveBeenCalledTimes(1);
    expect(previewAcquisition.mock.calls[0][0].thumbnail).toBe(false);
  });

  it("uses one crop scale across matching fields without rereading or changing their overviews", async () => {
    const large = { ...fields, series: fields.series.map(field => ({ ...field, width: 320 })) };
    const previewAcquisition = vi.fn(async (r: AcquisitionRequest) => {
      const { detail, c, z, t, series } = r;
      const width = detail ? 160 : 320;
      const peak = detail ? series ? 18 : 11 : 200;
      const samples = btoa(String.fromCharCode(peak) + "\0".repeat(width*2 - 1));
      return { series, c, z, t, step: 1, detail, width, height: 1, samples };
    });
    const api = { previewAcquisition } as unknown as ResearchDesktopApi;
    render(<AcquisitionBrowser acquisition={large} api={api} busy={false} onOpen={vi.fn()} onClose={vi.fn()} />);
    fireEvent.click(screen.getByText("Compare series"));
    await waitFor(() => expect(screen.getAllByText("Display 0–200")).toHaveLength(2));
    fireEvent.click(screen.getByText("Pixel detail"));
    await waitFor(() => expect(screen.getAllByText("X 80–239 Y 0–0")).toHaveLength(2));
    const button = screen.getByRole("button", { name: "Local contrast" });
    const reads = previewAcquisition.mock.calls.length;
    expect(button).toHaveAttribute("aria-pressed", "false");
    expect(screen.getAllByText("Display 0–200")).toHaveLength(2);
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-pressed", "true");
    expect(screen.getAllByText("Display 0–18")).toHaveLength(2);
    expect(previewAcquisition).toHaveBeenCalledTimes(reads);
    fireEvent.click(screen.getByText("Pixel detail"));
    expect(screen.getAllByText("Display 0–200")).toHaveLength(2);
    expect(screen.queryByText("Local contrast")).toBeNull();
  });

  it("checks dimensions, missing bytes and 16-bit sample order", () => {
    expect(() => checkedCatalogue({ ...fields, identity: "a".repeat(64),
      series: [{ ...fields.series[0], spacing_um: [1, NaN, 1] }] })).toThrow();
    const req = { acquisition_id: "grant", series: 1, z: 0, c: 0, t: 1, thumbnail: true };
    const image = sample(req);
    const field = fields.series[1];
    expect(Array.from(decodeSamples(checkedSamples(image, req, field), field).data)).toEqual([256, 0]);
    for (const change of [{ step: 0 }, { t: 2 }, { width: 1 }, { samples: "AA==" }])
      expect(() => checkedSamples({ ...image, ...change }, req, field)).toThrow();
  });
});
