import { tileGroup } from "./tiles";
import { modelSelection } from "../../shared/model-selection";
import { isSpotiflow3D } from "../../shared/spotiflow3d";
import { isSpotiflowId } from "../../shared/spotiflow";
import { isMicrosamId } from "../../shared/microsam";
import {
  isModelLibraryId,
  type ModelLibraryEntry,
  type ModelLibrarySelectionId,
  type ModelLibraryTaskCategory,
} from "../../shared/model-library";

function isExampleId(id: string): id is ModelLibrarySelectionId {
  return id === "cellpose-sam" || id === "stardist-2d-paper-dsb2018" || isMicrosamId(id) || isSpotiflowId(id) || isSpotiflow3D(id) || isModelLibraryId(id);
}

export type ModelZooExampleKind = "prediction" | "input-only";

export function exampleResultLabel(task: ModelLibraryTaskCategory, model?: ModelLibrarySelectionId): string {
  if (model === "organoidtracker-2") return "Nuclear positions";
  if (model === "mouse-embryo-live-3d") return "Boundary probability";
  if (model === "axon-bf-rat") return "Axon and myelin scores";
  if (model === "deepprofiler-cell-painting-v1") return "Similar profiles";
  if (model === "nimbus-v1") return "Marker scores";
  if (model?.startsWith("scsplit-")) return "Predicted components";
  if (model === "cochlea-ribbon") return "Ribbon response";
  if (model?.startsWith("cochlea-")) return "Foreground score";
  if (model?.startsWith("em-mito-")) return "Mitochondria";
  if (model === "em-platynereis-nuclei-3d") return "Nuclear score";
  if (model === "em-platynereis-cells-3d") return "Boundary score";
  if (model?.startsWith("mgx-boundaries-")) return "Boundary score";
  if (model === "phase-pancreatic-unet") return "Cell foreground score";
  if (model === "scratch-unet-v3-seed42") return "Gap score";
  if (model === "enteric-hu-v4-1") return "Soma outlines";
  if (model === "root-foundation-mobilesam") return "Root score";
  if (model === "cocomasld-psr-collagen") return "Collagen score";
  if (model === "cocomasld-psr-tissue") return "Tissue score";
  if (model === "subcell-3d") return "Structure score";
  if (model === "trailmap-axon-210409") return "Axon score";
  if (model === "dynacell-ipsc-nucleus") return "Predicted stain";
  if (task === "restore") return "Restored";
  if (task === "track") return "Tracks";
  if (task === "detect") return "Detections";
  return "Overlay";
}

export interface ModelZooExampleCredit {
  readonly modelId: ModelLibrarySelectionId;
  readonly modelVersion: string;
  readonly kind: ModelZooExampleKind;
  readonly subject: string;
  readonly attribution: string;
  readonly imageLicense: string;
  readonly sourceUrl: string;
  readonly publicationUrl: string;
  readonly displayTransform: string;
  readonly predictionOrigin: string | null;
  readonly extraMetadata: Readonly<Record<string, unknown>>;
}

export interface ModelZooPredictionExample {
  readonly kind: "prediction";
  readonly modelId: ModelLibrarySelectionId;
  readonly credit: Readonly<ModelZooExampleCredit>;
  readonly thumbnailUrl: string;
  readonly originalUrl: string;
  readonly overlayUrl: string;
}

export interface ModelZooInputOnlyExample {
  readonly kind: "input-only";
  readonly modelId: ModelLibrarySelectionId;
  readonly credit: Readonly<ModelZooExampleCredit>;
  readonly thumbnailUrl: string;
  readonly originalUrl: string;
  readonly overlayUrl: null;
}

export type ModelZooResolvedExample =
  | ModelZooPredictionExample
  | ModelZooInputOnlyExample;

export type ModelZooExampleRegistry = Readonly<
  Partial<Record<ModelLibrarySelectionId, Readonly<ModelZooResolvedExample>>>
>;

const MANDATORY_CREDIT_KEYS = new Set([
  "modelId",
  "modelVersion",
  "kind",
  "subject",
  "attribution",
  "imageLicense",
  "sourceUrl",
  "publicationUrl",
  "displayTransform",
  "predictionOrigin",
]);

function readNonEmptyString(
  record: Record<string, unknown>,
  key: string,
): string | null {
  const value = record[key];
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Accepts only local bundled asset URLs emitted by Vite (or in-memory data:image/
 * test doubles). Never permits remote http(s) or executable schemes so rendering
 * the gallery cannot trigger automatic network egress.
 */
export function isSafeLocalAssetUrl(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (!trimmed) return false;
  if (trimmed.startsWith("//")) return false;
  if (/^(?:https?|javascript|vbscript|ftp|ws|wss):/iu.test(trimmed)) {
    return false;
  }
  if (/^data:/iu.test(trimmed)) {
    return /^data:image\/(?:webp|png|jpeg|gif);base64,/iu.test(trimmed);
  }
  return true;
}

export function parseModelZooExampleCredit(
  raw: unknown,
  expectedModelId: ModelLibrarySelectionId,
): Readonly<ModelZooExampleCredit> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;

  const modelId = readNonEmptyString(record, "modelId");
  if (!modelId || !isExampleId(modelId) || modelId !== expectedModelId) {
    return null;
  }

  const kind = record.kind;
  if (kind !== "prediction" && kind !== "input-only") {
    return null;
  }

  const modelVersion = readNonEmptyString(record, "modelVersion");
  const subject = readNonEmptyString(record, "subject");
  const attribution = readNonEmptyString(record, "attribution");
  const imageLicense = readNonEmptyString(record, "imageLicense");
  const sourceUrl = readNonEmptyString(record, "sourceUrl");
  const publicationUrl = readNonEmptyString(record, "publicationUrl");
  const displayTransform = readNonEmptyString(record, "displayTransform");
  if (
    !modelVersion ||
    !subject ||
    !attribution ||
    !imageLicense ||
    !sourceUrl ||
    !publicationUrl ||
    !displayTransform
  ) {
    return null;
  }

  if (!Object.hasOwn(record, "predictionOrigin")) {
    return null;
  }
  const rawOrigin = record.predictionOrigin;
  let predictionOrigin: string | null;
  if (kind === "prediction") {
    if (typeof rawOrigin !== "string" || rawOrigin.trim().length === 0) {
      return null;
    }
    predictionOrigin = rawOrigin.trim();
  } else {
    if (rawOrigin !== null) {
      return null;
    }
    predictionOrigin = null;
  }

  const extraMetadata: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (!MANDATORY_CREDIT_KEYS.has(key)) {
      extraMetadata[key] = value;
    }
  }

  return Object.freeze({
    modelId,
    modelVersion,
    kind,
    subject,
    attribution,
    imageLicense,
    sourceUrl,
    publicationUrl,
    displayTransform,
    predictionOrigin,
    extraMetadata: Object.freeze(extraMetadata),
  });
}

const CREDIT_PATH_RE = /(?:^|\/)examples\/([^/]+)\/credit\.json$/;
const MEDIA_PATH_RE =
  /(?:^|\/)examples\/([^/]+)\/(thumbnail|original|overlay)\.webp$/;

export function buildModelZooExampleRegistry(
  creditFiles: Readonly<Record<string, unknown>>,
  mediaFiles: Readonly<Record<string, string>>,
): ModelZooExampleRegistry {
  const mediaByModel = new Map<
    ModelLibrarySelectionId,
    Partial<Record<"thumbnail" | "original" | "overlay", string>>
  >();

  for (const [filePath, url] of Object.entries(mediaFiles)) {
    const match = MEDIA_PATH_RE.exec(filePath.replace(/\\/g, "/"));
    if (!match) continue;
    const [, rawId, slot] = match;
    if (!isExampleId(rawId) || !isSafeLocalAssetUrl(url)) continue;
    const bucket = mediaByModel.get(rawId) ?? {};
    bucket[slot as "thumbnail" | "original" | "overlay"] = url;
    mediaByModel.set(rawId, bucket);
  }

  const resolved: Partial<Record<ModelLibrarySelectionId, Readonly<ModelZooResolvedExample>>> =
    {};

  for (const [filePath, rawCredit] of Object.entries(creditFiles)) {
    const match = CREDIT_PATH_RE.exec(filePath.replace(/\\/g, "/"));
    if (!match) continue;
    const [, rawId] = match;
    if (!isExampleId(rawId)) continue;

    const credit = parseModelZooExampleCredit(rawCredit, rawId);
    if (!credit) continue;

    const media = mediaByModel.get(rawId);
    if (!media?.thumbnail || !media?.original) continue;

    if (credit.kind === "prediction") {
      if (!media.overlay) continue;
      resolved[rawId] = Object.freeze({
        kind: "prediction",
        modelId: rawId,
        credit,
        thumbnailUrl: media.thumbnail,
        originalUrl: media.original,
        overlayUrl: media.overlay,
      });
    } else {
      resolved[rawId] = Object.freeze({
        kind: "input-only",
        modelId: rawId,
        credit,
        thumbnailUrl: media.thumbnail,
        originalUrl: media.original,
        overlayUrl: null,
      });
    }
  }

  return Object.freeze(resolved);
}

const bundledCreditFiles = import.meta.glob<unknown>("./examples/*/credit.json", {
  eager: true,
  import: "default",
});

const bundledMediaFiles = import.meta.glob<string>("./examples/*/*.webp", {
  eager: true,
  query: "?url",
  import: "default",
});

export const BUNDLED_MODEL_ZOO_EXAMPLES: ModelZooExampleRegistry =
  buildModelZooExampleRegistry(bundledCreditFiles, bundledMediaFiles);

function originalDigest(example: ModelZooPredictionExample): string | null {
  const files = example.credit.extraMetadata.files;
  if (!files || typeof files !== "object" || !("original.webp" in files)) return null;
  const original = files["original.webp"];
  if (!original || typeof original !== "object" || !("sha256" in original)) return null;
  return typeof original.sha256 === "string" && /^[a-f0-9]{64}$/.test(original.sha256) ? original.sha256 : null;
}

const compactNames: Partial<Record<ModelLibrarySelectionId, string>> = {
  "cellpose-sam": "cpsam",
  "cellpose-sam-v2": "cpsam v2",
  "stardist-2d-versatile-fluo": "Versatile",
  "stardist-2d-paper-dsb2018": "DSB 2018",
};

// A shared field of view is essential. Equal dimensions alone can hide different crops.
// specimen-media.test.ts also checks each bundled asset against its recorded digest.
export function matchingPredictions(entry: Readonly<ModelLibraryEntry>, selected: ModelZooResolvedExample) {
  if (selected.kind !== "prediction" || selected !== BUNDLED_MODEL_ZOO_EXAMPLES[selected.modelId]) return [];
  const digest = originalDigest(selected);
  if (!digest) return [];
  const family = entry.id === "stardist-2d-versatile-he" || entry.id === "instanseg-brightfield-nuclei"
    ? [{ id: "stardist-2d-versatile-he", name: "StarDist" }, { id: "instanseg-brightfield-nuclei", name: "InstanSeg" }]
    : tileGroup(entry.id)?.items ?? modelSelection(entry).variants;
  if (!family.some(item => item.id === selected.modelId)) return [];
  return family.flatMap(({ id, name }) => {
    if (!isExampleId(id)) return [];
    const example = BUNDLED_MODEL_ZOO_EXAMPLES[id];
    if (example?.kind !== "prediction" || example.credit.sourceUrl !== selected.credit.sourceUrl ||
        originalDigest(example) !== digest) return [];
    return [{ example, label: compactNames[id] ?? name }];
  });
}
