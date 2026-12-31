/** Exercise one hour of saved-view access with an isolated local MCP client.
 * Only native file choices and confirmation responses are substituted. No model or host.
 * Use the original Allotropy and kelps-vs-urchins examples recorded in BUILDING.md.
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { close, launch, plainFile, requiredPath, sha256, waitForSavedStudyCopy } from "./research-model-workbench.qa.mjs";
import { button, fitData, prepareInstrument } from "./instrument-qa-helpers.mjs";
import { sessionConfiguration, sessionEnvironment } from "./agent-sessions.qa.mjs";
import { waitForSnapshot } from "./workbench-qa-helpers.mjs";
import { startSdk } from "./assistant-sdk.mjs";

const { python, worker, platform } = sessionConfiguration(process.env);
const hashes = {
  "kinetic.txt": "b5e3adb257dedf382ac81db0977f9edc63255f4a712c51519a420518b85e171b",
  "fluorescence.csv": "4ed461b1a2686128dd27716f5f0abc15a5816cdd8b54c791a0b66bb99f91d2e5",
};
const { output, cli, observe, capture, results, executablePath } = await prepareInstrument(requiredPath("LOCI_QA_PLATES"), hashes);
const dest = name => path.join(output, name);
const study = dest("Measurements.loci-study"), copy = dest("Independent copy.loci-study");
for (const [name, identity] of Object.entries({
  "summary.tsv": "81618fa2073a9028cd16f95809b0c69bec2c452666673d7ced84454a9ece6e4c",
  "spectra.tsv": "0c6e9a080b93cc5a9a30929494d5d70a814b0db86b5d696800d7d31c3cc07947",
})) {
  const file = path.join(requiredPath("LOCI_QA_SPECTRA"), name);
  await plainFile(file, name);
  assert.equal(await sha256(file), identity);
  await fs.copyFile(file, dest(name), fs.constants.COPYFILE_EXCL);
  hashes[name] = identity;
}
const helper = path.resolve(import.meta.dirname, "../../scripts/qa/agent-session-client.py");
results.driver = await sha256(import.meta.filename);
results.sdk = await sha256(helper);
results.transport = await sha256(path.join(import.meta.dirname, "assistant-sdk.mjs"));
results.grants = [];
const json = async file => JSON.parse(await fs.readFile(file, "utf8"));
const profile = dest("user");
const { env, directories } = sessionEnvironment(profile, platform);
for (const dir of directories) await fs.mkdir(dir, { recursive: true, mode: 0o700 });
let app, page, data;
const item = name => button(data, name);
const well = n => data.locator('button[data-slot="' + n + '"]');
const idle = () => data.locator('.instrument[aria-busy="false"]').waitFor();
const click = async name => { await item(name).click(); await idle(); };
const waitSession = async test => waitForSnapshot(page, s => s?.agent_sessions && test(s.agent_sessions), results.stage);

async function start() {
  ({ app, page } = await launch(profile, [], { executablePath, env }));
  observe(page);
  await app.evaluate(({ dialog, BrowserWindow, screen }, paths) => {
    const area = screen.getPrimaryDisplay().workArea;
    BrowserWindow.getAllWindows()[0].setBounds({ x: area.x, y: area.y,
      width: Math.min(1230, area.width), height: Math.min(806, area.height) });
    const dialogs = globalThis.accessDialogs = [
      ["Open instrument data", [paths.kinetic]], ["Save research study as", paths.study],
      ["Assistant access", 0, "B3 and A3"], ["Assistant access", 1, "B3 and A3"],
      ["Create private assistant access", paths.time],
      ["Assistant access", 2, "B3 and A3"], ["Create private assistant access", paths.round],
      ["Open instrument data", [paths.fluorescence]], ["Assistant access", 1, "P24 and A1"],
      ["Create private assistant access", paths.endpoint],
      ["Assistant access", 1, "P24 and A1"], ["Create private assistant access", paths.reference],
      ["Open instrument data", [paths.summary, paths.spectra]], ["Assistant access", 1, "readings 1 and 2"],
      ["Create private assistant access", paths.pair], ["Save research study as", paths.copy],
    ];
    function take(args) {
      const options = args.at(-1), next = dialogs.shift();
      if (!next || options.title !== next[0]) throw new Error("Unexpected dialog " + options.title);
      if (next[2] && (options.defaultId !== 0 || options.cancelId !== 0 || options.buttons[0] !== "Keep private" ||
          !options.message.includes(next[2]) || !options.message.includes("one hour") || !options.detail.includes("outside the zoom")))
        throw new Error("Check the selection and default in the access sheet");
      if (next[1] === 2 && (options.buttons[2] !== "Group comparison…" ||
          !options.detail.includes("Group 1 − Group 2 at 150 s (round 2)") ||
          !options.detail.includes("Group 1 includes A3, B3, C3. Kept leaves out C3.") ||
          !options.detail.includes("No other wells, rounds or signals.")))
        throw new Error("The fixed round and omitted values must be shown before consent");
      if (next[2] === "P24 and A1" && !options.detail.includes("Well groups, omissions, summaries and differences stay private"))
        throw new Error("Group disclosure not explained");
      return next[1];
    }
    dialog.showOpenDialog = async (...args) => ({ canceled: false, filePaths: take(args) });
    dialog.showSaveDialog = async (...args) => ({ canceled: false, filePath: take(args) });
    dialog.showMessageBox = async (...args) => ({ response: take(args) });
  }, { kinetic: dest("kinetic.txt"), fluorescence: dest("fluorescence.csv"), summary: dest("summary.tsv"),
    spectra: dest("spectra.tsv"), study, copy, time: dest("Time"), round: dest("Round"), endpoint: dest("Endpoint"), reference: dest("Reference"), pair: dest("Pair") });
  const pending = app.waitForEvent("window", { timeout: 30000 });
  await button(page, "Open instrument data").click();
  data = await pending;
  observe(data);
  await well(0).waitFor();
  await fitData(app, data, 1180, 800);
}

async function saveAs(destination, title) {
  const previous = await page.evaluate(() => window.lociResearch.sessionState());
  await item(title).click();
  await waitForSavedStudyCopy(page, destination, previous);
  await item("Save a copy…").waitFor();
  await idle();
}

async function permissions(name, expected, digest) {
  await data.locator("button.current-study").click();
  await button(page, "Agent session status").click();
  const drawer = page.getByRole("region", { name: "Agent session and approvals" });
  async function expand(details) {
    if (!await details.evaluate(el => el.open)) await details.locator(":scope > summary").click();
  }
  const details = drawer.locator("details.agent-session-disclosure");
  await expand(details);
  const grant = details.getByLabel("Agent policy " + name, { exact: true });
  await grant.getByText(expected, { exact: true }).waitFor();
  assert.ok(await grant.getByRole("combobox", { name: "Agent permission mode" }).isDisabled());
  await expand(grant.locator("details").filter({ hasText: "Granted scope" }));
  await grant.getByText(digest, { exact: true }).scrollIntoViewIfNeeded();
  await capture(page, "permissions-" + name);
  return { drawer, grant };
}

const operation = "instrument_comparison_get";
async function connect(name, leaf, inspect) {
  results.stage = "grant " + name;
  const dir = dest(name), policy = path.join(dir, "agent-policy.json");
  const before = Date.now();
  await click("Assistant access…");
  await data.getByText(/Connect with mcp-config.json/).waitFor();
  await capture(data, "granted-" + name);
  const config = (await json(path.join(dir, "mcp-config.json"))).mcpServers["loci-research"];
  assert.deepEqual(config, { command: worker, args: ["--cli", "mcp", "--policy", policy] });
  const hash = await sha256(policy);
  const doc = await json(policy);
  const { runs } = await cli("list", "--project", study);
  const saved = runs.find(run => Object.values(run.file_labels).includes(leaf));
  const pin = { sha256: saved.sha256, revision: saved.revision, view_sha256: saved.view_sha256 };
  const groups = name === "Round";
  if (groups) pin.scope = "plate-groups";
  assert.equal(doc.schema, groups ? "loci.agent-policy/v13" : "loci.agent-policy/v12");
  assert.equal(doc.delegation.result_scope, groups ? "plate-groups" : "instrument-view");
  assert.deepEqual(doc.instrument_view, pin);
  assert.deepEqual(doc.sources, []);
  assert.equal(doc.export, null);
  const expires = Date.parse(doc.delegation.expires_at);
  assert.ok(expires >= before + 3600000 && expires <= Date.now() + 3600000);
  const client = startSdk(python, helper, worker, policy, "Loci instrument QA", env.LOCI_MODEL_HOME);
  try {
    assert.equal((await client.read()).event, "transport_ready");
    assert.ok((await client.request({ action: "initialize" })).initialized);
    assert.deepEqual((await client.request({ action: "tools" })).tools.sort(), ["catalog", "inspect_action", "validate_action"]);
    const catalog = await client.call("catalog");
    assert.equal(catalog.policy.sha256, hash);
    assert.deepEqual(catalog.policy.instrument_view, pin);
    if (groups) assert.deepEqual(Object.keys(catalog.request_schema.properties).sort(), Object.keys(pin).sort());
    const request = (page = {}) => ({ operation, request: { ...pin, ...page } });
    const denied = async (extra, method = "inspect_action") => {
      const error = await client.callResponse(method, request(extra), true);
      assert.ok(!error.structured_content);
      assert.ok(!JSON.stringify(error).includes(output));
    };
    const valid = await client.call("validate_action", request());
    assert.equal(valid.authorized, true);
    assert.ok(!valid.measurements);
    for (const extra of [{ reading: 3 }, { reference_group: "2" }, { difference: true }, { revision: pin.revision + 1 }, { limit: 101 }, { view_sha256: "d".repeat(64) }])
      await denied(extra);
    const read = async extra => {
      const response = await client.callResponse("inspect_action", request(extra));
      const body = response.structured_content;
      assert.deepEqual(body.instrument_view, pin);
      if (groups) assert.equal(body.measurements.schema, "loci.plate-comparison/v1");
      else assert.deepEqual(Object.keys(body.measurements).sort(), ["instrument", "paging", "reader", "schema", "selection", "series"]);
      const privateFields = groups ? ['"series"', '"points"', '"reported"', '"grid"', '"window"', '"limits"', '"cursor"', '"temperatures"']
        : ['"groups"', '"omit"', '"sample_sd"', '"difference"', '"reference_group"'];
      for (const withheld of privateFields)
        assert.ok(!JSON.stringify([response, catalog]).includes(withheld), "Disclosed " + withheld);
      for (const fingerprint of Object.values(hashes)) assert.ok(!JSON.stringify(body).includes(fingerprint));
      for (const value of [output, leaf, "2020-10-26", "STD10", "SPL2", "Sample 1", "Sample 2", "Sample 3",
        "2022-11-10", "Protocol File Path", "private_files", "file_labels", "timestamp", "well_id"])
        assert.ok(!JSON.stringify([response, catalog]).includes(value), "Disclosed " + value);
      return groups ? body : body.measurements;
    };
    await waitSession(s => s.sessions.some(c => c.policy_sha256 === hash && c.state === "connected_idle"));
    const tested = await inspect({ read, denied, hash, pin, policy });
    if (groups) results.plateComparison = { hash, ...tested };
    else results.grants.push({ name, pin, hash, view: saved.view, ...tested });
  } finally { await client.close(); }
}
function verifyKinetics(first) {
  const { series, instrument, selection } = first;
  assert.equal(first.reader, "gen5-kinetic/1");
  assert.deepEqual(series.map(i => i.well), ["B3", "A3"]);
  assert.equal(instrument.settings.declared_interval_seconds, 30);
  assert.equal(instrument.settings.actual_interval_seconds, 150);
  assert.equal(instrument.settings.actual_reads, 13);
  assert.equal(instrument.settings.declared_reads, 61);
  assert.equal(selection.cursor.x, 150);
  assert.equal(instrument.y_unit, null);
  assert.ok(!("limits" in instrument) && !("grid" in instrument.plate));
  assert.deepEqual(series.map(s => s.trace.points), [
    [{ column: 17, index: 1, line: 50, raw: "0.144", role: "plate", status: "measured", x: 150, y: 0.144 }],
    [{ column: 5, index: 1, line: 50, raw: "0.135", role: "plate", status: "measured", x: 150, y: 0.135 }],
  ]);
  assert.deepEqual(series[0].reported.map(i => i.name), ["Conc/Dil", "Mean V", "Concentration"]);
  return { measurements: fingerprint(first), wells: series.map(s => s.trace.points[0]), warnings: instrument.warnings };
}

function verifyEndpoint(first) {
  const { series, instrument } = first;
  assert.equal(first.reader, "kaleido-endpoint/1");
  assert.deepEqual(series.map(i => i.well), ["P24", "A1"]);
  assert.deepEqual(series.map(i => [i.endpoint.value, i.endpoint.line, i.endpoint.column]),
    [[85178, 26, 25], [18126, 11, 2]]);
  assert.ok(series.every(i => i.trace.total === 0 && !i.trace.points.length));
  assert.equal(instrument.plate.orientation_warning, true);
  assert.deepEqual([instrument.settings.excitation_nm, instrument.settings.emission_nm, instrument.y_unit], [485, 535, null]);
  return { measurements: fingerprint(first), endpoints: series.map(i => i.endpoint), warnings: instrument.warnings };
}

async function verifySpectra(pages) {
  const [page] = pages;
  assert.ok(page.selection.zoom.x[0] > 220 || page.selection.zoom.x[1] < 350);
  assert.equal(page.selection.cursor.x, 260);
  assert.deepEqual(pages.map(p => p.paging.next_offset), [100, 200, null]);
  const lines = (await fs.readFile(dest("spectra.tsv"), "utf8")).split(/\r?\n/);
  const summary = (await fs.readFile(dest("summary.tsv"), "utf16le")).split(/\r?\n/);
  for (const [i, first] of page.series.entries()) {
    assert.equal(first.reading, i + 1);
    assert.equal(first.trace.total, 261);
    const points = pages.flatMap(p => p.series[i].trace.points);
    assert.equal(points.length, 261);
    for (const [index, point] of points.entries()) {
      const row = [15, 292][i] + index;
      const [nm, absorbance] = lines[row - 1].split("\t");
      assert.ok(nm && absorbance);
      assert.deepEqual([point.role, point.index, point.line, point.column, point.x, point.y],
        ["spectra", index, row, 2, Number(nm), Number(absorbance)]);
    }
    assert.equal(points[80].y, [0.052, 0.05][i]);
    for (const result of first.reported.filter(item => item.column !== null)) {
      const source = result.role === "spectra" ? lines : summary;
      const raw = source[result.line - 1].split("\t")[result.column - 1];
      assert.equal(result.raw, raw || null);
    }
    for (const ratio of first.calculated) {
      const denominator = ratio.label.endsWith("280") ? 280 : 230;
      const row = points.find(pt => pt.x === denominator);
      assert.equal(ratio.numerator_line, points[80].line);
      assert.equal(ratio.denominator_line, row.line);
      assert.equal(ratio.value, points[80].y / row.y);
    }
  }
  assert.equal(page.series[0].reported.find(i => i.role === "summary" && i.name === "A260/A280").value, 2.673);
  return { measurements: fingerprint(pages), points: 522, calculated: page.series[0].calculated,
    selection: page.selection, pageSizes: pages.map(p => p.series[0].trace.points.length) };
}

const fingerprint = body => createHash("sha256").update(JSON.stringify(body)).digest("hex");

async function timeSeries({ read, denied, pin, hash }) {
  results.stage = "paused and revoked kinetic comparison";
  const first = await read({ offset: 1, limit: 1 });
  const { drawer, grant } = await permissions("Time", "B3 and A3", pin.view_sha256);
  await button(drawer, "Pause access").click();
  await waitSession(s => s.sessions.some(c => c.policy_sha256 === hash && c.state === "paused"));
  await denied();
  await button(drawer, "Resume access").click();
  await waitSession(s => s.sessions.some(c => c.policy_sha256 === hash && c.state === "connected_idle"));
  assert.deepEqual(await read({ offset: 1, limit: 1 }), first);
  const file = dest("kinetic.txt"), original = await fs.readFile(file);
  const edited = Buffer.from(original);
  const at = edited.indexOf("0.144");
  assert.ok(at >= 0);
  edited.write("0.149", at);
  await fs.writeFile(file, edited);
  try {
    await denied();
    await denied({}, "validate_action");
  } finally { await fs.writeFile(file, original); }
  assert.deepEqual(await read({ offset: 1, limit: 1 }), first);
  await button(grant, "Revoke access").click();
  await waitSession(s => s.policies.some(p => p.policy_sha256 === hash && p.revoked));
  await denied();
  await button(drawer, "Close agent session drawer").click();
  return verifyKinetics(first);
}

async function sharedRound({ read, denied, pin, hash }) {
  results.stage = "verify the group grant at 150 s against the original readings and local CLI";
  for (const change of [{ offset: 0 }, { limit: 1 }, { seconds: 0 }, { scope: null },
    { wells: ["A5"] }, { groups: {} }, { signal: 1 }, { spectrum: true }, { sequence: "AT" }]) {
    await denied(change);
    await denied(change, "validate_action");
  }
  const snapshot = await read();
  assert.deepEqual(snapshot, await cli("comparison", "--project", study, "--run", pin.sha256,
    "--revision", String(pin.revision), "--expect-view", pin.view_sha256));
  const m = snapshot.measurements;
  assert.equal(m.elapsed_s, 150);
  assert.equal(m.round, 2);
  assert.equal(m.sampling_unit, "well");
  assert.equal(m.biological_replicates, null);
  assert.deepEqual(m.evidence, { traces: "withheld", spectrum: "not_linked" });
  const cells = Object.values(m.groups).flatMap(g => g.wells);
  assert.deepEqual(cells.map(c => [c.well, c.raw, c.line, c.column, c.omitted]), [
    ["A3", "0.135", 50, 5, false], ["B3", "0.144", 50, 17, false], ["C3", "0.143", 50, 29, true],
    ["A4", "0.140", 50, 6, false], ["B4", "0.140", 50, 18, false],
  ]);
  assert.deepEqual(m.difference, { all: 1/1500, kept: -0.0005 });
  const { drawer } = await permissions("Round", "Group 1 − Group 2, round 2, 5 wells (1 omitted)", pin.view_sha256);
  await button(drawer, "Close agent session drawer").click();
  await data.bringToFront();
  await click("Show reading for C3");
  await data.getByText("Line 50, column 29", { exact: true }).waitFor();
  await capture(data, "omitted-source");
  await click("Next round");
  assert.ok(await item("Assistant access…").isDisabled());
  assert.deepEqual(await read(), snapshot);
  await click("Save view");
  await waitSession(s => s.policies.some(p => p.policy_sha256 === hash && p.revoked));
  await denied();
  await denied({}, "validate_action");
  return { snapshot, revoked: true };
}

async function groupComparison() {
  results.stage = "compare two groups, including and omitting C3";
  await click("Groups");
  await well(2).click();
  await data.getByLabel("Keep A3").waitFor();
  await well(26).click({ modifiers: ["Shift"] });
  await data.getByLabel("Keep C3").click();
  await idle();
  await click("Group 2");
  await well(3).click();
  await data.getByLabel("Keep A4").waitFor();
  await well(15).click({ modifiers: ["Shift"] });
  await data.getByLabel("Keep B4").waitFor();
  await data.getByLabel("Group comparison").selectOption("2");
  await idle();
  assert.equal(await data.locator(".group-change").textContent(), "Leaving out C3 changes the sign at 150 s.");
  await click("Group 1");
  for (const [well, id] of [["A3", "STD10"], ["B3", "STD10"], ["C3", "SPL7"]])
    assert.equal(await item("Inspect " + well).locator(".group-well-id").textContent(), id);
  const link = item("Show reading for C3");
  assert.ok(await link.evaluate(e => {
    const button = e.getBoundingClientRect(), line = e.parentElement.getBoundingClientRect();
    return button.left > line.left + 20 && button.right < line.right;
  }), "Keep the C3 link in the sentence");
  await click("Save view");
  await connect("Round", "kinetic.txt", sharedRound);
}

async function endpoint({ read, denied, hash }) {
  results.stage = "changing only an omission ends access";
  const first = await read();
  await click("Groups");
  assert.equal(await data.getByLabel("Keep C3").isChecked(), false);
  await data.getByLabel("Keep C3").click();
  await idle();
  assert.equal(await data.getByLabel("Keep C3").isChecked(), true);
  assert.ok(await item("Assistant access…").isDisabled());
  assert.deepEqual(await read(), first);
  await click("Save view");
  await waitSession(s => s.policies.some(p => p.policy_sha256 === hash && p.revoked));
  await denied();
  return verifyEndpoint(first);
}

async function spectra({ read, denied, pin, hash, policy }) {
  results.stage = "zoom, complete traces and copy isolation";
  const pages = [];
  for (const offset of [0, 100, 200]) pages.push(await read({ offset, limit: 100 }));
  const { drawer } = await permissions("Pair", "Readings 1 and 2", pin.view_sha256);
  await button(drawer, "Close agent session drawer").click();
  await data.bringToFront();
  await saveAs(copy, "Save a copy…");
  await waitSession(s => s.policies.some(p => p.policy_sha256 === hash && p.revoked) && s.connected_count === 0);
  assert.equal(await sha256(policy), hash);
  assert.deepEqual(await read({ offset: 0, limit: 100 }), pages[0]);
  await denied({ offset: -1 });
  return verifySpectra(pages);
}

async function reopenAndRevoke() {
  results.stage = "reopen original and end final grant";
  const finalGrant = results.grants.at(-1);
  await close(app);
  app = undefined;
  ({ app, page } = await launch(dest("fresh"), [], { executablePath }));
  observe(page);
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async (...args) => {
      if (args.at(-1).title !== "Open research study") throw new Error("Unexpected choice");
      return { canceled: false, filePaths: [path] };
    };
  }, study);
  await button(page, "Open study").click();
  await button(page, "Agent session status").click();
  const drawer = page.getByRole("region", { name: "Agent session and approvals" });
  const details = drawer.locator("details.agent-session-disclosure");
  if (!await details.evaluate(el => el.open)) await details.locator(":scope > summary").click();
  const grant = details.getByLabel("Agent policy Pair", { exact: true });
  await grant.getByText("Readings 1 and 2", { exact: true }).waitFor();
  await button(grant, "Revoke access").click();
  await waitSession(s => s.policies.some(p => p.policy_sha256 === finalGrant.hash && p.revoked));
  await assert.rejects(fs.access(dest("Pair/agent-policy.json")), { code: "ENOENT" });
  await button(drawer, "Close agent session drawer").click();
  await page.locator(".agent-session-pill").filter({ hasText: /no active agent|disconnected/i }).waitFor();

  results.stage = "discover terminal access from the idle study";
  const request = { preset: "instrument-view-only", client: "other", instrument_view: finalGrant.pin,
    expires_at: new Date(Date.now() + 600_000).toISOString(),
    limits: { cpu_seconds: 60, memory_bytes: 4_294_967_296, concurrency: 1 } };
  const external = dest("Terminal");
  const created = await promisify(execFile)(worker, ["--loci", "--json", "agent-access", "--project", study,
    "--request", JSON.stringify(request), "--destination", external], { timeout: 60000 });
  const receipt = JSON.parse(created.stdout);
  assert.deepEqual(receipt.instrument_view, finalGrant.pin);
  assert.equal(receipt.policy_sha256, await sha256(path.join(external, "agent-policy.json")));
  await button(page, "Agent session status").click();
  if (!await details.evaluate(el => el.open)) await details.locator(":scope > summary").click();
  const visible = details.getByLabel("Agent policy Terminal", { exact: true });
  await visible.getByText("Readings 1 and 2", { exact: true }).waitFor();
  await button(visible, "Revoke access").click();
  await waitSession(s => s.policies.some(p => p.policy_sha256 === receipt.policy_sha256 && p.revoked));
  await assert.rejects(fs.access(path.join(external, "agent-policy.json")), { code: "ENOENT" });
  results.cli = receipt.policy_sha256;
}

try {
  await start();
  results.stage = "select two wells at 150 seconds";
  await well(14).click();
  await click("Compare A3 (same ID)");
  await click("Next round");
  assert.deepEqual(await data.locator(".well-values strong").allTextContents(), ["0.144", "0.135"]);
  await click("Keep in study");
  assert.equal(await item("Assistant access…").count(), 0);
  await saveAs(study, "Save study as…");
  await fitData(app, data, 588, 574);
  await item("Assistant access…").waitFor();
  await capture(data, "compact");
  await fitData(app, data, 1180, 800);
  await click("Assistant access…");
  await assert.rejects(fs.access(dest("Time")), { code: "ENOENT" });
  await waitSession(s => !s.policies.length);
  await connect("Time", "kinetic.txt", timeSeries);
  await data.bringToFront();
  await groupComparison();
  await click("Open data…");
  await well(383).click();
  await idle();
  await well(0).click({ modifiers: ["Shift"] });
  await idle();
  await data.getByText("Line 26, column 25", { exact: true }).waitFor();
  await click("Groups");
  await well(2).click();
  await data.getByLabel("Keep A3").waitFor();
  await well(50).click({ modifiers: ["Shift"] });
  await data.getByLabel("Keep C3").click();
  await idle();
  assert.equal(await data.getByLabel("Keep C3").isChecked(), false);
  await click("Group 2");
  await well(3).click();
  await data.getByLabel("Keep A4").waitFor();
  await data.getByLabel("Group comparison").selectOption("2");
  await idle();
  await click("Group 1");
  await click("Well");
  await click("Keep in study");
  await connect("Endpoint", "fluorescence.csv", endpoint);
  await connect("Reference", "fluorescence.csv", async ({ read, denied, hash }) => {
    results.stage = "changing only subtraction direction ends access";
    const before = await read();
    const direction = data.getByLabel("Group comparison");
    assert.equal(await direction.inputValue(), "2");
    await direction.selectOption("1");
    await idle();
    assert.ok(await item("Assistant access…").isDisabled());
    assert.deepEqual(await read(), before);
    await click("Save view");
    await waitSession(s => s.policies.some(p => p.policy_sha256 === hash && p.revoked));
    await denied();
    const updated = (await cli("list", "--project", study)).runs.find(r => r.file_labels.plate === "fluorescence.csv");
    assert.equal(updated.view.reference_group, "1");
    return verifyEndpoint(before);
  });
  await click("Open data…");
  await click("260 nm");
  await data.getByLabel("Compare with").selectOption("1");
  await data.locator(".trace-compared").filter({ hasText: "Sample 2 0.05 (line 372)" }).waitFor();
  await click("Zoom in");
  await click("Keep in study");
  await connect("Pair", "summary.tsv", spectra);
  assert.equal(await app.evaluate(() => globalThis.accessDialogs.length), 0);
  await reopenAndRevoke();
  for (const [leaf, hash] of Object.entries(hashes)) assert.equal(await sha256(dest(leaf)), hash);
  assert.equal(results.remote, 0);
  assert.deepEqual(results.errors, []);
  results.status = results.stage = "passed";
} catch (error) {
  results.status = "failed";
  if (app) await capture(page, "failure").catch(() => {});
  if (data && !data.isClosed()) await capture(data, "failure-run").catch(() => {});
  throw error;
} finally {
  if (app) await close(app);
  await fs.writeFile(dest("receipt.json"), JSON.stringify(results, null, 2) + "\n", { flag: "wx" });
  console.log(results.status, results.stage, results.grants.map(({ name }) => name));
}
