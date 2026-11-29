/**
 * Trusted main-process resolvers for the explicit 10x CytAssist FFPE
 * Space Ranger 2 profile.
 *
 * Enforces plain-file/directory checks, symlink defenses, canonical
 * containment, readable permissions, Space Ranger 2 unambiguous layout,
 * bounded scalefactors_json.json validation, and HDF5 header verification.
 * Never includes raw filesystem paths in thrown error messages.
 */
import { constants as fsConstants, promises as fs } from "node:fs";
import path from "node:path";

const HDF5_SIGNATURE = Buffer.from([0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a]);
const MAX_SCALEFACTORS_BYTES = 1024 * 1024;
const SPACE_RANGER_2_POSITIONS = "tissue_positions.csv";
const SPACE_RANGER_1_POSITIONS = "tissue_positions_list.csv";
const SCALEFACTORS_FILENAME = "scalefactors_json.json";

export interface ResolvedCytAssistSpatialFiles {
  positionsPath: string;
  scalefactorsPath: string;
}

function isPermissionError(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "EACCES" || code === "EPERM";
}

function isInsideRoot(rootRealPath: string, candidateRealPath: string): boolean {
  const relative = path.relative(rootRealPath, candidateRealPath);
  return Boolean(relative) && !relative.startsWith("..") && !path.isAbsolute(relative);
}

async function assertReadablePlainDirectory(directoryPath: string, label: string): Promise<string> {
  let stat;
  try {
    stat = await fs.lstat(directoryPath);
  } catch (error) {
    if (isPermissionError(error)) {
      throw new Error(`Permission denied while inspecting the selected ${label}.`);
    }
    throw new Error(`The selected ${label} is unavailable.`);
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error(`The selected ${label} must be a plain directory, not a symbolic link or file.`);
  }
  try {
    await fs.access(directoryPath, fsConstants.R_OK);
  } catch {
    throw new Error(`Permission denied while reading the selected ${label}.`);
  }
  return fs.realpath(directoryPath);
}

async function assertContainedPlainFile(
  rootRealPath: string,
  filePath: string,
  displayName: string,
): Promise<{ realPath: string; size: number }> {
  let stat;
  try {
    stat = await fs.lstat(filePath);
  } catch (error) {
    if (isPermissionError(error)) {
      throw new Error(`Permission denied while inspecting ${displayName}.`);
    }
    throw new Error(`The selected spatial folder is missing ${displayName}.`);
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error(`${displayName} must be a plain readable file inside the selected spatial folder.`);
  }
  if (stat.size <= 0) {
    throw new Error(`${displayName} is empty or corrupt.`);
  }
  try {
    await fs.access(filePath, fsConstants.R_OK);
  } catch {
    throw new Error(`Permission denied while reading ${displayName}.`);
  }
  const realPath = await fs.realpath(filePath);
  if (!isInsideRoot(rootRealPath, realPath)) {
    throw new Error(`${displayName} must stay inside the selected spatial folder.`);
  }
  return { realPath, size: stat.size };
}

async function inspectSpatialCandidateDirectory(
  rootRealPath: string,
  candidateDir: string,
): Promise<{
  hasSr2Positions: boolean;
  hasSr1Positions: boolean;
  hasScalefactors: boolean;
  extraPositionFiles: string[];
}> {
  let entries;
  try {
    entries = await fs.readdir(candidateDir, { withFileTypes: true });
  } catch (error) {
    if (isPermissionError(error)) {
      throw new Error("Permission denied while reading the selected spatial folder.");
    }
    throw new Error("The selected spatial folder could not be read.");
  }

  let hasSr2Positions = false;
  let hasSr1Positions = false;
  let hasScalefactors = false;
  const extraPositionFiles: string[] = [];

  for (const entry of entries) {
    if (entry.name === SPACE_RANGER_2_POSITIONS) {
      hasSr2Positions = true;
    } else if (entry.name === SPACE_RANGER_1_POSITIONS) {
      hasSr1Positions = true;
    } else if (entry.name === SCALEFACTORS_FILENAME) {
      hasScalefactors = true;
    } else if (/^tissue_positions.*\.(?:csv|parquet)$/iu.test(entry.name)) {
      extraPositionFiles.push(entry.name);
    }
  }

  const candidateReal = await fs.realpath(candidateDir);
  if (candidateReal !== rootRealPath && !isInsideRoot(rootRealPath, candidateReal)) {
    throw new Error("The spatial subfolder must stay inside the selected folder.");
  }

  return { hasSr2Positions, hasSr1Positions, hasScalefactors, extraPositionFiles };
}

async function validateScalefactorsFile(scalefactorsPath: string, size: number): Promise<void> {
  if (size > MAX_SCALEFACTORS_BYTES) {
    throw new Error("scalefactors_json.json exceeds the bounded metadata size.");
  }
  let raw: string;
  try {
    raw = await fs.readFile(scalefactorsPath, "utf8");
  } catch (error) {
    if (isPermissionError(error)) {
      throw new Error("Permission denied while reading scalefactors_json.json.");
    }
    throw new Error("scalefactors_json.json could not be read.");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("scalefactors_json.json is corrupt or not valid JSON.");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("scalefactors_json.json must be a JSON object.");
  }
  const record = parsed as Record<string, unknown>;
  const hiresScale = record.tissue_hires_scalef;
  const spotDiameter = record.spot_diameter_fullres;
  if (typeof hiresScale !== "number" || !Number.isFinite(hiresScale) || hiresScale <= 0) {
    throw new Error("scalefactors_json.json is missing a positive finite tissue_hires_scalef.");
  }
  if (typeof spotDiameter !== "number" || !Number.isFinite(spotDiameter) || spotDiameter <= 0) {
    throw new Error("scalefactors_json.json is missing a positive finite spot_diameter_fullres.");
  }
}

export async function resolveCytAssistSpatialDirectory(
  selectedDir: string,
): Promise<ResolvedCytAssistSpatialFiles> {
  if (!selectedDir || !path.isAbsolute(selectedDir)) {
    throw new Error("Choose an existing Space Ranger 2 spatial folder.");
  }
  const rootRealPath = await assertReadablePlainDirectory(selectedDir, "spatial folder");
  const direct = await inspectSpatialCandidateDirectory(rootRealPath, rootRealPath);

  const nestedSpatialPath = path.join(rootRealPath, "spatial");
  let nestedStat = null;
  try {
    nestedStat = await fs.lstat(nestedSpatialPath);
  } catch {
    nestedStat = null;
  }
  const hasNestedSpatial = Boolean(nestedStat && !nestedStat.isSymbolicLink() && nestedStat.isDirectory());

  const directHasAnySpatial =
    direct.hasSr2Positions ||
    direct.hasSr1Positions ||
    direct.hasScalefactors ||
    direct.extraPositionFiles.length > 0;

  let targetDir = rootRealPath;
  let inspection = direct;

  if (directHasAnySpatial && hasNestedSpatial) {
    const nested = await inspectSpatialCandidateDirectory(rootRealPath, nestedSpatialPath);
    const nestedHasAnySpatial =
      nested.hasSr2Positions ||
      nested.hasSr1Positions ||
      nested.hasScalefactors ||
      nested.extraPositionFiles.length > 0;
    if (nestedHasAnySpatial) {
      throw new Error(
        "The selected folder contains spatial files both directly and in a spatial subfolder. Choose the exact Space Ranger 2 spatial folder.",
      );
    }
  } else if (!directHasAnySpatial && hasNestedSpatial) {
    targetDir = await assertReadablePlainDirectory(nestedSpatialPath, "spatial subfolder");
    if (!isInsideRoot(rootRealPath, targetDir)) {
      throw new Error("The spatial subfolder must stay inside the selected folder.");
    }
    inspection = await inspectSpatialCandidateDirectory(rootRealPath, targetDir);
  } else if (!directHasAnySpatial && nestedStat?.isSymbolicLink()) {
    throw new Error("The spatial subfolder cannot be a symbolic link.");
  }

  if (inspection.hasSr2Positions && (inspection.hasSr1Positions || inspection.extraPositionFiles.length > 0)) {
    throw new Error(
      "The selected spatial folder contains multiple tissue-position files. Choose a folder with only Space Ranger 2 tissue_positions.csv.",
    );
  }
  if (!inspection.hasSr2Positions && inspection.hasSr1Positions) {
    throw new Error(
      "Found tissue_positions_list.csv (Space Ranger 1 layout), but this profile requires Space Ranger 2 tissue_positions.csv.",
    );
  }
  if (!inspection.hasSr2Positions && inspection.extraPositionFiles.length > 0) {
    throw new Error(
      "Unsupported tissue-position format found. This profile requires Space Ranger 2 tissue_positions.csv.",
    );
  }
  if (!inspection.hasSr2Positions) {
    throw new Error("The selected spatial folder is missing tissue_positions.csv.");
  }
  if (!inspection.hasScalefactors) {
    throw new Error("The selected spatial folder is missing scalefactors_json.json.");
  }

  const positions = await assertContainedPlainFile(
    rootRealPath,
    path.join(targetDir, SPACE_RANGER_2_POSITIONS),
    SPACE_RANGER_2_POSITIONS,
  );
  const scalefactors = await assertContainedPlainFile(
    rootRealPath,
    path.join(targetDir, SCALEFACTORS_FILENAME),
    SCALEFACTORS_FILENAME,
  );
  await validateScalefactorsFile(scalefactors.realPath, scalefactors.size);

  return {
    positionsPath: positions.realPath,
    scalefactorsPath: scalefactors.realPath,
  };
}

export async function resolveCytAssistMatrixFile(selectedFile: string): Promise<string> {
  if (!selectedFile || !path.isAbsolute(selectedFile)) {
    throw new Error("Choose an existing 10x filtered feature-barcode .h5 matrix file.");
  }
  let stat;
  try {
    stat = await fs.lstat(selectedFile);
  } catch (error) {
    if (isPermissionError(error)) {
      throw new Error("Permission denied while inspecting the selected H5 matrix file.");
    }
    throw new Error("The selected H5 matrix file is unavailable.");
  }
  if (stat.isSymbolicLink() || !stat.isFile()) {
    throw new Error("The selected H5 matrix must be a plain file, not a directory or symbolic link.");
  }
  if (path.extname(selectedFile).toLocaleLowerCase("en-US") !== ".h5") {
    throw new Error("Choose a 10x HDF5 (.h5) filtered feature-barcode matrix file.");
  }
  if (stat.size < HDF5_SIGNATURE.byteLength) {
    throw new Error("The selected matrix file is empty or corrupt.");
  }
  try {
    await fs.access(selectedFile, fsConstants.R_OK);
  } catch {
    throw new Error("Permission denied while reading the selected H5 matrix file.");
  }

  const handle = await fs.open(selectedFile, "r").catch((error) => {
    if (isPermissionError(error)) {
      throw new Error("Permission denied while reading the selected H5 matrix file.");
    }
    throw new Error("The selected H5 matrix file could not be opened.");
  });
  try {
    const header = Buffer.alloc(HDF5_SIGNATURE.byteLength);
    const { bytesRead } = await handle.read(header, 0, header.byteLength, 0);
    if (bytesRead !== HDF5_SIGNATURE.byteLength || !header.equals(HDF5_SIGNATURE)) {
      throw new Error("The selected matrix file is not a valid HDF5 (.h5) file.");
    }
  } finally {
    await handle.close();
  }

  return fs.realpath(selectedFile);
}
