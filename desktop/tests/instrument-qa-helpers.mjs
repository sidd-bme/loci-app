/** Shared fixture grants, binary identity and viewport checks for Data Analysis. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import { resolvePackagedAppLayout } from "../../scripts/packaged-qa-platform.mjs";
import { inside, plainFile, projectRoot, requiredPath, sha256 } from "./research-model-workbench.qa.mjs";

export async function prepareInstrument(source, hashes) {
  const bundle = await fs.realpath(requiredPath("LOCI_PACKAGED_APP"));
  const { executable: executablePath, resourcesDir, worker } = resolvePackagedAppLayout(bundle);
  const build = JSON.parse(await fs.readFile(path.join(resourcesDir, "loci-build-identity.json"), "utf8"));
  assert.equal(build.sourceRevision, process.env.LOCI_QA_SOURCE_COMMIT);
  assert.equal(build.sourceDirty, false);
  const request = requiredPath("LOCI_QA_OUTPUT_ROOT");
  const output = path.join(await fs.realpath(path.dirname(request)), path.basename(request));
  assert.ok(!inside(bundle, output) && !inside(projectRoot, output));
  await fs.mkdir(output, { mode: 0o700 });
  for (const [leaf, identity] of Object.entries(hashes)) {
    const file = path.join(source, leaf);
    await plainFile(file, leaf); assert.equal(await sha256(file), identity);
    await fs.copyFile(file, path.join(output, leaf), fs.constants.COPYFILE_EXCL);
  }
  const cli = async (...args) => JSON.parse((await promisify(execFile)(worker, ["--loci", "--json", "instrument", ...args],
    { timeout: 60000, maxBuffer: 4 * 1024 * 1024 })).stdout);
  const results = { build, status: "running", stage: "open", hashes, worker: await sha256(worker),
    asar: await sha256(path.join(resourcesDir, "app.asar")), errors: [], remote: 0, images: {} };
  function observe(win) {
    win.setDefaultTimeout(15000);
    win.on("pageerror", e => results.errors.push(e.message));
    win.on("request", req => { if (/^https?:/.test(req.url())) results.remote++; });
  }
  async function capture(win, name) {
    const file = path.join(output, name + ".png");
    await win.screenshot({ path: file, scale: "css" });
    results.images[name] = await sha256(file);
  }
  return { build, output, cli, observe, capture, results, executablePath };
}

export const button = (parent, name) => parent.getByRole("button", { name, exact: true });
export async function fitData(app, data, width, height) {
  const size = await app.evaluate(({ BrowserWindow, screen }, [width, height]) => {
    const win = BrowserWindow.getAllWindows().find(w => w.getTitle().startsWith("Data Analysis"));
    const area = screen.getDisplayMatching(win.getBounds()).workArea;
    win.setBounds({ x: area.x, y: area.y, width: Math.min(width, area.width), height: Math.min(height, area.height) });
    return win.getContentSize();
  }, [width, height]);
  await data.waitForFunction(([w, h]) => innerWidth === w && innerHeight === h, size);
  await data.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  assert.deepEqual(await data.evaluate(() => [...document.querySelectorAll(".instrument,.instrument-bar,.instrument-main,.instrument-evidence,.trace-tools,.evidence-body")]
    .filter(e => e.clientWidth + 1 < e.scrollWidth).map(el => el.className)), []);
}
