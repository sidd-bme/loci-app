import { fileMenuAction } from "./workbench-qa-helpers.mjs";

export async function openAtlasAction(page, modelId, actionLabel) {
  await fileMenuAction(page, "Model Zoo…");
  const zoo = page.getByRole("dialog", { name: "Model Zoo", exact: true });
  if (["mesmer-multiplex-tissue", "n2v2-sem"].includes(modelId))
    await zoo.getByRole("radio", {name: /^Import results/}).click();
  await zoo.locator(`article[data-model-id="${modelId}"] .model-zoo-card__select`).click();
  const launch = zoo.getByRole("button", { name: actionLabel, exact: true });
  if (!(await launch.isVisible())) await zoo.getByText("Setup & workflow", {exact:true}).click();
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
