import { describe, expect, it, vi } from "vitest";
import type { ResearchDesktopApi, ResearchSource } from "../shared/research-contracts";
import { checkedAutoRanges, compatibleRgbMapping, defaultDisplayLevels, initialSourceDisplay, type SourceDisplayDefaults } from "./initial-source-display";

const source = { id: "source", sha256: "fingerprint", metadata: { sample_semantics: "none" } } as ResearchSource;
const channel = { channel: 0, low: 0, high: 65535, color: "#123456", gamma: 1.5, opacity: 0.7, visible: true };
it("compares levels on the same visible acquisition even when initial visibility and colour differ", () => {
  const acquired = [channel, { ...channel, channel: 1, low: 434, high: 40906, gamma: 1, visible: false }];
  const second = { ...acquired[1], color: "#ffff00", opacity: 0.9, low: 1600, gamma: 1.3, visible: true };
  const current = [second, { ...channel, visible: false }];
  const held = defaultDisplayLevels(current, acquired);
  expect(held).toEqual([{ ...second, low: 434, gamma: 1 }, current[1]]);
  expect(second.low).toBe(1600);
  expect(defaultDisplayLevels(current, [channel])).toBe(current);
  expect(defaultDisplayLevels([second], [acquired[1]])).toEqual([held[0]]);
});

const defaults = (): SourceDisplayDefaults => ({ source_id: source.id, source_sha256: source.sha256,
  channels: [channel], basis: { channels: [{ channel: 0, range: "native-dtype-range" }] } });
const sample = (z = 0, t = 0) => ({ ...defaults(), basis: { mode: "auto", viewport_dependent: false, t, z } });
const setup = (output: unknown = { ...sample(7), channels: [{ ...channel, low: 53, high: 2048 }] }) => {
  const execute = vi.fn().mockResolvedValue(output);
  return { execute, api: { execute } as unknown as ResearchDesktopApi };
};

it("retains RGB assignments across range and quality edits, clearing incompatible volume subsets", () => {
  const rgb: [number, number, number] = [2, 1, 0];
  const blue = { ...channel, color: "#0000FF" };
  expect(compatibleRgbMapping(rgb, [blue, { ...channel, channel: 3, visible: false }])).toBe(rgb);
  expect(compatibleRgbMapping(rgb, [{ ...blue, gamma: 1, low: 12, opacity: 0.25 }])).toBe(rgb);
  expect(compatibleRgbMapping(rgb, [{ ...blue, visible: false }])).toBeNull();
  expect(compatibleRgbMapping(rgb, [channel])).toBeNull();
  expect(compatibleRgbMapping(rgb, [{ ...blue, channel: 3 }])).toBeNull();
  expect(compatibleRgbMapping(null, [blue])).toBeNull();
});

describe("checked Auto display", () => {
  const plane = { t: 1, z: 2, c: 1 };
  const rgb = { ...source, metadata: { sample_semantics: "RGBA", channel_dtypes: ["uint8", "uint16"] } } as ResearchSource;
  const response = { ...sample(2, 1), channels: [{ ...channel, channel: 1 }], basis: { ...sample(2, 1).basis,
    c: 1, channels: [{ range: "auto-rgb-bounded" }], visible_samples: 732, clipped_pixels: 2 } };
  it("returns checked native limits and pixel counts for a selected RGB plane", () => {
    const output = checkedAutoRanges(response, rgb, response.channels, plane);
    expect(output.ranges.get(1)).toEqual({ low: 0, high: 65535 });
    expect(output.sample).toEqual({ total: 732, clipped: 2, limited: true, neutral: false });
  });
  it.each([{ t: 0 }, { z: 1 }, { c: 0 }, { mode: "acquisition" }, { viewport_dependent: true },
    { clipped_pixels: -1 }, { visible_samples: 1 }])("rejects stale planes and invalid sample counts %j", patch => {
    expect(() => checkedAutoRanges({ ...response, basis: { ...response.basis, ...patch } }, rgb, response.channels, plane)).toThrow(/Auto range/);
  });
  it.each([{ high: 65536 }, { low: -1 }, { channel: 0 }, { low: Infinity }, { low: 100, high: 100 }])("rejects invalid RGB ranges %j", patch => {
    expect(() => checkedAutoRanges({ ...response, channels: [{ ...response.channels[0], ...patch }] },
      rgb, response.channels, plane)).toThrow(/Auto range/);
  });
  it("rejects duplicate and foreign channel numbers even with the expected count", () => {
    const proposed = [channel, { ...channel, channel: 1 }];
    for (const index of [0, 3]) {
      expect(() => checkedAutoRanges({ ...sample(2, 1), channels: [channel, { ...channel, channel: index }] },
        source, proposed, plane)).toThrow(/Auto range/);
    }
  });
});

describe("initial scalar display", () => {
  it("uses a whole-image sample at the opening plane without changing other display properties", async () => {
    const { api, execute } = setup();
    const original = defaults();
    const prepared = await initialSourceDisplay(api, source, original, false, 7);
    expect(execute).toHaveBeenCalledWith("viewer_defaults", { source_id: source.id, t: 0, z: 7, auto: true });
    expect(prepared.channels).toEqual([{ ...channel, low: 53, high: 2048 }]);
    expect(original.channels).toEqual([channel]);
  });
  it("preserves saved views, acquisition ranges, and RGB without sampling", async () => {
    const { api, execute } = setup();
    const original = defaults();
    expect(await initialSourceDisplay(api, source, original, true, 0)).toBe(original);
    expect(await initialSourceDisplay(api, { ...source, metadata: { sample_semantics: "RGB" } }, original, false, 0)).toBe(original);
    const acquired = { ...original, basis: { channels: [{ channel: 0, range: "ims-ColorRange" }] } };
    expect(await initialSourceDisplay(api, source, acquired, false, 0)).toBe(acquired);
    expect(execute).not.toHaveBeenCalled();
  });
  it("fills missing ranges in a mixed acquisition while retaining recorded ranges", async () => {
    const acquired = { ...channel, channel: 1, low: 100, high: 1000 };
    const original = { ...defaults(), channels: [channel, acquired], basis: { channels: [
      { channel: 0, range: "native-dtype-range" }, { channel: 1, range: "ims-ColorRange" }] } };
    const { api } = setup({ ...sample(), channels: [{ ...channel, low: 5, high: 45 }, { ...acquired, low: 200, high: 300 }] });
    const result = await initialSourceDisplay(api, source, original, false, 0);
    expect(result.channels).toEqual([{ ...channel, low: 5, high: 45 }, acquired]);
  });
  it.each([
    { ...sample(), source_sha256: "different" },
    { ...sample(), channels: [] },
    { ...sample(), channels: [channel, channel] },
    { ...sample(), channels: [{ ...channel, low: NaN }] },
    { ...sample(), channels: [{ ...channel, low: 4, high: 4 }] },
  ])("rejects stale or invalid sampled ranges", async (output) => {
    const { api } = setup(output);
    await expect(initialSourceDisplay(api, source, defaults(), false, 0)).rejects.toThrow(/range/);
  });
});
