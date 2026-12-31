import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import type { AnnData, Observation } from "../shared/molecular";
import { LocateFixed } from "lucide-react";
import type { MolecularWindowApi, MolecularStudy } from "../shared/molecular";
import type { CytAssistSection } from "../shared/cytassist";
import { SectionImage } from "./CytAssistComparison";
import { buildCytAssistSpotOverlay, loadAllCytAssistGenePages, sectionMatchesSource, type LoadedCytAssistGene } from "./cytassist-overlay";
import { displayMolecularId, keepMolecularRowVisible } from "./molecular-row";
import { MarkerPicker } from "./MarkerPicker";
import { MolecularPlot } from "./MolecularPlot";
import { sanitizeRendererError } from "./ContextHelp";

function explain(error: unknown) {
  return sanitizeRendererError(error instanceof Error ? error.message : "Could not read the selected data.");
}

function sectionLabel(section: CytAssistSection) {
  return `${section.section_id} (${section.library_id})`;
}

function format(x: number) {
  return Number.isInteger(x) ? x.toLocaleString() : Number(x.toPrecision(6)).toString();
}

export function mapSection(obs: Observation[], section: CytAssistSection, gene: LoadedCytAssistGene,
  registered: CytAssistSection[] = [section]) {
  if (gene.sectionRecordId !== section.id || gene.sourceSha256 !== section.source_sha256 ||
    gene.sourceId !== section.source_id || gene.state !== "measured") {
    throw new Error("This exact feature ID is unavailable in the registered section.");
  }
  const spots = new Map(gene.rows.filter(s => s.state === "measured").map(row => [row.barcode, row]));
  const rows = new Map<string, number>();
  const ambiguous = registered.some(s => s.library_id === section.library_id && s.id !== section.id);
  obs.forEach((o,i) => {
    if (o.library !== section.library_id || (o.section !== null && o.section !== section.section_id)) return;
    if (o.section === null && ambiguous) throw new Error("This library has multiple sections. Supply obs.section_id to distinguish them.");
    if (o.sample !== null && o.sample !== section.sample_id) throw new Error("Sample ID differs from the registered section.");
    if (rows.has(o.barcode)) throw new Error("The same barcode occurs twice in this section. Check the observation IDs.");
    if (!spots.has(o.barcode)) throw new Error("A barcode is absent or off tissue in this section. Check the library and barcode columns.");
    rows.set(o.barcode, i);
  });
  if (!rows.size) throw new Error("No observations match this section’s library and section IDs.");
  return { rows, spots };
}

export function AnnDataView({ api, data, snapshot }: {
  api: MolecularWindowApi; data: AnnData; snapshot: MolecularStudy | null;
}) {
  const [matrix, setMatrix] = useState(data.matrices[0]);
  const axis = matrix === "raw/X" ? data.raw_features : data.features;
  const [feature, setFeature] = useState(axis[0].id);
  const chosen = axis.find(f => f.id === feature);
  const [embedding, setEmbedding] = useState(Object.keys(data.embeddings)[0]);
  const [revealError, setRevealError] = useState("");
  const [findError, setFindError] = useState("");
  const [showSpots, setShowSpots] = useState(true);
  const [link, setLink] = useState("");
  const [linkedView, setLinkedView] = useState<"tissue" | "plot">("tissue");
  const [sample, setSample] = useState("");
  const [query, setQuery] = useState("");
  const [current, setCurrent] = useState<number | null>(null);
  const [brush, setBrush] = useState<Set<number> | null>(null);
  const [manualPage, setPage] = useState<number | null>(null);
  const [descending, setDescending] = useState(true);
  const observations = data.observations;
  const samples = useMemo(() => [...new Set(observations.flatMap(o => o.sample === null ? [] : [o.sample]))].sort(), [observations]);
  const studyScope = data.token;
  const request = useMemo(() => ({ token: data.token, matrix, feature }), [data, matrix, feature]);
  const [response, setResponse] = useState<{ request: typeof request; values?: number[]; error?: string }>();
  const values = response?.request === request ? response.values : undefined;
  const problem = response?.request === request ? response.error : undefined;
  useEffect(() => {
    if (!chosen) return;
    let alive = true;
    void api.readMarker(request).then(values => {
      if (alive) setResponse({ request, values });
    }).catch(error => { if (alive) setResponse({ request, error: explain(error) }); });
    return () => { alive = false; };
  }, [api, request, chosen]);
  const registered = snapshot?.sections;
  const sections = useMemo(() => registered?.filter(s => observations.some(o =>
    o.library === s.library_id && (o.section === null || o.section === s.section_id))) ?? [],
    [observations, registered]);
  const section = sections.find(s => s.id === link);
  const source = snapshot?.sources.find(s => s.id === section?.source_id) ?? null;
  const linkKey = useMemo(() => ({ section, feature: chosen?.id, source, registered }), [section, chosen?.id, source, registered]);
  const [linked, setLinked] = useState<{
    key: typeof linkKey; loaded?: { gene: LoadedCytAssistGene; map: ReturnType<typeof mapSection> }; error?: string;
  }>();
  const tissue = linked?.key === linkKey ? linked.loaded : undefined;
  const linkError = linked?.key === linkKey ? linked.error : undefined;
  useEffect(() => {
    if (!section || !linkKey.feature) return;
    if (!sectionMatchesSource(section, source)) {
      setLinked({ key: linkKey, error: "Relink the registered tissue image before comparing values." }); return;
    }
    let alive = true;
    void loadAllCytAssistGenePages({ section, featureId: linkKey.feature, studyScope,
      fetchPage: request => api.getCytAssistGene(request), isCurrent: () => alive }).then(gene => {
        if (!alive || !gene) return;
        setLinked({ key: linkKey, loaded: { gene, map: mapSection(observations, section, gene, linkKey.registered) } });
      }).catch(e => { if (alive) setLinked({ key: linkKey, error: explain(e) }); });
    return () => { alive = false; };
  }, [api, linkKey, observations, section, source, studyScope]);

  // Row indices belong to this file (the workspace keys the view by token).
  // Validate the whole section first, then project the original brush onto it.
  const rows = useMemo(() => {
    const indices = tissue ? [...tissue.map.rows.values()] : observations.map((_, i) => i);
    return sample ? indices.filter(i => observations[i].sample === sample) : indices;
  }, [tissue, observations, sample]);
  // Only suppress a repeated section prefix when the barcode reconstructs every exact ID.
  const showBarcode = useMemo(() => !!section && !!tissue && rows.every(i => {
    const o = observations[i];
    return o.id === section.section_id + ":" + o.barcode;
  }), [section, tissue, observations, rows]);
  const included = useMemo(() => brush ? rows.filter(i => brush.has(i)) : rows, [brush, rows]);
  const search = query.trim().toLowerCase();
  const matchesSearch = (i: number) => !search || [observations[i].id, observations[i].barcode].some(s => s.toLowerCase().includes(search));
  const matches = included.filter(matchesSearch);
  if (values) matches.sort((i,j) => (descending ? -1 : 1) * (values[i]-values[j]) || i-j);
  const focusIndex = current === null ? -1 : matches.indexOf(current);
  const focus = focusIndex < 0 ? null : current;
  const focusRow = focus === null ? null : observations[focus];
  useEffect(() => setRevealError(""), [focusRow, section, request]);
  const group = new Map<string, number[]>();
  if (values) for (const i of included) {
    const key = observations[i].sample ?? "No sample ID";
    const v = group.get(key) ?? [];
    v.push(values[i]); group.set(key,v);
  }
  const perPage = 12;
  const page = manualPage === null ? Math.floor(Math.max(0, focusIndex) / perPage)
    : Math.min(manualPage, Math.max(0, Math.ceil(matches.length / perPage) - 1));
  const offset = page * perPage;
  const choose = (i: number) => {
    setCurrent(i);
    setPage(null);
    if (!matchesSearch(i)) setQuery("");
    if (brush && !brush.has(i)) setBrush(null);
  };
  const select = (next: Set<number> | null) => {
    setBrush(next); setPage(null);
    if (current !== null && !next?.has(current)) setCurrent(null);
  };
  const linkSection = (id: string) => {
    setLink(id); setLinkedView("tissue"); setShowSpots(true); setPage(null);
  };
  const find = snapshot?.find;
  const findSpot = useEffectEvent(() => {
    setFindError("");
    if (!find || "error" in find) return;
    if (!axis.some(f => f.id === find.feature)) {
      setFindError("The gene is missing from this matrix. Choose a different matrix and locate the spot again.");
      return;
    }
    const index = observations.findIndex(o => o.id === find.observation);
    if (index < 0 || !sections.some(s => s.id === find.section)) return;
    linkSection(find.section);
    if (sample && observations[index].sample !== sample) setSample("");
    setFeature(find.feature);
    choose(index);
  });
  useEffect(() => { findSpot(); }, [find]);

  const overlay = useMemo(() => {
    if (!section || !tissue || !source || !chosen) return null;
    const base = buildCytAssistSpotOverlay({ section, source, gene: tissue.gene, studyScope,
      expectedFeatureId: chosen.id, scaleMax: tissue.gene.maxUmi, showExcluded: false,
      opacity: 0.83, transform: "linear", selectedBarcode: focusRow?.barcode ?? null });
    if (!base) return null;
    const visible = new Set(included);
    return { ...base, revealSelection: focusRow ?? undefined, spots: base.spots.filter(spot => {
      const i = tissue.map.rows.get(spot.barcode);
      return i !== undefined && visible.has(i);
    }) };
  }, [section, tissue, source, focusRow, included, chosen, studyScope]);

  const ready = values && (!section || tissue);
  const count = included.length.toLocaleString();
  const selection = brush && (tissue ? `${count} of ${brush.size.toLocaleString()} selected mapped`
    : included.length === brush.size ? `${count} selected` : `${count} of ${brush.size.toLocaleString()} selected in sample`);
  const searchBox = useRef<HTMLInputElement>(null);
  const activeRow = useRef<HTMLButtonElement>(null);
  useEffect(() => keepMolecularRowVisible(activeRow.current), [focus, page, descending, ready, query, included]);
  return <>
    <div className="mol-toolbar">
      <MarkerPicker key={matrix} features={axis} chosen={chosen}
        onChange={id => { setFeature(id); setPage(null); setFindError(""); }}/>
      <label>Matrix<select className="mol-matrix" value={matrix} title={matrix} onChange={e => {
        setMatrix(e.target.value); setPage(null); setFindError("");
      }}>{data.matrices.map(m => <option key={m}>{m}</option>)}</select></label>
      {samples.length > 0 && (!section || sample) && <label>Sample<select value={sample} onChange={e => {
        setSample(e.target.value); setPage(null);
      }}><option value="">All samples</option>{samples.map(s => <option key={s} value={s}>{displayMolecularId(s)}</option>)}</select></label>}
      {!!sections.length && <label>Link tissue<select className="mol-link" value={link}
        title={section && sectionLabel(section)} onChange={e => linkSection(e.target.value)}>
        <option value="">No image</option>{sections.map(s =>
        <option key={s.id} value={s.id}>{sectionLabel(s)}</option>)}</select></label>}
      {!sections.length && <span className="mol-hint">{(snapshot
        ? "No matching registered library. Check obs.library_id and the section ID."
        : "Open this file in a study with a registered CytAssist section to link tissue.")}</span>}
    </div>
    {findError && <div role="alert" className="mol-notice">
      {findError}<button type="button" onClick={() => setFindError("")}>Dismiss</button>
    </div>}
    {linkError && <div role="alert" className="mol-notice">
      <span>{linkError}</span>
      <button type="button" onClick={() => linkSection("")}>Continue without tissue</button>
    </div>}
    {!chosen ? <p role="alert" className="mol-message">
      Feature ID {displayMolecularId(feature)} is missing from {matrix}. Choose a feature or switch back to the previous matrix.
    </p> : linkError ? null : problem ? <p role="alert" className="mol-message">{problem}</p> :
    <div className="mol-grid" data-linked={!!section} data-view={section && linkedView}
      data-marker={ready ? chosen.id : undefined} data-matrix={ready ? matrix : undefined}>
      {section && <div className="mol-view" role="group" aria-label="View beside observations">
        <button type="button" aria-pressed={linkedView === "tissue"} onClick={() => setLinkedView("tissue")}>Tissue</button>
        <button type="button" aria-pressed={linkedView === "plot"} onClick={() => setLinkedView("plot")}>
          {embedding ? "Plot & summary" : "Summary"}
        </button>
      </div>}
      {!ready ? <p role="status" className="mol-message">Reading {chosen.id}…</p> :
      <section className="mol-panel mol-chart">
        <div className="mol-row">
          {embedding ? <select aria-label="Embedding" value={embedding} onChange={e => setEmbedding(e.target.value)}>
            {Object.keys(data.embeddings).map(k => <option key={k} value={k}>{k.slice(2).toUpperCase()} 1 × 2</option>)}
          </select> : <h3>By sample</h3>}
        </div>
        {embedding && <MolecularPlot points={data.embeddings[embedding]} values={values}
          selected={brush} current={focus} name={embedding} rows={rows} onSelect={select} onInspect={choose}/>}
        <strong role="status">{count} {brush ? "selected" : "observations"} for {chosen.label} in {matrix}</strong>
        <div className="mol-summary">
          <table><thead><tr><th>Sample</th><th>n</th><th>Zeros</th><th>Median</th></tr></thead>
            <tbody>{[...group].map(([label,v]) => {
              v.sort((a,b) => a-b);
              const median = (v[Math.floor((v.length-1)/2)] + v[Math.floor(v.length/2)])/2;
              return <tr key={label}><td>{displayMolecularId(label)}</td><td>{v.length.toLocaleString()}</td>
                <td>{v.filter(x => x===0).length}</td><td title={String(median)}>{format(median)}</td></tr>;
            })}</tbody>
          </table>
        </div>
      </section>}
      {section && source && <section className="mol-panel mol-image">
        <div className="mol-row"><h3>{chosen.label} in {section.section_id}</h3>
          <label className="mol-spots"><input type="checkbox" checked={showSpots}
            onChange={e => setShowSpots(e.target.checked)}/>Raw UMI spots</label>
        </div>
        <div className="cytassist-comparison-image">
          <SectionImage key={section.id} api={api} source={source} section={section} slot="active" overlay={showSpots && ready ? overlay : null}
            onInspect={code => {
              const index = code === null ? undefined : tissue?.map.rows.get(code);
              if (index !== undefined) choose(index);
            }}/>
        </div>
        {tissue && included.length > 0 && (tissue.gene.maxUmi > 0 ? <div className="cytassist-comparison-legend" style={{ visibility: showSpots ? undefined : "hidden" }}>
          <div className="cytassist-colorbar" aria-hidden="true" />
          <div className="cytassist-colorbar-labels"><span>0</span><span>{tissue.gene.maxUmi} raw UMIs</span></div>
        </div> : <span>All measured spots have zero raw UMIs.</span>)}
        {tissue && <p className="mol-hint">{section.sample_id} has {tissue.map.rows.size.toLocaleString()} total matches by library and barcode.</p>}
      </section>}
      {ready && <section className="mol-panel mol-observations">
        <div className="mol-row">
          <h3 aria-live="polite">{selection ?? "Observations"}</h3>
          {brush ? <button type="button" onClick={() => { setBrush(null); setPage(null); searchBox.current?.focus(); }}>Clear selection</button> :
            <span>{matches.length.toLocaleString()} {matches.length === 1 ? "match" : "matches"}</span>}
        </div>
        <div className="mol-row">
          <input ref={searchBox} type="search" aria-label="Find observation or barcode" placeholder="Find ID or barcode" value={query}
            style={{ flex: 1 }} onChange={e => { setQuery(e.target.value); setCurrent(null); setPage(0); }}/>
          {query && <button type="button" onClick={() => { setQuery(""); setPage(null); searchBox.current?.focus(); }}>Clear search</button>}
        </div>
        <div className="mol-list" data-tissue={!!tissue}>
          <div><span>{showBarcode ? "Barcode" : "Observation ID"}</span><button type="button" onClick={() => { setDescending(!descending); setPage(null); }}
            aria-label="Sort by value" title={matrix}>
            <span>{matrix === "layers/counts" ? "counts" : matrix}</span>
            <span aria-hidden="true">{descending ? "↓" : "↑"}</span>
          </button>{tissue && <span>UMIs</span>}</div>
          {matches.slice(offset, offset+perPage).map(i => {
            const o = observations[i];
            return <button type="button" key={o.id} data-observation={o.id}
              aria-label={`${displayMolecularId(o.id)}, ${matrix} = ${values[i]}` + (tissue ? `, ${tissue.map.spots.get(o.barcode)!.umi} raw UMIs` : "")}
              ref={focus === i ? activeRow : null} aria-pressed={focus === i}
              onClick={() => choose(i)}><span title={o.id}>{displayMolecularId(showBarcode ? o.barcode : o.id)}</span><span title={String(values[i])}>{format(values[i])}</span>
              {tissue && <span>{tissue.map.spots.get(o.barcode)!.umi}</span>}</button>;
          })}
          {!matches.length && <p>{included.length ? "No observations match this search."
            : !rows.length ? "No observations from this sample in this section."
            : !brush?.size ? "The selection is empty."
            : tissue ? "No selected observations map to this section." : "No selected observations in this sample."}</p>}
        </div>
        {matches.length > perPage && <div className="mol-row"><button type="button" disabled={!page} onClick={() => setPage(page-1)}>Previous</button>
          <span>{offset+1}–{Math.min(matches.length,offset+perPage)} of {matches.length.toLocaleString()}</span>
          <button type="button" disabled={offset+perPage >= matches.length} onClick={() => setPage(page+1)}>Next</button></div>}
        {focusRow && focus !== null && <div className="mol-detail" data-selected-observation={focusRow.id}>
          <strong>{displayMolecularId(focusRow.id)}</strong><span>{focusRow.sample} {focusRow.library}</span>
          <span>{matrix} = {values[focus]}</span>
          {tissue && <span>Registered {tissue.map.spots.get(focusRow.barcode)!.umi} raw UMIs</span>}
          {tissue && section && <button type="button" className="mol-reveal"
            onClick={() => void api.reveal({ ...request, observation: focusRow.id, section: section.id })
              .catch(error => setRevealError(explain(error)))}>
            <LocateFixed size={14} aria-hidden/>Show in study</button>}
          {revealError && <span role="alert">{revealError}</span>}
        </div>}
      </section>}
    </div>}
  </>;
}
