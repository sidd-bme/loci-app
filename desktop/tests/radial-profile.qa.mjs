/** Lead-run packaged Mac check on simulated copies of public yeast and bead studies. */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { close, launch, plainDirectory, requiredPath, run, screenshot, sha256, waitFor } from "./research-model-workbench.qa.mjs";

assert.equal(process.platform, "darwin");
const fixture = requiredPath("LOCI_RADIAL_QA");
const output = await fs.mkdtemp(path.join(requiredPath("LOCI_QA_OUTPUT_ROOT"), "radial-"));
const bundle = requiredPath("LOCI_PACKAGED_APP");
const executablePath = path.join(bundle, "Contents/MacOS/Loci");
const worker = path.join(bundle, "Contents/Resources/loci-engine/loci-engine");
const asar = path.join(bundle, "Contents/Resources/app.asar");
const input = JSON.parse(await fs.readFile(path.join(fixture, "radial.json"), "utf8"));
const beads = Boolean(process.env.LOCI_RADIAL_BEAD_MOVIE);
const movie = beads ? requiredPath("LOCI_RADIAL_BEAD_MOVIE") : path.join(fixture, "position-1.ome.tif");
const archive = path.join(output, "profile.zip");
const motionArchive = path.join(output, "motion.zip");
const motion = (await fs.readdir(fixture)).includes("motion-qa.json")
  ? JSON.parse(await fs.readFile(path.join(fixture, "motion-qa.json"), "utf8")) : null;
const study = path.join(output, "SIMULATED-radial.loci-study");
const original = path.join(fixture, path.basename(study));
await plainDirectory(original, "SIMULATED tracking study");
if (beads) {
  assert.equal(input.schema, "loci.radial-beads-qa/v1");
  assert.equal(input.movie_sha256, "51e5d6fa599d4639b3e919bef68d1c816bb3cc3c0c738d979cc5753728bab14d");
  assert.deepEqual(input.seconds, [0.322, 30.197, 60.284, 90.198, 120.199, 150.201, 180.206, 210.288, 240.202]);
  assert.ok(input.expected.every(frame => frame.length === 5));
} else {
  assert.equal(input.schema, "loci.radial-yeast-qa/v1");
  assert.equal(input.archive_sha256, "391b774888946ccd201be2ad0719a9ddd966b2d2215712ea3f4df9e52fbf9cc6");
  assert.equal(input.expected[3], null);
}
assert.equal(await sha256(movie), input.movie_sha256);
assert.equal(input.expected.length, 9);
await fs.cp(original, study, { recursive: true, errorOnExist: true, force: false,
  filter: async file => { assert.ok(!(await fs.lstat(file)).isSymbolicLink()); return true; } });
const hashes = async () => ({ executable: await sha256(executablePath), worker: await sha256(worker), asar: await sha256(asar) });
const build = await hashes();
const consoleMessages = [], errors = [];
const { app, page } = await launch(path.join(output, "profile"), consoleMessages, {
  executablePath, env: { ...process.env, LOCI_QA_SKIP_SETUP: "1", LOCI_MODEL_HOME: path.join(output, "models") },
});
page.on("pageerror", error => errors.push(error.message));
const button = name => page.getByRole("button", { name, exact: true });
const layer = id => page.locator(`button[data-result-id="${id}"]`);
async function checkMotion(profile) {
  assert.equal(motion.schema, "loci.particle-motion-qa/v1");
  const panel = page.locator(".particle-motion");
  await panel.getByText("Particle motion", { exact: true }).click();
  const group = panel.getByLabel("Group displacements by");
  assert.equal(await group.inputValue(), "seconds");
  const lags = panel.getByRole("table", { name: "Mean squared displacement by lag" });
  const closeTo = (value, expected) => assert.ok(
    Math.abs(value - expected) <= 1e-14 + 2e-12 * Math.abs(expected), `${value} differs from ${expected}`);
  for (const by of ["schedule", "seconds"]) {
    await group.selectOption(by);
    assert.equal(await panel.getByText("Export motion").count(), 0);
    await button("Measure motion").click();
    await lags.waitFor();
    const expected = motion[by].lags;
    assert.equal(expected.length, by === "schedule" ? 8 : beads ? 34 : 13);
    const values = await lags.locator("tbody tr").evaluateAll(rows => rows.map(row => ({
      lag: Number(row.cells[0].querySelector("data").value),
      msd: Number(row.cells[row.cells.length - 2].querySelector("data").value),
      pairs: Number(row.cells[row.cells.length - 1].firstChild.textContent),
    })));
    assert.equal(values.length, expected.length);
    for (const [i, row] of values.entries()) {
      closeTo(row.lag, expected[i].lag);
      closeTo(row.msd, expected[i].msd);
      assert.equal(row.pairs, expected[i].pairs);
    }
    if (by === "schedule") assert.match(await lags.innerText(), beads ? /29\.875–30\.087/ : /180\.43–541\.29/);
  }
  await panel.locator("figure").scrollIntoViewIfNeeded();
  await screenshot(page, "03-motion-by-lag", output);
  await button("Steps by frame").click();
  const steps = panel.getByRole("table", { name: "Displacements by frame" });
  await steps.waitFor();
  const layout = await steps.evaluate(table => {
    const frame = table.querySelector("th");
    const label = document.createRange();
    label.selectNodeContents(frame);
    const box = table.parentElement;
    const lane = el => {
      const style = getComputedStyle(el);
      return el.offsetWidth - el.clientWidth - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth);
    };
    const right = box.getBoundingClientRect().left + box.clientLeft + box.clientWidth;
    return { frameLines: label.getClientRects().length, overflow: box.scrollWidth - box.clientWidth,
      gutters: [box, box.closest(".research-inspector")].filter(el => el.scrollHeight > el.clientHeight).map(lane),
      lastValueVisible: [...table.querySelectorAll("td:last-child data")].every(el => el.getBoundingClientRect().right <= right),
      forcedColors: matchMedia("(forced-colors: active)").matches };
  });
  assert.equal(layout.frameLines, 1);
  assert.ok(layout.overflow <= 1, "Motion results should fit the workbench panel");
  assert.ok(layout.lastValueVisible, "A motion reading extends beyond the table");
  if (!layout.forcedColors) {
    assert.equal(layout.gutters.length, 2, "Exercise both the inspector and the nested table");
    assert.ok(layout.gutters.every(px => px >= 10), "Both scrollbars need grab space outside the data");
  }
  let inspected = 0;
  for (const row of profile.frames) {
    if (row.t === null) {
      assert.match(await steps.innerText(), /Mask withheld for QA/);
      assert.equal(await steps.locator("tbody tr").nth(row.frame - 1).locator("button").count(), 0);
      continue;
    }
    const target = button(`Show motion frame ${row.frame}, T ${row.t + 1}`);
    await target.click();
    await waitFor(page, () => target.getAttribute("aria-current"), value => value === "true", "Painted motion frame", 30_000);
    assert.equal(await layer(row.result_id).getAttribute("aria-pressed"), "true");
    inspected++;
    if (row.frame === 5) await screenshot(page, "04-motion-steps", output);
  }
  await button("Export motion").click();
  await panel.getByText(/Exported 9 frames/).waitFor();
  const bytes = async name => (await run("/usr/bin/unzip", ["-p", motionArchive, name], { encoding: "buffer" })).stdout;
  const manifest = JSON.parse(await bytes("manifest.json"));
  for (const name of ["particle-motion.json", "msd.csv", "displacements.csv", "provenance.json"]) {
    assert.equal(createHash("sha256").update(await bytes(name)).digest("hex"), manifest.sha256[name]);
  }
  const exported = JSON.parse(await bytes("particle-motion.json"));
  const measured = await page.evaluate(request => window.lociResearch.execute("tracking_result", request), motion.seconds.request);
  assert.deepEqual(exported, measured);
  assert.equal(manifest.motion_sha256, exported.motion_sha256);
  assert.equal(exported.graph_sha256, profile.graph_sha256);
  assert.equal(exported.source_sha256, profile.source_sha256);
  assert.equal(exported.msd_unit, beads ? "pixel^2" : "um^2");
  assert.equal(JSON.parse(await bytes("provenance.json")).tracking_review.current_sha256, profile.review_sha256);
  assert.equal((await bytes("displacements.csv")).toString().trimEnd().split("\n").length, 10);
  assert.equal((await bytes("msd.csv")).toString().trimEnd().split("\n").length, exported.lags.length + 1);
  for (const [i, row] of exported.lags.entries()) {
    for (const [key, value] of Object.entries(motion.seconds.lags[i])) closeTo(row[key], value);
  }
  return { motion_sha256: exported.motion_sha256, export_sha256: await sha256(motionArchive),
    inspected_masks: inspected, time_lags: exported.lags.length,
    pairs: exported.lags.reduce((total, row) => total + row.pairs, 0) };
}
try {
  await app.evaluate(({ dialog }, { study, archive, motionArchive }) => {
    dialog.showOpenDialog = async (...args) => {
      if (args.at(-1)?.title !== "Open research study") throw new Error("Unexpected open dialog");
      return { canceled: false, filePaths: [study] };
    };
    dialog.showSaveDialog = async (...args) => {
      if (args.at(-1)?.title === "Export particle motion") return { canceled: false, filePath: motionArchive };
      if (args.at(-1)?.title !== "Export radial intensity profile") throw new Error("Unexpected save dialog");
      return { canceled: false, filePath: archive };
    };
  }, { study, archive, motionArchive });
  await button("Open study").click();
  await page.getByRole("main", { name: "Research workspace" }).waitFor();
  const snapshot = await page.evaluate(() => window.lociResearch.getSnapshot());
  const graph = snapshot.results.find(r => r.id === input.request.result_id);
  assert.equal(graph.revision_hash, input.request.revision_hash);
  assert.equal(graph.source_sha256, input.movie_sha256);
  assert.equal(graph.review?.actor_id, "SIMULATED-QA");
  await layer(graph.id).click();
  for (let start = 1; start + 12 <= input.track; start += 12) {
    await button(`Track ${start}`).waitFor();
    await button("Next measurements").click();
  }
  await button(`Track ${input.track}`).click();
  const panel = page.locator(".radial-profile");
  await panel.locator("summary").click();
  if (beads) {
    await panel.getByText(/Pixel distances only/).waitFor();
    await panel.getByLabel("Ring width (px)").fill("1");
  } else await panel.getByLabel("Ring width (µm)").fill("0.75");
  await panel.getByLabel("Rings", { exact: true }).fill("5");
  await button("Measure rings").click();
  const table = panel.getByRole("table", { name: "Raw means by elapsed time" });
  await table.waitFor();
  const listHeight = await table.evaluate(list => list.offsetHeight);
  if (beads) assert.match(await table.innerText(), /30\.197/);
  else assert.match(await table.innerText(), /Mask withheld for QA/);
  await table.scrollIntoViewIfNeeded();
  await screenshot(page, "01-centre-and-outer-ring", output);
  const view = await page.evaluate(request => window.lociResearch.execute("tracking_result", request), input.request);
  assert.equal(view.graph_sha256, input.graph_sha256);
  assert.equal(view.frames.length, 9);
  assert.equal(view.settings.unit, beads ? "pixel" : "um");
  const guide = page.locator(".image-viewport[data-radial-counts]");
  const checkPixels = async (i, ring) => {
    const expected = input.expected[i];
    await waitFor(page, () => guide.getAttribute("data-radial-counts"),
      pair => pair === `${expected[0].count},${expected[ring].count}`, "Measured pixels on this frame", 10_000);
  };
  for (const [i, row] of view.frames.entries()) {
    assert.deepEqual(row.rings, input.expected[i]);
    if (beads) assert.equal(row.elapsed_s, input.seconds[i]);
    if (!beads && i === 3) {
      assert.equal(row.status, "missing");
      assert.equal(row.t, null);
      continue;
    }
    await button(`Inspect frame ${row.frame}, T ${row.t + 1}`).click();
    const all = panel.getByRole("table", { name: `All rings for frame ${row.frame}` });
    await all.waitFor();
    assert.deepEqual(await all.locator("td data").evaluateAll(cells => cells.map(cell => Number(cell.value))),
      input.expected[i].map(r => r.mean));
    await waitFor(page, () => layer(row.result_id).getAttribute("aria-pressed"), pressed => pressed === "true",
      "Selected original frame", 30_000);
    await waitFor(page, () => page.getByRole("group", { name: `Track ${input.track} observations` }).innerText(),
      text => text.includes("Object 1") && text.includes(`T ${row.t + 1}`), "Painted mask", 30_000);
    await checkPixels(i, 4);
    assert.equal(await table.evaluate(list => list.offsetHeight), listHeight, "Opening rings moved the frame rows");
    assert.equal(await table.locator('button[aria-current="true"]').innerText(), String(row.frame));
    if (i === 5) {
      await all.scrollIntoViewIfNeeded();
      const visible = await table.evaluate(list => {
        const row = list.querySelector("tr.selected").getBoundingClientRect();
        const header = list.querySelector("th").getBoundingClientRect();
        const area = list.parentElement.getBoundingClientRect();
        return row.top >= header.bottom - 1 && row.bottom <= area.bottom + 1;
      });
      assert.ok(visible, "Selected frame hidden behind header or outside the list");
      await screenshot(page, "02-frame-six", output);
      const selector = panel.getByLabel(/Compare centre/);
      await selector.selectOption("1");
      await checkPixels(i, 1);
      await panel.locator("summary").click();
      await guide.waitFor({ state: "detached" });
      await panel.locator("summary").click();
      await selector.selectOption("4");
      await checkPixels(i, 4);
    }
  }
  await button("Export profile").click();
  await panel.getByText(/Exported 45 rows/).waitFor();
  const bytes = async name => (await run("/usr/bin/unzip", ["-p", archive, name], { encoding: "buffer" })).stdout;
  const manifest = JSON.parse(await bytes("manifest.json"));
  assert.equal(manifest.profile_sha256, view.profile_sha256);
  for (const name of ["radial-profile.json", "radial-profile.csv", "provenance.json"]) {
    assert.equal(createHash("sha256").update(await bytes(name)).digest("hex"), manifest.sha256[name]);
  }
  assert.deepEqual(JSON.parse(await bytes("radial-profile.json")), view);
  assert.equal((await bytes("radial-profile.csv")).toString().trimEnd().split("\n").length, 46);
  assert.equal(JSON.parse(await bytes("provenance.json")).tracking_review.current_sha256, view.review_sha256);
  if (motion) {
    await panel.locator("summary").click();
    await guide.waitFor({ state: "detached" });
  }
  const motionReceipt = motion ? await checkMotion(view) : undefined;
  assert.equal(await sha256(movie), input.movie_sha256);
  assert.deepEqual(await hashes(), build);
  assert.deepEqual(errors, []);
  await fs.writeFile(path.join(output, "receipt.json"), JSON.stringify({
    schema: beads ? "loci.radial-beads-packaged-qa/v1" : "loci.radial-yeast-packaged-qa/v1",
    build, review: input.review, motion: motionReceipt,
    movie_sha256: input.movie_sha256, graph_sha256: view.graph_sha256,
    profile_sha256: view.profile_sha256, export_sha256: await sha256(archive),
    measured: beads ? 45 : 40, missing: beads ? 0 : 5, inspected_masks: beads ? 9 : 8, errors,
  }, null, 2));
  console.log(output);
} catch (error) {
  await screenshot(page, "failure", output).catch(() => {});
  throw error;
} finally {
  await close(app);
}
