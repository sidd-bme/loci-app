import assert from "node:assert/strict";
import { constants, promises as fs } from "node:fs";
import path from "node:path";

const FILES = {
  matrix: "filtered_feature_bc_matrix.h5",
  positions: "spatial/tissue_positions.csv",
  scale_factors: "spatial/scalefactors_json.json",
  hires_image: "spatial/tissue_hires_image.png",
};

async function verifyFiles(root, section, digest) {
  const hashes = {};
  for (const [role, relative] of Object.entries(FILES)) {
    hashes[role] = await digest(path.join(root, relative));
    assert.equal(hashes[role], section.file_sha256[role], `SHA-256 mismatch for ${section.section_id} ${role}`);
  }
  return hashes;
}

export async function copyCytAssistAcquisitions(source, output, sections, digest) {
  const disposable = await fs.mkdtemp(path.join(output, "disposable-acquisitions-"));
  for (const section of sections) {
    const original = path.join(source, section.section_id);
    const target = path.join(disposable, section.section_id);
    await fs.mkdir(path.join(target, "spatial"), { recursive: true });
    for (const relative of Object.values(FILES)) {
      await fs.copyFile(path.join(original, relative), path.join(target, relative), constants.COPYFILE_EXCL);
    }
    await verifyFiles(target, section, digest);
  }
  return disposable;
}

export async function verifyCytAssistRelink({
  disposable, source, first, second, primary, expect, panel, pick, api, digest, visibleSummary, inspected,
}) {
  const before = path.join(disposable, second.expected.section_id);
  const moved = path.join(disposable, "moved-section");
  await fs.rename(before, moved);
  const exactMovedHashes = await verifyFiles(moved, second.expected, digest);
  const barcode = second.expected.controls.repeat_positive;
  const lookup = (binding) => api("lookupCytAssistSpot", [{ id: binding.section.id, feature_id: primary, barcode }]);
  const requireOffline = async () => {
    await assert.rejects(lookup(second), /spatial input changed or is unavailable/i);
    assert.equal((await lookup(first)).umi, 101);
  };
  const preview = async (folder) => {
    await pick("Choose moved CytAssist acquisition folder", [folder]);
    await panel.getByRole("button", { name: "Preview moved acquisition folder", exact: true }).click();
    const result = panel.getByLabel("Spatial relink preview", { exact: true });
    await expect(result).toBeVisible({ timeout: 60_000 });
    await expect(result).not.toContainText(path.basename(disposable));
    await expect(result).not.toContainText(path.basename(folder));
    return result;
  };
  const apply = panel.getByRole("button", { name: "Apply spatial relink", exact: true });
  await requireOffline();
  const wrong = await preview(path.join(disposable, first.expected.section_id));
  await expect(wrong.locator('[data-cytassist-relink-role="matrix"] dd')).toHaveText("changed");
  await expect(apply).toBeDisabled();
  await requireOffline();

  let report = await preview(moved);
  await expect(report.locator("dd")).toHaveText(Array(4).fill("matched"));
  await expect(apply).toBeEnabled();
  await requireOffline(); // Even an exact preview does not change the stored links.
  const factors = path.join(moved, FILES.scale_factors);
  const originalFactors = await fs.readFile(factors);
  try {
    await fs.appendFile(factors, "\n");
    await apply.click();
    await expect(panel.getByRole("alert").filter({ hasText: /relink preview is no longer current/i })).toBeVisible();
    await requireOffline();
  } finally {
    await fs.writeFile(factors, originalFactors);
  }

  report = await preview(moved);
  await expect(report.locator("dd")).toHaveText(Array(4).fill("matched"));
  await apply.click();
  await expect(panel.getByText("Spatial originals relinked.", { exact: true })).toBeVisible({ timeout: 60_000 });
  await visibleSummary(second, primary);
  await inspected(second, barcode, "measured", primary);
  const observedUmis = [(await lookup(first)).umi, (await lookup(second)).umi];
  assert.deepEqual(observedUmis, [101, 111]);
  assert.deepEqual(await verifyFiles(moved, second.expected, digest), exactMovedHashes);
  for (const { expected } of [first, second]) {
    await verifyFiles(path.join(source, expected.section_id), expected, digest);
  }
  return {
    section_id: second.section.id,
    source_id: second.source.id,
    input_sha256: exactMovedHashes,
    wrong_section_refused: true,
    changed_after_preview_refused: true,
    exact_preview_requires_apply: true,
    barcode,
    umi_before_cold_reopen: observedUmis,
  };
}
