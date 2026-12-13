import { useEffect, useState } from "react";
import { Info } from "./Common";
import { type Config, type Desk, type Plan, bytes, isDigest, request, when } from "./contracts";

type Client = { session_id: string; policy_sha256: string; client_id: string };
type Offer = {
  session_id: string; authorization_sha256: string; digest: string; expires_at: string;
  active: boolean; stale?: boolean; proposal: null | {
    config: Config; estimate: Plan["estimate"]; authorization_sha256: string; created_at: string;
  };
};
type State = { clients: Client[]; offer: Offer | null };
const labels = {
  epochs: "Maximum epochs", patience: "Patience", learning_rate: "Learning rate", patch_size: "Patch side (px)",
  patches_per_field: "Patches per field", batch_size: "Patches per batch", augment: "Rotate and reflect",
};
const format = (v: Config[keyof Config]) => typeof v === "boolean" ? v ? "On" : "Off" : String(v);
function compatible(original: Config, suggestion: Config) {
  const keys = Object.keys(original) as (keyof Config)[];
  return keys.length === Object.keys(suggestion).length &&
    keys.every(k => Object.hasOwn(suggestion, k) && (Object.hasOwn(labels, k) || original[k] === suggestion[k]));
}
const changed = "The invitation or plan changed. Check the suggestion again.";
function open(offer: Offer) {
  return offer.active && !offer.stale && Date.parse(offer.expires_at) > Date.now();
}

export function TrainingAdvice({ desk, plan, copy, clearApproval }: {
  desk: Desk; plan: Plan | null; copy: (config: Config) => void; clearApproval: () => void;
}) {
  const [state, setState] = useState<State>();
  const [chosen, setChosen] = useState("");
  const [message, setMessage] = useState("");
  const offer = state?.offer;
  const proposal = offer?.proposal;
  const client = state?.clients.find(c => c.session_id === (offer?.session_id ?? chosen));
  const samePlan = !!plan && offer?.authorization_sha256 === plan.authorization_sha256;
  const [expired, setExpired] = useState(false);
  useEffect(() => {
    setExpired(false);
    if (!offer?.active) return;
    const remaining = Date.parse(offer.expires_at) - Date.now();
    const timer = window.setTimeout(() => setExpired(true), Math.min(30 * 60_000, Math.max(0, remaining)));
    return () => window.clearTimeout(timer);
  }, [offer]);
  const live = !!offer && !expired && open(offer);
  const canCopy = live && samePlan && proposal && isDigest(proposal.authorization_sha256) &&
    compatible(plan.spec.config, proposal.config);
  const differences = canCopy ? (Object.keys(labels) as (keyof typeof labels)[])
    .filter(k => plan.spec.config[k] !== proposal.config[k]) : [];
  const read = () => request<State>(desk.api, "advisors");
  function check() {
    setMessage("");
    desk.run("Checking assistant sessions…", read, next => {
      setState(next); setChosen("");
      if (next.offer && open(next.offer) && !next.offer.proposal) setMessage("Waiting for a suggestion.");
    });
  }
  function share() {
    if (!client || !plan || offer) return;
    setMessage(""); clearApproval();
    desk.run("Sharing this plan with one session…", () => request<State>(desk.api, "share", {
      session_id: client.session_id, policy_sha256: client.policy_sha256, spec: plan.spec,
      authorization_sha256: plan.authorization_sha256, confirm: true,
    }), next => { setState(next); setChosen(""); });
  }
  async function stop(current: Offer) {
    const result = await request<{ active: boolean }>(desk.api, "unshare", { offer_sha256: current.digest });
    if (result.active !== false) throw new Error(changed);
  }
  function revoke() {
    if (!offer) return;
    setMessage("");
    desk.run("Withdrawing invitation…", () => stop(offer), () => {
      setState(undefined); setChosen(""); setMessage("Invitation withdrawn.");
    });
  }
  function apply() {
    if (!canCopy) return;
    setMessage(""); clearApproval();
    desk.run("Verifying the proposed settings…", async () => {
      const { offer: fresh } = await read();
      if (!fresh || !open(fresh) || fresh.digest !== offer.digest || fresh.session_id !== offer.session_id ||
          fresh.authorization_sha256 !== plan.authorization_sha256 ||
          fresh.proposal?.authorization_sha256 !== proposal.authorization_sha256) throw new Error(changed);
      const next = await request<Plan>(desk.api, "plan", { ...plan.spec, config: proposal.config });
      if (next.authorization_sha256 !== proposal.authorization_sha256 ||
          next.split_sha256 !== plan.split_sha256 || next.base_sha256 !== plan.base_sha256 ||
          next.spec.dataset_sha256 !== plan.spec.dataset_sha256 || next.spec.dataset_id !== plan.spec.dataset_id ||
          next.spec.target !== plan.spec.target || next.spec.base_model_id !== plan.spec.base_model_id ||
          next.target?.profile_sha256 !== plan.target?.profile_sha256 ||
          !compatible(plan.spec.config, next.spec.config) || !open(fresh) ||
          (Object.keys(proposal.config) as (keyof Config)[]).some(k => next.spec.config[k] !== proposal.config[k]))
        throw new Error(changed);
      await stop(fresh);
      return next.spec.config;
    }, config => {
      setState(undefined); copy(config);
      setMessage("Settings copied and sharing stopped. Review the new plan before training.");
    });
  }

  return <details className="cs-advice">
    <summary>Ask a connected assistant{offer && (live ? proposal ? " · Suggestion ready" : " · Shared" : " · Inactive")}</summary>
    {!offer && <p>Invite one MCP session to suggest settings for 30 minutes. It can read the budget, settings and summary counts. This never grants image access, reveals test fields or lets it train.</p>}
    <div className="cs-actions">
      <button disabled={!!desk.pending} onClick={check}>{offer ? "Check suggestion" : state ? "Refresh sessions" : "Find sessions"}</button>
      {offer && <button disabled={!!desk.pending} onClick={revoke}>Stop sharing</button>}
    </div>
    {state && !offer && (state.clients.length ? <>
      <label>Assistant session<select disabled={!!desk.pending} value={chosen} onChange={e => setChosen(e.target.value)}>
        <option value="">Choose a session</option>
        {state.clients.map(c => <option value={c.session_id} key={c.session_id}>{c.client_id} · {c.session_id.slice(-8)}</option>)}
      </select></label>
      {!plan && <p>Review the plan first.</p>}
      <button disabled={!!desk.pending || !plan || !client} onClick={share}>Share plan summary</button>
    </> : <p>Connect an assistant in Agents with task proposals and access to every training and validation source, then refresh.</p>)}
    {offer && <>
      <p>{client?.client_id ?? "Session"} · {offer.session_id.slice(-8)}<br />{live && "Shared until "}{live && when(offer.expires_at)}</p>
      {!live ? <p className="cs-advisory">{offer.stale ? "The source or plan changed." : "This invitation is inactive or expired."} Stop sharing before inviting another session.</p>
        : !samePlan ? <p className="cs-advisory">This invitation is for a different or unchecked plan. You can withdraw it here.</p>
        : !proposal ? <p>Ask the assistant to read the training offer and propose settings. Check back here to review them.</p>
        : !canCopy ? <p className="cs-advisory">{changed}</p>
        : <>
          <h4>Proposed settings</h4>
          {differences.length ? <Info values={differences.map(k => [labels[k],
            format(plan.spec.config[k]) + " → " + format(proposal.config[k])])} /> : <p>Keep the current settings.</p>}
          <Info values={[["Maximum updates", proposal.estimate.max_steps.toLocaleString()],
            ["Estimated memory",bytes(proposal.estimate.peak_estimate_bytes)]]} />
          {differences.length > 0 && <button disabled={!!desk.pending} onClick={apply}>Copy settings and stop sharing</button>}
        </>}
    </>}
    {message && <p role="status">{message}</p>}
  </details>;
}
