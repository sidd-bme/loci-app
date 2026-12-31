import assert from "node:assert/strict";

// Keep the named-study assertion distinct from managed session autosave and draft recovery.
export const savedStudyLabel = "Records saved locally";

/** Labelled results suppress the idle "0 drawn points" line. Check the clear
 *  action as well, so a missing drawing control cannot pass as an empty draft. */
export async function correctionDraftPointCount(page) {
  const panel = page.locator(".research-correction");
  const clear = panel.getByRole("button", { name: "Clear drawn points", exact: true });
  await clear.waitFor({ state: "visible" });
  await panel.getByRole("status").filter({ hasText: /^Loading selected plane…$/ }).waitFor({ state: "detached" });
  assert.ok(await panel.getByLabel("Correction tool", { exact: true }).isEnabled());
  const line = panel.getByText(/\b\d+\s+drawn points?$/);
  const count = await line.count()
    ? Number((await line.innerText()).match(/\b(\d+)\s+drawn points?$/)?.[1]) : 0;
  assert.ok(Number.isSafeInteger(count));
  assert.equal(await clear.isDisabled(), count === 0);
  return count;
}

/** Add first, then remove. The final measurement channel is required. */
export async function setRawMeasurements(page, indexes) {
  const group = page.getByRole("group", { name: "Raw measurement channels", exact: true });
  await group.waitFor();
  const fixed = group.locator("[data-channel]");
  if (await fixed.count()) {
    assert.deepEqual(indexes, [Number(await fixed.getAttribute("data-channel"))]);
    return;
  }
  const inputs = group.getByRole("checkbox");
  for (const index of indexes) await inputs.nth(index).check();
  for (const [index, box] of (await inputs.all()).entries()) {
    if (!indexes.includes(index)) await box.uncheck();
  }
  assert.deepEqual(await inputs.evaluateAll(boxes => boxes.filter(box => box.checked).map(box => Number(box.value))), indexes);
}

/** Poll awaited IPC snapshots; waitForFunction treats an async predicate as truthy. */
export async function waitForSnapshot(page, predicate, label, timeout = 30_000) {
  const deadline = performance.now() + timeout;
  let snapshot;
  while (performance.now() < deadline) {
    snapshot = await page.evaluate(() => window.lociResearch.getSnapshot());
    if (predicate(snapshot)) return snapshot;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${label}; ${snapshot?.results?.length ?? 0} results available.`);
}

/** Resolve the exact source before using its row so compact display text can truncate. */
export async function sourceRowByName(page, name) {
  const snapshot = await waitForSnapshot(page, (state) => state?.sources?.some((source) => source.name === name), name);
  const matches = snapshot.sources.filter((source) => source.name === name);
  assert.equal(matches.length, 1, `Expected exactly one fixture source named ${name}`);
  const row = page.locator(`.research-sources button[data-source-id="${matches[0].id}"]`);
  await row.waitFor({ state: "visible" });
  const labelledFilename = await row.evaluate((element) => {
    const tooltip = element.dataset.lociHelp ?? element.title;
    return element.getAttribute("aria-label") ??
      tooltip.replace(/ · \d+ C \/ \d+ Z$/, "").split(/[\\/]/).at(-1);
  });
  assert.equal(labelledFilename, name, "The exact source row must expose the original filename.");
  return row;
}

const toolGroup = {
  Display: "View", Annotate: "Annotate", Epidermis: "Annotate", Correction: "Annotate", Analyze: "Analyze",
  "3D nuclei": "Analyze", "Detected points": "Analyze", Process: "Analyze", Workflow: "Analyze", Model: "Analyze", Quantify: "Analyze", Temporal: "Analyze",
  Registration: "Analyze", Population: "Results", Density: "Results", Info: "Results", Study: "Results",
};
const advancedLabel = { Agent: "Connect an assistant", Remote: "Remote compute",
  Portability: "Import & share results", "Vendor import": "Convert image format" };
const toolLabel = { Display: "Image & channels", Annotate: "Draw & measure", Epidermis: "Epidermal thickness", Correction: "Edit labels & ROIs",
  "3D nuclei": "3D nuclei", "Detected points": "Detected points", Analyze: "Segment & measure", Process: "Preprocess", Workflow: "Workflow builder", Model: "Use a model", Quantify: "Fluorescence & field assay",
  Temporal: "Track over time", Registration: "Register & resample", Population: "Statistics & objects", Density: "Spatial donor density", Info: "Details & export", Study: "Study & batch" };

/** Exercise the same task-group and search controls available to a researcher. */
// The first selection opens directly from the measurement list. The inspector
// retains the current method when returning to the same source.
export async function selectMeasurement(page, label) {
  const list = page.getByRole("group", { name: "Measurements", exact: true });
  const current = page.getByRole("combobox", { name: "Measurement method", exact: true });
  await list.or(current).first().waitFor();
  if (await list.isVisible()) await list.getByRole("button", { name: label, exact: true }).click();
  else await current.selectOption({ label });
  await current.waitFor();
  if (await current.locator("option:checked").innerText() !== label) throw new Error(`Did not open ${label}`);
}

export async function selectWorkbenchTool(page, tool, studySection = "Batch") {
  // Clicking a different tool normally blurs and commits a numeric draft. Do
  // that before Escape: sending Escape into a still-focused field discards it.
  const editable = page.locator('input:focus, textarea:focus, select:focus, [contenteditable="true"]:focus');
  if (await editable.count()) await editable.press("Tab");
  // Dismiss a tip or open chooser through the same keyboard route as a user.
  // Long engine operations can leave the pointer over another control's help.
  await page.keyboard.press("Escape");
  if (advancedLabel[tool]) {
    await page.getByRole("button", { name: "Search all tools", exact: true }).click();
    await page.getByRole("combobox", { name: "Search all tools", exact: true }).fill(advancedLabel[tool]);
    await page.getByRole("option", { name: advancedLabel[tool], exact: true }).click();
  } else {
    const group = toolGroup[tool];
    assert.ok(group, `Unknown workbench tool: ${tool}`);
    await page.getByRole("navigation", { name: "Task groups" }).getByRole("button", { name: group, exact: true }).click();
    await page.getByRole("combobox", { name: `${group} tool`, exact: true }).click();
    await page.getByRole("listbox", { name: `${group} tool`, exact: true })
      .getByRole("option", { name: toolLabel[tool], exact: true }).click();
  }
  if (tool === "Display") await revealAnalysisRegion(page);
  if (tool === "Study") {
    await selectStudySection(page, studySection);
  }
}

/** Choose an ordinary result section explicitly; indexed results retain their dedicated inspector. */
export async function selectResultSection(page, section, kind = "ordinary", { bundle = section === "Export" } = {}) {
  assert.ok(["Details", "Export"].includes(section), `Unknown result section: ${section}`);
  assert.ok(["ordinary", "indexed"].includes(kind), `Unknown result interface: ${kind}`);
  const controls = page.getByRole("group", { name: "Result sections", exact: true });
  if (kind === "indexed") {
    assert.equal(await controls.count(), 0, "Indexed results must retain the dedicated inspector");
    await page.getByRole("region", { name: "Large result objects", exact: true }).waitFor({ state: "visible" });
    return;
  }
  await controls.waitFor({ state: "visible" });
  const button = controls.getByRole("button", { name: section, exact: true });
  if (await button.getAttribute("aria-pressed") !== "true") await button.click();
  assert.equal(await button.getAttribute("aria-pressed"), "true", `${section} section was not selected`);
  const panel = page.getByRole("region", { name: section === "Details" ? "Result details" : "Export result data", exact: true });
  await panel.waitFor();
  if (bundle) {
    const collapsed = panel.locator("details:not([open]) > summary").filter({ hasText: /^Result bundle$/ });
    if (await collapsed.count()) await collapsed.click();
  }
}

/** Legacy batch journeys explicitly choose their task in the study workspace. */
export async function selectStudySection(page, section) {
  await page.getByRole("tablist", { name: "Study sections", exact: true })
    .getByRole("tab", { name: section, exact: true }).click();
  await page.getByRole("tabpanel", { name: section, exact: true }).waitFor();
  // Batch keeps the less common run comparison controls collapsed by default.
  if (section === "Batch") for (const details of await page.getByRole("tabpanel", { name: section, exact: true }).locator("details.study-analysis-section").all()) {
    if (!(await details.evaluate((element) => element.open))) await details.locator(":scope > summary").click();
  }
}

export async function revealAnalysisRegion(page) {
  const details = page.locator("details.analysis-region-settings");
  if (await details.count() && !(await details.evaluate((element) => element.open)))
    await details.locator(":scope > summary").click();
}

export async function revealExternalLabels(page) {
  const details = page.locator("details.external-labels-disclosure")
    .filter({ has: page.getByText("Import existing labels", { exact: true }) });
  if (!(await details.evaluate((element) => element.open))) await details.locator(":scope > summary").click();
}

export async function createEmptyStudy(page) {
  await page.getByRole("button", { name: "New empty study", exact: true }).click();
}

export async function fileMenuAction(page, name) {
  const action = page.getByRole("button", { name, exact: true });
  const visible = action.filter({ visible: true }).first();
  const menu = page.locator("details.workbench-file-menu").filter({ visible: true });
  // A fresh window can exist while both the Welcome screen and its workbench are mounting.
  await visible.or(menu).first().waitFor({ state: "visible" });
  if (await visible.isVisible()) return visible.click();
  if (!(await menu.evaluate((element) => element.open))) await menu.locator(":scope > summary").click();
  await menu.getByRole("button", { name, exact: true }).click();
}

// A Playwright context route also intercepts local file loads after an
// intentional renderer crash. Keep the offline check in Electron so a
// replacement renderer can actually load the packaged application.
export async function guardDetachedNetwork(application) {
  await application.evaluate(({ app, session }) => {
    globalThis.__detachedNetworkAttempts = 0;
    function guard(target) {
      target.webRequest.onBeforeRequest((request, respond) => {
        const cancel = /^(?:https?|wss?):/iu.test(request.url);
        if (cancel) globalThis.__detachedNetworkAttempts++;
        respond({ cancel });
      });
    }
    guard(session.defaultSession);
    app.on("session-created", guard);
  });
  return async () => {
    assert.equal(await application.evaluate(() => globalThis.__detachedNetworkAttempts), 0,
      "Unexpected renderer network request");
  };
}

export async function setVolumeDetailsOpen(scope, open = true) {
  const details = scope.locator("details.raw-volume-rendering-detail");
  if ((await details.getAttribute("open") !== null) !== open)
    await details.locator(":scope > summary").click();
}

export async function setSelectionField(page, label, value) {
  const input = page.getByLabel(label, { exact: true });
  if (!(await input.count()) && ["Z", "T"].includes(label)) {
    assert.equal(Number(value), 0, `Absent ${label} axis only accepts its single zero-based plane`);
    const dimension = await page.evaluate(async (axis) => {
      const snapshot = await window.lociResearch.getSnapshot();
      const name = document.querySelector('[aria-label="Active image"]')?.textContent;
      const source = snapshot.sources.find((item) => item.name === name);
      return source?.metadata.dimensions?.[axis];
    }, label.toLowerCase());
    assert.equal(dimension, 1, `Absent ${label} control must correspond to one verified plane`);
    return;
  }
  await input.fill(String(value));
  await input.press("Enter");
}
