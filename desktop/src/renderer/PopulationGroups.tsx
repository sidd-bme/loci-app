import { useSavedList } from "./use-saved-list";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ResearchDesktopApi, ResearchResult } from "../shared/research-contracts";
import PopulationChart, { hasLogAxis, type ScatterAxes } from "./PopulationChart";
import type { PopulationResponse } from "./ResearchPopulationExplorer";
import { fullChartView, type ChartView } from "./population-chart-view";
import "./PopulationGroups.css";

export type PopulationHighlight = { result_id: string; revision_hash: string; source_id: string; source_sha256: string; labels: number[]; centroids: Array<{ label: number; centroid_index: number[]; index_axes: string }> };
type Membership = PopulationHighlight & { schema: string; total_count: number; included_count: number; membership_sha256: string; gate_sha256?: string; population_sha256: string; accounting?: { excluded_missing_or_nonfinite_count: number; excluded_nonpositive_log_count: number; excluded_outside_count: number }; gate?: Gate };
type Gate = { kind: "rectangle" | "polygon"; x_metric: string; y_metric: string; x_transform: "linear" | "log10"; y_transform: "linear" | "log10"; bounds?: number[]; vertices?: Array<[number, number]> };
type GroupSummary = { id: string; name: string; definition_kind: string; result_id: string; revision_hash: string; source_id: string; source_sha256: string; included_count: number; source_available?: boolean };
type ActiveGroup = { id: string; name: string; hash: string };
function matchesMembers(value: unknown, membership: Membership) {
  const receipt = value as Membership;
  return receipt?.result_id === membership.result_id && receipt.revision_hash === membership.revision_hash &&
    receipt.source_id === membership.source_id && receipt.source_sha256 === membership.source_sha256 &&
    receipt.schema === membership.schema && receipt.gate_sha256 === membership.gate_sha256 &&
    receipt.population_sha256 === membership.population_sha256 && receipt.membership_sha256 === membership.membership_sha256 && receipt.total_count === membership.total_count &&
    receipt.included_count === membership.included_count && Array.isArray(receipt.labels) &&
    receipt.labels.length === membership.labels.length && receipt.labels.every((label, i) => label === membership.labels[i]);
}
function checkedGroup(value: unknown, membership?: Membership): ActiveGroup {
  const group = value as { id: string; data: { id: string; name: string; receipt: unknown; record_sha256: string } };
  const data = group?.data;
  if (!data || !/^[a-f0-9]{32}$/.test(group.id) || data.id !== group.id || typeof data.name !== "string" ||
      !/^[a-f0-9]{64}$/.test(data.record_sha256) || (membership && !matchesMembers(data.receipt, membership)))
    throw new Error("The saved group does not match the highlighted objects. Reopen the group.");
  return { id: group.id, name: data.name, hash: data.record_sha256 };
}
export function checkedMembership(value: unknown, result: ResearchResult): Membership {
  const receipt = value as Membership;
  if (!receipt || receipt.result_id !== result.id || receipt.revision_hash !== result.revision_hash || receipt.source_id !== result.source_id || receipt.source_sha256 !== result.source_sha256 ||
    !Number.isSafeInteger(receipt.total_count) || receipt.total_count !== result.object_count || receipt.total_count < 0 || receipt.total_count > 100000 || !Number.isSafeInteger(receipt.included_count) || receipt.included_count < 0 ||
    receipt.included_count > receipt.total_count || !Array.isArray(receipt.labels) || receipt.labels.length !== receipt.included_count ||
    receipt.labels.some((label, index) => !Number.isSafeInteger(label) || label < 1 || label > 0xffffffff || index > 0 && label <= receipt.labels[index - 1]) ||
    !/^[a-f0-9]{64}$/.test(receipt.population_sha256) ||
    (receipt.schema === "loci.population-gate/v1" ? !/^[a-f0-9]{64}$/.test(receipt.gate_sha256 ?? "") : receipt.schema !== "loci.population-combination/v1") ||
    !/^[a-f0-9]{64}$/.test(receipt.membership_sha256) || !Array.isArray(receipt.centroids) || receipt.centroids.length !== receipt.labels.length ||
    receipt.centroids.some((row, index) => row.label !== receipt.labels[index] || !["YX", "ZYX"].includes(row.index_axes) || row.centroid_index.length !== row.index_axes.length || row.centroid_index.some((coordinate) => !Number.isFinite(coordinate))))
    throw new Error("Group membership does not match the exact result revision. Reevaluate the gate.");
  return receipt;
}
function parsePoints(text: string): Array<[number, number]> {
  if (!text.trim()) return [];
  const lines = text.trim().split(/\n/);
  if (lines.length > 64) throw new Error("Use at most 64 polygon vertices.");
  return lines.map((line) => {
    const pair = line.trim().split(/[\s,]+/);
    if (pair.length !== 2 || pair.some((value) => !value.trim() || !Number.isFinite(Number(value)))) throw new Error("Enter one finite X, Y pair per line.");
    return [Number(pair[0]), Number(pair[1])];
  });
}
const textPoints = (points: Array<[number, number]>) => points.map((point) => point.join(", ")).join("\n");
export function PopulationGroups({ api, result, data, disabled, selectedLabel, onSelect, onLocate, onHighlight, onEnlarge, view, onViewChange, scatterAxes, onAxesChange }: {
  api: ResearchDesktopApi; result: ResearchResult; data: PopulationResponse; disabled: boolean; selectedLabel: number | null;
  view: ChartView; onViewChange: (view: ChartView) => void;
  scatterAxes: ScatterAxes; onAxesChange: (axes: ScatterAxes) => void;
  onEnlarge?: (labels?: ReadonlySet<number>) => void;
  onSelect: (label: number) => void; onLocate?: () => void; onHighlight?: (membership: PopulationHighlight | null) => void;
}) {
  const [open, setOpen] = useState(false);
  const [tool, setTool] = useState<"inspect" | "rectangle" | "polygon">("inspect");
  const [bounds, setBounds] = useState(["", "", "", ""]), [polygon, setPolygon] = useState("");
  const [evaluated, setEvaluated] = useState<Membership | null>(null);
  const [selectedGroups, setSelectedGroups] = useState<string[]>([]), [name, setName] = useState("");
  const [pending, setPending] = useState(false), [error, setError] = useState("");
  const [activeGroup, setActiveGroup] = useState<ActiveGroup | null>(null);
  const generation = useRef(0), mounted = useRef(true);
  const scope = JSON.stringify([result.id, result.revision_hash, result.source_id, result.source_sha256, data.query.x_metric, data.query.y_metric, tool, scatterAxes, bounds, polygon]);
  const liveScope = useRef(scope); if (liveScope.current !== scope) { liveScope.current = scope; generation.current++; }
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++; }; }, []);
  const highlightRef = useRef(onHighlight); highlightRef.current = onHighlight;
  const clearHighlight = () => { setEvaluated(null); setActiveGroup(null); highlightRef.current?.(null); };
  useEffect(clearHighlight, [scope]);
  useEffect(() => {
    setBounds(["", "", "", ""]); setPolygon(""); setTool("inspect"); setError("");
  }, [data.query.x_metric, data.query.y_metric, result.id, result.revision_hash, result.source_id, result.source_sha256]);
  useEffect(() => { setSelectedGroups([]); setName(""); }, [result.id, result.revision_hash, result.source_id, result.source_sha256]);
  const readGroups = useCallback(async () => {
    const output = await api.execute("population_group_list", {}) as { groups: GroupSummary[] };
    if (!Array.isArray(output.groups) || output.groups.some(group => !group || typeof group.id !== "string" || typeof group.name !== "string"))
      throw new Error("Invalid group list.");
    return output.groups;
  }, [api]);
  const { items: groups, status: groupStatus, refresh } = useSavedList(open, readGroups);
  const getGate = (): Gate => {
    if (!data.query.x_metric || !data.query.y_metric || tool === "inspect") throw new Error("Choose a rectangle or polygon gate first.");
    const gate: Gate = { kind: tool, x_metric: data.query.x_metric, y_metric: data.query.y_metric, x_transform: scatterAxes.x, y_transform: scatterAxes.y };
    if (tool === "rectangle") {
      if (bounds.some((value) => !value.trim() || !Number.isFinite(Number(value)))) throw new Error("Enter four finite rectangle bounds or drag a rectangle.");
      gate.bounds = bounds.map(Number);
      if (gate.bounds[0] > gate.bounds[1] || gate.bounds[2] > gate.bounds[3]) throw new Error("Minimum bounds must not exceed maxima.");
    } else { gate.vertices = parsePoints(polygon); if (gate.vertices.length < 3) throw new Error("Use at least three polygon vertices."); }
    return gate;
  };
  const operate = async (work: (current: () => boolean) => Promise<void>) => {
    if (pending || disabled) return;
    const token = ++generation.current, captured = scope; setPending(true); setError("");
    const current = () => mounted.current && token === generation.current && captured === liveScope.current;
    try { await work(current); } catch (caught) { if (current()) setError(caught instanceof Error ? caught.message : "Group operation failed. Retry the gate."); }
    finally { if (mounted.current) setPending(false); }
  };
  const binding = { result_id: result.id, revision_hash: result.revision_hash };
  const show = (membership: Membership, group: ActiveGroup | null = null) => {
    setEvaluated(membership);
    setActiveGroup(group);
    highlightRef.current?.(membership);
  };
  const evaluate = () => operate(async current => {
    const value = await api.execute("population_gate_evaluate", { ...binding, gate: getGate(), include_centroids: true });
    if (current()) show(checkedMembership(value, result));
  });
  const highlightGroup = async (id: string, current: () => boolean, expected?: ActiveGroup) => {
    const value = await api.execute("population_group_get", { ...binding, group_id: id, include_centroids: true }) as { group: unknown; membership: unknown };
    if (!current()) return;
    const membership = checkedMembership(value.membership, result);
    const group = checkedGroup(value.group, membership);
    if (group.id !== id || (expected && group.hash !== expected.hash))
      throw new Error("The saved group changed. Reopen the group and check the result.");
    show(membership, group);
  };
  const load = (id: string) => operate(current => highlightGroup(id, current));
  const save = () => operate(async current => {
    if (!canSaveGate || !evaluated || !name.trim()) throw new Error("Evaluate a gate and enter a group name before saving.");
    const value = await api.execute("population_group_save", { ...binding, name: name.trim(), gate: getGate(), membership_sha256: evaluated.membership_sha256 });
    if (!current()) return;
    setActiveGroup(checkedGroup(value, evaluated));
    setName("");
    await refresh();
  });
  const createGroup = (input: { group: GroupSummary } | { mode: "union" | "intersection" | "unclassified" }) => operate(async current => {
    if (!name.trim()) throw new Error("Enter a name for this group.");
    const fields = { ...binding, name: name.trim() };
    const value = "group" in input
      ? await api.execute("population_gate_apply", { ...fields, group_id: input.group.id })
      : await api.execute("population_group_combine", { ...fields, group_ids: selectedGroups, mode: input.mode });
    if (!current()) return;
    const saved = checkedGroup(value);
    // A new group can have different members. Release the prior highlight and
    // fetch centroids from the saved revision before offering its download.
    clearHighlight();
    setName("");
    await refresh();
    if (!current()) return;
    try { await highlightGroup(saved.id, current, saved); }
    catch { throw new Error(`Saved “${saved.name}”. Select Highlight to retry loading its members.`); }
  });
  const highlightedLabels = useMemo(() => evaluated ? new Set(evaluated.labels) : undefined, [evaluated]);
  const canSaveGate = tool !== "inspect" && evaluated !== null && !activeGroup;
  const reusable = groups.filter(group => group.result_id !== result.id && group.definition_kind === "gate");
  let vertices: Array<[number, number]> = [];
  try { vertices = tool === "polygon" ? parsePoints(polygon) : bounds.every((value) => value.trim() && Number.isFinite(Number(value))) ? [[Number(bounds[0]), Number(bounds[2])], [Number(bounds[1]), Number(bounds[3])]] : []; } catch { /* Numeric draft stays visible until explicitly evaluated. */ }
  const download = () => operate(async (current) => {
    if (!evaluated) throw new Error("Highlight a group or evaluate a gate to download its members.");
    const id = activeGroup?.id;
    const output = await api.execute(id ? "population_group_export" : "population_gate_export", id
      ? { ...binding, group_id: id } : { ...binding, gate: getGate(), membership_sha256: evaluated?.membership_sha256 }) as { json: string };
    if (typeof output.json !== "string") throw new Error("The exact export record is missing. Retry the export.");
    const parsed = JSON.parse(output.json);
    if (activeGroup) {
      const downloadGroup = checkedGroup(parsed, evaluated);
      if (downloadGroup.id !== activeGroup.id || downloadGroup.hash !== activeGroup.hash)
        throw new Error("The saved group has changed. Highlight it again before downloading.");
    } else if (!matchesMembers(parsed, evaluated)) {
      throw new Error("The export differs from the current gate. Reevaluate the gate before downloading.");
    }
    if (!current()) return;
    const url = URL.createObjectURL(new Blob([output.json], { type: "application/json" }));
    const anchor = document.createElement("a"); anchor.href = url; anchor.download = "loci-population-group.json"; anchor.click(); setTimeout(() => URL.revokeObjectURL(url), 0);
  });
  const ownGroups = groups.filter((group) => group.result_id === result.id && group.revision_hash === result.revision_hash && group.source_id === result.source_id && group.source_sha256 === result.source_sha256);
  return <div className="population-groups">
    <PopulationChart kind="scatter" data={data} view={view} onViewChange={onViewChange} scatterAxes={scatterAxes}
      selectedLabel={selectedLabel} onSelect={onSelect} onLocate={onLocate} disabled={disabled || pending}
      action={<button type="button" className="population-groups-toggle" aria-expanded={open} onClick={() => setOpen((value) => !value)}>Axes, gates &amp; groups</button>}
      onEnlarge={onEnlarge && (!open || tool === "inspect") ? () => onEnlarge(highlightedLabels) : undefined}
      highlightedLabels={highlightedLabels}
      gateDrawing={open && tool !== "inspect" ? { kind: tool, vertices, onVertices: (next) => { if (tool === "polygon") setPolygon(textPoints(next)); else if (!next.length) setBounds(["", "", "", ""]); else if (next.length === 2) setBounds([Math.min(next[0][0], next[1][0]), Math.max(next[0][0], next[1][0]), Math.min(next[0][1], next[1][1]), Math.max(next[0][1], next[1][1])].map(String)); } } : null}>
      {open && <div className="population-gate-toolbar">
        <label>Interaction<select aria-label="Population gate tool" value={tool} onChange={(event) => setTool(event.target.value as typeof tool)} disabled={pending}><option value="inspect">Select objects</option><option value="rectangle">Rectangle gate</option><option value="polygon">Polygon gate</option></select></label>
        {(["x", "y"] as const).map((axis) => <label key={axis}>{axis.toUpperCase()} axis<select aria-label={`Relationship ${axis.toUpperCase()} scale`} value={scatterAxes[axis]} disabled={pending} onChange={(event) => {
          onAxesChange({ ...scatterAxes, [axis]: event.target.value }); setBounds(["", "", "", ""]); setPolygon(""); onViewChange(fullChartView());
        }}><option value="linear">Linear</option><option value="log10">log10</option></select></label>)}
      </div>}
    </PopulationChart>
    {open && <section aria-label="Population gates and groups" className="population-group-editor" aria-busy={pending}>
      <div className="population-gate-panel">
        {pending && <p role="status">Evaluating exact population…</p>}
        {error && <p role="alert">{error}</p>}
        {evaluated && <p role="status" className="population-gate-status">
          <strong>Full revision{activeGroup && `, ${activeGroup.name}`}</strong>
          <span className="population-gate-count">{evaluated.included_count.toLocaleString()} of {evaluated.total_count.toLocaleString()} objects highlighted.</span>
          <button type="button" disabled={pending} onClick={clearHighlight}>Clear highlight</button>
        </p>}
        {evaluated?.accounting && <p className="population-note">
          {evaluated.accounting.excluded_outside_count.toLocaleString()} outside, {evaluated.accounting.excluded_missing_or_nonfinite_count.toLocaleString()} missing or non-finite
          {(hasLogAxis(scatterAxes) || evaluated.accounting.excluded_nonpositive_log_count > 0) && `, ${evaluated.accounting.excluded_nonpositive_log_count.toLocaleString()} nonpositive on log axes`}.
        </p>}
        {tool !== "inspect" && <div className="population-gate-draft">
          <p className="population-note">Includes edges. Checks every eligible object, even outside the current filters or view.</p>
          {tool === "rectangle" ? <div className="population-gate-bounds">
            {["X minimum", "X maximum", "Y minimum", "Y maximum"].map((label, index) => <label key={label}>
              {label}{scatterAxes[index < 2 ? "x" : "y"] === "log10" && " (log10)"}
              <input aria-label={`Gate ${label}`} inputMode="decimal" value={bounds[index]} disabled={pending}
                onChange={(event) => setBounds((old) => old.map((value, at) => at === index ? event.target.value : value))} />
            </label>)}
          </div> : <label>Polygon vertices (X, Y in plot units, one pair per line)
            <textarea aria-label="Gate polygon vertices" value={polygon} rows={4} disabled={pending} onChange={(event) => setPolygon(event.target.value)} />
          </label>}
          <div className="population-actions">
            <button type="button" disabled={disabled || pending} onClick={() => void evaluate()}>Evaluate gate on all objects</button>
            <button type="button" disabled={pending} onClick={() => { setBounds(["", "", "", ""]); setPolygon(""); }}>Clear gate draft</button>
          </div>
        </div>}
      </div>
      <div className="population-group-outcome">
        {(canSaveGate || selectedGroups.length > 0 || reusable.length > 0) && <div className="population-group-name">
          <label>Group name<input aria-label="Population group name" value={name} maxLength={128} disabled={pending} onChange={(event) => setName(event.target.value)} /></label>
          {canSaveGate && <button type="button" disabled={disabled || pending || !name.trim()} onClick={() => void save()}>Save fixed group &amp; gate</button>}
        </div>}
        {canSaveGate && <p className="population-note">Saved groups stay with this revision. Corrections leave the original membership intact.</p>}
        {evaluated && <button type="button" disabled={disabled || pending} onClick={() => void download()}>Download exact membership record</button>}
        {groupStatus === "loading" ? <p role="status" className="population-note">Loading named groups…</p> :
          groupStatus === "failed" ? <p role="alert">Could not read saved groups. <button type="button" disabled={pending || disabled} onClick={() => void refresh()}>Retry groups</button></p> :
          ownGroups.length > 0 ? <ul className="population-group-list">{ownGroups.map((group) => <li key={group.id}>
          <label>
            <input type="checkbox" aria-label={`Combine group ${group.name}`} checked={selectedGroups.includes(group.id)}
              disabled={disabled || pending || group.source_available === false}
              onChange={(event) => setSelectedGroups((old) => event.target.checked ? [...old, group.id] : old.filter((id) => id !== group.id))} />
            {group.name}, {group.included_count.toLocaleString()}{group.source_available === false ? " (source unavailable)" : ""}
          </label>
          <button type="button" disabled={disabled || pending || group.source_available === false} onClick={() => void load(group.id)}>Highlight {group.name}</button>
        </li>)}</ul> : tool === "inspect" && !pending && <p className="population-note">No named groups on this revision yet.</p>}
        {groupStatus === "ready" && selectedGroups.length > 0 && <>
          <div className="population-actions">{(["union", "intersection", "unclassified"] as const).map((mode) =>
            <button type="button" key={mode} disabled={disabled || pending || !name.trim()} onClick={() => void createGroup({ mode })}>Save {mode}</button>)}</div>
          <p className="population-note">Groups may overlap. Union includes any selected group, intersection all, and unclassified the remaining objects outside the union.</p>
        </>}
        {reusable.length > 0 && <details>
          <summary>Apply a saved gate to this result</summary>
          {reusable.map((group) => <button type="button" key={group.id} disabled={pending || disabled || !name.trim()}
            onClick={() => void createGroup({ group })}>Apply {group.name} as new group</button>)}
        </details>}
      </div>
    </section>}
  </div>;
}
