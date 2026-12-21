import assert from "node:assert/strict";
import path from "node:path";
import { checkMacStoragePreflight } from "../../scripts/mac-storage-preflight.mjs";
import { fileMenuAction } from "./workbench-qa-helpers.mjs";

/** Exercise the same explicit catalog setup, storage inventory and reopening path as a researcher. */
export async function downloadFromZoo(page, zoo, output, { variant, storage, runtime = false, checkBackground = false, whileInBackground }) {
  const space = await checkMacStoragePreflight({
    workflow: "model-zoo-qa", profile: runtime ? "full" : "checkpoint", targetPath: output,
  });
  for (const message of space.messages) console.warn(message);
  if (variant) {
    const select = zoo.getByRole("combobox", { name: variant.label });
    await select.selectOption(variant.id);
    assert.equal(await select.inputValue(), variant.id);
  }
  const button = zoo.getByRole("button", { name: runtime ? "Set up model and runtime" : "Download model", exact: true });
  const failure = zoo.getByRole("alert");
  await button.or(failure).first().waitFor();
  assert.deepEqual(await failure.allTextContents(), []);
  const plan = await zoo.getByRole("region", { name: "Local setup" }).innerText();
  assert.match(plan, /download/);
  await page.screenshot({ path: path.join(output, "zoo-plan.png"), animations: "disabled" });
  await button.click();
  if (checkBackground || whileInBackground) {
    await zoo.getByRole("button", { name: "Cancel setup", exact: true }).waitFor();
    await zoo.getByRole("button", { name: "Close Model Zoo", exact: true }).click();
    await zoo.waitFor({ state: "hidden" });
    const background = page.getByRole("button", { name: /^Show .+ in Model Zoo$/ });
    await background.waitFor();
    await page.screenshot({ path: path.join(output, "zoo-background.png"), animations: "disabled" });
    await whileInBackground?.(background);
    await background.click();
    if (variant) assert.equal(await zoo.getByRole("combobox", { name: variant.label }).inputValue(), variant.id);
  }
  const installed = zoo.getByText("Installed on this computer", { exact: true });
  await installed.or(failure).first().waitFor({ timeout: runtime ? 600_000 : 300_000 });
  assert.deepEqual(await failure.allTextContents(), []);
  await installed.waitFor();
  await page.screenshot({ path: path.join(output, "zoo-installed.png"), animations: "disabled" });
  await zoo.getByRole("button", { name: "Model Zoo", exact: true }).click();
  await zoo.getByRole("button", { name: "On this computer", exact: true }).click();
  const inventory = zoo.getByRole("region", { name: "Model storage" });
  const entry = inventory.getByRole("button", { name: storage });
  await entry.waitFor();
  const summary = await inventory.innerText();
  assert.match(summary, /free on this drive/);
  await page.screenshot({ path: path.join(output, "zoo-storage.png"), animations: "disabled" });
  await entry.click();
  await installed.waitFor();
  if (variant) assert.equal(await zoo.getByRole("combobox", { name: variant.label }).inputValue(), variant.id);
  return { plan, summary };
}

export async function openAtlasAction(page, modelId, actionLabel, beforeLaunch) {
  await fileMenuAction(page, "Model Zoo…");
  const zoo = page.getByRole("dialog", { name: "Model Zoo", exact: true });
  if (["mesmer-multiplex-tissue", "n2v2-sem"].includes(modelId))
    await zoo.getByRole("radio", {name: /^Import results/}).click();
  await zoo.locator(`article[data-model-id="${modelId}"] .model-zoo-card__select`).click();
  const launch = zoo.getByRole("button", { name: actionLabel, exact: true });
  if (!(await launch.isVisible())) await zoo.getByText("Setup & workflow", {exact:true}).click();
  if (beforeLaunch) await beforeLaunch(zoo);
  await launch.click();
  await zoo.waitFor({ state: "hidden" });
}

/** Only the OS pickers are substituted. The renderer, IPC bridge and frozen engine stay live. */
export async function installAtlasPickers(app, opens, savePath) {
  await app.evaluate(({ dialog }, plan) => {
    const calls = globalThis.__lociModelQaDialogCalls = [];
    let saved = false;
    dialog.showOpenDialog = async (...args) => {
      const { title, properties } = args.at(-1);
      const pick = plan.opens.shift();
      if (pick?.title !== title || !properties.includes(pick.property ?? "openFile"))
        throw new Error(`Unexpected atlas file chooser: ${title}`);
      calls.push({ kind: "open", title });
      return { canceled: false, filePaths: [pick.file] };
    };
    dialog.showSaveDialog = async (...args) => {
      const { title } = args.at(-1);
      if (saved || !plan.savePath || title !== "Save research study as")
        throw new Error(`Unexpected atlas save chooser: ${title}`);
      saved = true;
      calls.push({ kind: "save", title });
      return { canceled: false, filePath: plan.savePath };
    };
  }, { opens, savePath });
}
