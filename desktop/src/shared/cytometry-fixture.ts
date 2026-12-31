import type { CytometryAxis, CytometryChannel, CytometryDocument, CytometryPair, CytometryRequest } from "./cytometry";

export const axes: CytometryAxis[] = ["1", "2", "3"].map(n => ({ channel: "c" + n.repeat(16), transform: "linear" }));
export const initial: CytometryRequest = {
  panel_sha256: "f".repeat(64), compensation: "recorded", gates: [], population: "all", bins: 8, axes: axes.slice(0, 2),
};
// Synthetic IPC replies. The worker owns actual event membership, compensation and Logicle.
export function sample(token: string, request: CytometryRequest = initial, empty = false): CytometryDocument {
  const channels = axes.map(({ channel }, i): CytometryChannel => {
    const compensated = i !== 2 && request.compensation === "embedded";
    return {
      id: channel, name: ["FSC-A", "SSC-A", "FL1-A"][i], unit: compensated ? "compensated scale" : "recorded channel",
      range: i === 0 ? [-2, 6] : [0, 16], index: i + 1, bits: 32, pnr: 1024, gain: 1, amplification: [0, 0],
      logicle: { t: 1024, m: 4.5, w: .5, a: 0 }, compensated,
    };
  });
  if (token === "b") channels.reverse().forEach((c, i) => { c.index = i + 1; });
  const total = token === "a" ? 12 : 8;
  const sizes = new Map<string, number>();
  const populations = [{ id: "all", parent: null }, ...request.gates].map(({ id, parent }) => {
    const denominator = parent ? sizes.get(parent)! : total;
    const count = !parent ? total : empty ? 0 : denominator / 2;
    sizes.set(id, count);
    return {
      id, parent, count, percent_total: 100 * count / total,
      percent_parent: parent && denominator ? 100 * count / denominator : null,
      membership_sha256: "0".repeat(64),
      statistics: channels.map(c => ({ channel: c.id, mean: count ? (c.compensated ? 1.125 : 2.75) : null,
        median: count ? (c.id === axes[0].channel ? (token === "a" ? 0 : 3.25) : 4) : null })),
    };
  });
  const { bins } = request;
  const ranges = request.axes.map((a): CytometryPair => a.transform === "logicle" ? [0, 1]
    : channels.find(c => c.id === a.channel)!.range);
  const count = sizes.get(request.population)!;
  const counts = Array(bins ** ranges.length).fill(0);
  if (count) { counts[0] = count - 1; counts[counts.length - 1] = 1; }
  return {
    token, name: "sample-" + token + ".fcs", sha256: token.repeat(64), panel_sha256: request.panel_sha256, request,
    version: "3.1", schema: "loci.cytometry/v1", engine_version: "0.2.0", flowio_version: "1.4.0",
    flowutils_version: "1.2.2", numpy_version: "2.4.2", byte_length: 4096, event_count: total, datatype: "F",
    timestep_seconds: null, channels, spillover: { channels: axes.slice(0, 2).map(a => a.channel), matrix: [[1, .03], [.1, 1]] },
    populations, plot: { count, counts, ranges, bins }, warnings: [],
  };
}
