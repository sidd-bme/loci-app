// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ComputeHost, ProvisionPlan, SetupGrant } from "../shared/compute-provision";
import ComputeSettings from "./ComputeSettings";

afterEach(cleanup);
const draft = { alias: "fixture", id: "a".repeat(32), revision: 7, host_key_sha256: "SHA256:trusted" };
const resources = { cpus: 1, memory_mb: 4096, wall_minutes: 5, gpus: 0 } as const;
const host: ComputeHost = {
  alias: draft.alias, python: "3.13", arch: "x86_64", python_sha256: "b".repeat(64), glibc: "2.34",
  schedulers: ["pbspro", "slurm"], has_venv: true, has_apptainer: true,
  workspaces: [{ id: "home", available_bytes: 1234567890 }, { id: "scratch", available_bytes: 9876543210 }],
};
const plan: ProvisionPlan = {
  id: "c".repeat(32), alias: draft.alias, host_key_sha256: draft.host_key_sha256, expected_revision: 0,
  resources, queue: "auto_free", account: null, scheduler: "pbspro", workspace: "scratch", plan_sha256: "d".repeat(64),
  bundle_sha256: "e".repeat(64), python: host.python, arch: host.arch, python_sha256: host.python_sha256,
  wheel_count: 22, engine_version: "0.2.0", total_bytes: 12345678, transfer_bytes: 1234567, uploaded_bytes: 0,
  required_bytes: 200000000, available_bytes: 9876543210, state: "planned",
  expires_at: new Date(Date.now() + 3600000).toISOString(), job_id: null, message: "", verified_at: null,
  runtime_sha256: null, installed_bytes: null, reused: false, profile_revision: null,
};
const verified: ProvisionPlan = {
  ...plan, state: "verified", verified_at: "2026-12-01T05:04:03Z", runtime_sha256: "f".repeat(64),
  installed_bytes: 23456789, profile_revision: 1,
};
const target = { id: "f".repeat(32), alias: plan.alias, revision: 1, scheduler: plan.scheduler, resources,
  runtime_ready: true, readiness_checked_at: verified.verified_at };
const key = { id: plan.id, plan_sha256: plan.plan_sha256 };
const grant: SetupGrant = { ...key, grant_id: "1".repeat(32), applied: false, state: "active",
  expires_at: new Date(Date.now() + 14 * 60_000).toISOString() };
const grantKey = { ...key, grant_id: grant.grant_id };
const identity = { draft_id: draft.id, draft_revision: draft.revision };
const button = (name: string) => screen.getByRole("button", { name });
const click = async (name: string) => {
  await waitFor(() => expect(button(name)).toBeEnabled());
  fireEvent.click(button(name));
};
const set = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

function fixture(saved?: ProvisionPlan, permission?: SetupGrant) {
  const data = { saved, permission, targets: [] as typeof target[], host, plan: plan as ProvisionPlan | null };
  const computeTargets = vi.fn(async (operation: string, _request: Record<string, unknown>): Promise<unknown> => {
    switch (operation) {
      case "list": return { targets: data.targets, study_profiles: [], setup_plans: data.saved ? [data.saved] : [],
        setup_grants: data.permission ? [data.permission] : [] };
      case "setup_grant": data.permission = grant; return { grant };
      case "setup_pause": case "setup_resume": case "setup_revoke":
        data.permission = { ...data.permission!,
          state: operation === "setup_pause" ? "paused" : operation === "setup_resume" ? "active" : "revoked" };
        return { grant: data.permission };
      case "copy_setup_command": return { copied: true };
      case "import_ssh": return { draft };
      case "inspect_host": return { host: data.host };
      case "plan_downloaded":
      case "plan_setup":
        if (!data.plan) return null;
        data.saved = data.plan;
        break;
      case "apply_setup": data.saved = { ...data.saved!, state: "queued", job_id: "42.site" }; break;
      case "setup_status": data.saved = verified; data.targets = [target]; break;
      case "cancel_setup": data.saved = { ...data.saved!, state: "cancelled" }; break;
      default: throw new Error("Unexpected operation");
    }
    return { plan: data.saved };
  });
  const open = () => render(<ComputeSettings api={{ computeTargets }} />);
  const actions = () => computeTargets.mock.calls.filter(([op]) => op !== "list");
  return { data, open, actions, computeTargets };
}

async function start() {
  await click("Set up a new worker");
  set("SSH alias", draft.alias);
  await click("Import alias");
  await screen.findByText(draft.host_key_sha256);
}
async function inspect() {
  await click("Inspect host");
  await waitFor(() => expect(button("Choose bundle folder")).toBeEnabled());
}

it("shows the specific timeout once and never retries without approval", async () => {
  const message = "Installation ran out of time. Review a new plan with a longer time limit.";
  const { actions, open } = fixture({ ...plan, state: "failed", message, job_id: "42.site" });
  open();
  await click("Review failure");
  expect(await screen.findByRole("alert")).toHaveTextContent(message);
  expect(screen.getAllByText(message)).toHaveLength(1);
  expect(screen.queryByText(/storage quota/)).toBeNull();
  expect(actions()).toEqual([]);
});

it("keeps import local, requires explicit SSH inspection, pins the reviewed CPU bundle and recovers without resubmitting", async () => {
  const { actions, open, data } = fixture();
  const first = open();
  await start();
  expect(actions()).toEqual([["import_ssh", { alias: draft.alias }]]);
  await inspect();
  expect(actions().at(-1)).toEqual(["inspect_host", identity]);
  expect(screen.queryByRole("option", { name: "Standalone VM" })).toBeNull();
  expect(screen.queryByLabelText("Resource preset")).toBeNull();
  set("Workspace", "scratch");
  set("Scheduler", "pbspro");
  set("Queue", "auto_free");
  set("Manifest SHA-256", "e".repeat(63));
  await click("Choose bundle folder");
  expect(screen.getByLabelText("Manifest SHA-256")).toBeInvalid();
  expect(actions()).toHaveLength(2);
  set("Manifest SHA-256", plan.bundle_sha256.toUpperCase());
  data.plan = null;
  await click("Choose bundle folder");
  expect(actions().at(-1)).toEqual(["plan_setup", {
    ...identity, expected_revision: 0, workspace: "scratch", scheduler: "pbspro", queue: "auto_free", account: null,
    resources, bundle_sha256: plan.bundle_sha256, allow_direct_compute: false,
  }]);
  expect(screen.getByLabelText("Queue")).toHaveValue("auto_free");
  data.plan = plan;
  await click("Choose bundle folder");
  expect(await screen.findByText(`${plan.transfer_bytes.toLocaleString()} bytes`)).toBeVisible();
  expect(screen.getByText(plan.bundle_sha256)).toBeVisible();
  expect(screen.getByText(host.python_sha256)).toBeVisible();
  expect(screen.getByText(/no images/)).toBeVisible();
  expect(screen.getByText(/PBS Pro, queue auto_free/)).toBeVisible();
  expect(screen.queryByLabelText("Queue")).toBeNull();
  expect(actions().filter(([op]) => op === "apply_setup")).toHaveLength(0);
  await click("Approve and install");
  await screen.findByText("42.site");
  expect(actions().at(-1)).toEqual(["apply_setup", { ...key, approved: true }]);
  first.unmount();
  open();
  await click("Resume setup");
  expect(actions()).toHaveLength(5);
  await click("Check setup status");
  await screen.findByText(verified.runtime_sha256!);
  expect(actions().at(-1)).toEqual(["setup_status", key]);
  await click("Close");
  const list = screen.getByRole("list", { name: "Saved compute targets" });
  expect(list).toHaveTextContent("CPU check passed");
  expect(list).not.toHaveTextContent("Needs queue test");
  await click("View setup receipt");
  expect(screen.queryByRole("button", { name: "Approve and install" })).toBeNull();
  await click("Close");
  data.targets = [{ ...target, revision: 2 }];
  fireEvent.focus(window);
  await within(list).findByText("Needs queue test");
  expect(list).not.toHaveTextContent("CPU check passed");
  expect(actions().filter(([op]) => op === "apply_setup")).toHaveLength(1);
});

it("requires direct VM authorization when no scheduler is found and sends no batch fields", async () => {
  const { open, actions, data } = fixture();
  data.host = { ...host, schedulers: [], workspaces: host.workspaces.slice(0, 1) };
  data.plan = { ...plan, scheduler: "direct", queue: null, workspace: "home" };
  open();
  await start();
  await inspect();
  expect(screen.queryByRole("option", { name: /scratch folder/ })).toBeNull();
  set("Workspace", "home");
  set("Scheduler", "direct");
  set("Manifest SHA-256", plan.bundle_sha256);
  await click("Choose bundle folder");
  expect(actions()).toHaveLength(2);
  fireEvent.click(screen.getByRole("checkbox", { name: /standalone VM/ }));
  await click("Choose bundle folder");
  expect(actions().at(-1)).toEqual(["plan_setup", expect.objectContaining({
    scheduler: "direct", account: null, queue: null, allow_direct_compute: true,
  })]);
  await screen.findByText("Standalone VM");
  await click("Close");
  await click("Resume setup");
  expect(actions()).toHaveLength(3);
});

it("preserves the imported revision, clears a changed scheduler's queue and rejects a mismatched account", async () => {
  const { open, actions, data } = fixture();
  data.targets = [target];
  data.plan = { ...plan, scheduler: "slurm", expected_revision: target.revision };
  open();
  await start();
  await inspect();
  set("Workspace", "scratch");
  set("Scheduler", "pbs");
  set("Queue", "old");
  set("Scheduler", "slurm");
  expect(screen.getByLabelText("Partition")).toHaveValue("");
  set("Partition", "auto_free");
  set("Scheduler account", "lab42");
  set("Manifest SHA-256", plan.bundle_sha256);
  await click("Choose bundle folder");
  expect(actions().at(-1)).toEqual(["plan_setup", expect.objectContaining({
    expected_revision: 1, scheduler: "slurm", queue: "auto_free", account: "lab42",
  })]);
  expect(await screen.findByRole("alert")).toHaveTextContent("does not match");
  expect(screen.queryByRole("button", { name: "Approve and install" })).toBeNull();
});

it("blocks stale and expired plans without starting an installation or contacting the server", async () => {
  for (const saved of [plan, { ...plan, expires_at: "2025-01-01T00:00:00Z" }]) {
    const { open, actions, data } = fixture(saved);
    if (saved === plan) data.targets = [target];
    const panel = open();
    await click("Resume setup");
    expect(screen.queryByRole("button", { name: "Approve and install" })).toBeNull();
    expect(actions()).toEqual([]);
    panel.unmount();
  }
});

it("replaces the approval prompt and old transfer status until the install reply is reconciled", async () => {
  const message = "Ready for review. No files transferred.";
  const { open, computeTargets, actions } = fixture({ ...plan, message, transfer_bytes: plan.total_bytes });
  open();
  await click("Resume setup");
  expect(screen.getByText(message)).toBeVisible();
  expect(screen.getByText(`${plan.total_bytes.toLocaleString()} bytes`)).toBeVisible();
  let reject!: (error: Error) => void;
  computeTargets.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
  await click("Approve and install");
  expect(screen.getByText(/Sending the worker bundle/)).toHaveAttribute("role", "status");
  const setup = screen.getByRole("group", { name: "Worker setup" });
  expect(setup).not.toHaveTextContent(/Awaiting approval|No files transferred|Approve by|close this panel/);
  expect(screen.queryByRole("button", { name: "Check setup status" })).toBeNull();
  await act(async () => reject(new Error("timeout")));
  expect(await screen.findByText(/Status uncertain/)).toBeVisible();
  expect(setup).not.toHaveTextContent(/Awaiting approval|No files transferred|Approve by|Sending the worker/);
  expect(screen.queryByRole("button", { name: "Approve and install" })).toBeNull();
  computeTargets.mockResolvedValueOnce({ plan: { ...verified, transfer_bytes: plan.total_bytes } });
  await click("Check setup status");
  expect(await screen.findByText(verified.runtime_sha256!)).toBeVisible();
  expect(actions()).toEqual([["apply_setup", { ...key, approved: true }], ["setup_status", key]]);
});

it("offers status recovery after a lost upload reply and suppresses raw SSH diagnostics", async () => {
  const { open, computeTargets, actions } = fixture({ ...plan, state: "uploading", uploaded_bytes: 12345 });
  open();
  await click("Resume setup");
  let reject!: (reason: Error) => void;
  computeTargets.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
  await click("Resume upload");
  expect(screen.getByText(/Sending the worker bundle/)).toBeVisible();
  expect(button("Close")).toBeDisabled();
  expect(screen.getByRole("group", { name: "Worker setup" })).not.toHaveTextContent(/Upload incomplete|Approve by|Uploaded/);
  await act(async () => reject(new Error("lab@private.example /home/private/bundle")));
  expect(await screen.findByRole("alert")).not.toHaveTextContent(/private|lab@/);
  expect(screen.queryByRole("button", { name: "Resume upload" })).toBeNull();
  await click("Check setup status");
  await screen.findByText(verified.runtime_sha256!);
  expect(actions()).toEqual([["apply_setup", { ...key, approved: true }], ["setup_status", key]]);
});

it("explains what cancellation leaves behind and never requests approval or another job", async () => {
  const { open, actions } = fixture({ ...plan, state: "running" });
  open();
  await click("Resume setup");
  fireEvent.click(screen.getByText("Cancel this setup"));
  expect(screen.getByText(/cannot stop an installer/)).toBeVisible();
  await click("Cancel setup");
  await screen.findByText(/Setup cancelled. Remote files/);
  expect(actions()).toEqual([["cancel_setup", key]]);
  await click("Close");
  expect(screen.queryByRole("button", { name: "Resume setup" })).toBeNull();
});

it("refuses another plan's verified receipt", async () => {
  const { open, computeTargets } = fixture({ ...plan, state: "queued" });
  open();
  await click("Resume setup");
  computeTargets.mockResolvedValueOnce({ plan: { ...verified, plan_sha256: "4".repeat(64) } });
  await click("Check setup status");
  expect(await screen.findByRole("alert")).toHaveTextContent("does not match");
  expect(screen.queryByText(/CPU check passed/)).toBeNull();
});

it("keeps a failed inspection private and retries against the same imported identity", async () => {
  const { open, actions, data, computeTargets } = fixture();
  open();
  await start();
  computeTargets.mockRejectedValueOnce(new Error("Host key changed for account@site /home/secret/key"));
  await click("Inspect host");
  const alert = await screen.findByRole("alert");
  expect(alert).toHaveTextContent("Verify the host key");
  expect(alert).not.toHaveTextContent(/account|site \/|secret/);
  data.host = { ...host, has_venv: false };
  await click("Inspect host");
  expect(await screen.findByRole("alert")).toHaveTextContent("venv module");
  expect(screen.queryByRole("button", { name: "Choose bundle folder" })).toBeNull();
  expect(actions().slice(1)).toEqual([["inspect_host", identity], ["inspect_host", identity]]);
});

it("disables approval on a concurrent change to the transfer and restores keyboard focus on close", async () => {
  const { open, data, actions } = fixture(plan);
  open();
  await click("Resume setup");
  expect(button("Approve and install")).toBeEnabled();
  data.saved = { ...plan, transfer_bytes: 1 };
  fireEvent.focus(window);
  expect(await screen.findByRole("alert")).toHaveTextContent("target changed");
  expect(screen.queryByRole("button", { name: "Approve and install" })).toBeNull();
  fireEvent.keyDown(button("Close"), { key: "Escape" });
  expect(button("Resume setup")).toHaveFocus();
  expect(actions()).toEqual([]);
});

it("returns to a safe action if the saved list fails or a setup disappears while closing", async () => {
  const { open, computeTargets, data, actions } = fixture(plan);
  open();
  await click("Resume setup");
  let reject!: (error: Error) => void;
  computeTargets.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
  fireEvent.focus(window);
  fireEvent.keyDown(button("Close"), { key: "Escape" });
  expect(button("Resume setup")).toBeDisabled();
  await act(async () => reject(new Error("offline")));
  expect(button("Refresh targets")).toHaveFocus();
  expect(button("Resume setup")).toBeDisabled();
  data.saved = undefined;
  await click("Refresh targets");
  await waitFor(() => expect(button("Add target")).toHaveFocus());
  expect(screen.queryByRole("button", { name: "Resume setup" })).toBeNull();
  expect(actions()).toEqual([]);
});

it("keeps a failed job separate from a verified target and hides unsafe diagnostics", async () => {
  const { open, actions } = fixture({ ...plan, state: "failed", message: "Error: lab@host /home/private/temp" });
  open();
  await click("Review failure");
  expect(screen.getByRole("alert")).toHaveTextContent("start a new plan");
  expect(document.body).not.toHaveTextContent(/private\/temp|lab@host|CPU check passed/);
  expect(screen.queryByRole("button", { name: "Approve and install" })).toBeNull();
  expect(actions()).toEqual([]);
});

it("requires separate assistant confirmation and pins every permission action to the reviewed plan and grant", async () => {
  const { open, actions } = fixture(plan);
  open();
  await click("Resume setup");
  expect(screen.queryByRole("button", { name: "Confirm assistant setup" })).toBeNull();
  await click("Allow assistant setup…");
  expect(screen.getByText(/up to 15 minutes/)).toBeVisible();
  expect(screen.getByText(/no study, image or analysis access/)).toBeVisible();
  await click("Go back");
  expect(button("Allow assistant setup…")).toHaveFocus();
  await click("Allow assistant setup…");
  expect(actions()).toEqual([]);
  await click("Confirm assistant setup");
  expect(await screen.findByText("Assistant access is active")).toBeVisible();
  expect(actions()).toEqual([["setup_grant", { ...key, approved: true }]]);
  expect(screen.queryByRole("button", { name: "Approve and install" })).toBeNull();
  await click("Copy assistant command");
  expect(await screen.findByText(/Command copied/)).toBeVisible();
  expect(document.body).not.toHaveTextContent(grant.grant_id);
  await click("Pause access");
  expect(await screen.findByText("Assistant access is paused")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Copy assistant command" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Approve and install" })).toBeNull();
  await click("Resume access");
  await click("Revoke access");
  expect(await screen.findByText("Assistant access is revoked")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Copy assistant command" })).toBeNull();
  expect(actions().slice(1)).toEqual(["copy_setup_command", "setup_pause", "setup_resume", "setup_revoke"]
    .map(op => [op, grantKey]));
});

it("reads assistant progress locally and keeps permission revocable on the verified receipt", async () => {
  const { open, actions, data } = fixture(plan, grant);
  open();
  await click("Resume setup");
  data.saved = { ...plan, state: "queued", job_id: "913" };
  data.permission = { ...grant, applied: true };
  await click("Refresh assistant progress");
  expect(await screen.findByText("fixture (Queued)")).toBeVisible();
  expect(screen.getByText(/Assistant requested installation/)).toBeVisible();
  data.saved = verified;
  data.targets = [target];
  await click("Refresh assistant progress");
  expect(await screen.findByText(verified.runtime_sha256!)).toBeVisible();
  await click("Close");
  await click("View setup receipt");
  expect(screen.queryByRole("button", { name: "Allow assistant setup…" })).toBeNull();
  expect(actions()).toEqual([]);
  await click("Revoke access");
  expect(await screen.findByText("Assistant access is revoked")).toBeVisible();
  expect(actions()).toEqual([["setup_revoke", grantKey]]);
});

it("expires an open assistant permission without polling or extending it", async () => {
  const { open, actions, computeTargets } = fixture(plan, grant);
  open();
  await click("Resume setup");
  const previous = computeTargets.mock.calls.length;
  vi.useFakeTimers();
  try {
    // Re-open under controlled time to install the expiry timer without an arbitrary delay.
    fireEvent.click(button("Close"));
    fireEvent.click(button("Resume setup"));
    expect(button("Copy assistant command")).toBeEnabled();
    await act(async () => { vi.advanceTimersByTime(15 * 60_000); });
    expect(screen.getByText("Assistant access is expired")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Copy assistant command" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Resume access" })).toBeNull();
    expect(computeTargets.mock.calls).toHaveLength(previous);
    expect(actions()).toEqual([]);
  } finally { vi.useRealTimers(); }
});

it("rejects another plan’s permission and never renders a failed clipboard command", async () => {
  const { open, computeTargets, data } = fixture(plan);
  open();
  await click("Resume setup");
  await click("Allow assistant setup…");
  computeTargets.mockResolvedValueOnce({ grant: { ...grant, plan_sha256: "2".repeat(64) } });
  await click("Confirm assistant setup");
  expect(await screen.findByRole("alert")).toHaveTextContent("Could not confirm assistant access");
  expect(screen.queryByRole("button", { name: "Copy assistant command" })).toBeNull();
  data.permission = grant;
  fireEvent.focus(window);
  await screen.findByText("Assistant access is active");
  computeTargets.mockRejectedValueOnce(new Error("private command /private/key --secret-token"));
  await click("Copy assistant command");
  expect(await screen.findByRole("alert")).not.toHaveTextContent(/secret-token|private/);
  expect(screen.queryByText(/Command copied/)).toBeNull();
});

it.each(["cpu", "cu126"] as const)("binds the %s training bundle, allocation and proposed setup before approval", async training => {
  const { actions, open, data } = fixture();
  const request = { cpus: 2, memory_mb:8192, wall_minutes:30, gpus:training === "cpu" ? 0 as const : 1 as const };
  data.plan = { ...plan, training, resources: request };
  open();
  await start();
  await inspect();
  set("Workspace","scratch");
  set("Scheduler","pbspro");
  set("Queue","auto_free");
  set("Worker type",training);
  set("Manifest SHA-256",plan.bundle_sha256);
  await click("Choose bundle folder");
  await screen.findByText("Review worker setup");
  expect(actions().at(-1)).toEqual(["plan_setup",expect.objectContaining({resources:request, training})]);
  expect(document.body).toHaveTextContent(training === "cpu" ? "Torch 2.13 on CPU" : "Torch 2.13 on CUDA 12.6");
  expect(document.body).toHaveTextContent(training === "cpu" ? "2 CPUs, 8 GiB" : "1 GPU, 2 CPUs, 8 GiB");
  expect(actions().some(([op]) => op === "apply_setup")).toBe(false);
});

it("refuses a GPU plan in response to a CPU request and does not offer training on an older Python", async () => {
  const { data,open,actions } = fixture();
  data.host = { ...host, python:"3.12" };
  data.plan = { ...plan, python:"3.12", training:"cu126",resources:{...resources,gpus:1} };
  open();
  await start();
  await inspect();
  expect(screen.getByRole("option",{name:"Cell training on NVIDIA GPU"})).toBeDisabled();
  set("Workspace","scratch");
  set("Scheduler","pbspro");
  set("Queue","auto_free");
  set("Manifest SHA-256",plan.bundle_sha256);
  await click("Choose bundle folder");
  await screen.findByText(/does not match this server/);
  expect(screen.queryByText("Review worker setup")).toBeNull();
  expect(actions().some(([op]) => op === "apply_setup")).toBe(false);
});

const selection = { python: "3.13", glibc: "2.34", profile: "core" };
const catalog = { ...selection, available: true, manifest_sha256: plan.bundle_sha256, engine_version: plan.engine_version,
  files: 3, complete_files: 0, index: 0, cached_bytes: 0, total_bytes: 10485760, required_bytes: 15000000, available_bytes: 20000000 };
const guidedPlan: ProvisionPlan = { ...plan, download_glibc: "2.34" };
const approval = { ...selection, approved: true, manifest_sha256: plan.bundle_sha256 };

async function guided(reply: (operation: string, request: Record<string, unknown>) => unknown) {
  const { data, computeTargets, actions, open } = fixture();
  data.host = { ...host, guided_download: true, glibc: "2.37" };
  data.plan = guidedPlan;
  const original = computeTargets.getMockImplementation()!;
  computeTargets.mockImplementation(async (operation, request) => operation.startsWith("worker_")
    ? reply(operation, request) : original(operation, request));
  const view = open();
  await start();
  await click("Inspect host");
  await waitFor(() => expect(screen.getByLabelText("Worker source")).toBeEnabled());
  set("Workspace", "scratch");
  set("Scheduler", "pbspro");
  set("Queue", "auto_free");
  return { actions, data, view };
}

const fullStep = (request: Record<string, unknown>) => ({
  ...catalog, cached_bytes: catalog.total_bytes, complete_files: 1, index: Number(request.index) + 1,
});

it("offers a host-matched local catalog, verifies each file with consent and keeps server approval separate", async () => {
  const { actions } = await guided((op, request) => op === "worker_offer" ? catalog : fullStep(request));
  expect(actions().slice(2)).toEqual([["worker_offer", selection]]);
  expect(screen.queryByLabelText("Manifest SHA-256")).toBeNull();
  expect(screen.queryByText("Review setup")).toBeNull();
  expect(screen.queryByText("Choose bundle folder")).toBeNull();
  await click("Download and verify");
  await screen.findByText("Worker verified");
  expect(actions().slice(3)).toEqual([0, 1, 2].map(index => ["worker_download", { ...approval, index }]));
  await click("Review setup");
  await screen.findByText("Approve and install");
  expect(actions().at(-1)).toEqual(["plan_downloaded", {
    ...identity, ...selection, expected_revision: 0, workspace: "scratch", scheduler: "pbspro", queue: "auto_free",
    account: null, resources, bundle_sha256: plan.bundle_sha256, allow_direct_compute: false,
  }]);
  expect(screen.queryByText("Clear download")).toBeNull();
  await click("Cancel setup");
  await screen.findByText("Manage local download");
});

it("pauses between parts, rechecks the cached prefix on resume and clears only the reviewed download", async () => {
  let resolve!: (arg: unknown) => void;
  let calls = 0;
  const { actions } = await guided((op, request) => {
    if (op !== "worker_download") return catalog;
    if (++calls === 1) return new Promise(done => { resolve = done; });
    return fullStep(request);
  });
  await click("Download and verify");
  await click("Pause download");
  await act(async () => resolve({ ...catalog, cached_bytes: 1024 }));
  await screen.findByText(/Paused\. Resume/);
  expect(actions().slice(3)).toEqual([["worker_download", { ...approval, index: 0 }]]);
  await click("Resume download");
  await screen.findByText("Worker verified");
  expect(actions().slice(4)).toEqual([0, 1, 2].map(index => ["worker_download", { ...approval, index }]));
  fireEvent.click(screen.getByText("Manage local download"));
  await click("Clear download");
  await screen.findByText("Download and verify");
  expect(actions().at(-1)).toEqual(["worker_clear", approval]);
  expect(screen.queryByText("Review setup")).toBeNull();
});

it("forgets consent when switching to a different worker or a lab folder", async () => {
  const { actions } = await guided((op, request) => op === "worker_offer" ?
    { ...catalog, profile: request.profile } : fullStep(request));
  await click("Download and verify");
  await waitFor(() => expect(button("Review setup")).toBeEnabled());
  set("Worker type", "cu126");
  await screen.findByText(/Includes NVIDIA libraries/);
  expect(screen.queryByText("Review setup")).toBeNull();
  expect(actions().at(-1)).toEqual(["worker_offer", { ...selection, profile: "cu126" }]);
  set("Worker source", "folder");
  expect(button("Choose bundle folder")).toBeEnabled();
  expect(screen.getByLabelText("Manifest SHA-256")).toHaveValue("");
  set("Worker type", "core");
  set("Worker source", "catalog");
  await screen.findByText("Download and verify");
  expect(screen.queryByText("Review setup")).toBeNull();
});

it.each([
  ["manifest drift", { ...catalog, index: 1, manifest_sha256: "1".repeat(64) }],
  ["no progress", catalog],
  ["different profile", { ...catalog, index: 1, profile: "cpu" }],
  ["incomplete", { ...catalog, index: 3 }],
  ["overrun", { ...catalog, index: 1, cached_bytes: catalog.total_bytes + 1 }],
  ["leaky error", null],
] as const)("refuses inconsistent preparation responses without leaking paths on %s", async (_case, reply) => {
  const { actions } = await guided(op => {
    if (op === "worker_offer") return catalog;
    if (reply === null) throw new Error("/tmp/private-file.whl");
    return reply;
  });
  await click("Download and verify");
  await screen.findByText(/Preparation stopped\. Retry/);
  expect(screen.queryByText(/private-file/)).toBeNull();
  expect(actions().slice(3)).toHaveLength(1);
  expect(screen.queryByText("Review setup")).toBeNull();
});

it("does not start more downloads after the settings close during an in-flight request", async () => {
  let finish!: (arg: unknown) => void;
  const { actions, view } = await guided(op => op === "worker_offer" ? catalog : new Promise(done => { finish = done; }));
  await click("Download and verify");
  await screen.findByText("Pause download");
  view.unmount();
  await act(async () => finish(fullStep({ index: 0 })));
  expect(actions().slice(3)).toHaveLength(1);
});

it("requires space on this computer before downloading and leaves offline setup available", async () => {
  const { actions } = await guided(() => ({ ...catalog, available_bytes: 4096 }));
  expect(await screen.findByText(/more on this computer/)).toBeVisible();
  await click("Check again");
  expect(actions().slice(2)).toEqual([["worker_offer", selection], ["worker_offer", selection]]);
  set("Worker source", "folder");
  expect(button("Choose bundle folder")).toBeEnabled();
});

it("requires a downloaded plan to match its exact platform even when the digest agrees", async () => {
  const { data } = await guided((op, request) => op === "worker_offer" ? catalog : fullStep(request));
  data.plan = { ...guidedPlan, download_glibc: "2.28" };
  await click("Download and verify");
  await click("Review setup");
  await screen.findByText(/does not match this server/);
  expect(screen.queryByText("Approve and install")).toBeNull();
});
