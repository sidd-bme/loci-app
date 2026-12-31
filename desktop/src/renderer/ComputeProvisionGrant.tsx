import { useEffect, useRef, useState } from "react";
import type { ProvisionPlan, SetupGrant } from "../shared/compute-provision";
import { setupRequest, type SetupProps } from "./ComputeProvision";
import { CheckTime } from "./ComputeSettingsLocal";

const actions = {
  setup_grant: "Allowing assistant setup…", setup_pause: "Pausing assistant access…",
  setup_resume: "Resuming assistant access…", setup_revoke: "Revoking assistant access…",
  copy_setup_command: "Copying assistant command…",
};

export function validGrant(grant: SetupGrant) {
  return Boolean(grant && /^[a-f0-9]{32}$/.test(grant.id) && /^[a-f0-9]{64}$/.test(grant.plan_sha256)
    && /^[a-f0-9]{32}$/.test(grant.grant_id) && ["active", "paused", "expired", "revoked"].includes(grant.state)
    && typeof grant.applied === "boolean" && typeof grant.expires_at === "string"
    && /^\d{4}-\d\d-\d\dT.*(Z|[+-]\d\d:\d\d)$/.test(grant.expires_at)
    && Number.isFinite(Date.parse(grant.expires_at)) && Date.parse(grant.expires_at) <= Date.now() + 15 * 60_000);
}

export function grantMatches(grant: SetupGrant, plan: ProvisionPlan) {
  return grant.id === plan.id && grant.plan_sha256 === plan.plan_sha256;
}

// The timer updates local controls only. Assistant status is read on explicit refresh.
export function useSetupGrant(grant?: SetupGrant): SetupGrant | undefined {
  const [expired, setExpired] = useState("");
  useEffect(() => {
    if (!grant || (grant.state !== "active" && grant.state !== "paused")) return;
    const timer = window.setTimeout(() => setExpired(grant.grant_id), Math.max(0, Date.parse(grant.expires_at) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [grant?.grant_id, grant?.state, grant?.expires_at]);
  if (grant && grant.state !== "revoked" && (expired === grant.grant_id || Date.parse(grant.expires_at) <= Date.now()))
    return { ...grant, state: "expired" };
  return grant;
}

export function AssistantAccessNote({ grant }: { grant?: SetupGrant }) {
  const current = useSetupGrant(grant);
  if (!current || !["active", "paused"].includes(current.state)) return null;
  return <p>Assistant access {current.state} until <CheckTime value={current.expires_at} /></p>;
}

export default function ComputeProvisionGrant({ service, perform, blocked, plan, grant, allowGrant, stale, onRefresh }: Pick<SetupProps,
  "service" | "perform" | "blocked"> & {
  plan: ProvisionPlan; grant?: SetupGrant; allowGrant: boolean; stale: boolean; onRefresh: () => void;
}) {
  const [confirm, setConfirm] = useState(false);
  const [copied, setCopied] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const active = grant?.state === "active";
  const paused = grant?.state === "paused";
  const offer = allowGrant && !active && !paused && !grant?.applied;
  const key = { id: plan.id, plan_sha256: plan.plan_sha256 };

  const request = (operation: keyof typeof actions) => {
    const creating = operation === "setup_grant";
    if (blocked || (stale && operation !== "setup_revoke")) return;
    if (creating ? !offer || !confirm || Date.parse(plan.expires_at) <= Date.now()
      : !grant || (operation !== "setup_revoke" && Date.parse(grant.expires_at) <= Date.now())) return;
    void perform(actions[operation], async () => {
      setCopied(false);
      const result = await setupRequest(service, operation, creating
        ? { ...key, approved: true } : { ...key, grant_id: grant!.grant_id }) as { copied?: boolean; grant?: SetupGrant };
      if (operation === "copy_setup_command") {
        if (result?.copied !== true) throw new Error("Could not confirm that the assistant command was copied.");
        setCopied(true);
        return;
      }
      const expected = operation === "setup_revoke" ? "revoked" : operation === "setup_pause" ? "paused" : "active";
      const next = result?.grant;
      if (!next || !validGrant(next) || !grantMatches(next, plan) || next.state !== expected
        || (!creating && next.grant_id !== grant?.grant_id))
        throw new Error("Could not confirm assistant access for this plan. Refresh before continuing.");
      setConfirm(false);
    });
  };

  if (!offer && !grant) return null;
  return <div className="compute-settings__setup">
    {grant && <>
      <div className="compute-settings__copy" role="status">
        <h4>Assistant access is {grant.state}</h4>
        <p>{grant.state === "expired" ? "Expired" : "Permission limit"} <CheckTime value={grant.expires_at} />
          {grant.applied ? ". Assistant requested installation." : ". No installation requested by the assistant."}</p>
      </div>
      {grant.state !== "revoked" && <>
        {(active || paused) && <p>Access covers this setup only. Pausing or revoking prevents future requests. A submitted job can keep running.</p>}
        <div className="compute-settings__actions">
          {active && !stale && <button type="button" disabled={blocked} onClick={() => request("copy_setup_command")}>Copy assistant command</button>}
          {!stale && (active || paused) && <button type="button" disabled={blocked} onClick={() => request(paused ? "setup_resume" : "setup_pause")}>
            {paused ? "Resume access" : "Pause access"}
          </button>}
          <button type="button" disabled={blocked} onClick={() => request("setup_revoke")}>Revoke access</button>
        </div>
        {active && !stale && copied && <p role="status">Command copied. Use it only in your trusted local assistant’s MCP configuration.</p>}
      </>}
      <div className="compute-settings__actions">
        <button type="button" disabled={blocked} onClick={onRefresh}>Refresh assistant progress</button>
        <p>Reads the local setup record.</p>
      </div>
    </>}
    {offer && <>
      <div className="compute-settings__actions">
        <button type="button" ref={opener} disabled={blocked} aria-expanded={confirm}
          onClick={() => setConfirm(!confirm)}>Allow assistant setup…</button>
      </div>
      {confirm && <>
        <p>For up to 15 minutes, a local assistant can inspect this plan, transfer the bundle, install the worker on {plan.alias}
          and check the result. It can request installation once. Site charges may apply.
          {plan.training && (plan.training === "cu126"
            ? " This includes one GPU allocation for a synthetic training check."
            : " This includes a synthetic CPU training check.")}</p>
        <p>This grants no study, image or analysis access. Keep the assistant command private.</p>
        <div className="compute-settings__actions">
          <button type="button" disabled={blocked} onClick={() => request("setup_grant")}>Confirm assistant setup</button>
          <button type="button" onClick={() => { setConfirm(false); opener.current?.focus(); }}>Go back</button>
        </div>
      </>}
    </>}
  </div>;
}
