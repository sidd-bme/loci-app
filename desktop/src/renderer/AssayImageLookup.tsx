import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { X } from "lucide-react";
import type { AssayImageLookup as Lookup } from "../shared/assay-image-lookup";
import type { ResearchDesktopApi, ResearchSnapshot, ResearchSource } from "../shared/research-contracts";
import { imageFields, resolveImageField, staleFields, type AssayImageField } from "./assay-image-fields";
import "./AssayImageLookup.css";

type Props = {
  api: ResearchDesktopApi;
  snapshot: ResearchSnapshot;
  ready: boolean;
  flush(): Promise<void>;
  show(source: ResearchSource): void;
};

const pageSize = 20;
const staleRun = "The saved assay is no longer available for this lookup. Find images again from the current run.";

export function AssayImageLookup(props: Props) {
  const [lookup, setLookup] = useState<Lookup>();
  const [expired, setExpired] = useState(false);
  const { api, snapshot } = props;
  const project = snapshot.project.project_id;
  useEffect(() => api.onAssayImageLookup?.(request => {
    if (!request) { setExpired(true); return; }
    if (request.projectId === project) { setExpired(false); setLookup(request); }
  }), [api, project]);
  if (!lookup || lookup.projectId !== project) return null;
  return <Picker key={lookup.id} {...props} expired={expired} lookup={lookup} close={() => setLookup(undefined)}/>;
}

function Picker({ api, lookup, snapshot, ready, flush, show, close, expired }: Props & {
  lookup: Lookup; close(): void; expired: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const live = useRef({ snapshot, ready, show, expired });
  const [checking, setChecking] = useState(false);
  const [problem, setProblem] = useState("");
  const [page, setPage] = useState(0);
  const choices = useMemo(() => {
    try { return imageFields(snapshot, lookup); } catch { return null; }
  }, [snapshot, lookup]);
  const [initial] = useState(choices);
  const stale = useMemo(() => !choices ||
    JSON.stringify(choices.fields) !== JSON.stringify(initial?.fields), [choices, initial]);
  useLayoutEffect(() => { live.current = { snapshot, ready, show, expired }; });
  useLayoutEffect(() => {
    const node = dialog.current!;
    const previous = document.activeElement;
    if (node.showModal) node.showModal();
    else node.setAttribute("open", "");
    node.querySelector("button")?.focus();
    return () => {
      if (node.open) node.close?.();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  async function open(field: AssayImageField) {
    if (!initial || stale || expired || checking || problem || !ready) return;
    setChecking(true);
    let failure = "Save the current 3D view before opening an image.";
    try {
      await flush();
      if (!dialog.current) return;
      failure = staleFields;
      const fresh = await api.getSnapshot();
      if (!dialog.current) return;
      resolveImageField(fresh, lookup, initial.fields, field);
      failure = staleRun;
      if (!api.checkAssayImageLookup) throw new Error(staleRun);
      await api.checkAssayImageLookup(lookup.id);
      if (!dialog.current) return;
      failure = staleFields;
      const current = live.current;
      const source = resolveImageField(current.snapshot, lookup, initial.fields, field);
      if (!current.ready || current.expired) throw new Error(staleFields);
      current.show(source);
      close();
    } catch {
      if (dialog.current) setProblem(failure);
    } finally {
      if (dialog.current) setChecking(false);
    }
  }

  const fields = initial?.fields ?? [];
  const first = page * pageSize;
  const issue = expired ? staleRun : stale ? staleFields : problem;
  const { well, specimen, status, state } = lookup;
  return <dialog ref={dialog} className="assay-images" aria-modal="true" aria-labelledby="assay-images-title"
    onCancel={event => { event.preventDefault(); close(); }}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.key === "Escape") { event.preventDefault(); close(); }
    }}>
    <header>
      <h2 id="assay-images-title">Image lookup for {well}, <bdi>{specimen}</bdi></h2>
      <button type="button" aria-label="Close image lookup" onClick={close}><X size={16}/></button>
    </header>
    <details>
      <summary>Signal {lookup.signal}, {status}
        {state !== "value" && state !== status && ", " + state}</summary>
      <p>Run {lookup.sha256.slice(0, 12)}, revision {lookup.revision}</p>
      <p>Run SHA-256 {lookup.sha256}</p><p>Saved view SHA-256 {lookup.view_sha256}</p>
    </details>
    {lookup.warnings.map(warning => <p className="lookup-warning" key={warning}>{warning}</p>)}
    {issue ? <p role="alert">{issue}</p> : <>
      {fields.length ? <>
        <p>Check the plate and specimen before opening. No link is saved.</p>
        {!ready && <p role="status">Finish the current edit or operation before showing a field.</p>}
        {checking && <p role="status">Checking the assay and image records…</p>}
        <ul key={page} aria-label="Image fields">
          {fields.slice(first, first + pageSize).map(field => {
            const { id, name, sha256, sample: { data, revision }, conflict, closed, relink } = field;
            const available = !conflict && !closed && !relink;
            return <li key={id}>
              <div>
                <strong><bdi>{name}</bdi></strong>
                <p>Plate <bdi>{data.plate}</bdi>, {data.well}, <bdi>{data.sample || "missing sample"}</bdi>
                  {" ("}<bdi>{data.condition}</bdi>{data.biological_replicate &&
                    <>, replicate <bdi>{data.biological_replicate}</bdi></>}{")"}</p>
                {data.sample === name && <p className="lookup-warning">The sample code is also the image name. Check how it was assigned.</p>}
                <details>
                  <summary><bdi>{data.study}</bdi>, source {id.slice(0, 12)}</summary>
                  <p>Sample revision {revision}</p>
                  <p>Source ID {id}</p><p>Image SHA-256 {sha256}</p>
                </details>
                {conflict && <p className="lookup-warning">{conflict} Check sample metadata.</p>}
                {closed && <p>Closed in this study. Restore the image first.</p>}
                {relink && <p>Relink this image first.</p>}
              </div>
              {available && <button type="button" disabled={checking || !ready}
                aria-label={`Show field ${name}, source ${id}, plate ${data.plate}, well ${data.well}, study ${data.study}`}
                onClick={() => void open(field)}>Show field</button>}
            </li>;
          })}
        </ul>
        {fields.length > 1 && <p>Multiple fields from one well count as one well.</p>}
        {fields.length > pageSize && <footer>
          <button type="button" disabled={!page || checking} onClick={() => setPage(page - 1)}>Previous</button>
          <span>{first + 1}–{Math.min(first + pageSize, fields.length)} of {fields.length}</span>
          <button type="button" disabled={first + pageSize >= fields.length || checking} onClick={() => setPage(page + 1)}>Next</button>
        </footer>}
      </> : <p>No image is mapped to {well} in this study. Check the study, plate, well and sample in image metadata.</p>}
      {!!initial?.unmapped && <p>{initial.unmapped} {initial.unmapped === 1 ? "image has" : "images have"} no mapped plate and well.</p>}
    </>}
  </dialog>;
}
