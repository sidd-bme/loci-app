import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { SquaresIntersect } from "lucide-react";
import type { ResearchChannelDeclaration, ResearchResult, ResearchSource } from "../shared/research-contracts";
import { maskChoiceTitle } from "./result-title";
import "./CellPaintingPanel.css";

import { paintingChannels, paintingRoles as roles } from "../shared/painting-channels";
const roots = new Set(["segmentation", "external-labels", "adaptive-segmentation", "cellpose-segmentation",
  "stardist-nuclei-2d", "instanseg-nuclei-2d", "microsam-box-2d"]);
const model = "deepprofiler-cell-painting-v1";
const layer = "block6a_activation";
const featureCount = 672;
const cropSize = 128;
const overlapHint = "Shares some of the reference crop. Similarity can include the same pixels.";

interface Props {
  source: ResearchSource;
  declarations?: readonly ResearchChannelDeclaration[];
  results: readonly ResearchResult[];
  selected: ResearchResult | null;
  activeLabel: number | null;
  busy: boolean;
  onSelect: (r: ResearchResult) => void;
  onLocate: (label: number) => void;
  onProfile: (r: ResearchResult, channels: number[]) => Promise<unknown>;
  modelSha256: string;
  session?: CellPaintingSession;
}

type Row = { label: number; center_yx: [number, number]; padded_pixels: number; features: number[] };
type Profiles = {
  schema: string; result_id: string; revision_hash: string; source_id: string; source_sha256: string;
  model_id: string; model_sha256: string; layer: string; feature_count: number;
  features_sha256: string; channels: string[]; channel_indices: number[]; total: number; rows: Row[];
};
type Comparison = { data: Profiles; reference: Row };
/** One in-memory comparison per study/source, including while the raw image is detached. */
export type CellPaintingSession = {
  current?: { scope: string; maskId: string; channels: number[]; comparison?: Comparison };
};

function fieldIssue(source: ResearchSource) {
  const meta = source.metadata, level = meta.levels?.[0], d = level?.dimensions, types = meta.channel_dtypes;
  if (source.source_kind !== "native" || source.derivation || source.locator_state || !d || level.index !== 0 ||
      meta.sample_semantics !== "none" || meta.palette || d.s !== 1 || d.c !== 5 || d.z !== 1 || d.t !== 1)
    return "Open a single 2D field with five registered scalar channels.";
  if ([d.x, d.y].some(n => !Number.isSafeInteger(n) || n < 128 || n > 2048))
    return "Use a full field measuring 128–2,048 pixels on each side.";
  if (types?.length !== 5 || !["uint8", "uint16"].includes(types[0]) || !roles.every((_, i) => types[i] === types[0]))
    return "Use five channels of the same type, all uint8 or all uint16.";
  return null;
}

function nuclearMasks(source: ResearchSource, results: readonly ResearchResult[], named: number[]) {
  const d = source.metadata.levels![0].dimensions;
  const records = new Map(results.map(r => [r.id, r]));
  return results.filter(mask => {
    const c = mask.selection?.c;
    if (!Number.isSafeInteger(mask.object_count) || mask.object_count < 2 || mask.object_count > 256 ||
        c === undefined || !Number.isSafeInteger(c) || c < 0 || c >= 5 ||
        (named[0] >= 0 ? c !== named[0] : named.includes(c))) return false;
    let r: ResearchResult | undefined = mask;
    // A saved edit must still refer to the same DNA plane all the way to its producing mask.
    for (let depth = 0; r && depth < 64; depth++) {
      const s = r.selection, shape = r.arrays?.labels?.shape;
      if (r.source_id !== source.id || r.source_sha256 !== source.sha256 || r.review?.disposition === "excluded" ||
          (r.series !== undefined && r.series !== source.metadata.selected_series) ||
          (r.geometry?.axes !== undefined && r.geometry.axes !== "YX") ||
          !s || s.c !== c || s.level !== 0 || s.t !== 0 || s.z !== 0 || s.z_stop !== undefined ||
          s.x !== 0 || s.y !== 0 || s.width !== d.x || s.height !== d.y ||
          !Array.isArray(shape) || shape.length !== 2 || shape[0] !== d.y || shape[1] !== d.x) return false;
      if (r.kind !== "corrected-labels" && r.kind !== "remeasured-labels") return roots.has(r.kind) && r.parent_id == null;
      r = r.parent_id ? records.get(r.parent_id) : undefined;
    }
    return false;
  });
}

async function verify(value: unknown, mask: ResearchResult, channels: number[], modelSha256: string): Promise<Profiles> {
  const p = value as Profiles, s = mask.selection!;
  const invalid = () => new Error("Could not verify these profiles. Check the mask and channels, then try again.");
  if (!p || p.schema !== "loci.cell-painting/v1" || p.result_id !== mask.id || p.revision_hash !== mask.revision_hash ||
      p.source_id !== mask.source_id || p.source_sha256 !== mask.source_sha256 ||
      p.model_id !== model || p.model_sha256 !== modelSha256 || p.layer !== layer || p.feature_count !== featureCount ||
      ![p.source_id, p.result_id].every(id => /^[a-f0-9]{32}$/.test(id)) ||
      ![p.source_sha256, p.revision_hash, p.model_sha256].every(hash => /^[a-f0-9]{64}$/.test(hash)) ||
      !Array.isArray(p.channels) || p.channels.length !== roles.length ||
      !Array.isArray(p.channel_indices) || p.channel_indices.length !== roles.length ||
      !roles.every((role, i) => p.channels[i] === role && p.channel_indices[i] === channels[i]) ||
      p.total !== mask.object_count || !Array.isArray(p.rows) || p.rows.length !== p.total) throw invalid();
  let previous = 0;
  for (const row of p.rows) {
    if (!row || !Number.isSafeInteger(row.label) || row.label <= previous || row.label > 2147483647 ||
        !Array.isArray(row.center_yx) || row.center_yx.length !== 2 ||
        ![s.height, s.width].every((n, i) => Number.isFinite(row.center_yx[i]) && row.center_yx[i] >= 0 && row.center_yx[i] <= n - 1) ||
        !Number.isSafeInteger(row.padded_pixels) || row.padded_pixels < 0 || row.padded_pixels >= cropSize ** 2 ||
        !Array.isArray(row.features) || row.features.length !== featureCount) throw invalid();
    let nonzero = false;
    for (const x of row.features) {
      if (!Number.isFinite(x) || Math.fround(x) !== x) throw invalid();
      if (x !== 0) nonzero = true;
    }
    if (!nonzero) throw invalid();
    previous = row.label;
  }
  const values = new Float32Array(p.total * featureCount);
  p.rows.forEach((row, index) => values.set(row.features, index * featureCount));
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", values));
  if (Array.from(digest, b => b.toString(16).padStart(2, "0")).join("") !== p.features_sha256) throw invalid();
  return p;
}

function initialReference(rows: Row[], mask: ResearchResult, active: number | null) {
  const { height, width } = mask.selection!;
  const distance = ({ center_yx: [y, x] }: Row) => (y - (height - 1) / 2) ** 2 + (x - (width - 1) / 2) ** 2;
  return rows.find(r => r.label === active) ?? [...rows].sort((a, b) =>
    Number(!!a.padded_pixels) - Number(!!b.padded_pixels) || distance(a) - distance(b))[0];
}

function rank({ data, reference }: Comparison) {
  const dot = (a: Row, b: Row) => a.features.reduce((sum, x, i) => sum + x * b.features[i], 0);
  const norm = Math.sqrt(dot(reference, reference));
  return data.rows.filter(r => r.label !== reference.label).map(row => {
    const similarity = dot(reference, row) / (norm * Math.sqrt(dot(row, row)));
    // Both centres are inside the image, so clipping to the field preserves a positive intersection.
    const overlaps = row.center_yx.every((v, i) => Math.abs(v - reference.center_yx[i]) < cropSize);
    return { row, overlaps, cosine: Math.max(-1, Math.min(1, similarity)) };
  }).sort((a, b) => b.cosine - a.cosine || a.row.label - b.row.label);
}

// Only verified identifiers, fixed column names and original numeric values enter the TSV.
function table({ data, reference }: Comparison, matches?: ReturnType<typeof rank>) {
  const binding = [data.source_id, data.source_sha256, data.result_id, data.revision_hash, data.model_id,
    data.model_sha256, data.layer, ...data.channel_indices];
  const fields = (row: Row) => [reference.label, row.label, ...row.center_yx, row.padded_pixels, reference.padded_pixels, ...binding];
  return [
    ["reference_label", "label", "center_y_px", "center_x_px", "padded_pixels", "reference_padded_pixels",
      "source_id", "source_sha256", "mask_id", "mask_revision", "model_id", "model_sha256", "layer",
      ...roles.map(role => role + "_index_0_based"),
      ...(matches ? ["overlaps_reference_crop", "cosine_similarity"] : Array.from({ length: featureCount }, (_, i) => "feature_" + i))],
    ...(matches ? matches.map(({ row, overlaps, cosine }) => [...fields(row), overlaps, cosine])
      : data.rows.map(row => [...fields(row), ...row.features])),
  ].map(columns => columns.map(v => Object.is(v, -0) ? "-0" : v).join("\t")).join("\n");
}

function fieldInputs(source: ResearchSource, results: readonly ResearchResult[], declarations?: readonly ResearchChannelDeclaration[]) {
  const { names, named, issue: conflict } = paintingChannels(source, declarations);
  const issue = fieldIssue(source) ?? conflict;
  const masks = issue ? [] : nuclearMasks(source, results, named);
  return { names, named, masks, issue };
}

export function CellPaintingPanel(props: Props) {
  const { source, results, selected, activeLabel, busy, onSelect, onProfile, onLocate, modelSha256 } = props;
  const { names, named, masks, issue } = useMemo(() => fieldInputs(source, results, props.declarations), [source, results, props.declarations]);
  const [local] = useState<CellPaintingSession>({});
  const session = props.session ?? local;
  const [choice, setChoice] = useState(session.current);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const token = useRef(0);
  const mask = selected
    ? masks.find(r => r.id === selected.id && r.revision_hash === selected.revision_hash &&
      r.source_id === selected.source_id && r.source_sha256 === selected.source_sha256)
    : masks.find(r => r.id === session.current?.maskId) ?? (masks.length === 1 ? masks[0] : undefined);
  const scope = mask && JSON.stringify([source.id, source.sha256, source.metadata.selected_series, names, props.declarations,
    source.metadata.channel_dtypes, modelSha256, mask.id, mask.revision_hash, mask.kind, mask.parent_id,
    mask.selection!.c, mask.selection!.width, mask.selection!.height, mask.object_count, mask.arrays?.labels?.sha256]);
  const current = choice && choice === session.current && choice.scope === scope ? choice : undefined;
  const channels = current?.channels ?? named;
  const comparison = current?.comparison;
  const disabled = busy || pending;
  const complete = new Set(channels).size === roles.length && roles.every((_, i) =>
    Number.isInteger(channels[i]) && channels[i] >= 0 && channels[i] < roles.length &&
    (named[i] < 0 || named[i] === channels[i]));
  const mismatch = mask && channels[0] >= 0 && channels[0] !== mask.selection!.c;

  useLayoutEffect(() => {
    if (session.current?.scope !== scope) delete session.current;
    setChoice(session.current);
    setPending(false);
    setError("");
    return () => { token.current++; };
  }, [session, scope]);

  function remember(indices: number[], next?: Comparison) {
    if (!scope || !mask) return;
    session.current = { scope, maskId: mask.id, channels: indices, comparison: next };
    setChoice(session.current);
    setError("");
  }

  async function profile() {
    if (!mask || disabled || !complete || mismatch) return;
    const request = ++token.current;
    setPending(true);
    setError("");
    try {
      const output = await onProfile(mask, [...channels]);
      if (request !== token.current) return;
      const data = await verify(output, mask, channels, modelSha256);
      if (request !== token.current) return;
      remember(channels, { data, reference: initialReference(data.rows, mask, selected ? activeLabel : null) });
    } catch (e) {
      if (request === token.current) setError(e instanceof Error ? e.message : "Could not compare cells in this field.");
    } finally {
      if (request === token.current) setPending(false);
    }
  }

  if (issue) return <p role="status">{issue}</p>;
  if (!masks.length) return <p>Segment the full field on {named[0] < 0 ? "DNA" : "DNA channel " + (named[0] + 1)} or import a registered mask with 2–256 nuclei.</p>;
  const allNamed = !named.includes(-1);
  return <>
    <label>Nuclear mask
      <select disabled={disabled} value={mask?.id ?? ""} title={mask && maskChoiceTitle(mask)} onChange={event => {
        const target = masks.find(r => r.id === event.target.value);
        if (target) onSelect(target);
      }}>
        {!mask && <option disabled value="">Choose a mask…</option>}
        {masks.map(r => <option key={r.id} value={r.id}>
          {r.object_count} nuclei{named[0] < 0 && ", Ch " + (r.selection!.c + 1)}, {maskChoiceTitle(r)}
          {masks.length > 1 && " (" + r.id.slice(0, 6) + ")"}
        </option>)}
      </select>
    </label>
    {mask && <details className="cell-painting-channels" open={!allNamed && !comparison}>
      <summary>{allNamed ? "Channel mapping" : "Match channels"}
        {!allNamed && <span>{channels.filter(i => i >= 0).length} of 5</span>}
      </summary>
      {allNamed ? <dl className="specialist-grid">
        {roles.map((role, i) => <div key={role}><dt>{role}</dt><dd>Channel {named[i] + 1}</dd></div>)}
      </dl> : <>
        <small>Match the five roles using acquisition records.</small>
        {roles.map((role, i) => <label key={role}>{role}
          <select disabled={disabled || named[i] >= 0} value={channels[i]} onChange={event => {
            const index = Number(event.target.value);
            if (!disabled && named[i] < 0 && (index === -1 || !channels.includes(index))) remember(channels.with(i, index));
          }}>
            <option value={-1}>Choose channel…</option>
            {names.map((name, index) => <option key={index} value={index}
              disabled={channels[i] !== index && channels.includes(index)}>
              {name ? index + 1 + ". " + name : "Channel " + (index + 1)}
            </option>)}
          </select>
        </label>)}
      </>}
    </details>}
    <small className="cell-painting-scope">Compare appearance within this field only. Each {cropSize} × {cropSize} px crop around a nucleus can include nearby cells.</small>
    {mismatch && <p role="status">Choose a mask made from DNA channel {channels[0] + 1} or check the mapping.</p>}
    {error && <p role="alert">{error}</p>}
    {comparison && mask ? <Matches comparison={comparison} busy={disabled}
      selected={selected ? activeLabel : null} onLocate={selected ? onLocate : undefined}
      onShow={() => onSelect(mask)} onReference={reference => remember(channels, { ...comparison, reference })}/>
      : <div className="research-actions">
        <button type="button" className="research-primary" disabled={disabled || !mask || !complete || mismatch}
          onClick={() => void profile()}>{pending ? "Comparing cells…" : "Find similar cells"}</button>
      </div>}
  </>;
}

function Matches({ comparison, busy, selected, onLocate, onShow, onReference }: {
  comparison: Comparison; busy: boolean; selected: number | null;
  onLocate?: (label: number) => void; onShow: () => void; onReference: (row: Row) => void;
}) {
  const { data, reference } = comparison;
  const matches = useMemo(() => rank(comparison), [comparison]);
  const active = matches.findIndex(({ row }) => row.label === selected);
  const picker = useRef<HTMLSelectElement>(null);
  return <div className="cell-painting-results">
    <div className="cell-painting-reference">
      <label>Reference cell
        <select ref={picker} value={reference.label} disabled={busy} onChange={event => {
          const row = data.rows.find(r => r.label === Number(event.target.value));
          if (row) onReference(row);
        }}>
          {data.rows.map(r => <option key={r.label} value={r.label}>
            Cell {r.label}{r.padded_pixels > 0 && " (Zero-padded)"}
          </option>)}
        </select>
      </label>
      {onLocate ? <button type="button" disabled={busy} onClick={() => onLocate(reference.label)}
        aria-label={"Locate reference cell " + reference.label}>Locate</button>
        : <button type="button" disabled={busy} onClick={onShow}>Show masks</button>}
    </div>
    {reference.padded_pixels > 0 &&
      <small>Reference crop has {reference.padded_pixels.toLocaleString()} zero-padded pixels.</small>}
    {matches.some(m => m.overlaps) && <small className="cell-painting-overlap">
      <SquaresIntersect size={15} aria-hidden/>Overlapping crops may share pixels with the reference.
    </small>}
    <div className="research-result-table cell-painting-list" key={reference.label} role="region"
      aria-label="Cell similarities" tabIndex={onLocate && !busy ? undefined : 0}>
      <table aria-label={"Appearance relative to cell " + reference.label}>
        <thead><tr>
          <th scope="col" data-align="numeric">Cell</th>
          <th scope="col" data-align="numeric" aria-sort="descending" title="Cosine similarity to the reference, from −1 to 1">
            Cosine <span aria-hidden>↓</span>
          </th>
          <th scope="col">Crop</th>
        </tr></thead>
        <tbody>{matches.map(({ row, overlaps, cosine }, i) =>
          <tr key={row.label} aria-selected={row.label === selected} onClick={() => { if (!busy) onLocate?.(row.label); }}>
            <td data-align="numeric">
              <button type="button" disabled={busy || !onLocate} aria-label={"Locate cell " + row.label}
                aria-description={overlaps ? overlapHint : undefined}
                tabIndex={i === Math.max(0, active) ? 0 : -1} onKeyDown={event => {
                  const next = event.key === "ArrowDown" ? i + 1 : event.key === "ArrowUp" ? i - 1 :
                    event.key === "Home" ? 0 : event.key === "End" ? matches.length - 1 : null;
                  if (next === null) return;
                  event.preventDefault();
                  event.currentTarget.closest("tbody")?.rows[next]?.querySelector("button")?.focus();
                }}>{row.label}</button>
            </td>
            <td data-align="numeric" title={String(cosine)}>{cosine.toFixed(4)}</td>
            <td title={row.padded_pixels ? row.padded_pixels + " of 16,384 pixels set to zero" : undefined}>
              {row.padded_pixels ? "Zero-padded" : "Full"}
              {overlaps && <span className="cell-painting-overlap" role="img" aria-label="Overlaps the reference crop"
                title={overlapHint}><SquaresIntersect size={15} aria-hidden/></span>}
            </td>
          </tr>)}</tbody>
      </table>
    </div>
    {active >= 0 && <button type="button" disabled={busy} onClick={() => {
      onReference(matches[active].row);
      picker.current?.focus();
    }}>Use cell {selected} as reference</button>}
    <CopyTables key={"copy-" + reference.label} comparison={comparison} matches={matches} busy={busy}/>
  </div>;
}

function CopyTables({ comparison, matches, busy }: {
  comparison: Comparison; matches: ReturnType<typeof rank>; busy: boolean;
}) {
  const [copied, setCopied] = useState("");
  async function copy(features: boolean) {
    try {
      await navigator.clipboard.writeText(table(comparison, features ? undefined : matches));
      setCopied(features ? "Copied 672 features for all " + comparison.data.total + " nuclei" : "Similarities copied");
    } catch { setCopied("Clipboard unavailable"); }
  }
  return <>
    <div className="research-actions">
      <button type="button" disabled={busy} onClick={() => void copy(false)}>Copy similarities</button>
      <button type="button" disabled={busy} onClick={() => void copy(true)}
        title="All nuclei, including the reference, with 672 features per row">Copy features</button>
    </div>
    {copied && <small role="status">{copied}</small>}
  </>;
}
