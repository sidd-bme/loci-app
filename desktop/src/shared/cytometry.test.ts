import { describe, expect, it } from "vitest";
import {
  sanitizeCytometryResult, validateCytometryRequest, type CytometryAxis, type CytometryGate,
  type CytometryPopulation, type CytometryRequest, type CytometryResult,
} from "./cytometry";

const axes: CytometryAxis[] = [
  { channel: "c1111111111111111", transform: "linear" }, { channel: "c2222222222222222", transform: "logicle" },
];
const rectangle: CytometryGate = { id: "g1", parent: "all", axes, kind: "rectangle", bounds: [[-5, 3.125], [-0.125, .04]] };
const triangle: CytometryGate = { id: "g2", parent: "g1", axes, kind: "polygon", vertices: [[0, 0], [1, 2], [2, 0]] };
const request: CytometryRequest = { panel_sha256: "b".repeat(64), compensation: "recorded", gates: [rectangle, triangle],
  population: "g2", axes: [axes[0]], bins: 8 };

function fixture(): CytometryResult {
  const populations: CytometryPopulation[] = ["all", "g1", "g2"].map((id, i) => ({
    id, parent: [null, "all", "g1"][i], count: i === 0 ? 6 : 0, percent_total: i === 0 ? 100 : 0,
    percent_parent: i === 1 ? 0 : null, membership_sha256: i === 0 ? "f".repeat(64) : "0".repeat(64),
    statistics: axes.map(a => ({ channel: a.channel, mean: i ? null : .25, median: i ? null : 0 })),
  }));
  return {
    schema: "loci.cytometry/v1", version: "3.1", engine_version: "0.2.0", flowio_version: "1.4.0",
    flowutils_version: "1.2.2", numpy_version: "2.4.2", sha256: "a".repeat(64), byte_length: 512, event_count: 6,
    datatype: "F", timestep_seconds: null, panel_sha256: request.panel_sha256,
    channels: axes.map((a, i) => ({
      id: a.channel, index: i + 1, name: i ? "Parameter 2" : "FL1-A", unit: "recorded channel", range: [-1, 2],
      bits: 32, pnr: 1024, gain: 1, amplification: [0, 0], logicle: { t: 1024, m: 4.5, w: .5, a: 0 }, compensated: false,
    })),
    spillover: { channels: axes.map(a => a.channel), matrix: [[1, .1], [.03, 1]] },
    request: structuredClone(request), populations, plot: { ranges: [[-1, 2]], counts: Array(8).fill(0), count: 0, bins: 8 },
    warnings: ["Some detector names are hidden. Check their parameter numbers in the source."],
  };
}

describe("Cytometry IPC request", () => {
  it("detaches and canonicalizes gates, axis transforms and the active histogram", () => {
    const clean = validateCytometryRequest(request);
    expect(clean).toEqual(request);
    expect(clean.gates[0].axes).not.toBe(axes);
    const range = { ...rectangle, axes: [axes[1]], bounds: [[-0.05, .5]] };
    expect(validateCytometryRequest({ ...request, gates: [range, triangle], bins: 128 }).gates[0]).toEqual(range);
  });

  it("rejects inconsistent hierarchy, unknown fields, identifiers and oversized dimensions", () => {
    for (const patch of [
      { panel_sha256: "abcdef" }, { compensation: "default" }, { bins: 7 }, { bins: 129 }, { bins: 32.5 },
      { axes: [] }, { axes: [axes[0], axes[0]] }, { axes: [{ channel: "FL1-A", transform: "linear" }] },
      { axes: [{ ...axes[0], transform: "log" }] }, { axes: [{ ...axes[0], unit: "signal" }] },
      { population: "g3" }, { gates: [triangle, rectangle] }, { gates: [rectangle, rectangle] },
      { gates: [rectangle, { ...triangle, id: "g12345" }] }, { gates: [rectangle, { ...triangle, parent: "g2" }] },
      { gates: Array.from({ length: 17 }, (_, i) => ({ ...rectangle, id: "g" + (i + 1) })) },
      { gates: new Array(2) }, { gates: [{ ...rectangle, vertices: [] }, triangle] }, { path: "/tmp/sample" },
    ]) expect(() => validateCytometryRequest({ ...request, ...patch })).toThrow();
  });

  it("rejects non-numeric or reversed bounds, duplicate vertices, crossings and degenerate polygons", () => {
    const bad = (shape: object) => () => validateCytometryRequest({ ...request, gates: [shape], population: "g1" });
    for (const bounds of [
      [[0, 1]], [[3, 3], [1, 2]], [[4, 3], [1, 2]], [[0, 1], [null, 2]], [[1, Infinity], [1, 2]],
      [[NaN, 2], [1, 2]], [[0, 2 ** 53], [1, 2]], [[0, 1e31], [0, 1]], [["0", 1], [0, 1]],
    ]) expect(bad({ ...rectangle, bounds })).toThrow();
    const polygon = { ...triangle, id: "g1", parent: "all" };
    expect(bad({ ...polygon, axes: [axes[0]] })).toThrow();
    for (const vertices of [
      [[0, 0], [1, 1]], Array(65).fill([0, 1]), [[0, 0], [2, 2], [1, 1]],
      [[0, 0], [1, 0], [1, 1], [0, 0]], [[0, 0], [2, 2], [0, 2], [2, 0]],
    ]) expect(bad({ ...polygon, vertices })).toThrow();
  });
});

describe("Cytometry worker projection", () => {
  it("retains zeros separately from unavailable statistics and omits arbitrary worker metadata at every level", () => {
    const r = fixture();
    for (const object of [r, r.plot, r.channels[0], r.channels[1].logicle, r.populations[0], r.populations[0].statistics[0], r.spillover!])
      Object.assign(object, { debug: "/tmp/private", stain: "hidden", token: "different" });
    const clean = sanitizeCytometryResult(r, request, r.sha256);
    expect(clean).toEqual(fixture());
    expect(clean.populations[0].statistics[0].median).toBe(0);
    expect(clean.populations[1].statistics[0].median).toBeNull();
    expect(clean.populations[1].percent_parent).toBe(0);
    expect(clean.populations[2].percent_parent).toBeNull();
    r.plot.counts[0] = 1;
    r.spillover!.matrix[0][1] = 42;
    expect(clean).toEqual(fixture());
  });
  it("binds each read to its expected request, content and panel", () => {
    const r = fixture();
    expect(() => sanitizeCytometryResult(r, request, "d".repeat(64))).toThrow();
    expect(() => sanitizeCytometryResult(r, { ...request, compensation: "embedded" })).toThrow();
    expect(() => sanitizeCytometryResult(r, { ...request, axes: [axes[1]] })).toThrow();
    expect(() => sanitizeCytometryResult(r, { ...request, gates: [{ ...rectangle, bounds: [[-5, 3.1], [-.125, .04]] }, triangle] })).toThrow();
    expect(() => sanitizeCytometryResult({ ...r, panel_sha256: "c".repeat(64) })).toThrow();
  });
  it("checks spillover membership and per-channel units before displaying compensated measurements", () => {
    const r = fixture();
    r.request.compensation = "embedded";
    for (const c of r.channels) { c.compensated = true; c.unit = "compensated scale"; }
    expect(sanitizeCytometryResult(r)).toEqual(r);
    expect(() => sanitizeCytometryResult({ ...r, spillover: null })).toThrow();
    r.channels[1].compensated = false;
    r.channels[1].unit = "recorded channel";
    expect(() => sanitizeCytometryResult(r)).toThrow();
  });
  it("recognizes the reader's detector aliases and allows its padded constant-channel ranges", () => {
    const r = fixture();
    r.channels[0].name = "Alexa488-A";
    r.channels[1].name = "AmCyan";
    r.channels[0].range = [0, 0];
    r.populations[0].statistics[0].mean = 0;
    r.plot.ranges = [[-.5, .5]];
    expect(sanitizeCytometryResult(r)).toEqual(r);
    r.plot.ranges = [[0, 1]];
    expect(() => sanitizeCytometryResult(r)).toThrow();
  });
  it("rejects malformed arrays, untrusted labels, altered counts, bad percentages and unverifiable statistics", () => {
    const damage: ((r: CytometryResult) => unknown)[] = [
      r => r.event_count++, r => r.sha256 = "source", r => r.byte_length = 2 ** 28,
      r => r.flowio_version = "/tmp/path", r => r.warnings = ["private keyword"],
      r => r.channels[0].id = axes[1].channel, r => r.channels[0].name = "Private Name", r => r.channels[1].name = "Parameter 1",
      r => r.channels[0].index = 2, r => r.channels[0].logicle.w = 0, r => r.channels[0].gain = 0,
      r => r.channels[0].range = [2, 1], r => r.channels[1].amplification = [0, 1],
      r => r.spillover!.channels.reverse().pop(), r => r.spillover!.channels.fill(axes[0].channel),
      r => r.spillover!.matrix.pop(), r => r.spillover!.matrix[1][1] = 0, r => r.spillover!.matrix[0][1] = NaN,
      r => r.request.axes[0].channel = "c3333333333333333",
      r => r.populations.reverse(), r => r.populations[0].parent = "all", r => r.populations[1].count = 7,
      r => r.populations[1].percent_total = .5, r => r.populations[2].percent_parent = 0,
      r => r.populations[2].membership_sha256 = "", r => r.populations[0].statistics.reverse(),
      r => r.populations[0].statistics[0].median = null, r => r.populations[1].statistics[0].mean = 0,
      r => r.populations[0].statistics[1].mean = Infinity, r => r.populations[0].statistics[1].median = 4,
      r => r.plot.counts[0] = 1, r => r.plot.counts[1] = -1, r => r.plot.counts.pop(), r => r.plot.count = 3,
      r => r.plot.ranges[0] = [1, 1], r => r.plot.ranges.push([0, 1]), r => r.plot.bins = 12,
    ];
    for (const mutate of damage) {
      const row = fixture();
      mutate(row);
      expect(() => sanitizeCytometryResult(row), String(mutate)).toThrow();
    }
  });
});
