// Packaged, synthetic-only journey. Drive changes through the UI and inspect durable state independently.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { _electron as electron } from "playwright";
import { expect } from "playwright/test";
import { identify } from "../../scripts/performance/workbench.mjs";
import { skipFreshSetup } from "./settings-qa-helpers.mjs";

const { LOCI_PACKAGED_APP: bundle, LOCI_QA_OUTPUT_ROOT: root, LOCI_QA_SOURCE_COMMIT: commit } = process.env;
assert.equal(process.platform, "darwin");
assert.ok(bundle && path.isAbsolute(bundle) && root && path.isAbsolute(root), "Provide absolute app and evidence paths");
const build = await identify(bundle);
assert.equal(build.identity.sourceRevision, commit, "Set LOCI_QA_SOURCE_COMMIT to the intended full revision");
assert.equal(build.identity.sourceDirty, false);
assert.ok(build.identity.buildNumber >= 99);
const hash = async file => createHash("sha256").update(await fs.readFile(file)).digest("hex");
const report = { build, harness_sha256: await hash(import.meta.filename), passed: false,
  layouts: [], searches: {}, frames: {}, rendererErrors: 0, httpRequests: 0 };
await fs.mkdir(root, { recursive: true });
const output = await fs.mkdtemp(path.join(root, "tool-discovery-"));
const profile = await fs.mkdtemp(path.join(output, "profile-"));
const draftFile = path.join(profile, "annotation-drafts-v1.json");
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !/^(LOCI_|ELECTRON_|PYTHON|NODE_OPTIONS|VIRTUAL_ENV)/.test(key)));
let app, page, viewer;
const role = (type, name, parent = page) => parent.getByRole(type, { name, exact: true });
const shortcut = keys => role("button", "Search all tools").press(keys);
const settle = () => page.evaluate(async () => {
  await document.fonts.ready;
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
});
async function capture(name) {
  await settle();
  const file = path.join(output, name + ".png");
  await page.screenshot({ path: file, scale: "css", animations: "disabled" });
  report.frames[name] = await hash(file);
}
async function resize(width, height) {
  await (await app.browserWindow(page)).evaluate((win, size) => win.setContentSize(...size), [width, height]);
  await page.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, [width, height]);
  await page.mouse.move(3, 3);
  await settle();
}
async function fit() {
  await viewer.press("f");
  await settle();
  const camera = JSON.parse(await viewer.getAttribute("data-camera"));
  assert.ok(camera.scale > 0 && [camera.x, camera.y, camera.scale].every(Number.isFinite));
  return camera;
}
async function launch(recentTitle) {
  app = await electron.launch({ executablePath: path.join(bundle, "Contents/MacOS/Loci"),
    args: ["--user-data-dir=" + profile], cwd: path.resolve(import.meta.dirname, ".."), env, timeout: 120_000 });
  const actual = await app.evaluate(({ app }) => app.getPath("userData"));
  assert.equal(await fs.realpath(actual), await fs.realpath(profile));
  page = await app.firstWindow();
  page.setDefaultTimeout(20_000);
  page.on("pageerror", () => report.rendererErrors++);
  await page.context().route(/^https?:\/\//, route => { report.httpRequests++; return route.abort(); });
  await page.locator("main.image-first-empty, main.image-first-workbench").waitFor();
  await resize(1280, 800);
  if (!recentTitle) {
    await skipFreshSetup(page, "full");
    await role("button", "Try a synthetic example").click();
  }
  else if (await page.locator("main.image-first-empty").isVisible())
    await role("button", recentTitle, page.locator(".recent-sessions")).click();
  viewer = page.locator('.image-viewport[data-prepared="true"]');
  await viewer.waitFor();
  const guide = page.locator(".first-study-guide[open] > summary");
  if (await guide.isVisible()) await guide.click();
  await page.mouse.move(3, 3);
}
async function close() {
  if (!app) return;
  const closed = app.waitForEvent("close", { timeout: 30_000 });
  await app.evaluate(({ app }) => app.quit());
  await closed;
  app = page = undefined;
}

async function inspect() {
  const { session, snap, receipt, models } = await page.evaluate(async () => {
    const api = window.lociResearch, snap = await api.getSnapshot();
    return { snap, session: await api.sessionState(),
      receipt: await api.execute("source_annotations", { source_id: snap.sources[0].id }),
      models: (await api.execute("model_list", {})).models };
  });
  assert.equal(session.storage, "managed");
  assert.match(session.sessionId, /^[a-f0-9-]{36}$/);
  assert.equal(snap.sources.length, 1);
  const source = snap.sources[0];
  assert.equal(source.name, "synthetic-shapes-v1.ome.tiff");
  assert.equal(snap.project.first_study.source_id, source.id);
  assert.equal(snap.project.first_study.source_sha256, source.sha256);
  assert.equal(receipt.source_id, source.id);
  assert.equal(receipt.source_sha256, source.sha256);
  assert.equal(await hash(path.join(profile, "sessions", session.sessionId + ".loci-study.source", source.name)), source.sha256);
  for (const records of [models, snap.jobs, snap.results, snap.workspace?.hidden_results ?? [], receipt.annotations])
    assert.deepEqual(records, []);
  const files = await fs.readdir(profile, { recursive: true });
  assert.deepEqual(files.filter(file => /(^|\/)(cpsam(_v2)?|[^/]+\.(onnx|pth|pt|safetensors|ckpt))$/i.test(file)), []);
  return { title: session.title, sessionId: session.sessionId, sourceId: source.id, sourceSha256: source.sha256,
    projectId: snap.project.project_id, revision: receipt.revision };
}

async function toolbox(width, height) {
  report.stage = "Analyze at " + width;
  await resize(width, height);
  await fit();
  await shortcut("Meta+3");
  const trigger = role("combobox", "Analyze tool"), popup = role("listbox", "Analyze tool");
  await trigger.press("Home");
  await popup.waitFor();
  await settle();
  const layout = await popup.evaluate(box => {
    const rect = box.getBoundingClientRect();
    const options = [...box.querySelectorAll('[role="option"]')];
    const groups = [...box.querySelectorAll('[role="group"]')];
    const clipped = [...box.querySelectorAll('[role="option"], span, small, .workbench-tool-select__section')].filter(el => {
      const r = el.getBoundingClientRect();
      return !r.width || !r.height || r.left < rect.left || r.right > rect.right || r.top < rect.top || r.bottom > rect.bottom ||
        el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
    });
    return { width: innerWidth, height: innerHeight, rect: rect.toJSON(),
      overflow: [box.scrollWidth - box.clientWidth, box.scrollHeight - box.clientHeight],
      groups: groups.map(group => [group.ariaLabel, group.querySelectorAll('[role="option"]').length]),
      distinct: new Set(options.map(el => el.querySelector("span").textContent)).size,
      clipped: clipped.map(el => el.textContent) };
  });
  report.layouts.push(layout);
  assert.deepEqual(layout.groups, [["Prepare & run", 5], ["Segment", 5], ["Volumes", 5],
    ["Measure", 4], ["Time & prediction", 3], ["Connections", 2]]);
  assert.equal(layout.distinct, 24);
  const { left, top, right, bottom } = layout.rect;
  assert.ok(left >= 7 && top >= 7 && right <= width - 7 && bottom <= height - 7);
  assert.ok(layout.overflow.every(px => px <= 1), "Toolbox must fit without scrolling");
  assert.deepEqual(layout.clipped, []);
  for (const [key, label] of [["ArrowRight", "2D nuclei"], ["ArrowRight", "3D nuclei"], ["ArrowLeft", "2D nuclei"]]) {
    await page.keyboard.press(key);
    await expect(trigger).toHaveAttribute("aria-activedescendant", await role("option", label, popup).getAttribute("id"));
  }
  await expect(popup.locator(".analysis-toolbox__description")).toContainText("StarDist");
  await expect(popup.locator('[role="option"][data-loci-help], [role="option"][title]')).toHaveCount(0);
  await capture("analyze-" + width);
  await page.keyboard.press(width === 1280 ? "Enter" : "Escape");
  await expect(popup).toBeHidden();
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveText(width === 1280 ? "2D nuclei" : "Segment & measure");
}

async function search(query, label, destination) {
  report.stage = "Search " + query;
  await shortcut(query === "MCP" ? "Control+k" : "Meta+k");
  const input = role("combobox", "Search all tools"), list = role("listbox", "All tools");
  await expect(input).toBeFocused();
  await input.fill(query);
  const option = role("option", label, list);
  await expect(option).toHaveAttribute("aria-selected", "true");
  await expect(input).toHaveAttribute("aria-activedescendant", await option.getAttribute("id"));
  if (query === "Cellpose") {
    await expect(role("option", "Cellpose-SAM original", list)).toBeVisible();
    await capture("search-cellpose");
  }
  await page.keyboard.press("Enter");
  await expect(input).toBeHidden();
  if (destination.endsWith(" tool")) await expect(role("combobox", destination)).toHaveText(label);
  else {
    const dialog = role("dialog", destination);
    await expect(dialog).toBeVisible();
    if (destination === "Model Zoo") {
      await expect(role("region", query === "Cellpose" ? label + " details" : "Model Zoo catalog", dialog)).toBeVisible();
      if (query === "Cellpose") {
        await dialog.locator("summary").filter({ hasText: "Memory & storage" }).click();
        await expect(dialog.locator("dd[aria-live=polite]")).toContainText("free now");
        await expect(dialog.getByText(/Cellpose memory allowance/)).toContainText("8 GiB");
        await capture("cellpose-resources");
        await role("button", "Open Cellpose-SAM v2 in Analyze", dialog).click();
        await expect(dialog).toBeHidden();
        // The native checkpoint check finishes after the panel opens on a fresh profile.
        await role("button", "Download verified checkpoint", page.locator(".cellpose-panel")).waitFor();
        const resources = role("region", "Segmentation resources");
        const allowance = role("combobox", "Cellpose memory allowance", resources);
        await expect(allowance).toBeEnabled();
        const previous = await allowance.inputValue();
        await allowance.selectOption(String(8 * 1024 ** 3));
        await expect(allowance).toHaveValue(String(8 * 1024 ** 3));
        await resources.locator("summary").filter({ hasText: "Estimated workspace" }).click();
        await expect(role("button", "Refresh estimate", resources)).toBeEnabled();
        await expect(resources).toContainText("The allowance covers image processing");
        await capture("cellpose-estimate");
        await allowance.selectOption(previous);
      } else {
        await checkModelList(dialog);
        await role("button", "Close Model Zoo", dialog).press("Enter");
      }
    } else await page.keyboard.press("Escape");
    await expect(dialog).toBeHidden();
  }
  report.searches[query] = label;
}

async function checkModelList(dialog) {
  report.stage = "Compare models by size";
  const list = role("radio", "List view", dialog);
  await list.click();
  const cards = dialog.locator(".model-zoo-list article");
  const sort = dialog.getByRole("button", { name: /^File size/ });
  const checkRows = async (count) => {
    await expect(cards).toHaveCount(count);
    await expect(cards.locator("img")).toHaveCount(count);
    const rows = await cards.evaluateAll(async articles => Promise.all(articles.map(async row => {
      const img = row.querySelector("img");
      await img.decode();
      const rect = img.getBoundingClientRect();
      return { id: row.dataset.modelId, width: rect.width, height: rect.height,
        overflow: row.scrollWidth - row.clientWidth, decoded: img.naturalWidth > 0 && !!img.alt };
    })));
    assert.ok(rows.every(row => row.decoded && row.width > 0 && row.height > 0 && row.overflow <= 1));
    return rows;
  };
  report.localModels = await checkRows(15);
  await sort.click();
  await expect(cards.first()).toHaveAttribute("data-model-id", "mindgrab");
  await capture("model-list-1280");
  await sort.click();
  await expect(cards.first()).toHaveAttribute("data-model-id", "cellpose-sam-v2");
  await resize(1440, 900);
  await checkRows(15);
  await capture("model-list-1440");
  await dialog.getByRole("radio", { name: /^Import results/i }).click();
  report.importModels = await checkRows(2);
  await expect(cards.last()).toHaveAttribute("data-model-id", "mesmer-multiplex-tissue");
  await dialog.getByRole("radio", { name: /^Runs in Loci/i }).click();
  await role("radio", "Tile view", dialog).click();
  await resize(1280, 800);
}

const points = [{ x: 41.5, y: 39.5 }, { x: 143.5, y: 91.5 }];
const label = "Synthetic distance";
async function draft(restore) {
  report.stage = restore ? "Cold restore" : "Keep draft";
  await shortcut("Meta+2");
  const panel = page.locator(".source-annotations"), coords = panel.locator(".annotation-coordinate-entry");
  const binding = panel.locator(".annotation-draft-binding"), field = panel.getByLabel("Annotation label");
  const checkPoint = n => expect(coords.getByRole("status")).toHaveText(
    n + " placed · Last point X " + points[n - 1].x + ", Y " + points[n - 1].y);
  if (restore) {
    await panel.locator(".annotation-kept-drafts > summary").click();
    await role("button", "Restore Distance, Z 1, T 1", panel).click();
  } else await role("button", "Distance", panel).click();
  await coords.locator("summary").press("Enter");
  if (!restore) {
    for (const [i, point] of points.entries()) {
      await coords.getByLabel("X (px)").fill(String(point.x));
      await coords.getByLabel("Y (px)").fill(String(point.y));
      await coords.getByLabel("Y (px)").press("Enter");
      await checkPoint(i + 1);
    }
    await field.fill(label);
    await expect(binding).toContainText("Current edits are session only.");
    await assert.rejects(fs.stat(draftFile), { code: "ENOENT" });
    await role("button", "Keep draft locally", panel).click();
  }
  await expect(binding).toHaveText("Unfinished draft, Z 1, T 1. Kept locally.");
  await expect(field).toHaveValue(label);
  await expect(role("button", "Save annotation", panel)).toBeEnabled();
  await checkPoint(2);
  const camera = await fit();
  await binding.scrollIntoViewIfNeeded();
  await capture(restore ? "draft-restored" : "draft-kept");
  if (restore) {
    await role("button", "Remove last point", panel).click();
    await checkPoint(1);
    await expect(binding).toContainText("Current edits are session only.");
  }
  return camera;
}

try {
  report.stage = "Synthetic study";
  await launch();
  const initial = await inspect();
  report.source_sha256 = initial.sourceSha256;
  await capture("single-image");
  await toolbox(1440, 900);
  await toolbox(1280, 800);
  await search("Cellpose", "Cellpose-SAM v2", "Model Zoo");
  await search("count nuclei", "2D nuclei", "Analyze tool");
  await search("Model Zoo", "Model Zoo", "Model Zoo");
  await search("MCP", "Connect an assistant", "Analyze tool");
  await search("CZI", "Convert image format", "View tool");
  await search("settings", "Settings", "Settings");
  await search("User guide", "User guide", "User manual");
  assert.deepEqual(await inspect(), initial);
  report.camera = await draft(false);
  await close();
  const kept = JSON.parse(await fs.readFile(draftFile, "utf8"));
  assert.equal(kept.length, 1);
  assert.equal(kept[0].revision, initial.revision);
  const saved = kept[0].draft;
  assert.deepEqual([saved.sourceId, saved.sourceSha256, saved.z, saved.t, saved.mode, saved.tool, saved.fields.label, saved.points],
    [initial.sourceId, initial.sourceSha256, 0, 0, "general", "line", label, points]);
  report.stage = "Reopen managed study";
  await launch(initial.title);
  assert.deepEqual(await inspect(), initial);
  assert.deepEqual(await draft(true), report.camera);
  assert.deepEqual(await inspect(), initial);
  await close();
  assert.deepEqual(JSON.parse(await fs.readFile(draftFile, "utf8")), kept, "Unkept edits replaced the saved draft");
  assert.equal(report.httpRequests, 0);
  assert.equal(report.rendererErrors, 0);
  report.stage = "Completed";
  report.passed = true;
} catch (error) {
  if (page && !page.isClosed()) await capture("failure").catch(() => {});
  throw error;
} finally {
  await close();
  await fs.rm(profile, { recursive: true, force: true });
  await fs.writeFile(path.join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
  console.log(output);
}
