/** Pinned, public, cell-free calibration plate. Substitute native dialogs only.
 * Keep source files outside the repository. See BUILDING.md for the exact files. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { close, launch, requiredPath, sha256, waitForSavedStudyCopy } from "./research-model-workbench.qa.mjs";
import { waitForSnapshot } from "./workbench-qa-helpers.mjs";
import { button, fitData, prepareInstrument } from "./instrument-qa-helpers.mjs";
import { sessionConfiguration, sessionEnvironment } from "./agent-sessions.qa.mjs";
import { startSdk } from "./assistant-sdk.mjs";

const raw = "191219_calibration_membrane.csv", parsed = "191219_calibration_membrane_parsed.csv";
const source = requiredPath("LOCI_QA_SPARK");
const hashes = {
  [raw]: "8c512d2b5ad1f4f6bdd7d2d50a0ca4ef55a8d635f7625bff941a57dcb7d0222f",
  [parsed]: "f1907e0dc4956acd0693abe7a837002d93b29c63a707025c6e952d0a455900bb",
  "calibration_plate_layout.csv": "737a53c80b75f03dac3fc6fdae39217eb8b65970399d5b3c4cb42888c56ffdab",
};
const { output, cli, observe, capture, results, executablePath } = await prepareInstrument(source, hashes);
const { python, worker, platform } = sessionConfiguration(process.env);
const dest = name => path.join(output, name);
const study = dest("Calibration.loci-study"), grant = dest("Grant");
const helper = path.resolve(import.meta.dirname, "../../scripts/qa/agent-session-client.py");
results.driver = await sha256(import.meta.filename);
results.sdk = await sha256(helper);
let app, page, data, env;
const item = name => button(data, name);
const well = n => data.locator('button[data-slot="' + n + '"]');
const signal = () => data.getByLabel("Plate signal", { exact: true });
const idle = () => data.locator('.instrument[aria-busy="false"]').waitFor();
const click = async name => { await item(name).click(); await idle(); };
const choose = async n => { await signal().selectOption(String(n)); await idle(); assert.equal(await signal().inputValue(), String(n)); };
const runs = async () => (await cli("list", "--project", study)).runs;

async function start(cold) {
  const profile = dest(cold ? "reopen" : "initial");
  const context = sessionEnvironment(profile, platform);
  env = context.env;
  for (const dir of context.directories) await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  ({ app, page } = await launch(profile, [], { executablePath, env }));
  observe(page);
  await app.evaluate(({ dialog, BrowserWindow, screen }, { study, grant, output, raw, cold }) => {
    const bounds = screen.getPrimaryDisplay().workArea;
    BrowserWindow.getAllWindows()[0].setBounds({ x: bounds.x, y: bounds.y,
      width: Math.min(bounds.width, 1220), height: Math.min(bounds.height, 815) });
    const plan = globalThis.sparkPlan = cold ? [
      ["Open research study", study], ["Assistant access", 1], ["Create private assistant access", grant],
      ["Export plate signal 6", output + "/gain70.zip"], ["Verify exported readings", output + "/gain60.zip"],
    ] : [
      ["Open instrument data", output + "/" + raw], ["Save research study as", study],
      ["Export plate signal 5", output + "/gain60.zip"],
    ];
    function take(args) {
      const options = args.at(-1), next = plan.shift();
      if (!next || next[0] !== options.title) throw new Error("Unexpected file dialog " + options.title);
      if (options.title === "Assistant access" && (options.defaultId !== 0 || options.cancelId !== 0 ||
          !options.message.includes("A1 and A12, signal 5 (Gain 60") || !options.detail.includes("Other signals stay private")))
        throw new Error("Grant does not identify the exact saved signal");
      if (options.title.startsWith("Export") && !options.message.includes(cold ? "Signal 6 only (Gain 70" : "Signal 5 only (Gain 60"))
        throw new Error("Export does not identify the signal");
      return next[1];
    }
    dialog.showOpenDialog = async (...args) => ({ canceled: false, filePaths: [take(args)] });
    dialog.showSaveDialog = async (...args) => ({ canceled: false, filePath: take(args) });
    dialog.showMessageBox = async (...args) => ({ response: take(args) });
  }, { study, grant, output, raw, cold });
  if (cold) {
    await button(page, "Open study").click();
    await page.getByText("A1 and A12", { exact: true }).waitFor();
    await capture(page, "05-study");
  }
  [data] = await Promise.all([app.waitForEvent("window"), button(page, cold ? "Open Data Analysis" : "Open instrument data").click()]);
  observe(data);
  await well(0).waitFor();
  await fitData(app, data, 1180, 804);
  assert.ok(await data.evaluate(() => !!window.lociInstrument && !window.lociResearch));
}

async function finish() {
  assert.deepEqual(await app.evaluate(() => globalThis.sparkPlan), []);
  await close(app);
  app = null;
}

// The three exact, hash-checked fixtures contain no quoted commas in the
// addressed rows. Read the known positions directly without the product reader.
async function verifyMaps() {
  const lines = async file => (await fs.readFile(dest(file), "utf8")).trimEnd().split(/\r?\n/);
  const recorded = await lines(raw);
  const table = (await lines(parsed)).slice(1).map(row => row.replaceAll('"', "").split(","));
  const layout = (await lines("calibration_plate_layout.csv")).slice(1).map(row => row.split(","));
  assert.equal(table.length, 96);
  assert.equal(layout.length, 96);
  const first = [44, 155, 277, 399, 521, 643, 765, 887, 1009, 1131, 1253];
  let zero = 0, overflow = 0;
  for (const [index, line] of first.entries()) {
    await choose(index + 1);
    const labels = await data.locator("[data-slot]").evaluateAll(nodes => nodes.map(n => n.getAttribute("aria-label")));
    assert.equal(labels.length, 96);
    for (let slot = 0; slot < 96; slot++) {
      const [address, token] = recorded[line - 1 + slot].split(",");
      const row = table.find(r => r[5] === address);
      assert.equal(layout.filter(r => r[5] === address).length, 1);
      if (token === "OVER") {
        assert.equal(row[index + 6], "NA");
        overflow++;
      } else {
        assert.ok(token && Number.isFinite(Number(token)));
        assert.equal(Number(token), Number(row[index + 6]));
        if (Number(token) === 0) zero++;
      }
      assert.equal(labels[slot], address + ", " + (token === "OVER" ? "Overflow" : String(Number(token)))
        + (slot === 11 ? ", comparison" : ""));
    }
  }
  assert.deepEqual([zero, overflow], [47, 104]);
  results.maps = { readings: first.length * 96, zero, overflow };
}

async function verifyAccess() {
  results.stage = "grant only signal 5 at A1 and A12";
  const [saved] = await runs();
  const pin = { sha256: saved.sha256, revision: saved.revision, view_sha256: saved.view_sha256 };
  await click("Assistant access…");
  await data.getByText(/Connect with mcp-config.json/).waitFor();
  const policy = path.join(grant, "agent-policy.json");
  const hash = await sha256(policy);
  const client = startSdk(python, helper, worker, policy, "Loci endpoint QA", env.LOCI_MODEL_HOME);
  try {
    assert.equal((await client.read()).event, "transport_ready");
    assert.ok((await client.request({ action: "initialize" })).initialized);
    const catalog = await client.call("catalog");
    assert.equal(catalog.policy.sha256, hash);
    assert.deepEqual(catalog.policy.instrument_view, pin);
    const request = { operation: "instrument_comparison_get", request: pin };
    const read = async () => (await client.call("inspect_action", request)).measurements;
    const result = await read();
    assert.deepEqual(result.series.map(s => [s.well, s.endpoint.line, s.endpoint.value]), [["A1", 521, 36911], ["A12", 532, 7]]);
    assert.equal(result.instrument.signal_number, 5);
    assert.equal(result.instrument.settings.gain, 60);
    assert.equal(result.instrument.settings.integration_us, 40);
    for (const text of ["signals", "groups", "difference", "reference_group", raw, output, "Private label", "54510"])
      assert.ok(!JSON.stringify([result, catalog]).includes(text), "Unexpected measurement or private field");
    const injected = await client.callResponse("inspect_action", { ...request, request: { ...pin, signal: 6 } }, true);
    assert.ok(!injected.structured_content);
    await choose(6);
    await data.getByText("Group 1 has 4 overflows.", { exact: true }).waitFor();
    await data.getByText("Signal range", { exact: true }).waitFor();
    assert.ok(await well(0).locator("b").evaluate(mark => {
      const css = getComputedStyle(mark);
      return css.backgroundColor !== "rgba(0, 0, 0, 0)" && css.backgroundColor !== css.color;
    }), "Keep the group number legible on an overflow");
    assert.ok(await item("Assistant access…").isDisabled());
    assert.equal(await difference().getAttribute("title"), null);
    assert.equal(await difference().textContent(), "—");
    assert.deepEqual(await read(), result);
    await capture(data, "06-overflow");
    await click("Save view");
    await waitForSnapshot(page, s => s?.agent_sessions?.policies.some(p => p.policy_sha256 === hash && p.revoked), "signal change");
    const ended = await client.callResponse("inspect_action", request, true);
    assert.ok(!ended.structured_content);
    results.grant = { pin, hash, readings: result.series.length, signal: 5, revoked: true };
  } finally { await client.close(); }
}

const difference = () => data.locator(".group-result td").first();
async function verifyExport(n, gain) {
  await click("Export plate…");
  await data.getByText(/Exported all wells, group summaries and differences/).waitFor();
  const catalog = await runs();
  assert.equal(catalog.length, 1);
  const saved = catalog[0];
  assert.equal(saved.view.signal, n);
  assert.equal(saved.signals[n - 1].gain, gain);
  const archive = dest("gain" + gain + ".zip"), copy = dest("gain" + gain + "-cli.zip");
  const params = ["--project", study, "--run", saved.sha256, "--revision", String(saved.revision)];
  const check = await cli("verify", ...params, "--input", archive, "--expect-archive", await sha256(archive));
  assert.ok(check.receipt_matched && check.matches_saved_view);
  const replay = await cli("export", ...params, "--output", copy, "--expect-view", saved.view_sha256);
  assert.equal(replay.archive_sha256, check.archive_sha256);
  assert.equal(await sha256(archive), await sha256(copy));
  const selected = await cli("read", ...params);
  assert.equal(selected.plate.settings.gain, gain);
  assert.ok(selected.readings.every(well => !well.endpoint));
  assert.ok(!selected.plate.grid && !selected.plate.limits);
  assert.ok(selected.plate.signals.every(s => !s.current && !s.comparison));
  assert.deepEqual(selected.plate.difference.all, [n === 5 ? 37420.25 : null]);
  results.exports.push(check);
}

try {
  results.exports = [];
  results.stage = "read the original cell-free endpoint plate";
  await start(false);
  await well(11).click({ modifiers: ["Shift"] });
  await idle();
  await data.getByRole("button", { name: /Signal 3, Gain 40.*A1 1830, A12 0/ }).click();
  await idle();
  assert.equal(await signal().inputValue(), "3");
  assert.equal(await well(11).getAttribute("aria-label"), "A12, 0, comparison");
  await capture(data, "01-readouts");
  results.stage = "cross-check every displayed value against the source and parsed table";
  await verifyMaps();
  await choose(6);
  await data.getByText("Line 643, column 2").waitFor();
  await data.getByText("Recorded at 7456 ms in this signal").waitFor();
  assert.equal(await well(0).getAttribute("data-state"), "overflow");
  await click("Table");
  const table = data.getByRole("table", { name: "Plate readings" });
  await table.getByText("7456", { exact: true }).waitFor();
  await choose(5);
  await table.getByText("36911", { exact: true }).waitFor();
  await capture(data, "02-table");
  await click("Source");
  await data.getByText("40 µs", { exact: true }).waitFor();
  await capture(data, "03-settings");
  await click("Plate");
  await click("Well");
  await page.evaluate(() => localStorage.setItem("loci.preferences.v1", JSON.stringify({ theme: "paper", textSize: "large" })));
  await data.waitForFunction(() => document.documentElement.dataset.theme === "paper");
  await fitData(app, data, 885, 698);
  await capture(data, "03-compact");
  await choose(6);
  await capture(data, "03-paper-overflow");
  await choose(5);
  await fitData(app, data, 545, 545);
  await capture(data, "03-narrow");
  await fitData(app, data, 1180, 805);
  results.stage = "compare two four-well sets on one gain";
  await click("Groups");
  for (const [id, first] of [[1, 0], [2, 11]]) {
    await click("Group " + id);
    await well(first).click(); await idle();
    await well(first + 36).click({ modifiers: ["Shift"] }); await idle();
    assert.equal(await data.locator('[data-group="' + id + '"]').count(), 4);
  }
  await data.getByLabel("Group comparison").selectOption("2"); await idle();
  assert.equal(await difference().getAttribute("title"), "37420.25");
  await choose(3);
  assert.equal(await difference().getAttribute("title"), "1893");
  await choose(5);
  await capture(data, "04-comparison");
  await click("Keep in study");
  await waitForSnapshot(page, s => s?.project.counts?.instrument_runs === 1, "calibration study");
  const previous = await page.evaluate(() => window.lociResearch.sessionState());
  await item("Save study as…").click();
  await waitForSavedStudyCopy(page, study, previous);
  await item("Save a copy…").waitFor();
  await verifyExport(5, 60);
  await finish();
  results.stage = "cold reopen and check restricted access";
  await start(true);
  assert.equal(await signal().inputValue(), "5");
  assert.equal(await difference().getAttribute("title"), "37420.25");
  await verifyAccess();
  await verifyExport(6, 70);
  results.stage = "inspect earlier signal and restore without changing study history";
  const original = await runs();
  await click("Reopen export…");
  await data.getByText(/Reproduced the exported view/).waitFor();
  assert.equal(await signal().inputValue(), "5");
  assert.equal(await difference().getAttribute("title"), "37420.25");
  await capture(data, "07-replay");
  await click("Restore saved view");
  assert.equal(await signal().inputValue(), "6");
  assert.equal(await difference().textContent(), "—");
  assert.deepEqual(await runs(), original);
  await finish();
  for (const [name, hash] of Object.entries(hashes)) {
    assert.equal(await sha256(path.join(source, name)), hash);
    assert.equal(await sha256(dest(name)), hash);
  }
  assert.deepEqual(results.errors, []);
  assert.equal(results.remote, 0);
  results.status = results.stage = "passed";
  console.log("SparkControl", results.status, results.maps);
} catch (error) {
  if (data && !data.isClosed()) await capture(data, "failure").catch(() => {});
  if (page && !page.isClosed()) await capture(page, "main-failure").catch(() => {});
  console.error(results.stage, error);
  process.exitCode = 1;
} finally {
  await fs.writeFile(dest("receipt.json"), JSON.stringify(results, null, 2) + "\n");
  if (app) await close(app);
}
