// @vitest-environment node
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resolveCytAssistMatrixFile, resolveCytAssistSpatialDirectory } from "./cytassist-files";

const HDF5_MAGIC = Buffer.from([0x89, 0x48, 0x44, 0x46, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const VALID_SCALEFACTORS = JSON.stringify({
  spot_diameter_fullres: 172.12,
  tissue_hires_scalef: 0.0825,
  fiducial_diameter_fullres: 277.9,
  tissue_lowres_scalef: 0.0247,
});
const VALID_POSITIONS = "barcode,in_tissue,array_row,array_col,pxl_row_in_fullres,pxl_col_in_fullres\nBC-1,1,0,0,100,200\n";

let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "loci-cytassist-files-"));
});

afterEach(async () => {
  await fs.chmod(root, 0o700).catch(() => undefined);
  await fs.rm(root, { recursive: true, force: true });
});

describe("CytAssist trusted main file resolvers", () => {
  it("resolves Space Ranger 2 spatial files directly or inside a spatial/ subfolder", async () => {
    const sectionDir = path.join(root, "section-1");
    const spatialDir = path.join(sectionDir, "spatial");
    await fs.mkdir(spatialDir, { recursive: true });
    await fs.writeFile(path.join(spatialDir, "tissue_positions.csv"), VALID_POSITIONS);
    await fs.writeFile(path.join(spatialDir, "scalefactors_json.json"), VALID_SCALEFACTORS);

    const direct = await resolveCytAssistSpatialDirectory(spatialDir);
    expect(direct.positionsPath).toBe(await fs.realpath(path.join(spatialDir, "tissue_positions.csv")));
    expect(direct.scalefactorsPath).toBe(await fs.realpath(path.join(spatialDir, "scalefactors_json.json")));

    const nested = await resolveCytAssistSpatialDirectory(sectionDir);
    expect(nested).toEqual(direct);
  });

  it("rejects Space Ranger 1 layouts, ambiguous folders, missing files, and corrupt scalefactors", async () => {
    const sr1 = path.join(root, "sr1");
    await fs.mkdir(sr1);
    await fs.writeFile(path.join(sr1, "tissue_positions_list.csv"), "BC-1,1,0,0,100,200\n");
    await fs.writeFile(path.join(sr1, "scalefactors_json.json"), VALID_SCALEFACTORS);
    await expect(resolveCytAssistSpatialDirectory(sr1)).rejects.toThrow(/Space Ranger 1/i);

    const ambiguous = path.join(root, "ambiguous");
    await fs.mkdir(ambiguous);
    await fs.writeFile(path.join(ambiguous, "tissue_positions.csv"), VALID_POSITIONS);
    await fs.writeFile(path.join(ambiguous, "tissue_positions_list.csv"), "BC-1,1,0,0,100,200\n");
    await fs.writeFile(path.join(ambiguous, "scalefactors_json.json"), VALID_SCALEFACTORS);
    await expect(resolveCytAssistSpatialDirectory(ambiguous)).rejects.toThrow(/multiple tissue-position files/i);

    const bothLevels = path.join(root, "both-levels");
    await fs.mkdir(path.join(bothLevels, "spatial"), { recursive: true });
    await fs.writeFile(path.join(bothLevels, "tissue_positions.csv"), VALID_POSITIONS);
    await fs.writeFile(path.join(bothLevels, "scalefactors_json.json"), VALID_SCALEFACTORS);
    await fs.writeFile(path.join(bothLevels, "spatial", "tissue_positions.csv"), VALID_POSITIONS);
    await fs.writeFile(path.join(bothLevels, "spatial", "scalefactors_json.json"), VALID_SCALEFACTORS);
    await expect(resolveCytAssistSpatialDirectory(bothLevels)).rejects.toThrow(/both directly and in a spatial subfolder/i);

    const corrupt = path.join(root, "corrupt");
    await fs.mkdir(corrupt);
    await fs.writeFile(path.join(corrupt, "tissue_positions.csv"), VALID_POSITIONS);
    await fs.writeFile(path.join(corrupt, "scalefactors_json.json"), "{not-json");
    await expect(resolveCytAssistSpatialDirectory(corrupt)).rejects.toThrow(/corrupt or not valid JSON/i);

    const badScale = path.join(root, "bad-scale");
    await fs.mkdir(badScale);
    await fs.writeFile(path.join(badScale, "tissue_positions.csv"), VALID_POSITIONS);
    await fs.writeFile(path.join(badScale, "scalefactors_json.json"), JSON.stringify({ tissue_hires_scalef: -1, spot_diameter_fullres: 10 }));
    await expect(resolveCytAssistSpatialDirectory(badScale)).rejects.toThrow(/tissue_hires_scalef/i);
  });

  it("rejects symlinks and verifies HDF5 magic headers without leaking local paths", async () => {
    const outside = path.join(root, "outside.csv");
    await fs.writeFile(outside, VALID_POSITIONS);
    const linkedDir = path.join(root, "linked");
    await fs.mkdir(linkedDir);
    await fs.symlink(outside, path.join(linkedDir, "tissue_positions.csv"));
    await fs.writeFile(path.join(linkedDir, "scalefactors_json.json"), VALID_SCALEFACTORS);
    await expect(resolveCytAssistSpatialDirectory(linkedDir)).rejects.toThrow(/plain readable file/i);

    const validH5 = path.join(root, "filtered_feature_bc_matrix.h5");
    await fs.writeFile(validH5, HDF5_MAGIC);
    expect(await resolveCytAssistMatrixFile(validH5)).toBe(await fs.realpath(validH5));

    const fakeH5 = path.join(root, "fake.h5");
    await fs.writeFile(fakeH5, "not an hdf5 file");
    const err = await resolveCytAssistMatrixFile(fakeH5).catch((caught: Error) => caught.message);
    expect(err).toMatch(/not a valid HDF5/i);
    expect(err).not.toContain(root);

    const h5Symlink = path.join(root, "link.h5");
    await fs.symlink(validH5, h5Symlink);
    await expect(resolveCytAssistMatrixFile(h5Symlink)).rejects.toThrow(/plain file/i);
  });

  it("reports unreadable permissions clearly on POSIX systems", async () => {
    if (process.platform === "win32" || process.getuid?.() === 0) return;
    const lockedH5 = path.join(root, "locked.h5");
    await fs.writeFile(lockedH5, HDF5_MAGIC);
    await fs.chmod(lockedH5, 0o000);
    try {
      const err = await resolveCytAssistMatrixFile(lockedH5).catch((caught: Error) => caught.message);
      expect(err).toMatch(/Permission denied/i);
      expect(err).not.toContain(root);
    } finally {
      await fs.chmod(lockedH5, 0o600);
    }
  });
});
