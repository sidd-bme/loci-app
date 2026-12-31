/** Optional --check-assistant or --check-table-only after cold study reopen.
 * LOCI_QA_MCP_PYTHON selects a Python 3.11+ interpreter with the installed MCP SDK.
 * Defaults to LOCI_QA_REFERENCE_PYTHON (or the driver's engine venv). The driver
 * supplies only the destination picker responses. All grants and revocation use
 * the visible controls. The table-only journey issues one restricted policy and
 * compares its digest to the UI. For the study journey, both passes use Assistant client =
 * Codex, Assistant access level = Inspect, Session permission mode = Read only and Agent
 * source access = All current study sources. The second pass uses Choose saved Cells table
 * and the Saved Cells table combobox. Revoke access is scoped to that bundle's policy card.
 * The path-free cells-assistant.json records policy hashes, generated config hashes,
 * checked counts and denials. No host chat, network provider or model is used.
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createInterface } from "node:readline";
import path from "node:path";
import { selectWorkbenchTool, waitForSnapshot } from "./workbench-qa-helpers.mjs";

export const assistantClient = path.resolve(import.meta.dirname, "../../scripts/qa/cells-assistant-stdio.py");

async function sdk(phase, { python, output, worker, bundle }, revoke) {
  const child = spawn(python, [assistantClient, phase, "--output", output, "--worker", worker, "--bundle", bundle],
    { stdio: ["pipe", "pipe", "inherit"], timeout: 180_000 });
  const closed = once(child, "close");
  closed.catch(() => {});
  child.stdin.on("error", () => {}); // Check exit status for a prematurely closed client.
  let result;
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      const message = JSON.parse(line);
      if (message.event === "revoke" && revoke) {
        await revoke(message.policy_sha256);
        child.stdin.end("revoked\n");
      } else {
        assert.equal(result, undefined, "Unexpected extra SDK response");
        result = message;
      }
    }
    assert.equal((await closed)[0], 0, "Cells SDK verification failed");
    assert.ok(result?.policy_sha256);
    return result;
  } finally {
    child.stdin.end(); // EOF releases a client waiting for revocation, including on a UI failure.
    await closed;
  }
}

export async function checkCellsAssistant({ app, page, output, worker, python, originalId, correctedId, tableOnly = false }) {
  const panel = page.locator(".research-agent");
  const setup = panel.getByLabel("Created agent access receipt", { exact: true });
  const choose = panel.getByRole("button", { name: "Choose saved Cells table", exact: true });
  const grant = panel.getByRole("button", { name: /^Grant selected access to / });
  async function issue(phase) {
    const bundle = path.join(output, "cells-access-" + phase);
    await app.evaluate(({ dialog }, destination) => {
      dialog.showSaveDialog = async (...args) => {
        if (args.at(-1)?.title !== "Create private MCP access bundle") throw new Error("Unexpected Cells grant dialog");
        return { canceled: false, filePath: destination };
      };
    }, bundle);
    await grant.click();
    await waitForSnapshot(page, state => state?.agent_sessions?.policies.some(p => p.bundle_name === path.basename(bundle)), "published Cells access bundle", 120_000);
    await setup.getByRole("status").filter({ hasText: /^Waiting for your assistant$/ }).waitFor();
    return bundle;
  }
  const level = panel.getByLabel("Assistant access level", { exact: true });
  async function selectClient() {
    await selectWorkbenchTool(page, "Agent");
    await panel.getByLabel("Assistant client", { exact: true }).selectOption("codex");
  }
  async function configureStudyRead() {
    await selectClient();
    await level.selectOption("inspect");
    await panel.getByLabel("Session permission mode", { exact: true }).selectOption("inspect_only");
    await panel.getByLabel("Exact recipe validation", { exact: true }).waitFor();
    await panel.getByText("Customize permissions", { exact: true }).click();
    await panel.getByLabel("Agent source access", { exact: true }).selectOption("study");
    await choose.waitFor();
  }
  let initial;
  if (tableOnly) {
    await selectClient();
    await level.selectOption("saved-table-only");
    await panel.getByRole("button", { name: "Grant selected access to saved Cells table", exact: true }).waitFor();
    assert.ok(await grant.isDisabled());
    assert.equal(await panel.getByLabel("Agent source access", { exact: true }).count(), 0);
  } else {
    await configureStudyRead();
    initial = await sdk("default", { output, worker, python, bundle: await issue("default") });
    assert.equal(initial.unselected_denied, true);
    await setup.getByText(initial.policy_sha256, { exact: true }).waitFor({ state: "attached" });
    // Re-enter the native form to create an independent setup from its default state.
    await selectWorkbenchTool(page, "Study", "Cells");
    await configureStudyRead();
    await choose.click();
  }
  const tables = panel.getByRole("combobox", { name: "Saved Cells table", exact: true });
  assert.equal(await tables.inputValue(), "");
  await tables.locator(`option[value="${correctedId}"]`).waitFor({ state: "attached" });
  await tables.selectOption(originalId);
  await panel.getByText(/Share object labels, raw mean values/).waitFor();
  let tableHash;
  if (tableOnly) {
    const details = panel.locator("details").filter({ has: page.getByText("Selected table SHA-256", { exact: true }) });
    tableHash = (await details.locator("code").last().textContent()).trim();
    assert.match(tableHash, /^[a-f0-9]{64}$/);
    assert.equal(tableHash.slice(0, 32), originalId);
    assert.equal(await tables.inputValue(), originalId);
    assert.equal(await level.inputValue(), "saved-table-only");
  }
  const phase = tableOnly ? "table-only" : "selected";
  const bundle = await issue(phase);
  if (tableOnly) await setup.getByText(tableHash, { exact: true }).waitFor({ state: "attached" });
  const selected = await sdk(phase, { output, worker, python, bundle }, async digest => {
    await setup.getByText(digest, { exact: true }).waitFor({ state: "attached" });
    const match = p => p.policy_sha256 === digest && p.bundle_name === path.basename(bundle);
    await waitForSnapshot(page, state => state?.agent_sessions?.policies.some(match) &&
      state.agent_sessions.sessions.some(s => s.policy_sha256 === digest && s.state === "connected_idle"), "selected SDK session");
    const view = setup.getByRole("button", { name: "View agent workspace", exact: true });
    if (!(await view.isVisible())) {
      const refresh = setup.getByRole("button", { name: "Check connection", exact: true });
      if (await refresh.isVisible()) await refresh.click({ timeout: 2000 }).catch(async e => { if (!(await view.isVisible())) throw e; });
    }
    await view.click();
    const card = page.getByLabel("Agent policy " + path.basename(bundle), { exact: true });
    if (!(await card.isVisible())) await page.getByRole("button", { name: /^Connection and permissions,/ }).click();
    await card.getByRole("button", { name: "Revoke access", exact: true }).click();
    await waitForSnapshot(page, state => state?.agent_sessions?.policies.some(p => match(p) && p.revoked), "selected policy revoked");
  });
  assert.equal(selected.revoked_session_denied, true);
  if (tableOnly) {
    assert.equal(selected.report_hash, tableHash);
    return { schema: "loci.packaged-cells-table-only/v1", transport: "generated-codex-stdio", selected };
  }
  return { schema: "loci.packaged-cells-assistant-qa/v1", transport: "generated-codex-stdio", initial, selected };
}
