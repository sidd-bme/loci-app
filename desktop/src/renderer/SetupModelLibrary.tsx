import { FolderPlus } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import type { LocalModel, ModelNotes, SetupApi } from "../shared/setup";
import "./SetupModelLibrary.css";

type Props = {
  api: Pick<SetupApi, "models" | "useModel" | "importModel" | "checkModel">;
  inStudy: boolean;
  disabled: boolean;
  onBusyChange: (busy: boolean) => void;
  onOpenInStudy?: (model: LocalModel) => Promise<void>;
};
type Action = { kind: "import"; notes: ModelNotes } | { kind: "check" | "use"; model: LocalModel };
const emptyNotes: ModelNotes = { description: "", creator: "", rights: "", chooseThumbnail: false };
const statuses = {
  compatible: "Compatible on this CPU",
  "awaiting-validation": "Awaiting validation",
  "needs-attention": "Needs attention",
};
const formats: Record<string, string> = { loci: "Loci ONNX", "bioimage.io-0.5": "BioImage.IO 0.5" };
const pending = {
  import: "Choosing and checking a local model…",
  check: "Checking the saved package and its reference output…",
  use: "Checking and copying this model into the study…",
};
const failures = {
  import: "Couldn’t import this model. Check its files and thumbnail, or recheck an existing copy.",
  check: "Couldn’t verify this copy. Check the local ONNX runtime and package files, then recheck.",
  use: "Couldn’t add this model. Check whether the study already has it and recheck the package.",
};

function canUse(model: LocalModel) {
  return model.status === "compatible" && !!model.id && !!model.version &&
    (model.source_format === "loci" || model.source_format === "bioimage.io-0.5") &&
    /^[0-9a-f]{64}$/.test(model.package_sha256) && /^[0-9a-f]{64}$/.test(model.model_sha256 ?? "");
}

function ModelIdentity({ model }: { model: LocalModel }) {
  const { thumbnail_data_url: image } = model;
  const name = model.id ? [model.id, model.version].join(" ") : "Unreadable model";
  return <div className="setup-library__identity">
    {image && image.length < 175000 && /^data:image\/png;base64,iVBORw0KGgo[A-Za-z0-9+/]*={0,2}$/.test(image) &&
      <img src={image} alt={`Thumbnail for ${name}`} loading="lazy" width="44" height="44" />}
    <div className="setup-library__copy">
      <strong>{name}</strong>
      <span className="setup-library__state" data-status={model.status}>{statuses[model.status]}</span>
      {model.status === "awaiting-validation" && <span>Recheck with the local ONNX runtime.</span>}
      {model.description && <span>{model.description}</span>}
      <details>
        <summary>Package details <code>{model.package_sha256.slice(0, 12)}</code></summary>
        <dl>
          {model.source_format && <><dt>Format</dt><dd>{formats[model.source_format] ?? "Unknown"}</dd></>}
          {model.creator && <><dt>Creator</dt><dd>{model.creator}</dd></>}
          {model.license && <><dt>Supplier licence</dt><dd>{model.license}</dd></>}
          {model.rights && <><dt>Rights notes</dt><dd>{model.rights}</dd></>}
          <dt>Package SHA-256</dt><dd><code>{model.package_sha256}</code></dd>
          {model.model_sha256 && <><dt>Model SHA-256</dt><dd><code>{model.model_sha256}</code></dd></>}
        </dl>
      </details>
    </div>
  </div>;
}

export default function SetupModelLibrary({ api, inStudy, disabled, onBusyChange, onOpenInStudy }: Props) {
  const heading = useId(), fields = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const restoreToggle = useRef(false);
  const operation = useRef(false);
  const generation = useRef(0);
  const [models, setModels] = useState<LocalModel[] | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [draft, setDraft] = useState<ModelNotes | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [failure, setFailure] = useState("");

  useEffect(() => {
    const current = ++generation.current;
    setModels(null);
    setFailure("");
    setMessage("");
    void api.models().then(list => {
      if (generation.current === current) setModels(list);
    }).catch(() => {
      if (generation.current === current) setFailure("Couldn’t read your private model library.");
    });
    return () => { generation.current++; };
  }, [api, attempt]);

  const blocked = disabled || busy;
  useEffect(() => {
    if (!blocked && restoreToggle.current) {
      restoreToggle.current = false;
      if (document.activeElement === document.body) toggle.current?.focus();
    }
  }, [blocked, draft]);

  async function run(action: Action) {
    if (blocked || operation.current || !models) return;
    if (action.kind === "use" && (!inStudy || !canUse(action.model))) return;
    const current = generation.current;
    operation.current = true;
    setBusy(true);
    setFailure("");
    setMessage(pending[action.kind]);
    onBusyChange(true);
    try {
      if (action.kind === "use") {
        if (onOpenInStudy) {
          await onOpenInStudy(action.model);
          return;
        }
        await api.useModel(action.model.package_sha256);
        if (current === generation.current) setMessage("Added the model to this study.");
        return;
      }
      const result = action.kind === "import"
        ? await api.importModel(action.notes) : await api.checkModel(action.model.package_sha256);
      if (current !== generation.current) return;
      if (!result) {
        if (action.kind !== "import") throw new Error();
        setMessage("Import cancelled.");
        return;
      }
      if (action.kind === "check") {
        if (result.package_sha256 !== action.model.package_sha256) throw new Error();
        setModels(models.map(model => model.package_sha256 === result.package_sha256 ? result : model));
        setMessage(`${result.id ?? "Model"} (${statuses[result.status]})`);
      } else {
        setModels([result, ...models.filter(model => model.package_sha256 !== result.package_sha256)]);
        restoreToggle.current = true;
        setDraft(null);
        setMessage("Saved to your private library.");
      }
    } catch {
      if (current !== generation.current) return;
      if (action.kind === "check") {
        // Do not offer study use on the strength of a pass that predates a failed recheck.
        setModels(models.map(model => model.package_sha256 === action.model.package_sha256
          ? { ...model, status: "needs-attention" } : model));
      }
      setMessage("");
      setFailure(action.kind === "use" && onOpenInStudy
        ? "Couldn’t open this exact model in the current study. Check the source, then recheck the package."
        : failures[action.kind]);
    } finally {
      operation.current = false;
      setBusy(false);
      onBusyChange(false);
    }
  }

  function edit(notes: ModelNotes | null) {
    setDraft(notes);
    setMessage("");
    setFailure("");
    if (!notes) toggle.current?.focus();
  }

  return <section className="setup-library" aria-labelledby={heading}>
    <div className="setup-library__header">
      <h3 id={heading}>Your models</h3>
      {models && <button ref={toggle} type="button" className="button" disabled={blocked}
        aria-expanded={!!draft} aria-controls={draft ? fields : undefined}
        onClick={() => edit(draft ? null : emptyNotes)}>
        {!draft && <FolderPlus size={15} aria-hidden="true" />}{draft ? "Cancel" : "Import model…"}
      </button>}
    </div>
    <p>ONNX packages in Loci or BioImage.IO 0.5 format stay on this computer. A study gets a copy only when you add it.</p>
    {draft && <fieldset id={fields} disabled={blocked} onKeyDown={event => {
      if (event.key === "Enter" && event.target instanceof HTMLInputElement) event.preventDefault();
      if (event.key === "Escape" && !event.nativeEvent.isComposing) {
        event.preventDefault();
        event.stopPropagation();
        edit(null);
      }
    }}>
      <legend>Optional details</legend>
      <label>Description<input autoFocus className="interface-field" type="text" maxLength={500}
        value={draft.description} onChange={event => setDraft({ ...draft, description: event.target.value })} /></label>
      <label>Creator<input className="interface-field" type="text" maxLength={160}
        value={draft.creator} onChange={event => setDraft({ ...draft, creator: event.target.value })} /></label>
      <label>Rights notes<input className="interface-field" type="text" maxLength={500}
        value={draft.rights} onChange={event => setDraft({ ...draft, rights: event.target.value })} /></label>
      <label className="setup-library__thumbnail"><input type="checkbox" checked={draft.chooseThumbnail}
        onChange={event => setDraft({ ...draft, chooseThumbnail: event.target.checked })} />Choose a thumbnail</label>
      {draft.chooseThumbnail && <p>Choose one PNG or JPEG up to 5 MiB and 4 million pixels.</p>}
      <p>Choose a folder with <code>loci-model.json</code> or <code>rdf.yaml</code>. Loci runs its reference test on the local CPU when ONNX is available.</p>
      <button type="button" className="button button-primary" onClick={() => void run({ kind: "import", notes: draft })}>
        Choose folder and import…
      </button>
    </fieldset>}
    {failure && <div className="setup-library__failure" role="alert">{failure}
      {!models && <button type="button" className="button" disabled={blocked}
        onClick={() => setAttempt(value => value + 1)}>Retry</button>}
    </div>}
    <div role="status">{!models && !failure ? "Reading your library…" : message}</div>
    {!!models?.length && <>
      <p>CPU compatibility means the reference test passed. Review accuracy and usage rights separately.</p>
      <ul>{models.map(model => <li key={model.package_sha256}>
        <ModelIdentity model={model} />
        <div className="setup-library__actions">
          <button type="button" className="button button-quiet" disabled={blocked}
            onClick={() => void run({ kind: "check", model })}>Recheck</button>
          {inStudy && canUse(model) && <button type="button" className="button" disabled={blocked}
            onClick={() => void run({ kind: "use", model })}>{onOpenInStudy ? "Use in study" : "Add to study"}</button>}
        </div>
      </li>)}</ul>
    </>}
  </section>;
}
