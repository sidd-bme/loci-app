import { useZooSetupChange } from "./model-zoo/setup-change";
import {VolumeModelPreview, type VolumePreviewJobs} from "./VolumeModelPreview";
import React, { useEffect, useId, useRef, useState } from "react";
import { mindGrabArchive, mindGrabUnavailable, type MindGrabReceipt, type MindGrabSelection } from "../shared/mindgrab";
import type { ResearchDesktopApi, ResearchSource } from "../shared/research-contracts";

export function MindGrabPanel({ previewJobs, projectId, source, supported, busy, setup, onRun, onOpen }: {
  previewJobs?: VolumePreviewJobs;
  projectId?:string;
  source: ResearchSource;
  supported: boolean;
  busy: boolean;
  setup?: Pick<ResearchDesktopApi, "mindGrabRuntimeStatus" | "installMindGrabRuntime" | "cancelMindGrabDownload">;
  onRun: (request: MindGrabSelection) => Promise<MindGrabReceipt | null>;
  onOpen: () => void;
}) {
  const inputDescriptionId = useId();
  const [receipt, setReceipt] = useState<MindGrabReceipt | null>(null);
  const [runtime, setRuntime] = useState<"ready" | "missing" | "damaged" | "installing">("missing");
  const [setupMessage, setSetupMessage] = useState("");
  const setupEpoch = useRef(0);
  const archive = mindGrabArchive(window.loci?.platform);
  const unavailable = supported ? mindGrabUnavailable(source) : "MindGrab requires Windows x64 or an Apple silicon Mac.";
  const readStatus = setup?.mindGrabRuntimeStatus;
  const [check, setCheck] = useState(0);
  useZooSetupChange("mindgrab", runtime === "installing", () => setCheck(n => n + 1));
  useEffect(() => {
    if (unavailable || !readStatus) return;
    const epoch = ++setupEpoch.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function refresh() {
      try {
        const next = await readStatus!();
        if (epoch !== setupEpoch.current) return;
        setRuntime(next);
        if (next === "installing") timer = setTimeout(refresh, 1000);
      } catch {
        if (epoch === setupEpoch.current) setSetupMessage("Could not check the installed MindGrab runtime.");
      }
    }
    void refresh();
    return () => { ++setupEpoch.current; clearTimeout(timer); };
  }, [unavailable, readStatus, check]);
  async function install() {
    if (!setup?.installMindGrabRuntime) return;
    const epoch = ++setupEpoch.current;
    setSetupMessage(""); setRuntime("installing");
    try {
      await setup.installMindGrabRuntime();
      if (epoch === setupEpoch.current) setRuntime("ready");
    } catch (error) {
      if (epoch !== setupEpoch.current) return;
      setRuntime("missing");
      setSetupMessage(error instanceof Error ? error.message : "Could not install the MindGrab runtime.");
    }
  }
  const locked = busy || runtime === "installing";
  const request: MindGrabSelection | null = projectId ? {
    project_id: projectId,
    source_id: source.id,
    source_sha256: source.sha256,
    confirmed_structural_head_mri: true,
  } : null;
  return <section className="research-panel" aria-label="MindGrab brain extraction" data-testid="mindgrab-panel">
    <h3>Extract the brain</h3>
    <p>MindGrab estimates a brain mask from an uncropped structural head MRI. Review the prediction alongside the original volume.</p>
    {unavailable ? <p role="status">{unavailable}</p> : <>
      {runtime === "ready" ? <p role="status">BrainChop Core 1.1.3 installed.</p> : <>
        <p>BrainChop Core 1.1.3 runs on the CPU. You can also select {archive.name} when you preview or extract.</p>
        {setup?.installMindGrabRuntime && (runtime === "installing" ? <div className="research-actions">
          <span role="status">Downloading and verifying BrainChop…</span>
          <button type="button" onClick={() => void setup.cancelMindGrabDownload?.().catch(() => setSetupMessage("Could not cancel the transfer."))}>Cancel download</button>
        </div> : <button type="button" disabled={busy} onClick={() => void install()}>Download BrainChop ({(archive.bytes / 1_000_000).toFixed(1)} MB)</button>)}
      </>}
      {setupMessage && <p role="status">{setupMessage}</p>}
      <p id={inputDescriptionId}>Use {source.name} only if it is an uncropped structural head MRI.</p>
      {previewJobs && request && <VolumeModelPreview model="mindgrab" jobs={previewJobs} descriptionId={inputDescriptionId}
        disabled={locked} request={request}/>}
      <button type="button" data-testid="mindgrab-extract" aria-describedby={inputDescriptionId} disabled={locked || !request}
        onClick={async () => {
          if (locked || !request) return;
          setReceipt(null);
          const next = await onRun(request);
          if (next) setReceipt(next);
        }}>
        {runtime === "ready" ? "Extract brain…" : "Choose runtime and extract brain…"}
      </button>
    </>}
    {receipt && <div role="status" data-testid="mindgrab-receipt">
      {receipt.brain_voxels === 0 ? <p>MindGrab predicted no foreground. The saved mask is empty (0 voxels, 0 mm³).</p> :
        <p>Saved a mask with {receipt.brain_voxels.toLocaleString()} voxels ({receipt.volume_mm3.toLocaleString(undefined, { maximumFractionDigits: 2 })} mm³).</p>}
      <p>Open <code>brain-mask.nii.gz</code> or <code>brain-stripped.nii.gz</code> from the export folder to inspect it on the source grid. The folder also contains <code>provenance.json</code>.</p>
      <button type="button" disabled={busy} onClick={onOpen}>Open exported NIfTI files…</button>
    </div>}
  </section>;
}
