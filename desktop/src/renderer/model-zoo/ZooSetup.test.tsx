// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { useState } from "react";
import type { ResearchDesktopApi } from "../../shared/research-contracts";
import { STARDIST2D_DEFAULT_ID, STARDIST2D_MODELS, starDist2DIdentity } from "../../shared/stardist2d";
import ModelLibraryDialog from "../ModelLibraryDialog";
import { useZooTransfer, ZooActivity } from "./ZooSetup";

afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const id = "stardist-2d-paper-dsb2018";
const status = (ready = false) => ({ ...starDist2DIdentity(id), platform_supported: true, ready,
  runtime_ready: true, model_ready: ready, runtime_shared: true });
function Host({ api, launch = vi.fn(), renderWorkbench = () => {} }: {
  api: unknown; launch?: () => void; renderWorkbench?: () => void;
}) {
  renderWorkbench();
  const [visible, setVisible] = useState(true);
  const transfer = useZooTransfer();
  return visible
    ? <ModelLibraryDialog api={api as ResearchDesktopApi} transfer={transfer} initialModelId={id}
        initialView="details" reducedMotion onClose={() => setVisible(false)} onSelectWorkbenchRoute={launch} />
    : <ZooActivity control={transfer} onOpen={selection => {
        expect(selection).toBe(id);
        setVisible(true);
      }} />;
}
function button(name: string) { return screen.getByRole("button", { name }); }

it("keeps an approved transfer alive across closing the Zoo and never auto-runs", async () => {
  const pending = deferred<void>();
  let ready = false;
  const api = {
    stardist2dStatus: vi.fn(async () => status(ready)),
    installStarDist2DModel: vi.fn(async () => { await pending.promise; ready = true; }),
    cancelStarDistInstall: vi.fn(),
  };
  const launch = vi.fn();
  render(<Host api={api} launch={launch} />);
  const action = await screen.findByRole("button", { name: "Download model" });
  expect(api.installStarDist2DModel).not.toHaveBeenCalled();
  expect(screen.getByText("5.2 MB download")).toBeVisible();
  fireEvent.click(action);
  await waitFor(() => expect(api.installStarDist2DModel).toHaveBeenCalledExactlyOnceWith(id));
  fireEvent.click(button("Close Model Zoo"));
  expect(api.cancelStarDistInstall).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /Show .*DSB 2018 in Model Zoo/ }));
  expect(screen.getByRole("progressbar")).toBeVisible();
  await act(async () => pending.resolve());
  await screen.findByText("Installed on this computer");
  expect(launch).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Download model" })).toBeNull();
  fireEvent.click(button("Run on this plane"));
  expect(launch).toHaveBeenCalledWith(expect.any(String), id);
});

it("ignores an obsolete variant check and never labels a different archive installed", async () => {
  const old = deferred<ReturnType<typeof status>>();
  const api = {
    stardist2dStatus: vi.fn((requested: string) => requested === id ? old.promise :
      Promise.resolve({ ...status(), ...starDist2DIdentity(STARDIST2D_DEFAULT_ID) })),
    installStarDist2DModel: vi.fn(), cancelStarDistInstall: vi.fn(),
  };
  render(<Host api={api} />);
  fireEvent.change(screen.getByRole("combobox", { name: "StarDist checkpoint" }), {
    target: { value: STARDIST2D_DEFAULT_ID },
  });
  await screen.findByText("5.3 MB download");
  await act(async () => old.resolve(status(true)));
  expect(screen.queryByText("Installed on this computer")).toBeNull();
  expect(button("Download model")).toBeEnabled();
  expect(api.installStarDist2DModel).not.toHaveBeenCalled();
});

it("shows the current transfer fraction and keeps the slot until cancellation settles", async () => {
  const pending = deferred<void>();
  const api = {
    stardist2dStatus: vi.fn(async () => status()),
    installStarDist2DModel: vi.fn(() => pending.promise), cancelStarDistInstall: vi.fn(async () => true),
    stardistInstallProgress: vi.fn(async () => ({ state: "running", phase: "download",
      completed_bytes: STARDIST2D_MODELS[id].sizeBytes / 2, total_bytes: STARDIST2D_MODELS[id].sizeBytes })),
  };
  const renderWorkbench = vi.fn();
  render(<Host api={api} renderWorkbench={renderWorkbench} />);
  const action = await screen.findByRole("button", { name: "Download model" });
  vi.useFakeTimers();
  await act(async () => { fireEvent.click(action); });
  const renders = renderWorkbench.mock.calls.length;
  await act(async () => vi.advanceTimersByTimeAsync(400));
  expect(renderWorkbench).toHaveBeenCalledTimes(renders);
  expect(screen.getByText("2.6 MB of 5.2 MB (50%)")).toBeVisible();
  fireEvent.click(button("Close Model Zoo"));
  const activity = screen.getByRole("button", { name: /Show .*DSB 2018 in Model Zoo/ });
  expect(activity).toHaveTextContent("50%");
  fireEvent.click(activity);
  expect(screen.getByRole("progressbar")).toHaveAttribute("value", "0.5");
  fireEvent.click(button("Cancel setup"));
  expect(api.cancelStarDistInstall).toHaveBeenCalledOnce();
  expect(button("Cancel setup")).toBeDisabled();
  await act(async () => pending.reject(new Error("cancelled")));
  expect(screen.getByText(/Setup stopped/)).toBeVisible();
  expect(button("Download model")).toBeEnabled();
  expect(screen.queryByRole("alert")).toBeNull();
});

it.each(["ready", "failed", "missing"])("honors the installer outcome %s if a stop is refused", async outcome => {
  const install = deferred<void>(), cancellation = deferred<boolean>();
  let ready = false;
  const api = {
    stardist2dStatus: vi.fn(async () => status(ready)),
    installStarDist2DModel: vi.fn(() => install.promise),
    cancelStarDistInstall: vi.fn(() => cancellation.promise),
  };
  render(<Host api={api} />);
  fireEvent.click(await screen.findByRole("button", { name: "Download model" }));
  await waitFor(() => expect(api.installStarDist2DModel).toHaveBeenCalledOnce());
  fireEvent.click(button("Cancel setup"));
  await act(async () => {
    ready = outcome === "ready";
    if (outcome === "failed") install.reject(new Error("The checkpoint could not be verified."));
    else install.resolve();
  });
  expect(button("Cancel setup")).toBeDisabled();
  await act(async () => cancellation.resolve(false));
  expect(screen.queryByText(/Setup stopped/)).toBeNull();
  if (ready) {
    await screen.findByText("Installed on this computer");
    expect(screen.getByText(/Setup complete/)).toBeVisible();
  } else {
    await screen.findByRole("alert");
    expect(button("Download model")).toBeEnabled();
  }
});

it("refreshes storage after a background install even when the first scan is still running", async () => {
  const pending = deferred<void>();
  const first = deferred<{ freeBytes: number; items: never[]; incomplete: boolean }>();
  const storage = vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue({
    freeBytes: 500_000_000, incomplete: false, items: [{ id, bytes: STARDIST2D_MODELS[id].sizeBytes },
      { id: STARDIST2D_DEFAULT_ID, bytes: STARDIST2D_MODELS[STARDIST2D_DEFAULT_ID].sizeBytes }],
  });
  vi.stubGlobal("lociSetup", { storage, models: async () => [] });
  let ready = false;
  const api = {
    stardist2dStatus: vi.fn(async () => status(ready)),
    installStarDist2DModel: vi.fn(async () => { await pending.promise; ready = true; }),
    cancelStarDistInstall: vi.fn(),
  };
  render(<Host api={api} />);
  fireEvent.click(await screen.findByRole("button", { name: "Download model" }));
  await waitFor(() => expect(api.installStarDist2DModel).toHaveBeenCalledOnce());
  fireEvent.click(button("Model Zoo"));
  fireEvent.click(button("On this computer"));
  expect(storage).toHaveBeenCalledOnce();
  await act(async () => pending.resolve());
  expect(storage).toHaveBeenCalledOnce();
  await act(async () => first.resolve({ freeBytes: 520_000_000, incomplete: false, items: [] }));
  await screen.findByText(/500.0 MB free on this drive/);
  expect(storage).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("button", { name: /StarDist 2D · DSB 2018.*5.2 MB/ })).toBeEnabled();
  expect(screen.getByRole("button", { name: /StarDist 2D · Versatile fluorescence.*5.3 MB/ })).toBeEnabled();
});
