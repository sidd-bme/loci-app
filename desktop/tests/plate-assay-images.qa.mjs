/** Simulated cross-reference. These BBBC039 images and the reader export
 * are unrelated and do not establish real specimen associations. */
import assert from "node:assert/strict";
import path from "node:path";
import { button } from "./instrument-qa-helpers.mjs";
import { requiredPath, sha256 } from "./research-model-workbench.qa.mjs";
import { selectWorkbenchTool, waitForSnapshot } from "./workbench-qa-helpers.mjs";

const fields = [
  ["IXMtest_A06_s6_w1B9577918-4973-4A87-BA73-A168AA755527.tif", "f9a51ae558e53416980ca152c740ad9dced85eedbd105261841139aada16b77d", "C4"],
  ["IXMtest_A15_s5_w1825174D4-ED30-490C-9635-6196417D6C9D.tif", "79d8d52851dd1fdff52bc8b480e5201415c124f2793c6e3a7c9c9926cf5658fa", "C4"],
  ["IXMtest_A16_s3_w1032BE329-E21B-4E1B-B4B8-58700685EE0C.tif", "31d2264d2dcc27bb2c4aedd06805c10f9cd953e2f0893824fd070f29524e3a2a", "D4"],
];
export async function checkAssayImages({ app, page, data, capture, click, idle }) {
  const files = fields.map(([name]) => path.join(requiredPath("LOCI_QA_BBBC039_TRAINING"), name));
  const hashes = () => Promise.all(files.map(file => sha256(file)));
  const expected = fields.map(([, hash]) => hash);
  assert.deepEqual(await hashes(), expected);
  await app.evaluate(({ dialog }, files) => {
    let accepted = false;
    dialog.showOpenDialog = async (...args) => {
      if (accepted || args.at(-1).title !== "Add microscopy or medical images") throw Error("Unexpected picker");
      accepted = true;
      return { canceled: false, filePaths: files };
    };
  }, files);
  await page.bringToFront();
  if (await page.getByRole("region", { name: "Agent session and approvals" }).isVisible())
    await button(page, "Agent session status").click();
  await button(page, "Add images…").click();
  const state = await waitForSnapshot(page, s => s.sources.length === 3, "three unrelated public fields");
  const ids = expected.map(hash => state.sources.find(s => s.sha256 === hash).id);
  await selectWorkbenchTool(page, "Study", "Samples");
  const sheet = page.getByRole("region", { name: "Sample sheet", exact: true });
  await sheet.getByText("Paste CSV", { exact: true }).click();
  const rows = ["source_id,study,sample,condition,biological_replicate,plate,well",
    ...ids.map((id,i) => [id, '"' + state.project.title.replaceAll('"', '""') + '"',
      "Check 4", "Simulated", "", "01", fields[i][2]].join(","))];
  await sheet.getByLabel("Sample sheet CSV", { exact: true }).fill(rows.join("\n") + "\n");
  await button(sheet, "Preview sample sheet").click();
  await button(sheet, "Apply to 3 images").click();
  await sheet.getByText("Applied sample metadata for 3 images.", { exact: true }).waitFor();
  await data.bringToFront();
  await click("Results");
  for (const [well, indices] of [["C4",[0,1]],["D4",[2]]]) {
    await click("Inspect " + well);
    await data.getByRole("button", { name: /^Find images in study/ }).click();
    await idle();
    const picker = page.getByRole("dialog", { name: new RegExp("Image lookup for " + well) });
    await picker.waitFor();
    const labels = await picker.getByRole("button", { name: /^Show field/ }).evaluateAll(
      nodes => nodes.map(n => n.getAttribute("aria-label")));
    assert.equal(labels.length, indices.length);
    for (const i of indices) assert.ok(labels.some(n => n.includes(ids[i])));
    await capture(page, "lookup-" + well);
    const id = ids[indices.at(-1)];
    await picker.getByRole("button", { name: new RegExp("source " + id) }).press("Enter");
    await picker.waitFor({ state: "detached" });
    await page.locator('[data-viewer-source="' + id + '"][data-prepared="true"]').waitFor();
    await capture(page, "located-" + well);
    await data.bringToFront();
  }
  assert.deepEqual(await hashes(), expected);
  return { simulated: true, C4: ids.slice(0, 2), D4: ids.slice(2), hashes: expected };
}
