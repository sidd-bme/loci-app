import assert from "node:assert/strict";

export async function checkZooLayouts(app, page, zoo, capture) {
  const zoom = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.getZoomFactor());
  const width = await page.evaluate(() => window.innerWidth);
  const setZoom = value => app.evaluate(({ BrowserWindow }, factor) => {
    BrowserWindow.getAllWindows()[0].webContents.setZoomFactor(factor);
  }, value);
  const layouts = [];
  try {
    for (const [target, columns] of [[840, 2], [570, 1]]) {
      await setZoom(zoom * width / target);
      await page.waitForFunction(goal => Math.abs(window.innerWidth - goal) <= 6, target);
      const geometry = await zoo.evaluate(root => {
        const grid = root.querySelector(".model-library-grid");
        const box = root.getBoundingClientRect();
        return { width: innerWidth, columns: getComputedStyle(grid).gridTemplateColumns.split(" ").length,
          dialogWidth: box.width, gridOverhang: grid.scrollWidth - grid.clientWidth };
      });
      assert.equal(geometry.columns, columns);
      assert.ok(geometry.dialogWidth <= geometry.width && geometry.gridOverhang <= 1);
      layouts.push(geometry);
      if (columns === 1) await capture("07b-model-zoo-compact", { nativeWindow: true });
    }
  } finally {
    await setZoom(zoom);
    await page.waitForFunction(original => Math.abs(window.innerWidth - original) <= 2, width);
  }
  return layouts;
}

export async function checkZooDestinations(page) {
  const opened = [];
  const destinations = [
    ["cellpose-sam-v2", "Open Cellpose-SAM v2 in Analyze"],
    ["cellpose-sam", "Open original Cellpose-SAM in Analyze"],
    ["micro-sam-vit-b-lm", "Open μSAM handoff in Analyze"],
    ["stardist-2d-versatile-fluo", "Run on this plane"],
    ["bioimageio-nuclei-boundary-onnx", "Open Use a model in Analyze"],
    ["puma-tissue-cpu", "Open Epidermis model"],
  ];
  for (const [modelId, label] of destinations) {
    const file = page.locator("details.workbench-file-menu");
    await file.locator(":scope > summary").click();
    await file.getByRole("button", { name: "Model Zoo…", exact: true }).click();
    const zoo = page.getByRole("dialog", { name: "Model Zoo", exact: true });
    const cardId = modelId === "cellpose-sam" ? "cellpose-sam-v2" : modelId;
    await zoo.locator('article[data-model-id="' + cardId + '"] .model-zoo-card__select').click();
    if (modelId === "cellpose-sam") {
      await zoo.getByRole("combobox", { name: "Cellpose checkpoint" }).selectOption(modelId);
      await zoo.getByRole("slider", { name: "Original and overlay comparison split" }).waitFor();
    }
    if (modelId === "micro-sam-vit-b-lm") await zoo.getByText("Setup & workflow", {exact:true}).click();
    const launch = zoo.getByRole("button", { name: label, exact: true });
    await launch.click();
    await zoo.waitFor({ state: "hidden" });
    if (modelId === "cellpose-sam-v2" || modelId === "cellpose-sam") {
      assert.equal(await page.getByRole("combobox", { name: "Segmentation model", exact: true }).inputValue(), modelId);
    } else if (modelId === "micro-sam-vit-b-lm") {
      await page.getByRole("button", { name: "Export native TIFF for μSAM", exact: true }).waitFor();
    } else if (modelId === "stardist-2d-versatile-fluo") {
      await page.getByRole("region", { name: "StarDist 2D nuclei", exact: true }).waitFor();
    } else if (modelId === "bioimageio-nuclei-boundary-onnx") {
      await page.getByRole("heading", { name: /no model packages in this study|^use a model$/iu }).first().waitFor();
    } else {
      await page.getByRole("region", { name: "Epidermis tissue model", exact: true }).waitFor();
    }
    opened.push({ model_id: modelId, action: label });
  }
  return opened;
}
