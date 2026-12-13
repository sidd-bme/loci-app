import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  ResearchDesktopApi,
  ResearchResult,
  ResearchSnapshot,
  ResearchSource,
} from "../shared/research-contracts";
import type { IntensityCatalog, IntensityDescriptor } from "../shared/intensity-contracts";
import {
  checkedObservationCreateRequest,
  checkedObservationCreateResponse,
  checkedObservationFindResponse,
  checkedObservationListResponse,
  checkedObservationPlotResponse,
  checkedObservationTablePage,
  describeObservationSnapshotDrift,
  OBSERVATION_DEFAULT_LIMIT,
  OBSERVATION_MAX_FIELDS,
  OBSERVATION_MAX_ROWS,
  OBSERVATION_PAGE_SIZES,
  OBSERVATION_POLICY,
  isObservationResultCandidate,
  observationRowKey,
  resolveObservationNavigationTarget,
  type ObservationBinding,
  type ObservationCompartment,
  type ObservationDeclaration,
  type ObservationFeature,
  type ObservationFindTarget,
  type ObservationListItem,
  type ObservationPlotResponse,
  type ObservationRow,
  type ObservationTablePage,
} from "../shared/observation-contracts";
import type { ContrastDesign } from "../shared/paired-replicate-contracts";
import { StudyPairedConditions } from "./StudyPairedConditions";
import { CellTableExport } from "./CellTableExport";
import { ScientificNumber } from "./ScientificNumber";
import { StudyCellGallery } from "./StudyCellGallery";
import { StudyCellsPlot } from "./StudyCellsPlot";
import { StudyCellPca } from "./StudyCellPca";
import { StudyCellScatter } from "./StudyCellScatter";
import { StudyCellPopulations } from "./StudyCellPopulations";
import "./StudyCellsPanel.css";

export interface ActiveImageObjectRef {
  source_id: string;
  source_name: string;
  source_sha256: string;
  result_id: string;
  revision_hash: string;
  label: number;
}

export interface CellFindRequest {
  target: ObservationFindTarget | null;
  serial: number;
  tableId?: string;
}

export interface StudyCellsPanelProps {
  onTrain?: () => void;
  api: ResearchDesktopApi;
  snapshot: ResearchSnapshot;
  active?: boolean;
  busy?: boolean;
  activeImageObject?: ActiveImageObjectRef | null;
  findRequest?: CellFindRequest | null;
  seed?: { result: ResearchResult; serial: number } | null;
  onLocateRow: (page: ObservationTablePage, row: ObservationRow) => Promise<void> | void;
  onSnapshot: (snapshot: ResearchSnapshot | null) => void;
  onOpenTableChange?: (tableId: string | null) => void;
}

const COMPARTMENT_LABELS: Record<ObservationCompartment, string> = {
  object: "Object",
  cell: "Whole cell",
  nuclear: "Nuclear intersection",
  cytoplasm: "Remaining cytoplasm",
};
const COMPARTMENTS = Object.keys(COMPARTMENT_LABELS) as ObservationCompartment[];

const cleanMessage = (error: unknown, fallback: string) =>
  error instanceof Error
    ? error.message.replace(/^Error invoking remote method '[^']+':\s*/u, "")
    : fallback;

const dispositionOf = (result: ResearchResult) => result.review?.disposition ?? "pending";

const isMeanDescriptor = (descriptor: IntensityDescriptor, compartment?: string) =>
  descriptor.kind === "intensity" &&
  descriptor.statistic === "mean" &&
  descriptor.unit === "source-intensity" &&
  typeof descriptor.channel === "string" &&
  Boolean(descriptor.channel) &&
  (!compartment || (descriptor.compartment ?? "object") === compartment);

function formatUtcTimestamp(createdAt: string): string {
  const date = new Date(createdAt);
  return Number.isFinite(date.getTime())
    ? `${new Intl.DateTimeFormat(undefined, {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
        timeZone: "UTC",
      }).format(date)} UTC`
    : createdAt;
}

function formatScope(binding: ObservationBinding, feature: ObservationFeature | undefined): string {
  const parts: string[] = [];
  if (feature && feature.channel_index !== null) parts.push(`C${feature.channel_index + 1}`);
  else if (binding.selection?.c !== undefined) parts.push(`C${binding.selection.c + 1}`);
  if (binding.selection?.z !== undefined) {
    parts.push(
      binding.selection.z_stop !== undefined && binding.selection.z_stop > binding.selection.z + 1
        ? `Z ${binding.selection.z + 1}–${binding.selection.z_stop}`
        : `Z ${binding.selection.z + 1}`,
    );
  }
  if (binding.selection?.t !== undefined) parts.push(`T ${binding.selection.t + 1}`);
  if (binding.selection?.level !== undefined && binding.selection.level > 0) {
    parts.push(`L${binding.selection.level}`);
  }
  return parts.length > 0 ? parts.join(", ") : binding.shape.join(" × ");
}

function sourceSampleSummary(
  sampleDoc: ResearchSnapshot["samples"][number] | undefined,
): {
  assigned: boolean;
  study: string | null;
  summary: string;
} {
  const data = sampleDoc?.data;
  const study = data?.study?.trim() ?? "";
  const sample = data?.sample?.trim() ?? "";
  const condition = data?.condition?.trim() ?? "";
  if (!study || !sample || !condition) {
    return { assigned: false, study: null, summary: "Assign study, sample, and condition in Samples first" };
  }
  const rep = data?.biological_replicate?.trim();
  const well = [data?.plate?.trim(), data?.well?.trim()].filter(Boolean).join(" ");
  return {
    assigned: true,
    study,
    summary: [sample, condition, rep || "Unassigned replicate", well || null].filter(Boolean).join(", "),
  };
}

function revisionLabel(result: ResearchResult): string {
  return `${result.method_label ?? result.kind}, ${result.object_count.toLocaleString()} obj, rev ${result.revision_hash.slice(0, 8)}`;
}

interface SourceEligibility {
  source: ResearchSource;
  sampleAssigned: boolean;
  sampleStudy: string | null;
  sampleSummary: string;
  eligibleResults: ResearchResult[];
  ineligibleReason: string;
}

export function StudyCellsPanel({
  onTrain,
  api,
  snapshot,
  active = true,
  busy = false,
  activeImageObject = null,
  findRequest = null,
  seed = null,
  onLocateRow,
  onSnapshot,
  onOpenTableChange,
}: StudyCellsPanelProps) {
  // Saved table list & active anchored snapshot page
  const [tables, setTables] = useState<ObservationListItem[]>([]);
  const [listTotal, setListTotal] = useState(0);
  const [listOffset, setListOffset] = useState(0);
  const [tablesLoaded, setTablesLoaded] = useState(false);
  const [tablesLoading, setTablesLoading] = useState(false);

  const [activeTableId, setActiveTableId] = useState<string | null>(null);
  const [page, setPage] = useState<ObservationTablePage | null>(null);
  const [pageSize, setPageSize] = useState<number>(OBSERVATION_DEFAULT_LIMIT);
  const [highlightedRowKey, setHighlightedRowKey] = useState<string | null>(null);

  // Saved-table distribution & hierarchical summary state (one validated query per table)
  const [plot, setPlot] = useState<ObservationPlotResponse | null>(null);
  const [plotLoading, setPlotLoading] = useState(false);
  const [plotError, setPlotError] = useState("");
  const [plotRefresh, setPlotRefresh] = useState(0);

  // Builder state (compact per-source revision selection)
  const [builderOpen, setBuilderOpen] = useState(true);
  const [builderTouched, setBuilderTouched] = useState(false);
  const [sourceFilter, setSourceFilter] = useState("");
  const [selectedSourceIds, setSelectedSourceIds] = useState<string[]>([]);
  const [revisionBySource, setRevisionBySource] = useState<Record<string, string>>({});
  const [compartment, setCompartment] = useState<ObservationCompartment | "">("");
  const [metricsByResult, setMetricsByResult] = useState<Record<string, string>>({});
  const [declaration, setDeclaration] = useState<ObservationDeclaration>({
    channel: "",
    acquisition_context: "",
    rationale: "",
  });

  // Catalog state
  const [catalog, setCatalog] = useState<{ identity: string; value: IntensityCatalog } | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState("");
  const [catalogRefresh, setCatalogRefresh] = useState(0);

  // Async feedback
  const [pending, setPending] = useState("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const pairedDrafts = useRef(new Map<string, ContrastDesign>());
  const mounted = useRef(true);
  const listGen = useRef(0);
  const pageGen = useRef(0);
  const catalogGen = useRef(0);
  const plotGen = useRef(0);
  const onSnapshotRef = useRef(onSnapshot);
  onSnapshotRef.current = onSnapshot;
  const onOpenTableChangeRef = useRef(onOpenTableChange);
  onOpenTableChangeRef.current = onOpenTableChange;
  const rowRefs = useRef(new Map<string, HTMLTableRowElement>());
  const pageStateRef = useRef({ activeTableId, page, pageSize });
  pageStateRef.current = { activeTableId, page, pageSize };

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      listGen.current++;
      pageGen.current++;
      catalogGen.current++;
      plotGen.current++;
    };
  }, []);

  useEffect(() => {
    onOpenTableChangeRef.current?.(activeTableId);
  }, [activeTableId]);

  const sourceEligibility = useMemo<SourceEligibility[]>(() => {
    const samplesBySource = new Map(snapshot.samples.map((entry) => [entry.id, entry]));
    const resultsBySource = new Map<string, ResearchResult[]>();
    for (const row of snapshot.results) {
      let bucket = resultsBySource.get(row.source_id);
      if (!bucket) {
        bucket = [];
        resultsBySource.set(row.source_id, bucket);
      }
      bucket.push(row);
    }
    return snapshot.sources.map((source) => {
      const sample = sourceSampleSummary(samplesBySource.get(source.id));
      const sourceResults = resultsBySource.get(source.id) ?? [];
      const candidates = sourceResults.filter(isObservationResultCandidate);
      const eligibleResults: ResearchResult[] = [];
      let pendingCount = 0;
      let excludedCount = 0;
      let relinkBlockedReviewedV2 = false;
      for (const row of candidates) {
        const disposition = dispositionOf(row);
        if (disposition === "reviewed") {
          if (row.schema !== "loci.research-result/v2" || source.locator_state !== "relink-required") {
            eligibleResults.push(row);
          } else {
            relinkBlockedReviewedV2 = true;
          }
        } else if (disposition === "pending") {
          pendingCount++;
        } else if (disposition === "excluded") {
          excludedCount++;
        }
      }
      let ineligibleReason = "";
      if (!sample.assigned) {
        ineligibleReason = sample.summary;
      } else if (sourceResults.length === 0) {
        ineligibleReason = "No saved results on this field";
      } else if (eligibleResults.length === 0) {
        if (!candidates.length) ineligibleReason = "No supported object measurement revisions on this field";
        else if (source.locator_state === "relink-required" && relinkBlockedReviewedV2)
          ineligibleReason = "Relink the original source to verify this indexed field";
        else if (pendingCount > 0 && excludedCount > 0)
          ineligibleReason = `${pendingCount} pending, ${excludedCount} excluded — review a revision first`;
        else if (pendingCount > 0) ineligibleReason = "Review pending in Review & export";
        else ineligibleReason = "Excluded revisions cannot enter a cell table";
      }
      return {
        source,
        sampleAssigned: sample.assigned,
        sampleStudy: sample.study,
        sampleSummary: sample.summary,
        eligibleResults,
        ineligibleReason,
      };
    });
  }, [snapshot.sources, snapshot.results, snapshot.samples]);

  const eligibilityBySource = useMemo(
    () => new Map(sourceEligibility.map((entry) => [entry.source.id, entry])),
    [sourceEligibility],
  );

  // Resolve exact chosen revision per selected source
  const resolvedSelection = useMemo(() => {
    const items: Array<{ sourceId: string; result: ResearchResult | null; eligibility: SourceEligibility | null }> = [];
    for (const sourceId of selectedSourceIds) {
      const entry = eligibilityBySource.get(sourceId) ?? null;
      const chosenKey = revisionBySource[sourceId];
      let result: ResearchResult | null = null;
      if (entry) {
        if (chosenKey) {
          result = entry.eligibleResults.find((row) => `${row.id}:${row.revision_hash}` === chosenKey) ?? null;
        } else if (entry.eligibleResults.length > 0) {
          result = entry.eligibleResults[entry.eligibleResults.length - 1];
        }
      }
      items.push({ sourceId, result, eligibility: entry });
    }
    return items;
  }, [selectedSourceIds, revisionBySource, eligibilityBySource]);

  const exactSelectedResults = useMemo(
    () => resolvedSelection.map((entry) => entry.result).filter((row): row is ResearchResult => Boolean(row)),
    [resolvedSelection],
  );

  const selectedStudies = useMemo(() => {
    const studies = new Set<string>();
    for (const entry of resolvedSelection) {
      if (entry.eligibility?.sampleStudy) studies.add(entry.eligibility.sampleStudy);
    }
    return studies;
  }, [resolvedSelection]);

  const totalSelectedObjects = useMemo(
    () => exactSelectedResults.reduce((sum, row) => sum + row.object_count, 0),
    [exactSelectedResults],
  );

  const scopeReason = useMemo(() => {
    if (selectedSourceIds.length === 0) return "Select at least one reviewed, sample-assigned field.";
    if (selectedSourceIds.length > OBSERVATION_MAX_FIELDS)
      return `Select at most ${OBSERVATION_MAX_FIELDS} fields.`;
    if (resolvedSelection.some((entry) => !entry.eligibility || !entry.eligibility.sampleAssigned))
      return "Every selected field must have assigned study, sample, and condition metadata.";
    if (resolvedSelection.some((entry) => !entry.result))
      return "Choose an available reviewed revision for every selected field.";
    if (selectedStudies.size > 1)
      return "All selected fields must belong to the same study declaration.";
    if (totalSelectedObjects > OBSERVATION_MAX_ROWS)
      return `Selected revisions exceed the ${OBSERVATION_MAX_ROWS.toLocaleString()} object limit.`;
    return "";
  }, [selectedSourceIds.length, resolvedSelection, selectedStudies.size, totalSelectedObjects]);

  const catalogIdentity = useMemo(
    () =>
      JSON.stringify(
        exactSelectedResults.map((row) => [
          row.id,
          row.revision_hash,
          row.source_id,
          row.source_sha256 ?? null,
          row.review?.disposition ?? "pending",
        ]),
      ),
    [exactSelectedResults],
  );

  const currentCatalog = catalog?.identity === catalogIdentity ? catalog.value : null;

  const availableCompartments = useMemo(() => {
    if (!currentCatalog?.results.length) return [];
    return COMPARTMENTS.filter((part) =>
      currentCatalog.results.some((row) =>
        row.descriptors.some((descriptor) => isMeanDescriptor(descriptor, part)),
      ),
    );
  }, [currentCatalog]);

  const missingFeatureFields = useMemo(() => {
    if (!currentCatalog || !compartment) return [];
    return currentCatalog.results
      .filter((row) => !row.descriptors.some((descriptor) => isMeanDescriptor(descriptor, compartment)))
      .map((row) => eligibilityBySource.get(row.source_id)?.source.name ?? row.name);
  }, [currentCatalog, compartment, eligibilityBySource]);

  const createReason = useMemo(() => {
    if (scopeReason) return scopeReason;
    if (catalogLoading) return "Reading stored raw-channel features…";
    if (catalogError) return catalogError;
    if (!currentCatalog) return "Load stored raw-channel features for the selected revisions.";
    if (availableCompartments.length === 0)
      return "None of the selected revisions store a supported raw-channel mean feature.";
    if (!compartment || !availableCompartments.includes(compartment))
      return "Choose a measured compartment.";
    if (missingFeatureFields.length > 0)
      return `Cannot build table: ${missingFeatureFields.join(", ")} cannot supply a stored ${COMPARTMENT_LABELS[compartment].toLowerCase()} raw-channel mean. Deselect ineligible fields or choose another revision.`;
    if (
      currentCatalog.results.some(
        (row) =>
          !row.descriptors.some(
            (descriptor) =>
              descriptor.id === metricsByResult[row.result_id] && isMeanDescriptor(descriptor, compartment),
          ),
      )
    ) {
      return "Choose an explicit stored channel mean for every selected field.";
    }
    if (!declaration.channel.trim() || !declaration.acquisition_context.trim() || !declaration.rationale.trim()) {
      return "Describe the shared channel, acquisition context, and comparability rationale.";
    }
    return "";
  }, [
    scopeReason,
    catalogLoading,
    catalogError,
    currentCatalog,
    availableCompartments,
    compartment,
    missingFeatureFields,
    metricsByResult,
    declaration,
  ]);

  const locked = busy || Boolean(pending);

  // Seed from Review & export if triggered
  useEffect(() => {
    if (!seed) return;
    const { result } = seed;
    const key = `${result.id}:${result.revision_hash}`;
    setBuilderOpen(true);
    setBuilderTouched(true);
    setSelectedSourceIds((old) => (old.includes(result.source_id) ? old : [...old, result.source_id]));
    setRevisionBySource((old) => ({ ...old, [result.source_id]: key }));
    setError("");
    setNotice("");
  }, [seed?.serial]);

  // Fetch the observation feature catalog for selected exact revisions
  useEffect(() => {
    if (!active || !builderOpen || scopeReason || catalog?.identity === catalogIdentity) {
      setCatalogLoading(false);
      return;
    }
    const token = ++catalogGen.current;
    setCatalogLoading(true);
    setCatalogError("");
    void api
      .execute("experiment_observations_catalog", { result_ids: exactSelectedResults.map((row) => row.id) })
      .then((response) => {
        if (!mounted.current || token !== catalogGen.current) return;
        const value = response as IntensityCatalog;
        if (
          value?.schema !== "loci.experiment-intensity-catalog/v1" ||
          !Array.isArray(value.results) ||
          value.results.length !== exactSelectedResults.length ||
          value.results.some(
            (row, index) =>
              row.result_id !== exactSelectedResults[index].id ||
              row.revision_hash !== exactSelectedResults[index].revision_hash ||
              row.source_id !== exactSelectedResults[index].source_id ||
              row.review_status !== "reviewed" ||
              !Array.isArray(row.descriptors) ||
              row.descriptors.some((descriptor) => !isMeanDescriptor(descriptor)),
          )
        ) {
          throw new Error("Stored feature choices do not match these exact revisions. Retry loading features.");
        }
        setCatalog({ identity: catalogIdentity, value });
      })
      .catch((caught) => {
        if (mounted.current && token === catalogGen.current) {
          setCatalogError(cleanMessage(caught, "Could not load stored raw-channel features."));
        }
      })
      .finally(() => {
        if (mounted.current && token === catalogGen.current) setCatalogLoading(false);
      });
    return () => {
      catalogGen.current++;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [api, active, builderOpen, catalogIdentity, scopeReason, catalogRefresh]);

  const loadTablePage = useCallback(
    async (
      tableId: string,
      offset: number,
      limit: number,
      options?: { highlightKey?: string | null; statusNotice?: string },
    ): Promise<ObservationTablePage | null> => {
      const token = ++pageGen.current;
      setPending("Loading cell table");
      setError("");
      try {
        const raw = await api.execute("experiment_observations_get", {
          table_id: tableId,
          offset,
          limit,
        });
        if (!mounted.current || token !== pageGen.current) return null;
        const checked = checkedObservationTablePage(raw, tableId);
        setActiveTableId(checked.table_id);
        setPage(checked);
        setPageSize(limit);
        if (options && "highlightKey" in options) {
          setHighlightedRowKey(options.highlightKey ?? null);
        }
        if (options?.statusNotice !== undefined) {
          setNotice(options.statusNotice);
        }
        return checked;
      } catch (caught) {
        if (mounted.current && token === pageGen.current) {
          setError(cleanMessage(caught, "Could not load the saved cell table."));
        }
        return null;
      } finally {
        if (mounted.current && token === pageGen.current) setPending("");
      }
    },
    [api],
  );

  const refreshSavedTables = useCallback(
    async (offset = listOffset, autoOpenFirst = false): Promise<ObservationListItem[]> => {
      const token = ++listGen.current;
      setTablesLoading(true);
      try {
        const raw = await api.execute("experiment_observations_list", {
          offset,
          limit: OBSERVATION_DEFAULT_LIMIT,
        });
        if (!mounted.current || token !== listGen.current) return [];
        const checked = checkedObservationListResponse(raw);
        setTables(checked.tables);
        setListTotal(checked.total);
        setListOffset(checked.offset);
        setTablesLoaded(true);
        if (
          autoOpenFirst &&
          checked.tables.length > 0 &&
          !pageStateRef.current.activeTableId &&
          !builderTouched
        ) {
          setBuilderOpen(false);
          await loadTablePage(checked.tables[0].table_id, 0, pageStateRef.current.pageSize);
        }
        return checked.tables;
      } catch (caught) {
        if (mounted.current && token === listGen.current) {
          setError(cleanMessage(caught, "Could not list saved cell tables."));
        }
        return [];
      } finally {
        if (mounted.current && token === listGen.current) setTablesLoading(false);
      }
    },
    [api, listOffset, builderTouched, loadTablePage],
  );

  // Load saved tables when the Cells tab first becomes active
  useEffect(() => {
    if (!active || tablesLoaded) return;
    void refreshSavedTables(0, true);
  }, [active, tablesLoaded, refreshSavedTables]);

  // Fetch bounded full-table ECDF + hierarchical summary once per opened saved table
  useEffect(() => {
    if (!active || !activeTableId) {
      if (!activeTableId) {
        setPlot(null);
        setPlotError("");
        setPlotLoading(false);
      }
      return;
    }
    const token = ++plotGen.current;
    setPlotLoading(true);
    setPlotError("");
    setPlot((current) => (current?.table_id === activeTableId ? current : null));
    void api
      .execute("experiment_observations_plot", { table_id: activeTableId })
      .then((raw) => {
        if (!mounted.current || token !== plotGen.current) return;
        const checked = checkedObservationPlotResponse(raw, activeTableId);
        setPlot(checked);
      })
      .catch((caught) => {
        if (mounted.current && token === plotGen.current) {
          setPlot(null);
          setPlotError(cleanMessage(caught, "Could not load the saved cell distribution."));
        }
      })
      .finally(() => {
        if (mounted.current && token === plotGen.current) setPlotLoading(false);
      });
    return () => {
      plotGen.current++;
    };
  }, [api, active, activeTableId, plotRefresh]);

  // Exact off-page find flow: calls experiment_observations_get with find ONLY (forbids offset/limit),
  // then loads the exact containing page and highlights the unique row.
  const findObjectInTable = useCallback(
    async (
      target: ObservationFindTarget,
      explicitTableId?: string,
      fromImage = false,
    ): Promise<{ page: ObservationTablePage; row: ObservationRow } | null> => {
      const token = ++pageGen.current;
      setPending("Locating object in cell table");
      setHighlightedRowKey(null);
      setError("");
      setNotice("");
      try {
        let tableId = explicitTableId ?? pageStateRef.current.activeTableId;
        if (!tableId) {
          const rawList = await api.execute("experiment_observations_list", {
            offset: 0,
            limit: OBSERVATION_DEFAULT_LIMIT,
          });
          if (!mounted.current || token !== pageGen.current) return null;
          const listed = checkedObservationListResponse(rawList);
          setTables(listed.tables);
          setListTotal(listed.total);
          setListOffset(listed.offset);
          setTablesLoaded(true);
          if (listed.tables.length === 0) {
            throw new Error("No saved cell table exists in this study yet. Create one first.");
          }
          tableId = listed.tables[0].table_id;
        }

        const rawFound = await api.execute("experiment_observations_get", {
          table_id: tableId,
          find: {
            source_id: target.source_id,
            result_id: target.result_id,
            revision_hash: target.revision_hash,
            label: target.label,
          },
        });
        if (!mounted.current || token !== pageGen.current) return null;
        const foundPage = checkedObservationFindResponse(rawFound, tableId, target);
        const foundRow = foundPage.rows[0];
        const foundKey = observationRowKey(foundRow);
        const currentLimit = pageStateRef.current.pageSize;
        const targetOffset = Math.floor(foundPage.offset / currentLimit) * currentLimit;
        const pageNumber = Math.floor(foundPage.offset / currentLimit) + 1;

        const existing = pageStateRef.current.page;
        let resolvedPage: ObservationTablePage;
        if (
          existing &&
          existing.table_id === tableId &&
          existing.offset === targetOffset &&
          existing.limit === currentLimit &&
          existing.rows.some((entry) => observationRowKey(entry) === foundKey)
        ) {
          resolvedPage = existing;
        } else {
          const rawTargetPage = await api.execute("experiment_observations_get", {
            table_id: tableId,
            offset: targetOffset,
            limit: currentLimit,
          });
          if (!mounted.current || token !== pageGen.current) return null;
          resolvedPage = checkedObservationTablePage(rawTargetPage, tableId);
          if (!resolvedPage.rows.some((entry) => observationRowKey(entry) === foundKey)) {
            throw new Error("The located object row was absent from its expected saved table page.");
          }
        }

        if (fromImage) resolveObservationNavigationTarget(snapshot, resolvedPage, foundRow);
        const binding = resolvedPage.bindings.find(
          (entry) =>
            entry.source_id === foundRow.source_id &&
            entry.result_id === foundRow.result_id &&
            entry.revision_hash === foundRow.revision_hash,
        );
        setBuilderOpen(false);
        setActiveTableId(resolvedPage.table_id);
        setPage(resolvedPage);
        setHighlightedRowKey(foundKey);
        setNotice(
          `Located object #${foundRow.label} in ${binding?.source_name ?? foundRow.source_id} (row ${foundPage.offset + 1} of ${foundPage.total}, page ${pageNumber}).`,
        );
        return { page: resolvedPage, row: foundRow };
      } catch (caught) {
        if (mounted.current && token === pageGen.current) {
          setError(
            cleanMessage(
              caught,
              "This object revision is not in the currently open saved cell table.",
            ),
          );
        }
        return null;
      } finally {
        if (mounted.current && token === pageGen.current) setPending("");
      }
    },
    [api, snapshot],
  );

  // Trigger external find requests (from image click or "Show in Cells table" button)
  const lastFindSerial = useRef<number | null>(null);
  useEffect(() => {
    if (!findRequest || findRequest.serial === lastFindSerial.current) return;
    lastFindSerial.current = findRequest.serial;
    if (findRequest.target) void findObjectInTable(findRequest.target, findRequest.tableId, true);
    else {
      pageGen.current++;
      setPending("");
      setHighlightedRowKey(null);
      setNotice("");
      setError("");
    }
  }, [findRequest, findObjectInTable]);

  // Scroll highlighted row into view when visible on current page
  useEffect(() => {
    if (!highlightedRowKey || !active) return;
    const node = rowRefs.current.get(highlightedRowKey);
    if (node && typeof node.scrollIntoView === "function") {
      node.scrollIntoView({ block: "nearest" });
    }
  }, [highlightedRowKey, page, active]);

  const handleCreate = async () => {
    if (locked || createReason || !compartment) return;
    setPending("Creating saved cell table");
    setError("");
    setNotice("");
    try {
      const request = checkedObservationCreateRequest({
        selections: exactSelectedResults.map((row) => ({
          result_id: row.id,
          revision_hash: row.revision_hash,
          metric_id: metricsByResult[row.id],
        })),
        compartment,
        policy: OBSERVATION_POLICY,
        declaration: { ...declaration },
      });
      const created = checkedObservationCreateResponse(
        await api.execute("experiment_observations_create", { ...request }),
      );
      if (!mounted.current) return;
      setBuilderOpen(false);
      await refreshSavedTables(0, false);
      if (!mounted.current) return;
      const opened = await loadTablePage(created.table_id, 0, pageSize, {
        highlightKey: null,
        statusNotice: `Saved cell table ${created.table_id.slice(0, 8)} created from ${request.selections.length} ${request.selections.length === 1 ? "field" : "fields"}.`,
      });
      const nextSnapshot = await api.getSnapshot();
      if (mounted.current && nextSnapshot) onSnapshotRef.current(nextSnapshot);
      if (!opened && mounted.current) {
        setNotice(`Saved cell table ${created.table_id.slice(0, 8)} created.`);
      }
    } catch (caught) {
      if (mounted.current) {
        setError(cleanMessage(caught, "Could not create the saved cell table."));
      }
    } finally {
      if (mounted.current) setPending("");
    }
  };

  const handleLocateRow = async (row: ObservationRow) => {
    if (!page || locked) return;
    setError("");
    setNotice("");
    setHighlightedRowKey(observationRowKey(row));
    try {
      await onLocateRow(page, row);
    } catch (caught) {
      if (mounted.current) {
        setError(cleanMessage(caught, "Could not locate this object in the image."));
      }
    }
  };

  const handleLocateTableObject = useCallback(
    async (target: ObservationFindTarget) => {
      const tableId = pageStateRef.current.activeTableId;
      if (!tableId || locked) return;
      const found = await findObjectInTable(target, tableId);
      if (!found || !mounted.current) return;
      try {
        await onLocateRow(found.page, found.row);
      } catch (caught) {
        if (mounted.current) {
          setError(cleanMessage(caught, "Could not locate this object in the image."));
        }
      }
    },
    [findObjectInTable, locked, onLocateRow],
  );

  const bindingByKey = useMemo(() => {
    const map = new Map<string, ObservationBinding>();
    if (!page) return map;
    for (const binding of page.bindings) {
      map.set(
        JSON.stringify([binding.source_id, binding.result_id, binding.revision_hash]),
        binding,
      );
    }
    return map;
  }, [page]);

  const featureById = useMemo(() => {
    const map = new Map<string, ObservationFeature>();
    if (!page) return map;
    for (const feature of page.features) map.set(feature.id, feature);
    return map;
  }, [page]);

  const snapshotDrift = useMemo(
    () => (page ? describeObservationSnapshotDrift(snapshot, page.bindings) : []),
    [snapshot, page],
  );

  const filteredSources = useMemo(() => {
    const query = sourceFilter.trim().toLowerCase();
    if (!query) return sourceEligibility;
    return sourceEligibility.filter(
      (entry) =>
        entry.source.name.toLowerCase().includes(query) ||
        entry.sampleSummary.toLowerCase().includes(query),
    );
  }, [sourceEligibility, sourceFilter]);

  const eligibleSourceIds = useMemo(
    () =>
      sourceEligibility
        .filter((entry) => entry.sampleAssigned && entry.eligibleResults.length > 0)
        .map((entry) => entry.source.id),
    [sourceEligibility],
  );

  const currentPageIndex = page ? Math.floor(page.offset / page.limit) : 0;
  const totalPages = page ? Math.max(1, Math.ceil(page.total / page.limit)) : 1;
  const rangeStart = page && page.rows.length > 0 ? page.offset + 1 : 0;
  const rangeEnd = page ? page.offset + page.rows.length : 0;

  return (
    <section
      className="research-panel study-cells"
      aria-label="Study cells"
      aria-busy={Boolean(pending) || catalogLoading || tablesLoading}
      data-cells-active-table-id={page?.table_id ?? ""}
    >
      <div className="cells-title">
        <h2>Cells</h2>
        {onTrain && <button type="button" onClick={onTrain}>Train &amp; adapt…</button>}
      </div>
      <p>
        Join stored raw-channel object measurements across selected fields into a persistent,
        revision-bound cell table. Saved tables remain anchored to their exact snapshot.
      </p>

      <div className="cells-saved-bar" role="region" aria-label="Saved cell tables">
        <label>
          Saved cell table ({listTotal})
          <select
            aria-label="Saved cell table"
            value={activeTableId ?? ""}
            disabled={locked || tablesLoading || tables.length === 0}
            onChange={(event) => {
              const nextId = event.target.value;
              if (!nextId || nextId === activeTableId) return;
              setBuilderOpen(false);
              void loadTablePage(nextId, 0, pageSize, { highlightKey: null, statusNotice: "" });
            }}
          >
            {tables.length === 0 ? (
              <option value="">No saved cell tables</option>
            ) : (
              <>
                {!activeTableId && <option value="">Choose a saved cell table</option>}
                {tables.map((item) => (
                  <option key={item.table_id} value={item.table_id}>
                    {item.table_id.slice(0, 8)}, {item.total.toLocaleString()}{" "}
                    {item.total === 1 ? "object" : "objects"}, {formatUtcTimestamp(item.created_at)}
                  </option>
                ))}
              </>
            )}
          </select>
        </label>
        <div className="cells-saved-actions">
          <button
            type="button"
            disabled={locked || tablesLoading}
            onClick={() => void refreshSavedTables(listOffset, false)}
          >
            Refresh tables
          </button>
          {listOffset > 0 && (
            <button
              type="button"
              disabled={locked || tablesLoading}
              onClick={() =>
                void refreshSavedTables(Math.max(0, listOffset - OBSERVATION_DEFAULT_LIMIT), false)
              }
            >
              Newer tables
            </button>
          )}
          {listOffset + tables.length < listTotal && (
            <button
              type="button"
              disabled={locked || tablesLoading}
              onClick={() => void refreshSavedTables(listOffset + OBSERVATION_DEFAULT_LIMIT, false)}
            >
              Older tables
            </button>
          )}
          <button
            type="button"
            aria-expanded={builderOpen}
            disabled={locked}
            onClick={() => {
              setBuilderTouched(true);
              setBuilderOpen((open) => !open);
            }}
          >
            {builderOpen && page ? "Hide table builder" : "New cell table"}
          </button>
        </div>
      </div>

      {builderOpen && (
        <fieldset className="cells-builder" disabled={locked}>
          <legend>Build cell table</legend>
          <p className="cells-hint">
            One exact reviewed revision per source, assigned sample metadata, single study, up
            to {OBSERVATION_MAX_FIELDS} fields and {OBSERVATION_MAX_ROWS.toLocaleString()} objects.
          </p>

          {snapshot.sources.length === 0 ? (
            <p className="cells-hint">Add images, segment objects, review revisions, and assign sample metadata first.</p>
          ) : (
            <>
              <div className="cells-builder-toolbar">
                {snapshot.sources.length > 6 && (
                  <input
                    type="search"
                    aria-label="Filter study fields"
                    placeholder="Filter fields or conditions…"
                    value={sourceFilter}
                    onChange={(event) => setSourceFilter(event.target.value)}
                  />
                )}
                {eligibleSourceIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setBuilderTouched(true);
                      const capped = eligibleSourceIds.slice(0, OBSERVATION_MAX_FIELDS);
                      setSelectedSourceIds(capped);
                      setRevisionBySource((old) => {
                        const next = { ...old };
                        for (const id of capped) {
                          if (!next[id]) {
                            const entry = eligibilityBySource.get(id);
                            const latest = entry?.eligibleResults.at(-1);
                            if (latest) next[id] = `${latest.id}:${latest.revision_hash}`;
                          }
                        }
                        return next;
                      });
                      setError("");
                      setNotice("");
                    }}
                  >
                    Select eligible fields ({Math.min(eligibleSourceIds.length, OBSERVATION_MAX_FIELDS)})
                  </button>
                )}
                {selectedSourceIds.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedSourceIds([]);
                      setMetricsByResult({});
                      setCompartment("");
                      setError("");
                      setNotice("");
                    }}
                  >
                    Clear selection
                  </button>
                )}
              </div>

              <div className="cells-source-list" role="group" aria-label="Study fields for cell table">
                {filteredSources.map((entry) => {
                  const { source, sampleAssigned, sampleSummary, eligibleResults, ineligibleReason } = entry;
                  const checked = selectedSourceIds.includes(source.id);
                  const eligible = sampleAssigned && eligibleResults.length > 0;
                  const chosenKey =
                    revisionBySource[source.id] ??
                    (eligibleResults.length > 0
                      ? `${eligibleResults[eligibleResults.length - 1].id}:${eligibleResults[eligibleResults.length - 1].revision_hash}`
                      : "");
                  const chosenResult =
                    eligibleResults.find((row) => `${row.id}:${row.revision_hash}` === chosenKey) ?? null;

                  return (
                    <div
                      key={source.id}
                      className="cells-source-row"
                      data-cells-source-id={source.id}
                      data-eligible={eligible ? "true" : "false"}
                    >
                      <div className="cells-source-header">
                        <label className="cells-source-toggle">
                          <input
                            type="checkbox"
                            aria-label={`Include field: ${source.name}`}
                            checked={checked}
                            disabled={!checked && !eligible}
                            onChange={(event) => {
                              setBuilderTouched(true);
                              setError("");
                              setNotice("");
                              if (event.target.checked) {
                                setSelectedSourceIds((old) =>
                                  old.includes(source.id) ? old : [...old, source.id],
                                );
                                if (chosenKey) {
                                  setRevisionBySource((old) => ({ ...old, [source.id]: chosenKey }));
                                }
                              } else {
                                setSelectedSourceIds((old) => old.filter((id) => id !== source.id));
                              }
                            }}
                          />
                          <span>
                            <span className="cells-source-name">{source.name}</span>
                            <span className="cells-source-meta">
                              {eligible ? sampleSummary : ineligibleReason}
                            </span>
                          </span>
                        </label>

                        {eligibleResults.length > 1 && (
                          <select
                            className="cells-revision-select"
                            aria-label={`Result revision for ${source.name}`}
                            value={chosenKey}
                            disabled={!eligible}
                            onChange={(event) => {
                              const nextKey = event.target.value;
                              setRevisionBySource((old) => ({ ...old, [source.id]: nextKey }));
                              setError("");
                              setNotice("");
                            }}
                          >
                            {eligibleResults.map((row) => {
                              const value = `${row.id}:${row.revision_hash}`;
                              return (
                                <option key={value} value={value}>
                                  {revisionLabel(row)}
                                </option>
                              );
                            })}
                          </select>
                        )}
                        {eligibleResults.length === 1 && (
                          <span className="cells-revision-badge">{revisionLabel(eligibleResults[0])}</span>
                        )}
                      </div>

                      {chosenResult && (
                        <details className="cells-details">
                          <summary aria-label={`Technical identity for ${source.name}`}>
                            Technical identity
                          </summary>
                          <dl className="cells-identity">
                            <div><dt>Source ID</dt><dd>{source.id}</dd></div>
                            <div><dt>Source SHA-256</dt><dd>{source.sha256}</dd></div>
                            <div><dt>Result ID</dt><dd>{chosenResult.id}</dd></div>
                            <div><dt>Revision SHA-256</dt><dd>{chosenResult.revision_hash}</dd></div>
                            <div><dt>Created</dt><dd>{chosenResult.created_at}</dd></div>
                          </dl>
                        </details>
                      )}
                    </div>
                  );
                })}
              </div>

              {selectedSourceIds.length > 0 && !scopeReason && (
                <>
                  <label>
                    Compartment
                    <select
                      aria-label="Cell feature compartment"
                      value={compartment}
                      disabled={catalogLoading || availableCompartments.length === 0}
                      onChange={(event) => {
                        setCompartment(event.target.value as ObservationCompartment | "");
                        setMetricsByResult({});
                      }}
                    >
                      <option value="">Choose measured compartment</option>
                      {availableCompartments.map((part) => (
                        <option key={part} value={part}>
                          {COMPARTMENT_LABELS[part]} mean
                        </option>
                      ))}
                    </select>
                  </label>

                  {currentCatalog && compartment && (
                    <div className="cells-channel-grid">
                      {currentCatalog.results.map((row) => {
                        const sourceName =
                          eligibilityBySource.get(row.source_id)?.source.name ?? row.name;
                        const matchingDescriptors = row.descriptors.filter((descriptor) =>
                          isMeanDescriptor(descriptor, compartment),
                        );
                        return (
                          <label
                            key={row.result_id}
                            data-cells-channel-result-id={row.result_id}
                            data-revision-hash={row.revision_hash}
                          >
                            {sourceName}
                            {matchingDescriptors.length === 0 ? (
                              <span className="cells-caution">
                                No stored {COMPARTMENT_LABELS[compartment].toLowerCase()} mean on
                                this revision.
                              </span>
                            ) : (
                              <select
                                aria-label={`Stored channel feature for ${sourceName}`}
                                value={metricsByResult[row.result_id] ?? ""}
                                onChange={(event) =>
                                  setMetricsByResult((old) => ({
                                    ...old,
                                    [row.result_id]: event.target.value,
                                  }))
                                }
                              >
                                <option value="">Choose stored channel mean</option>
                                {matchingDescriptors.map((descriptor) => (
                                  <option key={descriptor.id} value={descriptor.id}>
                                    {descriptor.channel}, {descriptor.label}
                                  </option>
                                ))}
                              </select>
                            )}
                          </label>
                        );
                      })}
                    </div>
                  )}

                  <div className="cells-declaration-grid">
                    <label>
                      Shared channel declaration
                      <input
                        aria-label="Cells shared channel declaration"
                        maxLength={256}
                        value={declaration.channel}
                        onChange={(event) =>
                          setDeclaration((old) => ({ ...old, channel: event.target.value }))
                        }
                      />
                    </label>
                    <label>
                      Acquisition context
                      <textarea
                        aria-label="Cells acquisition context"
                        maxLength={2048}
                        rows={2}
                        value={declaration.acquisition_context}
                        onChange={(event) =>
                          setDeclaration((old) => ({
                            ...old,
                            acquisition_context: event.target.value,
                          }))
                        }
                      />
                    </label>
                    <label>
                      Comparability rationale
                      <textarea
                        aria-label="Cells comparability rationale"
                        maxLength={2048}
                        rows={2}
                        value={declaration.rationale}
                        onChange={(event) =>
                          setDeclaration((old) => ({ ...old, rationale: event.target.value }))
                        }
                      />
                    </label>
                  </div>
                </>
              )}

              {createReason && <p className="cells-hint">{createReason}</p>}
              {catalogError && (
                <button
                  type="button"
                  disabled={locked}
                  onClick={() => {
                    setCatalog(null);
                    setCatalogError("");
                    setCatalogRefresh((count) => count + 1);
                  }}
                >
                  Retry stored features
                </button>
              )}

              <div className="research-actions">
                <button
                  type="button"
                  disabled={locked || Boolean(createReason)}
                  onClick={() => void handleCreate()}
                >
                  Create cell table
                </button>
              </div>
            </>
          )}
        </fieldset>
      )}

      {pending && <p role="status">{pending}…</p>}
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}

      {page && (
        <section
          className="cells-table-viewer"
          aria-label="Saved cell table"
          data-cells-table-id={page.table_id}
        >
          <div className="cells-snapshot-header">
            <h3>Saved cell table, {page.table_id.slice(0, 8)}</h3>
            <span className="cells-snapshot-meta">
              {page.total.toLocaleString()} {page.total === 1 ? "object" : "objects"},{" "}
              {page.bindings.length} {page.bindings.length === 1 ? "field" : "fields"},{" "}
              {formatUtcTimestamp(page.created_at)}
            </span>
          </div>
          <p className="cells-hint">
            Anchored to immutable saved snapshot. One exact reviewed revision per source.
          </p>

          {active && activeTableId === page.table_id && (
            <CellTableExport key={`export:${page.table_id}`} tableId={page.table_id} api={api} disabled={locked} />
          )}

          {snapshotDrift.length > 0 && (
            <div className="cells-drift-notice" role="status">
              Anchored to saved snapshot; live study inputs changed (
              {snapshotDrift
                .map((issue) => `${issue.source_name}: ${issue.reasons.join(", ")}`)
                .join("; ")}
              ). Saved rows remain unchanged; stale or changed targets cannot be located.
            </div>
          )}

          {activeImageObject && (
            <div className="cells-image-selection-bar" role="group" aria-label="Selected image object">
              <span>
                Selected in image: <strong>{activeImageObject.source_name}</strong>, Object #
                {activeImageObject.label}
              </span>
              <button
                type="button"
                disabled={locked}
                aria-label={`Find object ${activeImageObject.label} from ${activeImageObject.source_name} in cell table`}
                onClick={() =>
                  void findObjectInTable(
                    {
                      source_id: activeImageObject.source_id,
                      result_id: activeImageObject.result_id,
                      revision_hash: activeImageObject.revision_hash,
                      label: activeImageObject.label,
                    },
                    page.table_id,
                    true,
                  )
                }
              >
                Find in cell table
              </button>
            </div>
          )}

          {snapshotDrift.length === 0 && (
            <StudyCellScatter key={`scatter:${page.table_id}`} api={api} page={page} tables={tables}
              disabled={locked} selectedRowKey={highlightedRowKey} onLocate={handleLocateTableObject} />
          )}

          {active && activeTableId === page.table_id && plot?.table_id === page.table_id && (
            <StudyCellGallery key={`gallery:${snapshot.project.project_id}:${plot.report_hash}`} api={api} snapshot={snapshot} plot={plot}
              disabled={locked} selected={highlightedRowKey} onLocate={handleLocateTableObject} />
          )}

          {active && activeTableId === page.table_id && snapshotDrift.length === 0 && plot?.table_id === page.table_id && (
            <StudyCellPca key={`pca:${plot.report_hash}`} api={api} page={page} anchor={plot.report_hash}
              tables={tables} disabled={locked} selectedRowKey={highlightedRowKey} onLocate={handleLocateTableObject} />
          )}

          <StudyCellsPlot
            plot={plot?.table_id === page.table_id ? plot : null}
            loading={plotLoading}
            error={plotError}
            selectedRowKey={highlightedRowKey}
            disabled={locked}
            onSelectPoint={(point) => void handleLocateTableObject(point)}
            onRetry={() => setPlotRefresh((count) => count + 1)}
          />

          {active && activeTableId === page.table_id && plot?.table_id === page.table_id && (
            <StudyPairedConditions key={`paired:${plot.report_hash}`} drafts={pairedDrafts.current} api={api} plot={plot} disabled={locked}
              onLocate={handleLocateTableObject} />
          )}

          {plot?.table_id === page.table_id && (
            <StudyCellPopulations key={`populations:${plot.report_hash}`} api={api} plot={plot} active={active} disabled={locked}
              onLocateMember={(row) => void handleLocateTableObject(row)} />
          )}

          <div className="cells-pagination" role="navigation" aria-label="Cell table pagination">
            <span>
              Rows {rangeStart.toLocaleString()}–{rangeEnd.toLocaleString()} of{" "}
              {page.total.toLocaleString()}, Page {currentPageIndex + 1} of {totalPages}
            </span>
            <div className="cells-pagination-controls">
              <label className="cells-page-size">
                <span>Rows per page</span>
                <select
                  aria-label="Cell table page size"
                  value={pageSize}
                  disabled={locked}
                  onChange={(event) => {
                    const nextLimit = Number(event.target.value);
                    setPageSize(nextLimit);
                    void loadTablePage(page.table_id, 0, nextLimit);
                  }}
                >
                  {OBSERVATION_PAGE_SIZES.map((size) => (
                    <option key={size} value={size}>
                      {size}
                    </option>
                  ))}
                </select>
              </label>
              <button
                type="button"
                disabled={locked || page.offset === 0}
                onClick={() => void loadTablePage(page.table_id, 0, pageSize)}
              >
                First
              </button>
              <button
                type="button"
                disabled={locked || page.offset === 0}
                onClick={() =>
                  void loadTablePage(page.table_id, Math.max(0, page.offset - pageSize), pageSize)
                }
              >
                Previous
              </button>
              <button
                type="button"
                disabled={locked || page.offset + page.limit >= page.total}
                onClick={() => void loadTablePage(page.table_id, page.offset + pageSize, pageSize)}
              >
                Next
              </button>
              <button
                type="button"
                disabled={locked || page.offset + page.limit >= page.total}
                onClick={() => {
                  const lastOffset = Math.max(0, (totalPages - 1) * pageSize);
                  void loadTablePage(page.table_id, lastOffset, pageSize);
                }}
              >
                Last
              </button>
            </div>
          </div>

          {page.rows.length === 0 ? (
            <p className="cells-hint">No observations on this page.</p>
          ) : (
            <div className="cells-table-scroll" role="region" aria-label="Cell observations" tabIndex={0}>
              <table className="cells-observations">
                <caption>
                  Stored measurements, snapshot {page.table_id.slice(0, 8)}
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Object</th>
                    <th scope="col">Measurement</th>
                    <th scope="col">Field</th>
                    <th scope="col">Sample &amp; condition</th>
                  </tr>
                </thead>
                <tbody>
                  {page.rows.map((row) => {
                    const rowKey = observationRowKey(row);
                    const binding = bindingByKey.get(
                      JSON.stringify([row.source_id, row.result_id, row.revision_hash]),
                    );
                    const feature = featureById.get(row.feature_id);
                    const isSelected = highlightedRowKey === rowKey;
                    const sampleData = binding?.sample_document.data;
                    const fieldName = binding?.source_name ?? row.source_id;
                    const wellText = [sampleData?.plate, sampleData?.well].filter(Boolean).join(", ");

                    return (
                      <tr
                        key={rowKey}
                        ref={(node) => {
                          if (node) rowRefs.current.set(rowKey, node);
                          else rowRefs.current.delete(rowKey);
                        }}
                        data-cell-row-key={rowKey}
                        data-source-id={row.source_id}
                        data-result-id={row.result_id}
                        data-revision-hash={row.revision_hash}
                        data-label={String(row.label)}
                        data-observation-status={row.status}
                        data-selected={isSelected ? "true" : "false"}
                        aria-selected={isSelected}
                      >
                        <th scope="row">
                          <span className="cells-cell-primary">#{row.label}</span>
                          <button
                            type="button"
                            disabled={locked}
                            aria-label={`Locate object ${row.label} in ${fieldName}`}
                            onClick={() => void handleLocateRow(row)}
                          >
                            Locate
                          </button>
                        </th>
                        <td>
                          {row.status === "value" ? (
                            <div className="cells-measurement">
                              <ScientificNumber value={row.value} />
                              {feature && <span className="cells-value-unit">{feature.unit}</span>}
                            </div>
                          ) : row.status === "null" ? (
                            <span className="cells-status-badge cells-status-null">
                              Null (recorded)
                            </span>
                          ) : (
                            <span className="cells-status-badge cells-status-missing">
                              Missing (absent)
                            </span>
                          )}
                          {feature ? (
                            <>
                              <span className="cells-cell-secondary">
                                {feature.channel_index !== null ? `C${feature.channel_index + 1}: ` : ""}
                                {feature.channel_name || "Unnamed channel"}
                              </span>
                              <span className="cells-cell-secondary">
                                {COMPARTMENT_LABELS[feature.compartment]}, {feature.statistic}
                              </span>
                            </>
                          ) : <span className="cells-cell-secondary">{row.feature_id}</span>}
                        </td>
                        <td>
                          <span className="cells-cell-primary cells-field-name" title={fieldName}>{fieldName}</span>
                          <span className="cells-cell-secondary">
                            {binding ? formatScope(binding, feature) : "Unavailable"}
                          </span>
                          <span className="cells-cell-secondary" title={row.revision_hash}>
                            rev {row.revision_hash.slice(0, 8)}
                          </span>
                        </td>
                        <td>
                          {sampleData ? (
                            <>
                              <span className="cells-cell-primary">{sampleData.sample}, {sampleData.condition}</span>
                              <span className="cells-cell-secondary">
                                {sampleData.biological_replicate ?? "Unassigned replicate"}
                                {wellText ? `, ${wellText}` : ""}
                              </span>
                            </>
                          ) : <span className="cells-cell-secondary">Unavailable</span>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          <details className="cells-details">
            <summary>Bound fields &amp; feature dictionary ({page.bindings.length})</summary>
            <div className="cells-table-scroll" role="region" aria-label="Cell table feature dictionary" tabIndex={0}>
              <table>
                <caption>Exact source, revision, feature, unit, and sample bindings</caption>
                <thead>
                  <tr>
                    <th scope="col">Field</th>
                    <th scope="col">Sample metadata</th>
                    <th scope="col">Feature</th>
                    <th scope="col">Scope &amp; shape</th>
                    <th scope="col">Technical identity</th>
                  </tr>
                </thead>
                <tbody>
                  {page.bindings.map((binding) => {
                    const feature = featureById.get(binding.feature_id);
                    const sample = binding.sample_document.data;
                    return (
                      <tr
                        key={`${binding.source_id}:${binding.result_id}:${binding.revision_hash}`}
                        data-binding-source-id={binding.source_id}
                        data-binding-result-id={binding.result_id}
                        data-binding-revision-hash={binding.revision_hash}
                      >
                        <th scope="row">{binding.source_name}</th>
                        <td>
                          <span className="cells-cell-primary">
                            {sample.study}, {sample.sample}, {sample.condition}
                          </span>
                          <span className="cells-cell-secondary">
                            {sample.biological_replicate ?? "Unassigned replicate"}
                            {sample.plate ? `, Plate ${sample.plate}` : ""}
                            {sample.well ? `, Well ${sample.well}` : ""}
                            {`, sample rev ${binding.sample_document.revision}`}
                          </span>
                        </td>
                        <td>
                          {feature ? (
                            <>
                              <span className="cells-cell-primary">
                                {feature.channel_index !== null ? `C${feature.channel_index + 1}: ` : ""}
                                {feature.channel_name}
                              </span>
                              <span className="cells-cell-secondary">
                                {COMPARTMENT_LABELS[feature.compartment]} {feature.statistic} (
                                {feature.unit})
                              </span>
                            </>
                          ) : (
                            binding.feature_id
                          )}
                        </td>
                        <td>
                          <span className="cells-cell-primary">{formatScope(binding, feature)}</span>
                          <span className="cells-cell-secondary">
                            Shape {binding.shape.join(" × ")}
                            {binding.geometry?.unit ? `, ${binding.geometry.unit}` : ""}
                          </span>
                        </td>
                        <td>
                          <dl className="cells-identity">
                            <div><dt>Source SHA-256</dt><dd>{binding.source_sha256}</dd></div>
                            <div><dt>Result ID</dt><dd>{binding.result_id}</dd></div>
                            <div><dt>Revision</dt><dd>{binding.revision_hash}</dd></div>
                            <div><dt>Review</dt><dd>{binding.review.disposition} ({binding.review.review_sha256.slice(0, 12)}…)</dd></div>
                          </dl>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </details>
        </section>
      )}
    </section>
  );
}
