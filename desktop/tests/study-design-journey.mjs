import assert from "node:assert/strict";
import { selectWorkbenchTool } from "./workbench-qa-helpers.mjs";

const legacyColumns = ["source_id", "study", "sample", "condition", "biological_replicate", "plate", "well"];
const designColumns = ["field", "tissue_section", "biological_unit_id", "biological_unit_type", "treatment",
  "dose", "dose_unit", "time", "time_unit", "technical_replicate_id"];
const csv = rows => rows.map(row => row.map(cell => '"' + String(cell ?? "").replaceAll('"', '""') + '"').join(",")).join("\n") + "\n";

async function sheetEditor(page) {
  await selectWorkbenchTool(page, "Study", "Samples");
  const sheet = page.getByRole("region", {name: "Sample sheet", exact: true});
  await sheet.getByText("Paste CSV", {exact: true}).click();
  return {sheet, editor: sheet.getByLabel("Sample sheet CSV", {exact: true})};
}

export async function previewLegacy(page, state, sourceId) {
  const {sheet, editor} = await sheetEditor(page);
  const sample = state.samples.find(doc => doc.id === sourceId);
  const values = [sourceId, ...legacyColumns.slice(1).map(key => sample.data[key])];
  await editor.fill(csv([legacyColumns, values]));
  await sheet.getByRole("button", {name: "Preview sample sheet", exact: true}).click();
  await sheet.getByRole("button", {name: "Apply to 1 images", exact: true}).waitFor();
}

export async function assignDesign(page, state, sourceId) {
  const {sheet, editor} = await sheetEditor(page);
  const columns = [...legacyColumns, ...designColumns];
  const row = [sourceId, state.project.title, "QA specimen", "control", "Bio 1", "Plate 1", "A01",
    "Field 03", "Section A", "Animal 08", "animal", "vehicle", "0", "µg/mL", "", "", "Tech 2"];
  await editor.fill(csv([columns, row]));
  await sheet.getByRole("button", {name: "Preview sample sheet", exact: true}).click();
  const changes = sheet.getByRole("region", {name: "Sample sheet before and after"});
  for (const text of ["Bio 1", "Tech 2", "0", "µg/mL"]) await changes.getByText(text, {exact: true}).waitFor();
  await sheet.getByRole("button", {name: "Apply to 1 images", exact: true}).click();
  await sheet.getByText("Applied sample metadata for 1 images.", {exact: true}).waitFor();
}

export async function verifyReopenedDesign(page, sourceId) {
  const {sheet, editor} = await sheetEditor(page);
  const field = sheet.locator(`tr[data-source-id="${sourceId}"]`);
  await field.getByText("Study design", { exact: true }).click();
  const design = field.locator("[data-study-design-revision]");
  await design.getByText("Tech 2", { exact: true }).waitFor();
  for (const text of ["Animal 08", "0", "µg/mL"]) {
    assert.equal(await design.getByText(text, { exact: true }).count(), 1);
  }
  await sheet.getByLabel("Template columns").selectOption("design");
  await sheet.getByRole("button", {name: "Use template text"}).click();
  await sheet.getByText(/^Template loaded\./).waitFor();
  const text = await editor.inputValue();
  assert.ok(text.split("\n").some(line => line.startsWith(sourceId + ",") &&
    line.endsWith(",Bio 1,Plate 1,A01,Field 03,Section A,Animal 08,animal,vehicle,0,µg/mL,,,Tech 2")));
  await sheet.getByRole("button", {name: "Preview sample sheet", exact: true}).click();
  const changes = sheet.getByRole("region", {name: "Sample sheet before and after"});
  await changes.waitFor();
  assert.equal(await changes.getByText("Tech 2", {exact: true}).count(), 2);
}
