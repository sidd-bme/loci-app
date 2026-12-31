import { useEffect, useState } from "react";
import { PUMA_CONVERSION_RECEIPT_SHA256, PUMA_CONVERTED_WEIGHTS_SHA256 } from "../shared/model-library";
import type { AgentZooModel, ResearchDesktopApi, ResearchSelection, ResearchSource, ResearchTissueRequest } from "../shared/research-contracts";
import { checkedProfile, tissueSourceProblem } from "./TissueModelPanel";
import { useNumericValidity, ValidatedNumberInput } from "./ValidatedNumberInput";

export const PUMA_MODEL = {
  id: "puma-tissue-cpu", sha256: PUMA_CONVERTED_WEIGHTS_SHA256, declaration: "hematoxylin-eosin",
} as const;

// PUMA uses its own policy identity, never a second generic Zoo package.
export type SelectedImageModel = AgentZooModel & { tissue?: Omit<ResearchTissueRequest, "working_bytes"> };

export function pumaSourceIssue(source: ResearchSource, selection: ResearchSelection) {
  const problem = tissueSourceProblem(source, selection);
  if (problem) return problem;
  if (selection.x || selection.y || selection.width !== source.metadata.dimensions?.x ||
      selection.height !== source.metadata.dimensions.y) {
    return "PUMA normalizes the whole image. Select the full plane in Analysis region, then set a smaller PUMA output here.";
  }
  return null;
}

export function AgentPumaGrant({ api, source, selection, busy, onBrowse, onAdd }: {
  api: ResearchDesktopApi; source: ResearchSource; selection: ResearchSelection; busy: boolean;
  onBrowse?: (id: typeof PUMA_MODEL.id) => void; onAdd: (model: SelectedImageModel) => void;
}) {
  const [profile, setProfile] = useState<Awaited<ReturnType<typeof checkedProfile>> | null>();
  const [output, setOutput] = useState(selection);
  const { valid, setValidity } = useNumericValidity();
  useEffect(() => {
    let active = true;
    setProfile(undefined);
    async function check() {
      const entry = await checkedProfile(await api.tissueModelProfiles?.(), PUMA_MODEL.id);
      if (active) setProfile(entry);
    }
    void check().catch(() => { if (active) setProfile(null); });
    return () => { active = false; };
  }, [api.tissueModelProfiles]);
  if (profile === undefined) return <small role="status">Checking PUMA…</small>;
  if (!profile || !profile.store.provisioned || profile.runtime.status !== "metadata-matches-unverified" ||
      profile.profile.model.sha256 !== PUMA_MODEL.sha256 ||
      profile.profile.model.conversion_receipt_sha256 !== PUMA_CONVERSION_RECEIPT_SHA256) {
    return <>
      <p role="status">PUMA needs the fold 4 files and a matching CPU runtime.</p>
      {onBrowse && <button type="button" disabled={busy} onClick={() => onBrowse(PUMA_MODEL.id)}>Set up in Model Zoo</button>}
    </>;
  }
  const problem = tissueSourceProblem(source, output);
  return <>
    <p>The assistant can read the full {selection.width} × {selection.height} px plane. PUMA uses it for normalization and can preview and save predictions only in this output region.</p>
    <div className="research-grid" role="group" aria-label="PUMA output in pixels">
      {(["x", "y", "width", "height"] as const).map(field => {
        const offset = field === "x" || field === "y";
        const extent = field === "x" || field === "width" ? selection.width : selection.height;
        const name = { x: "X offset", y: "Y offset", width: "Width", height: "Height" }[field];
        return <label key={field}>{name} (px)
          <ValidatedNumberInput label={"PUMA output " + name} value={output[field]} disabled={busy}
            integer minimum={offset ? 0 : 1} maximum={offset ? extent - 1 : extent} commitOnChange
            onValidity={ok => setValidity(field, ok)}
            onValue={value => { setOutput(previous => ({ ...previous, [field]: value })); return true; }} />
        </label>;
      })}
    </div>
    {problem && <p role="alert">{problem}</p>}
    <p>Confirm H&amp;E preparation from the acquisition record for this image.</p>
    <button type="button" disabled={busy || !valid || Boolean(problem)} onClick={() => onAdd({
      ...PUMA_MODEL,
      tissue: {
        source_id: source.id, source_sha256: source.sha256, series: source.metadata.selected_series!,
        context_selection: selection, output_selection: output, profile_id: PUMA_MODEL.id,
        profile_contract_sha256: profile.profile.contract_sha256, runtime_contract_sha256: profile.runtimeHash,
        weights_sha256: PUMA_MODEL.sha256, rgb_policy: profile.profile.input.rgb_policy,
        declared_stain: PUMA_MODEL.declaration,
      },
    })}>Confirm H&amp;E and add PUMA</button>
  </>;
}
