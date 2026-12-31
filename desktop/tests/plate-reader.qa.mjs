/** Pinned public instrument examples. Substitute native file choices only.
 * Compare a Gen5 round and both Kaleido layouts, then require byte-identical
 * replay from the packaged CLI. Use a fresh folder outside the checkout.
 */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { close, launch, requiredPath, sha256, waitForSavedStudyCopy } from "./research-model-workbench.qa.mjs";
import { waitForSnapshot } from "./workbench-qa-helpers.mjs";
import { button, fitData, prepareInstrument } from "./instrument-qa-helpers.mjs";

const source = requiredPath("LOCI_QA_PLATES");
const hashes = {
  "kinetic.txt": "b5e3adb257dedf382ac81db0977f9edc63255f4a712c51519a420518b85e171b",
  "absorbance.csv": "5ccb543b44f6d3d702843ea81132d6289121124b984191cba1dc57d4e85691ee",
  "fluorescence.csv": "4ed461b1a2686128dd27716f5f0abc15a5816cdd8b54c791a0b66bb99f91d2e5",
};
const { build, output, cli, observe, capture, results, executablePath } = await prepareInstrument(source, hashes);
const dest = name => path.join(output, name);
const saved = dest("Signals.loci-study");
let app, page, data;
const item = name => button(data, name);
const well = index => data.locator('button[data-slot="' + index + '"]');
const resize = (width, height) => fitData(app, data, width, height);
const split = height => process.env.LOCI_QA_SECONDARY_DISPLAY ? resize(683, 820) : resize(545, height);
const shot = name => capture(data, name);
const idle = () => data.locator('.instrument[aria-busy="false"]').waitFor();
const expected = [
  ["kinetic", 14, 2, 1, "0.144"],
  ["absorbance", 95, null, null, "0.043160960819347817"],
  ["fluorescence", 383, 0, null, "85178"],
];

async function start(cold) {
  ({ app, page } = await launch(dest(typeof cold === "string" ? cold : cold ? "cold" : "initial"), [], { executablePath }));
  observe(page);
  await app.evaluate(({ dialog, BrowserWindow, screen }, { output, cold, saved }) => {
    const area = screen.getDisplayMatching(BrowserWindow.getAllWindows()[0].getBounds()).workArea;
    BrowserWindow.getAllWindows()[0].setBounds({ x: area.x, y: area.y,
      width: Math.min(1240, area.width), height: Math.min(802, area.height) });
    const plan = globalThis.platePlan = cold === "groups" || cold === "differences" || cold === "switch" ? [["Open research study", saved]]
      : cold === "restore" ? [["Open research study", saved], ["Verify exported readings", "kinetic-groups.zip"]]
      : cold === "replay" ? [["Open research study", saved], ["Verify exported readings","kinetic.zip"],
        ["Verify exported readings","kinetic-groups.zip"]] : cold ? [
      ["Open research study", saved], ["Relink the original exports", "wrong.txt"],
      ["Relink the original exports", "moved.txt"], ["Verify exported readings", "kinetic.zip"],
      ["Open instrument data", "absorbance.csv"], ["Open instrument data", "fluorescence.csv"],
    ] : [["Open instrument data", "kinetic.txt"]];
    const saves = globalThis.plateSaves = cold === "groups" ? ["kinetic-groups","absorbance-groups","fluorescence-groups"]
      : cold === "differences" ? ["kinetic-difference","absorbance-difference","fluorescence-difference"]
      : cold === "replay" || cold === "restore" || cold === "switch" ? [] : cold ? ["absorbance", "fluorescence"] : ["kinetic"];
    let copied = false;
    dialog.showOpenDialog = async (...args) => {
      const { title } = args.at(-1);
      const step = plan.shift();
      if (!step || step[0] !== title) throw new Error("Unexpected file dialog " + title);
      return { canceled: false, filePaths: [step[1] === saved ? saved : output + "/" + step[1]] };
    };
    dialog.showSaveDialog = async (...args) => {
      const { title, message } = args.at(-1);
      if (title === "Export plate and wells" && saves.length && message.includes("All wells"))
        return { canceled: false, filePath: output + "/" + saves.shift() + ".zip" };
      if (cold || copied || title !== "Save research study as") throw new Error("Unexpected save " + title);
      copied = true;
      return { canceled: false, filePath: saved };
    };
  }, { output, saved, cold });
  if (cold) {
    await button(page, "Open study").click();
    await page.getByText("B3 and A3", { exact: true }).waitFor();
    if (cold === "replay") {
      await button(page, "Open moved.txt").getByText("Plate, 96 wells, 2 groups", { exact: true }).waitFor();
      await capture(page, "20-study-groups");
    }
  }
  [data] = await Promise.all([
    app.waitForEvent("window", { timeout: 30000 }),
    button(page, typeof cold === "string" ? "Open moved.txt" : cold ? "Open Data Analysis" : "Open instrument data").click(),
  ]);
  observe(data);
  await data.getByRole("main", { name: "Data Analysis" }).waitFor();
  assert.ok(await data.evaluate(() => !!window.lociInstrument && !window.lociResearch));
}

async function finish() {
  assert.deepEqual(await app.evaluate(() => [...globalThis.platePlan, ...globalThis.plateSaves]), []);
  await close(app);
  app = undefined;
}
async function savePlate(name) {
  await item("Keep in study").click();
  await item("Export plate…").click();
  await data.getByText(/Exported all wells/).waitFor();
  const archive = await fs.readFile(dest(name + ".zip"));
  assert.ok(archive.includes("plate.svg") && archive.includes("measurements.csv"));
  for (const value of [output, "STD10", "SPL2", "2020-10-26", "2022-11-10", "Protocol File Path", "moved.txt"])
    assert.ok(!archive.includes(value), "Private label in ZIP");
  assert.equal(archive.includes("figure.svg"), name === "kinetic");
  assert.equal(archive.includes("figure.png"), name === "kinetic");
}

async function checkGroupLayout() {
  const cells = data.locator(".group-stats tbody td");
  assert.equal(await cells.count(), 6);
  assert.ok(await cells.evaluateAll(items => items.every(cell => {
    const range = document.createRange();
    range.selectNodeContents(cell);
    const side = cell.closest(".evidence-body").getBoundingClientRect();
    const text = range.getBoundingClientRect();
    return range.getClientRects().length === 1 && text.left >= side.left && text.right <= side.right;
  })), "Keep summary values on one line in the inspector");
  assert.ok(await data.locator(".group-switch button,.group-stats th").evaluateAll(items => items.every(el => {
    const side = el.closest(".evidence-body").getBoundingClientRect();
    const box = el.getBoundingClientRect();
    return box.left >= side.left && box.right <= side.right && el.scrollWidth <= el.clientWidth + 1;
  })), "Group counts and headers must fit");
}

async function switchFromMissingRun(runs) {
  results.stage = "switch runs while the first original is missing";
  const pending = dest("outside-study.txt");
  // Both names are inside this disposable copy. Never move the supplied fixture.
  await fs.rename(dest("moved.txt"), pending);
  try {
    await start("switch");
    await item("Relink files…").waitFor();
    await resize(683, 820);
    await idle();
    const picker = data.getByLabel("Study run");
    await picker.waitFor();
    const first = runs.find(r => r.file_labels.plate === "moved.txt");
    const alternate = runs.find(r => r.file_labels.plate === "fluorescence.csv");
    assert.equal(await picker.inputValue(), first.sha256);
    assert.equal(await data.getByRole("grid").count(), 0);
    await shot("14-split-missing-run");
    await picker.selectOption(alternate.sha256);
    await data.getByRole("grid", { name: "384-well plate" }).waitFor();
    await idle();
    assert.equal(await picker.inputValue(), alternate.sha256);
    assert.equal(await item("Relink files…").count(), 0);
    await shot("14-split-saved-run");
    results.split = { missing: first.sha256, selected: alternate.sha256 };
    await finish();
  } finally {
    await fs.rename(pending, dest("moved.txt"));
  }
}

async function compareGroups(runs) {
  results.stage = "build groups on the original saved plates";
  await start("groups");
  await resize(1180, 805);
  results.groups = [];
  for (const [name] of expected) {
    const columns = name === "fluorescence" ? 24 : 12;
    const run = runs.find(r => r.file_labels.plate === (name === "kinetic" ? "moved.txt" : name + ".csv"));
    await data.getByLabel("Study run").selectOption(run.sha256);
    await idle();
    await item("Groups").click();
    await well(2).click();
    await data.getByLabel("Keep A3").waitFor();
    await well(columns * 2 + 2).click({ modifiers: ["Shift"] });
    await data.getByLabel("Keep B3").waitFor();
    const keep = data.getByLabel("Keep C3");
    assert.equal(await keep.isChecked(), true);
    await keep.click();
    await idle();
    assert.equal(await keep.isChecked(), false);
    assert.equal(await well(columns * 2 + 2).getAttribute("data-omitted"), "true");
    assert.equal(await item("Export plate…").isEnabled(), false);
    const stats = data.getByRole("table", { name: "Group 1 statistics" });
    const readings = await stats.locator("tbody tr").evaluateAll(rows => rows.map(row =>
      [...row.cells].map(cell => cell.title || cell.textContent)));
    assert.deepEqual(readings.map(row => row.slice(0,2)), [["All", "3"], ["Kept", "2"]]);
    if (name === "kinetic") {
      assert.ok(Math.abs(Number(readings[1][2]) - .1395) < 1e-12);
      await item("Next round").click();
      assert.notEqual(await stats.locator("tbody tr:last-child td:nth-of-type(2)").getAttribute("title"), readings[1][2]);
      await item("Previous round").click();
      await item("Inspect B3").click();
      await data.getByText("Line 50, column 17", { exact: true }).waitFor();
      await item("Groups").click();
      await resize(905, 698);
      await checkGroupLayout();
      await shot("15-group-small");
      await resize(1180, 805);
    }
    await shot("16-group-" + name);
    results.stage = "compare both groups on " + name;
    await item("Group 2").click();
    assert.equal(await item("Group 1").textContent(), "Group 1 (2/3)");
    await well(3).click();
    await data.getByLabel("Keep A4").waitFor();
    await well(3).press("ArrowDown");
    await well(columns + 3).evaluate(e => { if (document.activeElement !== e) throw new Error("Well focus lost"); });
    await well(columns + 3).press("Enter");
    await data.getByLabel("Keep B4").waitFor();
    await idle();
    assert.equal(await data.locator('[data-group="1"]').count(), 3);
    assert.equal(await data.locator('[data-group="2"]').count(), 2);
    await item("Group 1").click();
    await item("Save view").click();
    await data.getByText("View saved", { exact: true }).first().waitFor();
    await item("Export plate…").click();
    await data.getByText(/Exported all wells and group summaries/).waitFor();
    await shot("17-groups-" + name);
    if (name === "fluorescence") {
      await page.evaluate(() => localStorage.setItem("loci.preferences.v1", JSON.stringify({theme: "paper", textSize: "large"})));
      await data.waitForFunction(() => document.documentElement.dataset.theme === "paper");
      await resize(885, 698);
      await checkGroupLayout();
      await shot("18-groups-paper");
      await split(550);
      await checkGroupLayout();
      await shot("19-groups-small");
      await resize(1180, 805);
    }
    results.groups.push({ name, readings });
  }
  await finish();
  results.stage = "reopen grouped view and compare prior export without overwriting";
  await start("replay");
  await resize(1180,805);
  const first = results.verified[0].run;
  await data.getByLabel("Study run").selectOption(first);
  await idle();
  await data.getByLabel("Keep C3").waitFor();
  assert.equal(await data.getByLabel("Keep C3").isChecked(), false);
  assert.equal(await data.locator('[data-group="2"]').count(), 2);
  await item("Reopen export…").click();
  await data.getByText(/Reproduced the exported view/).waitFor();
  assert.ok(await item("Export plate…").isDisabled());
  assert.equal(await data.getByLabel("Keep C3").count(), 0);
  assert.equal(await item("Well").getAttribute("aria-pressed"), "true");
  await item("Restore saved view").click();
  await idle();
  await data.getByLabel("Keep C3").waitFor();
  assert.equal(await data.getByLabel("Keep C3").isChecked(), false);
  await item("Reopen export…").click();
  await data.getByText(/Reproduced the saved view/).waitFor();
  assert.equal(await item("Groups").getAttribute("aria-pressed"), "true");
  assert.equal(await data.getByLabel("Keep C3").isChecked(), false);
  await shot("20-group-replay");
  await finish();

  results.stage = "frozen CLI replay of group summaries";
  const fresh = await cli("list", "--project", saved);
  for (const group of results.groups) {
    const previous = results.verified.find(x => x.name === group.name);
    const current = fresh.runs.find(x => x.sha256 === previous.run);
    assert.equal(current.revision, previous.revision + 1);
    const archive = dest(group.name + "-groups.zip");
    const params = ["--project", saved, "--run", current.sha256, "--revision", String(current.revision)];
    group.receipt = await cli("verify", ...params, "--input", archive, "--expect-archive", await sha256(archive));
    assert.ok(group.receipt.receipt_matched && group.receipt.matches_saved_view);
    const replay = dest(group.name + "-groups-cli.zip");
    group.exported = await cli("export", ...params, "--output", replay, "--expect-view", current.view_sha256);
    assert.equal(group.receipt.archive_sha256, group.exported.archive_sha256);
    assert.equal(await sha256(archive), await sha256(replay));
    const args = group.name === "kinetic" ? ["--seconds","150"] : [];
    const stats = (await cli("read", ...params, ...args)).plate.groups["1"];
    for (const [i,scope] of ["all","kept"].entries()) {
      assert.equal(stats[scope].length, 1);
      assert.equal(stats[scope][0].mean, Number(group.readings[i][2]));
      assert.equal(stats[scope][0].sample_sd, Number(group.readings[i][3]));
    }
  }
}

async function compareMeans() {
  results.stage = "compare both groups with and without omissions";
  await start("differences");
  await resize(1180, 805);
  const comparison = () => data.getByLabel("Group comparison");
  const table = () => data.getByRole("table", { name: "Difference between group means" });
  const differences = async () => table().locator("tbody tr:last-child td")
    .evaluateAll(cells => cells.map(cell => Number(cell.title)));
  results.differences = [];
  for (const {name, run} of results.verified) {
    await data.getByLabel("Study run").selectOption(run);
    await idle();
    assert.equal(await comparison().inputValue(), "");
    await comparison().selectOption("2");
    await idle();
    await table().waitFor();
    const values = await differences();
    assert.equal(values.length, 2);
    assert.equal(await data.locator(".group-change").count(), name === "absorbance" ? 0 : 1);
    assert.ok(await item("Export plate…").isDisabled());
    if (name === "kinetic") {
      assert.deepEqual(values, [1/1500, -0.0005]);
      await item("Next round").click();
      assert.notDeepEqual(await differences(), values);
      await item("Previous round").click();
      await resize(905, 690);
      await checkGroupLayout();
      await shot("21-difference-small");
      const plot = data.getByRole("slider", { name: "Elapsed time (s)" });
      assert.equal(await plot.getAttribute("aria-valuetext"), "150 s, All " + values[0] + ", Kept " + values[1]);
      await page.evaluate(() => localStorage.setItem("loci.preferences.v1", JSON.stringify({theme: "paper", textSize: "large"})));
      await data.waitForFunction(() => document.documentElement.dataset.theme === "paper");
      await resize(885, 698);
      await checkGroupLayout();
      assert.ok(await comparison().evaluate(select => {
        const canvas = document.createElement("canvas").getContext("2d");
        canvas.font = getComputedStyle(select).font;
        return select.clientWidth >= canvas.measureText(select.selectedOptions[0].textContent).width + 32;
      }), "The subtraction order must fit");
      const cursor = await plot.locator(".trace-cursor").evaluate(line => {
        const mark = line.getBoundingClientRect(), box = line.ownerSVGElement.getBoundingClientRect();
        return { x: mark.left - box.left, y: mark.top - box.top + mark.height / 2 };
      });
      await plot.hover({ position: { x: 64, y: cursor.y } });
      await data.locator(".trace-tip").getByText("Kept 0.001", { exact: true }).waitFor();
      assert.equal(await plot.getAttribute("aria-valuetext"), "150 s, All " + values[0] + ", Kept " + values[1]);
      await plot.hover({ position: cursor });
      await data.locator(".trace-tip").getByText("Kept " + values[1], { exact: true }).waitFor();
      await shot("21-difference-paper");
      await resize(1180, 805);
    }
    if (name === "fluorescence") assert.deepEqual(values, [2983/3, -885.5]);
    await comparison().selectOption("1");
    await idle();
    assert.deepEqual(await differences(), values.map(v => -v));
    await comparison().selectOption("2");
    await idle();
    await item("Save view").click();
    await idle();
    await item("Export plate…").click();
    await data.getByText(/Exported all wells, group summaries and differences/).waitFor();
    await checkGroupLayout();
    await shot("22-difference-" + name);
    results.differences.push({ name, run, values });
  }
  await finish();

  results.stage = "restore the difference after inspecting a previous group archive";
  await start("restore");
  await table().waitFor();
  assert.equal(await comparison().inputValue(), "2");
  assert.deepEqual(await differences(), [1/1500, -0.0005]);
  await item("Reopen export…").click();
  await data.getByText(/Reproduced the exported view/).waitFor();
  assert.equal(await comparison().inputValue(), "");
  await item("Restore saved view").click();
  await idle();
  await table().waitFor();
  assert.equal(await comparison().inputValue(), "2");
  await shot("23-difference-reopened");
  await finish();

  results.stage = "reproduce differences and check existing views from the CLI";
  const fresh = await cli("list", "--project", saved);
  for (const entry of results.differences) {
    const { name, run, values } = entry;
    const current = fresh.runs.find(x => x.sha256 === run);
    const original = results.groups.find(x => x.name === name).exported;
    assert.equal(current.revision, original.revision + 1);
    assert.deepEqual(current.view, { ...original.view, reference_group: "2" });
    const params = ["--project", saved, "--run", run, "--revision", String(current.revision)];
    const args = name === "kinetic" ? ["--seconds", "150"] : [];
    const { difference } = (await cli("read", ...params, ...args)).plate;
    assert.deepEqual(difference, { all: [values[0]], kept: [values[1]] });
    const snapshot = await cli("comparison", ...params, "--expect-view", current.view_sha256);
    assert.deepEqual(snapshot.instrument_view, {
      scope: "plate-groups", sha256: run, revision: current.revision, view_sha256: current.view_sha256,
    });
    assert.deepEqual(snapshot.measurements.difference, { all: values[0], kept: values[1] });
    await fs.writeFile(dest(name + "-snapshot.json"), JSON.stringify(snapshot, null, 2) + "\n", { flag: "wx" });
    const archive = dest(name + "-difference.zip");
    entry.receipt = await cli("verify", ...params, "--input", archive, "--expect-archive", await sha256(archive));
    assert.ok(entry.receipt.receipt_matched && entry.receipt.matches_saved_view);
    const replay = dest(name + "-difference-cli.zip");
    entry.exported = await cli("export", ...params, "--output", replay, "--expect-view", current.view_sha256);
    assert.equal(entry.receipt.archive_sha256, entry.exported.archive_sha256);
    assert.equal(await sha256(archive), await sha256(replay));
    const prior = await cli("verify", ...params, "--input", dest(name + "-groups.zip"), "--expect-archive", original.archive_sha256);
    assert.ok(prior.receipt_matched && !prior.matches_saved_view);
    if (name === "kinetic") {
      await assert.rejects(cli("add", "--project", saved, dest("moved.txt"), "--well", "B1"),
        error => error.code === 1 && error.stderr.includes("pin --revision"));
      assert.deepEqual((await cli("list", "--project", saved)).runs, fresh.runs);
    }
  }
}

try {
  await start(false);
  results.stage = "inspect kinetic export";
  await well(0).waitFor();
  await resize(1180, 805);
  await data.getByText(/13 recorded every 150 s/).waitFor();
  await data.getByText("Line 49, column 3", { exact: true }).waitFor();
  assert.equal(await data.getByRole("gridcell").count(), 96);
  await shot("01-first");
  await well(0).focus();
  for (const key of ["ArrowDown","ArrowRight","ArrowRight","Enter"]) await data.keyboard.press(key);
  await item("Compare A3 (same ID)").click();
  await idle();
  await item("Next round").click();
  const trace = data.getByRole("slider", { name: "Elapsed time (s)" });
  assert.equal(await trace.getAttribute("aria-valuenow"), "150");
  await data.getByText("Line 50, column 17", { exact: true }).waitFor();
  await data.getByText("Line 50, column 5", { exact: true }).waitFor();
  assert.deepEqual(await data.locator(".well-values strong").allTextContents(), ["0.144","0.135"]);
  assert.equal(await well(14).getAttribute("data-kind"), "current");
  assert.equal(await well(2).getAttribute("data-kind"), "compare");
  await shot("02-compare");
  results.stage = "frame playback and history";
  await item("Play recorded rounds").click();
  await data.waitForFunction(() => document.querySelector(".plate-time input")?.value === "2");
  await item("Pause").click();
  await item("Table").click();
  const table = data.getByRole("table", { name: "Plate readings" });
  assert.equal(await table.locator("tbody tr").count(), 13);
  await button(table, "150").click();
  await shot("03-table");
  await item("Plate").click();
  assert.equal(await trace.getAttribute("aria-valuenow"), "150");
  await item("Source").click();
  await data.getByText(/Damaged temperature heading/).waitFor();
  await shot("04-source");
  await item("Well").click();
  await resize(860, 678);
  await shot("05-compact");
  const compact = await data.locator(".plate-main").evaluate(el => [el.clientHeight, el.scrollHeight]);
  assert.ok(compact[1] <= compact[0] + 1, "Whole trace and map visible at compact size " + compact);
  await split(530);
  await shot("06-narrow");
  await resize(1180, 805);
  results.stage = "save kinetic and reopen";
  await savePlate("kinetic");
  assert.deepEqual(await page.getByRole("alert").allTextContents(), []);
  const first = await waitForSnapshot(page, s => s?.project.counts?.instrument_runs === 1, "plate study");
  assert.deepEqual(first.sources, []);
  await page.getByText("B3 and A3", { exact: true }).waitFor();
  const previous = await page.evaluate(() => window.lociResearch.sessionState());
  await item("Save study as…").click();
  await waitForSavedStudyCopy(page, saved, previous);
  await item("Save a copy…").waitFor();
  await finish();

  await fs.rename(dest("kinetic.txt"), dest("moved.txt"));
  const before = await fs.readFile(dest("moved.txt"), "utf8");
  assert.ok(before.includes("0.144"));
  await fs.writeFile(dest("wrong.txt"), before.replace("0.144", "0.149"), { flag: "wx" });
  results.stage = "refuse a changed reading and relink the original";
  await start(true);
  await item("Relink files…").click();
  await data.getByRole("alert").getByText(/changed/).waitFor();
  assert.equal(await data.getByRole("grid").count(), 0);
  await item("Relink files…").click();
  await data.getByText(/Verified and relinked/).waitFor();
  await data.getByText("Line 50, column 17", { exact: true }).waitFor();
  await item("Reopen export…").click();
  await data.getByText(/Reproduced the saved view/).waitFor();
  assert.deepEqual(await data.locator(".well-values strong").allTextContents(), ["0.144","0.135"]);
  await shot("07-reopened");

  results.stage = "96-well endpoint";
  const started = performance.now();
  await item("Open data…").click();
  await data.getByText("450 nm", { exact: true }).waitFor();
  await well(95).waitFor();
  results.endpointOpenMs = Math.round(performance.now() - started);
  await well(95).click();
  await data.getByText("Line 14, column 13", { exact: true }).waitFor();
  assert.equal(await data.locator(".well-values strong").textContent(), expected[1][4]);
  assert.equal(await data.getByRole("slider").count(), 0);
  await shot("08-absorbance");
  await savePlate("absorbance");

  results.stage = "384-well fluorescence orientation conflict";
  const began = performance.now();
  await item("Open data…").click();
  await data.getByText(/Both labelled grids show 16 rows/).waitFor();
  await well(383).waitFor();
  results.fluorescenceOpenMs = Math.round(performance.now() - began);
  await well(383).click();
  await data.getByText("Line 26, column 25", { exact: true }).waitFor();
  await well(0).click({ modifiers: ["Shift"] });
  await idle();
  assert.equal(await well(0).getAttribute("data-kind"), "compare");
  assert.equal(await well(383).getAttribute("data-kind"), "current");
  assert.equal(await data.getByRole("gridcell").count(), 384);
  await resize(1220, 810);
  await shot("09-fluorescence");
  results.display = await data.getByRole("gridcell").evaluateAll(list => list.map(el => {
    const dot = el.querySelector("button span");
    return [el.textContent, el.getAttribute("aria-selected"), dot.style.backgroundColor];
  }));
  await item("Source").click();
  await data.getByText("Declared 24 × 16", { exact: true }).waitFor();
  await shot("10-orientation");
  await item("Well").click();
  await page.evaluate(() => localStorage.setItem("loci.preferences.v1", JSON.stringify({ theme: "paper", textSize: "large" })));
  await data.waitForFunction(() => document.documentElement.dataset.theme === "paper");
  await resize(885, 698);
  await shot("11-paper");
  await split(530);
  await shot("12-small");
  const pitch = await well(383).evaluate(el => el.getBoundingClientRect().width);
  assert.ok(pitch >= 20, "Separate 2-digit column labels at the small window size, pitch " + pitch);
  await resize(1180, 805);
  await item("Table").click();
  await button(data.getByRole("table"), "P24").waitFor();
  await shot("13-last-well");
  await item("Plate").click();
  await savePlate("fluorescence");
  await page.getByText("P24 and A1", { exact: true }).waitFor();
  assert.deepEqual(await page.locator(".run-home-list button[title]").allTextContents(), []);
  await capture(page, "14-study");
  await finish();

  results.stage = "frozen CLI roundtrip";
  const { runs } = await cli("list", "--project", saved);
  assert.equal(runs.length, expected.length);
  results.verified = [];
  for (const [name, reading, compare, cursor, raw] of expected) {
    const leaf = name === "kinetic" ? "moved.txt" : name + ".csv";
    const run = runs.find(r => r.file_labels.plate === leaf);
    assert.deepEqual(run.view, { reading, compare, cursor, window: null });
    const params = ["--project", saved, "--run", run.sha256, "--revision", String(run.revision)];
    const receipt = await cli("verify", ...params, "--input", dest(name + ".zip"),
      "--expect-archive", await sha256(dest(name + ".zip")));
    assert.ok(receipt.receipt_matched && receipt.matches_saved_view);
    const replay = dest(name + "-cli.zip");
    const exported = await cli("export", ...params, "--output", replay, "--expect-view", run.view_sha256);
    // Relink advances the saved revision. The original is verified against its declared revision.
    if (name === "kinetic") assert.ok(receipt.revision < run.revision);
    else assert.equal(receipt.archive_sha256, exported.archive_sha256);
    const args = name === "kinetic" ? ["--well", "B3", "--compare-well", "A3", "--seconds", "150"] : [];
    const record = await cli("read", ...params, ...args);
    assert.equal(record.current.cells[0].raw, raw);
    if (name === "kinetic") assert.equal(record.comparison.cells[0].column, 5);
    assert.equal(record.plate.orientation_warning, name === "fluorescence");
    results.verified.push({ name, run: run.sha256, revision: run.revision, receipt, exported });
  }
  await switchFromMissingRun(runs);
  await compareGroups(runs);
  await compareMeans();
  for (const [name, identity] of Object.entries(hashes)) {
    assert.equal(await sha256(path.join(source, name)), identity);
    assert.equal(await sha256(dest(name === "kinetic.txt" ? "moved.txt" : name)), identity);
  }
  assert.equal(results.remote, 0);
  assert.deepEqual(results.errors, []);
  results.status = "passed";
  results.stage = "complete";
  console.log(JSON.stringify({ status: results.status, build: build.buildNumber, runs: results.verified.length }));
} catch (error) {
  if (data && !data.isClosed()) await shot("failure").catch(() => {});
  if (page && !page.isClosed()) await capture(page, "main-failure").catch(() => {});
  console.error(results.stage, error);
  process.exitCode = 1;
} finally {
  await fs.writeFile(dest("receipt.json"), JSON.stringify(results, null, 2) + "\n");
  if (app) await close(app);
}
