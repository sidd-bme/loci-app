import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile, realpath } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "../..");
const bundle = process.env.LOCI_PACKAGED_APP;
const outputRoot = process.env.LOCI_QA_OUTPUT_ROOT;
assert.ok(path.isAbsolute(bundle ?? "") && path.isAbsolute(outputRoot ?? ""), "Supply absolute app and evidence paths");
const primaryDisplay = process.env.LOCI_QA_PRIMARY_DISPLAY === "1";
assert.notEqual(primaryDisplay, Boolean(process.env.LOCI_QA_SECONDARY_DISPLAY),
  "Select a named secondary display or set LOCI_QA_PRIMARY_DISPLAY=1");
if (!primaryDisplay) await import("../../scripts/qa/secondary-display-loader.mjs");
const { _electron } = createRequire(import.meta.url)("playwright");
const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
const identity = JSON.parse(await readFile(path.join(bundle, "Contents/Resources/loci-build-identity.json"), "utf8"));
const sourceCommit = process.env.LOCI_QA_SOURCE_COMMIT ?? git("rev-parse", "HEAD");
assert.match(sourceCommit, /^[0-9a-f]{40}$/);
assert.equal(identity.sourceRevision, sourceCommit);
assert.equal(identity.sourceDirty, false);
assert.equal(identity.sourceTree, git("rev-parse", sourceCommit + "^{tree}"));
await mkdir(outputRoot, { recursive: true });
const output = await mkdtemp(path.join(outputRoot, "navigation-help-"));
const profile = path.join(output, "profile");
const report = { identity, checks: [], hashes: {}, errors: [], passed: false };
for (const file of ["MacOS/Loci", "Resources/app.asar", "Resources/loci-engine/loci-engine"]) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path.join(bundle, "Contents", file))) hash.update(chunk);
  report.hashes[file] = hash.digest("hex");
}

let app;
try {
  const environment = { ...process.env, LOCI_MODEL_HOME: path.join(profile, "models") };
  delete environment.ELECTRON_RUN_AS_NODE;
  delete environment.PYTHONPATH;
  app = await _electron.launch({ executablePath: path.join(bundle, "Contents/MacOS/Loci"),
    args: [`--user-data-dir=${profile}`], env: environment });
  const page = await app.firstWindow();
  page.on("pageerror", error => report.errors.push(error.message));
  report.display = await app.evaluate(({ BrowserWindow, screen, app }) => {
    const target = screen.getDisplayMatching(BrowserWindow.getAllWindows()[0].getBounds());
    return { label: target.label, id: target.id, bounds: target.bounds, scaleFactor: target.scaleFactor,
      secondary: target.id !== screen.getPrimaryDisplay().id, profile: app.getPath("userData") };
  });
  assert.equal(report.display.secondary, !primaryDisplay, "The app must open on the requested display");
  assert.equal(await realpath(report.display.profile), await realpath(profile));
  const support = await app.evaluate(async ({ Menu, BrowserWindow, shell }) => {
    const help = Menu.getApplicationMenu().items.find(item => item.label === "Help").submenu;
    const items = help.items.filter(item => item.label === "Support Loci on Ko-fi");
    const destinations = [];
    const open = shell.openExternal;
    try {
      shell.openExternal = async url => { destinations.push(url); };
      const item = items[0];
      if (item?.enabled) await item.click(item, BrowserWindow.getFocusedWindow(), {});
      return { count: items.length, last: help.items.at(-1) === item, destinations };
    } finally {
      shell.openExternal = open;
    }
  });
  assert.deepEqual(support, { count: 1, last: true, destinations: ["https://ko-fi.com/lociimaging"] });
  report.checks.push("Optional support uses the fixed project link from Help only (external opening intercepted)");
  await page.getByRole("button", { name: "Try a synthetic example" }).click();
  const groups = page.getByRole("navigation", { name: "Task groups" });
  await groups.waitFor();
  const tip = page.getByRole("tooltip");
  const view = groups.getByRole("button", { name: "View", exact: true });
  const analyze = groups.getByRole("button", { name: "Analyze", exact: true });
  await page.clock.install({ time: new Date("2026-01-01T12:00:00Z") });
  await page.clock.pauseAt(new Date("2026-01-01T12:00:02Z"));
  const pointAt = async (locator, dx = 0) => {
    const rect = await locator.boundingBox();
    assert.ok(rect);
    await page.mouse.move(rect.x + rect.width / 2 + dx, rect.y + rect.height / 2);
  };
  await pointAt(view);
  await page.clock.runFor(400);
  await pointAt(view, 3);
  await page.clock.runFor(499);
  assert.equal(await tip.count(), 0);
  await page.clock.runFor(1);
  assert.match(await tip.textContent(), /Image channels/);
  const original = await tip.elementHandle();
  assert.ok(await tip.evaluate(node => {
    const surface = node.closest(".context-tooltip");
    const style = getComputedStyle(surface);
    return style.pointerEvents === "none" && style.paddingLeft === style.paddingRight &&
      !surface.querySelector("button, [tabindex], a");
  }), "Tips must not intercept clicks, add tab stops or leave space for a close button");
  await pointAt(analyze);
  assert.match(await tip.textContent(), /Segmentation/);
  assert.ok(await tip.evaluate((element, prior) => element === prior, original));
  assert.equal(await view.getAttribute("aria-pressed"), "true");
  assert.equal(await analyze.getAttribute("aria-pressed"), "false");
  report.checks.push("Cold dwell follows pointer rest at 499/500 ms. A sibling immediately reuses the card and preserves the selected group.");
  await page.keyboard.press("Escape");
  assert.equal(await tip.count(), 0);
  await page.clock.resume();

  await page.getByRole("button", { name: "Open settings" }).click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  const appearance = settings.getByRole("tab", { name: "Appearance" });
  const viewing = settings.getByRole("tab", { name: "Viewing & help" });
  await pointAt(appearance);
  await tip.waitFor();
  await pointAt(viewing);
  assert.match(await tip.textContent(), /Scale bar/);
  const [rowBox, tipBox] = await Promise.all([viewing.boundingBox(), tip.boundingBox()]);
  assert.ok(tipBox.x >= rowBox.x + rowBox.width, "Settings guidance must appear beside the sidebar");
  assert.ok(await tip.evaluate(element => Boolean(element.closest("dialog[open]"))));
  assert.equal(await appearance.getAttribute("aria-selected"), "true");
  await page.screenshot({ path: path.join(output, "settings-hover.png") });
  await page.keyboard.press("Tab");
  await appearance.focus();
  assert.match(await tip.textContent(), /Theme/);
  report.checks.push("Settings hover keeps the active page, places guidance inside the modal and follows keyboard focus.");
  await settings.getByRole("button", { name: "Close settings" }).click();
  const source = page.locator("button[data-source-id]").first();
  await pointAt(source.locator(".workbench-filename"));
  await tip.waitFor();
  assert.ok((await tip.textContent()).includes(await source.getAttribute("aria-label")));
  assert.match(await tip.innerText(), /256 × 256 px/);
  await page.screenshot({ path: path.join(output, "image-hover.png") });
  await page.mouse.move(0, 0);
  await tip.waitFor({ state: "hidden" });
  report.checks.push("The synthetic image row shows its source description, then clears on list exit.");
  assert.deepEqual(report.errors, []);
  report.passed = true;
} finally {
  try { if (app) await app.close(); }
  finally { await writeFile(path.join(output, "receipt.json"), JSON.stringify(report, null, 2) + "\n"); }
}
console.log(output);
