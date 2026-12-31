// Optional step for an authorized packaged journey. The caller owns the app,
// display, fixture grant and screenshots. Start on the whole reference field.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";

const sha = text => createHash("sha256").update(text).digest("hex");
const source = "27f1282cf02f87e11f8c7d3064066a4517ad4c9c769c796b32e459774f18c62a";
// Independent Bio-Formats 8.5.0 oracle from engine/tests/test_lif_spectrum.py.
// A corner pixel is a subtraction test only. Its biological suitability is unknown.
const reference = [
  ["A", [137, 73, 91, 43], "1e410b8ea12a9d8ba21f6d69aa588084fea12c20eb7c1f4e74420c03cf80f642"],
  ["B", [412, 359, 63, 85], "9266178cc7749668dcd08bcc52cb084751800a8ee7514f8ac846ef9894910186"],
  ["Background", [0, 0, 1, 1], "fbf1ba231dd0d6d3f4d0b5bd4d33f80d045082049f04ba969df15403fa59746e"],
];

export function checkLifComparisonTable(text) {
  const [header, ...lines] = text.split("\n");
  const keys = header.split("\t");
  assert.equal(lines.length, 87);
  assert.equal(new Set(keys).size, keys.length);
  const tableHash = sha([header, ...lines].map(line => line.slice(0, line.lastIndexOf("\t"))).join("\n"));
  const rows = lines.map(line => {
    const parts = line.split("\t");
    assert.equal(parts.length, keys.length);
    return Object.fromEntries(keys.map((key, i) => [key, parts[i]]));
  });
  for (const [k, [role, roi, digest]] of reference.entries()) {
    const bands = rows.slice(29 * k, 29 * (k + 1));
    const values = bands.map(b => [b.sum, b.minimum, b.maximum, b.at_ceiling].join(",") + "\n").join("");
    assert.equal(sha(values), digest);
    for (const [i, b] of bands.entries()) {
      assert.equal(b.schema, "loci.lif-comparison/v1");
      assert.equal(b.source_sha256, source);
      assert.equal(b.table_sha256, tableHash);
      assert.equal(b.region, role);
      assert.equal(b.plot, "net");
      assert.equal(b.selected_band_1based, "29");
      assert.deepEqual([b.roi_x, b.roi_y, b.roi_width, b.roi_height].map(Number), roi);
      assert.deepEqual([b.band_1based, b.start_nm, b.end_nm, b.center_nm, b.step_nm, b.adjacent_overlap_nm].map(Number),
        [i + 1, 420 + 10 * i, 440 + 10 * i, 430 + 10 * i, 10, 10]);
      const n = roi[2] * roi[3];
      assert.equal(Number(b.n), n);
      assert.equal(b.raw_mean, String(Number(b.sum) / n));
      if (k === 2) assert.equal(b.net_mean, "");
      else {
        assert.equal(b.net_mean, String((Number(b.sum) - n * Number(rows[58 + i].sum)) / n));
        assert.equal(b.net_rank, i === [23, 7][k] ? "strongest" : "other");
      }
    }
  }
  return { rows: rows.length, source, tsvSha256: sha(text), tableHash };
}

export async function exerciseLifComparison(page, shot) {
  const scan = page.getByRole("region", { name: "Emission scan" });
  const button = name => scan.getByRole("button", { name, exact: true });
  const slider = scan.getByRole("slider", { name: "Emission band" });
  await scan.getByText("Whole field", { exact: true }).waitFor();
  const expanded = await scan.locator("details").evaluate(el => el.open);
  await button("Compare regions").click();
  if (!expanded) await scan.getByText("A coordinates", { exact: true }).click();
  for (const [role, roi] of reference) {
    await button(role === "Background" ? role : "Region " + role).click();
    for (const [i, axis] of ["X", "Y", "Width", "Height"].entries())
      await scan.getByLabel(role + " " + axis, { exact: true }).fill(String(roi[i]));
    await button("Measure " + role).click();
    await scan.locator(`.lif-spectrum-field svg[data-role="${role}"]`).waitFor();
  }
  await scan.getByText("Background coordinates", { exact: true }).click();
  assert.equal(await button("Minus background").getAttribute("aria-pressed"), "true");
  assert.equal(await slider.locator("polyline").count(), 2);
  for (const [role, interval, id] of [["A", "650–670 nm", 24], ["B", "490–510 nm", 8]]) {
    await button(`${role} strongest measured band, ${interval}`).click();
    assert.equal(await slider.getAttribute("aria-valuenow"), String(id));
    const field = scan.getByRole("img", { name: "Emission preview" });
    await field.evaluate(img => img.decode());
    assert.equal(await scan.locator(".lif-spectrum-field svg").count(), 3);
    await shot?.("comparison-" + role);
  }
  await slider.press("End");
  // Never use the operator's clipboard, even if the invoking test already mocks it.
  await page.evaluate(() => {
    window.lifOriginalClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
      writeText: async text => { window.lifComparisonText = text; },
    } });
  });
  let text;
  try {
    await button("Copy table").click();
    await scan.getByText("Comparison copied as TSV.", { exact: true }).waitFor();
    text = await page.evaluate(() => window.lifComparisonText);
  } finally {
    await page.evaluate(() => {
      if (window.lifOriginalClipboard) Object.defineProperty(navigator, "clipboard", window.lifOriginalClipboard);
      else delete navigator.clipboard;
      delete window.lifComparisonText;
      delete window.lifOriginalClipboard;
    });
  }
  const receipt = checkLifComparisonTable(text);
  await button("Remove background").click();
  await slider.press("Home");
  const open = value => scan.locator('input[type="file"]').setInputFiles({
    name: "Loci-emission.tsv", mimeType: "text/tab-separated-values", buffer: Buffer.from(value),
  });
  await open(text.replace("\t420\t440\t", "\t421\t440\t"));
  await scan.getByRole("alert").waitFor();
  assert.equal(await slider.getAttribute("aria-valuenow"), "1");
  await open(text);
  await scan.getByText("Comparison reopened and verified.", { exact: true }).waitFor();
  assert.equal(await slider.getAttribute("aria-valuenow"), "29");
  assert.equal(await button("Minus background").getAttribute("aria-pressed"), "true");
  assert.equal(await scan.locator(".lif-spectrum-field svg").count(), 3);
  assert(await scan.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  // The same freshly re-read references now define two nonnegative components.
  await button("Unmix field").click();
  await scan.getByRole("img", { name: "A + B map" }).evaluate(img => img.decode());
  await scan.getByText(/A 37\.7256/).waitFor();
  await scan.getByText(/B 70\.2743/).waitFor();
  await scan.getByText(/RMS error 40\.0925/).waitFor();
  await shot?.("field-mixture");
  await button("Export maps").click();
  await scan.getByText(/Saved four TIFFs/).waitFor();
  await button("RMS error").click();
  await scan.getByRole("img", { name: "RMS error map" }).evaluate(img => img.decode());
  await shot?.("field-error");
  await button("Inspect largest error in raw band 24").click();
  assert.equal(await slider.getAttribute("aria-valuenow"), "24");
  await scan.getByRole("img", { name: "Emission preview" }).evaluate(img => img.decode());
  await scan.getByText("Sample coordinates", { exact: true }).click();
  for (const [i, axis] of ["X", "Y", "Width", "Height"].entries())
    await scan.getByLabel("Sample " + axis, { exact: true }).fill(String([146, 155, 151, 99][i]));
  await button("Measure Sample").click();
  await scan.getByText("14,949 px", { exact: true }).waitFor();
  await scan.getByText("Sample coordinates", { exact: true }).click();
  await button("A + B").click();
  await scan.getByRole("img", { name: "A + B map" }).evaluate(img => img.decode());
  await shot?.("sample-mixture");
  assert(await scan.evaluate(el => el.scrollWidth <= el.clientWidth + 1));
  await button("Export maps").click();
  await scan.getByText(/Saved four TIFFs/).waitFor();
  await button("Reset to field").click();
  await scan.getByText("262,144 px", { exact: true }).waitFor();
  await button("Edit references").click();
  assert.equal(await scan.locator(".lif-spectrum-field svg").count(), 3);
  assert.equal(await button("Minus background").getAttribute("aria-pressed"), "true");
  await button("Single area").click();
  if (expanded) await scan.getByText("Area coordinates", { exact: true }).click();
  await scan.getByText("Whole field", { exact: true }).waitFor();
  return receipt;
}
