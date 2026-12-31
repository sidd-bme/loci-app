import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { CytAssistSection, CytAssistSpotRow } from "../shared/cytassist";
import {
  checkedMeasuredRegionRequest, divergenceTerm, totalUmi,
  type MeasuredRegion, type MeasuredRegionSearch,
} from "../shared/cytassist-measured-regions";
import type { ResearchDesktopApi } from "../shared/research-contracts";
import { sanitizeRendererError } from "./ContextHelp";
import type { LoadedCytAssistGene } from "./cytassist-overlay";
import "./CytAssistMeasuredRegions.css";

interface Input { section: CytAssistSection; gene: LoadedCytAssistGene | null }
export interface RegionFocus {
  spots: CytAssistSpotRow[];
  library: number;
  umi: number;
}

function binding({ id, source_id, input_sha256 }: CytAssistSection) {
  return { id, source_id, input_sha256 };
}

// Independently reconcile every selected neighborhood with the exact feature
// pages already on screen before highlighting or navigating to any result.
function resolveFocus(region: MeasuredRegion, gene: LoadedCytAssistGene, index: number) {
  const spots = region.barcodes.map(barcode => {
    const row = gene.rows.find(item => item.barcode === barcode);
    if (row?.state !== "measured" || row.umi === null || !row.library_umi ||
        row.array_row === undefined || row.array_col === undefined) {
      throw new Error("A region contains an unavailable spot. Reload both sections.");
    }
    return row;
  });
  const center = spots[0];
  const sites = new Set(spots.map(row => {
    const dr = row.array_row! - center.array_row!;
    const dc = row.array_col! - center.array_col!;
    if (row !== center && 3 * dr * dr + dc * dc !== 4) {
      throw new Error("Region members disagree with the measured capture grid.");
    }
    return [dr, dc].join(",");
  }));
  const library = spots.reduce((sum, row) => sum + row.library_umi!, 0);
  const umi = spots.reduce((sum, row) => sum + row.umi!, 0);
  if (sites.size !== 7 || totalUmi(region) !== library || region.counts[index] !== umi) {
    throw new Error("The region counts differ from the displayed spots. Reload both sections.");
  }
  return { spots, library, umi };
}

function resolveSearch(data: MeasuredRegionSearch, active: Input, peer: Input, barcode: string) {
  const { gene } = active;
  const index = data.features.findIndex(([id]) => id === gene?.feature_id);
  if (!gene || !peer.gene || gene.feature_id !== peer.gene.feature_id || index < 0 ||
      data.features[index][1] !== gene.symbol || gene.symbol !== peer.gene.symbol ||
      data.features.length !== active.section.feature_count || data.features.length !== peer.section.feature_count ||
      data.query.barcodes[0] !== barcode || data.complete > peer.section.in_tissue_count) {
    throw new Error("The measured profiles do not match the displayed sections and gene.");
  }
  const query = resolveFocus(data.query, gene, index);
  const matches = data.matches.map(region => resolveFocus(region, peer.gene!, index));
  return { data, index, query, matches };
}

type Search = ReturnType<typeof resolveSearch>;
type State = { context: object; result?: Search; error?: string; rank: number };

export function CytAssistMeasuredRegions({ api, active, peer, initialBarcode, children }: {
  api: ResearchDesktopApi;
  active: Input;
  peer: Input;
  initialBarcode?: string | null;
  children: (props: {
    reference: string | null;
    onReference: (barcode: string | null) => void;
    query?: RegionFocus;
    match?: RegionFocus;
  }) => ReactNode;
}) {
  const [selection, select] = useState({ gene: active.gene, barcode: initialBarcode ?? null });
  const reference = active.gene && selection.gene === active.gene ? selection.barcode : null;
  const spot = useMemo(() => active.gene?.rows.find(row => row.barcode === reference), [active.gene, reference]);
  const context = useMemo(() => ({}), [api, active.section, active.gene, peer.section, peer.gene, reference]);
  const [state, setState] = useState<State>();
  const pending = useRef<string | null>(null);
  const measurements = useRef<HTMLElement>(null);
  const controls = useRef<HTMLDivElement>(null);
  const current = state?.context === context ? state : undefined;
  const result = current?.result;
  const rank = current?.rank ?? 0;
  const cancel = () => {
    const id = pending.current;
    pending.current = null;
    if (id) void api.cancelCytAssistRegionSearch?.(id).catch(() => undefined);
  };
  useLayoutEffect(() => {
    setState(undefined);
    return cancel;
  }, [context]);

  const find = async () => {
    if (!reference || !api.findCytAssistRegions || pending.current) return;
    const id = crypto.randomUUID();
    pending.current = id;
    setState({ context, rank: 0 });
    try {
      const request = checkedMeasuredRegionRequest({
        reference: binding(active.section), comparison: binding(peer.section), barcode: reference,
      });
      const data = await api.findCytAssistRegions(request, id);
      if (pending.current !== id) return;
      setState({ context, result: resolveSearch(data, active, peer, reference), rank: 0 });
    } catch (error) {
      if (pending.current === id) setState({ context, rank: 0,
        error: error instanceof Error ? sanitizeRendererError(error.message) : "Could not compare region counts." });
    } finally {
      if (pending.current === id) pending.current = null;
    }
  };

  const available = api.findCytAssistRegions && active.gene?.state === "measured" && peer.gene?.state === "measured";
  const busy = current && !result && !current.error;
  const data = result?.data;
  // Each explicit rank click requests navigation, even after panning away.
  const chosen = useMemo(() => {
    const focus = current?.result?.matches[current.rank];
    return focus && { ...focus };
  }, [current]);
  useLayoutEffect(() => {
    if (result && document.activeElement === document.body) {
      controls.current?.querySelector("button")?.focus({ preventScroll: true });
    }
  }, [result]);
  const start = () => {
    controls.current?.querySelector<HTMLButtonElement>("button[aria-pressed=true]")?.focus({ preventScroll: true });
    controls.current?.scrollIntoView?.({ block: "start" });
  };
  return <>
    {available && <div ref={controls} className="cytassist-region-search" role="group" aria-label="Measured region search">
      {busy ? <>
        <button type="button" onClick={() => { cancel(); setState(undefined); }}>Cancel search</button>
        <span role="status">Comparing all measured genes in seven-spot regions…</span>
      </> : data && chosen ? <>
        <span role="status">Jensen–Shannon distance <span className="cytassist-hint">(lower is closer)</span></span>
        {data.matches.map((entry, index) =>
          <button type="button" key={entry.barcodes[0]} aria-pressed={rank === index}
            data-region-distance={entry.distance} data-region-center={entry.barcodes[0]}
            aria-label={`Show region ${index + 1}, distance ${entry.distance.toPrecision(6)}`}
            onClick={() => setState({ context, result, rank: index })}>
            <strong>{index + 1}</strong> {entry.distance.toPrecision(5)}
          </button>)}
        <button type="button" onClick={() => {
          measurements.current?.focus({ preventScroll: true });
          measurements.current?.scrollIntoView?.({ block: "start" });
        }}>Inspect counts</button>
        <button type="button" onClick={() => setState(undefined)}>Clear ranking</button>
      </> : <>
        <button type="button" disabled={spot?.state !== "measured"} onClick={() => void find()}>
          Find regions by expression
        </button>
        {current?.error ? <span role="alert">{current.error}</span> :
          data ? <span role="status">
            {data.complete === 0 ? "No complete seven-spot regions in this section." :
              data.nonempty === 0 ? "Every complete region includes an empty spot library." :
                "No region has at least three detected genes in common with this reference."}
          </span> :
          <span className="cytassist-hint">{spot?.state === "measured"
            ? `Use ${spot.barcode} and its six neighbors. Compare all genes in ${peer.section.section_id}.`
            : `Select a measured spot in ${active.section.section_id} to compare it and its six neighbors.`}</span>}
      </>}
    </div>}
    {children({ reference, onReference: barcode => select({ gene: active.gene, barcode }),
      query: chosen && result?.query, match: chosen })}
    {result && chosen && <section ref={measurements} className="cytassist-region-measurements"
      tabIndex={-1} aria-label="Region measurements">
      <Measurements result={result} rank={rank} onImages={start} />
    </section>}
  </>;
}

const PAGE = 10;

function Measurements({ result, rank, onImages }: { result: Search; rank: number; onImages: () => void }) {
  const { data, index, query } = result;
  const match = result.matches[rank];
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(0);
  const rows = useMemo(() => {
    const values = data.features.map(([id, symbol], i) => {
      const a = data.query.counts[i];
      const b = data.matches[rank].counts[i];
      const p = a / query.library;
      const q = b / match.library;
      return { id, symbol, a, b, p, q, divergence: divergenceTerm(p, q) };
    });
    const [pinned] = values.splice(index, 1);
    values.sort((a, b) => b.divergence - a.divergence);
    return [pinned, ...values];
  }, [data, index, query, match, rank]);
  const needle = filter.trim().toLowerCase();
  const filtered = needle ? rows.filter(row =>
    row.id.toLowerCase().includes(needle) || row.symbol.toLowerCase().includes(needle)) : rows;
  const first = page * PAGE;
  const share = (p: number) => (p * 10000).toLocaleString(undefined, { maximumSignificantDigits: 6 });
  return <>
    <div className="cytassist-row">
      <h3>Region {rank + 1} of {data.matches.length}</h3>
      <span>{data.eligible.toLocaleString()} eligible centers. Shown regions share no spots.</span>
      <button type="button" onClick={onImages}>Back to images</button>
    </div>
    <p>All {data.features.length.toLocaleString()} genes from {data.panel} ({data.genome}).
      Each share is per 10,000 pooled Gene Expression UMIs. Library size can reflect tissue structure.</p>
    <div className="cytassist-row">
      <label className="cytassist-field">Filter by gene symbol or ID
        <input type="search" maxLength={128} value={filter}
          onChange={event => { setFilter(event.target.value); setPage(0); }} />
      </label>
      <span className="cytassist-hint">Displayed gene first, then largest contributions to squared distance.</span>
    </div>
    <div className="cytassist-region-table" role="region" aria-label="Pooled gene counts" tabIndex={0}>
      <table>
        <thead><tr>
          <th scope="col" rowSpan={2}>Gene</th>
          <th colSpan={2} scope="colgroup">Reference</th>
          <th colSpan={2} scope="colgroup">Region {rank + 1}</th>
          <th scope="col" rowSpan={2}>Contribution<br />to distance²</th>
        </tr><tr>
          <th scope="col">Raw UMI</th><th scope="col">Per 10,000</th>
          <th scope="col">Raw UMI</th><th scope="col">Per 10,000</th>
        </tr></thead>
        <tbody>{filtered.slice(first, first + PAGE).map(row => <tr key={row.id} data-region-feature={row.id}>
          <th scope="row">{row.symbol} <code>{row.id}</code></th>
          <td>{row.a.toLocaleString()}</td><td>{share(row.p)}</td>
          <td>{row.b.toLocaleString()}</td><td>{share(row.q)}</td>
          <td>{Number(row.divergence.toPrecision(5))}</td>
        </tr>)}</tbody>
      </table>
    </div>
    <div className="cytassist-row">
      <span role="status">{filtered.length ? `${first + 1}–${Math.min(first + PAGE, filtered.length)} of ${filtered.length.toLocaleString()} genes`
        : "No matching gene in this panel."}</span>
      <button type="button" disabled={!page} onClick={() => setPage(page - 1)}>Previous genes</button>
      <button type="button" disabled={first + PAGE >= filtered.length} onClick={() => setPage(page + 1)}>Next genes</button>
    </div>
    <details>
      <summary>How these regions were ranked</summary>
      <p>Pool the center and six measured neighbors. Compare gene fractions with base-2 Jensen–Shannon distance
        from 0 (identical shares) to 1 (no overlap). This search compares expression only. It does not align tissue.</p>
      <p>Of {data.complete.toLocaleString()} complete regions, {data.complete - data.nonempty} had an empty spot library
        and {data.nonempty - data.eligible} others shared fewer than three detected genes.
        Take up to five in ascending distance, skipping any spot already shown. Ties use the center barcode.</p>
      <p>Reference spots, center first<br />{data.query.barcodes.join(", ")}</p>
      <p>Region {rank + 1} spots, center first<br />{data.matches[rank].barcodes.join(", ")}</p>
    </details>
  </>;
}
