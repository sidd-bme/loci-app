import { notifyZooSetupChanged } from "./setup-change";
import { PUMA_PUBLISHER_ARCHIVE } from "../../shared/puma-archive";
import { Check, CircleAlert, Download, RefreshCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ModelLibraryEntry, ModelLibrarySelectionId } from "../../shared/model-library";
import type { ResearchDesktopApi } from "../../shared/research-contracts";
import { inspectInstall, provision, zooInstaller, type ZooInstaller, type ZooPlan } from "./provision";
import { sanitizeRendererError } from "../ContextHelp";

function sizeLabel(bytes: number) {
  return bytes >= 1e9 ? `${(bytes / 1e9).toFixed(2)} GB` : `${(bytes / 1e6).toFixed(1)} MB`;
}

type Download = { id: ModelLibrarySelectionId; title: string; phase: string;
  state: "running" | "cancelling" | "cancelled" | "failed" | "done" };
type Operation = { abort: AbortController; cancel?: () => Promise<boolean>; cancellation?: Promise<boolean> };
type Request = { id: ModelLibrarySelectionId; title: string; digest: string | null; installer: ZooInstaller; bytes: number; plan: ZooPlan };
const errorText = (e: unknown) => sanitizeRendererError(e instanceof Error ? e.message : "Setup failed. Check your connection and try again.");

type Progress = { phase: string; fraction?: number; amount?: string };

// Only the visible transfer controls subscribe to byte updates. The workbench
// and scientific canvas render on a change of operation, not on each poll.
function progressStore() {
  let snapshot: Progress = { phase: "" };
  const listeners = new Set<() => void>();
  return {
    read: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    update(value: Progress) {
      if (value.phase === snapshot.phase && value.fraction === snapshot.fraction && value.amount === snapshot.amount) return;
      snapshot = value;
      for (const listener of listeners) listener();
    },
  };
}

// The workbench owns the operation so it can finish while browsing or after closing the Zoo.
export function useZooTransfer() {
  const [progress] = useState(progressStore);
  const [transfer, setTransfer] = useState<Download | null>(null);
  const active = useRef<Operation | null>(null);
  useEffect(() => () => {
    active.current?.abort.abort();
    active.current = null;
  }, []);
  function cancel() {
    const op = active.current;
    if (!op || op.abort.signal.aborted) return;
    op.abort.abort();
    setTransfer(t => t && { ...t, state: "cancelling", phase: "Stopping setup…" });
    // A non-interruptible verification may still finish. Wait for the owning
    // promise before releasing the slot or announcing that setup stopped.
    op.cancellation = op.cancel?.().catch(() => false);
  }
  async function start({ id, title, digest, installer, bytes, plan }: Request) {
    if (active.current || plan.state !== "available") return;
    const op: Operation = { abort: new AbortController() };
    active.current = op;
    const current = () => active.current === op;
    const update = (phase: string, fraction?: number, amount?: string) => {
      if (current() && !op.abort.signal.aborted) progress.update({ phase, fraction, amount });
    };
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stage = 0;
    update("Checking local files…");
    setTransfer({ id, title, state: "running", phase: "" });
    const stopped: Download = { id, title, state: "cancelled", phase: "Setup stopped. Completed files are kept." };
    try {
      const outcome = await provision(installer, bytes, plan, op.abort.signal, (part, step) => {
        clearTimeout(timer);
        op.cancel = step.cancel;
        const token = ++stage;
        const name = part === "runtime" ? "runtime" : "model";
        update(`Downloading and checking ${name}…`);
        const inspect = step.progress ?? (part === "model" && digest && window.lociSetup?.downloads ? async () => {
          const transfers = await window.lociSetup!.downloads!();
          const match = transfers.filter(t => t.sha256 === digest && t.total === bytes);
          if (match.length !== 1) return null;
          return { state: "running" as const, phase: "download" as const,
            completed_bytes: match[0].received, total_bytes: match[0].total };
        } : undefined);
        const poll = async () => {
          if (!current() || token !== stage || op.abort.signal.aborted || !inspect) return;
          try {
            const value = await inspect();
            if (!current() || token !== stage || op.abort.signal.aborted) return;
            if (value?.state === "running") {
              const action = { download: "Downloading", unpack: "Unpacking", install: "Installing",
                verify: "Checking", ready: "Finishing", pending: "Preparing" }[value.phase];
              const fraction = value.phase === "download" && value.total_bytes > 0 &&
                value.completed_bytes >= 0 && value.completed_bytes <= value.total_bytes
                ? value.completed_bytes / value.total_bytes : undefined;
              const amount = fraction === undefined ? undefined :
                `${sizeLabel(value.completed_bytes)} of ${sizeLabel(value.total_bytes)}`;
              update(`${action} ${name}…`, fraction, amount);
            }
          } catch { /* Progress is optional. The install promise and a fresh status decide success. */ }
          if (current() && token === stage && !op.abort.signal.aborted) timer = setTimeout(poll, 650);
        };
        if (inspect) timer = setTimeout(poll, 350);
        return () => {
          stage++;
          clearTimeout(timer);
          op.cancel = undefined;
          update("Checking local files…");
        };
      });
      // Drain the cancellation response before reusing the slot. A false
      // response means the app must still report the final verification.
      if (op.cancellation) await op.cancellation;
      if (current()) setTransfer(outcome === "ready" ? { id, title, state: "done", phase: "Setup complete" } : stopped);
    } catch (error) {
      const cancelled = op.cancellation && await op.cancellation;
      if (current()) setTransfer(cancelled ? stopped : { id, title, state: "failed", phase: errorText(error) });
    } finally {
      clearTimeout(timer);
      if (current()) {
        active.current = null;
        notifyZooSetupChanged(id);
      }
    }
  }
  const busy = transfer?.state === "running" || transfer?.state === "cancelling";
  return { transfer, busy, progress, cancel, start, dismiss: () => { if (!active.current) setTransfer(null); } };
}
export type ZooTransfer = ReturnType<typeof useZooTransfer>;

function useTransferDisplay({ transfer, progress }: ZooTransfer) {
  const live = useSyncExternalStore(progress.subscribe, progress.read);
  if (!transfer) return null;
  const { phase, fraction, amount }: Progress = transfer.state === "running" ? live : transfer;
  const percent = fraction === undefined ? "" : `${Math.floor(fraction * 100)}%`;
  return { ...transfer, phase, fraction, amount, percent };
}

export function ZooActivity({ control, onOpen }: {
  control: ZooTransfer; onOpen: (id: ModelLibrarySelectionId) => void;
}) {
  const t = useTransferDisplay(control);
  if (!t) return null;
  const failed = t.state === "failed";
  const Icon = failed ? CircleAlert : t.state === "done" ? Check : Download;
  const label = { running: t.percent || "Setting up", cancelling: "Stopping", failed: "Setup failed",
    done: "Model ready", cancelled: "Setup stopped" }[t.state];
  return <button type="button" className="zoo-activity" data-state={t.state}
    aria-label={`Show ${t.title} in Model Zoo`} title={`${t.title} · ${t.phase} ${t.amount ?? ""}`.trim()}
    onClick={() => onOpen(t.id)}>
    <Icon aria-hidden size={15} />
    <span aria-hidden>{label}</span>
  </button>;
}

export function TransferStatus({ control }: { control: ZooTransfer }) {
  const t = useTransferDisplay(control);
  if (!t) return null;
  return <div className="zoo-transfer">
    <span role={t.state === "failed" ? "alert" : "status"}>
      <strong>{t.title}</strong> · {t.phase}
    </span>
    {t.amount && <small>{t.amount} · {t.percent}</small>}
    {control.busy && <progress aria-label={`Setting up ${t.title}`} aria-valuetext={t.amount} max={1} value={t.fraction} />}
    <button type="button" className="model-zoo-back-btn" disabled={t.state === "cancelling"}
      onClick={control.busy ? control.cancel : control.dismiss}>{control.busy ? "Cancel setup" : "Dismiss"}</button>
  </div>;
}

export function ZooSetup({ api, control, id, entry, blocked }: {
  api: ResearchDesktopApi; control: ZooTransfer; id: ModelLibrarySelectionId;
  entry: Readonly<ModelLibraryEntry>; blocked: boolean;
}) {
  const installer = useMemo(() => zooInstaller(id, api, window.loci), [id, api]);
  // The tissue profile's catalog size refers to the resulting file, not the publisher ZIP.
  const artifact = id === "puma-tissue-cpu" ? PUMA_PUBLISHER_ARCHIVE : entry.artifact;
  const bytes = artifact.sizeBytes;
  const [check, setCheck] = useState(0);
  const [plan, setPlan] = useState<ZooPlan>();
  const [error, setError] = useState("");
  const [checking, setChecking] = useState(true);
  const mine = control.transfer?.id === id;
  useEffect(() => {
    if (!installer || !bytes || control.busy) return;
    let live = true;
    setChecking(true);
    setError("");
    void inspectInstall(installer, bytes).then(next => {
      if (live) setPlan(next);
    }).catch(e => {
      if (live) setError(errorText(e));
    }).finally(() => { if (live) setChecking(false); });
    return () => { live = false; };
  }, [installer, bytes, check, control.busy]);
  if (!installer || !bytes || (mine && control.busy)) return null;
  if (control.busy) return <p className="zoo-setup">Finish the current setup to prepare another model.</p>;
  if (checking) return <p className="zoo-setup" role="status">Checking this computer…</p>;
  if (plan?.state === "ready" && !error) return <p className="zoo-setup zoo-setup--ready" role="status">
    <Check size={15} aria-hidden />{id === "puma-tissue-cpu" ? "Files present. Loci checks them again before running." : "Installed on this computer"}
  </p>;
  const runtime = plan?.runtime;
  const action = runtime ? plan.weights ? "Set up model and runtime" : "Set up runtime" : "Download model";
  return <section className="zoo-setup" aria-label="Local setup">
    {error ? <span role="alert">{error}</span> :
      plan?.state === "unsupported" ? <span>This setup isn’t available on this platform.</span> :
      plan?.state === "installing" ? <span>Setup is already running in another tool.</span> :
      plan?.state === "runtime" ? <span>{plan.weights ? "" : "Model files present. "}This model needs a compatible local runtime. {entry.artifact.runtimeRequirement}</span> :
      plan && <>
        <span>{plan.bytes ? `${sizeLabel(plan.bytes)} download` : "Cached locally"}
          {runtime && plan.weights && ` · ${sizeLabel(bytes)} model + ${sizeLabel(runtime.download_bytes)} runtime`}
          {runtime && !plan.weights && " · model already installed"}</span>
        {runtime && <span>{sizeLabel(runtime.available_bytes)} free · {sizeLabel(runtime.required_free_bytes + (plan.weights ? bytes : 0))} needed for setup</span>}
        {plan.weights && <span className="zoo-setup__rights">{entry.rights.weightsLicense}</span>}
        {plan.state === "space" ? <span role="alert">Free up space on the installation drive and check again.</span> :
          <button type="button" className="model-library-action-btn model-library-action-btn--primary"
            disabled={blocked} onClick={() => void control.start({ id, title: entry.title, digest: artifact.sha256, installer, bytes, plan })}>
            <Download size={14} aria-hidden />{action}
          </button>}
      </>}
    {(error || (plan && plan.state !== "available" && plan.state !== "unsupported")) &&
      <button type="button" className="model-zoo-back-btn" onClick={() => setCheck(c => c + 1)}>
        <RefreshCw size={14} aria-hidden />Check again
      </button>}
  </section>;
}
