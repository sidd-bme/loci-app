/** macOS arm64 packaged welcome-screen coverage. No study, dataset or downloads. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { resolvePackagedAppLayout } from "../../scripts/packaged-qa-platform.mjs";
import { close, inside, launch, projectRoot, requiredPath, sha256 } from "./research-model-workbench.qa.mjs";

assert.equal(process.platform, "darwin");
assert.equal(process.arch, "arm64");
const read = async file => JSON.parse(await fs.readFile(file, "utf8"));
const manifest = await read(path.join(projectRoot, "desktop/src/shared/specialists.json"));
const guide = await read(path.join(projectRoot, "engine/src/loci_engine/model_guide.json"));
const localProfiles = guide.filter(entry => entry.execution === "local").map(entry => entry.id);
const expected = [
  "cellpose-sam-v2", "cellpose-sam", "micro-sam-vit-t-lm", "micro-sam-vit-b-lm", "micro-sam-vit-l-lm",
  "micro-sam-vit-t-em-organelles", "micro-sam-vit-b-em-organelles", "micro-sam-vit-l-em-organelles",
  "stardist-2d-versatile-fluo", "stardist-2d-paper-dsb2018", "puma-tissue-cpu", "livecell-phase-contrast",
  "mouse-embryo-live-3d", "plantseg-ovules-ds1x", "instanseg-fluorescence", "dynacell-ipsc-nucleus",
  "care-planaria-3d", "organoidtracker-2", "mindgrab", "stardist-tapenade-3d", "spotiflow-fluo-live",
  "spotiflow-general", "spotiflow-hybiss", "spotiflow-synth-complex",
  "spotiflow-smfish-3d", "spotiflow-synth-3d", ...Object.keys(manifest),
];
// Only compare variants that use the same real specimen. Derive the
// expectation from the actual files, independently of the renderer.
const examples = path.join(projectRoot, "desktop/src/renderer/model-zoo/examples");
const fields = new Map();
for (const id of expected) {
  const credit = await read(path.join(examples, id, "credit.json"));
  if (credit.kind === "prediction") {
    const digest = await sha256(path.join(examples, id, "original.webp"));
    assert.equal(digest, credit.files?.["original.webp"]?.sha256 ?? credit.viewFilesSha256?.["original.webp"], id);
    fields.set(id, credit.sourceUrl + "#" + digest);
  }
}
const stains = ["stardist-2d-versatile-he", "instanseg-brightfield-nuclei"];
const requested = requiredPath("LOCI_QA_OUTPUT_ROOT");
const output = path.join(await fs.realpath(path.dirname(requested)), path.basename(requested));
const bundle = await fs.realpath(requiredPath("LOCI_PACKAGED_APP"));
assert.ok(!inside(bundle, output) &&
  (!inside(projectRoot, output) || inside(path.join(projectRoot, ".loci/evidence"), output)));
const { executable: executablePath, resourcesDir, worker, asar } = resolvePackagedAppLayout(bundle);
const build = JSON.parse(await fs.readFile(path.join(resourcesDir, "loci-build-identity.json"), "utf8"));
assert.equal(build.sourceRevision, process.env.LOCI_QA_SOURCE_COMMIT);
assert.equal(build.sourceDirty, false);
await fs.mkdir(output, { mode: 0o700 });
const profile = path.join(output, "fresh");
const report = { build, worker: await sha256(worker), asar: await sha256(asar), status: "failed", choices: [] };
const { app, page } = await launch(profile, [], { executablePath });
const shot = name => page.screenshot({ path: path.join(output, name + ".png"), animations: "disabled", scale: "css" });
try {
  assert.equal(await fs.realpath(await app.evaluate(({ app }) => app.getPath("userData"))), profile);
  await page.getByRole("button", { name: /Model Zoo/ }).first().click();
  const zoo = page.getByRole("dialog", { name: "Model Zoo", exact: true });
  const button = name => zoo.getByRole("button", { name, exact: true });
  const entries = zoo.locator("article[data-model-id]");
  await entries.first().waitFor();
  const ids = await entries.evaluateAll(els => els.map(e => e.dataset.modelId));
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.length >= 15 && ids.length < localProfiles.length);
  assert.ok(ids.every(id => localProfiles.includes(id)));
  assert.ok(ids.includes("bioimageio-nuclei-boundary-onnx"));
  await shot("gallery");
  const card = id => zoo.locator(`article[data-model-id="${id}"]`);
  const revealed = zoo.locator('.model-zoo-reveal[data-ready="true"]');
  for (const id of ["puma-tissue-cpu", "livecell-phase-contrast"]) {
    const item = card(id);
    await item.scrollIntoViewIfNeeded();
    await item.hover();
    if (!await page.evaluate(() => matchMedia("(prefers-reduced-motion: reduce)").matches)) {
      await revealed.waitFor();
      await item.locator(".model-zoo-reveal").evaluate(el =>
        Promise.all([...el.querySelectorAll("img")].map(img => img.decode())));
    }
    await item.locator(".model-zoo-card__layer-toggle").click();
    assert.equal(await item.getAttribute("data-preview-layer"), "original");
    assert.equal(await item.locator(".model-zoo-reveal").count(), 0);
    await item.locator(".model-zoo-card__layer-toggle").click();
    assert.equal(await item.getAttribute("data-preview-layer"), "overlay");
    await item.locator("img.model-zoo-card__img").evaluate(image => image.decode());
    await shot(id);
  }
  const layout = name => zoo.getByRole("radio", { name, exact: true }).click();
  await layout("List view");
  assert.deepEqual((await entries.evaluateAll(els => els.map(el => el.dataset.modelId))).sort(),
    [...localProfiles].sort());
  await card("puma-tissue-cpu").hover();
  assert.equal(await zoo.locator(".model-zoo-reveal").count(), 0);
  await shot("list");
  await layout("Tile view");
  for (const id of ids) {
    if (id === "bioimageio-nuclei-boundary-onnx") continue; // Installed into an open study.
    await zoo.locator(`article[data-model-id="${id}"] .model-zoo-card__select`).click();
    const variant = zoo.locator(".model-zoo-variant select");
    const options = await variant.count()
      ? await variant.locator("option").evaluateAll(els => els.map(e => e.value))
      : [null];
    for (const option of options) {
      if (option) await variant.selectOption(option);
      const setup = zoo.getByRole("region", { name: "Local setup" });
      const action = setup.getByRole("button", { name: /^(Download model|Set up model and runtime)$/ });
      await action.waitFor();
      const choice = option ?? id;
      assert.ok(await action.isEnabled(), choice);
      const overflow = await zoo.evaluate(el =>
        [el, ...el.querySelectorAll(".model-library-body,.model-zoo-detail__intro,.zoo-setup")]
          .some(x => x.scrollWidth > x.clientWidth + 1));
      assert.equal(overflow, false, choice);
      const peers = stains.includes(choice) ? stains : options;
      const peerIds = peers.filter(other => other && other !== choice &&
        fields.has(choice) && fields.get(other) === fields.get(choice));
      const compare = zoo.getByRole("combobox", { name: "Compare with another example" });
      assert.equal(await compare.count(), Number(peerIds.length > 0), choice);
      if (peerIds.length) {
        const stage = zoo.locator("figure.model-zoo-detail-stage");
        const baseline = await stage.locator('img[data-layer="overlay"]').getAttribute("src");
        assert.ok(baseline);
        assert.equal(await compare.inputValue(), "");
        assert.deepEqual((await compare.locator("option").evaluateAll(els => els.map(e => e.value))).sort(),
          ["", ...peerIds].sort());
        for (const peer of peerIds) {
          await compare.selectOption(peer);
          await stage.getByRole("slider").waitFor();
          assert.equal(await stage.getAttribute("data-reference-id"), peer);
          assert.match(await stage.getAttribute("data-aligned-geometry"), /^\d+x\d+$/);
          assert.equal(await stage.locator('img[data-layer="overlay"]').getAttribute("src"), baseline);
          assert.notEqual(await stage.locator('img[data-layer="reference"]').getAttribute("src"), baseline);
          if (option) assert.equal(await variant.inputValue(), choice);
          assert.equal(await stage.evaluate(el => el.scrollWidth > el.clientWidth + 1), false);
          if (choice === "spotiflow-hybiss" && peer === "spotiflow-general") await shot("compare-spots");
        }
        await compare.selectOption({ value: "" });
        await stage.getByRole("slider").waitFor();
        assert.equal(await stage.locator('img[data-layer="reference"]').count(), 0);
      }
      report.choices.push({ id: choice, comparedWith: peerIds, setup: await setup.innerText() });
      if (["spotiflow-hybiss", "stardist-2d-paper-dsb2018"].includes(choice)) await shot(choice);
    }
    await button("Model Zoo").click();
  }
  assert.deepEqual(report.choices.map(c => c.id).sort(), expected.sort());
  await zoo.getByRole("radio", { name: /^Import results/ }).click();
  assert.deepEqual((await entries.evaluateAll(els => els.map(e => e.dataset.modelId))).sort(),
    ["mesmer-multiplex-tissue", "n2v2-sem"]);
  for (const card of await entries.all()) {
    await card.locator(".model-zoo-card__select").click();
    await button("Model Zoo").waitFor();
    assert.equal(await zoo.locator(".zoo-setup").count(), 0);
    await button("Model Zoo").click();
  }
  await button("On this computer").click();
  await button("Import model…").waitFor();
  await shot("empty-storage");
  assert.deepEqual(await page.evaluate(() => window.lociSetup.downloads()), []);
  report.storage = await page.evaluate(() => window.lociSetup.storage());
  assert.deepEqual(report.storage.items, []);
  assert.equal(report.storage.incomplete, false);
  report.status = "passed";
} catch (e) {
  report.error = String(e);
  await shot("failure").catch(() => {});
  throw e;
} finally {
  await close(app);
  await fs.writeFile(path.join(output, "report.json"), JSON.stringify(report, null, 2) + "\n");
}
