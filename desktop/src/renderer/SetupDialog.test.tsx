// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { CellposeProfileId, CellposeStatus, LociDesktopApi } from "../shared/contracts";
import type { RuntimeInfo, SetupApi, SetupChoice, SetupSnapshot } from "../shared/setup";
import SetupDialog from "./SetupDialog";

const original = "cellpose-sam";
const v2 = "cellpose-sam-v2";
const skipped: SetupChoice = { schema: "loci.setup/v1", mode: "skip", profiles: [], tools: [], execution: "local" };
const active = { installed: true, enabled: true, running: true };
const privateError = new Error("Failed to open /Users/private/model");
const changed = vi.fn((event: Event) => (event as CustomEvent<SetupChoice>).detail);
const field = (id: string) => screen.getByTestId("setup-" + id);
const click = (id: string) => fireEvent.click(field(id));
const button = (name: string) => screen.getByRole("button", { name });
const weight = (id: CellposeProfileId) =>
  screen.getByRole("checkbox", { name: id === original ? /Cellpose-SAM original/ : /Cellpose-SAM v2/ });
const done = () => screen.findByRole("button", { name: "Done" });

function status(profileId: CellposeProfileId, verified: boolean): CellposeStatus {
  return {
    profileId, ready: verified, code: verified ? "ready" : "missing", summary: "",
    package: { installedVersion: "1", requiredVersion: "1", exact: true },
    model: { artifactId: profileId, expectedSha256: "a".repeat(64), expectedSizeBytes: 25, present: verified, verified },
    devices: { cpu: true, mps: false, cuda: false },
  };
}

function openSetup(options: {
  runtime?: Partial<RuntimeInfo>; saved?: SetupChoice; manage?: boolean; failRead?: boolean;
} = {}) {
  const snapshot: SetupSnapshot = {
    entry: options.saved ? "configured" : "first", saved: options.saved ?? null, inventory: null, device: "Fixture CPU",
    runtime: {
      version: 7, installed: false, enabled: false, running: false, bundled: false, cached: false,
      online: true, pinned: false, licenses: ["Fixture worker licence"], issue: null,
      downloadBytes: 100, installedBytes: 250, requiredBytes: 350, availableBytes: 1000, ...options.runtime,
    },
    modelBytes: { [original]: 25, [v2]: 50 },
  };
  const unsubscribe = vi.fn();
  const api = {
    preferences: vi.fn<SetupApi["preferences"]>().mockResolvedValue({ entry: snapshot.entry, saved: snapshot.saved }),
    read: vi.fn<SetupApi["read"]>().mockResolvedValue(snapshot),
    save: vi.fn<SetupApi["save"]>(async choice => choice),
    runtime: vi.fn<SetupApi["runtime"]>().mockResolvedValue({ ...snapshot.runtime, installed: true, enabled: true }),
    cancel: vi.fn<SetupApi["cancel"]>().mockResolvedValue(undefined),
    onProgress: vi.fn<SetupApi["onProgress"]>(() => unsubscribe),
    models: vi.fn<SetupApi["models"]>().mockResolvedValue([]),
    importModel: vi.fn(), checkModel: vi.fn(), useModel: vi.fn(),
  } satisfies SetupApi;
  const desktop = {
    getCellposeStatus: vi.fn(async (id: CellposeProfileId) => status(id, false)),
    downloadCellposeModel: vi.fn(async (id: CellposeProfileId) => status(id, true)),
    cancelCellposeDownload: vi.fn<LociDesktopApi["cancelCellposeDownload"]>().mockResolvedValue(true),
  };
  if (options.failRead) api.read.mockRejectedValueOnce(privateError);
  const onClose = vi.fn();
  const { unmount } = render(<SetupDialog api={api} desktop={desktop as unknown as LociDesktopApi}
    initial={options.failRead ? null : snapshot} manage={!!options.manage} inStudy onClose={onClose} />);
  function expectNoInstalls() {
    for (const fn of [api.runtime, api.importModel, api.checkModel, api.useModel,
      desktop.getCellposeStatus, desktop.downloadCellposeModel]) expect(fn).not.toHaveBeenCalled();
  }
  return { api, desktop, snapshot, onClose, expectNoInstalls, unmount, unsubscribe };
}

beforeEach(() => { window.addEventListener("loci-setup-changed", changed); });
afterEach(() => {
  cleanup();
  window.removeEventListener("loci-setup-changed", changed);
  changed.mockClear();
});

describe("Setup preferences", () => {
  it("combines overlapping recommendations and saves only the edited shortcuts after review", async () => {
    const { api, expectNoInstalls, onClose } = openSetup();
    click("guided");
    click("profile-histology");
    click("profile-spatial");
    click("next");
    expect(screen.getByRole("heading", { name: "Workspace shortcuts 2 selected" })).toBeVisible();
    expect(field("tool-pathology-large-2d")).toBeChecked();
    expect(field("tool-spatial")).toBeChecked();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: " registration " } });
    expect(screen.queryByTestId("setup-tool-spatial")).toBeNull();
    click("tool-scientific-volumes");
    expect(screen.getByRole("heading", { name: "Workspace shortcuts 3 selected" })).toBeVisible();
    click("next");
    expect(api.save).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
    expect(screen.queryByTestId("setup-terms")).toBeNull();
    click("apply");
    await done();
    const choice = {
      schema: "loci.setup/v1", mode: "guided", execution: "local", profiles: ["histology", "spatial"],
      tools: ["pathology-large-2d", "spatial", "scientific-volumes"],
    };
    expect(api.save.mock.calls).toEqual([[choice]]);
    expect(changed.mock.results.map(result => result.value)).toEqual([choice]);
    expectNoInstalls();
    fireEvent.click(button("Done"));
    expect(onClose).toHaveBeenCalledOnce();
  });

  it.each([
    { bundled: true, label: "Skip setup" },
    { bundled: false, label: "Skip and install core" },
  ])("offers $label on first launch without acquiring a worker or weights", async ({ bundled, label }) => {
    const { api, expectNoInstalls, onClose } = openSetup({
      runtime: { bundled, installed: bundled, enabled: bundled, running: bundled, online: false },
    });
    fireEvent.click(button(label));
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(api.save.mock.calls).toEqual([[skipped]]);
    expectNoInstalls();
  });

  it("skips a pending custom install with only an empty skip preference", async () => {
    const { api, expectNoInstalls, onClose } = openSetup();
    click("custom");
    click("tool-cell-analysis");
    click("download");
    fireEvent.click(weight(v2));
    click("next");
    click("terms");
    click("skip");
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
    expect(api.save.mock.calls).toEqual([[skipped]]);
    expect(changed.mock.results.map(result => result.value)).toEqual([skipped]);
    expectNoInstalls();
  });

  it("restores saved preferences in Settings and discards edits on cancel", async () => {
    const { api, expectNoInstalls, onClose } = openSetup({ manage: true,
      saved: { ...skipped, mode: "custom", execution: "both", tools: ["cell-analysis", "remote-compute"] } });
    expect(field("both")).toBeChecked();
    expect(field("tool-cell-analysis")).toBeChecked();
    click("tool-cell-analysis");
    click("offline");
    fireEvent.click(button("Cancel"));
    expect(onClose).toHaveBeenCalledOnce();
    expect(api.save).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
    expectNoInstalls();
  });

  it("publishes preferences only after a successful save and keeps the draft for retry", async () => {
    const { api, expectNoInstalls, onClose } = openSetup();
    api.save.mockRejectedValueOnce(privateError);
    click("custom");
    click("tool-spatial");
    click("next");
    click("apply");
    expect(await screen.findByRole("alert")).not.toHaveTextContent("/Users");
    expect(onClose).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
    fireEvent.click(button("Retry"));
    await done();
    const choice = { ...skipped, mode: "custom", tools: ["spatial"] };
    expect(api.save.mock.calls).toEqual([[choice], [choice]]);
    expect(changed.mock.results.map(result => result.value)).toEqual([choice]);
    expectNoInstalls();
  });

  it("drops outstanding installs for remote only and never grants remote access", async () => {
    const { api, expectNoInstalls } = openSetup();
    click("custom");
    click("download");
    fireEvent.click(weight(original));
    click("remote");
    expect(field("tool-remote-compute")).toBeChecked();
    expect(screen.queryByTestId("setup-download")).toBeNull();
    expect(screen.queryByText(/Cellpose-SAM/)).toBeNull();
    expect(screen.getByText(/No data is sent/)).toBeVisible();
    click("next");
    expect(screen.getByText("No downloads selected")).toBeVisible();
    expect(screen.queryByTestId("setup-terms")).toBeNull();
    click("apply");
    await done();
    expect(api.save.mock.calls).toEqual([[{ ...skipped, mode: "custom", execution: "remote", tools: ["remote-compute"] }]]);
    expectNoInstalls();
  });

  it("can dismiss a failed initial inventory read without writing anything", async () => {
    const { api, expectNoInstalls, onClose } = openSetup({ failRead: true });
    expect(await screen.findByRole("alert")).not.toHaveTextContent("/Users");
    click("skip");
    expect(onClose).toHaveBeenCalledOnce();
    expect(api.save).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
    expectNoInstalls();
  });

  it("retries an inventory read without applying defaults", async () => {
    const { api, expectNoInstalls } = openSetup({ failRead: true });
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    expect(await screen.findByTestId("setup-guided")).toBeEnabled();
    expect(api.read).toHaveBeenCalledTimes(2);
    expect(api.save).not.toHaveBeenCalled();
    expectNoInstalls();
  });
});

describe("Setup installs and recovery", () => {
  it.each([original, v2] as const)("authorizes only %s, independently of selecting all shortcuts", async id => {
    const { api, desktop, expectNoInstalls } = openSetup({ runtime: active });
    click("custom");
    fireEvent.click(button("Select all"));
    expect(weight(original)).not.toBeChecked();
    expect(weight(v2)).not.toBeChecked();
    fireEvent.click(weight(id));
    click("next");
    expect(screen.getByText(/mouseland\/cellpose-sam/)).toBeVisible();
    expect(field("apply")).toBeDisabled();
    click("terms");
    fireEvent.click(button("Back"));
    click("next");
    expect(field("terms")).not.toBeChecked();
    expect(field("apply")).toBeDisabled();
    expectNoInstalls();
    click("terms");
    click("apply");
    await done();
    expect(desktop.getCellposeStatus.mock.calls).toEqual([[id]]);
    expect(desktop.downloadCellposeModel.mock.calls).toEqual([[id]]);
    expect(api.runtime).not.toHaveBeenCalled();
    expect(api.useModel).not.toHaveBeenCalled();
    expect(api.save).toHaveBeenCalledOnce();
  });

  it.each([
    { reason: "mismatched", result: status(original, true) },
    { reason: "unverified", result: status(v2, false) },
  ])("reuses verified weights and retries only the checkpoint whose result was $reason", async ({ result }) => {
    const { api, desktop, snapshot } = openSetup();
    desktop.getCellposeStatus.mockResolvedValueOnce(status(original, true));
    desktop.downloadCellposeModel.mockResolvedValueOnce(result);
    api.read.mockResolvedValue({ ...snapshot, runtime: { ...snapshot.runtime, installed: true, enabled: true } });
    click("custom");
    expect(weight(original)).toBeDisabled();
    click("download");
    fireEvent.click(weight(original));
    fireEvent.click(weight(v2));
    click("next");
    expect(screen.getByText("Up to 175 B")).toBeVisible();
    click("terms");
    click("apply");
    expect(await screen.findByRole("alert")).toHaveTextContent(/Couldn’t finish/);
    expect(screen.getByText("Cellpose-SAM original verified")).toBeVisible();
    expect(screen.getByText("Up to 50 B")).toBeVisible();
    expect(field("terms")).not.toBeChecked();
    expect(button("Retry")).toBeDisabled();
    expect(api.save).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
    click("terms");
    fireEvent.click(button("Retry"));
    await done();
    expect(api.runtime.mock.calls).toEqual([["download"]]);
    expect(desktop.getCellposeStatus.mock.calls).toEqual([[original], [v2], [v2]]);
    expect(desktop.downloadCellposeModel.mock.calls).toEqual([[v2], [v2]]);
    expect(api.save).toHaveBeenCalledOnce();
    expect(changed).toHaveBeenCalledOnce();
  });

  it("reviews cached repair, warns about disk space and requires renewed consent after failure", async () => {
    const { api, desktop } = openSetup({ manage: true,
      runtime: { ...active, pinned: true, cached: true, online: false, availableBytes: 10 } });
    api.runtime.mockRejectedValueOnce(privateError);
    expect(screen.queryByTestId("setup-remove")).toBeNull();
    click("repair");
    click("next");
    expect(screen.getByText("0 B")).toBeVisible();
    expect(screen.getByText(/100 B \(cached\)/)).toBeVisible();
    expect(screen.getByText(/exceeds free storage/)).toBeVisible();
    expect(screen.getByText("Fixture worker licence")).toBeVisible();
    expect(field("apply")).toBeDisabled();
    expect(api.runtime).not.toHaveBeenCalled();
    click("terms");
    click("apply");
    expect(await screen.findByRole("alert")).not.toHaveTextContent("/Users");
    expect(api.read).toHaveBeenCalledOnce();
    expect(api.save).not.toHaveBeenCalled();
    expect(button("Retry")).toBeDisabled();
    click("terms");
    fireEvent.click(button("Retry"));
    await done();
    expect(api.runtime.mock.calls).toEqual([["repair"], ["repair"]]);
    expect(desktop.getCellposeStatus).not.toHaveBeenCalled();
    expect(desktop.downloadCellposeModel).not.toHaveBeenCalled();
    expect(api.save).toHaveBeenCalledOnce();
  });

  it("treats a cancelled file picker as unfinished and never starts the queued checkpoint", async () => {
    const { api, desktop } = openSetup({ runtime: { online: false } });
    api.runtime.mockResolvedValueOnce(null);
    click("custom");
    expect(screen.queryByTestId("setup-download")).toBeNull();
    click("offline");
    fireEvent.click(weight(original));
    click("next");
    click("terms");
    click("apply");
    expect(await screen.findByRole("alert")).toHaveTextContent(/No pack selected/);
    expect(api.runtime.mock.calls).toEqual([["offline"]]);
    expect(desktop.getCellposeStatus).not.toHaveBeenCalled();
    expect(desktop.downloadCellposeModel).not.toHaveBeenCalled();
    expect(api.save).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
  });

  it("routes progress and cancellation to the worker and suppresses remaining work on late completion", async () => {
    const { api, desktop, snapshot, onClose, unmount, unsubscribe } = openSetup();
    let finish!: (runtime: RuntimeInfo) => void;
    api.runtime.mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
    click("custom");
    click("download");
    fireEvent.click(weight(v2));
    click("next");
    click("terms");
    click("apply");
    act(() => api.onProgress.mock.calls[0][0]({ phase: "downloading", received: 5, total: 100 }));
    expect(screen.getByRole("progressbar")).toHaveValue(5);
    expect(field("apply")).toBeDisabled();
    fireEvent(field("dialog"), new Event("cancel", { cancelable: true }));
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.click(button("Cancel installation"));
    expect(api.cancel).toHaveBeenCalledOnce();
    await act(async () => finish({ ...snapshot.runtime, installed: true, enabled: true }));
    expect(screen.getByRole("alert")).toHaveTextContent(/Stopped/);
    expect(desktop.cancelCellposeDownload).not.toHaveBeenCalled();
    expect(desktop.getCellposeStatus).not.toHaveBeenCalled();
    expect(desktop.downloadCellposeModel).not.toHaveBeenCalled();
    expect(api.save).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
    unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("targets only the current checkpoint and waits for it to settle if cancellation cannot be confirmed", async () => {
    const { api, desktop } = openSetup({ runtime: active });
    let rejectDownload!: (error: Error) => void;
    desktop.downloadCellposeModel.mockReturnValueOnce(new Promise((_, reject) => { rejectDownload = reject; }));
    desktop.cancelCellposeDownload.mockRejectedValueOnce(privateError);
    click("custom");
    fireEvent.click(weight(v2));
    fireEvent.click(weight(original));
    click("next");
    click("terms");
    click("apply");
    await waitFor(() => expect(desktop.downloadCellposeModel).toHaveBeenCalledWith(v2));
    fireEvent.click(button("Cancel installation"));
    expect(desktop.cancelCellposeDownload.mock.calls).toEqual([[v2]]);
    expect(await screen.findByRole("alert")).toHaveTextContent(/Couldn’t confirm cancellation/);
    expect(screen.getByRole("alert")).not.toHaveTextContent("/Users");
    expect(field("apply")).toBeDisabled();
    await act(async () => rejectDownload(privateError));
    expect(screen.getByRole("alert")).toHaveTextContent(/Stopped/);
    expect(desktop.getCellposeStatus.mock.calls).toEqual([[v2]]);
    expect(desktop.downloadCellposeModel.mock.calls).toEqual([[v2]]);
    expect(api.cancel).not.toHaveBeenCalled();
    expect(api.save).not.toHaveBeenCalled();
    expect(changed).not.toHaveBeenCalled();
  });
});
