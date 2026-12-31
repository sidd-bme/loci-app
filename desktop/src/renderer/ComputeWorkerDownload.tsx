import { useEffect, useRef, useState } from "react";
import type { ComputeHost, ProvisionPlan } from "../shared/compute-provision";
import { memorySize } from "../shared/recipe-resources";
import type { SetupProps } from "./ComputeProvision";

type Worker = {
  python: string;
  glibc: "2.28" | "2.34";
  profile: "core" | "cpu" | "cu126";
};
type Offer = Worker & {
  available: true; manifest_sha256: string; engine_version: string;
  index: number; files: number; complete_files: number;
  total_bytes: number; cached_bytes: number; available_bytes: number; required_bytes: number;
};
type Actions = Pick<SetupProps, "service" | "perform" | "blocked">;

export function workerForHost(host: ComputeHost | null, profile: Worker["profile"]): Worker | null {
  if (!host || host.guided_download !== true || host.arch !== "x86_64" ||
      !/^3\.(11|12|13)$/.test(host.python) || !/^2\.\d+$/.test(host.glibc)) return null;
  const minor = Number(host.glibc.split(".")[1]);
  if (minor < 28 || (profile !== "core" && (host.python !== "3.13" || minor < 34))) return null;
  return { python: host.python, glibc: minor >= 34 ? "2.34" : "2.28", profile };
}

function readOffer(value: unknown, worker: Worker, previous?: Offer) {
  const item = value as Offer;
  const integer = (x: number) => Number.isSafeInteger(x) && x >= 0;
  if (item?.available !== true || item.profile !== worker.profile || item.python !== worker.python ||
      item.glibc !== worker.glibc || typeof item.manifest_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(item.manifest_sha256) ||
      typeof item.engine_version !== "string" || !/^[a-zA-Z0-9._-]{1,128}$/.test(item.engine_version) ||
      ![item.files, item.complete_files, item.index, item.cached_bytes, item.total_bytes, item.required_bytes, item.available_bytes].every(integer) ||
      item.files < 3 || item.files > 129 || item.index > item.files || item.complete_files > item.files - 2 ||
      !item.total_bytes || item.cached_bytes > item.total_bytes ||
      (item.index === item.files && (item.cached_bytes !== item.total_bytes || item.complete_files !== item.files - 2)) ||
      (previous ? item.manifest_sha256 !== previous.manifest_sha256 || item.files !== previous.files ||
        item.engine_version !== previous.engine_version || item.total_bytes !== previous.total_bytes ||
        item.cached_bytes < previous.cached_bytes || item.index < previous.index || item.index > previous.index + 1 ||
        (item.index === previous.index && item.cached_bytes === previous.cached_bytes) : item.index !== 0))
    throw new Error("The worker details changed. Reopen setup to check this release.");
  return item;
}

function release(actions: Actions, worker: Worker, digest: string, onClear: (offer: Offer) => void) {
  if (actions.blocked) return;
  void actions.perform("Clearing this worker download…", async () => {
    try {
      const response = await actions.service("worker_clear", { ...worker, manifest_sha256: digest, approved: true });
      const cleared = readOffer(response, worker);
      if (cleared.manifest_sha256 !== digest || cleared.cached_bytes !== 0) throw new Error();
      onClear(cleared);
    } catch {
      throw new Error("Could not clear this download. Finish or cancel setups using it, then try again.");
    }
  });
}

function ClearDownload({ blocked, clear }: { blocked: boolean; clear: () => void }) {
  return <details className="compute-settings__cleanup">
    <summary>Manage local download</summary>
    <p>Remove this worker’s cached files from this computer. Installed workers, studies and lab folders are unaffected.</p>
    <button type="button" disabled={blocked} onClick={clear}>Clear download</button>
  </details>;
}

export function CompletedDownload({ plan, ...actions }: Actions & { plan: ProvisionPlan }) {
  const [cleared, setCleared] = useState(false);
  if (!plan.download_glibc) return null;
  const worker: Worker = { python: plan.python, glibc: plan.download_glibc, profile: plan.training ?? "core" };
  return cleared ? <p role="status">Local download cleared.</p> :
    <ClearDownload blocked={actions.blocked} clear={() => release(actions, worker, plan.bundle_sha256, () => setCleared(true))} />;
}

export default function ComputeWorkerDownload({ worker, onVerified, ...actions }: Actions & {
  worker: Worker; onVerified: (digest: string | null) => void;
}) {
  const { service, perform, blocked } = actions;
  const { python, glibc, profile } = worker;
  const [offer, setOffer] = useState<Offer>();
  const [state, setState] = useState<"loading" | "unavailable" | "ready" | "working" | "stopping" | "paused" | "verified" | "failed">("loading");
  const stop = useRef(false);
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let alive = true;
    stop.current = false;
    setState("loading");
    onVerified(null);
    const selection = { python, glibc, profile };
    void (async () => {
      try {
        const result = readOffer(await service("worker_offer", selection), selection);
        if (alive) { setOffer(result); setState("ready"); }
      } catch { if (alive) setState("unavailable"); }
    })();
    return () => { alive = false; stop.current = true; };
  }, [service, python, glibc, profile, retry, onVerified]);

  const working = state === "working" || state === "stopping";
  const prepare = () => {
    if (blocked || working || !offer || state === "verified") return;
    stop.current = false;
    void perform("Preparing the worker on this computer…", async () => {
      setState("working");
      let item = { ...offer, index: 0 };
      try {
        while (!stop.current && item.index < item.files) {
          const response = await service("worker_download", {
            ...worker, manifest_sha256: offer.manifest_sha256, approved: true, index: item.index,
          });
          item = readOffer(response, worker, item);
          setOffer(item);
        }
        if (stop.current) { setState("paused"); return; }
        setState("verified");
        onVerified(item.manifest_sha256);
      } catch {
        setState("failed");
        throw new Error("Worker preparation stopped. Check the connection and local storage. If verification keeps failing, clear this download and retry.");
      }
    });
  };

  if (state === "loading") return <p role="status">Checking the local worker catalog…</p>;
  if (state === "unavailable" || !offer) return <div className="compute-settings__actions">
    <p role="alert">This download is unavailable. Try again or select a lab folder.</p>
    <button type="button" disabled={blocked} onClick={() => setRetry(v => v + 1)}>Check again</button>
  </div>;
  const remaining = offer.total_bytes - offer.cached_bytes;
  const enough = offer.available_bytes >= offer.required_bytes;
  const ready = state === "verified";
  const rechecking = remaining === 0 && !ready;
  return <div className="compute-settings__download">
    <div className="compute-settings__row">
      <strong>{ready ? "Worker verified" : rechecking ? "Saved on this computer" : memorySize(remaining) + " to download"}</strong>
      <span>{memorySize(offer.available_bytes)} free</span>
    </div>
    {!ready && <p>Download Linux packages from PyPI{profile !== "core" && " and PyTorch"} to this computer.
      {profile === "cu126" && " Includes NVIDIA libraries subject to their licence terms."} This step sends no images or files to the server.</p>}
    <details>
      <summary>Worker contents and checksum</summary>
      <p>Loci {offer.engine_version} for Linux x86-64 with Python {python} and glibc {glibc} or newer</p>
      <p>{offer.files - 2} pinned packages ({memorySize(offer.total_bytes)}), the built-in engine and a SHA-256 manifest.</p>
      <code>{offer.manifest_sha256}</code>
    </details>
    {(working || offer.cached_bytes > 0) && !ready && <>
      <progress aria-label={rechecking ? "Worker file verification" : "Worker download"}
        max={rechecking ? offer.files : offer.total_bytes} value={rechecking ? offer.index : offer.cached_bytes} />
      <p>{memorySize(offer.cached_bytes)} of {memorySize(offer.total_bytes)} saved, {offer.index} of {offer.files} files checked</p>
    </>}
    {!enough && !ready && !working && <p className="settings-field-error" role="alert">
      Free {memorySize(offer.required_bytes - offer.available_bytes)} more on this computer, then check again.</p>}
    {state === "paused" && <p role="status">Paused. Resume here or return to this worker later.</p>}
    {state === "failed" && <p role="alert">Preparation stopped. Retry to verify saved files or clear this download.</p>}
    {ready && <p role="status">Review the workspace and transfer before installing. Nothing has been uploaded.</p>}
    {working ? <button type="button" disabled={state === "stopping"}
      onClick={() => { stop.current = true; setState("stopping"); }}>
      {state === "stopping" ? "Pausing after this part…" : "Pause download"}
    </button> : !ready && <button type="button" disabled={blocked} className="compute-settings__primary"
      onClick={enough ? prepare : () => setRetry(v => v + 1)}>
      {!enough ? "Check again" : rechecking ? "Verify saved download" : offer.cached_bytes ? "Resume download" : "Download and verify"}
    </button>}
    {!working && (offer.cached_bytes > 0 || state === "failed" || ready) &&
      <ClearDownload blocked={blocked} clear={() => release(actions, worker, offer.manifest_sha256, clean => {
        onVerified(null); setOffer(clean); setState("ready");
      })} />}
  </div>;
}
