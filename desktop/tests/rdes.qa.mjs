/** Follow original RDML and RDES traces through the real app, a saved study and local SDK. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { close, launch, requiredPath, sha256, waitForSavedStudyCopy } from "./research-model-workbench.qa.mjs";
import { waitForSnapshot } from "./workbench-qa-helpers.mjs";
import { button, fitData, prepareInstrument } from "./instrument-qa-helpers.mjs";
import { sessionConfiguration, sessionEnvironment } from "./agent-sessions.qa.mjs";
import { startSdk } from "./assistant-sdk.mjs";

const amp = "RDES_v1_0_example_amplification.tsv", melt = "RDES_v1_0_example_melting.tsv";
const source = requiredPath("LOCI_QA_RDES");
const paired = process.env.LOCI_QA_RDML === "1";
const rdml = "example_1_3.rdml";
const cycle12 = paired ? "Cycle 12, 561.83, 767.7" : "Cycle 12, 561.83, 693.11";
const temp = paired ? "81.6 °C, 1282.53, 1712.39" : "81.6 °C, 1282.53, 1528.46";
const hashes = {
  ...(paired ? { [rdml]: "1cd9375b23fbf9e7c9ba4c82654ec06ff1d1ebf5af9aaacfde0f3723b2693d74" } : {}),
  [amp]: "9a217e9ae1ba58f062b0d37abe85993080a976de7795e65837fbaa722329f791",
  [melt]: "84043da977b09535fa973becba2648381ff7eedd1b1d2f917981a2ff1ab13ad4",
};
const { output, cli, observe, capture, results, executablePath } = await prepareInstrument(source, hashes);
const { python, worker, platform } = sessionConfiguration(process.env);
const dest = name => path.join(output, name);
const study = dest("Traces.loci-study"), grant = dest("Grant");
const helper = path.resolve(import.meta.dirname, "../../scripts/qa/agent-session-client.py");
results.driver = await sha256(import.meta.filename);
results.sdk = await sha256(helper);
let app, page, data, env;
const item = name => button(data, name);
const plot = () => data.getByRole("slider");
const comparison = () => data.getByLabel("Compare with", { exact: true });
const idle = () => data.locator('.instrument[aria-busy="false"]').waitFor();
const click = async name => { await item(name).click(); await idle(); };
const runs = async () => (await cli("list", "--project", study)).runs;

async function start(cold) {
  const profile = dest(cold ? "reopen" : "initial");
  const context = sessionEnvironment(profile, platform);
  env = context.env;
  for (const dir of context.directories) await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  ({ app, page } = await launch(profile, [], { executablePath, env }));
  observe(page);
  await app.evaluate(({ dialog, BrowserWindow, screen }, { study, grant, output, amp, melt, rdml, paired, cold }) => {
    const bounds = screen.getPrimaryDisplay().workArea;
    BrowserWindow.getAllWindows()[0].setBounds({ x: bounds.x, y: bounds.y,
      width: Math.min(bounds.width, 1220), height: Math.min(bounds.height, 815) });
    const kind = paired ? "rdml" : "rdes";
    const numbers = paired ? "65 and 18" : "65 and 66";
    const plan = globalThis.rdesPlan = cold ? [
      ["Open research study", [study]], ["Assistant access", 1], ["Create private assistant access", grant],
      ["Export " + kind + " melting " + numbers, output + "/melting.zip"],
      ["Verify exported readings", [output + "/amplification.zip"]],
      ["Export " + kind + " amplification 1 and 11", output + "/failed.zip"],
    ] : [
      ...(paired ? [
        ["Open instrument data", [output + "/" + rdml]],
        ["Open instrument data", [output + "/" + rdml, output + "/changed.tsv"]],
      ] : []),
      ["Open instrument data", [output + "/" + (paired ? amp : melt), output + "/" + (paired ? rdml : amp)]],
      ["Save research study as", study],
      ["Export " + kind + " amplification " + numbers, output + "/amplification.zip"],
    ];
    function take(args) {
      const options = args.at(-1), next = plan.shift();
      if (!next || next[0] !== options.title) throw new Error("Unexpected dialog " + options.title);
      if (options.title === "Assistant access" && (options.defaultId !== 0 || options.cancelId !== 0 ||
          !options.message.includes("reactions " + numbers) || !options.message.includes("amplification") ||
          !options.detail.includes(paired ? "RDES calls stay private" : "other traces stay private"))) throw new Error("Incomplete grant scope");
      if (paired && options.title.startsWith("Export") && (!options.message.includes("exclusion markers") ||
          options.message.includes("both files") !== options.title.includes("amplification")))
        throw new Error("Wrong comparison export scope");
      if (options.title.startsWith("Export") && !options.message.includes(options.title.includes("melting") ? "melting" : "amplification"))
        throw new Error("Missing trace on export");
      return next[1];
    }
    dialog.showOpenDialog = async (...args) => ({ canceled: false, filePaths: take(args) });
    dialog.showSaveDialog = async (...args) => ({ canceled: false, filePath: take(args) });
    dialog.showMessageBox = async (...args) => ({ response: take(args) });
  }, { study, grant, output, amp, melt, rdml, paired, cold });
  if (cold) {
    await button(page, "Open study").click();
    await page.getByText(paired ? "Reactions 65 and 18" : "Reactions 65 and 66", { exact: true }).waitFor();
    await capture(page, "05-study");
  }
  [data] = await Promise.all([app.waitForEvent("window"), button(page, cold ? "Open Data Analysis" : "Open instrument data").click()]);
  observe(data);
  await plot().waitFor();
  await fitData(app, data, 1180, 804);
  assert.ok(await data.evaluate(() => !!window.lociInstrument && !window.lociResearch));
}
async function finish() {
  assert.deepEqual(await app.evaluate(() => globalThis.rdesPlan), []);
  await close(app);
  app = null;
}

async function choose(well, index, other) {
  const search = data.getByRole("searchbox");
  await search.fill(well);
  await data.locator('button[data-row="' + index + '"]').click();
  await idle();
  await search.clear();
  await comparison().selectOption(String(other)); await idle();
  assert.equal(await comparison().inputValue(), String(other));
}
async function go(text) {
  await data.locator(".reaction-position input").fill(text);
  await click("Go to recorded point");
}
async function trace(expected) {
  assert.equal(await plot().getAttribute("aria-valuetext"), expected);
  if (paired) {
    assert.equal(await data.locator(".difference-strip").count(), 0);
  } else if (expected === cycle12 || expected === temp) {
    const value = expected === cycle12 ? "−131.28" : "−245.93";
    await data.locator(".selected-difference").getByText(value, { exact: true }).waitFor();
    const cursors = await plot().locator(".trace-cursor").evaluateAll(lines => lines.map(line => line.getAttribute("x1")));
    assert.equal(cursors.length, 2);
    assert.equal(cursors[0], cursors[1]);
  }
}

async function verifyAccess() {
  results.stage = "grant only the selected amplification readings";
  const [saved] = await runs();
  const pin = { sha256: saved.sha256, revision: saved.revision, view_sha256: saved.view_sha256 };
  await click("Assistant access…");
  await data.getByText(/Connect with mcp-config.json/).waitFor();
  const policy = path.join(grant, "agent-policy.json");
  const hash = await sha256(policy);
  const client = startSdk(python, helper, worker, policy, "Loci trace QA", env.LOCI_MODEL_HOME);
  try {
    assert.equal((await client.read()).event, "transport_ready");
    assert.ok((await client.request({ action: "initialize" })).initialized);
    const catalog = await client.call("catalog");
    assert.equal(catalog.policy.sha256, hash);
    assert.deepEqual(catalog.policy.instrument_view, pin);
    const request = { operation: "instrument_comparison_get", request: { ...pin, limit: 100 } };
    const read = async () => (await client.call("inspect_action", request)).measurements;
    const result = await read();
    assert.equal(result.instrument.trace, "amplification");
    if (paired) {
      assert.equal(result.instrument.kind, "rdml");
      assert.equal(result.instrument.source_positions.point_index, "one-based-within-trace");
      assert.deepEqual(result.series.map(s => [s.well, s.reported[0].raw, s.trace.total, s.excluded]),
        [["F5", "24.4", 38, false], ["B6", "21.9", 38, true]]);
      assert.deepEqual(result.series.map(s => s.trace.points[9].raw), ["561.83", "767.7"]);
      assert.deepEqual(result.series.map(s => s.trace.points[9].react_id), [65, 18]);
      assert.ok(result.series.every(s => s.trace.points[9].point_index === 10 && s.trace.points[9].data_index === 1));
      for (const token of ["27.136", "24.397", "rdes", rdml])
        assert.ok(!JSON.stringify(result).includes(token), "Unrequested evidence in grant");
    } else {
      assert.deepEqual(result.series.map(s => [s.well, s.reported[0].raw, s.trace.total]),
        [["F5", "27.136", 38], ["F6", "26.886", 38]]);
      assert.deepEqual(result.series.map(s => s.trace.points[9].raw), ["561.83", "693.11"]);
    }
    assert.equal(result.selection.cursor.raw_x, "12");
    for (const text of ["melting", "81.800", "Exon 3", "SYBRGreen", "gDNA", "A11", amp, output])
      assert.ok(!JSON.stringify([result, catalog]).includes(text), "Unexpected reading, trace or name");
    const injected = await client.callResponse("inspect_action", { ...request, request: { ...pin, trace: "melting" } }, true);
    assert.ok(!injected.structured_content);
    await click("Melting");
    await trace("No selection");
    if (paired) {
      assert.equal(await data.locator(".reaction-calls").getByText("Not reported", { exact: true }).count(), 2);
      assert.equal(await data.getByText("27.136", { exact: true }).count(), 0);
      await data.getByText("Excluded in RDML", { exact: true }).waitFor();
    } else await data.getByText("81.800 °C", { exact: true }).first().waitFor();
    await go("81.8");
    await data.getByRole("alert").filter({ hasText: "No exact match" }).waitFor();
    await trace("No selection");
    await go("81.60");
    await trace(temp);
    assert.ok(await item("Assistant access…").isDisabled());
    assert.deepEqual(await read(), result);
    await capture(data, "06-melting");
    await click("Table");
    const table = data.getByRole("table", { name: "Exact exported measurements" });
    await table.getByText("1282.53", { exact: true }).waitFor();
    await button(data.locator(".trace-table"), "Next rows").click();
    await table.getByText("92.4", { exact: true }).waitFor();
    await go("81.6");
    await table.locator('tr[aria-current="true"]').getByText("1282.53", { exact: true }).waitFor();
    await capture(data, "07-measurements");
    await click("Plot");
    await click("Save view");
    await waitForSnapshot(page, s => s?.agent_sessions?.policies.some(p => p.policy_sha256 === hash && p.revoked), "trace change");
    const ended = await client.callResponse("inspect_action", request, true);
    assert.ok(!ended.structured_content);
    results.grant = { pin, hash, readings: result.series.length, trace: result.instrument.trace, revoked: true };
  } finally { await client.close(); }
}

async function verifyExport(name, role) {
  await click("Export…");
  await data.getByText(/Exported tables, SVG and PNG/).waitFor();
  const [saved] = await runs();
  assert.equal(saved.view.trace, role);
  const archive = dest(name + ".zip"), copy = dest(name + "-cli.zip");
  const params = ["--project", study, "--run", saved.sha256, "--revision", String(saved.revision)];
  const check = await cli("verify", ...params, "--input", archive, "--expect-archive", await sha256(archive));
  assert.ok(check.receipt_matched && check.matches_saved_view);
  const replay = await cli("export", ...params, "--output", copy, "--expect-view", saved.view_sha256);
  assert.equal(replay.archive_sha256, check.archive_sha256);
  assert.equal(await sha256(archive), await sha256(copy));
  const selected = await cli("read", ...params);
  assert.equal(selected.view.trace, role);
  assert.deepEqual(selected.view, saved.view);
  assert.ok(selected.readings.every(r => !Object.hasOwn(r.reaction, "raw_call") && !r.reaction.rdes));
  results.exports.push(check);
}

async function compareRdml() {
  results.stage = "open RDML alone, with a changed companion and with a matching one";
  const details = data.getByRole("complementary", { name: "Reaction details" });
  await details.getByText("23.2", { exact: true }).waitFor();
  await click("Melting");
  await details.getByText("Not reported", { exact: true }).waitFor();
  await capture(data, "00-rdml-only");
  await click("Open data…");
  await data.getByRole("alert").filter({ hasText: /values differ/ }).waitFor();
  await capture(data, "00-refused");
  await click("Open data…");
  await data.getByText("90 matching traces").waitFor();
  await details.getByText("Calculation failed (-1.0)", { exact: true }).waitFor();
  await details.getByText("23.2", { exact: true }).waitFor();
  await capture(data, "01-both");
  await click("Next difference, 90");
  await details.getByText("Reaction 2", { exact: true }).waitFor();
  await click("Next excluded reaction, 9");
  await details.getByText("Excluded in RDML").waitFor();
  await details.getByText("21.9", { exact: true }).waitFor();
  await details.getByText("24.397", { exact: true }).waitFor();
  await capture(data, "02-excluded");
  results.stage = "compare F5 and excluded B6, verifying the source positions";
  await click("Wells");
  const map = data.getByRole("grid", { name: "Recorded wells" });
  assert.equal(await map.locator("button").count(), 90);
  assert.equal(await map.getByRole("gridcell").count(), 96);
  assert.equal(await map.locator("button[data-excluded]").count(), 9);
  await map.locator('[data-address="F5"]').click(); await idle();
  await map.locator('[data-address="B6"]').click({ modifiers: ["Shift"] }); await idle();
  assert.equal(await comparison().inputValue(), "17");
  await capture(data, "03-wells");
  await click("Wells");
  for (const value of ["24.4", "27.136", "21.9", "24.397"])
    await details.getByText(value, { exact: true }).waitFor();
  await go("12");
  await trace(cycle12);
  for (const number of [65, 18])
    await details.getByText("RDML ID " + number + ", target record 1, point 10", { exact: true }).waitFor();
  await capture(data, "03-traces");
  await click("Source");
  await data.getByText("RDML 1.3", { exact: true }).waitFor();
  await details.getByText(rdml, { exact: true }).waitFor();
  await capture(data, "04-source");
  await click("Reaction");
  await fitData(app, data, 950, 710);
  await trace(cycle12);
  assert.ok(await data.locator(".reaction-review").evaluate(e =>
    [...e.children].every(c => c.getBoundingClientRect().right <= e.parentElement.getBoundingClientRect().right + 1)));
  assert.ok(await details.locator(".reaction-calls").evaluate(e =>
    e.getBoundingClientRect().bottom <= e.parentElement.getBoundingClientRect().bottom));
  assert.match(await comparison().locator("option:checked").innerText(), /^B6 \(excluded\)/);
  await capture(data, "04-narrow");
  await fitData(app, data, 1180, 804);
}

async function compareRdes() {
  await data.getByText("Calculation failed (-1.0)", { exact: true }).waitFor();
  await comparison().selectOption("10"); await idle();
  await plot().press("Home");
  await trace("Cycle 3, 668.43, 554.79");
  await capture(data, "01-failed");
  await click("Melting");
  await data.getByText("Not reported", { exact: true }).waitFor();
  await data.getByText("87.800 °C", { exact: true }).waitFor();
  await capture(data, "02-missing");
  results.stage = "inspect the same target at F5 and F6";
  await click("Amplification");
  await click("Wells");
  const map = data.getByRole("grid", { name: "Recorded wells" });
  const well = name => map.locator('[data-address="' + name + '"]');
  assert.equal(await map.locator("button").count(), 90);
  assert.equal(await map.getByRole("gridcell").count(), 96);
  await well("F5").click(); await idle();
  await well("F5").press("ArrowRight");
  assert.ok(await well("F6").evaluate(e => document.activeElement === e));
  await well("F6").click({ modifiers: ["Shift"] }); await idle();
  assert.equal(await comparison().inputValue(), "65");
  await capture(data, "03-wells");
  await click("Wells");
  await data.getByText("27.136", { exact: true }).filter({ visible: true }).first().waitFor();
  await go("12");
  await trace(cycle12);
  for (const line of [66, 67]) await data.getByText("Line " + line + ", column 17", { exact: true }).waitFor();
  await capture(data, "03-traces");
  await click("Source");
  await data.getByText(melt, { exact: true }).waitFor();
  await capture(data, "04-source");
  await click("Reaction");
  await fitData(app, data, 950, 710);
  await trace(cycle12);
  assert.ok(await data.locator(".reaction-reading").evaluate(e =>
    e.getBoundingClientRect().bottom <= e.parentElement.getBoundingClientRect().bottom));
  await capture(data, "04-narrow");
  await fitData(app, data, 1180, 804);
}

try {
  results.exports = [];
  if (paired) {
    const original = await fs.readFile(dest(amp), "utf8");
    const changed = original.replace("561.83", "561.84");
    assert.notEqual(original, changed);
    await fs.writeFile(dest("changed.tsv"), changed, { flag: "wx" });
  }
  results.stage = "read both files and distinguish a failed Cq from a blank Tm";
  await start(false);
  if (paired) await compareRdml(); else await compareRdes();
  results.stage = "link, save, export and verify exact original rows";
  await click("Keep in study");
  await waitForSnapshot(page, s => s?.project.counts?.instrument_runs === 1, "RDES study");
  const previous = await page.evaluate(() => window.lociResearch.sessionState());
  await item("Save study as…").click();
  await waitForSavedStudyCopy(page, study, previous);
  await item("Save a copy…").waitFor();
  await verifyExport("amplification", "amplification");
  await finish();
  results.stage = "cold reopen and check restricted access";
  await start(true);
  await trace(cycle12);
  await verifyAccess();
  await verifyExport("melting", "melting");
  results.stage = "reopen the prior comparison and restore the saved melting trace";
  const original = await runs();
  await click("Reopen export…");
  await data.getByText(/Reproduced the exported view/).waitFor();
  await trace(cycle12);
  await capture(data, "08-replayed");
  await click("Restore saved view");
  await trace(temp);
  assert.deepEqual(await runs(), original);
  await click("Amplification");
  await choose("A1", 0, 10);
  await plot().press("End");
  await trace("Cycle 40, 2592.43, 386.79");
  await click("Save view");
  await verifyExport("failed", "amplification");
  await finish();
  for (const [name, hash] of Object.entries(hashes)) {
    assert.equal(await sha256(path.join(source, name)), hash);
    assert.equal(await sha256(dest(name)), hash);
  }
  assert.deepEqual(results.errors, []);
  assert.equal(results.remote, 0);
  results.status = results.stage = "passed";
  console.log(paired ? "RDML" : "RDES", results.status, results.exports.length);
} catch (error) {
  if (data && !data.isClosed()) await capture(data, "failure").catch(() => {});
  if (page && !page.isClosed()) await capture(page, "main-failure").catch(() => {});
  console.error(results.stage, error);
  process.exitCode = 1;
} finally {
  await fs.writeFile(dest("receipt.json"), JSON.stringify(results, null, 2) + "\n");
  if (app) await close(app);
}
