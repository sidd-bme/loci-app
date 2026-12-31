import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { CytAssistCountReview, compareMembership, regionUmi, type SpotListState } from "./CytAssistCountReview";
import type { CytAssistSection, CytAssistCountRef } from "../shared/cytassist";
import type {
  CytAssistRegionDescriptor,
  CytAssistRegionEvaluation,
  CytAssistRegionsResponse,
  CytAssistRegionSpotRow,
  CytAssistSavedCount,
} from "../shared/cytassist-region";
import type { ResearchDesktopApi } from "../shared/research-contracts";
import { sanitizeRendererError } from "./ContextHelp";
import type { CytAssistActiveRegionOverlay } from "./cytassist-overlay";

function errorText(error: unknown): string {
  return error instanceof Error ? sanitizeRendererError(error.message) : "Could not read tissue region counts.";
}

function regionName(region: CytAssistRegionDescriptor): string {
  return region.label.trim() || (region.kind === "rectangle" ? "Rectangle" : "Polygon");
}

function uniqueNames<T extends { annotation_id: string }>(items: T[], name: (item: T) => string) {
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  const labels = items.map(name);
  for (const label of labels) {
    if (seen.has(label)) duplicates.add(label);
    seen.add(label);
  }
  return labels.map((label, index) => duplicates.has(label) ? `${label} (${items[index].annotation_id.slice(0, 8)})` : label);
}

function useRegionRead(api: ResearchDesktopApi, section: CytAssistSection, featureId: string,
  readyRegion: CytAssistRegionDescriptor | CytAssistCountRef | undefined, listToken: object, geneRead: number) {
  const [evaluation, setEvaluation] = useState<{
    token: object;
    data?: CytAssistRegionEvaluation;
    error?: string;
  }>();
  const queryToken = useMemo(() => ({}), [listToken, readyRegion, featureId, geneRead]);
  const currentEvaluation = evaluation?.token === queryToken ? evaluation : undefined;
  useLayoutEffect(() => {
    if (!api.getCytAssistRegion || !readyRegion || !featureId) return;
    let current = true;
    void api.getCytAssistRegion({
      id: section.id,
      feature_id: featureId,
      annotation_id: readyRegion.annotation_id,
      annotation_revision: readyRegion.annotation_revision,
      region_sha256: readyRegion.region_sha256,
      ...("count_sha256" in readyRegion ? { count_sha256: readyRegion.count_sha256 } : {}),
    }).then((data) => {
      if (
        data.id !== section.id || data.source_id !== section.source_id ||
        data.source_sha256 !== section.source_sha256 || data.library_id !== section.library_id ||
        data.section_id !== section.section_id || data.sample_id !== section.sample_id ||
        data.feature_id !== featureId || data.region.annotation_id !== readyRegion.annotation_id ||
        data.region.annotation_revision !== readyRegion.annotation_revision ||
        data.region.region_sha256 !== readyRegion.region_sha256 ||
        ("count_sha256" in readyRegion && data.count_sha256 !== readyRegion.count_sha256)
      ) {
        throw new Error("Region counts belong to a different section, feature or annotation revision.");
      }
      if (current) setEvaluation({ token: queryToken, data });
    }).catch((error) => {
      if (current) setEvaluation({ token: queryToken, error: errorText(error) });
    });
    return () => { current = false; };
  }, [api, section, readyRegion, featureId, queryToken]);

  return currentEvaluation;
}

function countRef(result: CytAssistRegionEvaluation): CytAssistCountRef | undefined {
  const { annotation_id, annotation_revision, region_sha256 } = result.region;
  return result.count_sha256 ? { annotation_id, annotation_revision, region_sha256, count_sha256: result.count_sha256 } : undefined;
}

export function CytAssistRegionCard({
  api, studyScope, section, featureId, geneRead, annotationRead, busy, onOverlayChange,
  cardRef, saved, drawnRegion, spotList, onOpenCount, canSave, onSave, saveError, onInspect, barcode, onDrawRegion, onEdit,
}: {
  api: ResearchDesktopApi;
  studyScope: string;
  section: CytAssistSection;
  featureId: string;
  geneRead: number;
  annotationRead?: object;
  busy: boolean;
  cardRef: React.Ref<HTMLDivElement>;
  spotList: SpotListState;
  saved?: CytAssistCountRef;
  drawnRegion?: { id: string; revision: number };
  onOpenCount: (count: CytAssistSavedCount | null) => void;
  canSave: boolean;
  onSave: (count: CytAssistCountRef) => void;
  saveError?: string;
  onInspect: (row: CytAssistRegionSpotRow) => void;
  barcode: string | null;
  onDrawRegion?: () => void;
  onEdit: () => void;
  onOverlayChange: (overlay: CytAssistActiveRegionOverlay | null) => void;
}) {
  // Consume once on the return from drawing. A saved comparison always needs an explicit choice.
  const pendingDrawing = useRef(saved ? undefined : drawnRegion);
  const [reload, setReload] = useState(0);
  const [selected, setSelected] = useState<CytAssistRegionDescriptor | null>(null);
  const [list, setList] = useState<{
    token: object;
    data?: CytAssistRegionsResponse;
    error?: string;
  }>();
  const [exporting, setExporting] = useState(false);
  const [exportNotice, setExportNotice] = useState<{ token: object; message: string; error?: boolean }>();

  const listToken = useMemo(() => ({}), [api, section, reload, annotationRead]);
  const currentList = list?.token === listToken ? list : undefined;
  const currentRegion = currentList?.data?.regions.find((r) => r.annotation_id === selected?.annotation_id);
  const stale = Boolean(selected && currentList?.data && currentRegion?.region_sha256 !== selected.region_sha256);
  const readyRegion = stale ? undefined : currentRegion;
  const original = useRegionRead(api, section, featureId, saved, listToken, geneRead);
  const live = useRegionRead(api, section, featureId, readyRegion, listToken, geneRead);
  const currentEvaluation = saved ? original : live;
  const queryToken = useMemo(() => ({}), [currentEvaluation, saved, live, readyRegion]);
  const result = currentEvaluation?.data;
  const summary = result?.summary;
  const comparison = saved && readyRegion ? live?.data : undefined;
  const changes = useMemo(() => result && comparison ? compareMembership(result, comparison) : null,
    [result, comparison]);
  const liveQuery = useRef<object | null>(null);

  useLayoutEffect(() => {
    liveQuery.current = queryToken;
    return () => { liveQuery.current = null; };
  }, [queryToken]);

  useLayoutEffect(() => {
    if (!api.listCytAssistRegions) return;
    let current = true;
    void api.listCytAssistRegions({ id: section.id }).then((data) => {
      if (data.id !== section.id || data.source_id !== section.source_id || data.source_sha256 !== section.source_sha256) {
        throw new Error("Saved regions belong to a different H&E source.");
      }
      if (!current) return;
      const drawn = pendingDrawing.current;
      pendingDrawing.current = undefined;
      if (drawn && data.annotation_revision === drawn.revision) {
        setSelected(data.regions.find(r => r.annotation_id === drawn.id) ?? null);
      }
      setList({ token: listToken, data });
    }).catch((error) => {
      if (current) setList({ token: listToken, error: errorText(error) });
    });
    return () => { current = false; };
  }, [api, section, listToken]);

  useLayoutEffect(() => {
    if (!result || result.state !== "measured") return;
    onOverlayChange({
      studyScope,
      sectionRecordId: section.id,
      sourceId: section.source_id,
      sourceSha256: section.source_sha256,
      featureId: result.feature_id,
      annotationId: result.region.annotation_id,
      annotationRevision: result.region.annotation_revision,
      regionSha256: result.region.region_sha256,
      countRef: countRef(result),
      boundary: result.region.points,
      ...(changes && comparison ? {
        comparison: { id: comparison.region.annotation_id, points: comparison.region.points, hash: comparison.region.region_sha256,
          entered: new Set(changes.entered.map((row) => row.barcode)),
          left: new Set(changes.left.map((row) => row.barcode)) },
      } : {}),
      selectedBarcodes: new Set(result.rows.map((row) => row.barcode)),
      boundaryBarcodes: new Set(result.rows.filter((row) => row.on_boundary).map((row) => row.barcode)),
    });
    return () => onOverlayChange(null);
  }, [onOverlayChange, result, section, studyScope, changes, comparison]);

  const exportCounts = async (target: "shown" | "current") => {
    const count = target === "shown" ? result : changes && comparison;
    if (!api.exportCytAssistRegion || !count || count.state !== "measured" || !count.summary || busy || exporting) return;
    setExporting(true);
    setExportNotice(undefined);
    try {
      const receipt = await api.exportCytAssistRegion({
        id: section.id,
        source_id: section.source_id,
        source_sha256: section.source_sha256,
        feature_id: count.feature_id,
        annotation_id: count.region.annotation_id,
        annotation_revision: count.region.annotation_revision,
        region_sha256: count.region.region_sha256,
        ...(saved && target === "shown" ? { count_sha256: saved.count_sha256 } : {}),
      });
      if (liveQuery.current === queryToken && receipt) {
        if (receipt.section_id !== section.section_id || receipt.library_id !== section.library_id ||
            receipt.total_umi !== count.summary.total_umi ||
            receipt.selected_in_tissue_count !== count.summary.selected_in_tissue_count ||
            receipt.selected_excluded_count !== count.summary.selected_excluded_count)
          throw new Error("Export receipt differs from the displayed region count. Check the saved file.");
        setExportNotice({ token: queryToken, message: `Saved region counts to ${receipt.basename}.` });
      }
    } catch (error) {
      if (liveQuery.current === queryToken) {
        setExportNotice({ token: queryToken, message: errorText(error), error: true });
      }
    } finally {
      if (liveQuery.current) setExporting(false);
    }
  };

  const currentExportNotice = exportNotice?.token === queryToken ? exportNotice : undefined;
  const error = currentList?.error ?? original?.error ?? live?.error ??
    (result && comparison && !changes ? "The spot measurements or coordinates differ. Reload this section before comparing." : undefined);
  const counts = currentList?.data?.saved_counts ?? [];
  const candidate = saved ? (changes ? comparison : undefined) : result;
  const toSave = candidate && countRef(candidate);
  const regions = currentList?.data?.regions ?? [];
  const savedNames = uniqueNames(counts, (c) =>
    `${c.symbol || c.feature_id} in ${c.label || "Region"}, rev ${c.annotation_revision}` +
    (c.symbol && c.symbol !== c.feature_id ? ` (${c.feature_id})` : ""));
  const regionNames = uniqueNames(regions, (r) => `${regionName(r)}, ${r.kind}`);
  return (
    <div className="cytassist-card" ref={cardRef} tabIndex={-1} data-cytassist-region-card="true"
      data-cytassist-region-state={stale ? "stale" : error ? "error" : result?.state ?? "idle"}>
      <div className="cytassist-card-header">
        <h3>Tissue region counts</h3>
        <button type="button" disabled={busy || exporting || !currentList}
          onClick={() => setReload((previous) => previous + 1)}>Reload regions</button>
      </div>
      {(counts.length > 0 || saved) && <label className="cytassist-field">
        Saved count
        <select aria-label="Saved count" value={saved?.count_sha256 ?? ""} disabled={busy || exporting}
          onChange={(event) => onOpenCount(counts.find((c) => c.count_sha256 === event.target.value) ?? null)}>
          <option value="">Use current regions</option>
          {counts.map((c, index) => <option key={c.count_sha256} value={c.count_sha256}>
            {savedNames[index]}
          </option>)}
        </select>
      </label>}
      <label className="cytassist-field">
        {saved ? "Compare with" : "Saved H&E region"}
        <select aria-label="CytAssist tissue region"
          value={currentRegion?.annotation_id ?? ""}
          disabled={busy || exporting || regions.length === 0}
          onChange={(event) => {
            onEdit();
            setSelected(regions.find((r) => r.annotation_id === event.target.value) ?? null);
          }}>
          <option value="">{saved ? "Choose a current region" : "Whole section"}</option>
          {regions.map((region, index) => (
            <option key={region.annotation_id} value={region.annotation_id}>
              {regionNames[index]}
            </option>
          ))}
        </select>
      </label>
      {onDrawRegion && <button type="button" disabled={busy || exporting} onClick={onDrawRegion}>
        {saved ? "Draw comparison region" : "Draw region"}
      </button>}
      {!currentList && <p role="status">Loading saved regions…</p>}
      {currentList?.data && regions.length === 0 && (
        <p className="cytassist-hint">Save a rectangle or polygon on this H&amp;E image in Annotate.</p>
      )}
      {stale && <div className="cytassist-alert" role="alert">
        <p>Source annotations changed. Choose a current region to evaluate it again.</p>
        {currentRegion && <button type="button" disabled={busy || exporting}
          onClick={() => setSelected(currentRegion)}>Use current revision</button>}
        <button type="button" disabled={busy || exporting} onClick={() => setSelected(null)}>Clear region</button>
      </div>}
      {error && <p className="cytassist-alert" role="alert">{error}</p>}
      {readyRegion && !featureId && <p role="status">Select a feature to evaluate the region.</p>}
      {((readyRegion && !live) || (saved && !original)) && featureId && <p role="status">Evaluating region counts…</p>}
      {result?.state === "missing_feature" && <p role="status">This feature is missing from the section matrix.</p>}
      {result && summary && <div data-cytassist-region-summary="true"
        data-cytassist-region-total-umi={summary.total_umi}>
        <p className="cytassist-hint">
          {section.section_id}, {result.feature_id}, {saved ? "saved " : ""}rev {result.region.annotation_revision}
          {changes && comparison ? ` → rev ${comparison.region.annotation_revision}` : ". Boundary spots included."}
        </p>
        {!changes && summary.selected_in_tissue_count === 0 && <p role="status">
          {summary.selected_position_count === 0 ? "No spot centres in this region." : "All covered positions are off tissue."}
        </p>}
        <CytAssistCountReview key={`${result.region.region_sha256}:${comparison?.region.region_sha256 ?? ""}:${featureId}`}
          result={result} comparison={comparison} changes={changes} barcode={barcode}
          onInspect={onInspect} spotList={spotList} disabled={busy || exporting} />
        {!changes && <dl className="cytassist-meta-grid" aria-label={saved ? "Saved count totals" : "Region totals"}>
          <div><dt>Occupied in-tissue spots</dt><dd>{summary.selected_in_tissue_count.toLocaleString()} / {summary.selected_position_count.toLocaleString()} covered</dd></div>
          <div><dt>Positive spots</dt><dd>{summary.positive_spots.toLocaleString()}</dd></div>
          <div><dt>Measured zero</dt><dd>{summary.zero_spots.toLocaleString()}</dd></div>
          <div><dt>Excluded (off tissue)</dt><dd>{summary.selected_excluded_count.toLocaleString()}</dd></div>
          <div><dt>Outside region</dt><dd>{summary.not_selected_count.toLocaleString()}</dd></div>
          <div><dt>Region raw UMI sum</dt><dd>{regionUmi(summary)}</dd></div>
          {result.interpretation && summary.selected_in_tissue_count > 0 && <>
            <div><dt>Region library UMI sum</dt><dd>{result.interpretation.region_library_umi.toLocaleString()}</dd></div>
            <div><dt>Mean UMI / occupied spot</dt><dd>{result.interpretation.mean_umi_per_in_tissue_spot === null ? "Not defined (0 spots)" : Number(result.interpretation.mean_umi_per_in_tissue_spot.toPrecision(5)).toString()}</dd></div>
            <div><dt>Compositional per-10k (region library)</dt><dd>{result.interpretation.compositional_per_10k_region === null ? "Not defined (0 library UMI)" : Number(result.interpretation.compositional_per_10k_region.toPrecision(5)).toString()}</dd></div>
          </>}
        </dl>}
        {!changes && summary.selected_in_tissue_count > 0 && result.interpretation && (
          <p className="cytassist-hint">
            Compositional per-10k depends on total region library depth and is distinct from raw UMI. Physical area density is unavailable (Space Ranger 2 does not declare calibrated µm/px).
          </p>
        )}
        <div className="cytassist-row">
          {toSave && toSave.count_sha256 !== saved?.count_sha256 &&
            <button type="button" className="research-primary" disabled={!canSave || exporting}
              onClick={() => onSave(toSave)}>{saved ? "Save as new count" : "Save count & view"}</button>}
          <button type="button" disabled={busy || exporting}
            onClick={() => void exportCounts("shown")}>{saved ? "Export saved count" : "Export region counts"}</button>
          {changes && comparison && <button type="button" disabled={busy || exporting}
            onClick={() => void exportCounts("current")}>Export current region</button>}
          {exporting && <span role="status">Exporting…</span>}
        </div>
        {saveError && <p role="alert" className="cytassist-alert">{saveError}</p>}
        {currentExportNotice && <p role={currentExportNotice.error ? "alert" : "status"}>{currentExportNotice.message}</p>}
      </div>}
    </div>
  );
}
