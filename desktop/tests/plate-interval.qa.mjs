/** Private studies are disposable. Only file dialogs are substituted. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { close, launch, requiredPath, sha256, waitForSavedStudyCopy } from "./research-model-workbench.qa.mjs";
import { waitForSnapshot } from "./workbench-qa-helpers.mjs";
import { button, fitData, prepareInstrument } from "./instrument-qa-helpers.mjs";

const source = requiredPath("LOCI_QA_PLATES");
const hashes = { "kinetic.txt": "b5e3adb257dedf382ac81db0977f9edc63255f4a712c51519a420518b85e171b" };
const { output, cli, observe, capture, results, executablePath } = await prepareInstrument(source, hashes);
const dest = name => path.join(output, name);
const saved = dest("Interval.loci-study");
const archive = dest("interval.zip");
const original = dest("moved.txt");
await fs.rename(dest("kinetic.txt"), original);
let app, page, data;
const item = name => button(data, name);
const idle = () => data.locator('.instrument[aria-busy="false"]').waitFor();
const shot = name => capture(data, name);
const readings = () => data.getByRole("table", { name: "Interval measurements" });
async function start(cold) {
  ({ app, page } = await launch(dest(cold ? "cold" : "initial"), [], { executablePath }));
  observe(page);
  await app.evaluate(({ dialog }, { cold, saved, original, archive }) => {
    const plan = globalThis.intervalPlan = cold
      ? [["Open research study", saved], ["Verify exported readings", archive]]
      : [["Open instrument data", original], ["Export plate and wells", archive], ["Save research study as", saved]];
    function take({ title, message }) {
      const step = plan.shift();
      if (!step || step[0] !== title) throw new Error("Unexpected file dialog " + title);
      if (title === "Export plate and wells" && !message.includes("interval table")) throw new Error("Missing interval scope");
      return step[1];
    }
    dialog.showOpenDialog = async (...args) => ({ canceled: false, filePaths: [take(args.at(-1))] });
    dialog.showSaveDialog = async (...args) => ({ canceled: false, filePath: take(args.at(-1)) });
  }, { cold, saved, original, archive });
  if (cold) {
    await button(page, "Open study").click();
    await page.getByText("A3 and A4", { exact: true }).waitFor();
    await page.getByText("Plate, 96 wells, rounds 2–7", { exact: true }).waitFor();
  }
  [data] = await Promise.all([app.waitForEvent("window", { timeout: 30000 }),
    button(page, cold ? "Open Data Analysis" : "Open instrument data").click()]);
  observe(data);
  await data.getByRole("grid").waitFor();
  await fitData(app, data, 1180, 805);
}
async function finish() {
  assert.deepEqual(await app.evaluate(() => globalThis.intervalPlan), []);
  await close(app);
  app = undefined;
}
async function select(label, i) {
  await data.getByLabel(label, { exact: true }).selectOption(String(i));
  await idle();
}
async function check() {
  await readings().waitFor();
  const cells = await readings().locator("tbody tr").evaluateAll(rs =>
    rs.map(r => Array.from(r.querySelectorAll("td"), t => t.innerText)));
  assert.deepEqual(cells, [["0.135", "0.140"], ["0.568", "0.553"], ["0.433", "0.413"],
    ["0.3509", "0.3493"], ["263.175", "261.975"]]);
  assert.deepEqual(await data.locator(".plate-interval, .plate-interval th, .plate-interval td, .well-evidence > .instrument-segment")
    .evaluateAll(els => els.filter(e => e.scrollWidth > e.clientWidth + 1).map(e => e.tagName)), []);
  assert.ok(await item("All wells").evaluate(el => el.clientHeight < 36), "Keep All wells on one line");
  return cells;
}
try {
  await start(false);
  results.stage = "measure originals and compare all wells";
  await select("Select well", 2);
  await select("Compare wells", 3);
  await item("Interval").click();
  await select("Interval start", 1);
  await select("Interval end", 6);
  results.cells = await check();
  await data.locator("rect.trace-interval").waitFor();
  await shot("01-interval");
  await fitData(app, data, 860, 678);
  await check();
  await shot("02-small");
  await item("All wells").click();
  const table = data.getByRole("table", { name: "All wells in interval" });
  const first = table.locator("tbody tr").first();
  assert.equal(await table.locator("tbody tr").count(), 96);
  await item("Sort by Change").click();
  await button(first, "Inspect H3").waitFor();
  await item("Inspect H3").click();
  await idle();
  await item("Sort by Time mean").click();
  await button(first, "Inspect H2").waitFor();
  await item("Inspect H2").click({ modifiers: ["Shift"] });
  await idle();
  assert.equal(await data.getByLabel("Select well").inputValue(), "86");
  assert.equal(await data.getByLabel("Compare wells").inputValue(), "85");
  results.top = await readings().locator("tbody tr").evaluateAll(rs =>
    rs.map(r => Array.from(r.querySelectorAll("td"), t => t.innerText)));
  assert.deepEqual(results.top.slice(2, 4), [["0.449", "0.448"], ["0.3709", "0.3712"]]);
  await shot("03-top");
  await item("Plate").click();
  await select("Select well", 2);
  await select("Compare wells", 3);
  results.stage = "zoom independently, follow a measurement to its original";
  const trace = data.getByRole("slider", { name: "Elapsed time (s)" });
  const box = await trace.boundingBox();
  await data.mouse.move(box.x + box.width * .66, box.y + 32);
  await data.mouse.down();
  await data.mouse.move(box.x + box.width * .91, box.y + 32, { steps: 9 });
  await data.mouse.up();
  await item("Show all times").waitFor();
  assert.ok(Number(await trace.getAttribute("aria-valuemin")) > 900);
  await check();
  assert.ok(await data.locator(".plate-main").evaluate(el => el.scrollHeight <= el.clientHeight + 1),
    "Keep zoom controls and trace visible together");
  await shot("04-zoom");
  await item("Inspect A3 at 900 s, 0.568").click();
  await data.getByText("Line 55, column 5", { exact: true }).waitFor();
  assert.equal(await trace.getAttribute("aria-valuenow"), "900");
  assert.equal(await item("Show all times").count(), 0);
  await shot("05-source");
  await item("Interval 150–900 s").click();
  await check();
  await fitData(app, data, 1180, 805);
  results.stage = "save and export";
  await item("Keep in study").click();
  await item("Export plate…").click();
  await data.getByText(/Exported all wells and interval results/).waitFor();
  await waitForSnapshot(page, s => s?.project.counts?.instrument_runs === 1, "interval study");
  const prior = await page.evaluate(() => window.lociResearch.sessionState());
  await item("Save study as…").click();
  await waitForSavedStudyCopy(page, saved, prior);
  await item("Save a copy…").waitFor();
  await finish();

  results.stage = "restore saved interval and reproduce archive";
  await start(true);
  await check();
  await item("Clear interval").click();
  await item("Measure full run").waitFor();
  assert.ok(await item("Export plate…").isDisabled());
  await item("Restore saved view").click();
  await check();
  await item("Reopen export…").click();
  await data.getByText(/Reproduced the saved view/).waitFor();
  await check();
  await page.evaluate(() => localStorage.setItem("loci.preferences.v1", JSON.stringify({ theme: "paper", textSize: "large" })));
  await data.waitForFunction(() => document.documentElement.dataset.theme === "paper");
  await fitData(app, data, 900, 710);
  await check();
  await data.getByText("How it’s calculated").click();
  await data.getByText(/Time mean is area divided by duration/).waitFor();
  await shot("06-reopened");
  await finish();

  results.stage = "compare frozen CLI";
  const { runs: [run] } = await cli("list", "--project", saved);
  assert.deepEqual(run.view, { reading: 2, compare: 3, cursor: 6, window: null, interval: [1, 6] });
  const params = ["--project", saved, "--run", run.sha256, "--revision", String(run.revision)];
  results.receipt = await cli("verify", ...params, "--input", archive, "--expect-archive", await sha256(archive));
  assert.ok(results.receipt.receipt_matched && results.receipt.matches_saved_view);
  results.exported = await cli("export", ...params, "--output", dest("interval-cli.zip"), "--expect-view", run.view_sha256);
  assert.equal(results.exported.archive_sha256, results.receipt.archive_sha256);
  results.rows = (await cli("read", ...params, "--interval", "150", "900")).plate.interval;
  assert.deepEqual(results.rows.map(r => [r.well, r.change, r.time_mean]), [["A3", .433, .3509], ["A4", .413, .3493]]);
  assert.equal(await sha256(original), hashes["kinetic.txt"]);
  assert.equal(await sha256(path.join(source, "kinetic.txt")), hashes["kinetic.txt"]);
  assert.equal(results.remote, 0);
  assert.deepEqual(results.errors, []);
  results.status = results.stage = "passed";
  console.log(results.status, results.receipt.archive_sha256);
} catch (error) {
  if (data && !data.isClosed()) await shot("failure").catch(() => {});
  if (page && !page.isClosed()) await capture(page, "main-failure").catch(() => {});
  console.error(results.stage, error);
  process.exitCode = 1;
} finally {
  await fs.writeFile(dest("receipt.json"), JSON.stringify(results, null, 2) + "\n", { flag: "wx" });
  if (app) await close(app);
}
