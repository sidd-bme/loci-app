// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { UpdateApi, UpdateState } from "../shared/update-api";
import { DEFAULT_PREFERENCES } from "./preferences";
import SettingsDialog from "./SettingsDialog";
import UpdateSettings from "./UpdateSettings";
import { UpdateAvailable } from "./UpdateAvailable";

const mac = {
  tag: "v0.2.0-beta.4", build: 99, bytes: 468417758, file: "Loci-0.2.0-beta.4-darwin-arm64.zip", sha256: "a".repeat(64),
};
const idle: UpdateState = {
  channel: "stable", automatic: false, platform: "darwin-arm64", installedBuild: 96, installedVersion: "0.2.0",
  status: "idle", checkedAt: null, release: null, verification: "idle", error: null,
};
const available: UpdateState = {
  ...idle, channel: "preview", status: "available", checkedAt: "2026-12-12T10:00:00.000Z", release: mac,
};

function deferredState() {
  let resolve!: (state: UpdateState) => void;
  const promise = new Promise<UpdateState>(done => { resolve = done; });
  return { promise, resolve };
}

function setup(start = idle) {
  let change: Parameters<UpdateApi["onChange"]>[0];
  const unsubscribe = vi.fn();
  const api = {
    getState: vi.fn<UpdateApi["getState"]>().mockResolvedValue(start),
    configure: vi.fn<UpdateApi["configure"]>().mockImplementation(async (channel, automatic) => ({ ...idle, channel, automatic })),
    check: vi.fn<UpdateApi["check"]>().mockResolvedValue(available),
    openRelease: vi.fn<UpdateApi["openRelease"]>().mockResolvedValue(undefined),
    download: vi.fn<UpdateApi["download"]>().mockResolvedValue(undefined),
    verify: vi.fn<UpdateApi["verify"]>().mockResolvedValue({ ...start, verification: "verified" }),
    onRequested: vi.fn(),
    onChange: vi.fn<UpdateApi["onChange"]>(callback => { change = callback; return unsubscribe; }),
  };
  vi.stubGlobal("lociUpdates", api);
  return { api, unsubscribe, publish: (next: UpdateState) => act(() => change(next)) };
}

const check = () => screen.getByRole("button", { name: "Check for updates" });
const channel = () => screen.getByRole("combobox", { name: "Update channel" });
const automatic = () => screen.getByRole("switch", { name: "Check automatically" });
const release = () => screen.getByRole("button", { name: "Release notes" });
const download = () => screen.getByRole("button", { name: "Download in browser" });
const verify = () => screen.getByRole("button", { name: "Verify download…" });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("Loci updates", () => {
  it("directs MSIX users to the Store without promising an update or offering EXE downloads", async () => {
    const managed = { ...idle, platform: "win32-x64", status: "managed" } as const;
    const { api } = setup(managed);
    api.check.mockResolvedValue({ ...managed, error: "Couldn’t open Microsoft Store." });
    render(<UpdateSettings />);
    const open = await screen.findByRole("button", { name: "Open Microsoft Store" });
    expect(screen.getByText(/test or organization package/)).toBeVisible();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(screen.queryByText(/Download in browser|latest build|GitHub/)).toBeNull();
    expect(api.check).not.toHaveBeenCalled();
    fireEvent.click(open);
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t open Microsoft Store.");
    expect(api.check).toHaveBeenCalledOnce();
    expect(api.download).not.toHaveBeenCalled();
  });

  it("shows a header shortcut only for the latest available update and discards stale initial state", async () => {
    const { api, publish, unsubscribe } = setup();
    const read = deferredState();
    api.getState.mockReturnValueOnce(read.promise);
    const open = vi.fn();
    const { unmount } = render(<UpdateAvailable onOpen={open} />);
    expect(screen.queryByRole("button")).toBeNull();
    publish(available);
    await act(async () => read.resolve(idle));
    fireEvent.click(screen.getByRole("button", { name: "Update available" }));
    expect(open).toHaveBeenCalledOnce();
    publish({ ...available, status: "ahead" });
    expect(screen.queryByRole("button")).toBeNull();
    unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("opens from Settings search without fetching release data or changing preferences", async () => {
    const { api, unsubscribe } = setup();
    const onChange = vi.fn();
    render(<SettingsDialog preferences={DEFAULT_PREFERENCES} onChange={onChange} onClose={vi.fn()} onQuit={vi.fn()} />);
    expect(api.getState).not.toHaveBeenCalled();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "nightly update" } });
    fireEvent.click(screen.getByRole("button", { name: /Check for updates/ }));
    expect(screen.getByRole("tab", { name: "Updates" })).toHaveAttribute("aria-selected", "true");
    expect(check()).toHaveFocus();
    expect(await screen.findByText("Loci 0.2.0, build 96")).toBeVisible();
    expect(channel()).toHaveValue("stable");
    expect(automatic()).not.toBeChecked();
    fireEvent.change(channel(), { target: { value: "nightly" } });
    await waitFor(() => expect(channel()).toHaveValue("nightly"));
    expect(api.configure).toHaveBeenCalledExactlyOnceWith("nightly", false);
    expect(screen.getByText(/Follow experimental builds/)).toBeVisible();
    expect(api.check).not.toHaveBeenCalled();
    expect(api.download).not.toHaveBeenCalled();
    fireEvent.click(automatic());
    await waitFor(() => expect(automatic()).toBeChecked());
    expect(api.configure).toHaveBeenLastCalledWith("nightly", true);
    expect(onChange).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("tab", { name: "Appearance" }));
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it("keeps checking, browser access and local verification separate and binds them to the shown release", async () => {
    const { api, publish } = setup({ ...idle, channel: "preview" });
    render(<UpdateSettings />);
    await screen.findByText(/Check GitHub for a Preview/);
    fireEvent.click(check());
    expect(await screen.findByText(/newer Preview/)).toBeVisible();
    expect(api.check).toHaveBeenCalledOnce();
    expect(api.download).not.toHaveBeenCalled();
    expect(screen.getByText(/ad-hoc signed and unnotarized/)).toBeVisible();
    expect(screen.getByText(/468.4 MB/)).toBeVisible();
    expect(screen.getByText(mac.sha256)).toBeInTheDocument();
    await act(async () => { fireEvent.click(release()); });
    expect(api.openRelease).toHaveBeenCalledExactlyOnceWith(mac.tag);
    await act(async () => { fireEvent.click(download()); });
    expect(api.download).toHaveBeenCalledExactlyOnceWith(mac.tag);
    expect(api.verify).not.toHaveBeenCalled();
    publish({ ...available, verification: "verifying" });
    expect(download()).toBeDisabled();
    expect(verify()).toBeDisabled();
    expect(check()).toHaveAttribute("aria-disabled", "true");
    publish({ ...available, verification: "mismatch" });
    expect(screen.getByText(/Do not install/)).toBeVisible();
    api.verify.mockResolvedValue({ ...available, verification: "verified" });
    fireEvent.click(verify());
    expect(await screen.findByText(/replace Loci in Applications/)).toBeVisible();
    expect(api.verify).toHaveBeenCalledExactlyOnceWith(mac.tag);
    fireEvent.change(channel(), { target: { value: "stable" } });
    await screen.findByText(/Check GitHub for a Stable/);
    expect(screen.queryByText(/replace Loci in Applications/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Download in browser" })).toBeNull();
  });

  it("keeps the Windows alpha warning visible and explains how to install a matching file", async () => {
    const windows = { ...mac, tag: "v0.2.0-beta.3", build: 96, file: "Loci-0.2.0-beta.3-win32-x64-alpha-Setup.exe" };
    setup({ ...available, platform: "win32-x64", installedBuild: 95, release: windows });
    render(<UpdateSettings />);
    await screen.findByText(/Windows alpha installer is unsigned/);
    fireEvent.click(verify());
    await screen.findByText(/run the Windows installer/);
  });

  it("keeps the Windows preview's publisher warning after download verification", async () => {
    const release = { ...mac, tag: "v0.2.0-beta.5", build: 116, file: "Loci-0.2.0-beta.5-win32-x64-Setup.exe" };
    const candidate = { ...available, platform: "win32-x64" as const, installedBuild: 96, release };
    const { api } = setup(candidate);
    api.verify.mockResolvedValue({ ...candidate, verification: "verified" });
    render(<UpdateSettings />);
    expect(await screen.findByText(/Windows installer is unsigned/)).toBeVisible();
    fireEvent.click(verify());
    await screen.findByText(/run the Windows installer/);
    expect(screen.getByText(/cannot verify the publisher/)).toBeVisible();
    expect(api.verify).toHaveBeenCalledExactlyOnceWith(release.tag);
  });

  it("prevents stale loads and checks from replacing a newer pushed result", async () => {
    const { api, publish } = setup();
    const read = deferredState();
    const checked = deferredState();
    api.getState.mockReturnValue(read.promise);
    api.check.mockReturnValue(checked.promise);
    render(<UpdateSettings />);
    publish(available);
    await act(async () => { read.resolve(idle); });
    expect(channel()).toHaveValue("preview");
    fireEvent.click(check());
    fireEvent.click(check());
    expect(api.check).toHaveBeenCalledOnce();
    publish({ ...idle, channel: "nightly", status: "empty" });
    await act(async () => { checked.resolve(available); });
    expect(screen.getByText(/No Nightly release/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Release notes" })).toBeNull();
    expect(screen.queryByText(/up to date/i)).toBeNull();
  });

  it("lets the user switch away while a check is in flight and discards the old channel result", async () => {
    const { api, publish } = setup({ ...idle, channel: "preview" });
    const checked = deferredState();
    api.check.mockReturnValue(checked.promise);
    render(<UpdateSettings />);
    await screen.findByText(/Check GitHub for a Preview/);
    fireEvent.click(check());
    publish({ ...idle, channel: "preview", status: "checking" });
    fireEvent.change(channel(), { target: { value: "nightly" } });
    await screen.findByText(/Check GitHub for a Nightly/);
    await act(async () => { checked.resolve(available); });
    expect(channel()).toHaveValue("nightly");
    expect(screen.queryByRole("button", { name: "Download in browser" })).toBeNull();
    expect(check()).toHaveAttribute("aria-disabled", "false");
  });

  it.each([
    ["ahead", /installed build is newer/],
    ["unknown", /build number is unavailable/],
    ["current", /latest Preview build/],
  ] as const)("shows release notes only when comparison is %s", async (status, message) => {
    setup({ ...available, status, installedBuild: status === "unknown" ? null : status === "current" ? 99 : 102 });
    render(<UpdateSettings />);
    await screen.findByText(message);
    expect(release()).toBeEnabled();
    expect(screen.queryByRole("button", { name: /Download in browser|Verify download/ })).toBeNull();
  });

  it("offers no online action without the desktop bridge or on an unsupported system", async () => {
    const view = render(<UpdateSettings />);
    expect(screen.getByText(/unavailable in this window/)).toBeVisible();
    expect(screen.queryByRole("button")).toBeNull();
    view.unmount();
    const { api } = setup({ ...idle, status: "unsupported", platform: "unsupported" });
    render(<UpdateSettings />);
    await screen.findByText(/unavailable for this platform/);
    fireEvent.click(check());
    expect(api.check).not.toHaveBeenCalled();
    expect(screen.queryByRole("switch")).toBeNull();
  });

  it("recovers from rejected requests without showing host errors or claiming the old state is current", async () => {
    const { api, publish } = setup(available);
    api.getState.mockRejectedValueOnce(new Error("Host path"));
    api.configure.mockRejectedValueOnce(new Error("Host path"));
    api.check.mockRejectedValueOnce(new Error("Host path"));
    render(<UpdateSettings />);
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await screen.findByText(/newer Preview/);
    fireEvent.click(automatic());
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t save");
    expect(automatic()).not.toBeChecked();
    fireEvent.click(check());
    await screen.findByText(/Couldn’t check/);
    expect(screen.queryByRole("button", { name: "Download in browser" })).toBeNull();
    expect(screen.queryByText(/Host path/)).toBeNull();
    publish({ ...idle, status: "error", error: "Updates are offline." });
    expect(screen.getByRole("alert")).toHaveTextContent("Updates are offline.");
  });
});
