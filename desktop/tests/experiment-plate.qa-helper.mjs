import assert from "node:assert/strict";
import { selectStudySection } from "./workbench-qa-helpers.mjs";

/** Two microscope fields with a QA-declared plate and their original well names. */
export async function checkPlateMap(page, fields, study, plate) {
  await selectStudySection(page, "Samples");
  const samples = page.getByRole("region", { name: "Sources & samples", exact: true });
  const map = samples.locator("details.study-plate-map");
  await map.locator("summary").click();
  await map.getByRole("combobox", { name: "Study and plate" }).selectOption({ label: study + " · " + plate });
  const table = samples.getByRole("table", { name: "Visible sources and declared sample metadata" });
  const observations = [];
  for (const field of fields) {
    const address = field.well.replace(/^([A-Z]+)0/u, "$1");
    const button = map.getByRole("button", { name: "Well " + address + ", 1 image", exact: true });
    await button.focus();
    await button.press("Enter");
    const row = table.locator('tr[data-source-id="' + field.source_id + '"]');
    await row.waitFor({ state: "visible" });
    assert.equal(await table.locator("tbody > tr").count(), 1);
    assert.equal(await row.getAttribute("data-source-sha256"), field.source_sha256);
    assert.equal(await button.getAttribute("aria-pressed"), "true");
    const details = row.locator("details").filter({has: page.getByText("Source & metadata details", {exact: true})});
    await details.getByText("Source & metadata details", {exact: true}).click();
    await details.getByText(field.well, { exact: true }).waitFor();
    await details.getByText(plate, { exact: true }).waitFor();
    observations.push({ source_id: field.source_id, source_sha256: field.source_sha256, declared_well: field.well, address });
  }
  await map.getByRole("button", { name: "Clear map filter" }).click();
  assert.equal(await table.locator("tbody > tr").count(), fields.length);
  await map.locator("summary").click();
  await selectStudySection(page, "Cells");
  return { study, engineering_plate: plate, observations };
}
