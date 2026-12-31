/** Native Visium HD journey, restricted to 10x mouse small intestine 3.0.0. */
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { _electron } from "playwright";
import { sessionConfiguration } from "./agent-sessions.qa.mjs";
import { skipFreshSetup } from "./settings-qa-helpers.mjs";
import { fileMenuAction, selectWorkbenchTool, waitForSnapshot } from "./workbench-qa-helpers.mjs";

const { root, executable, platform, worker, asar, sourceCommit, buildFile } = sessionConfiguration(process.env);
assert.equal(platform, "darwin");
const run = promisify(execFile);
const file = process.env.LOCI_QA_VISIUM_HD;
const expected = "09429612d975f3bb48091b4742884f6edd24117dd37e6e3db97fd025e0ac2753";
const gene = "ENSMUSG00000025515";
const digest = async name => {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(name)) hash.update(chunk);
  return hash.digest("hex");
};
assert.ok(file && path.isAbsolute(file));
assert.equal(await digest(file), expected);
const build = JSON.parse(await fs.readFile(buildFile, "utf8"));
assert.equal(build.sourceRevision, sourceCommit);
assert.equal(build.sourceDirty, false);
await fs.mkdir(root, { recursive: true, mode: 0o700 });
const folder = await fs.mkdtemp(path.join(root, "region-"));
console.log(folder);
const dest = name => path.join(folder, name);
const receipt = { sourceCommit, build, input: expected, worker: await digest(worker), asar: await digest(asar),
  errors: [], remote: [], dialogs: [], checks: [], screens: {}, stage: "start" };
const source = dest("Visium_HD_Mouse_Small_Intestine_feature_slice.h5");
const study = dest("Intestine.loci-study"), archive = dest("Study.zip"), restored = dest("Restored.loci-study");
const store = dest("Muc2.zarr"), csv = dest("Muc2.csv");
const env = { ...process.env, TMPDIR: dest("tmp"), LOCI_MODEL_HOME: dest("models") };
await fs.mkdir(env.TMPDIR, { mode: 0o700 });
for (const key of ["PYTHONPATH","ELECTRON_RUN_AS_NODE","LOCI_ENGINE_PATH","LOCI_ENGINE_RESOURCE"]) delete env[key];
const button = (page, name) => page.getByRole("button", { name, exact: typeof name === "string" });
const click = (page, name) => button(page, name).click();
let app, main, view;
function observe(page) {
  page.setDefaultTimeout(20000);
  page.on("pageerror", e => receipt.errors.push(e.message));
  page.on("request", req => { if (/^https?:/.test(req.url())) receipt.remote.push(req.url()); });
}
async function shot(name, page = view) {
  const out = dest(name + ".png");
  await page.screenshot({ path: out, scale: "css" });
  receipt.screens[name] = await digest(out);
}
async function launch(profile) {
  receipt.stage = profile;
  app = await _electron.launch({ executablePath: executable, cwd: folder, env, timeout: 90000,
    args: ["--user-data-dir=" + dest(profile), "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"] });
  main = await app.firstWindow();
  observe(main);
  await app.evaluate(({ dialog, screen, BrowserWindow }) => {
    const { x, y, width, height } = screen.getPrimaryDisplay().workArea;
    BrowserWindow.getAllWindows()[0].setBounds({ x, y, width: Math.min(1250,width), height: Math.min(880,height) });
    const trace = globalThis.regionQa = { queue: [], seen: [] };
    for (const kind of ["open","save","confirm"]) {
      const method = { open: "showOpenDialog", save: "showSaveDialog", confirm: "showMessageBox" }[kind];
      dialog[method] = async (...args) => {
        const item = trace.queue.shift(), options = args.at(-1);
        const title = options.title ?? options.message;
        trace.seen.push({ kind, title });
        if (item?.kind !== kind || !title.startsWith(item.title)) throw new Error("Unexpected dialog " + title);
        if (kind === "confirm") {
          if (options.cancelId !== 0 || (title.includes("portable study") && options.defaultId !== 0))
            throw new Error("Unsafe default");
          return { response: item.value };
        }
        return kind === "save" ? { canceled: false, filePath: item.value } : { canceled: false, filePaths: [item.value] };
      };
    }
  });
  await main.locator("main.image-first-empty").waitFor();
  await skipFreshSetup(main, "full");
}
async function pick(kind,title,value) {
  await app.evaluate((_,item) => globalThis.regionQa.queue.push(item), {kind,title,value});
}
async function stop(failed = false) {
  if (!app) return;
  const current = app;
  app = undefined;
  try {
    const state = await current.evaluate(() => globalThis.regionQa);
    receipt.dialogs.push(...state.seen);
    if (!failed) assert.deepEqual(state.queue, []);
  } finally {
    if (failed) await current.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().forEach(w => w.destroy())).catch(() => {});
    await current.close();
    main = view = undefined;
  }
}
async function openMolecular(saved = false) {
  const opened = app.waitForEvent("window");
  if (saved) await click(main, "Review saved fields");
  else await fileMenuAction(main, "Open molecular data…");
  view = await opened;
  observe(view);
  await view.getByRole("main", {name:"Molecular data"}).waitFor();
  assert.ok(await view.evaluate(() => window.lociMolecular && !window.lociResearch));
  assert.ok(await app.evaluate(({BrowserWindow,screen}) => {
    const windows = BrowserWindow.getAllWindows();
    return windows.length === 2 && windows.every(w => !w.isModal() && w.isEnabled() &&
      screen.getDisplayMatching(w.getBounds()).id === screen.getPrimaryDisplay().id);
  }));
}
async function resize(width, height, theme = "graphite", textSize = "standard") {
  const handle = await app.browserWindow(view);
  await handle.evaluate((win, dims) => win.setSize(...dims), [width, height]);
  await handle.dispose();
  await main.evaluate(prefs => localStorage.setItem("loci.preferences.v1",JSON.stringify(prefs)), {theme, textSize});
  await view.waitForFunction(theme => document.documentElement.dataset.theme === theme, theme);
  await view.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
  const overflow = await view.locator(".molecular,.hd-inspector,.hd-counts,.hd-workspace,.hd-actions,.hd-toolbar,.hd-workspace button").evaluateAll(nodes =>
    nodes.filter(n => n.scrollWidth > n.clientWidth + 1).map(n => n.className || n.innerText));
  assert.deepEqual(overflow, []);
}
async function numbers() {
  await button(view,/^2 µm/).waitFor();
  return view.locator(".hd-counts button").evaluateAll(rows =>
    rows.map(row => Array.from(row.children, cell => Number(cell.textContent.replaceAll(",", "").split(" ")[0]))));
}
const totals = [[2,19743,4359,6609],[8,1311,1063,6890],[16,329,308,6622]];
async function start() {
  await launch("native");
  await pick("save", "Create research study", study);
  await click(main, "New empty study");
  await waitForSnapshot(main, s => s?.project, "new study");
  await pick("open", "Open molecular data", source);
  const began = performance.now();
  await openMolecular();
  const search = view.getByRole("combobox", { name: "Gene" });
  await search.waitFor({ timeout: 60000 });
  receipt.openMs = Math.round(performance.now() - began);
  await shot("01-section");
  await search.fill("Muc2");
  await search.press("Enter");
  await button(view, "Inspect region").waitFor();
  await shot("02-distribution");
  const map = view.getByLabel(/Tissue map/);
  await map.click({ position: { x: 118, y: 143 } });
  await map.press("ArrowRight");
  await click(view, "Edit bounds");
  const box = { X:"1482", Y:"1606", Width:"185", Height:"138" };
  for (const [name, value] of Object.entries(box)) await view.getByRole("spinbutton",{name,exact:true}).fill(value);
  await click(view, "Apply region");
  await button(view,/^8 µm.*6,890/).waitFor();
  assert.deepEqual(await numbers(), totals);
  await click(view, "Pin region");
  await click(view, "Edit bounds");
  await view.getByRole("spinbutton", {name:"X",exact:true}).fill("1732");
  await click(view, "Apply region");
  await button(view, /2 µm.*6,609.*—.*—/).first().waitFor();
  await click(view, "Edit bounds");
  await view.getByRole("spinbutton", {name:"X",exact:true}).fill("1190");
  await click(view, "Apply region");
  await button(view, /^2 µm.*6,609.*5,571/).waitFor();
  const compare = await view.locator(".hd-counts button").evaluateAll(nodes =>
    nodes.map(btn => Array.from(btn.children,c => c.textContent).slice(1,4)));
  assert.deepEqual(compare,[["6,609","5,571","-1,038"],["6,890","5,739","-1,151"],["6,622","5,622","-1,000"]]);
  receipt.compared = compare;
  await shot("02-comparison");
  await resize(600,540,"paper","large");
  await shot("02-comparison-compact");
  await resize(1260,860);
  await click(view,"Swap");
  await button(view, /^2 µm.*5,571.*6,609/).waitFor();
  await click(view,"Unpin A");
  assert.deepEqual(await numbers(),totals);
  await click(view, "Inspect region");
  const canvas = view.getByLabel(/Inspect a bin/);
  await canvas.click();
  const selected = () => view.locator(".hd-readout").innerText();
  receipt.locations = [await selected()];
  await shot("03-edge");
  await click(view, /From tissue beyond/);
  const trace = view.locator(".hd-trace");
  await trace.getByText("2 µm square 1 of 135", {exact:true}).waitFor();
  assert.match(await trace.innerText(), /9 UMIs[\s\S]*X 1481, Y 1633/);
  await click(view, "Next square");
  assert.match(await trace.innerText(), /5 UMIs[\s\S]*X 1499, Y 1604/);
  await click(view, /From squares outside/);
  await trace.getByText("2 µm square 1 of 55", {exact:true}).waitFor();
  assert.match(await trace.innerText(), /3 UMIs[\s\S]*X 1643, Y 1739/);
  await shot("03-trace");
  await click(view, "Back to 8 µm bins");
  await click(view, "Show gene overlay");
  await view.getByText("Image only", {exact:true}).waitFor();
  assert.deepEqual(await numbers(), totals);
  await click(view, "Show gene overlay");
  await canvas.click();
  await click(view, /^2 µm/);
  receipt.locations.push(await selected());
  await click(view, "Zoom in");
  await canvas.press("ArrowRight");
  await shot("04-squares");
  await click(view, "Fit region");
  await click(view, /^16 µm/);
  receipt.locations.push(await selected());
  await click(view, /Omitted inside/);
  await trace.getByText("2 µm square 1 of 120", {exact:true}).waitFor();
  assert.match(await trace.innerText(), /6 UMIs[\s\S]*X 1569, Y 1606/);
  await click(view, "Back to 16 µm bins");
  await view.getByText(/outside the tissue mask/).first().waitFor();
  await shot("05-parent");
  await resize(820,650,"paper","large");
  await shot("06-light");
  await resize(540,460);
  await shot("07-narrow");
  assert.ok(await view.evaluate(() => {
    const bounds = node => document.querySelector(node).getBoundingClientRect();
    return bounds(".hd-counts").bottom <= innerHeight && bounds(".hd-detail canvas").height > 145 &&
      bounds(".hd-detail canvas").bottom < innerHeight;
  }), "The narrow view must keep the region and all three totals visible.");
  await resize(1230,820);
  await pick("save", "Export region counts", csv);
  await click(view, "Counts CSV…");
  await view.getByText("Counts exported").waitFor();
  await pick("save", "Export SpatialData region", store);
  await click(view, "SpatialData…");
  await view.getByText("SpatialData region exported").waitFor();
  await pick("confirm", "Save this region in", 1);
  await click(view, "Save in study…");
  await view.getByText("In study", { exact: true }).waitFor();
  await waitForSnapshot(main, s => s?.project?.counts?.visium_regions === 1, "saved region");
  await shot("08-saved");
  await Promise.all([view.waitForEvent("close"), click(view, "Close molecular data")]);
  view = undefined;
  receipt.checks.push("Interactive crop, scale and cursor, edge accounting on individual squares, overlay, CSV, SpatialData, native save");
}
async function portable() {
  receipt.stage = "portable study";
  await fs.rename(source,dest("relocated.h5"));
  await selectWorkbenchTool(main,"Portability");
  await pick("confirm","Include saved molecular fields?",0);
  await click(main,"Export portable study");
  await button(main,"Export portable study").waitFor();
  await pick("confirm","Include saved molecular fields?",1);
  await pick("save","Export portable study with saved molecular fields",archive);
  await click(main,"Export portable study");
  await main.getByText(/Exported Study.zip.*includes saved molecular fields/).waitFor();
  receipt.archive = await digest(archive);
  await pick("open","Import portable Loci study",archive);
  await pick("save","Choose a new study directory",restored);
  await click(main,"Import portable study");
  await waitForSnapshot(main,s => s?.project?.counts.visium_regions === 1 && !s.agent_sessions?.policies.length,"restored study");
  await fs.access(path.join(restored,"study.sqlite3"));
  await stop();
  await launch("fresh");
  await pick("open","Open research study",restored);
  await fileMenuAction(main,"Open study");
  await button(main, "Review saved fields").waitFor();
  await openMolecular(true);
  await click(view, /Muc2 region/);
  assert.deepEqual(await numbers(), totals);
  await shot("09-reopened");
  const output = dest("reopened.csv");
  await pick("save","Export region counts",output);
  await click(view,"Counts CSV…");
  await view.getByText("Counts exported").waitFor();
  assert.equal(await digest(output), await digest(csv));
  await pick("open","Open molecular data",store);
  await click(view,"Open file…");
  await view.getByText("Muc2.zarr", {exact:true}).waitFor();
  assert.deepEqual(await numbers(), totals);
  await pick("open","Check the original Visium HD feature slice",dest("relocated.h5"));
  await click(view,"Check original…");
  await view.getByText("Original matched").waitFor();
  await shot("10-verified");
  await stop();
  receipt.checks.push("Study consent, import, fresh profile, absent source, byte-exact CSV, standalone store and relocated source");
}
async function cli() {
  const exe = path.resolve(path.dirname(worker), "../bin/loci");
  const query = async (...args) => JSON.parse((await run(exe, ["--json","molecular",...args], { cwd: folder, env, timeout:90000 })).stdout);
  const orig = dest("relocated.h5");
  const info = await query(orig, "--search", "Muc2");
  assert.ok(info.matches.some(m => m.id === gene));
  const raw = await query(orig,"--sha256",expected,"--feature",gene,"--region","1482","1606","185","138");
  const saved = await query(store,"--verify-source",orig);
  assert.equal(saved.original_verified,true);
  assert.deepEqual(saved.levels,raw.levels);
  assert.equal(saved.content_sha256,raw.content_sha256);
  assert.deepEqual(saved.levels.map(l => [l.bin_um,l.bins,l.positive,l.umi]),totals);
  receipt.cli = saved;
  receipt.csv = await digest(csv);
  receipt.checks.push("Packaged CLI exact ID, SHA-256 binding and all three scales match");
}
try {
  await run("/bin/cp",["-cn", file,source]);
  await start();
  await portable();
  await cli();
  assert.deepEqual(receipt.errors,[]);
  assert.deepEqual(receipt.remote,[]);
  receipt.stage = "passed";
} catch (error) {
  receipt.failure = String(error);
  if (view && !view.isClosed()) await shot("failure").catch(() => {});
  if (main && !main.isClosed()) await shot("failure-main",main).catch(() => {});
  throw error;
} finally {
  await stop(true);
  await fs.writeFile(dest("receipt.json"),JSON.stringify(receipt,null,2)+"\n");
  console.log(receipt.checks);
}
