/** Engineering edits on the publisher's v1 graph. Never a reference correction.
 * Node numbers in the UI are one-based. All saved identities are zero-based.
 */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { waitFor } from "./research-model-workbench.qa.mjs";
import { waitForSnapshot } from "./workbench-qa-helpers.mjs";

export const AUDIT = "Export lineage audit";
export const auditPath = (out, phase) => path.join(out, `${phase}-lineage.json`);

function oracle(graph, first) {
  const nodes = graph.links.nodes.map(({id}) => [id._time_point_number,id.x,id.y,id.z]);
  const indices = new Map(nodes.map((v,i) => [v.join(","), i]));
  const id = p => indices.get([p._time_point_number,p.x,p.y,p.z].join(","));
  const edges = graph.links.links.map(e => {
    const [a, b] = [id(e.source),id(e.target)].sort((l,r) => nodes[l][0] - nodes[r][0]);
    return [a,b,e.link_probability ?? null,e.marginal_probability ?? null];
  });
  const [a,b] = [id(first.source),id(first.target)].sort((l,r) => nodes[l][0]-nodes[r][0]);
  const parents = new Set(edges.map(e => e[1]));
  const c = nodes.findIndex(([t],i) => t > nodes[a][0]+1 && !parents.has(i));
  assert.deepEqual([a,b,c],[5532,5639,6346]);
  assert.equal(edges.filter(([u]) => u===a).length,1);
  assert.deepEqual([nodes[a][0],nodes[b][0],nodes[c][0]],[42,43,48]);
  const edits = [
    {op:"accept",from:a,to:b}, {op:"break",from:a,to:b}, {op:"link",from:a,to:b},
    {op:"reroute",from:a,to:b,new_from:a,new_to:c}, {op:"undo"}, {op:"redo"}, {op:"undo"},
    {op:"division",parent:a,daughters:[b,c]}, {op:"undo"}, {op:"redo"},
  ];
  return {nodes,edges,a,b,c,edits};
}

export async function exerciseReview({page, panel, workspace, graph, firstLink, binding, out, phase, mark}) {
  const {nodes,edges,a,b,c,edits} = oracle(graph, firstLink);
  const isNew = phase === "import";
  const button = name => panel.getByRole("button", { name, exact:true });
  const click = async name => button(name).click({timeout:120_000});
  const step = name => mark(`${phase} lineage: ${name}`);
  const revision = async n => {
    step(`verify revision ${n}`);
    await waitFor(page, async () => {
      const alert = panel.getByRole("alert");
      if (await alert.count()) throw new Error(await alert.first().innerText());
      return panel.getByText(`Revision ${n}`,{exact:true}).isVisible();
    }, Boolean, "lineage revision",120_000);
  };
  const assign = async (i,slot) => {
    step(`assign ${i} as ${slot}`);
    await panel.getByRole("spinbutton", {name:"Node number"}).fill(String(i+1));
    await click("Find node");
    await click(`Assign selected node as ${slot}`);
  };
  const locate = async i => {
    const [t,,,z] = nodes[i];
    await waitForSnapshot(page, s => {
      const state = s?.displays?.find(d => d.id === binding.source_id)?.data?.state;
      return state?.selection?.t===t && state.selection.z===Math.round(z) && state.projection==="plane";
    },"locate lineage endpoint",120_000);
    await workspace.locator(`.image-viewport[data-viewer-source="${binding.source_id}"][data-prepared="true"] canvas`)
      .first().waitFor({state:"visible",timeout:120_000});
  };
  step("open review");
  await click("Review lineage tree");
  await revision(isNew ? 0 : 10);
  const tree = workspace.locator(".lineage-image-dock .lineage-tree");
  const stage = tree.getByRole("application");
  await stage.waitFor({state:"visible",timeout:120_000});
  const overview = await page.evaluate(() => {
    const rect = selector => {
      const el = document.querySelector(selector);
      if (!el) throw new Error(`Missing ${selector}`);
      const r = el.getBoundingClientRect();
      return {width:r.width,height:r.height,left:r.left,top:r.top,bottom:r.bottom};
    };
    const overflow = [...document.querySelectorAll(".lineage-review,.lineage-review button,.lineage-image-dock,.lineage-tree-toolbar")]
      .filter(el => el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 2)
      .map(el => [el.className,el.clientWidth,el.scrollWidth]);
    return { image:rect(".research-canvas .image-viewport"), tree:rect(".lineage-image-dock"),
      plot:rect(".lineage-tree-canvas"), overflow };
  });
  assert.ok(overview.image.height>200 && overview.plot.height>=78 && overview.plot.width>=320);
  assert.ok(overview.image.bottom<=overview.tree.top+1);
  assert.deepEqual(overview.overflow,[]);
  await workspace.locator(".organoid-positions-panel").waitFor({state:"hidden"});
  await workspace.locator(".research-temporal").waitFor({state:"hidden"});
  await tree.getByRole("button",{name:"Fit family"}).click();
  if (isNew) {
    step("keyboard follows selected link");
    await stage.press("ArrowRight");
    await button(`Show node ${b+1} on image`).waitFor({state:"visible"});
    await locate(b);
    await click("Incoming link");
    step("empty filter clears the edit target");
    const filter = panel.getByLabel("Links to review", {exact:true});
    await filter.selectOption("gaps");
    await panel.getByText("No links match. Choose another filter.", { exact: true }).waitFor();
    assert.ok(await button("Previous review link").isDisabled());
    assert.ok(await button("Next review link").isDisabled());
    assert.equal(await button("Accept link").count(), 0);
    assert.equal(await button("Break link").count(), 0);
    await filter.selectOption("low");
    await button("Next review link").press("ArrowRight");
    const [earliest] = edges.filter(e => e[3] !== null && e[3] < 0.99)
      .sort((left, right) => left[0] - right[0] || left[1] - right[1]);
    await locate(earliest[0]);
    await button(`Show node ${earliest[1]+1} on image`).waitFor({ state: "visible" });
    await filter.selectOption("all");
    await panel.getByRole("spinbutton", { name: "Node number" }).fill(String(b+1));
    await click("Find node");
    await click("Incoming link");
    await locate(a);
    await click("Accept link");
    await revision(1);
    const values = await panel.getByRole("group",{name:"Reported probabilities"})
      .locator("data").evaluateAll(list => list.map(el => Number(el.value)));
    assert.deepEqual(values, [firstLink.link_probability, firstLink.marginal_probability]);
    await page.screenshot({path:path.join(out,"accepted-link.png")});
    await click("Break link");
    await revision(2);
    await click("New link…");
    await assign(b,"Child");
    await click("Save edit");
    await revision(3);
    await click("Reroute…");
    await assign(c,"Child");
    await click("Save edit");
    await revision(4);
    for (const [op,n] of [["Undo",5],["Redo",6],["Undo",7]]) {
      await click(op);
      await revision(n);
    }
    await click("Set division…");
    await assign(b,"Daughter 1");
    await assign(c,"Daughter 2");
    await panel.getByText(/creates a gap/).waitFor();
    await page.screenshot({path:path.join(out,"confirm-division.png")});
    await click("Save edit");
    await revision(8);
    await click("Undo");
    await revision(9);
    await click("Redo");
    await revision(10);
  }
  step("inspect frame gap and raw image");
  await panel.getByLabel("Links to review",{exact:true}).selectOption("gaps");
  await click("Next review link");
  await panel.getByText("Link 1 of 1",{exact:true}).waitFor();
  await panel.getByText(/4320 s across 6 frames/).waitFor();
  await click(`Show node ${c+1} on image`);
  await locate(c);
  await tree.getByRole("button",{name:"Fit family"}).click();
  await page.screenshot({path:path.join(out,`${phase}-family.png`)});
  step("export audit");
  await click("Export audit…");
  await panel.getByText(/^Exported revision 10/).waitFor({timeout:120_000});
  const raw = await fs.readFile(auditPath(out,phase));
  const digest = createHash("sha256").update(raw).digest("hex");
  assert.ok((await panel.getByText(/^Exported revision 10/).innerText()).includes(digest));
  const audit = JSON.parse(raw);
  const r = audit.review;
  assert.equal(audit.schema,"loci.lineage-audit/v1");
  assert.equal(r.revision,10);
  for (const [k,v] of Object.entries(binding)) assert.equal(r[k],v);
  assert.deepEqual(audit.graph.nodes,nodes);
  assert.deepEqual(audit.graph.edges,edges);
  assert.deepEqual(r.events.map(e=>e.edit),edits);
  assert.equal(new Set(r.events.map(e=>e.request_id)).size,10);
  assert.ok(r.events.every(e=>e.review_ms===null));
  assert.deepEqual(r.active,[0,1,2,7]);
  assert.deepEqual(r.redo,[]);
  assert.deepEqual(r.gaps,[[a,c]]);
  assert.deepEqual(r.accepted,[[a,b],[a,c]]);
  const expected = edges.filter(([u])=>u!==a).concat([[a,b,null,null],[a,c,null,null]]);
  const order = ([u,v],[x,y]) => u-x || v-y;
  assert.deepEqual([...r.edges].sort(order),expected.sort(order));
  assert.equal(r.divisions.length,49);
  assert.deepEqual(audit.source_frame_by_node,nodes.map(([t])=>t));
  assert.deepEqual(audit.elapsed_s_by_node,nodes.map(([t])=>t*720));
  assert.deepEqual(audit.duration_s_by_review_edge,r.edges.map(([u,v])=>(nodes[v][0]-nodes[u][0])*720));
  if (!isNew) assert.ok(raw.equals(await fs.readFile(auditPath(out,"import"))));
  await click("Original graph");
  await tree.waitFor({state:"detached"});
  await workspace.locator(".research-temporal").waitFor({state:"visible"});
  return {revision:r.revision,history:r.history_sha256,sha256:digest,overview,events:edits.length,
    edges:r.edges.length,acquisition:"uniform",gapFrames:nodes[c][0]-nodes[a][0]-1,
    qualification:"Engineering edits only. No expert correction or human-effort claim."};
}
