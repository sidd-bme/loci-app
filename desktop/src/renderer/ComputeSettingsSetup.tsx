import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import type { ResearchDesktopApi } from "../shared/research-contracts";

type Resources = { cpus: number; memory_mb: number; wall_minutes: number; gpus: number };
export type Target = {
  id: string; alias: string; revision: number; scheduler: string; resources: Resources;
  runtime_ready: boolean; readiness_checked_at: string | null; tested_at?: string | null;
  connection?: { alias: string; scheduler: string } | null;
};
export type Draft = Pick<Target, "id" | "alias" | "revision"> & { host_key_sha256: string; expectedRevision: number };
export type Perform = (label: string, action: () => Promise<void>) => Promise<void>;

const CPU: Resources = { cpus: 2, memory_mb: 4096, wall_minutes: 30, gpus: 0 };
const GPU: Resources = { cpus: 4, memory_mb: 16384, wall_minutes: 30, gpus: 1 };

export function validTarget(value: Target) {
  return typeof value?.alias === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value.alias)
    && typeof value.id === "string" && /^[a-f0-9]{32}$/.test(value.id)
    && Number.isSafeInteger(value.revision) && value.revision > 0
    && ["direct", "pbs", "pbspro", "slurm"].includes(value.scheduler)
    && typeof value.runtime_ready === "boolean"
    && (!value.connection || (value.connection.alias === value.alias && value.connection.scheduler === value.scheduler))
    && validResources(value.resources);
}

export function validResources(resources: Resources) {
  return Number.isSafeInteger(resources?.cpus) && resources.cpus > 0 && resources.cpus <= 256
    && Number.isSafeInteger(resources.memory_mb) && resources.memory_mb >= 256 && resources.memory_mb <= 2_097_152
    && Number.isSafeInteger(resources.wall_minutes) && resources.wall_minutes > 0 && resources.wall_minutes <= 10080
    && Number.isSafeInteger(resources.gpus) && resources.gpus >= 0 && resources.gpus <= 16;
}

export function resourceSummary({ scheduler, resources: { cpus, memory_mb, gpus, wall_minutes } }: Target) {
  return [
    scheduler.toUpperCase(), `${cpus} CPU`, `${memory_mb / 1024} GiB`,
    ...(gpus > 0 ? [`${gpus} GPU`] : []), `${wall_minutes} min`,
  ].join(", ");
}

export function resourcesFrom(form: FormData): Resources {
  return {
    cpus: Number(form.get("cpus")), memory_mb: Number(form.get("memory")) * 1024,
    wall_minutes: Number(form.get("minutes")), gpus: Number(form.get("gpus")),
  };
}

export function ResourceFields({ initial = CPU, setup = false }: { initial?: Resources; setup?: boolean }) {
  const [preset, setPreset] = useState(initial);
  const resetNumber = (event: KeyboardEvent<HTMLInputElement>) => {
    const field = event.currentTarget;
    if (event.key === "Escape" && field.value !== field.defaultValue) {
      event.preventDefault();
      field.value = field.defaultValue;
    }
  };
  return <>
    <div className="compute-settings__fields">
      {!setup && <label>Resource preset<select aria-label="Resource preset" value={preset.gpus > 1 ? "custom" : preset.gpus ? "gpu" : "cpu"}
        onChange={event => setPreset(event.target.value === "gpu" ? GPU : event.target.value === "cpu" ? CPU : initial)}>
        <option value="cpu">CPU</option><option value="gpu">Single GPU</option>
        {initial.gpus > 1 && <option value="custom">{initial.gpus} GPUs</option>}
      </select></label>}
      <input type="hidden" name="gpus" value={preset.gpus} />
      <label>CPU cores<input key={`cores-${preset.gpus}`} name="cpus" type="number" required min="1" max="256"
        defaultValue={preset.cpus} onKeyDown={resetNumber} /></label>
      <label>Host RAM (GiB)<input key={`memory-${preset.gpus}`} name="memory" type="number" required min="0.25" max="2048"
        step={1 / 1024} defaultValue={preset.memory_mb / 1024} onKeyDown={resetNumber} /></label>
      <label>Time limit (min)<input key={`time-${preset.gpus}`} name="minutes" type="number" required min={setup ? 5 : 1} max="10080"
        defaultValue={preset.wall_minutes} onKeyDown={resetNumber} /></label>
    </div>
    {preset.gpus > 0 && <p>GPU requested. Only a run on the intended device can verify GPU access.</p>}
  </>;
}

export function cancelOnEscape(event: KeyboardEvent, cancel: () => void) {
  if (event.key === "Escape" && !event.defaultPrevented && !event.nativeEvent.isComposing) {
    event.preventDefault();
    cancel();
  }
}

export function ResourceEditor({ target, busy, blocked, onSave, onCancel, onForget }: {
  target: Target; busy: boolean; blocked: boolean; onSave: (resources: Resources) => void; onCancel: () => void; onForget: () => void;
}) {
  return <form onSubmit={event => { event.preventDefault(); if (!blocked) onSave(resourcesFrom(new FormData(event.currentTarget))); }}
    onKeyDown={event => cancelOnEscape(event, onCancel)}>
    <fieldset disabled={busy}>
      <legend>{target.alias} resources</legend>
      <ResourceFields initial={target.resources} />
      <p>Changes apply to future runs. {target.scheduler !== "direct" && "To replace the scheduler or paths, add the same alias again."}</p>
      <div className="compute-settings__actions">
        <button type="submit" disabled={blocked} className="compute-settings__primary">Save resources</button>
        <button type="button" onClick={onCancel}>Cancel</button>
      </div>
      <details>
        <summary>Remove from saved targets</summary>
        <p>Forgetting this target keeps existing study settings, jobs and remote files.</p>
        <button type="button" disabled={blocked} onClick={onForget}>Forget target</button>
      </details>
    </fieldset>
  </form>;
}

export function NewTarget({ service, targets, busy, blocked, perform, onSave, onCancel, onImported }: {
  service: NonNullable<ResearchDesktopApi["computeTargets"]>; targets: Target[]; busy: boolean; blocked: boolean;
  perform: Perform; onSave: (request: Record<string, unknown>) => Promise<void>; onCancel: () => void;
  onImported?: (draft: Draft) => void;
}) {
  const [alias, setAlias] = useState("");
  const [draft, setDraft] = useState<Draft | null>(null);
  const help = useId();
  const identity = useRef<HTMLElement>(null);
  useEffect(() => {
    if (draft && document.activeElement === document.body) identity.current?.focus();
  }, [draft]);
  const importAlias = () => {
    const name = alias.trim();
    if (!name || blocked) return;
    const expectedRevision = targets.find(target => target.alias === name)?.revision ?? 0;
    void perform("Importing SSH alias…", async () => {
      const response = await service("import_ssh", { alias: name }).catch(() => {
        if (window.loci?.platform === "win32") {
          throw new Error("Check this alias in OpenSSH and verify the host key with your site. On Windows, other users must not have access to your SSH config, known_hosts or private key.");
        }
        throw new Error("Check this alias in OpenSSH. Verify its host key with your site and complete any required sign-in, then import it again.");
      }) as { draft: Draft };
      if (response?.draft?.alias !== name || !/^SHA256:[A-Za-z0-9+/]+={0,2}$/.test(response.draft.host_key_sha256)
          || !/^[a-f0-9]{32}$/.test(response.draft.id) || !Number.isSafeInteger(response.draft.revision) || response.draft.revision < 1)
        throw new Error("The imported host identity did not match this alias. Check your OpenSSH configuration.");
      (onImported ?? setDraft)({ ...response.draft, expectedRevision });
    });
  };

  return <form onKeyDown={event => cancelOnEscape(event, onCancel)} autoComplete="off" onSubmit={event => {
    event.preventDefault();
    if (blocked) return;
    if (!draft) { importAlias(); return; }
    const form = new FormData(event.currentTarget);
    const field = (key: string) => String(form.get(key) ?? "").trim();
    void perform("Saving compute target…", () => onSave({
      draft_id: draft.id, draft_revision: draft.revision, expected_revision: draft.expectedRevision,
      runtime_python: field("runtime"), remote_project_root: field("input"), remote_output_root: field("output"),
      scheduler: field("scheduler"), scheduler_bin_dir: field("bin") || null, queue: field("queue") || null,
      account: field("account") || null, resources: resourcesFrom(form),
    }));
  }}>
    <fieldset disabled={busy}>
      <legend>{onImported ? "Set up a new worker" : "Add compute target"}</legend>
      {onImported && <p>Use an existing Linux server or virtual machine. Ask your administrator for an offline worker bundle
        and its manifest checksum, sent separately.</p>}
      <div className="compute-settings__alias">
        <label>SSH alias<input aria-label="SSH alias" value={alias} autoFocus required placeholder="Saved OpenSSH alias"
          spellCheck={false} maxLength={128} aria-describedby={help}
          onChange={event => { setAlias(event.target.value); setDraft(null); }} /></label>
        <button type="button" onClick={importAlias} disabled={blocked || !alias.trim()} aria-describedby={help}>Import alias</button>
        {!draft && <button type="button" onClick={onCancel}>Cancel</button>}
      </div>
      <p id={help}>Import saves a local copy of the trusted host identity. It does not connect or send images.</p>
      {!draft && <details>
        <summary>What do I need?</summary>
        <p>Set up the alias and verify its host key with your site in OpenSSH first. Loci needs key or agent authentication.
          Complete any interactive sign-in outside Loci.</p>
        {!onImported && <p>Ask your administrator for a prepared Linux worker, two separate workspaces and the scheduler settings.</p>}
      </details>}
      {draft && <>
        <details><summary ref={identity}>Trusted host identity</summary><code>{draft.host_key_sha256}</code></details>
        <details open className="compute-settings__advanced" onInvalidCapture={event => { event.currentTarget.open = true; }}>
          <summary>Advanced settings for workspaces and scheduler</summary>
          <div className="compute-settings__setup">
            <p>Use the Python executable in a prepared Linux Loci runtime. Install any required models there before running.</p>
            <label>Loci runtime executable<input name="runtime" required spellCheck={false} placeholder="/path/to/runtime/bin/python" /></label>
            <div className="compute-settings__fields">
              <label>Input workspace<input name="input" required spellCheck={false} placeholder="Existing remote directory" /></label>
              <label>Result workspace<input name="output" required spellCheck={false} placeholder="Separate remote directory" /></label>
            </div>
            <div className="compute-settings__fields">
              <label>Scheduler<select name="scheduler" aria-label="Scheduler">
                <option value="pbspro">PBS Pro</option><option value="pbs">PBS</option><option value="slurm">Slurm</option>
              </select></label>
              <label>Queue<input name="queue" aria-label="Queue" /></label>
              <label>Account (optional)<input name="account" aria-label="Scheduler account" /></label>
            </div>
            <details><summary>Scheduler location</summary><label>Executable directory (optional)
              <input name="bin" aria-label="Scheduler executable directory" placeholder="Use the remote PATH" spellCheck={false} /></label>
            </details>
          </div>
        </details>
        <ResourceFields />
        {draft.expectedRevision > 0 && <p className="compute-settings__warning">
          Saving replaces the setup for {draft.alias} and clears its previous runtime check.
        </p>}
        <div className="compute-settings__actions">
          <button type="submit" disabled={blocked} className="compute-settings__primary">Save target</button>
          <button type="button" onClick={onCancel}>Cancel</button>
        </div>
      </>}
    </fieldset>
  </form>;
}
