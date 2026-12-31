// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ResearchDesktopApi,
  ResearchRecipe,
  ResearchSelection,
  ResearchSource,
} from "../shared/research-contracts";
import { ResearchRemotePanel } from "./ResearchRemotePanel";

afterEach(cleanup);

const source = {
  id: "a".repeat(32),
  name: "Exact image",
  sha256: "b".repeat(64),
  size_bytes: 1234,
  metadata: { format: "OME-TIFF" },
} as ResearchSource & { size_bytes: number };
const selection: ResearchSelection = { x: 1, y: 2, width: 10, height: 12, t: 0, c: 0, z: 0, level: 0 };
const recipe: ResearchRecipe = {
  steps: [],
  segmentation: { method: "components", threshold: 50 },
  measurement_channels: [0],
  gates: [],
  working_bytes: 1024,
};
const profile = {
  alias: "vanda",
  revision: 1,
  scheduler: "pbspro",
  allow_direct_compute: false,
  remote_input_root_count: 1,
  runtime_ready: true,
  resources: { cpus: 2, memory_mb: 4096, wall_minutes: 30, gpus: 0 },
  connection: { host_key_sha256: "SHA256:x", runtime_version: "Python fixture" },
};

function api(execute: ResearchDesktopApi["execute"]): ResearchDesktopApi {
  return {
    createStudy: vi.fn(), openStudy: vi.fn(), getSnapshot: vi.fn(), addSources: vi.fn(),
    execute, reviewResult: vi.fn(), exportResult: vi.fn(), cancelJob: vi.fn(),
  };
}

function renderPanel(execute: ResearchDesktopApi["execute"], onResults = vi.fn()) {
  render(<ResearchRemotePanel api={api(execute)} sources={[source]} selection={selection} recipe={recipe} onResults={onResults} />);
  return onResults;
}

function change(label: string, value: string) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}

function fillVerifiedConnection() {
  change("Known host lookup", "server.example");
  change("Known hosts file", "/fixture/known_hosts");
  change("Host key fingerprint", "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=");
  change("Remote runtime Python", "/opt/loci/bin/python");
  change("Remote project root", "/fixture/projects");
  change("Remote output root", "/fixture/results");
}

describe("ResearchRemotePanel", () => {
  it("opens without a default host or inactive job controls and offers the existing Compute setup", async () => {
    const execute = vi.fn(async (operation: string) => operation === "remote_profile_list" ? { profiles: [] } : { runs: [] });
    const onOpenCompute = vi.fn();
    render(<ResearchRemotePanel api={api(execute)} sources={[source]} selection={selection} recipe={recipe}
      onResults={vi.fn()} onOpenCompute={onOpenCompute} />);
    const add = await screen.findByRole("button", { name: "Add study connection" });
    expect(screen.queryByRole("heading", { name: "Remote compute" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Test connection|Check worker|Stage|Submit|Cancel job/ })).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent("vanda");
    fireEvent.click(screen.getByRole("button", { name: "Compute setup" }));
    expect(onOpenCompute).toHaveBeenCalledOnce();
    fireEvent.click(add);
    expect(screen.getByLabelText("Remote profile alias")).toHaveValue("");
    expect(screen.getByLabelText("Known hosts file")).toBeVisible();
    expect(screen.getByLabelText("Remote runtime Python")).toBeVisible();
    for (const field of ["Remote GPUs", "SSH identity file", "Scheduler queue", "Permitted remote input roots"]) {
      expect(screen.getByLabelText(field)).not.toBeVisible();
    }
    fireEvent.click(screen.getByText("Save cluster profile"));
    expect(execute.mock.calls.map(([op]) => op)).toEqual(["remote_profile_list", "remote_run_list"]);
  });

  it("reuses a saved connection without resaving and keeps checking, staging and submission separate", async () => {
    const other = { ...profile, alias: "atlas", runtime_ready: false, connection: null, remote_input_root_count: 0 };
    const run = { request_key: "7".repeat(32), request_sha256: "8".repeat(64), alias: other.alias,
      state: "staged", remote_state: "reserved", remote_job_id: null };
    const execute = vi.fn(async (operation: string) => {
      if (operation === "remote_profile_list") return { profiles: [profile, other] };
      if (operation === "remote_run_list") return { runs: [] };
      if (operation === "remote_profile_test") return { profile: { ...other, connection: profile.connection } };
      if (operation === "remote_readiness") return { profile: { ...other, runtime_ready: true, connection: profile.connection } };
      if (operation === "remote_stage") return { run };
      return { run: { ...run, state: "submitted", remote_job_id: "23" } };
    });
    renderPanel(execute);
    expect(await screen.findByLabelText("Saved connection")).toHaveValue(profile.alias);
    expect(screen.queryByLabelText("Known hosts file")).not.toBeInTheDocument();
    change("Saved connection", other.alias);
    expect(screen.getByText(/Check the worker before staging/)).toBeVisible();
    expect(screen.queryByRole("button", { name: /Stage & transfer/ })).not.toBeInTheDocument();
    expect(execute).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await screen.findByText("Pinned connection verified.");
    expect(execute).toHaveBeenLastCalledWith("remote_profile_test", { alias: other.alias });
    expect(screen.queryByRole("button", { name: /Stage & transfer/ })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Check worker readiness" }));
    const stage = await screen.findByRole("button", { name: "Stage & transfer 1 image to atlas" });
    expect(execute).toHaveBeenLastCalledWith("remote_readiness", { alias: other.alias });
    expect(screen.queryByLabelText("Use remote copy for Exact image")).not.toBeInTheDocument();
    expect(screen.getByText(/Send 1 full file to atlas, even for a crop/)).toBeVisible();
    fireEvent.click(screen.getByText("Request key"));
    change("Remote request key", run.request_key);
    fireEvent.click(stage);
    const submit = await screen.findByRole("button", { name: "Submit or recover" });
    expect(screen.getByLabelText("Saved remote run")).toHaveFocus();
    expect(stage).not.toBeVisible();
    expect(execute).toHaveBeenLastCalledWith("remote_stage", expect.objectContaining({
      alias: other.alias, sources: [{ source_id: source.id }],
      transfer_authority: { approved: true, scope: "remote-run-recipe", destination_alias: other.alias, source_ids: [source.id] },
    }));
    expect(screen.queryByRole("button", { name: "Cancel job" })).not.toBeInTheDocument();
    change("Saved connection", profile.alias);
    fireEvent.click(submit);
    await screen.findByText("job 23");
    expect(execute).toHaveBeenLastCalledWith("remote_submit", { alias: other.alias, request_key: run.request_key });
    expect(execute.mock.calls.map(([op]) => op)).toEqual([
      "remote_profile_list", "remote_run_list", "remote_profile_test", "remote_readiness", "remote_stage", "remote_submit",
    ]);
  });

  it("does not use a same-name Settings target as a study profile or apply it implicitly", async () => {
    const execute = vi.fn(async (operation: string) => operation === "remote_profile_list" ? { profiles: [profile] } : { runs: [] });
    const onOpenAnalysis = vi.fn();
    const target = { ...profile, app_target: { id: "1".repeat(32), revision: 2 }, readiness_checked_at: null };
    render(<ResearchRemotePanel api={api(execute)} sources={[source]} selection={selection} recipe={recipe}
      onResults={vi.fn()} computeProfiles={[target]} onOpenAnalysis={onOpenAnalysis} />);
    await screen.findByLabelText("Saved connection");
    change("Saved connection", `settings:${target.app_target.id}`);
    expect(screen.getByText(/under Run on/)).toBeVisible();
    expect(screen.queryByRole("button", { name: /Stage & transfer|Test connection|Check worker/ })).not.toBeInTheDocument();
    expect(onOpenAnalysis).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Open Segment & measure" }));
    expect(onOpenAnalysis).toHaveBeenCalledOnce();
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it("keeps cluster resources and pinned SSH fields in a new profile and refuses a mismatched check receipt", async () => {
    const saved = { ...profile, alias: "cluster", scheduler: "pbs", runtime_ready: false, connection: null };
    const execute = vi.fn(async (operation: string) => {
      if (operation === "remote_profile_list") return { profiles: [] };
      if (operation === "remote_run_list") return { runs: [] };
      if (operation === "remote_profile_save") return { profile: saved };
      return { profile };
    });
    renderPanel(execute);
    fireEvent.click(await screen.findByRole("button", { name: "Add study connection" }));
    change("Remote scheduler", "pbs");
    change("Remote profile alias", "cluster");
    fillVerifiedConnection();
    for (const name of ["SSH identity and timeout", "Existing remote files", "Scheduler options", "Job resources"]) {
      fireEvent.click(screen.getByText(name));
    }
    change("Scheduler queue", "batch");
    change("PBS GPU resource", "ngpus");
    change("Remote GPUs", "1");
    change("Remote wall minutes", "15");
    fireEvent.click(screen.getByText("Save cluster profile"));
    expect(await screen.findByLabelText("Saved connection")).toHaveValue(saved.alias);
    expect(execute).toHaveBeenLastCalledWith("remote_profile_save", expect.objectContaining({
      alias: saved.alias, expected_revision: 0, known_host: "server.example", known_hosts_file: "/fixture/known_hosts",
      scheduler: "pbs", queue: "batch", pbs_gpu_resource: "ngpus", allow_direct_compute: false, connect_timeout_seconds: 10,
      resources: { cpus: 2, memory_mb: 4096, wall_minutes: 15, gpus: 1 },
    }));
    fireEvent.click(screen.getByRole("button", { name: "Check worker readiness" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Could not verify the saved connection");
    expect(screen.queryByText("Runtime and roots are ready.")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Stage & transfer/ })).not.toBeInTheDocument();
  });

  it("keeps replacement explicit and revision-bound, with independent scheduler and resource settings", async () => {
    const existing = { ...profile, revision: 7 };
    const execute = vi.fn(async (operation: string) => {
      if (operation === "remote_profile_list") return { profiles: [existing] };
      if (operation === "remote_run_list") return { runs: [] };
      return { profile: { ...existing, revision: 8, scheduler: "slurm", runtime_ready: false, connection: null } };
    });
    renderPanel(execute);
    fireEvent.click(await screen.findByRole("button", { name: "Add study connection" }));
    change("Remote profile alias", ` ${existing.alias} `);
    expect(screen.getByText("Save cluster profile")).toBeDisabled();
    fireEvent.click(screen.getByText("Cancel"));
    fireEvent.click(screen.getByText("Connection details"));
    expect(screen.getByText("SHA256:x")).toBeVisible();
    fireEvent.click(screen.getByText("Replace connection…"));
    expect(screen.getByLabelText("Remote profile alias")).toHaveAttribute("readonly");
    expect(screen.getByLabelText("Host key fingerprint")).toHaveValue("");
    expect(screen.queryByRole("button", { name: /Stage & transfer/ })).not.toBeInTheDocument();
    fillVerifiedConnection();
    fireEvent.click(screen.getByText("SSH identity and timeout"));
    change("Connect timeout seconds", "20");
    change("SSH identity file", "/fixture/identity");
    fireEvent.click(screen.getByText("Scheduler options"));
    change("PBS GPU resource", "ngpus");
    change("Remote scheduler", "slurm");
    expect(screen.getByLabelText("PBS GPU resource")).not.toBeVisible();
    change("Scheduler queue", "batch");
    change("Scheduler account", "team");
    change("Scheduler bin directory", "/opt/slurm/bin");
    fireEvent.click(screen.getByText("Job resources"));
    change("Remote memory MiB", "8192");
    change("Remote wall minutes", "10");
    change("Remote GPUs", "");
    const replace = screen.getByRole("button", { name: `Replace ${profile.alias} profile` });
    fireEvent.click(replace);
    expect(execute).toHaveBeenCalledTimes(2);
    change("Remote GPUs", "1");
    fireEvent.click(replace);
    await screen.findByText("Study connection saved.");
    expect(execute).toHaveBeenLastCalledWith("remote_profile_save", {
      alias: existing.alias, expected_revision: 7, known_host: "server.example", known_hosts_file: "/fixture/known_hosts",
      host_key_sha256: "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=", runtime_python: "/opt/loci/bin/python",
      remote_project_root: "/fixture/projects", remote_output_root: "/fixture/results", remote_input_roots: [],
      scheduler: "slurm", scheduler_bin_dir: "/opt/slurm/bin", identity_file: "/fixture/identity", queue: "batch",
      account: "team", connect_timeout_seconds: 20, allow_direct_compute: false, pbs_gpu_resource: null,
      resources: { cpus: 2, memory_mb: 8192, wall_minutes: 10, gpus: 1 },
    });
    expect(screen.getByLabelText("Saved connection")).toHaveValue(existing.alias);
    expect(screen.getByText(/Check the worker before staging/)).toBeVisible();
  });

  it("refuses recipe staging for unfinished numeric configuration while exact job cancellation stays live", async () => {
    const run = { request_key: "5".repeat(32), request_sha256: "6".repeat(64), alias: "vanda", state: "running", remote_state: "running", remote_job_id: "123.server", status_detail: null, outputs: null, attachment: null, remote_cleanup: null };
    const execute = vi.fn(async (operation: string, request: Record<string, unknown>) => {
      if (operation === "remote_profile_list") return { profiles: [profile] };
      if (operation === "remote_run_list") return { runs: [run] };
      if (operation === "remote_cancel") return { run: { ...run, state: "cancelled" } };
      if (operation === "remote_stage") return { run: { ...run, request_key: request.request_key, state: "staged" } };
      return {};
    });
    const props = { api: api(execute), sources: [source], selection, recipe, onResults: vi.fn() };
    const { rerender } = render(<ResearchRemotePanel {...props} configurationValid={false} />);
    await screen.findByLabelText("Saved remote run");
    expect(screen.getByLabelText("Remote task type")).not.toBeVisible();
    expect(screen.getByRole("button", { name: "Cancel job" })).toBeVisible();
    fireEvent.click(screen.getByText("Stage a job"));
    expect(screen.getByText("Complete the analysis settings before staging.")).toBeVisible();
    const stage = screen.getByRole("button", { name: /Stage & transfer/ });
    expect(stage).toBeDisabled();
    fireEvent.click(stage);
    expect(execute).not.toHaveBeenCalledWith("remote_stage", expect.anything());
    const cancel = screen.getByRole("button", { name: "Cancel job" });
    expect(cancel).toBeEnabled();
    fireEvent.click(cancel);
    await waitFor(() => expect(execute).toHaveBeenCalledWith("remote_cancel", { alias: run.alias, request_key: run.request_key }));
    rerender(<ResearchRemotePanel {...props} configurationValid />);
    await waitFor(() => expect(stage).toBeEnabled());
    fireEvent.click(stage);
    await waitFor(() => expect(execute).toHaveBeenCalledWith("remote_stage", expect.objectContaining({
      tasks: [expect.objectContaining({ recipe })],
    })));
  });

  it("redacts scratch paths when loading remote state fails", async () => {
    const execute = vi.fn().mockRejectedValue(new Error("Cannot load /scratch/team/private run/state.json: denied"));
    renderPanel(execute);
    expect(await screen.findByRole("alert")).toHaveTextContent("Cannot load [local path redacted]: denied");
    expect(document.body.textContent).not.toContain("/scratch/team/private run/state.json");
  });

  it("keeps saved jobs available without a connection draft and binds late log text to its run and stream", async () => {
    const runs = ["one", "two"].map((alias, index) => ({
      request_key: String(index + 1).repeat(32), request_sha256: "a".repeat(64), alias,
      state: "running", remote_job_id: String(index + 10),
    }));
    let finish!: (value: { text: string }) => void;
    const execute = vi.fn(async (operation: string) => {
      if (operation === "remote_profile_list") return { profiles: [] };
      if (operation === "remote_run_list") return { runs };
      return new Promise(resolve => { finish = resolve; });
    });
    renderPanel(execute);
    fireEvent.click(await screen.findByText("Job log"));
    fireEvent.click(screen.getByLabelText("Read stderr"));
    fireEvent.click(screen.getByRole("button", { name: "View log" }));
    expect(execute).toHaveBeenLastCalledWith("remote_logs", {
      alias: "one", request_key: runs[0].request_key, stderr: true, limit: 65536,
    });
    change("Saved remote run", runs[1].request_key);
    await act(async () => finish({ text: "First job diagnostic" }));
    expect(screen.getByText("No log loaded.")).toBeVisible();
    fireEvent.click(screen.getByLabelText("Read stderr"));
    change("Saved remote run", runs[0].request_key);
    expect(screen.getByText("No log loaded.")).toBeVisible();
    fireEvent.click(screen.getByLabelText("Read stderr"));
    expect(screen.getByText("First job diagnostic")).toBeVisible();
    expect(execute).toHaveBeenCalledTimes(3);
  });

  it("requires a fresh transfer click for a changed scope and ignores late activation of the old request", async () => {
    const firstRun = { request_key: "1".repeat(32), request_sha256: "2".repeat(64), alias: "vanda", state: "staged", remote_state: "reserved", remote_job_id: null, status_detail: null, outputs: null, attachment: null, remote_cleanup: null };
    const secondRun = { ...firstRun, request_key: "3".repeat(32), request_sha256: "4".repeat(64) };
    let finishStage!: (value: unknown) => void;
    let stages = 0;
    const execute = vi.fn((operation: string) => {
      if (operation === "remote_profile_list") return Promise.resolve({ profiles: [profile] });
      if (operation === "remote_run_list") return Promise.resolve({ runs: [] });
      if (operation === "remote_stage") {
        stages += 1;
        return stages === 1 ? new Promise((resolve) => { finishStage = resolve; }) : Promise.resolve({ run: secondRun });
      }
      return Promise.resolve({});
    });
    const props = { api: api(execute), sources: [source], selection, recipe, onResults: vi.fn() };
    const { rerender } = render(<ResearchRemotePanel {...props} />);
    await screen.findByLabelText("Saved connection");
    fireEvent.click(screen.getByText("Request key"));
    fireEvent.change(screen.getByLabelText("Remote request key"), { target: { value: firstRun.request_key } });
    fireEvent.click(screen.getByRole("button", { name: "Stage & transfer 1 image to vanda" }));
    const nextSelection = { ...selection, x: 9 };
    rerender(<ResearchRemotePanel {...props} selection={nextSelection} />);
    fireEvent.change(screen.getByLabelText("Remote request key"), { target: { value: secondRun.request_key } });
    finishStage({ run: firstRun });
    await waitFor(() => expect(screen.getByRole("button", { name: /Stage & transfer/ })).toBeEnabled());
    expect(screen.getByLabelText("Saved remote run")).toHaveValue("");
    expect(stages).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: /Stage & transfer/ }));
    await waitFor(() => expect(stages).toBe(2));
    expect(execute).toHaveBeenLastCalledWith("remote_stage", expect.objectContaining({
      request_key: secondRun.request_key,
      tasks: [expect.objectContaining({ selection: nextSelection })],
      transfer_authority: { approved: true, scope: "remote-run-recipe", destination_alias: "vanda", source_ids: [source.id] },
    }));
    expect(screen.queryByLabelText("Approve exact source scope")).not.toBeInTheDocument();
  });

  it.each([
    { operation: "remote_retrieve", state: "finished", nextState: "retrieved", action: /Retrieve .* into study/, authority: { transfer_authorized: true } },
    { operation: "remote_remove_owned", state: "attached", nextState: "cleaned", action: /Remove .* data from/, authority: { cleanup_authorized: true } },
  ])("binds $operation to each deliberate click on the selected run", async ({ operation, state, nextState, action, authority }) => {
    const firstRun = { request_key: "5".repeat(32), request_sha256: "6".repeat(64), alias: "vanda", state, remote_state: "finished", remote_job_id: "123.server", status_detail: null, outputs: [], attachment: null, remote_cleanup: null };
    const secondRun = { ...firstRun, request_key: "7".repeat(32), request_sha256: "8".repeat(64), alias: "atlas" };
    let finishOperation!: (value: unknown) => void;
    let mutations = 0;
    const execute = vi.fn((currentOperation: string) => {
      if (currentOperation === "remote_profile_list") return Promise.resolve({ profiles: [profile] });
      if (currentOperation === "remote_run_list") return Promise.resolve({ runs: [firstRun, secondRun] });
      if (currentOperation === operation) {
        mutations += 1;
        return mutations === 1 ? new Promise((resolve) => { finishOperation = resolve; }) : Promise.resolve({ run: { ...secondRun, state: nextState } });
      }
      return Promise.resolve({});
    });
    renderPanel(execute);
    await screen.findByLabelText("Saved remote run");
    fireEvent.click(screen.getByRole("button", { name: action }));
    expect(execute).toHaveBeenCalledWith(operation, {
      alias: firstRun.alias, request_key: firstRun.request_key, ...authority,
      ...(operation === "remote_remove_owned" ? { request_sha256: firstRun.request_sha256 } : {}),
    });
    fireEvent.change(screen.getByLabelText("Saved remote run"), { target: { value: secondRun.request_key } });
    finishOperation({ run: { ...firstRun, state: nextState } });
    await waitFor(() => expect(screen.getByRole("button", { name: action })).toBeEnabled());
    expect(screen.getByLabelText("Saved remote run")).toHaveValue(secondRun.request_key);
    expect(mutations).toBe(1);
    fireEvent.click(screen.getByRole("button", { name: action }));
    await waitFor(() => expect(mutations).toBe(2));
    expect(execute).toHaveBeenLastCalledWith(operation, {
      alias: secondRun.alias, request_key: secondRun.request_key, ...authority,
      ...(operation === "remote_remove_owned" ? { request_sha256: secondRun.request_sha256 } : {}),
    });
  });

  it("saves an exact direct profile only with the standalone compute declaration", async () => {
    const execute = vi.fn((operation: string) => {
      if (operation === "remote_profile_list") return Promise.resolve({ profiles: [] });
      if (operation === "remote_run_list") return Promise.resolve({ runs: [] });
      return Promise.resolve({ profile: { ...profile, scheduler: "direct", allow_direct_compute: true } });
    });
    renderPanel(execute);
    fireEvent.click(await screen.findByRole("button", { name: "Add study connection" }));
    expect(screen.getByLabelText("Remote profile alias")).toHaveValue("");
    change("Remote profile alias", profile.alias);
    fillVerifiedConnection();
    fireEvent.click(screen.getByText("Scheduler options"));
    change("Scheduler queue", "batch");
    change("PBS GPU resource", "ngpus");
    fireEvent.click(screen.getByText("Existing remote files"));
    fireEvent.change(screen.getByLabelText("Permitted remote input roots"), { target: { value: "/data/lab/images\n/data/lab/archive" } });
    fireEvent.change(screen.getByLabelText("Remote scheduler"), { target: { value: "direct" } });
    expect(screen.getByText("Scheduler options")).not.toBeVisible();
    expect(screen.getByText(/approved for direct execution/)).toBeVisible();
    fireEvent.click(screen.getByText("Save standalone compute profile"));
    await waitFor(() => expect(execute).toHaveBeenCalledWith("remote_profile_save", expect.objectContaining({
      scheduler: "direct", allow_direct_compute: true, scheduler_bin_dir: null, queue: null, account: null, pbs_gpu_resource: null,
      remote_input_roots: ["/data/lab/images", "/data/lab/archive"], expected_revision: 0,
    })));
  });

  it("stages current selection and recipe with exact authority and remote mapping", async () => {
    const run = { request_key: "c".repeat(32), request_sha256: "d".repeat(64), alias: "vanda", state: "staged", remote_state: "reserved", remote_job_id: null, status_detail: null, outputs: null, attachment: null, remote_cleanup: null };
    const execute = vi.fn((operation: string) => {
      if (operation === "remote_profile_list") return Promise.resolve({ profiles: [profile] });
      if (operation === "remote_run_list") return Promise.resolve({ runs: [] });
      return Promise.resolve({ run });
    });
    renderPanel(execute);
    await screen.findByLabelText("Saved connection");
    fireEvent.click(screen.getByText("Request key"));
    fireEvent.change(screen.getByLabelText("Remote request key"), { target: { value: run.request_key } });
    fireEvent.click(screen.getByLabelText("Use remote copy for Exact image"));
    expect(screen.getByRole("button", { name: /Stage & transfer/ })).toBeDisabled();
    fireEvent.change(screen.getByLabelText("Remote relative path for Exact image"), { target: { value: "cohort/image.ome.tif" } });
    expect(screen.getByText(/without uploading images/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: /Stage & transfer/ }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith("remote_stage", {
      alias: "vanda",
      request_key: run.request_key,
      sources: [{ source_id: source.id, remote_input: { root_index: 0, relative_path: "cohort/image.ome.tif", source_sha256: source.sha256, size_bytes: 1234 } }],
      tasks: [{ task_id: `${run.request_key.slice(0, 24)}00000001`, source_id: source.id, selection, recipe }],
      transfer_authority: { approved: true, scope: "remote-run-recipe", destination_alias: "vanda", source_ids: [source.id] },
    }));
  });

  it("does not turn a remote copy into a local upload when another connection lacks its permitted root", async () => {
    const other = { ...profile, alias: "atlas", remote_input_root_count: 0 };
    const different = { ...profile, alias: "lab" };
    const execute = vi.fn(async (operation: string) =>
      operation === "remote_profile_list" ? { profiles: [profile, other, different] } : { runs: [] });
    renderPanel(execute);
    fireEvent.click(await screen.findByLabelText("Use remote copy for Exact image"));
    change("Remote relative path for Exact image", "cohort/file.tif");
    change("Saved connection", other.alias);
    expect(screen.getByLabelText("Use remote copy for Exact image")).toBeChecked();
    expect(screen.getByText(/turn off its remote copy/)).toBeVisible();
    expect(screen.getByRole("button", { name: /Stage & transfer/ })).toBeDisabled();
    change("Saved connection", different.alias);
    expect(screen.getByLabelText("Remote relative path for Exact image")).toHaveValue("");
    expect(screen.getByRole("button", { name: /Stage & transfer/ })).toBeDisabled();
    change("Saved connection", profile.alias);
    expect(screen.getByLabelText("Remote relative path for Exact image")).toHaveValue("cohort/file.tif");
    expect(execute).toHaveBeenCalledTimes(2);
  });

  it("explains incompatible device choices and keeps non-default Cellpose settings and model rights", async () => {
    const run = { request_key: "7".repeat(32), request_sha256: "8".repeat(64), alias: profile.alias, state: "staged" };
    const execute = vi.fn(async (operation: string) => {
      if (operation === "remote_profile_list") return { profiles: [profile] };
      if (operation === "remote_run_list") return { runs: [] };
      return { run };
    });
    renderPanel(execute);
    await screen.findByLabelText("Saved connection");
    change("Remote task type", "cellpose");
    const stage = screen.getByRole("button", { name: /Stage & transfer/ });
    expect(screen.getByText(/CUDA needs a GPU/)).toBeVisible();
    expect(stage).toBeDisabled();
    change("Remote Cellpose device", "cpu");
    change("Remote Cellpose profile", "cellpose-sam");
    change("Remote Cellpose rights basis", "written-commercial-clearance");
    expect(screen.getByLabelText("Remote Cellpose diameter")).not.toBeVisible();
    fireEvent.click(screen.getByText("Cellpose settings"));
    change("Remote Cellpose diameter", "");
    expect(stage).toBeDisabled();
    change("Remote Cellpose diameter", "20");
    change("Remote Cellpose batch size", "4");
    fireEvent.click(screen.getByText("Request key"));
    change("Remote request key", run.request_key);
    fireEvent.click(stage);
    await screen.findByRole("button", { name: "Submit or recover" });
    expect(execute).toHaveBeenLastCalledWith("remote_stage", expect.objectContaining({
      tasks: [expect.objectContaining({ cellpose: expect.objectContaining({
        artifact_id: "cpsam", profile_id: "cellpose-sam", requested_device: "cpu", allow_cpu_fallback: false,
        rights_basis: "written-commercial-clearance", settings: expect.objectContaining({ diameter_px: 20, batch_size: 4 }),
      }) })],
    }));
  });

  it("stages an exact v2 Cellpose CUDA task only against a GPU profile", async () => {
    const run = { request_key: "7".repeat(32), request_sha256: "8".repeat(64), alias: "vanda", state: "staged", remote_state: "reserved", remote_job_id: null, status_detail: null, outputs: null, attachment: null, remote_cleanup: null };
    const gpuProfile = { ...profile, resources: { ...profile.resources, gpus: 1 } };
    const execute = vi.fn((operation: string) => {
      if (operation === "remote_profile_list") return Promise.resolve({ profiles: [gpuProfile] });
      if (operation === "remote_run_list") return Promise.resolve({ runs: [] });
      return Promise.resolve({ run });
    });
    renderPanel(execute);
    await screen.findByLabelText("Saved connection");
    fireEvent.click(screen.getByText("Request key"));
    fireEvent.change(screen.getByLabelText("Remote request key"), { target: { value: run.request_key } });
    fireEvent.change(screen.getByLabelText("Remote task type"), { target: { value: "cellpose" } });
    fireEvent.click(screen.getByRole("button", { name: /Stage & transfer/ }));

    await waitFor(() => expect(execute).toHaveBeenCalledWith("remote_stage", expect.objectContaining({
      request_key: run.request_key,
      tasks: [{
        task_id: `${run.request_key.slice(0, 24)}00000001`,
        source_id: source.id,
        operation: "run_cellpose",
        selection,
        cellpose: expect.objectContaining({
          profile_id: "cellpose-sam-v2",
          package_version: "4.2.1.1",
          artifact_id: "cpsam_v2",
          model_sha256: "0f1cc3f7ecdd8a037a57c6c48d9d8921391be4cbce3fa9f13c3e3a2e1253c667",
          model_size_bytes: 1_233_586_851,
          requested_device: "cuda",
          allow_cpu_fallback: false,
          rights_basis: "noncommercial-research",
          measurement_channels: [0],
          gates: [],
          working_bytes: 1024,
          settings: expect.objectContaining({ device: "cuda", max_edge_px: 1000, batch_size: 8 }),
        }),
      }],
    })));
  });

  it.each([{ alias: "other" }, { request_key: "0".repeat(32) }, { request_sha256: "f".repeat(64) }])(
    "keeps a mismatched receipt out of the active job and attached results %j", async (change) => {
      const run = { request_key: "b".repeat(32), request_sha256: "d".repeat(64), alias: profile.alias,
        state: "retrieved", remote_job_id: "123", remote_state: "finished" };
      const onResults = renderPanel(vi.fn(async (operation: string) => {
        if (operation === "remote_profile_list") return { profiles: [profile] };
        if (operation === "remote_run_list") return { runs: [run] };
        return { run: { ...run, state: "attached", ...change } };
      }));
      fireEvent.click(await screen.findByText("Attach unreviewed results"));
      expect(await screen.findByRole("alert")).toHaveTextContent("returned a different run");
      expect(onResults).not.toHaveBeenCalled();
      expect(screen.getByLabelText("Saved remote run")).toHaveValue(run.request_key);
      expect(screen.queryByRole("button", { name: /Remove .* data from/ })).toBeNull();
      expect(screen.queryByText("Unreviewed results attached.")).toBeNull();
    },
  );

  it("attaches results and removes only the exact attached run identity", async () => {
    const attached = { request_key: "e".repeat(32), request_sha256: "f".repeat(64), alias: "vanda", state: "attached", remote_state: "finished", remote_job_id: "123.server", status_detail: null, outputs: [], attachment: { schema: "receipt" }, remote_cleanup: null };
    const retrieved = { ...attached, state: "retrieved", attachment: null };
    const execute = vi.fn((operation: string) => {
      if (operation === "remote_profile_list") return Promise.resolve({ profiles: [profile] });
      if (operation === "remote_run_list") return Promise.resolve({ runs: [retrieved] });
      if (operation === "remote_attach") return Promise.resolve({ run: attached, attachment: attached.attachment });
      if (operation === "remote_remove_owned") return Promise.resolve({ run: { ...attached, state: "cleaned", remote_cleanup: { state: "cleaned" } } });
      return Promise.resolve({});
    });
    const onResults = renderPanel(execute);
    await screen.findByLabelText("Saved remote run");
    fireEvent.click(screen.getByText("Attach unreviewed results"));
    await waitFor(() => expect(onResults).toHaveBeenCalled());
    fireEvent.click(screen.getByRole("button", { name: /Remove .* data from/ }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith("remote_remove_owned", {
      alias: "vanda", request_key: attached.request_key, request_sha256: attached.request_sha256, cleanup_authorized: true,
    }));
  });

  it("shows saved resources and exact attached runtime without inferring a device", async () => {
    const localResultId = "1".repeat(32);
    const attached = {
      request_key: "e".repeat(32), request_sha256: "f".repeat(64), alias: "vanda",
      state: "cleaned", remote_state: "finished", remote_job_id: "1354725.stdct-mgmt-02",
      status_detail: "job_state = F\nExit_status = 0", resources: {
        cpus: 1, memory_mb: 4096, wall_minutes: 5, gpus: 0,
      }, outputs: [{ relative_path: "results.zip", sha256: "2".repeat(64), size_bytes: 806293 }],
      attachment: { schema: "loci.remote-results-attachment/v1", task_results: [{
        local_result_id: localResultId,
      }] }, remote_cleanup: { state: "cleaned" },
    };
    const execute = vi.fn((operation: string, request: Record<string, unknown>) => {
      if (operation === "remote_profile_list") return Promise.resolve({ profiles: [profile] });
      if (operation === "remote_run_list") return Promise.resolve({ runs: [attached] });
      if (operation === "result") {
        expect(request).toEqual({ result_id: localResultId, offset: 0, limit: 1 });
        return Promise.resolve({ provenance: { runtime: {
          backend: "numpy-scipy-cpu", requested_device: "auto", resolved_device: "cpu",
          fallback_reason: null,
        } } });
      }
      return Promise.resolve({});
    });
    renderPanel(execute);

    expect(await screen.findByText("Connection requests 2 CPU, 4096 MiB, 0 GPU, 30 min")).toBeVisible();
    expect(screen.getByText("Run requested 1 CPU, 4096 MiB, 0 GPU, 5 min")).toBeVisible();
    const runtime = await screen.findByLabelText("Attached result runtime");
    expect(runtime).toHaveTextContent("Requested deviceauto");
    expect(runtime).toHaveTextContent("Resolved devicecpu");
    expect(runtime).toHaveTextContent("Fallbacknone");
  });

  it("shows unknown when an attached result has no runtime provenance", async () => {
    const attached = {
      request_key: "3".repeat(32), request_sha256: "4".repeat(64), alias: "vanda",
      state: "attached", remote_state: "finished", remote_job_id: "123.server",
      status_detail: null, resources: { cpus: 1, memory_mb: 2048, wall_minutes: 5, gpus: 0 },
      outputs: [], attachment: { task_results: [{ local_result_id: "5".repeat(32) }] },
      remote_cleanup: null,
    };
    const execute = vi.fn((operation: string) => {
      if (operation === "remote_profile_list") return Promise.resolve({ profiles: [profile] });
      if (operation === "remote_run_list") return Promise.resolve({ runs: [attached] });
      if (operation === "result") return Promise.resolve({ provenance: {} });
      return Promise.resolve({});
    });
    renderPanel(execute);

    expect(await screen.findByText("Attached result runtime: unknown")).toBeVisible();
    expect(screen.queryByText("Resolved devicecpu")).not.toBeInTheDocument();
  });

  it("shows the nested Cellpose inference runtime instead of its CPU measurement engine", async () => {
    const first = "6".repeat(32);
    const second = "7".repeat(32);
    const attached = {
      request_key: "8".repeat(32), request_sha256: "9".repeat(64), alias: "vanda",
      state: "attached", remote_state: "finished", remote_job_id: "456.server",
      status_detail: null, resources: { cpus: 1, memory_mb: 8192, wall_minutes: 5, gpus: 1 },
      outputs: [], attachment: { task_results: [
        { local_result_id: first }, { local_result_id: second },
      ] }, remote_cleanup: null,
    };
    let resolveFirst: (value: unknown) => void = () => undefined;
    let resolveSecond: (value: unknown) => void = () => undefined;
    const firstResult = new Promise((resolve) => { resolveFirst = resolve; });
    const secondResult = new Promise((resolve) => { resolveSecond = resolve; });
    const execute = vi.fn((operation: string, request: Record<string, unknown>) => {
      if (operation === "remote_profile_list") return Promise.resolve({ profiles: [profile] });
      if (operation === "remote_run_list") return Promise.resolve({ runs: [attached] });
      if (operation === "result") return request.result_id === first ? firstResult : secondResult;
      return Promise.resolve({});
    });
    renderPanel(execute);

    const selector = await screen.findByLabelText("Attached runtime result");
    expect(selector).toHaveValue(first);
    fireEvent.change(selector, { target: { value: second } });
    expect(selector).toHaveValue(second);
    await waitFor(() => expect(execute).toHaveBeenCalledWith(
      "result", { result_id: second, offset: 0, limit: 1 },
    ));
    resolveSecond({ provenance: { runtime: {
      cellpose: {
        package: { name: "cellpose", version: "4.2.1.1" },
        requested_device: "cuda", resolved_device: "cuda", fallback_reason: null,
      },
      torch_version: "2.10.0+cu128",
      engine: {
        backend: "numpy-scipy-cpu", requested_device: "auto", resolved_device: "cpu",
        fallback_reason: null,
      },
    } } });
    const runtime = await screen.findByLabelText("Attached result runtime");
    const backend = within(runtime).getByText("Backend", { selector: "dt" }).nextElementSibling;
    expect(backend?.textContent).toBe("cellpose 4.2.1.1, PyTorch 2.10.0+cu128");
    expect(runtime).toHaveTextContent("Requested devicecuda");
    expect(runtime).toHaveTextContent("Resolved devicecuda");
    expect(runtime).toHaveTextContent("Fallbacknone");
    expect(runtime).not.toHaveTextContent("numpy-scipy-cpu");
    await act(async () => {
      resolveFirst({ provenance: { runtime: {
        requested_device: "cpu", resolved_device: "cpu", fallback_reason: null,
      } } });
    });
    expect(runtime).toHaveTextContent("Resolved devicecuda");
  });

  it("requests only the current attachment when switching directly between saved runs", async () => {
    const resultIds = ["6".repeat(32), "7".repeat(32)];
    const runs = resultIds.map((resultId, index) => ({
      request_key: String(index + 8).repeat(32), request_sha256: "c".repeat(64), alias: "vanda",
      state: "attached", remote_state: "finished", remote_job_id: "456.server",
      status_detail: null, outputs: [], remote_cleanup: null,
      attachment: { task_results: [{ local_result_id: resultId }] },
    }));
    const execute = vi.fn((operation: string, _request: Record<string, unknown>) => {
      if (operation === "remote_profile_list") return Promise.resolve({ profiles: [profile] });
      if (operation === "remote_run_list") return Promise.resolve({ runs });
      return Promise.resolve({ provenance: {} });
    });
    renderPanel(execute);

    await screen.findByText(`Exact attached result: ${resultIds[0].slice(0, 8)}`);
    fireEvent.change(screen.getByLabelText("Saved remote run"), { target: { value: runs[1].request_key } });
    await screen.findByText(`Exact attached result: ${resultIds[1].slice(0, 8)}`);
    expect(execute.mock.calls.filter(([operation]) => operation === "result").map(([, request]) => request.result_id))
      .toEqual(resultIds);
  });
});
