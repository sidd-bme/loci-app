import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, Plus, Server } from "lucide-react";
import type { ProvisionPlan, SetupGrant } from "../shared/compute-provision";
import { sanitizeRendererError } from "./ContextHelp";
import { notifyComputeTargetsChanged, subscribeComputeTargetsChanged } from "./compute-target-events";
import ComputeSettingsLocal, { CheckTime, type ComputeSettingsApi } from "./ComputeSettingsLocal";
import { NewTarget, ResourceEditor, resourceSummary, validTarget, type Draft, type Target } from "./ComputeSettingsSetup";
import ComputeProvision, { stateNames, validPlan } from "./ComputeProvision";
import { AssistantAccessNote, grantMatches, validGrant } from "./ComputeProvisionGrant";
import ComputeProvisionReview, { samePlan } from "./ComputeProvisionReview";
import "./ComputeSettings.css";

type TargetList = {
  targets: Target[]; study_profiles: Target[]; study_binding: string | null;
  setup_plans?: ProvisionPlan[]; setup_grants?: SetupGrant[];
};
type Editor = Target | "new" | "guide" | { draft: Draft } | { plan: ProvisionPlan };
type Failure = { revision: number; at: string; workerMissing: boolean; help: string };

function checkFailure(target: Target, value: unknown): Failure {
  const error = value instanceof Error ? value.message : String(value);
  const workerMissing = /does not expose the fixed remote worker|No module named ['"]?loci_engine\b/i.test(error);
  // SSH diagnostics can include a hostname, user or private path. Show only
  // actionable categories here, never the remote command's raw output.
  const help = workerMissing ? "Set up a new worker from your lab’s offline bundle or ask your administrator for a prepared runtime."
    : /host key|host identity|fingerprint|OpenSSH/i.test(error) ? "Verify the host key with your site in OpenSSH before importing this alias again."
    : /revision|target changed|profile changed/i.test(error) ? "The target changed. Review the refreshed settings before checking again."
    : "Check SSH access, the runtime path and workspace permissions. Open Analyze → Remote compute for diagnostics.";
  return { revision: target.revision, at: new Date().toISOString(), workerMissing, help };
}

function validDate(value?: string | null): value is string {
  return typeof value === "string" && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(value)
    && Number.isFinite(Date.parse(value));
}

function Readiness({ target, failure, verified }: { target: Target; failure?: Failure; verified?: ProvisionPlan }) {
  const runtime = target.runtime_ready && validDate(target.readiness_checked_at) ? target.readiness_checked_at : null;
  const connection = target.connection?.alias === target.alias && target.connection.scheduler === target.scheduler
    && validDate(target.tested_at) ? target.tested_at : null;
  const newerConnection = connection && (!runtime || Date.parse(connection) > Date.parse(runtime));
  const latest = newerConnection ? connection : runtime;
  return <>
    <p className="compute-settings__readiness">
      {failure ? <strong className="compute-settings__failure">Last check failed{failure.workerMissing && " (Worker missing)"}</strong>
        : verified ? <strong>{verified.training === "cu126" ? "CUDA training check passed" :
          verified.training === "cpu" ? "CPU training check passed" : "CPU check passed"}</strong>
        : latest ? <><strong>{newerConnection ? "Connected at last check" : "Worker checked"}</strong>
          {runtime && target.scheduler !== "direct" && <span>Needs queue test</span>}
          {!runtime && <span>Worker unchecked</span>}</> : <span>Runtime unchecked</span>}
      {target.resources.gpus > 0 && (failure || verified?.training !== "cu126") && <span>GPU unverified</span>}
    </p>
    <p>{failure ? <>Failed <CheckTime value={failure.at} /></> : verified ? <>Verified <CheckTime value={verified.verified_at!} /></> : latest
      ? <>Last check <CheckTime value={latest} /></> : "No recorded check"}
      {runtime && (failure || newerConnection) && <>. Worker last passed <CheckTime value={runtime} /></>}
    </p>
    {failure && <p className="compute-settings__failure" role="alert">{failure.help}</p>}
  </>;
}

export default function ComputeSettings({ api, onStudyChanged }: {
  api?: ComputeSettingsApi;
  onStudyChanged?: (listener: () => void) => () => void;
}) {
  const service = api?.computeTargets;
  const [listing, setListing] = useState<TargetList>({ targets: [], study_profiles: [], study_binding: null });
  const { targets, study_profiles: studyProfiles, study_binding: studyBinding, setup_plans: plans = [] } = listing;
  const [listingPending, setListingPending] = useState(Boolean(service));
  const [changingStudy, setChangingStudy] = useState(false);
  const [hasListed, setHasListed] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [failures, setFailures] = useState<Record<string, Failure>>({});
  const [editor, setEditor] = useState<Editor | null>(null);
  const opener = useRef<HTMLButtonElement | null>(null);
  const mounted = useRef(false);
  const listSequence = useRef(0);
  const performing = useRef(false);
  const checkHelp = useId();
  const addButton = useRef<HTMLButtonElement>(null);
  const retryButton = useRef<HTMLButtonElement>(null);

  const updateTarget = async (
    operation: "save" | "test" | "resources" | "remember" | "forget",
    request: Record<string, unknown>,
  ) => {
    if (!service) throw new Error("Application compute settings are unavailable.");
    const response = await service(operation, request);
    notifyComputeTargetsChanged();
    return response;
  };
  const refresh = useCallback(async () => {
    if (!service || !mounted.current) return;
    const sequence = ++listSequence.current;
    setListingPending(true);
    try {
      const result = await service("list", {}) as TargetList;
      if (sequence !== listSequence.current) return;
      if (!result || !Array.isArray(result.targets) || !Array.isArray(result.study_profiles) ||
          !result.targets.every(validTarget) || !result.study_profiles.every(validTarget) ||
          (result.setup_plans !== undefined && (!Array.isArray(result.setup_plans) || !result.setup_plans.every(validPlan))) ||
          (result.setup_grants !== undefined && (!Array.isArray(result.setup_grants) || !result.setup_grants.every(validGrant)
            || new Set(result.setup_grants.map(item => item.id)).size !== result.setup_grants.length)) ||
          ((result.study_profiles.length || result.study_binding != null) &&
            (typeof result.study_binding !== "string" || !result.study_binding)))
        throw new Error("Compute settings could not be read.");
      setListing(result);
      // An assistant can advance this exact setup while the review stays open.
      if (result.setup_grants?.length) setEditor(current => {
        if (!current || typeof current !== "object" || !("plan" in current)) return current;
        const updated = result.setup_plans?.find(item => samePlan(item, current.plan));
        return updated && result.setup_grants?.some(item => grantMatches(item, updated)) ? { plan: updated } : current;
      });
      setListError(null);
      setHasListed(true);
    } catch (value) {
      if (sequence !== listSequence.current) return;
      setListing(previous => ({ ...previous, study_profiles: [], study_binding: null }));
      setListError(sanitizeRendererError(value instanceof Error ? value.message : String(value)));
    } finally {
      if (sequence === listSequence.current) {
        setListingPending(false);
        setChangingStudy(false);
      }
    }
  }, [service]);
  useEffect(() => {
    mounted.current = true;
    void refresh();
    // A write can finish after its Settings pane unmounts. Refresh a newer pane
    // when that happens; an operation in this pane refreshes in its finally block.
    const stopTargets = subscribeComputeTargetsChanged(() => { if (!performing.current) void refresh(); });
    const stopStudy = onStudyChanged?.(() => {
      // Retire pending job and folder reads immediately, even if the target list stalls.
      if (service) setChangingStudy(true);
      void refresh();
    });
    window.addEventListener("focus", refresh);
    return () => {
      mounted.current = false;
      listSequence.current++;
      stopTargets();
      stopStudy?.();
      window.removeEventListener("focus", refresh);
    };
  }, [onStudyChanged, refresh, service]);

  const perform = async (label: string, action: () => Promise<void>) => {
    if (!service || busy || performing.current) return;
    performing.current = true;
    setBusy(label); setError(null); setMessage("");
    try { await action(); }
    catch (value) { if (mounted.current) setError(sanitizeRendererError(value instanceof Error ? value.message : String(value))); }
    finally {
      performing.current = false;
      await refresh();
      if (mounted.current) setBusy(null);
    }
  };
  const checkRuntime = (target: Target) => perform(`Checking ${target.alias}…`, async () => {
    try {
      const response = await updateTarget("test", { id: target.id, revision: target.revision }) as { profile: Target };
      const checked = response?.profile;
      if (!validTarget(checked) || checked.id !== target.id || checked.alias !== target.alias ||
          checked.revision <= target.revision || checked.scheduler !== target.scheduler ||
          !checked.runtime_ready || !validDate(checked.readiness_checked_at))
        throw new Error("No matching runtime check.");
      if (mounted.current) {
        setFailures(previous => { const next = { ...previous }; delete next[target.id]; return next; });
        setMessage(target.scheduler === "direct" ? `${target.alias}: connection and worker checked.`
          : `${target.alias}: connection, scheduler and worker checked.`);
      }
    } catch (value) {
      const failure = checkFailure(target, value);
      if (mounted.current) setFailures(previous => ({ ...previous, [target.id]: failure }));
    }
  });

  const blocked = Boolean(busy || listingPending || listError);
  const cancel = () => { if (!busy) { setEditor(null); setError(null); } };
  useLayoutEffect(() => {
    if (editor || busy || listingPending || !opener.current) return;
    const active = document.activeElement;
    // Never steal focus if the researcher moved on while the list was loading.
    if (active === document.body || active === opener.current || active === retryButton.current) {
      if (listError) {
        retryButton.current?.focus();
        return; // The original control stays disabled until a successful refresh.
      }
      (opener.current.isConnected ? opener.current : addButton.current)?.focus();
    }
    opener.current = null;
  }, [editor, busy, listingPending, listError]);

  const editing = editor && typeof editor === "object" && "id" in editor ? editor : null;
  const guide = editor && typeof editor === "object" && "draft" in editor ? editor.draft : null;
  const review = editor && typeof editor === "object" && "plan" in editor ? editor.plan : null;
  const saved = review && plans.find(item => samePlan(review, item));
  const permission = (plan: ProvisionPlan) => listing.setup_grants?.find(item => grantMatches(item, plan));
  const stale = Boolean(review && !busy && !listingPending && (!saved || saved.state !== review.state ||
    (targets.find(target => target.alias === review.alias)?.revision ?? 0) !==
      (review.state === "verified" ? review.profile_revision : review.expected_revision)));
  const onReview = (plan: ProvisionPlan) => { if (mounted.current) setEditor({ plan }); };
  const openEditor = (button: HTMLButtonElement, selection: Editor) => {
    opener.current = button;
    setEditor(selection); setError(null); setMessage("");
  };
  const pending = plans.filter(plan => plan.state !== "verified" && plan.state !== "cancelled");
  const retired = editing && !targets.some(target => target.id === editing.id);
  const waitingForStudy = changingStudy || (listingPending && !hasListed);
  const studyOnly = studyProfiles.filter(profile => !targets.some(target => target.alias === profile.alias));
  const feedback = <>
    {!review && (busy || message) && <p role="status">{busy || message}</p>}
    {error && <p className="settings-field-error" role="alert">{error}</p>}
  </>;

  return <div className="compute-settings">
    <ComputeSettingsLocal key={waitingForStudy ? "unbound" : studyBinding ?? "unbound"}
      api={waitingForStudy ? undefined : api} hasStudy={!waitingForStudy && Boolean(studyBinding)}
      pending={listingPending} />
    <section className="compute-settings__saved" aria-label="Remote compute">
      <div className="compute-settings__heading">
        <h3>Saved targets</h3>
        {service && <div className="compute-settings__actions">
          <button type="button" disabled={blocked || Boolean(editor)} ref={addButton}
            onClick={event => openEditor(event.currentTarget, "new")}><Plus size={15} aria-hidden="true" />Add target</button>
          <button type="button" disabled={blocked || Boolean(editor)}
            onClick={event => openEditor(event.currentTarget, "guide")}>Set up a new worker</button>
        </div>}
      </div>
      {!service ? <p>Compute settings require the desktop app.</p> : <>
        {listingPending && !hasListed && <p role="status">Loading compute targets…</p>}
        {listError && <div className="settings-field-error" role="alert">
          {listError !== error && <p>{listError}</p>}
          {targets.length > 0 && <p>Showing the last saved list. Refresh before making changes.</p>}
          <button type="button" ref={retryButton} disabled={listingPending} onClick={() => void refresh()}>Refresh targets</button>
        </div>}
        {typeof editor === "string" &&
          <NewTarget service={service} targets={targets} busy={Boolean(busy)} blocked={blocked} perform={perform} onCancel={cancel}
            onImported={editor === "guide" ? draft => setEditor({ draft }) : undefined}
            onSave={async request => {
              await updateTarget("save", request);
              if (mounted.current) { setEditor(null); setMessage("Target saved. Check its runtime before the first run."); }
            }} />}
        {guide && <ComputeProvision service={service} draft={guide} busy={Boolean(busy)} blocked={blocked}
          perform={perform} onCancel={cancel} onReview={onReview} />}
        {review && <ComputeProvisionReview service={service} plan={review} busy={busy} blocked={blocked} stale={stale}
          grant={permission(review)}
          onRefresh={() => { setError(null); void refresh(); }}
          perform={perform} onCancel={cancel} onReview={onReview} />}
        {!editing && feedback}
        {pending.length > 0 && <ul hidden={Boolean(editor)} className="compute-settings__targets" aria-label="Worker setups">
          {pending.map(plan => <li key={plan.id} className="compute-settings__row">
            <div id={`${checkHelp}-setup-${plan.id}`}>
              <h4>{plan.alias}</h4>
              <p>{stateNames[plan.state]}{plan.job_id && ` (job ${plan.job_id})`}</p>
              {!editor && <AssistantAccessNote grant={permission(plan)} />}
            </div>
            <button type="button" aria-describedby={`${checkHelp}-setup-${plan.id}`} disabled={blocked}
              onClick={event => openEditor(event.currentTarget, { plan })}>
              {plan.state === "failed" ? "Review failure" : "Resume setup"}
            </button>
          </li>)}
        </ul>}
        {targets.length > 0 ? <p id={checkHelp}>Check runtime connects over SSH and may create private Loci folders in both workspaces.
          It sends no images, installs nothing and submits no jobs.</p>
          : hasListed && !listError && !editor && <p>No saved targets. Add a prepared server or set up a new worker from an offline bundle.</p>}
        <ul className="compute-settings__targets" aria-label="Saved compute targets">
          {targets.map(target => {
            const selected = editing?.id === target.id;
            const identity = `${checkHelp}-${target.id}`;
            const verified = plans.find(plan => plan.state === "verified" && plan.alias === target.alias
              && plan.profile_revision === target.revision && plan.scheduler === target.scheduler);
            return <li key={target.id} data-target-id={target.id}>
              <div className="compute-settings__row">
                <div className="compute-settings__copy">
                  <h4 id={identity}><Server size={16} aria-hidden="true" />{target.alias}</h4>
                  <Readiness target={target} verified={verified} failure={failures[target.id]?.revision === target.revision ? failures[target.id] : undefined} />
                  {verified && !editor && <AssistantAccessNote grant={permission(verified)} />}
                </div>
                <button type="button" aria-describedby={`${identity} ${checkHelp}`} disabled={blocked || Boolean(editor)}
                  onClick={event => { opener.current = event.currentTarget; void checkRuntime(target); }}>Check runtime</button>
              </div>
              <div className="compute-settings__policy">
                <button type="button" aria-expanded={selected} aria-describedby={identity} disabled={blocked || Boolean(editor && !selected)}
                  onClick={event => {
                    if (selected) { cancel(); return; }
                    opener.current = event.currentTarget;
                    setEditor(target); setMessage(""); setError(null);
                  }}>Resources<ChevronDown size={14} aria-hidden="true" /></button>
                <span>Requested <span>{resourceSummary(target)}</span></span>
                {verified && <button type="button" aria-describedby={identity} disabled={blocked || Boolean(editor)}
                  onClick={event => openEditor(event.currentTarget, { plan: verified })}>View setup receipt</button>}
              </div>
              {selected && <ResourceEditor target={editing} busy={Boolean(busy)} blocked={blocked} onCancel={cancel}
                onSave={resources => void perform("Saving resources…", async () => {
                  const { profile } = await updateTarget("resources", {
                    id: editing.id, revision: editing.revision, resources,
                  }) as { profile: Target };
                  if (!mounted.current) return;
                  if (!validTarget(profile) || profile.id !== editing.id || profile.revision <= editing.revision)
                    throw new Error("The saved resource changes could not be confirmed. Refresh the target list.");
                  // Resource edits keep the old runtime receipt. They cannot clear a later failed attempt.
                  const failure = failures[editing.id];
                  if (failure?.revision === editing.revision)
                    setFailures(previous => ({ ...previous, [editing.id]: { ...failure, revision: profile.revision } }));
                  setEditor(null); setMessage("Resources saved for future runs.");
                })}
                onForget={() => void perform("Removing saved target…", async () => {
                  await updateTarget("forget", { id: editing.id, revision: editing.revision });
                  if (mounted.current) { setEditor(null); setMessage("Removed from Settings. Existing study runs remain saved."); }
                })} />}
              {selected && feedback}
            </li>;
          })}
        </ul>
        {retired && <>
          <p role="alert">This target is no longer saved. Reopen Resources from the updated list.</p>
          <button type="button" disabled={Boolean(busy)} onClick={cancel}>Close resource editor</button>
        </>}
        {targets.length > 0 && <p>Choose a target under Run on. Queue access, GPU availability and remote free space require separate checks at your site.</p>}
        {studyOnly.length > 0 && <div className="compute-settings__study"><h3>From this study</h3>
          {studyOnly.map(target => <div className="compute-settings__row" key={`${studyBinding}-${target.id}`}>
            <div className="compute-settings__copy">
              <h4 id={`${checkHelp}-study-${target.id}`}><Server size={16} aria-hidden="true" />{target.alias}</h4>
              <Readiness target={target} />
              <p>Requested <span>{resourceSummary(target)}</span></p>
            </div>
            <button type="button" aria-describedby={`${checkHelp}-study-${target.id}`} disabled={blocked || Boolean(editor)}
              onClick={() => void perform("Saving target for other studies…", async () => {
                await updateTarget("remember", { study_binding: studyBinding, id: target.id, revision: target.revision, expected_revision: 0 });
                if (mounted.current) setMessage(`${target.alias} is now available in every study.`);
              })}>Save for all studies</button>
          </div>)}
        </div>}
      </>}
    </section>
  </div>;
}
