// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import guide from "../../../docs/USING_LOCI.md?raw";
import { CELLPOSE_ZOO_FAMILY } from "../shared/cellpose-zoo-family";
import type { CellposeStatus } from "../shared/contracts";
import {
  MODEL_LIBRARY_ENTRIES, MODEL_LIBRARY_NATIVE_BASELINES, PUMA_CONVERSION_RECEIPT_SHA256, PUMA_CONVERTED_WEIGHTS_SHA256,
} from "../shared/model-library";
import { CELLPOSE_RUNTIME_VERSION } from "../shared/model-registry";
import { NUCLEI_MODEL_INSTALL } from "../shared/nuclei-model-install";
import CapabilityOverview from "./CapabilityOverview";
import { modelCheck, profiles, savedWorkers } from "./CapabilityOverview.inventory";
import { notifyComputeTargetsChanged } from "./compute-target-events";
import { parseGuide, resolveGuideTarget } from "./user-guide-model";

afterEach(cleanup);

const row = (name: string) => within(screen.getByText(name).closest("li")!);
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const ready = { platform_supported: true, ready: true, model_ready: true, runtime_ready: true };
const livecell = { ...ready, model_id: "livecell-phase-contrast" };
const worker = { id: "a".repeat(32), revision: 2, runtime_ready: true, readiness_checked_at: "2026-01-10T14:50:09.902123+00:00" };
const uncheckedWorker = { id: "b".repeat(32), revision: 1, runtime_ready: false, readiness_checked_at: null };
const cellpose = (profileId: CellposeStatus["profileId"]): CellposeStatus => {
  const model = CELLPOSE_ZOO_FAMILY[profileId];
  return {
    profileId, code: "ready", ready: true, summary: "Never render bridge text",
    package: { exact: true, requiredVersion: CELLPOSE_RUNTIME_VERSION, installedVersion: CELLPOSE_RUNTIME_VERSION },
    model: { artifactId: model.checkpoint, expectedSha256: model.sha256, expectedSizeBytes: model.bytes,
      present: true, verified: true },
    devices: { cpu: true, mps: null, cuda: null },
  };
};

describe("Capabilities", () => {
  it("lists the real catalog and routes without inspecting a study, connecting or installing on open", () => {
    const api = {
      openImages: vi.fn(), openVolumeImage: vi.fn(), inspectVendor: vi.fn(), convertVendor: vi.fn(),
      execute: vi.fn(), computeTargets: vi.fn(), nativeZooStatus: vi.fn(),
      getSnapshot: vi.fn(), setupNativeZoo: vi.fn(), installNucleiModel: vi.fn(), dynacellStatus: vi.fn(),
    };
    const getCellposeStatus = vi.fn(), onOpenModel = vi.fn(), onOpenCompute = vi.fn(), onOpenGuide = vi.fn();
    render(<CapabilityOverview {...{ api, getCellposeStatus, onOpenModel, onOpenCompute, onOpenGuide }} />);
    for (const method of MODEL_LIBRARY_NATIVE_BASELINES) expect(row("Segment & measure").getByText(/watershed/i)).toHaveTextContent(method.name);
    for (const profile of MODEL_LIBRARY_ENTRIES) {
      const item = row(profile.title);
      expect(item.getByText(profile.workbenchRoute.inspectorLocation)).toBeVisible();
      if (profile.filterGroup === "external") expect(item.getByText("External result")).toBeVisible();
    }
    expect(row("Large microscopy & pathology").getByText("Included")).toBeVisible();
    expect(row("Convert image format").getByText("External runtime")).toBeVisible();
    expect(row("LIVECell for phase contrast").getByText("Not checked")).toBeVisible();
    expect(row("MindGrab").getByText("Disabled")).toBeVisible();
    expect(onOpenModel).not.toHaveBeenCalled();
    click("Open Cellpose-SAM original in Model Zoo");
    expect(onOpenModel).toHaveBeenCalledWith("cellpose-sam");
    click("Open Compute");
    expect(onOpenCompute).toHaveBeenCalledOnce();
    for (const call of [getCellposeStatus, ...Object.values(api)]) expect(call).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: /install|download|remove/i })).not.toBeInTheDocument();
  });

  it("resolves every fallback guide link in the bundled manual", () => {
    const onOpenGuide = vi.fn();
    render(<CapabilityOverview onOpenGuide={onOpenGuide} />);
    const buttons = screen.getAllByRole("button", { name: /guide/i });
    expect(buttons).toHaveLength(7);
    buttons.forEach(button => fireEvent.click(button));
    const { sections } = parseGuide(guide);
    expect(onOpenGuide).toHaveBeenCalledTimes(buttons.length);
    for (const [id] of onOpenGuide.mock.calls) expect(resolveGuideTarget(sections, id), id).not.toBeNull();
  });

  it("shows the selected profile's setup or external import instructions when direct navigation is unavailable", () => {
    const nativeZooStatus = vi.fn();
    render(<CapabilityOverview api={{ nativeZooStatus }} />);
    const profile = MODEL_LIBRARY_ENTRIES.find(entry => entry.id === "livecell-phase-contrast")!;
    const external = MODEL_LIBRARY_ENTRIES.find(entry => entry.id === "n2v2-sem")!;
    const button = screen.getByRole("button", { name: `Setup for ${profile.title}` });
    fireEvent.click(button);
    expect(button).toHaveAttribute("aria-expanded", "true");
    expect(row(profile.title).getByText(profile.lociPathway)).toBeVisible();
    expect(row(profile.title).getByText(profile.artifact.runtimeRequirement)).toBeVisible();
    click(`Import steps for ${external.title}`);
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(row(external.title).getByText(external.lociPathway)).toBeVisible();
    expect(nativeZooStatus).not.toHaveBeenCalled();
  });

  it("distinguishes damaged, missing, unsupported and unverified files without surfacing private errors", async () => {
    const api = {
      instansegStatus: vi.fn().mockResolvedValue({ ...ready, ready: false, model_ready: false, model_present: true }),
      dynacellStatus: vi.fn().mockResolvedValue("missing"),
      plantsegSupported: false, plantsegStatus: vi.fn(),
      mindGrabRuntimeStatus: vi.fn().mockRejectedValue(new Error("Create or open a study first.")),
      spotiflowStatus: vi.fn().mockRejectedValue(new Error("/private/example/location")),
      nativeZooStatus: vi.fn().mockResolvedValueOnce({ ...livecell, ready: false, model_ready: false })
        .mockResolvedValueOnce(livecell), // A valid LIVECell answer cannot qualify the embryo model.
      stardist2dStatus: vi.fn().mockResolvedValue({ ...ready, ready: false, runtime_ready: false }),
      tapenadeStatus: vi.fn().mockResolvedValue(ready),
    };
    render(<CapabilityOverview api={api} />);
    expect(row("PlantSeg for Arabidopsis ovules").getByText("Incompatible")).toBeVisible();
    click("Check local models");
    await screen.findByRole("button", { name: "Check local models" });
    expect(api.plantsegStatus).not.toHaveBeenCalled();
    expect(api.nativeZooStatus.mock.calls).toEqual([["livecell"], ["embryo"]]);
    expect(row("LIVECell for phase contrast").getByText("Weights needed")).toBeVisible();
    expect(row("InstanSeg for fluorescence").getByText("Repair needed")).toBeVisible();
    expect(row("Mouse Embryo Live 3D boundaries").getByText("Check failed")).toBeVisible();
    expect(row("MindGrab").getByText("Open a study")).toBeVisible();
    expect(row("DynaCell iPSC nuclear virtual stain").getByText("Missing weights")).toBeVisible();
    expect(row("Spotiflow for live-cell fluorescence").getByText("Check failed")).toBeVisible();
    expect(row("StarDist Versatile Fluorescence Nuclei").getByText("Runtime needed")).toBeVisible();
    expect(row("Tapenade StarDist 3D").getByText("Installed here")).toBeVisible();
    expect(screen.queryByText(/private\/example/)).not.toBeInTheDocument();
  });

  it("checks each µSAM file on request and refuses status from a different size", async () => {
    const onOpenModel = vi.fn();
    const microsamStatus = vi.fn().mockResolvedValue({ ...ready, model_id: "micro-sam-vit-t-lm" });
    render(<CapabilityOverview onOpenModel={onOpenModel} api={{ microsamStatus }} />);
    expect(microsamStatus).not.toHaveBeenCalled();
    click("Check local models");
    await screen.findByText("Installed here");
    await screen.findByRole("button", {name:"Check local models"});
    expect(microsamStatus.mock.calls).toEqual([
      ["micro-sam-vit-t-lm"], [], ["micro-sam-vit-l-lm"],
      ["micro-sam-vit-t-em-organelles"], ["micro-sam-vit-b-em-organelles"], ["micro-sam-vit-l-em-organelles"],
    ]);
    expect(row("µSAM EM organelles · Tiny (ViT-T)").getByText("Check failed")).toBeVisible();
    expect(row("µSAM Tiny (ViT-T)").getByText("Installed here")).toBeVisible();
    expect(row("µSAM Large (ViT-L)").getByText("Check failed")).toBeVisible();
  });

  it("matches separate Cellpose pins and filters the visible results by status", async () => {
    const getCellposeStatus = vi.fn().mockResolvedValue(cellpose("cellpose-sam-v2"));
    render(<CapabilityOverview getCellposeStatus={getCellposeStatus} />);
    click("Check local models");
    await screen.findByText("Installed here");
    expect(row("Cellpose-SAM original").getByText("Check failed")).toBeVisible();
    expect(getCellposeStatus.mock.calls).toEqual([["cellpose-sam-v2"], ["cellpose-sam"]]);
    expect(screen.queryByText(/Never render/)).not.toBeInTheDocument();
    const filter = screen.getByRole("searchbox", { name: "Filter models" });
    fireEvent.change(filter, { target: { value: "installed CELLPOSE" } });
    expect(screen.getByText("Cellpose-SAM v2")).toBeVisible();
    expect(screen.queryByText("Cellpose-SAM original")).not.toBeInTheDocument();
    fireEvent.change(filter, { target: { value: "unknown model" } });
    expect(screen.getByText(/No matching models/)).toBeVisible();
    fireEvent.keyDown(filter, { key: "Escape" });
    expect(filter).toHaveValue("");
    expect(screen.getByText("Cellpose-SAM original")).toBeVisible();
  });

  it("limits study reads to package and tissue metadata, requiring an exact compatible ONNX package", async () => {
    const tissue = { profiles: [{
      profile: { schema: "loci.tissue-model-profile/v1", id: "puma-tissue-cpu", contract_sha256: "a".repeat(64),
        model: { sha256: PUMA_CONVERTED_WEIGHTS_SHA256, conversion_receipt_sha256: PUMA_CONVERSION_RECEIPT_SHA256 } },
      store: { schema: "loci.puma-store-status/v1", profile_id: "puma-tissue-cpu", profile_contract_sha256: "a".repeat(64),
        weights_sha256: PUMA_CONVERTED_WEIGHTS_SHA256, conversion_receipt_sha256: PUMA_CONVERSION_RECEIPT_SHA256,
        state: "provisioned-unverified", files_verified: false, provisioned: true },
      runtime: { status: "metadata-matches-unverified" },
    }] };
    const record = { model_id: "1", package: { package_sha256: NUCLEI_MODEL_INSTALL.packageSha256 },
      reference_qualification: { compatible: true }, availability: { state: "ready" } };
    const execute = vi.fn(async (op: string) => op === "model_list" ? { models: [record] } : tissue);
    render(<CapabilityOverview api={{ execute }} />);
    click("Check local models");
    await screen.findByText("Files present");
    expect(execute.mock.calls).toEqual([["model_list", {}], ["tissue_model_profiles", {}]]);
    expect(row("BioImage.IO 2D Nuclei Boundary ONNX").getByText("Installed here")).toBeVisible();
    expect(row("PUMA tissue nnU-Net (fold 4)").queryByText("Installed here")).toBeNull();
    record.reference_qualification.compatible = false;
    click("Check local models");
    await screen.findByText("Check failed");
    expect(screen.queryByText("Installed here")).toBeNull();
    record.availability.state = "reimport-required";
    click("Check local models");
    await screen.findByText("Repair needed");
    expect(screen.queryByText("Installed here")).toBeNull();
  });

  it("provides a check for every local catalog profile when the desktop services are available", () => {
    const api = { specialistStatus: vi.fn(), nativeZooStatus: vi.fn(), mindGrabRuntimeStatus: vi.fn(), dynacellStatus: vi.fn(),
      execute: vi.fn(), microsamStatus: vi.fn(), instansegStatus: vi.fn(), plantsegStatus: vi.fn(),
      stardist2dStatus: vi.fn(), tapenadeStatus: vi.fn(), carePlanariaStatus: vi.fn(), spotiflowStatus: vi.fn(),
      organoidPositionsStatus: vi.fn() };
    for (const profile of profiles) {
      const check = modelCheck(profile, api, vi.fn());
      expect(typeof check, profile.id).toBe(profile.entry.filterGroup === "local" ? "function" : "object");
    }
  });

  it.each(["stop", "study change", "unmount"])("ignores a late reply and stops scheduling after %s", async action => {
    let finish!: (status: typeof livecell) => void;
    const nativeZooStatus = vi.fn(() => new Promise<typeof livecell>(resolve => { finish = resolve; }));
    const listeners = new Set<() => void>();
    const view = render(<CapabilityOverview api={{ nativeZooStatus }} onStudyChanged={listener => {
      listeners.add(listener); return () => listeners.delete(listener);
    }} />);
    click("Check local models");
    expect(nativeZooStatus).toHaveBeenCalledOnce();
    if (action === "stop") click("Stop checking");
    if (action === "study change") act(() => listeners.forEach(listener => listener()));
    if (action === "unmount") view.unmount();
    await act(async () => finish(livecell));
    expect(nativeZooStatus).toHaveBeenCalledOnce();
    expect(screen.queryByText("Installed here")).toBeNull();
    view.unmount();
    expect(listeners.size).toBe(0);
  });

  it("reads only saved worker checks by request and clears stale evidence without a new read", async () => {
    const computeTargets = vi.fn().mockResolvedValue({
      targets: [{ ...worker, alias: "private-host" }, uncheckedWorker],
      study_profiles: [worker], study_binding: "private-study",
    });
    render(<CapabilityOverview api={{ computeTargets }} />);
    expect(computeTargets).not.toHaveBeenCalled();
    expect(screen.getByText(/First use creates/)).toBeVisible();
    click("Read saved checks");
    await screen.findByText("Ready remotely");
    expect(screen.getByText(/1 of 2 saved targets/)).toBeVisible();
    expect(screen.queryByText(/private-host|private-study/)).toBeNull();
    act(() => notifyComputeTargetsChanged());
    expect(screen.queryByText("Ready remotely")).toBeNull();
    expect(computeTargets.mock.calls).toEqual([["list", {}]]);
  });

  it("does not infer readiness from studies, connections, invalid times or absent results", () => {
    expect(savedWorkers({ targets: [], study_profiles: [worker] }).label).toBe("No saved targets");
    expect(savedWorkers({ targets: [{ ...uncheckedWorker, tested_at: "2026" }] }).label)
      .toBe("Needs a check");
    for (const result of [null, {}, { targets: [worker, worker] }, { targets: [null] }, { targets: [{ runtime_ready: true }] },
      { targets: [{ ...worker, readiness_checked_at: "never" }] }, { targets: [{ ...worker, readiness_checked_at: "2025-02-30T00:00:00Z" }] },
      { targets: [{ ...worker, readiness_checked_at: "2999-01-01T00:00:00Z" }] }])
      expect(savedWorkers(result).label).toBe("Check failed");
  });
});
