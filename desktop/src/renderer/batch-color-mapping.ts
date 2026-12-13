import type { BatchChannelColorsResponse, ResearchSource } from "../shared/research-contracts";

export type MatchMode = "auto" | "index" | "name";
export type ColorDraft = { channel: number; name: string; color: string; included: boolean };
export const validColor = (value: string) => /^#[0-9a-f]{6}$/i.test(value);

function hasNumericNameCollision(name: string, size: number) {
  // The worker accepts decimal strings as zero-based indices in auto mode.
  const digits = name.trim().replaceAll("_", "");
  return /^[+-]?\p{Decimal_Number}+$/u.test(digits) &&
    (!Number.isFinite(Number(digits)) || (Number(digits) >= 0 && Number(digits) < size));
}

export function planColors(drafts: ColorDraft[], mode: MatchMode, targets: ResearchSource[]) {
  const included = drafts.filter(item => item.included);
  if (!targets.length) return { error: "Choose at least one image." };
  if (!included.length) return { error: "Choose at least one channel." };
  const invalid = included.find(item => !validColor(item.color));
  if (invalid) return { error: `Channel ${invalid.channel + 1} needs a six-digit hex colour such as #00ffff.` };
  const entries: [string, string][] = [];
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const { name } of drafts) {
    if (seen.has(name)) duplicates.add(name);
    seen.add(name);
  }
  const maxTarget = targets.reduce((max, target) => Math.max(max, target.metadata.dimensions?.c ?? 1), 0);
  for (const { channel, name, color } of included) {
    if (mode === "name" && !name.trim()) {
      return { error: `Channel ${channel + 1} has no name. Deselect it or match by index.` };
    }
    if (mode !== "index" && name) {
      if (duplicates.has(name)) return { error: `Channel ${channel + 1} has a duplicate name. Match by index instead.` };
      if (mode === "auto" && hasNumericNameCollision(name, Math.max(maxTarget, drafts.length))) {
        return { error: "A channel name overlaps an index. Choose channel name or index explicitly." };
      }
      entries.push([name, color]);
    }
    if (mode !== "name") entries.push([String(channel), color]);
  }
  if (mode === "auto") {
    const keys = new Set(included.map(item => String(item.channel)));
    const includedNames = new Set(included.map(item => item.name));
    for (const target of targets) {
      if (["RGB", "RGBA"].includes(target.metadata.sample_semantics ?? "")) continue;
      const targetNames = new Set<string>();
      for (const [index, name] of (target.metadata.channel_names ?? []).entries()) {
        if (!name) continue;
        if (keys.has(String(index)) && seen.has(name) && !includedNames.has(name)) {
          return { error: "Index fallback would recolour an unchecked channel. Choose channel name or index explicitly." };
        }
        if (keys.has(name) || (includedNames.has(name) && targetNames.has(name))) {
          return { error: "A target has ambiguous channel names. Choose channel name or index explicitly." };
        }
        targetNames.add(name);
      }
    }
  }
  return { map: Object.fromEntries(entries) };
}

// Display the basis of a worker-reported change and flag partial matches.
// The renderer never computes the colours that will be written to a target.
export function describeMatches(drafts: ColorDraft[], mode: MatchMode, source: ResearchSource) {
  const byName = new Map<string, number>();
  const byIndex = new Map<number, string>();
  for (const draft of drafts) {
    if (!draft.included) continue;
    if (draft.name && mode !== "index") byName.set(draft.name, draft.channel);
    byIndex.set(draft.channel, draft.name);
  }
  const matched = new Set<number>();
  const fallback = new Set<number>();
  const count = source.metadata.dimensions?.c ?? 1;
  const names = source.metadata.channel_names ?? [];
  for (const [i, name] of names.entries()) {
    const from = byName.get(name);
    if (i < count && from !== undefined) matched.add(from);
  }
  if (mode !== "name") {
    for (const [i, name] of byIndex) {
      if (i >= count || byName.has(names[i])) continue;
      matched.add(i);
      if (mode === "auto" && (name || names[i])) fallback.add(i);
    }
  }
  return { missing: [...byIndex.keys()].filter(i => !matched.has(i)), fallback };
}

export function checkColorPreview(preview: BatchChannelColorsResponse, ids: string[]) {
  const expected = new Set(ids);
  if (preview?.preview_only === true && preview.total_sources === ids.length &&
      Array.isArray(preview.affected_sources) && preview.affected_sources.length === ids.length &&
      preview.affected_sources.every(row => expected.delete(row.source_id) &&
        ["ready", "skipped", "unchanged"].includes(row.status) &&
        Number.isSafeInteger(row.revision) && row.revision >= 0 &&
        preview.new_revisions?.[row.source_id] === row.revision) &&
      preview.applicable_count === preview.affected_sources.filter(row => row.status === "ready").length &&
      preview.skipped_count === preview.affected_sources.filter(row => row.status === "skipped").length) {
    return preview;
  }
  throw new Error("Could not verify the selected images and saved display revisions. Preview again.");
}
