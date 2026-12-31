// Local document handles expire on close or study replacement. Never send a file path.
export interface Marker { id: string; label: string }
export interface Observation {
  id: string;
  barcode: string;
  sample: string | null;
  library: string | null;
  section: string | null;
}
interface Source {
  name: string;
  sha256: string;
  token: string;
}
export interface AnnData extends Source {
  kind: "anndata";
  observations: Observation[];
  features: Marker[];
  raw_features: Marker[];
  matrices: string[];
  embeddings: Record<string, [number, number][]>;
}
export type MarkerRequest = { token: string; matrix: string; feature: string };
export type Molecule = [id: string, feature: number, cell: number, x: number, y: number, z: number, quality: number];
export interface Xenium extends Source {
  kind: "xenium";
  version: string;
  pixel_size: number;
  pixels_per_um: number;
  cells: { id: string; x: number; y: number; width: number; height: number; png: string; clipped: boolean; edge: boolean }[];
  features: (Marker & { kind: string; counts: [number, number][] })[];
  molecules: Molecule[];
}
interface SectionGeometry {
  version: string;
  pixel_size: number;
  pixels_per_um: number;
  width: number;
  height: number;
}
export interface TissueSection extends Source, SectionGeometry {
  kind: "section";
  centers: [id: string, x: number, y: number][];
  overview: { width: number; height: number; factor: number; data: string };
}
export const focusChannels = ["DAPI", "ATP1A1/CD45/E-Cadherin", "18S", "alphaSMA/Vimentin"] as const;
export type FocusChannel = typeof focusChannels[number];
export interface TissueField extends SectionGeometry {
  kind: "field";
  sha256: string;
  field_sha256: string;
  center: string;
  x: number;
  y: number;
  size: number;
  stains: Record<FocusChannel, string>;
  mask: string;
  cells: { id: string; label: number; area_px: number; complete: boolean; counts?: [number, number][] }[];
  features: (Marker & { kind: string })[];
  molecules: Molecule[];
}
export interface BoundaryEdit {
  target: string;
  feature: string;
  focus_channel: FocusChannel;
  mask: string;
  allow_transfer: boolean;
}
export interface DetectionChange {
  transcript: string;
  feature: string;
  quality: number;
  before: string | null;
  after: string | null;
}
export interface CellCounts { area_px: number; genes: number; other: number }
interface FieldTotals { assigned: number; unassigned: number; genes: number; other: number; below_q20: number }
export interface BoundaryResult {
  before: FieldTotals;
  after: FieldTotals;
  changed_pixels: number;
  changes: DetectionChange[];
  cells: { cell: string; before: CellCounts; after: CellCounts;
    features: { feature: string; before: number; after: number }[] }[];
}
export interface BoundaryPreview { result: BoundaryResult; result_sha256: string }
export interface BoundaryReceipt { name: string; created_at: string; sha256: string; content_sha256: string }
export interface SavedComparison extends Source, BoundaryReceipt {
  study_id?: string;
  kind: "comparison";
  source: TissueField;
  edit: BoundaryEdit;
  result: BoundaryResult;
  note: string;
  software: { engine_version: string; python_version: string; kind: string; sha256: string };
}
export interface PreviewRequest { token: string; field_sha256: string; edit: BoundaryEdit }
export type SaveComparisonRequest = Omit<PreviewRequest, "edit"> & { result_sha256: string; note: string };

export interface StudyComparisons {
  project_id: string;
  title: string;
  items: { content_sha256: string; target: string; created_at: string; kind?: "region" }[];
}

// Capture coordinates use 2 µm squares, from the top left of the original array.
export interface RegionBox { x: number; y: number; width: number; height: number }
export interface CaptureGrid {
  width: number; height: number; pitch_um: 2; sha256: string; panel: string;
  version: string; to_microscope: number[][];
}
export interface RegionScale {
  bin_um: 2 | 8 | 16; bins: number; excluded: number;
  positive: number | null; umi: number | null; gained: number; off_mask: number; lost: number;
  // URL-safe base64, row major. Counts are uint32 little endian, support is uint8.
  counts: string; tissue: string;
}
export interface HdArea {
  schema: "loci.hd-region/v1"; method: "native-grid/sum-then-mask/half-open-clipped-center/v1";
  source: CaptureGrid; feature: Marker; region: RegionBox; frame: RegionBox;
  software: { kind: string; sha256: string; engine_version: string; python_version: string };
  content_sha256: string; image: string; levels: RegionScale[];
}
export interface VisiumSection extends Source {
  kind: "visium"; source: CaptureGrid; features: Marker[]; overview: string;
}
export interface SavedRegion extends Source { kind: "region"; area: HdArea; study_id?: string }
export type VisiumQuery = { token: string; feature: string; region: RegionBox; overview: boolean };
export type VisiumMeasurement = { area: HdArea; overview?: string };
export type RegionAction = "save" | "export" | "csv" | "verify";
export type MolecularDocument = AnnData | Xenium | TissueSection | SavedComparison | VisiumSection | SavedRegion;

// A molecular window only sees the sources that correspond to registered sections.
export interface MolecularStudy {
  find?: { observation: string; section: string; feature: string } | { error: string };
  project: Pick<import("./research-contracts").ResearchSnapshot["project"], "project_id" | "title">;
  sources: import("./research-contracts").ResearchSource[];
  sections: import("./cytassist").CytAssistSection[];
}

export interface MolecularLocation {
  projectId: string;
  section: import("./cytassist").CytAssistSection;
  feature: string;
  barcode: string;
}

export interface MolecularWindowApi {
  choose(): Promise<MolecularDocument | null>;
  cancelRead(): Promise<boolean>;
  openField(token: string, center: string): Promise<TissueField>;
  compareBoundary(request: PreviewRequest): Promise<BoundaryPreview>;
  saveComparison(request: SaveComparisonRequest): Promise<BoundaryReceipt | null>;
  verifyOriginal(token: string): Promise<boolean>;
  comparisons(): Promise<StudyComparisons | null>;
  fromStudy(sha: string): Promise<SavedComparison | SavedRegion | null>;
  measureRegion(request: VisiumQuery): Promise<VisiumMeasurement>;
  regionAction(token: string, action: RegionAction, sha: string): Promise<boolean>;
  retain(request: SaveComparisonRequest): Promise<BoundaryReceipt | null>;
  exportComparison(token: string): Promise<BoundaryReceipt | null>;
  grantCounts(token: string): Promise<{ name: string; expires_at: string; policy_sha256: string } | null>;
  setDraft(token: string, dirty: boolean): Promise<void>;
  confirmLeave(): Promise<boolean>;
  study(): Promise<MolecularStudy | null>;
  readMarker(selection: MarkerRequest): Promise<number[]>;
  getCytAssistGene(request: import("./cytassist").CytAssistGeneRequest): Promise<import("./cytassist").CytAssistGenePage>;
  execute: import("./research-contracts").ResearchDesktopApi["execute"];
  reveal(request: MarkerRequest & { section: string; observation: string }): Promise<void>;
  focusStudy(): Promise<void>;
  onFind(listener: () => void): () => void;
  onDetached(listener: () => void): () => void;
  onSectionRead(listener: () => void): () => void;
}

declare global {
  interface Window { lociMolecular?: MolecularWindowApi }
}
