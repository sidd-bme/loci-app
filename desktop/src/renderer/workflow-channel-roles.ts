import type { ResearchSnapshot, ResearchSource } from "../shared/research-contracts";
import type { WorkflowDefinition } from "./workflow-editor";

export const roles = ["segmentation", "measurement"] as const;
export type Role = typeof roles[number];
export type RoleChannel = { index: number; name: string; acquisition_name: string };
export type ChannelChoices = Partial<Record<Role, RoleChannel>>;
export type ChannelRoles = {
  reference_source_id: string; reference_source_sha256: string;
} & Record<Role, { reference: RoleChannel; assigned: RoleChannel }>;

export function mappingChannels(source: ResearchSource, declarations: ResearchSnapshot["channels"]) {
  const declared = declarations?.find(record => record.id === source.id && record.data.source_sha256 === source.sha256);
  return (source.metadata.channel_names ?? []).map((acquisition_name, index) => ({
    index, acquisition_name, name: declared?.data.channels[index]?.name ?? acquisition_name,
  }));
}

export const channelLabel = (channel: RoleChannel) => `Ch ${channel.index + 1} · ${channel.name}${channel.name === channel.acquisition_name ? "" : " (" + channel.acquisition_name + ")"}`;

export function mappingSupport(definition: WorkflowDefinition) {
  const measure = definition.nodes.find(node => node.type === "measure")?.settings;
  if (definition.nodes.some(node => node.type === "source" && node.settings.input_transform) ||
      !Array.isArray(measure?.measurement_channels) || measure.measurement_channels.length !== 1 ||
      !Array.isArray(measure.gates) || measure.gates.length)
    return "Channel mapping requires a scalar workflow with one raw measurement channel and no marker gates.";
  const filters = definition.nodes.find(node => node.type === "population")?.settings.filters as Array<{metric: string}> | undefined;
  if (filters?.some(filter => !["measure", "voxel_count", "nearest_centroid_distance"].includes(filter.metric)))
    return "Channel mapping supports population filters on size, pixel or voxel count, and nearest centroid distance.";
  return null;
}

export function recordedRoleLabels(value: unknown): string[] {
  if (!value || typeof value !== "object") return [];
  return roles.flatMap(role => {
    const pair = (value as Partial<ChannelRoles>)[role];
    if (!pair || ![pair.reference, pair.assigned].every(channel => channel &&
        Number.isSafeInteger(channel.index) && typeof channel.name === "string" && typeof channel.acquisition_name === "string")) return [];
    return [(role === "segmentation" ? "Segmentation" : "Raw measurement") + ": " +
      channelLabel(pair.reference) + " → " + channelLabel(pair.assigned)];
  });
}
