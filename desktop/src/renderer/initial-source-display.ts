import type { ResearchDesktopApi, ResearchSource } from "../shared/research-contracts";
import type { ViewerChannel } from "./ImageViewport";

export interface SourceDisplayDefaults {
  source_id: string;
  source_sha256: string;
  channels: ViewerChannel[];
  basis: unknown;
}

/** A momentary comparison changes levels only. Keep the user's visibility,
 * colour assignment, opacity and logical RGB plane on both sides. */
export function defaultDisplayLevels(current: ViewerChannel[], defaults: ViewerChannel[]): ViewerChannel[] {
  const byChannel = new Map(defaults.map(settings => [settings.channel, settings]));
  if (current.some(item => !byChannel.has(item.channel))) return current;
  return current.map(item => {
    const { low, high, gamma } = byChannel.get(item.channel)!;
    return { ...item, low, high, gamma };
  });
}

/** A channel edit keeps an explicit RGB assignment only while the edited
 * channels still agree with it. A 3D renderer may provide a subset. */
export function compatibleRgbMapping(mapping: [number, number, number] | null, channels: ViewerChannel[]) {
  if (!mapping) return null;
  const colors = ["#ff0000", "#00ff00", "#0000ff"];
  return channels.every(channel => {
    const component = mapping.indexOf(channel.channel);
    return channel.visible === (component >= 0) &&
      (component < 0 || channel.color.toLowerCase() === colors[component]);
  }) ? mapping : null;
}

/** Interleaved RGB has one tone curve; its logical C follows the selected plane. */
export function rgbChannelsForPlane(channels: ViewerChannel[], rgb: boolean, c: number): ViewerChannel[] {
  if (!rgb || channels.length !== 1 || channels[0].channel === c) return channels;
  return [{ ...channels[0], channel: c }];
}

/** Check the entire reply before changing even a single range. RGB has
 * one tone record whose channel is the selected logical plane. */
export function checkedAutoRanges(value: unknown, source: ResearchSource, channels: ViewerChannel[],
  plane: { t: number; z: number; c: number }) {
  const reply = value as SourceDisplayDefaults | null;
  const basis = reply?.basis as { mode?: string; viewport_dependent?: boolean; t?: number; z?: number; c?: number;
    visible_samples?: number; clipped_pixels?: number; channels?: { range?: string }[] } | undefined;
  const rgb = ["RGB", "RGBA"].includes(source.metadata.sample_semantics ?? "");
  const invalid = () => new Error("Auto range does not match this image and plane.");
  if (!reply || reply.source_id !== source.id || reply.source_sha256 !== source.sha256 ||
      basis?.mode !== "auto" || basis.viewport_dependent !== false || basis.t !== plane.t || basis.z !== plane.z ||
      !Array.isArray(reply.channels) || !channels.length || reply.channels.length !== channels.length ||
      (rgb && (basis.c !== plane.c || channels.length !== 1 || channels[0].channel !== plane.c))) throw invalid();

  const maximum = source.metadata.channel_dtypes?.[plane.c] === "uint16" ? 65535 : 255;
  const ranges = new Map<number, { low: number; high: number }>();
  for (const item of reply.channels) {
    const { channel, low, high } = item ?? {};
    if (!channels.some(ch => ch.channel === channel) || ranges.has(channel) ||
        typeof low !== "number" || typeof high !== "number" || !Number.isFinite(low) || !Number.isFinite(high) ||
        low >= high || (rgb && (low < 0 || high > maximum))) throw invalid();
    ranges.set(channel, { low, high });
  }
  if (!rgb) return { ranges };
  const { visible_samples: total, clipped_pixels: clipped } = basis;
  if (total === undefined || clipped === undefined || !Number.isSafeInteger(total) || total < 0 ||
      !Number.isSafeInteger(clipped) || clipped < 0 || clipped > total) throw invalid();
  const method = basis.channels?.[0]?.range;
  return { ranges, sample: { total, clipped, limited: method === "auto-rgb-bounded", neutral: method === "auto-rgb-neutral" } };
}

/** Fill only missing scalar acquisition ranges, using the engine's bounded,
 * deterministic whole-image sample. Saved settings and RGB rendering win. */
export async function initialSourceDisplay(
  api: ResearchDesktopApi,
  source: ResearchSource,
  defaults: SourceDisplayDefaults,
  hasSavedDisplay: boolean,
  z: number,
  t = 0,
): Promise<SourceDisplayDefaults> {
  if (defaults.source_id !== source.id || defaults.source_sha256 !== source.sha256 || !Array.isArray(defaults.channels))
    throw new Error("Display defaults do not match this source.");
  if (hasSavedDisplay || ["RGB", "RGBA"].includes(source.metadata.sample_semantics ?? "")) return defaults;
  const basis = defaults.basis as { channels?: Array<{ channel: number; range: string }> } | null;
  const missing = new Set(basis?.channels?.filter((item) => ["native-dtype-range", "unit-range-fallback"].includes(item.range))
    .map((item) => item.channel) ?? []);
  if (!missing.size) return defaults;
  const output = await api.execute("viewer_defaults", { source_id: source.id, t, z, auto: true });
  const { ranges } = checkedAutoRanges(output, source, defaults.channels, { t, z, c: 0 });
  const channels = defaults.channels.map((channel) => missing.has(channel.channel)
    ? { ...channel, ...ranges.get(channel.channel) } : channel);
  return { ...defaults, channels, basis: "Initial contrast from a whole-image sample" };
}
