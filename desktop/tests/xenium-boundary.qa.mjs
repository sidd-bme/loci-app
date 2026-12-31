/** Packaged Milestone 4 journey. Only the pinned public 10x acquisition is accepted.
 * Run serially. See docs/CYTASSIST_RESOURCES.md for inputs and independent readback.
 */
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createReadStream, promises as fs } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { _electron } from "playwright";
import { fileMenuAction, selectWorkbenchTool, waitForSnapshot } from "./workbench-qa-helpers.mjs";
import { skipFreshSetup } from "./settings-qa-helpers.mjs";
import { sessionConfiguration } from "./agent-sessions.qa.mjs";

const { root, platform, python, executable, worker, asar, buildFile, sourceCommit } = sessionConfiguration(process.env);
assert.equal(platform, "darwin");
const section = process.env.LOCI_QA_XENIUM_SECTION;
const wrong = process.env.LOCI_QA_XENIUM_ZIP;
assert.ok([section,wrong].every(f => f && path.isAbsolute(f)), "Select the full section and small ileum ZIP.");
async function hash(file) {
  const h = createHash("sha256");
  for await (const chunk of createReadStream(file)) h.update(chunk);
  return h.digest("hex");
}
const sha = "d624a46a468596969b7021dc12b0fa09690b92f741e6d51642183da8e45a3729";
assert.equal(await hash(section), sha);
assert.equal(await hash(wrong), "c4d028676e8b74d0241f77306685d12c237acb9d7ded7d41333ca9398ddc56bf");
await fs.mkdir(root,{recursive:true,mode:0o700});
const out = await fs.mkdtemp(path.join(root,"field-"));
console.log(out);
const dest = name => path.join(out,name);
const source = dest("Coronal section.zip"), study = dest("Brain.loci-study"), comparison = dest("comparison.json");
const moved = dest("Relocated.zip"), archive = dest("Study.zip"), restored = dest("Restored.loci-study");
const bundle = dest("Field-access"), policy = path.join(bundle,"agent-policy.json");
const env = { ...process.env, LOCI_MODEL_HOME: dest("models"), TMPDIR: dest("tmp") };
await fs.mkdir(env.TMPDIR,{mode:0o700});
for (const key of ["PYTHONPATH","ELECTRON_RUN_AS_NODE","LOCI_ENGINE_PATH","LOCI_ENGINE_RESOURCE"]) delete env[key];
const cmd = { env, cwd: out };
const secondary = process.env.LOCI_QA_SECONDARY_DISPLAY || null;
const compact = secondary ? [683, 820] : [540, 460];
const json = async file => JSON.parse(await fs.readFile(file,"utf8"));
const receipt = { sourceCommit, input:sha, build:await json(buildFile), worker: await hash(worker),
  asar:await hash(asar), stage:"initial", dialogs:[], screens:{}, errors:[], remote:[], checks:[] };
assert.equal(receipt.build.sourceRevision,sourceCommit,"Packaged source revision must match");
assert.equal(receipt.build.sourceDirty,false,"Qualification requires a clean candidate");
const cell = "henhpofd-1", gene = "ENSMUSG00000033981", note = "Simulated edge adjustment for count verification";
const button = (p,name) => p.getByRole("button",{ name,exact:typeof name === "string" });
const click = (p,name) => button(p,name).click();
let app, main, view;
function observe(page) {
  page.setDefaultTimeout(25000);
  page.on("pageerror",e => receipt.errors.push(e.message));
  page.on("request",r => { if (/^https?:/.test(r.url())) receipt.remote.push(r.url()); });
}
async function shot(name,p=view) {
  const file = dest(name+".png");
  await p.screenshot({path:file,scale:"css"});
  receipt.screens[name] = await hash(file);
}
async function launch(stage) {
  receipt.stage = stage;
  app = await _electron.launch({ executablePath: executable,
    args:["--user-data-dir="+dest(stage),"--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"],
    ...cmd,timeout:90000 });
  main = await app.firstWindow();
  observe(main);
  await app.evaluate(({dialog,BrowserWindow,screen,clipboard}) => {
    const win = BrowserWindow.getAllWindows()[0];
    const {x,y,width,height} = screen.getDisplayMatching(win.getBounds()).workArea;
    win.setBounds({x,y,width:Math.min(1250,width),height:Math.min(880,height)});
    const log = globalThis.fieldsQa = { queue:[], seen:[] };
    const take = (type,args) => {
      const options = args.at(-1), item = log.queue.shift();
      log.seen.push([type,options.title]);
      if (item?.type !== type || item.title !== options.title) throw new Error("Unexpected dialog "+options.title);
      if (type==="save") return { canceled:false, filePath:item.value };
      if (type==="open") return { canceled:false, filePaths:[item.value] };
      if (options.defaultId !== 0 || options.cancelId !== 0) throw new Error("Expected private default.");
      return type==="sync" ? item.value : { response:item.value };
    };
    dialog.showOpenDialog = async (...args) => take("open",args);
    dialog.showSaveDialog = async (...args) => take("save",args);
    dialog.showMessageBox = async (...args) => take("confirm",args);
    dialog.showMessageBoxSync = (...args) => take("sync",args);
    clipboard.writeText = () => {};
  });
  await main.locator("main.image-first-empty").waitFor();
  if (env.LOCI_QA_SKIP_SETUP !== "1") await skipFreshSetup(main, "full");
}
async function picker(type,title,value) {
  await app.evaluate((_,item) => globalThis.fieldsQa.queue.push(item),{type,title,value});
}
async function stop(failed=false) {
  if (!app) return;
  const current = app;
  app = undefined;
  try {
    const {queue,seen} = await current.evaluate(() => globalThis.fieldsQa);
    receipt.dialogs.push(...seen);
    if (!failed) assert.equal(queue.length,0);
  } finally {
    if (failed) await current.evaluate(({BrowserWindow}) => BrowserWindow.getAllWindows().forEach(win => win.destroy())).catch(()=>{});
    await current.close();
    view = undefined;
  }
}
async function openMolecular(welcome=false) {
  const opened = app.waitForEvent("window");
  if (welcome) await click(main,"Open molecular data");
  else if (await button(main,"Review saved fields").isVisible()) await click(main,"Review saved fields");
  else await fileMenuAction(main,"Open molecular data…");
  view = await opened;
  observe(view);
  await view.getByRole("main",{name:"Molecular data"}).waitFor();
  assert.ok(await view.evaluate(() => window.lociMolecular && !window.lociResearch));
  const layout = await app.evaluate(({BrowserWindow,screen},name) => {
    const primary = screen.getPrimaryDisplay();
    const target = name ? screen.getAllDisplays().find(d => d.label === name && d.id !== primary.id) : primary;
    if (!target) throw new Error("Requested display disappeared");
    return BrowserWindow.getAllWindows().map(w => {
      const bounds = w.getBounds();
      return { bounds, display: target.label, ready: !w.isModal() && w.isEnabled() &&
        screen.getDisplayMatching(bounds).id === target.id &&
        (!name || w[Symbol.for("loci.qa.sidecar")] === String(target.id)) };
    });
  },secondary);
  assert.equal(layout.length,2);
  assert.ok(layout.every(w => w.ready),"Both independent windows must be on the requested display");
  (receipt.windows ??= []).push(layout);
}
async function closeMolecular() {
  const closed = view.waitForEvent("close");
  await click(view,"Close molecular data");
  await closed;
  view = undefined;
}
async function resize(width,height,theme="graphite",textSize="standard") {
  const handle = await app.browserWindow(view);
  await handle.evaluate((win,{width,height}) => win.setSize(width,height),{width,height});
  await handle.dispose();
  await main.evaluate(prefs => localStorage.setItem("loci.preferences.v1",JSON.stringify(prefs)),{theme,textSize});
  await view.waitForFunction(theme => document.documentElement.dataset.theme === theme,theme);
  await view.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const overflow = await view.evaluate(() => Array.from(document.querySelectorAll(".molecular,.field-grid,.field-inspector"))
    .filter(el => el.scrollWidth > el.clientWidth+1).map(el => el.className));
  assert.deepEqual(overflow,[]);
}
async function compare() {
  const start = performance.now();
  await picker("open","Open molecular data",source);
  await openMolecular();
  const search = view.getByLabel("Find cell ID");
  await search.waitFor({timeout:90000});
  receipt.open_ms = Math.round(performance.now()-start);
  await search.fill(cell);
  assert.ok(await search.evaluate(el => {
    const icon = el.parentElement.querySelector("svg").getBoundingClientRect();
    return el.getBoundingClientRect().left + parseFloat(getComputedStyle(el).paddingLeft) > icon.right;
  }),"Search icon covers the cell ID");
  await shot("01-section");
  const startField = performance.now();
  await click(view,"Open field");
  const viewer = view.locator("canvas[data-tool]");
  await viewer.waitFor();
  receipt.field_ms = Math.round(performance.now()-startField);
  const inspector = view.getByRole("complementary",{name:"Boundary review"});
  const field = view.getByLabel("Selected cell");
  assert.equal(await field.locator("option").count(),16);
  assert.equal(await field.locator("option").filter({hasText:"(partial)"}).count(),12);
  const marker = view.getByRole("combobox",{name:"Feature",exact:true});
  await marker.fill("Gria2");
  await marker.press("Enter");
  assert.equal(await marker.getAttribute("title"),gene);
  await inspector.locator(".field-count").getByText("18",{exact:true}).waitFor();
  await viewer.focus();
  await viewer.press("Shift+ArrowLeft");
  await view.getByText("X 24589, Y 11720 px",{exact:true}).waitFor();
  await viewer.press("ArrowDown");
  await view.getByText("X 24589, Y 11721 px",{exact:true}).waitFor();
  await viewer.press("Escape");
  await shot("02-original");
  const channel = view.getByLabel("Focus channel");
  for (const label of ["18S","alphaSMA/Vimentin","ATP1A1/CD45/E-Cadherin"]) await channel.selectOption(label);
  const fieldWindow = await app.browserWindow(view);
  const originalSize = await fieldWindow.evaluate(win => win.getSize());
  await fieldWindow.dispose();
  await click(view,"Add");
  await resize(...compact,"paper","large");
  await shot("02-compact-edit");
  assert.ok((await viewer.boundingBox()).height >= 120, "Leave room for the field when editing");
  await resize(...originalSize);
  await click(view,"Zoom in");
  await click(view,"Zoom in");
  await view.mouse.move(2,2);
  await viewer.focus();
  await viewer.press("Escape");
  for (let i = 0; i < 8; i++) await viewer.press("Shift+ArrowDown");
  const brushVisible = () => view.locator(".field-brush").evaluate(node => {
    const r = node.getBoundingClientRect(), frame = node.closest(".field-viewport").getBoundingClientRect();
    const x = r.x+r.width/2, y = r.y+r.height/2;
    return x >= frame.left && x < frame.right && y >= frame.top && y < frame.bottom;
  });
  assert.ok(await brushVisible(), "Follow keyboard edits at 4×");
  await view.locator(".field-frame .field-viewport").evaluate(el => { el.scrollTop = 0; });
  assert.equal(await brushVisible(),false);
  await viewer.press("Space");
  assert.ok(await brushVisible(), "Reveal a hidden cursor before painting");
  assert.ok(await button(view,"Undo stroke").isDisabled());
  await shot("02-keyboard");
  await click(view,"Zoom out");
  const brush = async (x,y) => {
    const r = await viewer.boundingBox();
    await view.mouse.click(r.x+(x+0.5)*r.width/208,r.y+(y+0.5)*r.height/208);
  };
  await brush(92,74);
  await view.getByText(/Neighbour protected/).waitFor();
  await click(view,"Undo stroke");
  await view.getByLabel("Allow transfers from complete cells").check();
  await brush(92,74);
  await picker("sync","Unsaved boundary",0);
  await click(view,"Section");
  await view.getByRole("group",{name:"Displayed boundary"}).waitFor();
  await shot("03-proposal");
  await click(view,"Compare counts");
  await view.getByText("37 moved",{exact:true}).waitFor();
  await view.getByText("29 at Q ≥ 20, 8 excluded").waitFor();
  for (const label of ["Original","Proposed"]) {
    await click(view,label);
    assert.equal(await button(view,label).getAttribute("aria-pressed"),"true");
  }
  const visibleScale = await viewer.evaluate(canvas => {
    const bar = document.querySelector(".field-scale");
    const frame = document.querySelector(".field-frame").getBoundingClientRect();
    const r = bar.getBoundingClientRect();
    return r.left >= frame.left && r.bottom < frame.bottom && r.right < frame.right &&
      Math.abs(r.width / canvas.getBoundingClientRect().width * 208 * 0.2125 - parseFloat(bar.textContent)) < 0.02;
  });
  assert.ok(visibleScale,"The scale must stay visible and calibrated at 2×");
  const fill = locator => locator.evaluate(n => getComputedStyle(n).backgroundColor);
  await view.mouse.move(2,2);
  assert.notEqual(await fill(button(view,"Original")),await fill(button(view,"Proposed")));
  await shot("04-compare");
  await click(inspector,"henjajfc-1");
  await inspector.locator(".field-count").getByText("8 → 8",{exact:true}).waitFor();
  assert.equal(await button(view,"Add").count(),0);
  await shot("04-neighbour");
  await click(view,"Return to "+cell+" to edit");
  await inspector.locator(".field-count").getByText("18 → 18",{exact:true}).waitFor();
  await click(view,"Detections (37)");
  await view.getByLabel("Filter detections").fill("281646776182932");
  const hit = inspector.locator('[data-molecule="281646776182932"]');
  await hit.click();
  await inspector.locator('[data-transcript="281646776182932"]').getByText("Outside → "+cell).waitFor();
  await view.mouse.move(2,2);
  const style = await hit.evaluate(n => { const c=getComputedStyle(n);
    return [c.borderInlineStartWidth,c.borderInlineEndWidth,c.boxShadow,c.backgroundColor]; });
  assert.equal(style[0],style[1]);assert.equal(style[2],"none");assert.notEqual(style[3],"rgba(0, 0, 0, 0)");
  assert.equal(style[3],await fill(button(view,"Proposed")),"Use one selection tint");
  await shot("05-detection");
  await click(view,"Counts");
  await inspector.getByText("Field totals and exclusions").click();
  await inspector.getByText(/25 transferred between cells, 4 newly assigned/).scrollIntoViewIfNeeded();
  await shot("06-totals");
  await view.getByLabel("Comparison note").fill(note);
  const saving = performance.now();
  await click(view,"Save in study");
  await button(view,"Open saved comparison").waitFor({timeout:90000});
  receipt.save_ms = Math.round(performance.now()-saving);
  const retained = dest("direct.json");
  await picker("save","Export boundary comparison",retained);
  await click(view,"Export JSON…");
  await view.getByText("Exported direct.json").waitFor();
  assert.equal(await view.getByLabel("Comparison note").inputValue(), note);
  assert.equal(await button(view,"Save in study").count(),0);
  await click(view,"Open saved comparison");
  await view.getByText(note).waitFor();
  assert.equal(await button(view,"Add").count(),0);
  await picker("save","Export boundary comparison",comparison);
  await click(view,"Export JSON…");
  await view.getByText("Exported comparison.json").waitFor();
  assert.equal(await hash(retained), await hash(comparison), "The direct export differed from the reopened study");
  receipt.checks.push("Study counts export before reopening matches reopened JSON byte for byte");
  const doc = await json(comparison);
  assert.equal(doc.source.sha256,sha);
  assert.equal(doc.result.changed_pixels,37);
  assert.equal(doc.edit.feature,gene);
  assert.equal(doc.edit.focus_channel,"ATP1A1/CD45/E-Cadherin");
  assert.equal(doc.result.changes.length,37);
  assert.deepEqual(doc.result.before,{assigned:18319,unassigned:6177,below_q20:9244,genes:18295,other:24});
  assert.deepEqual(doc.result.after,{assigned:18323,unassigned:6173,below_q20:9244,genes:18299,other:24});
  receipt.comparison = await hash(comparison);
  receipt.content = doc.content_sha256;
  receipt.checks.push("Full section, 4 stains, undo, transfer consent, draft guard, molecule, conservation, study save, JSON");
  return doc;
}
async function exerciseAssistant(doc) {
  await view.getByText("Assistant access",{exact:true}).click();
  await picker("confirm","Share field counts?",0);
  await click(view,"Create private access…");
  await view.locator(".mol-file-busy").waitFor({state:"hidden"});
  await assert.rejects(fs.access(bundle));
  await picker("confirm","Share field counts?",1);
  await picker("save","Create private field counts access bundle",bundle);
  await click(view,"Create private access…");
  await view.getByText(/Created Field-access/).scrollIntoViewIfNeeded();
  await shot("07-private-access");
  await closeMolecular();
  await button(main,"Review saved fields").waitFor();
  await shot("07-saved-study",main);
  const config = (await json(path.join(bundle,"mcp-config.json"))).mcpServers["loci-research"];
  assert.deepEqual(config,{ command:worker,args:["--cli","mcp","--policy",policy] });
  const pin = await hash(policy);
  assert.equal((await json(policy)).boundary_sha256,receipt.content);
  const helper = path.resolve(import.meta.dirname,"../../scripts/qa/agent-session-client.py");
  const child = spawn(python,[helper,"serve",worker,policy,"--client-name","Loci field QA",
    "--model-home",env.LOCI_MODEL_HOME],{...cmd,stdio:["pipe","pipe","inherit"]});
  const exit = once(child,"exit");
  const lines = createInterface({ input:child.stdout })[Symbol.asyncIterator]();
  async function read() {
    let timer;
    try {
      const {value,done} = await Promise.race([lines.next(),new Promise((_,reject) => {
        timer = setTimeout(() => reject(new Error("Local field MCP timed out")),30000);
      })]);
      assert.ok(!done);
      return JSON.parse(value);
    } finally { clearTimeout(timer); }
  }
  let serial = 0;
  async function send(data) {
    child.stdin.write(JSON.stringify({id:++serial,...data})+"\n");
    const response = await read();
    assert.equal(response.id,serial);
    return response;
  }
  const args = { operation:"boundary_counts_get", request:{ comparison_id:receipt.content.slice(0,32) } };
  const counts = async (allow=true, values=args) => {
    const response = await send({action:"call",name:"inspect_action",arguments:values});
    assert.equal(response.is_error,!allow);
    if (!allow) {
      assert.ok(!response.structured_content && !JSON.stringify(response.content).includes("assigned"));
      return;
    }
    const group = ({assigned,unassigned,genes,other}) => ({assigned,unassigned,genes,other});
    assert.deepEqual(response.structured_content,{
      content_sha256:receipt.content,minimum_quality:20,transferred:25,newly_assigned:4,newly_unassigned:0,
      before:group(doc.result.before),after:group(doc.result.after),
      scope:"Saved field including visible parts of edge cells. Original section not checked.",
    });
    for (const privateValue of [cell,note,"281646776182932",study,"xyz_um","molecules"])
      assert.equal(JSON.stringify(response.content).includes(privateValue),false);
    receipt.counts = response.structured_content;
  };
  const waitSession = async predicate => waitForSnapshot(main,s => s?.agent_sessions && predicate(s.agent_sessions),
    "field counts permission");
  try {
    assert.equal((await read()).event,"transport_ready");
    assert.ok((await send({ action:"initialize" })).initialized);
    assert.deepEqual((await send({ action:"tools" })).tools.sort(),["catalog","inspect_action","validate_action"]);
    await counts();
    await counts(false,{...args,request:{comparison_id:"0".repeat(32)}});
    await waitSession(s => s.connected_count===1);
    const drawer = main.getByRole("region",{name:"Agent session and approvals"});
    await click(main,"Agent session status");
    const details = drawer.locator("details.agent-session-disclosure");
    if (!await details.evaluate(n => n.open)) await details.locator(":scope > summary").click();
    const permission = details.getByLabel("Agent policy Field-access",{exact:true});
    await permission.waitFor();
    const info = permission.locator("details").filter({hasText:"Connection details"});
    if (!await info.evaluate(n => n.open)) await info.locator(":scope > summary").click();
    await info.getByText(pin,{exact:true}).waitFor();
    const scope = permission.locator("details").filter({hasText:"Granted scope"});
    if (!await scope.evaluate(n => n.open)) await scope.locator(":scope > summary").click();
    await scope.getByText("Saved field counts only",{exact:true}).waitFor();
    await scope.getByText(receipt.content,{exact:true}).scrollIntoViewIfNeeded();
    await shot("08-permissions",main);
    await click(drawer,"Pause access");
    await waitSession(s => s.sessions.some(c => c.state==="paused"));
    await counts(false);
    await click(drawer,"Resume access");
    await waitSession(s => s.sessions.some(c => c.state==="connected_idle"));
    await counts();
    await click(permission,"Revoke access");
    await waitSession(s => s.policies.some(p => p.policy_sha256===pin && p.revoked));
    await counts(false);
    await click(drawer,"Close agent session drawer");
    receipt.checks.push("One-field local MCP, cancel, authorize, reject different field, pause, resume and revoke");
  } finally {
    if (child.exitCode === null) {
      child.stdin.end(JSON.stringify({id:++serial,action:"close"})+"\n");
      const timer = setTimeout(() => child.kill(),12000);
      try { assert.equal((await exit)[0],0); } finally { clearTimeout(timer); }
    }
  }
}

async function portability() {
  await selectWorkbenchTool(main,"Portability");
  await picker("confirm","Include saved molecular fields?",0);
  await click(main,"Export portable study");
  await button(main,"Export portable study").waitFor();
  await picker("confirm","Include saved molecular fields?",1);
  await picker("save","Export portable study with saved molecular fields",archive);
  await click(main,"Export portable study");
  await main.getByText(/Exported Study.zip.*includes saved molecular fields/).waitFor();
  receipt.archive = await hash(archive);
  await picker("open","Import portable Loci study",archive);
  await picker("save","Choose a new study directory",restored);
  await click(main,"Import portable study");
  await waitForSnapshot(main,s => s?.project && s.agent_sessions?.policies.length===0,"restored, no private grants");
  await fs.access(path.join(restored,"study.sqlite3"));
}
async function offline() {
  await launch("portable");
  await picker("open","Open research study",restored);
  await fileMenuAction(main,"Open study");
  await waitForSnapshot(main,s => s?.project && !s.agent_sessions?.policies.length,"restored study");
  await button(main,"Review saved fields").waitFor();
  await openMolecular();
  await view.getByRole("region",{name:"Saved boundary comparisons"}).waitFor();
  await shot("09-reopen");
  await click(view,new RegExp(cell));
  await view.getByText(note).waitFor();
  assert.equal(await view.getByLabel("Focus channel").inputValue(),"ATP1A1/CD45/E-Cadherin");
  await click(view,"Original");await click(view,"Proposed");
  await picker("save","Export boundary comparison",dest("reopened.json"));
  await click(view,"Export JSON…");
  await view.getByText("Exported reopened.json").waitFor();
  assert.equal(await hash(dest("reopened.json")),receipt.comparison);
  await resize(820,650,"paper","large");
  await shot("10-light");
  await resize(...compact,"graphite");
  await shot("11-narrow");
  const fits = await view.locator("canvas[data-tool],.field-scale,.field-footer").evaluateAll(nodes =>
    nodes.length === 3 && nodes.every(node => {
      const r = node.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth && r.height > 0;
    }));
  assert.ok(fits, "Fit should show the whole field, scale and zoom controls in the compact window");
  await resize(1150,790,"graphite");
  await picker("open","Match the original Xenium section",wrong);
  await click(view,"Verify with original ZIP…");
  await view.getByRole("alert").waitFor();
  assert.equal(await view.getByText(/Original section and field verified/).count(),0);
  await click(view,"Dismiss");
  await picker("open","Match the original Xenium section",moved);
  await click(view,"Verify with original ZIP…");
  await view.getByText("Original section and field verified").waitFor({timeout:90000});
  await shot("12-verified");
  await closeMolecular();
  await stop();
  await launch("json");
  await picker("open","Open molecular data",comparison);
  await openMolecular(true);
  await view.getByText(note).waitFor();
  assert.equal(await button(view,"Export JSON…").count(),0);
  assert.equal(await view.getByText("Assistant access").count(),0);
  await closeMolecular();
  await stop();
  receipt.checks.push("Portable field approval, fresh profile without original path, exact JSON recovery, wrong ZIP rejected, relocated original verified, standalone reopen");
}
async function terminal(doc) {
  const cli = path.resolve(path.dirname(worker),"../bin/loci");
  const query = async (...args) => JSON.parse((await promisify(execFile)(cli,["--json","molecular",...args],
    { ...cmd, maxBuffer:1024*1024,timeout:90000 })).stdout);
  const selection = ["--feature",gene,"--id",cell];
  const original = await query(moved,"--center",cell,...selection);
  const result = await query(comparison,"--changes","--verify-source",moved,...selection);
  assert.equal(result.original_verified,true);
  assert.equal(result.focus_channel,doc.edit.focus_channel);
  assert.equal(original.field_sha256,doc.source_field_sha256);
  assert.equal(result.content_sha256,receipt.content);
  assert.equal(result.sha256,receipt.comparison);
  assert.deepEqual(original.rows,[{id:cell,count:18}]);
  assert.deepEqual(result.rows,[{...original.rows[0],proposed:18}]);
  for (const side of ["before","after"]) assert.deepEqual(result[side],doc.result[side]);
  for (const k of ["transferred","newly_unassigned","newly_assigned"]) assert.equal(result.movements[k],receipt.counts[k]);
  const byId = new Map(doc.source.molecules.map(p => [p[0],p.slice(3,6)]));
  assert.deepEqual(result.changes,doc.result.changes.map(m => ({...m,xyz_um:byId.get(m.transcript)})));
  await fs.writeFile(dest("cli.json"),JSON.stringify(result,null,2));
  receipt.checks.push("Packaged CLI exact Gria2 count, every detection and XYZ, original rehash, MCP and desktop totals");
}

try {
  // macOS can clone the 13 GB reference on APFS without a second physical copy.
  await promisify(execFile)("/bin/cp",["-cn",section,source]);
  await launch("native");
  await picker("save","Create research study",study);
  await click(main,"New empty study");
  await waitForSnapshot(main,s => s?.project,"named study");
  const doc = await compare();
  await exerciseAssistant(doc);
  await fs.rename(source,moved);
  await portability();
  await stop();
  await offline();
  await terminal(doc);
  assert.deepEqual(receipt.errors,[]);
  assert.deepEqual(receipt.remote,[]);
  receipt.stage = "passed";
} catch (error) {
  receipt.failure = String(error);
  if (view && !view.isClosed()) await shot("failure").catch(()=>{});
  if (main && !main.isClosed()) await shot("failure-main",main).catch(()=>{});
  throw error;
} finally {
  await stop(true);
  await fs.writeFile(dest("receipt.json"),JSON.stringify(receipt,null,2)+"\n");
  console.log(JSON.stringify(receipt.checks));
}
