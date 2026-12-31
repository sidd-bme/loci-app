import { useEffect, useState } from "react";
import type { ModelLibrarySelectionId } from "../shared/model-library";
import { zooTitle } from "./model-zoo/labels";
import type { AgentZooModel, ResearchDesktopApi, ResearchSelection, ResearchSource } from "../shared/research-contracts";
import { isSpecialist, specialist, specialistSourceIssue } from "../shared/specialists";
import { mindGrabUnavailable } from "../shared/mindgrab";
import { virtualStainUnavailable } from "./VirtualStainPanel";
import { zooInstaller } from "./model-zoo/provision";
import { AgentPumaGrant, PUMA_MODEL, type SelectedImageModel } from "./AgentPumaGrant";

const declarations = {
  "cell-painting": "This is a registered Cell Painting field with saved nuclei on DNA. Include all five channels in the grant",
  "single-field-multiplex": "The selected marker and saved whole-cell masks cover one complete, independently normalized field",
  "rhizotron-roots": "This is a full rhizotron or minirhizotron field of roots in soil",
  "liver-psr-40x": "This is a Picrosirius red liver section scanned at 40×",
  "rat-osmium-brightfield": "Osmium-stained rat peripheral nerve, brightfield cross-section",
  "hela-microtubules-centromeres": "One spinning-disk exposure of fixed HeLa microtubules and centromeres",
  "ferret-grasp65-sox2": "One confocal channel of GRASP65 and SOX2 in fixed E37 ferret brain",
  "pancreatic-phase-contrast": "This is phase contrast of pancreatic stem cells on polystyrene",
  "enteric-hu": "This is the Hu fluorescence channel of a gut wholemount",
  "tagged-fluorescence": "This fluorescence channel shows one tagged structure",
  "hematoxylin-eosin": "This image is H&E",
  "planaria-nuclear-fluorescence": "This channel is Planaria nuclear fluorescence",
  "live-mouse-embryo-membrane": "This channel shows live mouse embryo membranes",
  "healthy-unperturbed-ipsc-phase3d": "This channel contains reconstructed Phase3D from healthy, unperturbed WTC-11 iPSCs",
  "structural-head-mri": "This volume is an uncropped structural head MRI",
};

interface Props {
  api: ResearchDesktopApi;
  source: ResearchSource;
  selection: ResearchSelection;
  study: boolean;
  browsing: boolean;
  busy: boolean;
  available: AgentZooModel[];
  selected: SelectedImageModel[];
  pumaIssue: string | null;
  onChange: (values: SelectedImageModel[]) => void;
  onBrowse?: (id: ModelLibrarySelectionId) => void;
}

function issue(props: Props, model: AgentZooModel) {
  if (props.study && model.declaration) return "Confirm this specimen on a single image.";
  if (model.id === PUMA_MODEL.id) return props.pumaIssue;
  if (model.id === "dynacell-ipsc-nucleus" || model.id === "mindgrab") {
    const { source, selection: s } = props;
    const phase = model.id === "dynacell-ipsc-nucleus";
    if (source.derivation || (phase && source.source_kind !== "native")) return "Select the original registered volume.";
    const problem = phase ? virtualStainUnavailable(source, s.c) : mindGrabUnavailable(source);
    if (problem) return problem;
    const d = source.metadata.dimensions;
    const [z, y, x] = phase && d ? [d.z, d.y, d.x] : source.metadata.shape ?? [];
    if (s.level !== 0 || s.x !== 0 || s.y !== 0 || s.width !== x || s.height !== y ||
        s.z !== 0 || s.z_stop !== z || (!phase && (s.c !== 0 || s.t !== 0)))
      return "Select the full field at native resolution and include all Z sections.";
  }
  if (model.id === "trackastra-general-2d")
    return props.study ? null : "Comparing tracks needs access to all saved frames in the study.";
  if (!props.study && isSpecialist(model.id)) {
    const problem = specialistSourceIssue(specialist(model.id), props.source, props.selection);
    if (problem) return problem;
    const spec = specialist(model.id);
    const z = spec.fixed_shape;
    const s = props.selection;
    if (spec.family === "painting") {
      const d = props.source.metadata.levels?.[0]?.dimensions;
      const names = props.source.metadata.channel_names?.map(n => n.trim().toLowerCase()) ?? [];
      if (names.length !== 5 || !["dna", "rna", "er", "agp", "mito"].every(n => names.includes(n)))
        return "For assistant access, use channels named DNA, RNA, ER, AGP and Mito. You can map other names in Image models.";
      if (!d || s.x || s.y || s.level || s.width !== d.x || s.height !== d.y || names[s.c] !== "dna")
        return "Select the DNA channel and share the full field.";
    }
    if (spec.family === "marker") {
      const d = props.source.metadata.levels?.[0]?.dimensions;
      if (!d || s.x || s.y || s.level || s.width !== d.x || s.height !== d.y)
        return "Share the complete marker field with its saved masks.";
    }
    if (spec.family === "roots") {
      const d = props.source.metadata.levels?.[0]?.dimensions;
      if (!d || s.x || s.y || s.level || s.width !== d.x || s.height !== d.y)
        return "Select the full native rhizotron field.";
    }
    if (spec.family === "nafnet" && Math.min(s.width, s.height) < spec.min_side)
      return "Choose a field of at least 16 × 16 px.";
    if (z.length && (s.width < z.at(-1)! || s.height < z.at(-2)! ||
        (z.length === 3 && (s.z_stop ?? s.z + 1) - s.z < z[0]))) {
      return "Choose a field at least " + z.join(" × ") + (z.length === 3 ? " ZYX." : " YX.");
    }
  }
  return null;
}

/** Opening the permission sheet must not load or hash every installed checkpoint. */
export function AgentZooGrant(props: Props) {
  const { api, selected, available, onChange, onBrowse, busy, browsing } = props;
  const [choice, choose] = useState("");
  const [status, setStatus] = useState<{ id: string; ready: boolean; error?: string }>();
  const remaining = available.filter(m => zooTitle(m.id) && !selected.some(v => v.id === m.id));
  const model = remaining.find(m => m.id === choice);
  const id = model?.id;
  const reason = model && issue(props, model);
  useEffect(() => {
    setStatus(undefined);
    if (!id || id === PUMA_MODEL.id || browsing || reason) return;
    let active = true;
    const installer = zooInstaller(id, api, window.loci);
    if (!installer) {
      setStatus({ id, ready: false, error: "Setup is unavailable here." });
      return;
    }
    void installer.status().then(result => {
      if (active) setStatus({ id, ready: result.ready === true });
    }).catch(() => {
      if (active) setStatus({ id, ready: false, error: "Check this installation in Model Zoo." });
    });
    return () => { active = false; };
  }, [id, api, browsing, reason]);
  return <details className="agent-zoo-grant">
    <summary>{selected.length ? "Image models (" + selected.length + ")" : "Share an image model"}</summary>
    {selected.map(m => <div className="research-actions" key={m.id}>
      <span>{zooTitle(m.id)}</span>
      <button type="button" disabled={busy} aria-label={"Remove " + zooTitle(m.id)}
        onClick={() => onChange(selected.filter(v => v.id !== m.id))}>Remove</button>
    </div>)}
    {selected.length < 8 && remaining.length > 0 && <label>Model Zoo
      <select value={id ?? ""} disabled={busy} onChange={e => choose(e.target.value)}>
        <option value="">Choose a model…</option>
        {remaining.sort((a,b) => zooTitle(a.id)!.localeCompare(zooTitle(b.id)!)).map(m =>
          <option key={m.id} value={m.id}>{zooTitle(m.id)}</option>)}
      </select>
    </label>}
    {model && (reason ? <p role="status">{reason}</p>
      : model.id === PUMA_MODEL.id ? !browsing && <AgentPumaGrant api={api} source={props.source}
        selection={props.selection} busy={busy} onBrowse={onBrowse}
        onAdd={entry => { onChange([...selected, entry]); choose(""); }} />
      : status?.id !== model.id ? <small role="status">Checking model…</small>
      : !status.ready ? <>
        {status.error && <small role="status">{status.error}</small>}
        {onBrowse && <button type="button" disabled={busy} onClick={() => onBrowse(model.id)}>Set up in Model Zoo</button>}
      </> : <>
        {model.declaration && <p>{declarations[model.declaration]}. Select only if this matches your sample.</p>}
        {(model.id === "dynacell-ipsc-nucleus" || model.id === "mindgrab") &&
          <p>The assistant can preview the middle section after processing the full volume. To save an output, use the model panel in Loci.</p>}
        {model.id === "mindgrab" && <p>MindGrab uses two CPU threads. A ten-minute run can use 1,200 CPU seconds.</p>}
        {model.id.startsWith("micro-sam-") && <p>Use a box you drew in a saved µSAM preview.</p>}
        <button type="button" disabled={busy} onClick={() => { onChange([...selected, model]); choose(""); }}>
          {model.declaration ? "Confirm specimen and add" : "Add to grant"}
        </button>
      </>)}
    {selected.length > 0 && <small>Only these checkpoints are shared. The assistant can run them within this grant.</small>}
  </details>;
}
