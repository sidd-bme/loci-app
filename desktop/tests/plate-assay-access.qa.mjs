/** Optional final step of plate-assay.qa.mjs. Only native dialogs are substituted. */
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { sessionConfiguration } from "./agent-sessions.qa.mjs";
import { startSdk } from "./assistant-sdk.mjs";
import { button } from "./instrument-qa-helpers.mjs";
import { sha256 } from "./research-model-workbench.qa.mjs";
import { waitForSnapshot } from "./workbench-qa-helpers.mjs";

export async function checkAssayAccess({ app, page, data, output, study, saved, cli, click, capture }) {
  const { worker, python } = sessionConfiguration(process.env);
  const helper = path.resolve(import.meta.dirname, "../../scripts/qa/agent-session-client.py");
  const bundle = path.join(output, "AssayAccess"), policy = path.join(bundle, "agent-policy.json");
  const json = async name => JSON.parse(await fs.readFile(path.join(bundle, name), "utf8"));
  await app.evaluate(({ dialog }, bundle) => {
    const plan = globalThis.assayPlan;
    plan.push("Keep private", "Assay results…", "Create private assistant access");
    dialog.showMessageBox = async (...args) => {
      const options = args.at(-1), response = options.buttons.indexOf(plan.shift());
      if (options.title !== "Assistant access" || options.defaultId !== 0 || options.cancelId !== 0 ||
          !options.message.includes("one hour") || !options.detail.includes("signal 6 (Gain 70") ||
          !options.detail.includes("48 assigned wells (3 omitted)") || !options.detail.includes("even omitted ones") ||
          options.detail.includes("Check 4") || response < 0) throw new Error("Check the assay consent sheet");
      return { response };
    };
    dialog.showSaveDialog = async (...args) => {
      if (args.at(-1).title !== plan.shift()) throw new Error("Unexpected access folder");
      return { canceled: false, filePath: bundle };
    };
  }, bundle);
  await click("Assistant access…");
  await assert.rejects(fs.stat(bundle), { code: "ENOENT" });
  await click("Assistant access…");
  await data.getByText(/Connect with mcp-config.json/).waitFor();
  const { sha256: run, revision, view_sha256 } = saved;
  const pin = { sha256: run, revision, view_sha256, scope: "plate-assay" };
  const hash = await sha256(policy), doc = await json("agent-policy.json");
  assert.deepEqual((await json("mcp-config.json")).mcpServers["loci-research"],
    { command: worker, args: ["--cli", "mcp", "--policy", policy] });
  assert.equal(doc.schema, "loci.agent-policy/v14");
  assert.deepEqual(doc.instrument_view, pin);
  assert.deepEqual(doc.actions, ["plate_assay_get"]);
  const client = startSdk(python, helper, worker, policy, "Loci assay QA", path.join(output, "models"));
  const request = extra => ({ operation: "plate_assay_get", request: { ...pin, ...extra } });
  const denied = async args => {
    const response = await client.callResponse("inspect_action", args, true);
    assert.ok(!response.structured_content && !JSON.stringify(response).includes(output));
  };
  try {
    assert.equal((await client.read()).event, "transport_ready");
    assert.ok((await client.request({ action: "initialize" })).initialized);
    const catalog = await client.call("catalog");
    assert.equal(catalog.policy.sha256, hash);
    assert.deepEqual(catalog.policy.instrument_view, pin);
    assert.equal(catalog.operation, "plate_assay_get");
    const check = await client.call("validate_action", request());
    assert.ok(check.authorized && !check.measurements);
    await denied(request({ signal: 5 }));
    await denied({ ...request(), operation: "instrument_comparison_get" });
    const rows = [];
    for (const offset of [0, 12, 24, 36]) {
      const result = await client.callResponse("inspect_action", request({ offset }));
      for (const hidden of [output, "191219_", "Check 4", "Fluorescein", "PBS", '"specimens"', '"raw"', '"groups"'])
        assert.ok(!JSON.stringify(result).includes(hidden), "Unexpected private field");
      const preview = await cli("assay-results", "--project", study, "--run", run, "--revision", String(revision),
        "--expect-view", view_sha256, "--offset", String(offset));
      assert.deepEqual(result.structured_content, preview);
      const m = preview.measurements;
      assert.equal(m.paging.next_offset, offset === 36 ? null : offset + 12);
      assert.equal(m.blank_mean, 19.75);
      assert.equal(m.standards, 29);
      assert.equal(m.optics.gain, 70);
      rows.push(...m.rows);
    }
    assert.equal(rows.length, 48);
    assert.deepEqual(rows.filter(r => r.omitted).map(r => r.well), ["A1", "B1", "C1"]);
    assert.deepEqual(rows.filter(r => r.state === "overflow" && r.value === null).map(r => r.well), ["A1", "B1", "C1", "D1"]);
    await data.locator("button.current-study").click();
    await button(page, "Agent session status").click();
    const drawer = page.getByRole("region", { name: "Agent session and approvals" });
    await drawer.getByText("Plate assay results", { exact: true }).first().waitFor();
    await capture(page, "07-assay-activity");
    const details = drawer.locator("details.agent-session-disclosure");
    if (!await details.evaluate(el => el.open)) await details.locator(":scope > summary").click();
    const grant = details.getByLabel("Agent policy AssayAccess", { exact: true });
    await grant.getByText(/Plate assay, signal 6 .*48 assigned wells .*3 omitted/).waitFor();
    assert.ok(await grant.getByRole("combobox", { name: "Agent permission mode" }).isDisabled());
    await grant.getByText("Granted scope", { exact: true }).click();
    await grant.getByText(view_sha256, { exact: true }).scrollIntoViewIfNeeded();
    await capture(page, "08-assay-scope");
    await button(grant, "Revoke access").click();
    await waitForSnapshot(page, s => s.agent_sessions?.policies.some(p => p.policy_sha256 === hash && p.revoked), "revoke assay");
    await denied(request());
    return { pin, hash, driver: await sha256(import.meta.filename), sdk: await sha256(helper),
      pages: 4, wells: rows.length, omitted: 3, revoked: true };
  } finally { await client.close(); }
}
