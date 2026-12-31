import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { ResearchDesktopApi, ResearchResult, ResearchSnapshot } from "../shared/research-contracts";
import { checkedSpatialDensityGroups, checkedSpatialDensityPage, checkedSpatialDensityPreview, checkedSpatialDensitySaved, checkedSpatialDensityStatus, spatialDensityRequestHash,
  type SpatialDensityAggregation, type SpatialDensityGroup, type SpatialDensityInput, type SpatialDensityRequest, type SpatialDensityStatus, type SpatialDensitySummary,
  type SpatialDensityTarget, type SpatialDensityViewSummary } from "../shared/spatial-density-contracts";
import { displayMeasurementUnit } from "./measurement-unit";
import { sourceChoiceLabel } from "./source-browser";
import { RecordedTime } from "./RecordedTime";
import { ScientificNumber } from "./ScientificNumber";
import { PagedTable, type DensityTableProps } from "./SpatialDensityTable";
import { SpatialDensityPlot } from "./SpatialDensityPlot";
import { readDensityPlot } from "./spatial-density-plot";
import "./SpatialDensityPanel.css";

const exactKey = (r: Pick<ResearchResult, "id" | "revision_hash">) => r.id + ":" + r.revision_hash;
const message = (error: unknown) => error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+':\s*/u, "") : "The density report could not be prepared. Retry the operation.";
const unit = (value: string) => displayMeasurementUnit(value).replace("^2", "²");
const reasonLabel: Record<string, string> = { missing_sample_metadata: "Missing sample metadata", missing_biological_replicate: "Donor not declared",
  outside_explicit_stratum: "Outside the selected time / plane", crop_border: "Touches crop border", outside_compartment: "Outside compartment", outside_bands: "Outside supplied bands" };
type View = { summary: SpatialDensityViewSummary; preview: { preview_id: string; preview_hash: string } | null; savedId: string | null; signature: string; status: SpatialDensityStatus | null };
function useFieldName({ results, sources }: ResearchSnapshot) {
  return useMemo(() => {
    const number = new Map<string, number>(), counts = new Map<string, number>();
    for (const r of results) {
      if (r.kind !== "spatial-distance-bands") continue;
      const n = (counts.get(r.source_id) ?? 0) + 1;
      counts.set(r.source_id, n);
      number.set(r.id, n);
    }
    return (result: Pick<ResearchResult, "id" | "source_id">) => {
      const n = number.get(result.id);
      return sourceChoiceLabel(sources, result.source_id) + ", distance bands " + (n ?? result.id.slice(0, 8));
    };
  }, [results, sources]);
}
function fieldGroups(result: ResearchResult, groups: SpatialDensityGroup[]) {
  const objects = (result.spatial as { inputs?: { objects?: { result_id: string; revision_hash: string } } } | undefined)?.inputs?.objects;
  return groups.filter((g) => g.source_available && g.source_id === result.source_id && g.source_sha256 === result.source_sha256 &&
    ((g.result_id === result.id && g.revision_hash === result.revision_hash) || (g.result_id === objects?.result_id && g.revision_hash === objects?.revision_hash)));
}
function viewTarget(view: View): SpatialDensityTarget {
  if (view.savedId) return { report_id: view.savedId };
  if (view.preview) return view.preview;
  throw new Error("The density preview identity is unavailable. Preview again.");
}
async function readInputs(api: ResearchDesktopApi, target: SpatialDensityTarget, summary: SpatialDensityViewSummary, current: () => boolean): Promise<SpatialDensityInput[] | null> {
  if (summary.aggregation.input_snapshots.length === summary.totals.selected_fields) return summary.aggregation.input_snapshots;
  const all: SpatialDensityInput[] = [];
  let offset = 0;
  do {
    if (!current()) return null;
    const page = checkedSpatialDensityPage(await api.execute("spatial_density_query", { ...target, table: "input_snapshots", offset, limit: 100 }), summary, "input_snapshots", offset, 100);
    if (!current()) return null;
    all.push(...page.rows);
    if (page.next_offset === null) break;
    offset = page.next_offset;
  } while (all.length < summary.totals.selected_fields);
  if (all.length !== summary.totals.selected_fields || new Set(all.map((f) => f.result.id)).size !== all.length)
    throw new Error("The report's exact field bindings are incomplete. Reopen the report and retry.");
  return all;
}
function Details({ title, children, defaultOpen = false, onOpen }: { title: ReactNode; children: ReactNode; defaultOpen?: boolean; onOpen?: () => void }) {
  const [open, setOpen] = useState(defaultOpen);
  return <details className="density-details" open={open} onToggle={(e) => { const next = e.currentTarget.open; setOpen(next); if (next) onOpen?.(); }}>
    <summary>{title}</summary>{open && children}
  </details>;
}
function FieldDensities({ inputs, inspect, ...props }: DensityTableProps & {
  inputs: SpatialDensityInput[] | null;
  inspect: (id: string) => ReactNode;
}) {
  const byId = new Map(inputs?.map(input => [input.result.id, input.result]));
  return <PagedTable {...props} enabled={props.enabled && inputs !== null} inputs={inputs ?? undefined}
    table="field_rows" name="Field density measurements"
    headings={["Band", "Count", "Area", "Density"]}
    group={{
      key: r => r.result_id + ":" + r.included_in_donor_pool,
      label: r => {
        const field = byId.get(r.result_id)!;
        const area = unit(field.contract.area_unit);
        return <div className="density-field-context">
          {inspect(r.result_id)}
          <span className="density-context">
            Time {r.selection.t + 1}, plane {r.selection.z + 1}.{" "}
            {r.metadata ? [r.metadata.study, r.metadata.condition, r.metadata.biological_replicate ?? "Donor not declared"].join(", ") : "Missing sample metadata"}.
            {" "}{r.included_in_donor_pool ? "Included in donor pool." : "Excluded from donor pool."}
          </span>
          <span className="density-context">Bands in {unit(field.contract.distance_unit)}, area in {area}, density in objects/{area}.
            {props.summary.aggregation.phenotype_name && " Counts show selected / eligible objects."}</span>
        </div>;
      },
    }}
    renderRow={r => [
      "[" + r.lower + ", " + r.upper + ")",
      r.object_count === r.eligible_object_count && !props.summary.aggregation.phenotype_name
        ? r.object_count
        : <span title="Selected objects / eligible objects">{r.object_count} / {r.eligible_object_count}</span>,
      <ScientificNumber value={r.sampled_area} />,
      r.density === null ? <span title="Density is undefined because the sampled area is zero">No area</span> :
        <ScientificNumber value={r.density} />,
    ]} />;
}

function ReportPlot({ api, view, snapshot, onInspect, disabled, active }: {
  api: ResearchDesktopApi; view: View; snapshot: ResearchSnapshot; onInspect: (result: ResearchResult) => void; disabled: boolean; active: boolean;
}) {
  const [aggregation, setAggregation] = useState<SpatialDensityAggregation | null>(null);
  const [error, setError] = useState(""), [retry, setRetry] = useState(0);
  const targetKey = JSON.stringify(viewTarget(view));
  useEffect(() => {
    if (!active || aggregation) return;
    let current = true; setError("");
    void readDensityPlot(api, viewTarget(view), view.summary, () => current).then((next) => {
      if (current && next) setAggregation(next);
    }).catch((caught) => { if (current) setError(message(caught)); });
    return () => { current = false; };
    // The parent is keyed to an immutable report identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, targetKey, active, aggregation, retry]);
  const inspect = (field: SpatialDensityInput) => {
    const bound = field.result;
    const exact = snapshot.results.find((r) => r.id === bound.id && r.revision_hash === bound.revision_hash &&
      r.source_id === bound.source_id && r.source_sha256 === bound.source_sha256);
    if (!exact) { setError("This exact field revision is unavailable in the study. Restore it before inspecting the plotted donor."); return; }
    setError(""); onInspect(exact);
  };
  return <>
    {!aggregation && !error && <p role="status">Reading complete donor endpoints and exact field bindings…</p>}
    {error && <p role="alert">{error}{!aggregation && <button type="button" disabled={disabled || !active} onClick={() => setRetry((n) => n + 1)}>Retry donor plot</button>}</p>}
    {aggregation && <SpatialDensityPlot aggregation={aggregation} reportHash={view.summary.report_hash} onInspect={inspect} disabled={disabled || !active} />}
  </>;
}
function ReportTables({ api, view, snapshot, onInspect, disabled, active }: {
  api: ResearchDesktopApi; view: View; snapshot: ResearchSnapshot; onInspect: (result: ResearchResult) => void; disabled: boolean; active: boolean;
}) {
  const resultName = useFieldName(snapshot);
  const summary = view.summary, a = summary.aggregation, target = viewTarget(view);
  const distanceUnit = unit(a.contract.distance_unit), areaUnit = unit(a.contract.area_unit), densityUnit = "objects/" + areaUnit;
  const { selected_fields: selected, excluded_fields: excluded } = summary.totals;
  const hasDonors = summary.tables.donor_rows.total > 0;
  const [needInputs, setNeedInputs] = useState(!hasDonors || excluded > 0), [inputs, setInputs] = useState<SpatialDensityInput[] | null>(
    a.input_snapshots.length === summary.totals.selected_fields ? a.input_snapshots : null);
  const [inputError, setInputError] = useState(""), [inputRetry, setInputRetry] = useState(0);
  const targetKey = JSON.stringify(target);
  useEffect(() => {
    if (!active || !needInputs || inputs) return;
    let current = true; setInputError("");
    void readInputs(api, target, summary, () => current).then((next) => { if (current && next) setInputs(next); })
      .catch((caught) => { if (current) setInputError(message(caught)); });
    return () => { current = false; };
    // Target/report changes remount this report body.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, active, targetKey, needInputs, inputs, inputRetry]);
  const band = (index: number) => "[" + a.contract.band_edges[index] + ", " + a.contract.band_edges[index + 1] + ")";
  const number = (value: number | null) => <ScientificNumber value={value} />;
  const inspect = (id: string) => {
    const bound = inputs!.find((f) => f.result.id === id)!.result;
    const exact = snapshot.results.find((r) => r.id === id && r.revision_hash === bound.revision_hash && r.source_id === bound.source_id && r.source_sha256 === bound.source_sha256);
    return <span className="density-field-link">{resultName(bound)}{exact
      ? <button type="button" disabled={disabled} onClick={() => onInspect(exact)}>Inspect exact result</button>
      : <small>Exact revision unavailable in this study</small>}</span>;
  };
  const shared = { api, target, summary, disabled, enabled: active };
  const fields = <FieldDensities {...shared} inputs={inputs} inspect={inspect} />;
  const conditionTable = <PagedTable {...shared} table="condition_rows" name="Condition density summaries"
    group={{ key: r => JSON.stringify([r.study, r.condition]), label: r => <>{r.study}, {r.condition}</> }}
    headings={["Band (" + distanceUnit + ")", "Defined / total donors", "Mean (" + densityUnit + ")", "SD", "Median", "Zero-area donors"]}
    renderRow={r => [band(r.band_index), r.n + " / " + r.n_donors_total, number(r.mean), number(r.sd), number(r.median), r.n_undefined_zero_area]} />;
  return <>
    <p>{a.phenotype_name ?? "All eligible objects"}, time {a.stratum.t + 1}, plane {a.stratum.z + 1}</p>
    {!a.contract.rules.distance_evaluation && <p role="note">Earlier distance calculation. Remeasure before combining with new fields.</p>}
    {inputError && <p role="alert">{inputError} <button type="button" disabled={disabled} onClick={() => setInputRetry(n => n + 1)}>Retry exact field bindings</button></p>}
    {!hasDonors ? <>
      <p>No fields qualify for a donor summary.</p>
      {fields}
      {summary.tables.condition_rows.total > 0 && <Details title="Conditions without donors">{conditionTable}</Details>}
    </> : <>
      <p>{selected} selected {selected === 1 ? "field" : "fields"}, {excluded} excluded from donor pools.</p>
      {conditionTable}
      <Details title="Plot donor comparisons">
        <ReportPlot api={api} view={view} snapshot={snapshot} onInspect={onInspect} disabled={disabled} active={active} />
      </Details>
      <Details title={"Donor counts, sampled areas and densities (" + summary.tables.donor_rows.total + ")"}>
        <p>Counts and sampled areas pool within each donor. Each donor contributes equally to the condition mean. SD requires at least two defined donor densities.</p>
        <PagedTable {...shared} table="donor_rows" name="Donor density endpoints"
          group={{ key: r => JSON.stringify([r.study, r.condition, r.biological_replicate]),
            label: r => <>{r.study}, {r.condition}, {r.biological_replicate}</> }}
          headings={["Band (" + distanceUnit + ")", "Fields", "Count", "Area (" + areaUnit + ")", "Density (" + densityUnit + ")"]}
          renderRow={r => [band(r.band_index), r.n_fields, r.object_count, number(r.sampled_area), r.density === null ? "No area" : number(r.density)]} />
      </Details>
      <Details title={"Field counts and exact result links (" + selected + ")"} onOpen={() => setNeedInputs(true)}>
        {fields}
      </Details>
    </>}
    {a.condition_pair && <Details title={"Paired donors: " + a.condition_pair[1] + " minus " + a.condition_pair[0]} defaultOpen>
      <p>Descriptive differences within the same study and declared donor. No significance test is calculated.</p>
      <PagedTable {...shared} table="paired_summary" name="Paired density summaries"
        group={{ key: r => r.study, label: r => r.study }}
        headings={["Band (" + distanceUnit + ")", "Defined pairs", "Mean difference (" + densityUnit + ")", "SD", "Median"]}
        renderRow={(r) => [band(r.band_index), r.n, number(r.mean), number(r.sd), number(r.median)]} />
      <PagedTable {...shared} table="paired_rows" name="Paired donor differences"
        group={{ key: r => JSON.stringify([r.study, r.biological_replicate]), label: r => <>{r.study}, {r.biological_replicate}</> }}
        headings={["Band (" + distanceUnit + ")", a.condition_pair[0], a.condition_pair[1], "Difference (" + densityUnit + ")"]}
        renderRow={(r) => [band(r.band_index), number(r.left_density), number(r.right_density), r.difference === null ? "No area" : number(r.difference)]} />
      <PagedTable {...shared} table="unmatched_donors" name="Unmatched donors" headings={["Study", "Condition", "Donor", "Reason"]}
        renderRow={(r) => [r.study, r.condition, r.biological_replicate, "Missing paired condition"]} />
    </Details>}
    <Details title="Exclusions and field audit" defaultOpen={summary.totals.excluded_fields > 0} onOpen={() => setNeedInputs(true)}>
      <p>Object exclusions may overlap.{a.phenotype_name && " Phenotype counts use the full sampled band area."}</p>
      <PagedTable {...shared} enabled={active && Boolean(inputs)} inputs={inputs ?? undefined} table="exclusion_audit" name="Density exclusion audit"
        headings={["Field", "Donor-pool status", "Object exclusion reasons"]}
        renderRow={(r) => [inspect(r.result_id), r.reasons.length ? r.reasons.map((reason) => reasonLabel[reason]).join("; ") : "Included",
          Object.entries(r.object_exclusions).map(([reason, n]) => reasonLabel[reason] + ": " + n).join("; ") || "None"]} />
    </Details>
    <Details title="Exact report identity and rules" onOpen={() => setNeedInputs(true)}>
      <p>Created {summary.created_at}, engine {summary.software.engine}</p><code className="density-hash">{summary.report_hash}</code>
      <pre tabIndex={0} aria-label="Density report rules and identities">{JSON.stringify({ contract: a.contract, rules: a.rules, request_sha256: summary.request_sha256,
        inputs: inputs?.map((f) => ({ result_id: f.result.id, revision_hash: f.result.revision_hash, source_id: f.result.source_id, source_sha256: f.result.source_sha256,
          record_sha256: f.result.record_sha256, sample_revision: f.sample?.revision ?? null, phenotype_id: f.phenotype?.id ?? null, phenotype_record_sha256: f.phenotype?.record_sha256 ?? null })) ?? "Reading exact field bindings…" }, null, 2)}</pre>
    </Details>
  </>;
}

export function SpatialDensityPanel({ api, snapshot, active = true, busy = false, onInspect, onSnapshot, onMeasure }: {
  onMeasure?: () => void;
  api: ResearchDesktopApi; snapshot: ResearchSnapshot; active?: boolean; busy?: boolean;
  onInspect: (result: ResearchResult) => void; onSnapshot: (snapshot: ResearchSnapshot | null) => void;
}) {
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]), [phenotype, setPhenotype] = useState(false);
  const [phenotypeName, setPhenotypeName] = useState(""), [groupIds, setGroupIds] = useState<Record<string, string>>({});
  const [stratumKey, setStratumKey] = useState(""), [pair, setPair] = useState(false), [left, setLeft] = useState(""), [right, setRight] = useState("");
  const [groups, setGroups] = useState<SpatialDensityGroup[]>([]), [reports, setReports] = useState<SpatialDensitySummary[]>([]);
  const [catalogError, setCatalogError] = useState(""), [catalogLoading, setCatalogLoading] = useState(false), [catalogTick, setCatalogTick] = useState(0);
  const [view, setView] = useState<View | null>(null), [pending, setPending] = useState("");
  const [error, setError] = useState(""), [notice, setNotice] = useState("");
  const [exportKey, setExportKey] = useState<string | null>(null), [cancelling, setCancelling] = useState(false), [checkingStatus, setCheckingStatus] = useState(false);
  const mounted = useRef(true), generation = useRef(0), inFlight = useRef(false), exportRef = useRef<string | null>(null);
  const activeRef = useRef(active); activeRef.current = active;
  const callbacks = useRef({ onSnapshot }); callbacks.current = { onSnapshot };
  const resultName = useFieldName(snapshot);
  const candidates = snapshot.results.filter((r) => r.kind === "spatial-distance-bands" && r.schema !== "loci.research-result/v2");
  const selected = selectedKeys.map((key) => candidates.find((r) => exactKey(r) === key));
  const exact = selected.filter((r): r is ResearchResult => Boolean(r));
  const strata = [...new Set(exact.filter((r) => r.selection).map((r) => `${r.selection!.t}:${r.selection!.z}`))];
  const chosenStratum = strata.includes(stratumKey) ? { t: Number(stratumKey.split(":")[0]), z: Number(stratumKey.split(":")[1]) } : null;
  const poolSources = new Set(exact.filter(r => chosenStratum && r.selection?.t === chosenStratum.t && r.selection.z === chosenStratum.z)
    .map(r => r.source_id));
  const conditions = [...new Set(snapshot.samples.filter(s => poolSources.has(s.id)).map(s => s.data.condition))].sort();
  const selectedGroups = exact.map((r) => fieldGroups(r, groups).find((g) => `${g.id}:${g.record_sha256}` === groupIds[exactKey(r)]));
  const reason = !selectedKeys.length ? "Choose at least one saved tissue-distance result." : selectedKeys.length > 256 ? "Choose at most 256 fields." :
    selected.length !== exact.length ? "A selected exact revision is unavailable. Clear it or restore it before previewing." :
    !chosenStratum ? "Choose the time and plane to pool." : phenotype && (catalogLoading || catalogError) ? "Load the saved phenotype groups before previewing." :
    phenotype && (!phenotypeName.trim() || selectedGroups.some((g) => !g)) ? "Name the common phenotype and choose one exact saved group for every field." :
    pair && (!conditions.includes(left) || !conditions.includes(right) || left === right) ? "Choose two different declared conditions for the paired comparison." : "";
  const request: SpatialDensityRequest = { fields: exact.map((r, index) => ({ result_id: r.id, revision_hash: r.revision_hash,
    ...(phenotype && selectedGroups[index] ? { phenotype_group_id: selectedGroups[index]!.id, phenotype_record_sha256: selectedGroups[index]!.record_sha256 } : {}) })),
    ...(chosenStratum ? { stratum: chosenStratum } : {}), ...(phenotype ? { phenotype_name: phenotypeName.trim() } : {}), ...(pair ? { condition_pair: [left, right] as [string, string] } : {}) };
  const evidence = JSON.stringify([selectedKeys, exact.map((r) => [r.id, r.revision_hash, r.source_id, r.source_sha256, r.spatial, r.selection]),
    snapshot.samples.filter((s) => exact.some((r) => r.source_id === s.id)), snapshot.sources.filter((s) => exact.some((r) => r.source_id === s.id)).map((s) => [s.id, s.sha256])]);
  const signature = JSON.stringify([request, evidence, phenotype, groupIds, stratumKey, pair, left, right]);
  const live = useRef(signature); live.current = signature;
  const previewCurrent = Boolean(view && !view.savedId && view.signature === signature);
  const stale = Boolean(view && !view.savedId && !previewCurrent);
  const locked = busy || Boolean(pending) || cancelling;
  const setupLocked = busy || cancelling || Boolean(view?.savedId) || Boolean(pending && pending !== "Preparing density preview");
  const statusEpoch = useRef(0);
  const updateStatus = (id: string, status: SpatialDensityStatus) => {
    setView(old => old?.savedId === id ? { ...old, status } : old);
    setReports(old => old.map(report => report.id === id ? { ...report, status } : report));
  };
  const savedEvidence = JSON.stringify([snapshot.samples, snapshot.sources.map((s) => [s.id, s.sha256]), snapshot.results.map((r) => [r.id, r.revision_hash, r.source_sha256])]);
  const job = exportKey ? snapshot.jobs.find((j) => j.request_key === exportKey && j.operation === "spatial_density_export") : null;

  useEffect(() => { mounted.current = true; return () => { mounted.current = false; generation.current++;
    const key = exportRef.current; exportRef.current = null; if (key) void api.cancelDataExport?.(key).catch(() => {});
  }; }, [api]);
  useEffect(() => {
    if (!active) return;
    let current = true; setCatalogLoading(true); setCatalogError("");
    void Promise.all([api.execute("population_group_list", {}), api.execute("spatial_density_list", {})]).then(([groupResponse, reportResponse]) => {
      const nextGroups = checkedSpatialDensityGroups(groupResponse);
      const next = (reportResponse as { reports: SpatialDensitySummary[] })?.reports;
      if (!Array.isArray(next) || next.some((r) => !r || !/^[a-f0-9]{32}$/u.test(r.id) || typeof r.created_at !== "string" ||
          r.phenotype_name !== null && typeof r.phenotype_name !== "string" || !r.stratum || !Number.isSafeInteger(r.stratum.t) || !Number.isSafeInteger(r.stratum.z) || r.stratum.t < 0 || r.stratum.z < 0))
        throw new Error("The saved density report list is invalid. Refresh saved reports.");
      next.forEach((r) => checkedSpatialDensityStatus(r.status));
      if (current) { setGroups(nextGroups); setReports(next); }
    }).catch((caught) => { if (current) setCatalogError(message(caught)); }).finally(() => { if (current) setCatalogLoading(false); });
    return () => { current = false; };
  }, [api, active, catalogTick]);
  useEffect(() => {
    if (!active || !view?.savedId) return;
    const epoch = ++statusEpoch.current;
    const isCurrent = () => statusEpoch.current === epoch;
    setCheckingStatus(true);
    const id = view.savedId, retained = view.summary;
    void api.execute("spatial_density_get", { report_id: id }).then((response) => {
      const next = checkedSpatialDensitySaved(response);
      if (next.report_id !== id || next.summary.report_hash !== retained.report_hash || next.summary.request_sha256 !== retained.request_sha256) throw new Error("The saved density snapshot changed unexpectedly. Reopen the report.");
      if (isCurrent()) updateStatus(id, next.status);
    }).catch((caught) => { if (isCurrent()) { setView((old) => old?.savedId === id ? { ...old, status: null } : old); setError(message(caught)); } })
      .finally(() => { if (isCurrent()) setCheckingStatus(false); });
    return () => { statusEpoch.current++; };
    // A live status refresh never replaces immutable saved report values.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, active, view?.savedId, savedEvidence, catalogTick]);
  useEffect(() => {
    if (!exportKey) return;
    let current = true, reading = false;
    const poll = async () => { if (reading) return; reading = true;
      try { const next = await api.getSnapshot(); if (current && mounted.current) callbacks.current.onSnapshot(next); }
      catch (caught) { if (current) setError(`Could not refresh export status: ${message(caught)}`); }
      finally { reading = false; }
    };
    void poll(); const timer = window.setInterval(() => void poll(), 1000);
    return () => { current = false; window.clearInterval(timer); };
  }, [api, exportKey]);
  const run = async (label: string, work: (current: () => boolean) => Promise<void>) => {
    if (locked || inFlight.current) return;
    inFlight.current = true; const token = ++generation.current, captured = live.current;
    const current = () => mounted.current && activeRef.current && token === generation.current && captured === live.current;
    setPending(label); setError(""); setNotice("");
    try { await work(current); } catch (caught) { if (current()) setError(message(caught)); }
    finally { inFlight.current = false; if (mounted.current && token === generation.current) setPending(""); }
  };
  const preview = () => run("Preparing density preview", async (current) => {
    if (reason) return;
    const requestHash = await spatialDensityRequestHash(request);
    if (!current()) return;
    const response = await api.execute("spatial_density_preview", { ...request });
    if (!current()) return;
    const retained = checkedSpatialDensityPreview(response, request, snapshot, requestHash);
    setView({ summary: retained.summary, preview: { preview_id: retained.preview_id, preview_hash: retained.preview_hash }, savedId: null, signature, status: null });
  });
  const save = () => run("Saving density report", async (current) => {
    if (!previewCurrent || !view?.preview) return;
    const saved = checkedSpatialDensitySaved(await api.execute("spatial_density_save", { ...view.preview }));
    if (saved.summary.report_hash !== view.summary.report_hash || saved.summary.request_sha256 !== view.summary.request_sha256)
      throw new Error("The saved density report differs from the preview. Preview again.");
    if (!current()) return;
    setView({ ...view, summary: saved.summary, preview: null, savedId: saved.report_id, status: saved.status }); setCatalogTick((n) => n + 1);
    const next = await api.getSnapshot(); if (mounted.current) callbacks.current.onSnapshot(next);
  });
  const open = (id: string) => run("Opening saved density report", async (current) => {
    const saved = checkedSpatialDensitySaved(await api.execute("spatial_density_get", { report_id: id }));
    if (saved.report_id !== id) throw new Error("The opened report does not match the selected report.");
    if (current()) setView({ summary: saved.summary, preview: null, savedId: id, status: saved.status, signature: "" });
  });
  const reuse = () => run("Restoring saved density settings", async (current) => {
    if (!view?.savedId) return;
    const a = view.summary.aggregation, inputs = await readInputs(api, { report_id: view.savedId }, view.summary, current);
    if (!current() || !inputs) return;
    setSelectedKeys(inputs.map((f) => exactKey(f.result))); setStratumKey(a.stratum.t + ":" + a.stratum.z);
    setPhenotype(a.phenotype_name !== null); setPhenotypeName(a.phenotype_name ?? "");
    setGroupIds(Object.fromEntries(inputs.flatMap((f) => f.phenotype ? [[exactKey(f.result), f.phenotype.id + ":" + f.phenotype.record_sha256]] : [])));
    setPair(Boolean(a.condition_pair)); setLeft(a.condition_pair?.[0] ?? ""); setRight(a.condition_pair?.[1] ?? "");
    setView(null); setNotice("Saved settings restored. Preview current inputs before saving a new report."); setError("");
  });
  const exportReport = () => run("Exporting density report", async (current) => {
    if (!view?.savedId || !api.planSpatialDensityExport || !api.exportSpatialDensityReport || !api.cancelDataExport) return;
    const key = `scientific-export:${crypto.randomUUID()}`; exportRef.current = key; setExportKey(key);
    try {
      const plan = await api.planSpatialDensityExport(view.savedId, key);
      if (!current() || exportRef.current !== key) return;
      if (plan?.schema !== "loci.spatial-density-export-plan/v1" || plan.report_id !== view.savedId || plan.report_hash !== view.summary.report_hash || !/^[a-f0-9]{64}$/u.test(plan.plan_hash))
        throw new Error("The export plan does not match this saved density report.");
      const status = checkedSpatialDensityStatus(plan.status);
      statusEpoch.current++;
      setCheckingStatus(false);
      updateStatus(plan.report_id, status);
      const receipt = await api.exportSpatialDensityReport(view.savedId, plan.plan_hash, key);
      if (!current() || exportRef.current !== key) return;
      if (!receipt) { setNotice("Destination selection cancelled. The saved report is unchanged."); return; }
      if (receipt.schema !== "loci.spatial-density-export-receipt/v1" || receipt.report_hash !== view.summary.report_hash ||
          typeof receipt.basename !== "string" || !receipt.basename || /[/\\]/u.test(receipt.basename) || !/^[a-f0-9]{64}$/u.test(receipt.manifest_sha256))
        throw new Error("The export receipt does not match this saved report. Check Jobs before retrying.");
      setNotice(`Saved ${receipt.basename}. Exact report values and provenance were exported.`);
      const next = await api.getSnapshot(); if (current()) callbacks.current.onSnapshot(next);
    } finally { if (exportRef.current === key) { exportRef.current = null; if (mounted.current) setExportKey(null); } }
  });
  const cancel = async () => {
    const key = exportRef.current; if (!key || cancelling || !api.cancelDataExport) return;
    setCancelling(true); generation.current++; exportRef.current = null; setExportKey(null); setPending("");
    try { const receipt = await api.cancelDataExport(key); if (mounted.current) setNotice(receipt.cancelled
      ? "Cancellation requested. Check Jobs and the destination before retrying with a fresh export plan."
      : "Cancellation was not confirmed. Check Jobs and the destination before retrying."); }
    catch (caught) { if (mounted.current) setError(`Could not confirm cancellation: ${message(caught)}`); }
    finally { if (mounted.current) setCancelling(false); }
  };
  const reset = () => {
    setView(null); setError(""); setNotice("");
    setSelectedKeys([]); setStratumKey("");
    setPhenotype(false); setPhenotypeName(""); setGroupIds({});
    setPair(false); setLeft(""); setRight("");
  };
  const actions = useRef<HTMLDivElement>(null);
  const reportId = view?.savedId ?? view?.preview?.preview_id;
  useLayoutEffect(() => {
    if (reportId && activeRef.current) actions.current?.scrollIntoView?.({ block: "start" });
  }, [reportId]);

  return <section className="research-panel spatial-density" aria-label="Spatial donor density" aria-busy={Boolean(pending)}>
    {!!reports.length && <details className="density-details"><summary>Saved density reports ({reports.length})</summary>
      <button type="button" disabled={locked || catalogLoading} onClick={() => setCatalogTick((n) => n + 1)}>Refresh saved reports and groups</button>
      <ul className="density-report-list">{reports.map((r) => <li key={r.id}><span>{r.phenotype_name ?? "All eligible objects"}, time {r.stratum.t + 1}, plane {r.stratum.z + 1}<small><RecordedTime value={r.created_at} />{!(view?.savedId === r.id ? view.status ?? r.status : r.status).current && ", Sample metadata changed"}</small></span>
        <button type="button" disabled={locked} aria-label={`Open density report ${r.id}`} onClick={() => void open(r.id)}>Open saved report</button></li>)}</ul>
    </details>}
    {catalogLoading && <p role="status">Reading saved reports and phenotype groups…</p>}
    {catalogError && <p role="alert">{catalogError} <button type="button" disabled={locked || catalogLoading}
      onClick={() => setCatalogTick(n => n + 1)}>Retry</button></p>}
    {!candidates.length && !view?.savedId && <>
      <p>Measure distance bands first. Use object, compartment and boundary masks on the same calibrated plane.</p>
      {onMeasure && <button type="button" disabled={locked} onClick={onMeasure}>Measure tissue distances</button>}
    </>}
    <fieldset className="density-setup" hidden={Boolean(view?.savedId) || !candidates.length} disabled={setupLocked}><legend>Fields and comparison</legend>
      <div className="density-field-choices">{candidates.map((r) => {
        const key = exactKey(r), checked = selectedKeys.includes(key), sample = snapshot.samples.find((s) => s.id === r.source_id)?.data;
        return <div className="density-field-choice" key={key} data-density-result-id={r.id} data-revision-hash={r.revision_hash}>
          <label><input type="checkbox" aria-label={`Density field: ${resultName(r)}`} checked={checked} onChange={(e) => setSelectedKeys((old) => e.target.checked ? [...old, key] : old.filter((value) => value !== key))} />
            <span>{resultName(r)}<small>{sample ? `${sample.study}, ${sample.condition}, ${sample.biological_replicate ?? "Donor not declared"}` : "Missing sample metadata"}</small></span></label>
          {checked && phenotype && <label>Saved phenotype group<select aria-label={`Phenotype group for ${resultName(r)}`} value={groupIds[key] ?? ""} onChange={(e) => setGroupIds((old) => ({ ...old, [key]: e.target.value }))}>
            <option value="">Choose an exact saved group…</option>{fieldGroups(r, groups).map((g) => <option key={g.id} value={`${g.id}:${g.record_sha256}`}>{g.name}, {g.included_count} members</option>)}
          </select></label>}
          <details className="density-details"><summary>Exact field identity</summary><code className="density-hash">{r.id}<br />{r.revision_hash}</code></details>
        </div>;
      })}</div>
      {selected.some((r) => !r) && <button type="button" onClick={() => setSelectedKeys((old) => old.filter((key) => candidates.some((r) => exactKey(r) === key)))}>Clear unavailable fields</button>}
      <label>Time and plane<select aria-label="Density time and plane" value={stratumKey} onChange={(e) => setStratumKey(e.target.value)}>
        <option value="">Choose a time and plane…</option>{strata.map((s) => <option key={s} value={s}>Time {Number(s.split(":")[0]) + 1}, plane {Number(s.split(":")[1]) + 1}</option>)}
      </select></label>
      {strata.length > 1 && <p>Other times and planes stay in the field audit.</p>}
      {(phenotype || selectedGroups.length > 0 && exact.some(r => fieldGroups(r, groups).length > 0)) &&
        <label className="density-check"><input type="checkbox" checked={phenotype} onChange={e => setPhenotype(e.target.checked)} />Count a saved phenotype</label>}
      {phenotype && <><label>Common phenotype name<input aria-label="Density phenotype name" maxLength={256} value={phenotypeName} onChange={(e) => setPhenotypeName(e.target.value)} /></label>
        <p>Choose one saved group for every field. Groups must bind this spatial result or its exact object input.</p></>}
      {(pair || conditions.length > 1) &&
        <label className="density-check"><input type="checkbox" checked={pair} onChange={e => setPair(e.target.checked)} />Compare paired conditions</label>}
      {pair && <div className="density-pair">{([["Left condition", left, setLeft], ["Right condition", right, setRight]] as const).map(([label, value, setter]) =>
        <label key={label}>{label}<select aria-label={`Density ${label.toLowerCase()}`} value={value} onChange={(e) => setter(e.target.value)}><option value="">Choose condition…</option>{conditions.map((c) => <option key={c} value={c}>{c}</option>)}</select></label>)}<p>Difference = right minus left, paired by donor within each study.</p></div>}
    </fieldset>
    {!view?.savedId && !!candidates.length && reason && <p>{reason}</p>}
    {stale && <p className="density-caution" role="status">Settings or source metadata changed. Preview again before saving. The previous preview is hidden.</p>}
    <div className="research-actions density-actions" ref={actions} hidden={!view?.savedId && !candidates.length}>{!view?.savedId ? <><button type="button" className={previewCurrent ? undefined : "research-primary"} disabled={locked || Boolean(reason)} onClick={() => void preview()}>Preview donor density</button>
      <button type="button" title="Save this preview to export it" className={previewCurrent ? "research-primary" : undefined} disabled={locked || !previewCurrent} onClick={() => void save()}>Save density report</button></> : <>
      <button type="button" className="research-primary" disabled={locked || !api.planSpatialDensityExport || !api.exportSpatialDensityReport || !api.cancelDataExport} onClick={() => void exportReport()}>Export density report…</button>
      <button type="button" aria-label="Reuse settings for new preview" disabled={locked} onClick={reuse}>Reuse settings</button>
      <button type="button" disabled={locked} onClick={reset}>New report</button></>}
      {(exportKey || cancelling) && <button type="button" disabled={cancelling} onClick={() => void cancel()}>{cancelling ? "Cancelling…" : "Cancel density export"}</button>}
    </div>
    {view?.savedId && (!api.planSpatialDensityExport || !api.exportSpatialDensityReport || !api.cancelDataExport) && <p>Native density export is unavailable in this app connection.</p>}
    {pending && <p role="status">{pending}{job ? `, ${job.state}` : ""}…</p>}
    {job && Number.isFinite(job.progress) && job.progress >= 0 && job.progress <= 1 && <progress aria-label="Density export progress" max={1} value={job.progress} />}
    {error && <p role="alert">{error}</p>}{notice && <p role="status">{notice}</p>}
    {view && !stale && <section className="density-report" aria-label={view.savedId ? "Saved density report" : "Density preview"}>
      <h3>{view.savedId ? "Saved density report" : "Density preview"}</h3>
      {view.savedId && view.summary.report_schema === "loci.spatial-density-report/v1" &&
        <p>Historical report format. Saved values and export remain available; reuse settings to create a new report.</p>}
      {view.savedId && <div className="density-current-status" role="status"><p>{checkingStatus ? "Checking current sample metadata…" : !view.status ? "Current metadata could not be verified. Saved values remain unchanged." : view.status.current ? "Current sample metadata matches this saved report." : "Sample metadata has changed. Historical report values remain unchanged."}</p>
        {!checkingStatus && view.status && !view.status.current && <ul>{view.status.changes.map((r, i) => {
          const bound = view.summary.aggregation.input_snapshots.find((f) => f.result.id === r.result_id)?.result ?? snapshot.results.find((f) => f.id === r.result_id);
          return <li key={i}>{bound ? resultName(bound) : r.result_id}, sample metadata changed</li>;
        })}</ul>}</div>}
      <ReportTables key={JSON.stringify(viewTarget(view))} api={api} view={view} snapshot={snapshot} onInspect={onInspect} disabled={locked} active={active} />
    </section>}
  </section>;
}
