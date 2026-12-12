import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import path from "node:path";

import { assertPolicyRefusal } from "./live-assistant-comparison.qa.mjs";
import { startCodexHost } from "./live-assistant-codex-host.qa.mjs";
import { run, sha256 } from "./research-model-workbench.qa.mjs";
import { waitForSnapshot } from "./workbench-qa-helpers.mjs";

const modelId = "cellpose-sam-v2";
const alternative = "stardist-2d-versatile-fluo";
const requiredVersion = "4.2.1.1";
const publisherRevision = "7c61431b5fbb078f3296754bd15d9f51b320f837";
export const cellposePickerTitle = "Import verified Cellpose-SAM v2 checkpoint";

export async function runAssistantModelSetup({ page, config, source, profile, access, local, checkpoint }) {
  const bundledPolicy = path.join(access, "agent-policy.json");
  const modelHome = path.join(profile, "models");
  const managedCheckpoint = path.join(modelHome, "cellpose", requiredVersion, "cpsam_v2");
  const policySha = await sha256(bundledPolicy);
  const serverId = `loci-research-${policySha.slice(0, 12)}`;
  const workspace = path.join(access, "codex-workspace");
  const configFile = path.join(workspace, ".codex", "config.toml");
  const { stdout } = await run(config.python, ["-c",
    "import json, sys, tomllib; from pathlib import Path; print(json.dumps(tomllib.loads(Path(sys.argv[1]).read_text())['mcp_servers']))",
    configFile], { timeout: 15_000 });
  const servers = JSON.parse(stdout);
  assert.deepEqual(Object.keys(servers), [serverId]);
  assert.deepEqual(servers[serverId], {
    command: config.worker, args: ["--cli", "mcp", "--policy", bundledPolicy], env: { LOCI_MODEL_HOME: modelHome },
  });
  const policy = JSON.parse(await fs.readFile(bundledPolicy, "utf8"));
  assert.ok(policy.operations.includes("request_model_setup"));
  assert.ok(!policy.operations.includes("cellpose_preview"));
  assert.ok(!policy.operations.includes("cellpose_adopt"));
  await assert.rejects(fs.stat(managedCheckpoint), { code: "ENOENT" });

  const host = await startCodexHost({ executable: config.codexHost, workspace, serverId, server: servers[serverId],
    transcript: path.join(local, "codex-model-setup-events.jsonl") });
  async function turn(tool, args) {
    const calls = await host.turn(
      `For the public BBBC034 study, call ${tool} exactly once with these JSON arguments: ${JSON.stringify(args)}. ` +
      "Use no other tools and stop after its response, even if Loci says that human approval is pending.",
    );
    assert.equal(calls.length, 1);
    assert.equal(calls[0].tool, tool);
    assert.deepEqual(calls[0].arguments, args);
    return calls[0];
  }

  try {
    assert.ok(host.info.tools.includes("request_model_setup"));
    const discovery = await turn("model_setup_offer", { model_id: modelId });
    const offer = discovery.result?.structuredContent;
    assert.equal(offer?.checkpoint_sha256, config.cellpose.weightsHash);
    assert.equal(offer.cellpose_version, requiredVersion);
    assert.equal(offer.artifact_id, "cpsam_v2");
    assert.equal(offer.size_bytes, (await fs.stat(config.cellpose.weights)).size);
    assert.equal(offer.publisher_revision, publisherRevision);
    assert.equal(offer.publisher_page, `https://huggingface.co/mouseland/cellpose-sam/blob/${publisherRevision}/cpsam_v2`);
    assert.equal(offer.checkpoint_verified, false);
    assert.equal(offer.runtime_version_matches, true);
    assert.equal(offer.request_available, true);

    const args = { model_id: modelId, checkpoint_sha256: offer.checkpoint_sha256, source_id: source.id };
    assert.equal((await host.call("model_setup_offer", { model_id: alternative })).request_available, false);
    await host.callResponse("request_model_setup", { ...args, model_id: alternative }, true);
    await host.callResponse("request_model_setup", { ...args, url: offer.publisher_page }, true);
    assertPolicyRefusal(await host.callResponse("inspect_action", { operation: "cellpose_model_status", request: {} }, true));
    const matches = approval => approval.operation === "request_model_setup" &&
      approval.policy_sha256 === policySha && approval.source_id === source.id;
    const pending = waitForSnapshot(page, s => s?.agent_sessions?.approvals.some(a => matches(a) && a.state === "pending"),
      "human approval for exact Cellpose setup", 120_000);
    const response = turn("request_model_setup", args);
    const waiting = call => call.status === "failed" &&
      call.result?.content?.some(part => part.text?.includes("request is pending in the Agent Session panel"));
    const before = await Promise.race([pending, response.then(call => {
      assert.ok(waiting(call), "Setup request returned without human approval");
      return pending;
    })]);
    const matching = before.agent_sessions.approvals.filter(matches);
    assert.equal(matching.length, 1, "Refusals must not create approvals");
    const [approval] = matching;
    assert.equal(approval.source_sha256, source.sha256);
    assert.deepEqual(before.jobs, []);
    await assert.rejects(fs.stat(managedCheckpoint), { code: "ENOENT" });
    await page.getByRole("button", { name: "Agent session status", exact: true }).click();
    const card = page.getByLabel("Pending approval for request_model_setup", { exact: true });
    await card.getByText(`cpsam_v2, Cellpose ${requiredVersion}, CPU`, { exact: true }).waitFor();
    await card.getByText(offer.checkpoint_sha256, { exact: true }).waitFor();
    await card.getByText(offer.publisher_page, { exact: true }).waitFor();
    await card.getByText(`${offer.size_bytes.toLocaleString()} bytes`, { exact: true }).waitFor();
    await checkpoint("setup-request-before-consent", before);
    await card.getByRole("button", { name: "Approve request_model_setup", exact: true }).click();

    const zoo = page.getByRole("dialog", { name: "Model Zoo", exact: true });
    const details = zoo.getByRole("region", { name: "Cellpose-SAM v2 details", exact: true });
    const openAnalyze = details.getByRole("button", { name: "Open Cellpose-SAM v2 in Analyze", exact: true });
    await openAnalyze.waitFor();
    assert.equal(await details.getByLabel("Cellpose checkpoint", { exact: true }).inputValue(), modelId);
    await assert.rejects(fs.stat(managedCheckpoint), { code: "ENOENT" });
    const initial = await response;
    const accepted = waiting(initial) ? await turn("request_model_setup", args) : initial;
    assert.equal(accepted.result?.structuredContent?.state, "researcher_accepted_setup_request");
    assert.equal(accepted.result.structuredContent.approval_id, approval.id);
    const consent = await waitForSnapshot(page, s => s?.agent_sessions?.approvals.some(a =>
      a.id === approval.id && a.state === "consumed"), "consumed setup consent");
    await checkpoint("setup-model-details-before-install", consent);
    await openAnalyze.click();
    const cellpose = page.locator(".cellpose-panel");
    const installation = config.downloadCellposeSetup ? "Download verified checkpoint" : "Import checkpoint…";
    await cellpose.getByRole("button", { name: "Download verified checkpoint", exact: true }).waitFor();
    await cellpose.getByRole("button", { name: "Import checkpoint…", exact: true }).waitFor();
    await cellpose.getByRole("button", { name: installation, exact: true }).click();
    await cellpose.getByText("Ready locally", { exact: true }).waitFor({
      timeout: config.downloadCellposeSetup ? 1_200_000 : 60_000,
    });
    assert.equal(await sha256(managedCheckpoint), offer.checkpoint_sha256);
    assert.equal((await host.call("model_setup_offer", { model_id: modelId })).checkpoint_verified, true);
    assertPolicyRefusal(await host.callResponse("inspect_action", { operation: "cellpose_model_status", request: {} }, true));
    const after = await waitForSnapshot(page, s => s?.agent_sessions?.approvals.some(a =>
      a.id === approval.id && a.state === "consumed"), "consumed setup consent");
    assert.deepEqual(after.jobs, []);
    await checkpoint("setup-checkpoint-verified", after);
    return {
      assistant: host.info.host, assistant_model: host.info.model, approval_id: approval.id,
      source_sha256: source.sha256, setup_policy_sha256: policySha, publisher_revision: publisherRevision,
      artifact_id: offer.artifact_id, artifact_size_bytes: offer.size_bytes, checkpoint_sha256: offer.checkpoint_sha256,
      cellpose_version: requiredVersion, model_turns: ["model_setup_offer", "request_model_setup"],
      installer: config.downloadCellposeSetup ? "Workbench download from registered publisher transport"
        : "Workbench Cellpose import with isolated native picker substitution",
      refused: [alternative, "arbitrary URL argument", "Cellpose inference without a fresh grant"],
    };
  } finally {
    await host.close();
  }
}
