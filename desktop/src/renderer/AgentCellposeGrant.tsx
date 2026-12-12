import { useEffect, useState } from "react";
import { CELLPOSE_RUNTIME_VERSION } from "../shared/model-registry";
import { CELLPOSE_ZOO_FAMILY, type CellposeZooVariant } from "../shared/cellpose-zoo-family";
import type { ResearchSource } from "../shared/research-contracts";
import { sourceChannelLabel } from "./research-scope-labels";

type Availability = "checking" | "ready" | "needs-checkpoint" | "unavailable";

export function useInstalledAgentCellpose(check: boolean, profile: CellposeZooVariant): Availability {
  const [result, setResult] = useState<{ profile: CellposeZooVariant; status: Availability }>();
  const native = window.loci;
  useEffect(() => {
    setResult(undefined);
    if (!check) return;
    const setAvailability = (status: Availability) => setResult({ profile, status });
    if (!native?.getCellposeStatus) {
      setAvailability("unavailable");
      return;
    }
    let active = true;
    const expected = CELLPOSE_ZOO_FAMILY[profile];
    void native.getCellposeStatus(profile).then(status => {
      if (!active) return;
      const exact = status.profileId === profile && status.package.exact &&
        status.package.installedVersion === CELLPOSE_RUNTIME_VERSION &&
        status.model.artifactId === expected.checkpoint && status.model.expectedSha256 === expected.sha256;
      if (exact && status.ready && status.model.present && status.model.verified) setAvailability("ready");
      else if (exact && !status.model.verified) setAvailability("needs-checkpoint");
      else setAvailability("unavailable");
    }).catch(() => { if (active) setAvailability("unavailable"); });
    return () => { active = false; };
  }, [check, native, profile]);
  return check && result?.profile === profile ? result.status : "checking";
}

export function AgentCellposeGrant({ source, profile, availability, selected, channels, unavailableReason, onSelect, onChannels, onChooseModel }: {
  source: ResearchSource;
  profile: CellposeZooVariant;
  availability: Availability;
  selected: boolean;
  channels: number[];
  unavailableReason: string | null;
  onSelect: (enabled: boolean) => void;
  onChannels: (channels: number[]) => void;
  onChooseModel?: (profile: CellposeZooVariant) => void;
}): React.JSX.Element | null {
  if (availability === "checking") return <small role="status">Checking Cellpose installation…</small>;
  if (availability !== "ready") return onChooseModel
    ? <button type="button" onClick={() => onChooseModel(profile)}>Set up Cellpose in Model Zoo</button> : null;
  const checkpoint = CELLPOSE_ZOO_FAMILY[profile];
  return <>
    <label className="research-check"><input type="checkbox" checked={selected}
      onChange={event => onSelect(event.target.checked)} />Use installed {checkpoint.title}</label>
    {selected && <details>
      <summary>Checkpoint and runtime</summary>
      <p>{checkpoint.checkpoint}, Cellpose {CELLPOSE_RUNTIME_VERSION}, CPU</p>
      <p>Checkpoint SHA-256 <code>{checkpoint.sha256}</code></p>
    </details>}
    {selected && (unavailableReason ? <p role="alert">{unavailableReason}</p> : <details>
      <summary>Measure raw channels ({channels.length})</summary>
      {Array.from({ length: source.metadata.dimensions?.c ?? 1 }, (_, channel) =>
        <label key={channel} className="research-check"><input type="checkbox"
          aria-label={`Grant Cellpose measurement channel ${channel + 1}`} checked={channels.includes(channel)}
          disabled={!channels.includes(channel) && channels.length >= 32}
          onChange={event => onChannels(event.target.checked
            ? [...channels, channel].sort((a, b) => a - b) : channels.filter(item => item !== channel))} />
          {sourceChannelLabel(source, channel)}</label>)}
    </details>)}
  </>;
}
