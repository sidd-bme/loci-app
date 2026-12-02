import { fileMenuAction } from "./workbench-qa-helpers.mjs";

export async function openAtlasAction(page, modelId, actionLabel) {
  await fileMenuAction(page, "Model Zoo…");
  const zoo = page.getByRole("dialog", { name: "Model Zoo", exact: true });
  await zoo.locator(`article[data-model-id="${modelId}"] .model-zoo-card__select`).click();
  await zoo.getByRole("button", { name: actionLabel, exact: true }).click();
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
