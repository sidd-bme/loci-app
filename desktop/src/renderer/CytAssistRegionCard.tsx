import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CytAssistSection } from "../shared/cytassist";
import type {
  CytAssistRegionDescriptor,
  CytAssistRegionEvaluation,
  CytAssistRegionsResponse,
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

export function CytAssistRegionCard({
  api, studyScope, section, featureId, geneRead, annotationRead, busy, onOverlayChange,
}: {
  api: ResearchDesktopApi;
  studyScope: string;
  section: CytAssistSection;
  featureId: string;
  geneRead: number;
  annotationRead?: object;
  busy: boolean;
  onOverlayChange: (overlay: CytAssistActiveRegionOverlay | null) => void;
}) {
  const [reload, setReload] = useState(0);
  const [selected, setSelected] = useState<CytAssistRegionDescriptor | null>(null);
  const [list, setList] = useState<{
    token: object;
    data?: CytAssistRegionsResponse;
    error?: string;
  }>();
  const [evaluation, setEvaluation] = useState<{
    token: object;
    data?: CytAssistRegionEvaluation;
    error?: string;
  }>();
  const [exporting, setExporting] = useState(false);
  const [exportNotice, setExportNotice] = useState<{ token: object; message: string; error?: boolean }>();

  const listToken = useMemo(() => ({}), [api, section, reload, annotationRead]);
  const currentList = list?.token === listToken ? list : undefined;
  const currentRegion = currentList?.data?.regions.find((r) => r.annotation_id === selected?.annotation_id);
  const stale = Boolean(selected && currentList?.data && currentRegion?.region_sha256 !== selected.region_sha256);
  const readyRegion = stale ? undefined : currentRegion;
  const queryToken = useMemo(() => ({}), [listToken, readyRegion, featureId, geneRead]);
  const currentEvaluation = evaluation?.token === queryToken ? evaluation : undefined;
  const result = currentEvaluation?.data;
  const summary = result?.summary;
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
      if (current) setList({ token: listToken, data });
    }).catch((error) => {
      if (current) setList({ token: listToken, error: errorText(error) });
    });
    return () => { current = false; };
  }, [api, section, listToken]);

  useLayoutEffect(() => {
    if (!api.getCytAssistRegion || !readyRegion || !featureId) return;
    let current = true;
    void api.getCytAssistRegion({
      id: section.id,
      feature_id: featureId,
      annotation_id: readyRegion.annotation_id,
      annotation_revision: readyRegion.annotation_revision,
      region_sha256: readyRegion.region_sha256,
    }).then((data) => {
      if (
        data.id !== section.id || data.source_id !== section.source_id ||
        data.source_sha256 !== section.source_sha256 || data.library_id !== section.library_id ||
        data.section_id !== section.section_id || data.sample_id !== section.sample_id ||
        data.feature_id !== featureId || data.region.annotation_id !== readyRegion.annotation_id ||
        data.region.annotation_revision !== readyRegion.annotation_revision ||
        data.region.region_sha256 !== readyRegion.region_sha256
      ) {
        throw new Error("Region counts belong to a different section, feature or annotation revision.");
      }
      if (current) setEvaluation({ token: queryToken, data });
    }).catch((error) => {
      if (current) setEvaluation({ token: queryToken, error: errorText(error) });
    });
    return () => { current = false; };
  }, [api, section, readyRegion, featureId, queryToken]);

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
      selectedBarcodes: new Set(result.rows.map((row) => row.barcode)),
      boundaryBarcodes: new Set(result.rows.filter((row) => row.on_boundary).map((row) => row.barcode)),
    });
    return () => onOverlayChange(null);
  }, [onOverlayChange, result, section, studyScope]);

  const exportCounts = async () => {
    if (!api.exportCytAssistRegion || result?.state !== "measured" || busy || exporting) return;
    setExporting(true);
    setExportNotice(undefined);
    try {
      const receipt = await api.exportCytAssistRegion({
        id: section.id,
        source_id: section.source_id,
        source_sha256: section.source_sha256,
        feature_id: result.feature_id,
        annotation_id: result.region.annotation_id,
        annotation_revision: result.region.annotation_revision,
        region_sha256: result.region.region_sha256,
      });
      if (liveQuery.current === queryToken && receipt) {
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
  const error = currentList?.error ?? currentEvaluation?.error;
  const regions = currentList?.data?.regions ?? [];
  return (
    <div className="cytassist-card" data-cytassist-region-card="true"
      data-cytassist-region-state={stale ? "stale" : error ? "error" : result?.state ?? "idle"}>
      <div className="cytassist-card-header">
        <h3>Tissue region counts</h3>
        <button type="button" disabled={busy || exporting || !currentList}
          onClick={() => setReload((previous) => previous + 1)}>Reload regions</button>
      </div>
      <label className="cytassist-field">
        Saved H&amp;E region
        <select aria-label="CytAssist tissue region"
          value={currentRegion?.annotation_id ?? ""}
          disabled={busy || exporting || regions.length === 0}
          onChange={(event) => setSelected(regions.find((r) => r.annotation_id === event.target.value) ?? null)}>
          <option value="">Whole section</option>
          {regions.map((region) => (
            <option key={region.annotation_id} value={region.annotation_id}>
              {regionName(region)} · {region.kind}
            </option>
          ))}
        </select>
      </label>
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
      {readyRegion && featureId && !currentEvaluation && <p role="status">Evaluating region counts…</p>}
      {result?.state === "missing_feature" && <p role="status">This feature is missing from the section matrix.</p>}
      {result && summary && <div data-cytassist-region-summary="true"
        data-cytassist-region-total-umi={summary.total_umi}>
        <p className="cytassist-hint">
          {section.section_id} · {result.feature_id} · {regionName(result.region)} rev {result.region.annotation_revision}.
          Spot centres on the boundary are included.
        </p>
        {summary.selected_position_count === 0 && <p role="status">No spot centres in this region.</p>}
        <dl className="cytassist-meta-grid">
          <div><dt>Positive spots</dt><dd>{summary.positive_spots.toLocaleString()}</dd></div>
          <div><dt>Measured zero</dt><dd>{summary.zero_spots.toLocaleString()}</dd></div>
          <div><dt>Excluded (off tissue)</dt><dd>{summary.selected_excluded_count.toLocaleString()}</dd></div>
          <div><dt>Outside region</dt><dd>{summary.not_selected_count.toLocaleString()}</dd></div>
          <div><dt>Region raw UMI sum</dt><dd>{summary.total_umi.toLocaleString()}</dd></div>
        </dl>
        <button type="button" className="research-primary" disabled={busy || exporting}
          onClick={() => void exportCounts()}>{exporting ? "Exporting…" : "Export region counts"}</button>
        {currentExportNotice && <p role={currentExportNotice.error ? "alert" : "status"}>{currentExportNotice.message}</p>}
      </div>}
    </div>
  );
}
