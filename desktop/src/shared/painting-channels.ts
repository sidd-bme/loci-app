import type { ResearchChannelDeclaration, ResearchSource } from "./research-contracts";

export const paintingRoles = ["DNA", "RNA", "ER", "AGP", "Mito"] as const;

// Only explicit labels can assign a role. Never infer a stain from colour or acquisition order.
export function paintingChannels(source: ResearchSource, declarations?: readonly ResearchChannelDeclaration[]) {
  const original = paintingRoles.map((_, i) => source.metadata.channel_names?.[i]?.trim() ?? "");
  const names = original.map((value, i) => declarations?.[i]?.name.trim() || value);
  let issue = declarations && declarations.length !== original.length ? "Check the five channel declarations." : null;
  const resolved = names.map((name, i) => {
    const channel = declarations?.[i];
    const claims = [original[i], name, channel?.marker ?? ""].map(v => v.trim().toLowerCase());
    const known = paintingRoles.filter(r => claims.includes(r.toLowerCase()));
    if ((channel && channel.index !== i) || known.length > 1)
      issue = "The channel declarations conflict with the image. Check the names and markers in Channels.";
    return known[0];
  });
  const named = paintingRoles.map(role => resolved.indexOf(role));
  const duplicate = paintingRoles.find((role, i) => named[i] !== resolved.lastIndexOf(role));
  if (!issue && duplicate) issue = "Use a field with just one channel named " + duplicate + ".";
  return { names, named, issue };
}
