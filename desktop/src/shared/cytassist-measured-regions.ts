import {
  CYTASSIST_MAX_SPOTS_PER_SECTION, exactKeys, isPlainRecord, requireHex32, requireHex64,
  requireNonNegativeInt, requireSafeToken, type CytAssistSection,
} from "./cytassist";

type Binding = Pick<CytAssistSection, "id" | "source_id"> & {
  input_sha256: NonNullable<CytAssistSection["input_sha256"]>;
};

export interface MeasuredRegionRequest {
  reference: Binding;
  comparison: Binding;
  barcode: string;
}

export interface MeasuredRegion {
  barcodes: string[]; // Center first, then six surrounding measured sites.
  counts: number[]; // Pooled raw UMIs, in reference feature order.
}

export interface MeasuredRegionSearch extends MeasuredRegionRequest {
  schema: "loci.cytassist-measured-regions/v1";
  genome: string;
  panel: string;
  features: [id: string, symbol: string][];
  query: MeasuredRegion;
  matches: (MeasuredRegion & { distance: number })[];
  complete: number;
  nonempty: number;
  eligible: number;
}

function identifier(value: unknown, label: string, maxLength = 128): string {
  const text = requireSafeToken(value, label, maxLength);
  if (text !== value || /^(?:[a-z]:|[\\/]|\.\.?[\\/])/iu.test(text)) {
    throw new Error(`Invalid ${label}.`);
  }
  return text;
}

function binding(input: unknown): Binding {
  if (!isPlainRecord(input) || !exactKeys(input, "id,input_sha256,source_id") ||
      !isPlainRecord(input.input_sha256) ||
      !exactKeys(input.input_sha256, "histology,matrix,positions,scalefactors")) {
    throw new Error("Both sections need verified image and assay fingerprints.");
  }
  const hashes = input.input_sha256;
  return {
    id: requireHex32(input.id, "section ID"),
    source_id: requireHex32(input.source_id, "section image"),
    input_sha256: {
      histology: requireHex64(hashes.histology, "image fingerprint"),
      matrix: requireHex64(hashes.matrix, "matrix fingerprint"),
      positions: requireHex64(hashes.positions, "position fingerprint"),
      scalefactors: requireHex64(hashes.scalefactors, "scale fingerprint"),
    },
  };
}

export function checkedMeasuredRegionRequest(value: unknown): MeasuredRegionRequest {
  if (!isPlainRecord(value) || !exactKeys(value, "barcode,comparison,reference")) {
    throw new Error("Select a reference spot and a comparison section.");
  }
  const reference = binding(value.reference);
  const comparison = binding(value.comparison);
  if (reference.id === comparison.id || reference.source_id === comparison.source_id ||
      reference.input_sha256.histology === comparison.input_sha256.histology ||
      reference.input_sha256.matrix === comparison.input_sha256.matrix) {
    throw new Error("Choose two distinct section images and expression libraries.");
  }
  return { reference, comparison, barcode: identifier(value.barcode, "spot barcode", 64) };
}

function region(input: Record<string, unknown>, length: number): MeasuredRegion {
  if (!Array.isArray(input.barcodes) || input.barcodes.length !== 7 ||
      new Set(input.barcodes).size !== 7 ||
      !Array.isArray(input.counts) || input.counts.length !== length) {
    throw new Error("Incomplete seven-spot profile.");
  }
  const barcodes = input.barcodes.map(item => identifier(item, "spot barcode", 64));
  const counts = input.counts.map((item: unknown) => {
    const count = requireNonNegativeInt(item, "Invalid region UMI count.");
    if (count > 7 * 0xffffffff) throw new Error("Region count exceeds seven spots.");
    return count;
  });
  if (counts.filter(count => count > 0).length < 3) {
    throw new Error("The region needs at least three detected genes.");
  }
  return { barcodes, counts };
}

export function totalUmi(region: MeasuredRegion) {
  // Even 32,768 features × 7 spots × uint32 fits exactly into a safe integer.
  return region.counts.reduce((sum, value) => sum + value, 0);
}

export function divergenceTerm(p: number, q: number) {
  const m = (p + q) / 2;
  return ((p ? p * Math.log2(p / m) : 0) + (q ? q * Math.log2(q / m) : 0)) / 2;
}

export function checkedMeasuredRegionSearch(value: unknown, expected: MeasuredRegionRequest): MeasuredRegionSearch {
  if (!isPlainRecord(value) || value.schema !== "loci.cytassist-measured-regions/v1" ||
      !Array.isArray(value.features) || value.features.length < 3 || value.features.length > 32768 ||
      !isPlainRecord(value.query) || !Array.isArray(value.matches)) {
    throw new Error("Invalid measured region comparison.");
  }
  const request = checkedMeasuredRegionRequest({
    reference: value.reference, comparison: value.comparison, barcode: value.barcode,
  });
  if (JSON.stringify(request) !== JSON.stringify(checkedMeasuredRegionRequest(expected))) {
    throw new Error("Region comparison belongs to another section, assay or reference spot.");
  }
  const complete = requireNonNegativeInt(value.complete, "Invalid number of complete regions.");
  const nonempty = requireNonNegativeInt(value.nonempty, "Invalid region library total.");
  const eligible = requireNonNegativeInt(value.eligible, "Invalid number of eligible regions.");
  if (complete > CYTASSIST_MAX_SPOTS_PER_SECTION || nonempty > complete || eligible > nonempty ||
      value.matches.length > Math.min(eligible, 5) || (eligible > 0 && !value.matches.length)) {
    throw new Error("Inconsistent region search totals.");
  }
  const seen = new Set<string>();
  const features = value.features.map((item): [string, string] => {
    if (!Array.isArray(item) || item.length !== 2) throw new Error("Malformed region feature.");
    const id = identifier(item[0], "feature ID");
    if (seen.has(id)) throw new Error("Duplicate region feature ID.");
    seen.add(id);
    return [id, identifier(item[1], "gene symbol")];
  });
  const query = region(value.query, features.length);
  if (query.barcodes[0] !== request.barcode) throw new Error("Wrong reference neighborhood.");
  const refTotal = totalUmi(query);
  const used = new Set<string>();
  let previous = -1;
  const matches = value.matches.map(item => {
    if (!isPlainRecord(item)) throw new Error("Invalid region candidate.");
    const match = region(item, features.length);
    const { distance } = item;
    const total = totalUmi(match);
    let shared = 0;
    let divergence = 0;
    for (let i = 0; i < features.length; i++) {
      if (query.counts[i] && match.counts[i]) shared += 1;
      divergence += divergenceTerm(query.counts[i] / refTotal, match.counts[i] / total);
    }
    if (typeof distance !== "number" || !Number.isFinite(distance) || distance < 0 || distance > 1 ||
        distance < previous || Math.abs(distance ** 2 - divergence) > 1e-12 || shared < 3 ||
        match.barcodes.some(barcode => used.has(barcode))) {
      throw new Error("Region ranking conflicts with its measured counts or spot membership.");
    }
    previous = distance;
    match.barcodes.forEach(barcode => used.add(barcode));
    return { ...match, distance };
  });
  return { schema: value.schema, ...request,
    genome: identifier(value.genome, "genome"), panel: identifier(value.panel, "probe set"),
    features, query, matches, complete, nonempty, eligible };
}
