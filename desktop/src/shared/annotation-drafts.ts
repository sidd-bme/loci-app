import type { ResearchSource } from "./research-contracts";

export const MAX_ANNOTATION_DRAFTS = 128;
export const ANNOTATION_DRAFT_RETENTION_DAYS = 30;

export type AnnotationDraftMode = "general" | "epidermis";
export type AnnotationDraftTool = "point" | "line" | "polygon" | "freehand" | "rectangle" | "transect";
export type AnnotationDraftFields = {
  label: string;
  transectClass: "suprapapillary" | "ridge-base" | "custom";
  upperBoundary: string;
  lowerBoundary: string;
  orientationRule: string;
  exclusions: string;
  transectReviewer: string;
};
export const DEFAULT_ANNOTATION_DRAFT_FIELDS: AnnotationDraftFields = {
  label: "", transectClass: "suprapapillary", upperBoundary: "Stratum granulosum (viable epidermis)",
  lowerBoundary: "Dermal-epidermal junction", orientationRule: "Perpendicular to local basement membrane",
  exclusions: "Tears, folds, appendages excluded", transectReviewer: "",
};

export type AnnotationDraftSource = { sourceId: string; sourceSha256: string };
export type AnnotationDraftSelection = {
  mode: AnnotationDraftMode; tool: AnnotationDraftTool; z: number; t: number;
};
export type AnnotationDraftScope = AnnotationDraftSource & AnnotationDraftSelection;
export type AnnotationDraftData = AnnotationDraftScope & {
  fields: AnnotationDraftFields; points: Array<{ x: number; y: number }>;
};
export type KeptAnnotationDraft = {
  id: string; revision: number; draft: AnnotationDraftData;
};
type CheckpointBinding = AnnotationDraftSource & { projectId: string };
export type AnnotationDraftRequest = CheckpointBinding & (
  | { action: "list" }
  | { action: "keep"; owner: string; revision: number; replaces: string | null; draft: AnnotationDraftData }
  | { action: "discard"; owner: string; id: string }
  | { action: "discard-stale"; owner: string }
  | { action: "reconcile"; owner: string; revision: number;
      submitted: (AnnotationDraftSelection & { id: string | null }) | null }
);
export type AnnotationDraftList = { owner: string; revision: number; drafts: KeptAnnotationDraft[]; staleCount: number };

export function annotationDraftKey(scope: AnnotationDraftScope) {
  return JSON.stringify([scope.sourceId, scope.sourceSha256, scope.mode, scope.tool, scope.z, scope.t]);
}

export function annotationPointLimit(tool: AnnotationDraftTool) {
  if (tool === "point") return 1;
  if (tool === "polygon" || tool === "freehand") return 2048;
  return 2;
}

export function hasDraftFields(fields: AnnotationDraftFields) {
  return (Object.keys(DEFAULT_ANNOTATION_DRAFT_FIELDS) as Array<keyof AnnotationDraftFields>)
    .some((field) => fields[field] !== DEFAULT_ANNOTATION_DRAFT_FIELDS[field]);
}

const sourceId = /^[a-f0-9]{32}$/u;
const digest = /^[a-f0-9]{64}$/u;
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const tools = new Set<unknown>(["point", "line", "polygon", "freehand", "rectangle", "transect"]);
const textLimits = { label: 120, upperBoundary: 240, lowerBoundary: 240,
  orientationRule: 240, exclusions: 240, transectReviewer: 120 };

export function isDraftObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

export function isDraftIndex(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= 2 ** 31 - 1;
}

function isDraftSelection(value: Record<string, unknown>) {
  return isDraftIndex(value.z) && isDraftIndex(value.t) && tools.has(value.tool) &&
    (value.mode === "general" || (value.mode === "epidermis" && value.tool === "transect"));
}

const matches = (value: unknown, pattern: RegExp) => typeof value === "string" && pattern.test(value);
export const isAnnotationDraftId = (value: unknown): value is string => matches(value, uuid);
export const isAnnotationDraftDigest = (value: unknown): value is string => matches(value, digest);

export function isAnnotationDraftPoint(value: unknown, dimensions?: { x: number; y: number }) {
  if (!isDraftObject(value) || Object.keys(value).length !== 2) return false;
  return (["x", "y"] as const).every((key) => {
    const coordinate = value[key];
    return typeof coordinate === "number" && Number.isFinite(coordinate) && coordinate >= 0 &&
      coordinate <= (dimensions?.[key] ?? 2 ** 31 - 1);
  });
}

export function isAnnotationDraftData(value: unknown): value is AnnotationDraftData {
  if (!isDraftObject(value) || Object.keys(value).length !== 8 ||
    !matches(value.sourceId, sourceId) || !isAnnotationDraftDigest(value.sourceSha256) ||
    !isDraftSelection(value) ||
    !Array.isArray(value.points) || value.points.length > annotationPointLimit(value.tool as AnnotationDraftTool) ||
    !value.points.every((point) => isAnnotationDraftPoint(point))) return false;
  const fields = value.fields;
  if (!isDraftObject(fields) || Object.keys(fields).length !== 7 ||
    !["suprapapillary", "ridge-base", "custom"].includes(fields.transectClass as string) ||
    !Object.entries(textLimits).every(([key, maximum]) => {
      const field = fields[key];
      return typeof field === "string" && field.length <= maximum && !/[\u0000-\u0008\u000b-\u001f]/u.test(field);
    })) return false;
  return value.points.length > 0 || hasDraftFields(fields as AnnotationDraftFields);
}

export function annotationDraftFitsSource(draft: AnnotationDraftData, source: ResearchSource) {
  const dimensions = annotationDraftDimensions(source);
  return source.id === draft.sourceId && source.sha256 === draft.sourceSha256 && !source.locator_state &&
    Boolean(dimensions && draft.z < dimensions.z && draft.t < dimensions.t &&
      draft.points.every((point) => isAnnotationDraftPoint(point, dimensions)));
}

export function annotationDraftDimensions(source: ResearchSource) {
  const { dimensions, shape } = source.metadata;
  if (source.source_kind === "medical" && shape && (shape.length === 2 || shape.length === 3)) {
    const [y, x] = shape.slice(-2);
    return { x, y, z: shape.length === 3 ? shape[0] : 1, t: 1 };
  }
  return dimensions;
}

export function isAnnotationDraftRequest(value: unknown): value is AnnotationDraftRequest {
  if (!isDraftObject(value) || !matches(value.projectId, sourceId) ||
    !matches(value.sourceId, sourceId) || !isAnnotationDraftDigest(value.sourceSha256)) return false;
  const count = Object.keys(value).length;
  if (value.action === "list") return count === 4;
  if (!isAnnotationDraftId(value.owner)) return false;
  if (value.action === "discard") return count === 6 && isAnnotationDraftId(value.id);
  if (value.action === "discard-stale") return count === 5;
  if (!isDraftIndex(value.revision)) return false;
  if (value.action === "reconcile") {
    const submitted = value.submitted;
    return count === 7 && value.revision > 0 && (submitted === null ||
      (isDraftObject(submitted) && Object.keys(submitted).length === 5 && isDraftSelection(submitted) &&
        (submitted.id === null || isAnnotationDraftId(submitted.id))));
  }
  return value.action === "keep" && count === 8 &&
    (value.replaces === null || isAnnotationDraftId(value.replaces)) &&
    isAnnotationDraftData(value.draft) && value.draft.sourceId === value.sourceId &&
    value.draft.sourceSha256 === value.sourceSha256;
}
