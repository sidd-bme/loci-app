import { expect, it, vi } from "vitest";
import type { ResearchDesktopApi } from "../../shared/research-contracts";
import type { LociDesktopApi } from "../../shared/contracts";
import { MODEL_LIBRARY_ENTRIES, type ModelLibrarySelectionId } from "../../shared/model-library";
import { SPOTIFLOW_3D, type Spotiflow3DId } from "../../shared/spotiflow3d";
import { spotiflowIdentity } from "../../shared/spotiflow";
import { MICROSAM_VARIANTS } from "../../shared/microsam";
import { STARDIST2D_MODELS, starDist2DIdentity } from "../../shared/stardist2d";
import { findReadyPackage, importedPackageId } from "./study-package";
import { inspectInstall, provision, zooInstaller, type ZooInstaller } from "./provision";

function fixture(runtimeReady = false, modelReady = false) {
  const status = vi.fn(async () => ({
    runtime_ready: runtimeReady, model_ready: modelReady, ready: runtimeReady && modelReady,
  }));
  const plan = vi.fn(async () => ({
    platform_supported: true, available_bytes: 300, required_free_bytes: 280, download_bytes: 180,
  }));
  const runtime = { plan, install: vi.fn(async () => { runtimeReady = true; }), cancel: vi.fn() };
  const model = { install: vi.fn(async () => { modelReady = true; }), cancel: vi.fn() };
  return { status, runtime, model } satisfies ZooInstaller;
}

it("uses explicit native installers for every local family except the dedicated study-bound package", () => {
  const stub = vi.fn();
  const api = new Proxy({}, { get: () => stub }) as ResearchDesktopApi;
  const native = api as unknown as LociDesktopApi;
  for (const item of MODEL_LIBRARY_ENTRIES) {
    const managed = item.filterGroup === "local" && !item.catalogInstall;
    expect(!!zooInstaller(item.id, api, native), item.id).toBe(managed);
    if (managed) expect(item.artifact.sizeBytes, item.id).toBeGreaterThan(0);
  }
  for (const id of ["micro-sam-vit-t-lm", "micro-sam-vit-l-lm", "cellpose-sam", "stardist-2d-paper-dsb2018"] as const)
    expect(zooInstaller(id, api, native)?.model).toBeTruthy();
  expect(zooInstaller("unknown" as ModelLibrarySelectionId, api, native)).toBeNull();
  expect(stub).not.toHaveBeenCalled();
});

it.each(["t", "b", "l"] as const)("installs only EM ViT-%s and rejects same-size light microscopy readiness", async letter => {
  const id = `micro-sam-vit-${letter}-em-organelles` as const;
  const bytes = MICROSAM_VARIANTS[id].sizeBytes;
  let ready = false;
  const status = () => ({ model_id: id as string, ready, model_ready: ready, runtime_ready: true });
  const api = {
    microsamStatus: vi.fn(async () => status()), cancelMicrosamDownload: vi.fn(),
    setupMicrosam: vi.fn(async () => { ready = true; return status(); }),
  };
  const installer = zooInstaller(id, api as unknown as ResearchDesktopApi, undefined)!;
  const plan = await inspectInstall(installer, bytes);
  expect(plan).toEqual({ state: "available", bytes, weights: true });
  expect(api.setupMicrosam).not.toHaveBeenCalled();
  await provision(installer, bytes, plan, new AbortController().signal, () => () => {});
  expect(api.setupMicrosam).toHaveBeenCalledExactlyOnceWith("download", id);
  for (const args of api.microsamStatus.mock.calls) expect(args).toEqual([id]);
  api.microsamStatus.mockResolvedValueOnce({ ...status(), model_id: `micro-sam-vit-${letter}-lm` });
  await expect(inspectInstall(installer, bytes)).rejects.toThrow(/Invalid µSAM/);
});

it("only downloads the requested 3D archive after explicit provision and verifies it again", async () => {
  for (const id of Object.keys(SPOTIFLOW_3D) as Spotiflow3DId[]) {
    const { sha256, sizeBytes } = SPOTIFLOW_3D[id];
    let ready = false;
    const status = () => ({ model_id: id, sha256, size_bytes: sizeBytes, ready, model_ready: ready,
      platform_supported: true, runtime_ready: true });
    const api = { spotiflow3DStatus: vi.fn(async () => status()), cancelSpotiflow3DDownload: vi.fn(),
      installSpotiflow3D: vi.fn(async () => { ready = true; return status(); }) };
    const installer = zooInstaller(id, api as unknown as ResearchDesktopApi)!;
    const plan = await inspectInstall(installer, sizeBytes);
    expect(plan).toEqual({ state: "available", weights: true, bytes: sizeBytes });
    expect(api.installSpotiflow3D).not.toHaveBeenCalled();
    await provision(installer, sizeBytes, plan, new AbortController().signal, () => () => {});
    expect(api.installSpotiflow3D).toHaveBeenCalledExactlyOnceWith(id);
    expect((await inspectInstall(installer, sizeBytes)).state).toBe("ready");
    for (const args of api.spotiflow3DStatus.mock.calls) expect(args).toEqual([id]);
  }
});

it("installs only the selected Spotiflow release and rejects another checkpoint's readiness", async () => {
  const id = "spotiflow-hybiss", identity = spotiflowIdentity(id);
  let ready = false;
  const status = () => ({ ...identity, ready, model_ready: ready, platform_supported: true, runtime_ready: true });
  const api = {
    spotiflowStatus: vi.fn(async () => status()), cancelSpotiflowInstall: vi.fn(),
    installSpotiflowModel: vi.fn(async () => { ready = true; return status(); }),
  };
  const installer = zooInstaller(id, api as unknown as ResearchDesktopApi, undefined)!;
  const plan = await inspectInstall(installer, identity.archive_bytes);
  expect(plan).toEqual({ state: "available", bytes: identity.archive_bytes, weights: true });
  expect(api.installSpotiflowModel).not.toHaveBeenCalled();
  await provision(installer, identity.archive_bytes, plan, new AbortController().signal, () => () => {});
  expect(api.installSpotiflowModel).toHaveBeenCalledExactlyOnceWith(id);
  for (const args of api.spotiflowStatus.mock.calls) expect(args).toEqual([id]);
  api.spotiflowStatus.mockResolvedValueOnce({ ...status(), ...spotiflowIdentity("spotiflow-general") });
  await expect(inspectInstall(installer, identity.archive_bytes)).rejects.toThrow(/Invalid Spotiflow/);
});

it("queries the dedicated computer-wide tissue status without entering a study", async () => {
  const execute = vi.fn();
  const tissueModelProfiles = vi.fn().mockRejectedValue(new Error("No runtime"));
  const api = { execute, tissueModelProfiles, downloadOriginalTissueModel: vi.fn(), cancelTissueModelImport: vi.fn() };
  const installer = zooInstaller("puma-tissue-cpu", api as unknown as ResearchDesktopApi, undefined);
  await expect(installer!.status()).rejects.toThrow("No runtime");
  expect(tissueModelProfiles).toHaveBeenCalledWith();
  expect(execute).not.toHaveBeenCalled();
  expect(api.downloadOriginalTissueModel).not.toHaveBeenCalled();
});

it("checks before download, between stages and before announcing success", async () => {
  const f = fixture();
  const plan = await inspectInstall(f, 20);
  expect(plan).toMatchObject({ state: "available", weights: true, bytes: 200 });
  expect(f.runtime.install).not.toHaveBeenCalled();
  const order: string[] = [];
  await provision(f, 20, plan, new AbortController().signal, part => {
    order.push(part);
    return () => { order.push("end"); };
  });
  expect(order).toEqual(["runtime", "end", "model", "end"]);
  expect(f.status).toHaveBeenCalledTimes(4);
  await provision(f, 20, plan, new AbortController().signal, vi.fn());
  expect(f.runtime.install).toHaveBeenCalledTimes(1);
  expect(f.model.install).toHaveBeenCalledTimes(1);
});

it("only downloads missing items, and never silently adds a new runtime", async () => {
  const f = fixture(false, true);
  const runtimeOnly = await inspectInstall(f, 20);
  expect(runtimeOnly).toMatchObject({ weights: false, bytes: 180 });
  await provision(f, 20, runtimeOnly, new AbortController().signal, vi.fn());
  expect(f.model.install).not.toHaveBeenCalled();
  const approved = await inspectInstall(fixture(true), 20);
  const drift = fixture();
  await expect(provision(drift, 20, approved, new AbortController().signal, vi.fn())).rejects.toThrow(/changed/);
  await expect(provision(drift, 20, runtimeOnly, new AbortController().signal, vi.fn())).rejects.toThrow(/changed/);
  expect(drift.runtime.install).not.toHaveBeenCalled();
  expect(drift.model.install).not.toHaveBeenCalled();
});

it("blocks a stale storage estimate and inconsistent readiness", async () => {
  const f = fixture();
  const approved = await inspectInstall(f, 20);
  const quote = await f.runtime.plan();
  f.runtime.plan.mockResolvedValue({ ...quote, available_bytes: 299 });
  expect(await inspectInstall(f, 20)).toMatchObject({ state: "space" });
  await expect(provision(f, 20, approved, new AbortController().signal, vi.fn())).rejects.toThrow();
  expect(f.runtime.install).not.toHaveBeenCalled();
  f.runtime.plan.mockResolvedValue({ ...quote, available_bytes: NaN });
  await expect(inspectInstall(f, 20)).rejects.toThrow();
  f.status.mockResolvedValue({ model_ready: false, runtime_ready: false, ready: true });
  await expect(inspectInstall(f, 20)).rejects.toThrow();
});

it("stops before acquiring weights when cancelled or the runtime fails verification", async () => {
  const f = fixture();
  const approved = await inspectInstall(f, 20);
  const signal = new AbortController();
  f.runtime.install.mockImplementationOnce(async () => { signal.abort(); });
  await provision(f, 20, approved, signal.signal, vi.fn());
  f.runtime.install.mockImplementationOnce(async () => undefined);
  await expect(provision(f, 20, approved, new AbortController().signal, vi.fn())).rejects.toThrow(/runtime/);
  expect(f.model.install).not.toHaveBeenCalled();
});

it("rejects an incorrect checkpoint and uses the exact selected install method", async () => {
  const id = "stardist-2d-paper-dsb2018";
  const status = { ...starDist2DIdentity(id), platform_supported: true, model_ready: false, runtime_ready: true, ready: false };
  const install = vi.fn();
  const api = {
    stardist2dStatus: vi.fn().mockResolvedValueOnce({ ...status, archive_sha256: "a".repeat(64) }).mockResolvedValue(status),
    installStarDist2DModel: install, cancelStarDistInstall: vi.fn(),
  };
  const adapter = zooInstaller(id, api as unknown as ResearchDesktopApi)!;
  const bytes = STARDIST2D_MODELS[id].sizeBytes;
  await expect(inspectInstall(adapter, bytes)).rejects.toThrow(/Invalid StarDist/);
  const approved = await inspectInstall(adapter, bytes);
  await expect(provision(adapter, bytes, approved, new AbortController().signal, vi.fn())).rejects.toThrow(/finish setup/);
  expect(install).toHaveBeenCalledWith(id);
});

it("requires an available, compatible study copy of the exact package", () => {
  const hash = "a".repeat(64);
  const match = {
    model_id: "m", package: { package_sha256: hash }, availability: { state: "ready" },
    reference_qualification: { compatible: true, package: { package_sha256: hash }, runtime: { package_sha256: hash } },
  };
  const candidates = [
    { ...match, availability: { state: "missing" } },
    { ...match, reference_qualification: { compatible: false } },
    { ...match, reference_qualification: { compatible: true } },
    { ...match, reference_qualification: { ...match.reference_qualification, runtime: { package_sha256: "b".repeat(64) } } },
  ];
  expect(findReadyPackage(candidates, hash)).toBeNull();
  expect(findReadyPackage([match], "b".repeat(64))).toBeNull();
  expect(findReadyPackage([match], hash)).toEqual("m");
  const receipt = { ...match, model_id: "c".repeat(32) };
  expect(importedPackageId(receipt, [receipt])).toEqual(receipt.model_id);
  expect(importedPackageId(null, [receipt])).toBeNull();
  expect(importedPackageId(receipt, [{ ...receipt, model_id: "d".repeat(32) }])).toBeNull();
  expect(importedPackageId(receipt, candidates)).toBeNull();
  expect(importedPackageId({ ...receipt, reference_qualification: {} }, [receipt])).toBeNull();
});
