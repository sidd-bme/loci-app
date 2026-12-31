// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ResearchDesktopApi } from "../shared/research-contracts";
import ComputeSettings from "./ComputeSettings";

afterEach(cleanup);
const target = { id: "a".repeat(32), alias: "fixture", revision: 4, scheduler: "pbspro", runtime_ready: true,
  readiness_checked_at: "2026-10-17T00:00:00Z", resources: { cpus: 2, memory_mb: 4096, wall_minutes: 30, gpus: 0 } };
function renderSettings(service: NonNullable<ResearchDesktopApi["computeTargets"]>) {
  return render(<ComputeSettings api={{ computeTargets: service } as ResearchDesktopApi} />);
}

it("explains Windows SSH file permissions without showing local paths", async () => {
  vi.stubGlobal("loci", { platform: "win32" });
  try {
    renderSettings(vi.fn(async (operation: string) => {
      if (operation === "list") return { targets: [target], study_profiles: [] };
      throw new Error("Access denied for C:\\Users\\private");
    }));
    fireEvent.click(await screen.findByRole("button", { name: "Add target" }));
    fireEvent.change(screen.getByLabelText("SSH alias"), { target: { value: "analysis" } });
    fireEvent.click(screen.getByRole("button", { name: "Import alias" }));
    const error = await screen.findByRole("alert");
    expect(error).toHaveTextContent(/known_hosts/);
    expect(error).not.toHaveTextContent("C:\\Users");
  } finally {
    vi.unstubAllGlobals();
  }
});

it("saves an existing study target for reuse without connecting or transferring", async () => {
  let saved = false;
  const service = vi.fn(async (operation: string) => {
    if (operation === "list") return { targets: saved ? [target] : [], study_profiles: [target], study_binding: "study-a" };
    if (operation === "remember") { saved = true; return { profile: target }; }
    throw new Error("Unexpected connection or transfer");
  });
  renderSettings(service);
  fireEvent.click(await screen.findByRole("button", { name: "Save for all studies" }));
  await screen.findByText("fixture is now available in every study.");
  expect(service).toHaveBeenCalledWith("remember", { study_binding: "study-a", id: target.id, revision: 4, expected_revision: 0 });
  expect(within(screen.getByRole("list", { name: "Saved compute targets" })).getByText("fixture")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Save for all studies" })).not.toBeInTheDocument();
});

it("refreshes a rejected study row without retrying the same alias in the next study", async () => {
  let current = "study-a";
  let saved = false;
  const service = vi.fn(async (operation: string, request: Record<string, unknown>) => {
    const profile = current === "study-a" ? target : { ...target, resources: { ...target.resources, cpus: 6 } };
    if (operation === "list") return { targets: saved ? [profile] : [], study_profiles: [profile], study_binding: current };
    if (operation === "remember" && request.study_binding === current) { saved = true; return { profile: target }; }
    throw new Error("The study changed. Refresh Settings and select the target again.");
  });
  renderSettings(service);
  const firstButton = await screen.findByRole("button", { name: "Save for all studies" });
  expect(screen.getByText("PBSPRO, 2 CPU, 4 GiB, 30 min")).toBeVisible();
  current = "study-b";
  fireEvent.click(firstButton);
  expect(await screen.findByRole("alert")).toHaveTextContent("The study changed");
  const nextButton = await screen.findByRole("button", { name: "Save for all studies" });
  expect(firstButton).not.toBeInTheDocument();
  expect(nextButton).toBeEnabled();
  expect(screen.getByText("PBSPRO, 6 CPU, 4 GiB, 30 min")).toBeVisible();
  expect(saved).toBe(false);
  fireEvent.click(nextButton);
  await screen.findByText("fixture is now available in every study.");
  expect(service.mock.calls.filter(([op]) => op === "remember").map(([, request]) => request)).toEqual([
    { study_binding: "study-a", id: target.id, revision: 4, expected_revision: 0 },
    { study_binding: "study-b", id: target.id, revision: 4, expected_revision: 0 },
  ]);
});

it("ignores an older pending list after a focus refresh returns another study", async () => {
  let finishFirst!: (response: unknown) => void;
  const service = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finishFirst = resolve; }))
    .mockResolvedValue({ targets: [], study_profiles: [target], study_binding: "study-b" });
  renderSettings(service);
  fireEvent.focus(window);
  const button = await screen.findByRole("button", { name: "Save for all studies" });
  await act(async () => { finishFirst({ targets: [], study_profiles: [target], study_binding: "study-a" }); });
  fireEvent.click(button);
  await screen.findByText("fixture is now available in every study.");
  expect(service).toHaveBeenCalledWith("remember", { study_binding: "study-b", id: target.id, revision: 4, expected_revision: 0 });
});

it("refreshes the bound study row after a notification without moving window focus", async () => {
  const studyEvents = new EventTarget();
  const onStudyChanged = (callback: () => void) => {
    studyEvents.addEventListener("change", callback);
    return () => studyEvents.removeEventListener("change", callback);
  };
  const computeTargets = vi.fn().mockResolvedValueOnce({ targets: [], study_profiles: [target], study_binding: "study-a" });
  render(<ComputeSettings api={{ computeTargets }} onStudyChanged={onStudyChanged} />);
  const old = await screen.findByRole("button", { name: "Save for all studies" });
  const replacement = { ...target, resources: { ...target.resources, cpus: 6 } };
  let finish!: (value: unknown) => void;
  computeTargets.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  act(() => { studyEvents.dispatchEvent(new Event("change")); });
  expect(old).toBeDisabled();
  await act(async () => finish({ targets: [], study_profiles: [replacement], study_binding: "study-b" }));
  expect(old).not.toBeInTheDocument();
  expect(screen.getByText("PBSPRO, 6 CPU, 4 GiB, 30 min")).toBeVisible();
});

it("refreshes a reopened pane when an earlier save finishes", async () => {
  let saved = false, finish!: () => void;
  const service = vi.fn(async (operation: string) => {
    if (operation === "list") return { targets: saved ? [target] : [], study_profiles: [target], study_binding: "study-a" };
    if (operation !== "remember") throw new Error("Unexpected operation");
    await new Promise<void>(resolve => { finish = resolve; });
    saved = true;
    return { profile: target };
  });
  const first = renderSettings(service);
  fireEvent.click(await screen.findByRole("button", { name: "Save for all studies" }));
  first.unmount();
  renderSettings(service);
  await screen.findByRole("button", { name: "Save for all studies" });
  await act(async () => finish());
  expect(within(screen.getByRole("list", { name: "Saved compute targets" })).getByText("fixture")).toBeVisible();
  expect(screen.queryByRole("button", { name: "Save for all studies" })).not.toBeInTheDocument();
  expect(service.mock.calls.filter(([operation]) => operation === "remember")).toHaveLength(1);
});

it("imports an SSH identity then saves only the explicit setup fields", async () => {
  const draft = { id: "b".repeat(32), revision: 2, alias: "fixture", host_key_sha256: "SHA256:fixture" };
  const service = vi.fn(async (operation: string) => {
    if (operation === "list") return { targets: [], study_profiles: [] };
    if (operation === "import_ssh") return { draft };
    if (operation === "save") return { profile: target };
    throw new Error("Unexpected connection or transfer");
  });
  renderSettings(service);
  const addTarget = screen.getByRole("button", { name: "Add target" });
  await waitFor(() => expect(addTarget).toBeEnabled());
  fireEvent.click(addTarget);
  fireEvent.change(screen.getByLabelText("SSH alias", { exact: true }), { target: { value: "fixture" } });
  fireEvent.click(screen.getByRole("button", { name: "Import alias" }));
  await screen.findByLabelText("Loci runtime executable", { exact: true });
  for (const [label, value] of [["Loci runtime executable", "/opt/loci/python"], ["Input workspace", "/work/inputs"], ["Result workspace", "/work/results"]])
    fireEvent.change(screen.getByLabelText(label, { exact: true }), { target: { value } });
  fireEvent.change(screen.getByLabelText("Resource preset"), { target: { value: "gpu" } });
  fireEvent.click(screen.getByRole("button", { name: "Save target" }));
  await screen.findByText("Target saved. Check its runtime before the first run.");
  expect(service).toHaveBeenCalledWith("save", { draft_id: draft.id, draft_revision: 2, expected_revision: 0,
    runtime_python: "/opt/loci/python", remote_project_root: "/work/inputs", remote_output_root: "/work/results",
    scheduler: "pbspro", scheduler_bin_dir: null, queue: null, account: null,
    resources: { cpus: 4, memory_mb: 16384, wall_minutes: 30, gpus: 1 } });
  expect(service.mock.calls.every(([operation]) => ["list", "import_ssh", "save"].includes(operation))).toBe(true);
});

it("retains a rejected stale resource edit and reports failure without claiming it was saved", async () => {
  const service = vi.fn(async (operation: string) => {
    if (operation === "list") return { targets: [target], study_profiles: [] };
    throw new Error("Compute target changed; reload Settings before continuing");
  });
  renderSettings(service);
  fireEvent.click(await screen.findByRole("button", { name: "Resources" }));
  fireEvent.change(screen.getByLabelText("CPU cores"), { target: { value: "8" } });
  fireEvent.click(screen.getByRole("button", { name: "Save resources" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Compute target changed");
  expect(screen.getByLabelText("CPU cores")).toHaveValue(8);
  expect(screen.queryByText("Resources saved for future runs.")).not.toBeInTheDocument();
  await waitFor(() => expect(screen.getByRole("button", { name: "Save resources" })).toBeEnabled());
});

it("shows the computer and saved destinations without recovering a study, connecting or scanning storage", async () => {
  const computeTargets = vi.fn().mockResolvedValue({ targets: [], study_profiles: [], study_binding: null });
  const recipeResources = vi.fn().mockResolvedValue({ total_memory_bytes: 8 * 1024 ** 3 });
  const getSnapshot = vi.fn(), getStudyStorage = vi.fn(), execute = vi.fn();
  render(<ComputeSettings api={{ computeTargets, recipeResources, getSnapshot, getStudyStorage, execute }} />);
  const local = screen.getByRole("region", { name: "Local compute" });
  expect(await within(local).findByText(/8 GiB installed RAM/)).toHaveTextContent("Last check");
  expect(await screen.findByText(/No saved targets/)).toBeVisible();
  expect(computeTargets).toHaveBeenCalledExactlyOnceWith("list", {});
  expect(getSnapshot).not.toHaveBeenCalled();
  expect(getStudyStorage).not.toHaveBeenCalled();
  expect(execute).not.toHaveBeenCalled();
  fireEvent.click(within(local).getByRole("button", { name: "Refresh details" }));
  await waitFor(() => expect(recipeResources).toHaveBeenCalledTimes(2));
  expect(getSnapshot).not.toHaveBeenCalled();
});

it("reports local and recorded remote job states, and only scans the current study folder on request", async () => {
  const project_id = "a".repeat(32);
  const api = {
    computeTargets: vi.fn().mockResolvedValue({ targets: [target], study_profiles: [], study_binding: "one" }),
    getSnapshot: vi.fn().mockResolvedValue({ project: { project_id }, jobs: [
      { state: "running" }, { state: "queued" }, { state: "failed" },
    ] }),
    execute: vi.fn().mockResolvedValue({ runs: [
      { state: "running", project_id }, { state: "submitted", project_id }, { state: "unknown", project_id },
    ] }),
    getStudyStorage: vi.fn().mockResolvedValueOnce({
      schema: "loci.study-storage/v1", project_id, study_bytes: 2 * 1024 ** 3, scan_incomplete: true, skipped_entries: 1,
    }).mockResolvedValueOnce({
      schema: "loci.study-storage/v1", project_id: "b".repeat(32), study_bytes: 100, scan_incomplete: false, skipped_entries: 0,
    }),
  };
  render(<ComputeSettings api={api} />);
  expect(await screen.findByText("1 running, 1 queued")).toBeVisible();
  expect(screen.getByText("1 running, 0 queued, 1 submitted, 1 unknown")).toBeVisible();
  expect(screen.getByText(/saved states/)).toBeVisible();
  expect(api.getStudyStorage).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Check storage" }));
  expect(await screen.findByText("2 GiB observed (partial)")).toBeVisible();
  expect(api.getStudyStorage).toHaveBeenCalledExactlyOnceWith(project_id);
  api.execute.mockResolvedValueOnce({ runs: [{ state: "running", project_id: "wrong-study" }] });
  fireEvent.click(screen.getByRole("button", { name: "Refresh details" }));
  await waitFor(() => expect(screen.getAllByText("Unavailable")).toHaveLength(2));
  expect(screen.queryByText(/100 bytes|2 GiB observed/)).toBeNull();
  expect(api.execute.mock.calls).toEqual(Array(3).fill(["remote_run_list", {}]));
  expect(api.computeTargets).toHaveBeenCalledExactlyOnceWith("list", {});
});

it("discards a late folder scan when a different study opens", async () => {
  let changed!: () => void, finish!: (value: unknown) => void;
  const project_id = "c".repeat(32);
  const api = {
    computeTargets: vi.fn().mockResolvedValueOnce({ targets: [], study_profiles: [], study_binding: "one" })
      .mockResolvedValueOnce({ targets: [], study_profiles: [], study_binding: null }),
    getSnapshot: vi.fn().mockResolvedValue({ project: { project_id }, jobs: [{ state: "running" }] }),
    getStudyStorage: vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })),
  };
  render(<ComputeSettings api={api} onStudyChanged={listener => { changed = listener; return () => {}; }} />);
  await screen.findByText("1 running, 0 queued");
  fireEvent.click(screen.getByRole("button", { name: "Check storage" }));
  await waitFor(() => expect(api.getStudyStorage).toHaveBeenCalledOnce());
  await act(async () => changed());
  await act(async () => finish({ schema: "loci.study-storage/v1", project_id, study_bytes: 123, scan_incomplete: false, skipped_entries: 0 }));
  expect(screen.queryByText(/123 bytes|1 running/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Check storage" })).toBeNull();
});

it("distinguishes connection-only, runtime, direct and GPU requests with no invented verification", async () => {
  const alias = "a".repeat(128);
  const connectionOnly = { ...target, alias, runtime_ready: false, connection: { alias, scheduler: "pbspro" },
    tested_at: "2026-10-18T00:00:00Z", readiness_checked_at: null };
  const gpu = { ...target, id: "b".repeat(32), resources: { ...target.resources, gpus: 1 } };
  const unchecked = { ...target, id: "c".repeat(32), alias: "not-checked", readiness_checked_at: "invalid" };
  const direct = { ...target, id: "d".repeat(32), alias: "direct-vm", scheduler: "direct" };
  const compute = vi.fn().mockResolvedValue({ targets: [connectionOnly, gpu, unchecked, direct], study_profiles: [] });
  renderSettings(compute);
  const list = await screen.findByRole("list", { name: "Saved compute targets" });
  const [first, second, third, fourth] = await within(list).findAllByRole("listitem");
  expect(first).toHaveTextContent("Connected at last check");
  expect(first).toHaveTextContent("Worker unchecked");
  expect(first.querySelector("time")).toHaveAttribute("datetime", connectionOnly.tested_at);
  expect(within(first).getByRole("button", { name: "Check runtime" })).toHaveAccessibleDescription(
    `${alias} Check runtime connects over SSH and may create private Loci folders in both workspaces. It sends no images, installs nothing and submits no jobs.`);
  expect(second).toHaveTextContent("Worker checked");
  expect(second).toHaveTextContent("Needs queue test");
  expect(second).toHaveTextContent("GPU unverified");
  expect(second.querySelector("time")).toHaveAttribute("datetime", target.readiness_checked_at);
  expect(third).toHaveTextContent("No recorded check");
  expect(fourth).not.toHaveTextContent("Needs queue test");
  expect(list).not.toHaveTextContent(/GPU verified|Invalid Date/);
  expect(compute).toHaveBeenCalledExactlyOnceWith("list", {});
});

it("keeps failed checks separate from saved passes, hides raw SSH diagnostics and recovers on retry", async () => {
  let saved = target, count = 0;
  const compute = vi.fn(async (operation: string) => {
    if (operation === "list") return { targets: [saved], study_profiles: [] };
    if (operation !== "test") throw new Error("unexpected operation");
    count++;
    if (count === 1) throw new Error("Remote command failed: researcher@secret.example /home/user/private");
    if (count === 2) throw new Error("Configured runtime does not expose the fixed remote worker");
    saved = { ...target, revision: 5, readiness_checked_at: "2026-10-18T12:00:00Z" };
    return { profile: saved };
  });
  renderSettings(compute);
  const check = await screen.findByRole("button", { name: "Check runtime" });
  fireEvent.click(check);
  expect(await screen.findByRole("alert")).toHaveTextContent("Check SSH access");
  expect(compute).toHaveBeenCalledWith("test", { id: target.id, revision: 4 });
  const row = screen.getByRole("listitem");
  expect(row).toHaveTextContent("Last check failed");
  expect(row).toHaveTextContent("Worker last passed");
  expect(row).not.toHaveTextContent(/Worker missing|secret.example|researcher|private|Worker checked/);
  await waitFor(() => expect(check).toBeEnabled());
  fireEvent.click(check);
  expect(await screen.findByText(/Worker missing/)).toBeVisible();
  await waitFor(() => expect(check).toBeEnabled());
  fireEvent.click(check);
  await screen.findByText("fixture: connection, scheduler and worker checked.");
  expect(row).toHaveTextContent("Worker checked");
  expect(row.querySelector("time")).toHaveAttribute("datetime", saved.readiness_checked_at);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("rejects an unrelated check receipt and never calls a queue or GPU test", async () => {
  const compute = vi.fn().mockResolvedValueOnce({ targets: [target], study_profiles: [] })
    .mockResolvedValueOnce({ profile: { ...target, id: "b".repeat(32), revision: 5 } })
    .mockResolvedValueOnce({ targets: [target], study_profiles: [] });
  renderSettings(compute);
  fireEvent.click(await screen.findByRole("button", { name: "Check runtime" }));
  await screen.findByText(/Last check failed/);
  expect(screen.queryByText(/connection, scheduler and worker checked/)).toBeNull();
  expect(compute.mock.calls.map(([operation]) => operation)).toEqual(["list", "test", "list"]);
});

it("restores invalid resource drafts with Escape and returns focus to the disclosure on cancel", async () => {
  const compute = vi.fn().mockResolvedValue({ targets: [target], study_profiles: [] });
  renderSettings(compute);
  const resources = await screen.findByRole("button", { name: "Resources" });
  expect(resources).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(resources);
  expect(resources).toHaveAttribute("aria-expanded", "true");
  const cpus = screen.getByRole("spinbutton", { name: "CPU cores" });
  cpus.focus();
  fireEvent.change(cpus, { target: { value: "" } });
  expect(cpus).toHaveValue(null);
  fireEvent.click(screen.getByRole("button", { name: "Save resources" }));
  expect(cpus).toBeInvalid();
  fireEvent.keyDown(cpus, { key: "Escape" });
  expect(cpus).toHaveValue(2);
  fireEvent.keyDown(cpus, { key: "Escape" });
  expect(resources).toHaveFocus();
  expect(resources).toHaveAttribute("aria-expanded", "false");
  expect(compute).toHaveBeenCalledExactlyOnceWith("list", {});
});

it("discloses site fields after explicit local import, pins replacement revision and clears drafts on alias change", async () => {
  const draft = { id: "b".repeat(32), revision: 2, alias: "fixture", host_key_sha256: "SHA256:fixture" };
  let revision = 4;
  const compute = vi.fn(async (operation: string) => {
    if (operation === "list") return { targets: [{ ...target, revision }], study_profiles: [] };
    if (operation === "import_ssh") { revision++; return { draft }; }
    if (operation === "save") throw new Error("Remote profile revision changed");
    throw new Error("Unexpected operation");
  });
  renderSettings(compute);
  await screen.findByText("fixture");
  const add = screen.getByRole("button", { name: "Add target" });
  fireEvent.click(add);
  const alias = screen.getByLabelText("SSH alias");
  expect(alias).toHaveFocus();
  expect(screen.queryByLabelText("Scheduler")).toBeNull();
  fireEvent.change(alias, { target: { value: "fixture" } });
  const importButton = screen.getByRole("button", { name: "Import alias" });
  expect(importButton).toHaveAccessibleDescription(/does not connect or send images/);
  fireEvent.click(importButton);
  await screen.findByText(/Saving replaces the setup/);
  const advanced = screen.getByText(/Advanced settings for workspaces/).closest("details")!;
  expect(advanced).toHaveAttribute("open");
  for (const [label, value] of [["Loci runtime executable", "/opt/loci/python"], ["Input workspace", "/work/in"], ["Result workspace", "/work/out"]])
    fireEvent.change(within(advanced).getByLabelText(label), { target: { value } });
  fireEvent.click(screen.getByRole("button", { name: "Save target" }));
  await screen.findByRole("alert");
  expect(compute).toHaveBeenCalledWith("save", expect.objectContaining({ expected_revision: 4 }));
  fireEvent.change(alias, { target: { value: "different" } });
  expect(screen.queryByDisplayValue("/opt/loci/python")).toBeNull();
  fireEvent.keyDown(alias, { key: "Escape" });
  expect(add).toHaveFocus();
  expect(compute.mock.calls.every(([op]) => ["list", "import_ssh", "save"].includes(op))).toBe(true);
});

it("keeps Cancel available after a failed refresh, with no accidental save, connection or removal", async () => {
  const result = { targets: [target], study_profiles: [] };
  const service = vi.fn().mockResolvedValueOnce(result).mockRejectedValueOnce(new Error("Cannot read /home/secret/targets"))
    .mockResolvedValueOnce(result);
  renderSettings(service);
  fireEvent.click(await screen.findByRole("button", { name: "Resources" }));
  fireEvent.change(screen.getByLabelText("CPU cores"), { target: { value: "6" } });
  fireEvent.focus(window);
  expect(await screen.findByRole("alert")).not.toHaveTextContent("/home/secret");
  expect(screen.getByLabelText("CPU cores")).toHaveValue(6);
  expect(screen.getByRole("button", { name: "Save resources" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  expect(screen.queryByLabelText("CPU cores")).toBeNull();
  expect(screen.getByRole("button", { name: "Check runtime" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Refresh targets" }));
  await waitFor(() => expect(screen.getByRole("button", { name: "Check runtime" })).toBeEnabled());
  expect(service.mock.calls).toEqual(Array(3).fill(["list", {}]));
});

it("requires a separate disclosure to forget a saved target and preserves the study profile", async () => {
  const service = vi.fn().mockResolvedValueOnce({ targets: [target], study_profiles: [target], study_binding: "study-a" })
    .mockResolvedValueOnce({ removed: true })
    .mockResolvedValueOnce({ targets: [], study_profiles: [target], study_binding: "study-a" });
  renderSettings(service);
  fireEvent.click(await screen.findByRole("button", { name: "Resources" }));
  const summary = screen.getByText("Remove from saved targets");
  expect(summary.closest("details")).not.toHaveAttribute("open");
  summary.focus();
  expect(summary).toHaveFocus();
  fireEvent.click(summary);
  expect(screen.getByText(/keeps existing study settings/)).toBeVisible();
  expect(service).toHaveBeenCalledExactlyOnceWith("list", {});
  fireEvent.click(screen.getByRole("button", { name: "Forget target" }));
  await screen.findByText("Removed from Settings. Existing study runs remain saved.");
  expect(service).toHaveBeenCalledWith("forget", { id: target.id, revision: target.revision });
  expect(screen.getByRole("button", { name: "Save for all studies" })).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Check runtime" })).toBeNull();
});

it("does not turn a failed runtime check into a successful one by changing resource limits", async () => {
  let saved = target;
  const compute = vi.fn(async (operation: string) => {
    if (operation === "list") return { targets: [saved], study_profiles: [] };
    if (operation === "test") throw new Error("SSH is unavailable");
    if (operation === "resources") {
      saved = { ...saved, revision: 5, resources: { ...saved.resources, cpus: 6 } };
      return { profile: saved };
    }
    throw new Error("Unexpected operation");
  });
  renderSettings(compute);
  fireEvent.click(await screen.findByRole("button", { name: "Check runtime" }));
  await screen.findByText("Last check failed");
  fireEvent.click(screen.getByRole("button", { name: "Resources" }));
  fireEvent.change(screen.getByLabelText("CPU cores"), { target: { value: "6" } });
  fireEvent.click(screen.getByRole("button", { name: "Save resources" }));
  await screen.findByText("Resources saved for future runs.");
  expect(screen.getByText("Last check failed")).toBeVisible();
  expect(screen.queryByText("Worker checked")).toBeNull();
  expect(screen.getByText("PBSPRO, 6 CPU, 4 GiB, 30 min")).toBeVisible();
});
