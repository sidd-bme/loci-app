import React, { useState } from "react";
import { MINDGRAB_ARCHIVE, mindGrabUnavailable, type MindGrabReceipt } from "../shared/mindgrab";
import type { ResearchSource } from "../shared/research-contracts";

export function MindGrabPanel({ source, supported, busy, onRun, onOpen }: {
  source: ResearchSource;
  supported: boolean;
  busy: boolean;
  onRun: () => Promise<MindGrabReceipt | null>;
  onOpen: () => void;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const [receipt, setReceipt] = useState<MindGrabReceipt | null>(null);
  const unavailable = supported ? mindGrabUnavailable(source) : "This runtime requires an Apple silicon Mac.";
  return <section className="research-panel" aria-label="MindGrab brain extraction" data-testid="mindgrab-panel">
    <h3>Extract the brain</h3>
    <p>MindGrab estimates a brain mask from an uncropped structural head MRI. Review the prediction alongside the original volume.</p>
    {unavailable ? <p role="status">{unavailable}</p> : <>
      <p>Select <code>{MINDGRAB_ARCHIVE.name}</code> from the official release, then name a new export folder. Loci checks the archive before running on two CPU threads. Requires macOS 13.2 or later on Apple silicon.</p>
      <label><input type="checkbox" checked={confirmed} disabled={busy}
        onChange={event => setConfirmed(event.target.checked)} />
        I confirm that {source.name} is an uncropped structural head MRI.</label>
      <button type="button" data-testid="mindgrab-extract" disabled={busy || !confirmed}
        onClick={async () => { setReceipt(null); const next = await onRun(); if (next) setReceipt(next); }}>
        Choose runtime and extract brain…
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
