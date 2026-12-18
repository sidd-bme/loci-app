import { Download, ExternalLink } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import type { UpdateChannel, UpdateRelease, UpdateState } from "../shared/update-api";
import "./UpdateSettings.css";

const channels = {
  stable: { label: "Stable", note: "Regular releases for everyday work." },
  preview: { label: "Preview", note: "Try prerelease features on a copy of your study." },
  nightly: { label: "Nightly", note: "Follow experimental builds as they are published. Use a copy of your study." },
};
const platforms = { "darwin-arm64": "macOS on Apple silicon", "win32-x64": "Windows x64", unsupported: "Other platform" };

function updateSummary(state: UpdateState) {
  const name = channels[state.channel].label;
  switch (state.status) {
    case "idle": return `Check GitHub for a ${name} release for this computer.`;
    case "checking": return `Checking ${name} releases…`;
    case "available": return `A newer ${name} build is available.`;
    case "current": return `You have the latest ${name} build.`;
    case "ahead": return `Your installed build is newer than the latest ${name} build.`;
    case "unknown": return "The installed build number is unavailable. Compare versions in the release notes.";
    case "empty": return `No ${name} release is available for this platform.`;
    case "managed": return "Windows manages this package.";
    case "unsupported": return "Update checks are unavailable for this platform.";
    case "error": return `${name} release status unavailable.`;
  }
}

function installNote(platform: UpdateState["platform"], release: UpdateRelease) {
  if (platform === "darwin-arm64" && /^v0\.2\.0-beta\.[34]$/.test(release.tag))
    return "This Mac ZIP is ad-hoc signed and unnotarized. Apple has not verified the publisher.";
  if (platform === "win32-x64" && release.tag === "v0.2.0-beta.3")
    return "This Windows alpha installer is unsigned. Windows may show an unknown publisher warning.";
  if (platform === "win32-x64" && release.tag === "v0.2.0-beta.5")
    return "This Windows installer is unsigned. Windows may show an unknown publisher warning. A matching checksum confirms the download but cannot verify the publisher.";
  return platform === "darwin-arm64"
    ? "Check the release notes for Mac signing and notarization before installing."
    : "Check the release notes and confirm the Windows installer’s publisher before installing.";
}

type Action = "load" | "configure" | "check" | "openRelease" | "download" | "verify";
const failures: Record<Action, string> = {
  load: "Couldn’t read update settings.",
  configure: "Couldn’t save update preferences. Try again.",
  check: "Couldn’t check for updates. Try again.",
  openRelease: "Couldn’t open the release notes in your browser.",
  download: "Couldn’t open the download in your browser.",
  verify: "Couldn’t verify this download. Choose the original file and try again.",
};

export default function UpdateSettings() {
  const api = typeof window === "undefined" ? undefined : window.lociUpdates;
  const [state, setState] = useState<UpdateState | null>(null);
  const [pending, setPending] = useState<Action | null>("load");
  const [failure, setFailure] = useState<Action | null>(null);
  const revision = useRef(0);
  const request = useRef(0);
  const channelHint = useId(), automaticHint = useId();

  async function run(action: Action, call: () => Promise<UpdateState | void>) {
    const id = ++request.current;
    const start = revision.current;
    setPending(action);
    setFailure(null);
    try {
      const next = await call();
      // A push may already reflect a newer channel, release or verification.
      if (next && request.current === id && revision.current === start) setState(next);
    } catch {
      if (request.current === id) setFailure(action);
    } finally {
      if (request.current === id) setPending(null);
    }
  }

  useEffect(() => {
    if (!api) return;
    const unsubscribe = api.onChange(next => {
      revision.current++;
      setFailure(null);
      setState(next);
    });
    void run("load", () => api.getState());
    return () => { request.current++; unsubscribe(); };
  }, [api]);

  if (!api) return <p role="status" className="settings-loading">Update checks are unavailable in this window.</p>;

  const busy = pending !== null || state?.status === "checking" || state?.verification === "verifying";
  // A preference change may stop a pending network check, including an automatic one.
  const saving = (pending !== null && pending !== "check") || state?.verification === "verifying";
  const unsupported = state?.status === "unsupported";
  const managed = state?.status === "managed";
  const release = state && failure !== "check" && ["available", "current", "ahead", "unknown"].includes(state.status)
    ? state.release : null;
  const available = state?.status === "available" && release !== null;
  const checked = state?.checkedAt && new Date(state.checkedAt);
  const error = failure ? failures[failure] : state?.error;
  const configure = (channel: UpdateChannel, automatic: boolean) => {
    if (!saving && !unsupported) void run("configure", () => api.configure(channel, automatic));
  };

  return <div className="update-settings">
    <section className="settings-group" aria-label="Software updates">
      <h3>Software updates</h3>
      <div className="settings-list">
        <div className="settings-row update-current">
          <span className="settings-row-copy">
            <strong>{state ? `Loci ${state.installedVersion}${state.installedBuild === null ? "" : `, build ${state.installedBuild}`}` : "Loci"}</strong>
            <small>{state ? platforms[state.platform] : !failure && "Reading update settings…"}</small>
          </span>
          <button type="button" className={available ? "button" : "button button-primary"}
            aria-disabled={busy || unsupported} onClick={() => {
              if (busy || unsupported) return;
              if (!state) void run("load", () => api.getState());
              else void run("check", () => api.check());
            }}>{!state && failure ? "Retry" : managed ? "Open Microsoft Store" : "Check for updates"}</button>
        </div>
        {state && failure !== "check" && <div className="settings-row update-result">
          <div className="settings-row-copy" role="status" aria-atomic="true">
            <strong>{updateSummary(state)}</strong>
            {managed && <small>Store installations update automatically when enabled in Microsoft Store.
              For a test or organization package, get updates from your provider.</small>}
            {release && <small>{channels[state.channel].label} {release.tag}, build {release.build}</small>}
            {checked && Number.isFinite(checked.getTime()) && <small>Last checked {checked.toLocaleString(undefined, {
              dateStyle: "medium", timeStyle: "short",
            })}</small>}
          </div>
          {release && <div className="update-actions">
            {available && <button type="button" className="button button-primary" disabled={busy}
              onClick={() => void run("download", () => api.download(release.tag))}>
              <Download size={15} aria-hidden="true" />Download in browser</button>}
            <button type="button" className="button button-link" disabled={busy}
              onClick={() => void run("openRelease", () => api.openRelease(release.tag))}>
              Release notes<ExternalLink size={14} aria-hidden="true" /></button>
          </div>}
          {release && <small className="update-notice">{installNote(state.platform, release)}</small>}
        </div>}
        {state && release && available && <div className="settings-row update-file">
          <div className="settings-row-copy">
            <strong>Check the downloaded file</strong>
            <small>{release.file} ({(release.bytes / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 1 })} MB)</small>
            <details key={release.sha256}><summary>SHA-256 checksum</summary><code>{release.sha256}</code></details>
          </div>
          <button type="button" className="button" disabled={busy}
            onClick={() => void run("verify", () => api.verify(release.tag))}>Verify download…</button>
          <div className="update-notice" role="status">
            {state.verification === "idle" && "Choose the original download to check it locally. Save your work and quit Loci before installing manually."}
            {state.verification === "verifying" && "Checking file size and SHA-256…"}
            {state.verification === "verified" && <>The selected file matches the published size and SHA-256. Save your work and quit Loci, then{" "}
              {state.platform === "darwin-arm64" ? "unzip the download and replace Loci in Applications." : "run the Windows installer."}</>}
            {state.verification === "mismatch" && <strong className="update-mismatch">Loci couldn’t confirm that this file matches the release. Do not install it.</strong>}
          </div>
        </div>}
      </div>
      {error && <p className="update-error" role="alert">{error}</p>}
    </section>
    {state && !unsupported && !managed && <section className="settings-group" aria-label="Update preferences">
      <h3>Update preferences</h3>
      <div className="settings-list">
        <label className="settings-row update-channel">
          <span className="settings-row-copy"><strong>Update channel</strong><small id={channelHint}>{channels[state.channel].note}</small></span>
          <select className="interface-field" aria-label="Update channel" aria-describedby={channelHint} value={state.channel}
            aria-disabled={saving} onChange={event => configure(event.target.value as UpdateChannel, state.automatic)}>
            {Object.entries(channels).map(([id, { label }]) => <option key={id} value={id}>{label}</option>)}
          </select>
        </label>
        <label className="settings-row settings-toggle-row">
          <span className="settings-row-copy"><strong>Check automatically</strong>
            <small id={automaticHint}>Check GitHub when enabled, when Loci opens and every 24 hours while it stays open. Download and install manually.</small></span>
          <span className="settings-toggle-control">
            <input type="checkbox" role="switch" aria-label="Check automatically" aria-describedby={automaticHint}
              checked={state.automatic} aria-disabled={saving} onChange={event => configure(state.channel, event.target.checked)} />
            <span className="settings-switch" aria-hidden="true" />
          </span>
        </label>
      </div>
      <p className="settings-boundary-note">Switching channels keeps your installed build. Update checks send no study data to GitHub.</p>
    </section>}
  </div>;
}
