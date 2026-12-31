import { Slider } from "./Slider";
import type { CytAssistRelinkReceipt } from "../shared/cytassist-relink";
import { CytAssistRelinkControls } from "./CytAssistRelinkControls";
import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import type {
  CytAssistCountRef,
  CytAssistFeature,
  CytAssistReadScope,
  CytAssistSection,
  CytAssistSpotLookup,
  CytAssistView,
  CytAssistViewDocument,
} from "../shared/cytassist";
import {
  checkedCytAssistImportRequest,
  CYTASSIST_MAX_GENE_PAGE_LIMIT,
} from "../shared/cytassist";
import type { ResearchDesktopApi, ResearchSnapshot, ResearchSource } from "../shared/research-contracts";
import { CytAssistComparison, cytAssistComparisonKey } from "./CytAssistComparison";
import { CytAssistRegionCard } from "./CytAssistRegionCard";
import type { SpotListPosition } from "./CytAssistCountReview";
import { sanitizeRendererError } from "./ContextHelp";
import {
  buildCytAssistBaseSpots,
  finalizeCytAssistSpotOverlay,
  computeCytAssistScaleInfo,
  isCytAssistEligibleSource,
  loadAllCytAssistGenePages,
  sectionMatchesSource,
  type CytAssistActiveRegionOverlay,
  NORMALIZED_UNIT, NORMALIZATION_NOTE, formatDisplayValue, normalizedReadout,
  type CytAssistColorTransform,
  type CytAssistScaleScope,
  type LoadedCytAssistGene,
  type ViewportSpotItem,
  type ViewportSpotOverlay,
} from "./cytassist-overlay";
import "./ResearchCytAssistPanel.css";

export interface CytAssistCanvasClickEvent {
  spot: ViewportSpotItem | null;
  point: { x: number; y: number };
  serial: number;
}

interface InspectedSpotState {
  studyScope: string;
  sectionRecordId: string;
  sectionId: string;
  libraryId: string;
  sampleId: string;
  sourceId: string;
  sourceSha256: string;
  featureId: string;
  symbol: string | null;
  barcode: string;
  lookup: CytAssistSpotLookup;
}

interface ScopedSectionsState {
  studyScope: string;
  items: CytAssistSection[];
}

interface ScopedSearchResultsState {
  studyScope: string;
  sectionRecordId: string;
  items: CytAssistFeature[];
}

const FEATURE_SEARCH_LIMIT = 25;
type GeneReadError = { section: CytAssistSection; featureId: string; read: number; message: string };

function currentGeneReadError(
  error: GeneReadError | null, section: CytAssistSection | null, featureId: string, read: number,
) {
  return error && error.section === section && error.featureId === featureId && error.read === read
    ? error.message : null;
}

function sectionBinding(section: CytAssistSection): CytAssistView["active"] {
  const { id, source_id, source_sha256 } = section;
  return { id, source_id, source_sha256 };
}

function bindingMatches(
  binding: CytAssistView["active"],
  section: CytAssistSection | null,
): boolean {
  return section?.id === binding.id &&
    section.source_id === binding.source_id &&
    section.source_sha256 === binding.source_sha256;
}

function sameView(left: CytAssistView | null, right: CytAssistView | null): boolean {
  return Boolean(left && right &&
    left.active.id === right.active.id &&
    left.active.source_id === right.active.source_id &&
    left.active.source_sha256 === right.active.source_sha256 &&
    left.comparison?.id === right.comparison?.id &&
    left.comparison?.source_id === right.comparison?.source_id &&
    left.comparison?.source_sha256 === right.comparison?.source_sha256 &&
    left.feature_id === right.feature_id &&
    left.region?.count_sha256 === right.region?.count_sha256 &&
    left.barcode === right.barcode &&
    left.color_transform === right.color_transform &&
    left.scale_scope === right.scale_scope &&
    left.opacity === right.opacity &&
    left.show_overlay === right.show_overlay &&
    left.show_excluded === right.show_excluded);
}

function readableError(error: unknown, fallback: string): string {
  return error instanceof Error && error.message
    ? sanitizeRendererError(error.message)
    : fallback;
}

function sourceNameForSection(sources: ResearchSource[], section: CytAssistSection): string {
  const match = sources.find((item) => item.id === section.source_id);
  if (!match) return "Missing image";
  if (match.sha256 !== section.source_sha256) return `${match.name} (image changed)`;
  if (match.locator_state === "relink-required") return `${match.name} (relink required)`;
  return match.name;
}

function lookupStateLabel(state: CytAssistSpotLookup["state"]): string {
  switch (state) {
    case "measured":
      return "Measured";
    case "excluded":
      return "Excluded (out-of-tissue)";
    case "missing_observation":
      return "Missing observation";
    case "missing_feature":
      return "Missing feature";
  }
}

function geneMatchesTarget(
  gene: LoadedCytAssistGene | null,
  studyScope: string,
  section: CytAssistSection | null,
  featureId: string,
): gene is LoadedCytAssistGene {
  return Boolean(
    gene &&
    section &&
    featureId &&
    gene.studyScope === studyScope &&
    gene.sectionRecordId === section.id &&
    gene.sourceId === section.source_id &&
    gene.sourceSha256 === section.source_sha256 &&
    gene.inputSha256?.matrix === section.input_sha256?.matrix &&
    gene.inputSha256?.positions === section.input_sha256?.positions &&
    gene.inputSha256?.scalefactors === section.input_sha256?.scalefactors &&
    gene.feature_id === featureId,
  );
}

export function ResearchCytAssistPanel(props: CytAssistPanelProps) {
  return <StudyCytAssistPanel key={props.studyScope} {...props} />;
}

interface CytAssistPanelProps {
  location?: import("../shared/molecular").MolecularLocation | null;
  onLocationHandled?: () => void;
  canReveal?: boolean;
  api: ResearchDesktopApi;
  snapshot: ResearchSnapshot;
  source: ResearchSource | null;
  studyScope: string;
  active: boolean;
  busy: boolean;
  clickedSpot: CytAssistCanvasClickEvent | null;
  annotationRead?: object;
  drawnRegion?: { id: string; revision: number };
  onDrawRegion?: () => void;
  onSectionLabels?: (labels?: ReadonlyMap<string, string>) => void;
  onActivateSource: (sourceId: string) => void;
  onRelinked?: (receipt: CytAssistRelinkReceipt) => void;
  onOverlayChange: (overlay: ViewportSpotOverlay | null) => void;
}

function StudyCytAssistPanel({
  api,
  location,
  onLocationHandled,
  canReveal = true,
  snapshot,
  source,
  studyScope,
  active,
  busy,
  clickedSpot,
  annotationRead,
  drawnRegion,
  onActivateSource,
  onDrawRegion,
  onSectionLabels,
  onRelinked,
  onOverlayChange,
}: CytAssistPanelProps) {
  const searchListId = useId();
  const countCard = useRef<HTMLDivElement>(null);
  // The card is replaced on save to revalidate its data. Keep only the page
  // the researcher was reading, tied to the exact same count.
  const spotList = useState<SpotListPosition | null>(null);
  const returnToCounts = useRef(false);
  const showCounts = () => {
    countCard.current?.focus({ preventScroll: true });
    countCard.current?.scrollIntoView?.({ block: "start" });
  };
  useLayoutEffect(() => {
    if (active && returnToCounts.current) {
      returnToCounts.current = false;
      showCounts();
    }
  }, [active]);
  const projectId = snapshot.project.project_id;
  const mounted = useRef(true);
  const studyScopeRef = useRef(studyScope);
  studyScopeRef.current = studyScope;
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const onOverlayChangeRef = useRef(onOverlayChange);
  onOverlayChangeRef.current = onOverlayChange;

  const listToken = useRef(0);
  const searchToken = useRef(0);
  const activeGeneToken = useRef(0);
  const comparisonGeneToken = useRef(0);
  const lookupToken = useRef(0);
  const viewReadToken = useRef(0);
  const viewReadStarted = useRef(false);
  const userEdits = useRef(0);
  const restoreBarcode = useRef<{ view: Pick<CytAssistView, "active" | "feature_id">; barcode: string } | null>(null);
  const saveInFlight = useRef(false);
  const handledClickSerial = useRef<number>(clickedSpot?.serial ?? 0);

  const [sectionsState, setSectionsState] = useState<ScopedSectionsState>({
    studyScope,
    items: [],
  });
  const [sectionsLoading, setSectionsLoading] = useState(false);
  const [sectionsReady, setSectionsReady] = useState(false);
  const [activeSectionId, setActiveSectionId] = useState<string>("");
  // null enables the default comparison. An empty string is an explicit None.
  const [comparisonSectionId, setComparisonSectionId] = useState<string | null>(null);
  const [splitOpenFor, setSplitOpenFor] = useState<string | null>(null);

  // Import form state (explicit acquisition labels; paths stay strictly in main).
  const [importOpen, setImportOpen] = useState(true);
  const [spaceRangerVersion, setSpaceRangerVersion] = useState("2.0.0");
  const [libraryId, setLibraryId] = useState("");
  const [sectionId, setSectionId] = useState("");
  const [sampleId, setSampleId] = useState("");
  const [importing, setImporting] = useState(false);
  const [importStatus, setImportStatus] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  // Gene query & selection state (shared feature_id across sections).
  const [queryText, setQueryText] = useState("");
  const [searchResultsState, setSearchResultsState] = useState<ScopedSearchResultsState | null>(null);
  const [searchHighlightIndex, setSearchHighlightIndex] = useState<number>(-1);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);

  // A highlighted result and any pending response belong to the exact query.
  const resetFeatureSearch = useCallback((text?: string) => {
    searchToken.current += 1;
    if (text !== undefined) setQueryText(text);
    setSearchResultsState(null);
    setSearchHighlightIndex(-1);
    setSearchError(null);
    setSearching(false);
  }, []);

  const [selectedFeatureId, setSelectedFeatureId] = useState<string>("");
  const [geneRead, setGeneRead] = useState(0);
  const [activeGene, setActiveGene] = useState<LoadedCytAssistGene | null>(null);
  const [activeGeneLoading, setActiveGeneLoading] = useState(false);
  const [activeReadError, setActiveGeneError] = useState<GeneReadError | null>(null);

  const [comparisonGene, setComparisonGene] = useState<LoadedCytAssistGene | null>(null);
  const [comparisonGeneLoading, setComparisonGeneLoading] = useState(false);
  const [comparisonReadError, setComparisonGeneError] = useState<GeneReadError | null>(null);

  // Display-only controls.
  const [showOverlay, setShowOverlay] = useState(true);
  const [showExcluded, setShowExcluded] = useState(true);
  const [opacity, setOpacity] = useState(0.75);
  const [colorTransform, setColorTransform] = useState<CytAssistColorTransform>("linear");
  const [scaleScope, setScaleScope] = useState<CytAssistScaleScope>("section");

  // Spot inspection state.
  const [selectedBarcode, setSelectedBarcode] = useState<string | null>(null);
  const [barcodeInput, setBarcodeInput] = useState("");
  const [inspectedSpot, setInspectedSpot] = useState<InspectedSpotState | null>(null);
  const [lookupLoading, setLookupLoading] = useState(false);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [clickNotice, setClickNotice] = useState<string | null>(null);

  const [generalError, setGeneralError] = useState<string | null>(null);
  const [openCount, setOpenCount] = useState<Pick<CytAssistView, "active" | "feature_id" | "region"> | null>(null);
  const [savedDocument, setSavedDocument] = useState<CytAssistViewDocument | null>(null);
  const [viewIssue, setViewIssue] = useState<{ state: "offline" | "stale" | "conflict"; message: string } | null>(null);
  const [savingView, setSavingView] = useState(false);
  const [restoreSettled, setRestoreSettled] = useState(false);
  const [reveal, setReveal] = useState<{ section: string; feature: string; barcode: string }>();

  const noteViewEdit = useCallback(() => {
    userEdits.current += 1;
  }, []);

  const clearSpotSelection = useCallback(() => {
    lookupToken.current += 1;
    restoreBarcode.current = null;
    setSelectedBarcode(null);
    setInspectedSpot(null);
    setLookupLoading(false);
    setLookupError(null);
    setClickNotice(null);
  }, []);

  // Synchronous render-time gating: previous study/section/feature state never bleeds across frames.
  const sections = useMemo(
    () => (sectionsState.studyScope === studyScope ? sectionsState.items : []),
    [sectionsState, studyScope],
  );

  // Space Ranger names each section image tissue_hires_image.png. Identify it in the source list.
  useLayoutEffect(() => {
    if (!onSectionLabels) return;
    const labels = new Map<string, string>();
    for (const section of sections) {
      const key = `${section.source_id}:${section.source_sha256}`;
      const other = labels.get(key);
      labels.set(key, other ? `${other}, ${section.section_id}` : section.section_id);
    }
    onSectionLabels(labels.size ? labels : undefined);
    return () => onSectionLabels(undefined);
  }, [sections, onSectionLabels]);

  const sourceEligibility = useMemo(() => isCytAssistEligibleSource(source), [source]);

  const activeSection = useMemo(
    () => sections.find((item) => item.id === activeSectionId) ?? null,
    [sections, activeSectionId],
  );
  const comparisonSection = useMemo(
    () => sections.find((item) =>
      item.id !== activeSectionId && (comparisonSectionId === null || item.id === comparisonSectionId),
    ) ?? null,
    [sections, comparisonSectionId, activeSectionId],
  );

  const activeGeneError = currentGeneReadError(activeReadError, activeSection, selectedFeatureId, geneRead);
  const comparisonGeneError = currentGeneReadError(comparisonReadError, comparisonSection, selectedFeatureId, geneRead);
  const splitOwner = activeSection && JSON.stringify([
    source?.id, source?.sha256, cytAssistComparisonKey(activeSection),
  ]);
  const splitOpen = Boolean(active && !busy && splitOpenFor && splitOpenFor === splitOwner && comparisonSection);
  useEffect(() => {
    if (!splitOpen) setSplitOpenFor(null);
  }, [splitOpen]);

  const activeSourceMatched = useMemo(
    () => Boolean(activeSection && sectionMatchesSource(activeSection, source)),
    [activeSection, source],
  );

  // The Sources list can change this section independently of the panel controls.
  useEffect(() => { resetFeatureSearch(); }, [activeSectionId, resetFeatureSearch, studyScope]);

  const searchResults = useMemo(
    () =>
      activeSection &&
      searchResultsState?.studyScope === studyScope &&
      searchResultsState.sectionRecordId === activeSection.id
        ? searchResultsState.items
        : [],
    [searchResultsState, studyScope, activeSection],
  );

  const resolvedActiveGene = useMemo(
    () => (geneMatchesTarget(activeGene, studyScope, activeSection, selectedFeatureId) ? activeGene : null),
    [activeGene, studyScope, activeSection, selectedFeatureId],
  );

  const resolvedComparisonGene = useMemo(
    () =>
      geneMatchesTarget(comparisonGene, studyScope, comparisonSection, selectedFeatureId)
        ? comparisonGene
        : null,
    [comparisonGene, studyScope, comparisonSection, selectedFeatureId],
  );

  const resolvedInspectedSpot = useMemo(
    () =>
      inspectedSpot &&
      activeSection &&
      selectedFeatureId &&
      inspectedSpot.studyScope === studyScope &&
      inspectedSpot.sectionRecordId === activeSection.id &&
      inspectedSpot.sourceId === activeSection.source_id &&
      inspectedSpot.sourceSha256 === activeSection.source_sha256 &&
      inspectedSpot.featureId === selectedFeatureId &&
      inspectedSpot.barcode === selectedBarcode
        ? inspectedSpot
        : null,
    [inspectedSpot, studyScope, activeSection, selectedFeatureId, selectedBarcode],
  );

  const resolvedSelectedBarcode = resolvedInspectedSpot?.barcode ?? null;

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      listToken.current += 1;
      searchToken.current += 1;
      activeGeneToken.current += 1;
      comparisonGeneToken.current += 1;
      lookupToken.current += 1;
      onOverlayChangeRef.current(null);
    };
  }, []);

  // Cold-open / study-change section list recovery (scoped strictly to study changes, not source switches).
  const refreshSections = useCallback(async () => {
    if (!api.listCytAssistSections) return;
    const token = ++listToken.current;
    const capturedScope = studyScopeRef.current;
    setSectionsLoading(true);
    setGeneralError(null);
    try {
      const loaded = await api.listCytAssistSections();
      if (!mounted.current || token !== listToken.current || studyScopeRef.current !== capturedScope) return;
      const currentSource = sourceRef.current;
      setSectionsState({ studyScope: capturedScope, items: loaded });
      setSectionsReady(true);
      setImportOpen((wasOpen) =>
        loaded.length === 0 ? true : wasOpen && !loaded.some((item) => sectionMatchesSource(item, currentSource)),
      );
      setActiveSectionId((previous) => {
        if (previous && loaded.some((item) => item.id === previous)) return previous;
        const matching = loaded.find((item) => sectionMatchesSource(item, currentSource));
        return matching?.id ?? loaded[0]?.id ?? "";
      });
    } catch (error) {
      if (!mounted.current || token !== listToken.current || studyScopeRef.current !== capturedScope) return;
      setGeneralError(readableError(error, "Could not list saved CytAssist sections."));
    } finally {
      if (mounted.current && token === listToken.current && studyScopeRef.current === capturedScope) {
        setSectionsLoading(false);
      }
    }
  }, [api]);

  useEffect(() => {
    void refreshSections();
  }, [refreshSections, studyScope]);

  // Keep active section synchronized when the user switches the open H&E image in Sources.
  const previousSourceKey = useRef<string>(source ? `${source.id}:${source.sha256}` : "");
  useEffect(() => {
    const nextSourceKey = source ? `${source.id}:${source.sha256}` : "";
    if (nextSourceKey === previousSourceKey.current) return;
    previousSourceKey.current = nextSourceKey;
    const bound = sections.find(item => item.id === activeSectionId && sectionMatchesSource(item, source)) ??
      sections.find(item => sectionMatchesSource(item, source));
    const pending = restoreBarcode.current;
    if (pending && source && bound && bindingMatches(pending.view.active, bound) &&
      bound.id === activeSectionId) return;

    noteViewEdit();
    if (bound && bound.id !== activeSectionId) {
      clearSpotSelection();
      if (comparisonSectionId === bound.id) setComparisonSectionId(null);
      setActiveSectionId(bound.id);
    } else {
      restoreBarcode.current = null;
    }
  }, [source, sections, activeSectionId, comparisonSectionId, clearSpotSelection, noteViewEdit]);

  const readSavedView = useCallback(async () => {
    if (!api.getCytAssistView) return;
    const token = ++viewReadToken.current;
    viewReadStarted.current = true;
    setViewIssue(null);
    try {
      const document = await api.getCytAssistView();
      if (mounted.current && token === viewReadToken.current) setSavedDocument(document);
    } catch (error) {
      if (!mounted.current || token !== viewReadToken.current) return;
      setViewIssue({
        state: "offline",
        message: readableError(error, "Could not read the saved spatial view."),
      });
    }
  }, [api]);

  useEffect(() => {
    if (active && !busy && !viewReadStarted.current) void readSavedView();
  }, [active, busy, readSavedView]);

  useEffect(() => {
    if (!active || busy || !savedDocument || !sectionsReady || sectionsLoading || restoreSettled) return;
    setRestoreSettled(true);
    const view = savedDocument.view;
    if (!view || location || userEdits.current > 0) return;

    const activeTarget = sections.find((section) => section.id === view.active.id) ?? null;
    const comparisonTarget = sections.find((section) => section.id === view.comparison?.id) ?? null;
    const activeImage = snapshot.sources.find((item) => item.id === view.active.source_id) ?? null;
    const comparisonImage = snapshot.sources.find((item) => item.id === view.comparison?.source_id) ?? null;
    const bindingsMatch = bindingMatches(view.active, activeTarget) &&
      (!view.comparison || bindingMatches(view.comparison, comparisonTarget));
    const relinkRequired = activeImage?.locator_state === "relink-required" ||
      comparisonImage?.locator_state === "relink-required";

    if (!bindingsMatch || !activeTarget || !sectionMatchesSource(activeTarget, activeImage) ||
      (view.comparison && (!comparisonTarget || !sectionMatchesSource(comparisonTarget, comparisonImage)))) {
      setViewIssue(relinkRequired && bindingsMatch
        ? { state: "offline", message: "Relink the section’s H&E image and reopen the study to restore this view." }
        : { state: "stale", message: "The section or H&E image binding changed. Select a registered section and feature to save a new view." });
      return;
    }

    clearSpotSelection();
    setActiveSectionId(view.active.id);
    setComparisonSectionId(view.comparison?.id ?? "");
    setSelectedFeatureId(view.feature_id);
    setOpenCount(view.region ? view : null);
    resetFeatureSearch(view.feature_id);
    setBarcodeInput(view.barcode ?? "");
    setSelectedBarcode(view.barcode);
    setShowOverlay(view.show_overlay);
    setShowExcluded(view.show_excluded);
    setOpacity(view.opacity);
    setColorTransform(view.color_transform);
    setScaleScope(view.scale_scope);
    if (view.barcode !== null) restoreBarcode.current = { view, barcode: view.barcode };
    if (!sectionMatchesSource(activeTarget, source)) onActivateSource(view.active.source_id);
  }, [active, busy, savedDocument, sectionsReady, sectionsLoading, restoreSettled, sections,
    snapshot.sources, source, onActivateSource, clearSpotSelection, resetFeatureSearch, location]);

  // Explicit cross-window navigation uses the same image activation and spot lookup
  // as a saved view. Never translate a repeated barcode without its section.
  const handledLocation = useRef<typeof location>(null);
  useEffect(() => {
    if (!location || location === handledLocation.current) return;
    if (active && canReveal && (busy || !sectionsReady || sectionsLoading ||
      (api.getCytAssistView && !restoreSettled && !viewIssue))) return;
    handledLocation.current = location;
    onLocationHandled?.();
    if (!active || !canReveal) {
      setGeneralError("Finish the current edit or action, then choose Show in study again.");
      return;
    }
    const { section, feature, barcode } = location;
    const target = sections.find(s => s.id === section.id);
    const image = snapshot.sources.find(s => s.id === section.source_id);
    if (snapshot.project.project_id !== location.projectId || !target || !image ||
      !sectionMatchesSource(target, image) || target.source_sha256 !== section.source_sha256 ||
      target.library_id !== section.library_id || target.section_id !== section.section_id || target.sample_id !== section.sample_id ||
      !target.input_sha256 || !section.input_sha256 ||
      target.input_sha256.histology !== section.input_sha256.histology ||
      target.input_sha256.matrix !== section.input_sha256.matrix ||
      target.input_sha256.positions !== section.input_sha256.positions ||
      target.input_sha256.scalefactors !== section.input_sha256.scalefactors) {
      setGeneralError("The linked section changed. Refresh the tissue links and try again.");
      return;
    }
    noteViewEdit();
    clearSpotSelection();
    setGeneralError(null);
    setActiveSectionId(target.id);
    setComparisonSectionId(null);
    setImportOpen(false);
    setOpenCount(null);
    setShowOverlay(true);
    setSelectedFeatureId(feature);
    resetFeatureSearch(feature);
    setSelectedBarcode(barcode);
    setBarcodeInput(barcode);
    setReveal({ section: target.id, feature, barcode });
    restoreBarcode.current = { view: { active: sectionBinding(target), feature_id: feature }, barcode };
    onActivateSource(target.source_id);
  }, [active, busy, location, sectionsReady, sectionsLoading, sections, api, restoreSettled, viewIssue,
    snapshot, onActivateSource, noteViewEdit, clearSpotSelection, resetFeatureSearch, canReveal, onLocationHandled]);

  // Load paged gene rows for the active section (strictly bounded, stale-safe).
  useEffect(() => {
    const token = ++activeGeneToken.current;
    const capturedScope = studyScopeRef.current;
    setActiveGeneError(null);
    if (!active || !activeSection || !selectedFeatureId || !api.getCytAssistGene) {
      setActiveGene(null);
      setActiveGeneLoading(false);
      return;
    }
    setActiveGene(null);
    setActiveGeneLoading(true);
    const scope: CytAssistReadScope = { lane: "active", id: crypto.randomUUID() };
    const controller = new AbortController();
    void loadAllCytAssistGenePages({
      fetchPage: api.cancelCytAssistGene
        ? (request) => api.getCytAssistGene!(request, scope)
        : api.getCytAssistGene,
      signal: controller.signal,
      studyScope: capturedScope,
      section: activeSection,
      featureId: selectedFeatureId,
      pageLimit: CYTASSIST_MAX_GENE_PAGE_LIMIT,
      isCurrent: () =>
        mounted.current &&
        token === activeGeneToken.current &&
        studyScopeRef.current === capturedScope,
    }).then((loaded) => {
      if (!loaded) return;
      if (!mounted.current || token !== activeGeneToken.current || studyScopeRef.current !== capturedScope) return;
      setActiveGene(loaded);
      setActiveGeneLoading(false);
    }).catch((error) => {
      if (controller.signal.aborted) return;
      if (!mounted.current || token !== activeGeneToken.current || studyScopeRef.current !== capturedScope) return;
      setActiveGene(null);
      setActiveGeneLoading(false);
      setActiveGeneError({ section: activeSection, featureId: selectedFeatureId, read: geneRead,
        message: readableError(error, "Could not load CytAssist gene counts.") });
    });
    return () => {
      controller.abort();
      void api.cancelCytAssistGene?.(scope).catch(() => undefined);
    };
  }, [active, activeSection, selectedFeatureId, geneRead, api, studyScope]);

  // Load paged gene rows for the independent comparison section (shared feature_id).
  useEffect(() => {
    const token = ++comparisonGeneToken.current;
    const capturedScope = studyScopeRef.current;
    setComparisonGeneError(null);

    if (!active || !comparisonSection || !selectedFeatureId || !api.getCytAssistGene) {
      setComparisonGene(null);
      setComparisonGeneLoading(false);
      return;
    }
    setComparisonGene(null);
    setComparisonGeneLoading(true);
    const scope: CytAssistReadScope = { lane: "comparison", id: crypto.randomUUID() };
    const controller = new AbortController();
    void loadAllCytAssistGenePages({
      fetchPage: api.cancelCytAssistGene
        ? (request) => api.getCytAssistGene!(request, scope)
        : api.getCytAssistGene,
      signal: controller.signal,
      studyScope: capturedScope,
      section: comparisonSection,
      featureId: selectedFeatureId,
      pageLimit: CYTASSIST_MAX_GENE_PAGE_LIMIT,
      isCurrent: () =>
        mounted.current &&
        token === comparisonGeneToken.current &&
        studyScopeRef.current === capturedScope,
    }).then((loaded) => {
      if (!loaded) return;
      if (!mounted.current || token !== comparisonGeneToken.current || studyScopeRef.current !== capturedScope) return;
      setComparisonGene(loaded);
      setComparisonGeneLoading(false);
    }).catch((error) => {
      if (controller.signal.aborted) return;
      if (!mounted.current || token !== comparisonGeneToken.current || studyScopeRef.current !== capturedScope) return;
      setComparisonGene(null);
      setComparisonGeneLoading(false);
      setComparisonGeneError({ section: comparisonSection, featureId: selectedFeatureId, read: geneRead,
        message: readableError(error, "Could not load comparison section gene counts.") });
    });
    return () => {
      controller.abort();
      void api.cancelCytAssistGene?.(scope).catch(() => undefined);
    };
  }, [active, comparisonSection, selectedFeatureId, geneRead, api, studyScope]);

  const scaleInfo = useMemo(
    () =>
      computeCytAssistScaleInfo({
        activeSection,
        activeGene: resolvedActiveGene,
        comparisonSection,
        comparisonGene: resolvedComparisonGene,
        requestedScope: scaleScope,
        transform: colorTransform,
      }),
    [activeSection, resolvedActiveGene, comparisonSection, resolvedComparisonGene, scaleScope, colorTransform],
  );

  const [regionOverlay, setRegionOverlay] = useState<CytAssistActiveRegionOverlay | null>(null);
  const baseSpotOverlay = useMemo(() => {
    if (!active || !showOverlay || !activeSection || !resolvedActiveGene || !selectedFeatureId) return null;
    try {
      return buildCytAssistBaseSpots({
        studyScope,
        section: activeSection,
        source,
        gene: resolvedActiveGene,
        expectedFeatureId: selectedFeatureId,
        scaleMax: scaleInfo.maxValue,
        transform: colorTransform,
        showExcluded,
        regionSelection: regionOverlay,
      });
    } catch {
      return null;
    }
  }, [
    active,
    showOverlay,
    studyScope,
    activeSection,
    source,
    resolvedActiveGene,
    selectedFeatureId,
    scaleInfo.maxValue,
    colorTransform,
    showExcluded,
    regionOverlay,
  ]);
  const overlay = useMemo(() => {
    const layer = finalizeCytAssistSpotOverlay(baseSpotOverlay, opacity, resolvedSelectedBarcode);
    if (reveal && layer && reveal.section === layer.sectionRecordId &&
        reveal.feature === layer.featureId && reveal.barcode === layer.selectedBarcode) {
      layer.revealSelection = reveal;
    }
    return layer;
  }, [baseSpotOverlay, opacity, resolvedSelectedBarcode, reveal]);

  // Synchronously commit overlay changes before browser paint so no stale frame renders.
  useLayoutEffect(() => {
    onOverlayChange(overlay);
  }, [overlay, onOverlayChange]);

  const inspectBarcode = useCallback(
    async (barcodeRaw: string) => {
      const barcode = barcodeRaw.trim();
      if (!barcode || !activeSection || !selectedFeatureId || !api.lookupCytAssistSpot) return;
      const token = ++lookupToken.current;
      const capturedScope = studyScopeRef.current;
      const capturedSection = activeSection;
      const capturedFeatureId = selectedFeatureId;
      const capturedSymbol = resolvedActiveGene?.symbol ?? null;
      setLookupLoading(true);
      setLookupError(null);
      setClickNotice(null);
      setSelectedBarcode(barcode);
      setInspectedSpot(null);
      try {
        const lookup = await api.lookupCytAssistSpot({
          id: capturedSection.id,
          feature_id: capturedFeatureId,
          barcode,
        });
        if (!mounted.current || token !== lookupToken.current || studyScopeRef.current !== capturedScope) return;
        if ((lookup.barcode !== undefined && lookup.barcode !== barcode) ||
          (lookup.feature_id !== undefined && lookup.feature_id !== capturedFeatureId)) {
          throw new Error("The spot response does not match the requested feature and barcode.");
        }
        if (
          lookup.state === "measured" &&
          lookup.x !== undefined &&
          lookup.y !== undefined &&
          (lookup.x < 0 || lookup.y < 0 || lookup.x >= capturedSection.width || lookup.y >= capturedSection.height)
        ) {
          throw new Error("A measured CytAssist spot lookup lies outside the native hires image frame.");
        }
        setInspectedSpot({
          studyScope: capturedScope,
          sectionRecordId: capturedSection.id,
          sectionId: capturedSection.section_id,
          libraryId: capturedSection.library_id,
          sampleId: capturedSection.sample_id,
          sourceId: capturedSection.source_id,
          sourceSha256: capturedSection.source_sha256,
          featureId: lookup.feature_id ?? capturedFeatureId,
          symbol: lookup.symbol !== undefined ? lookup.symbol : capturedSymbol,
          barcode: lookup.barcode ?? barcode,
          lookup,
        });
      } catch (error) {
        if (!mounted.current || token !== lookupToken.current || studyScopeRef.current !== capturedScope) return;
        setInspectedSpot(null);
        setLookupError(readableError(error, "Could not inspect this spot."));
      } finally {
        if (mounted.current && token === lookupToken.current && studyScopeRef.current === capturedScope) {
          setLookupLoading(false);
        }
      }
    },
    [activeSection, selectedFeatureId, api, resolvedActiveGene?.symbol],
  );

  useEffect(() => {
    const pending = restoreBarcode.current;
    if (!active || !pending || !activeSourceMatched ||
      !bindingMatches(pending.view.active, activeSection) || selectedFeatureId !== pending.view.feature_id) return;
    restoreBarcode.current = null;
    void inspectBarcode(pending.barcode);
  }, [active, activeSection, activeSourceMatched, selectedFeatureId, inspectBarcode, reveal]);

  const inspectCurrentBarcode = (barcode: string) => {
    noteViewEdit();
    restoreBarcode.current = null;
    void inspectBarcode(barcode);
  };

  // React to canvas spot clicks from ImageViewport.
  useEffect(() => {
    if (!active || !clickedSpot || clickedSpot.serial === handledClickSerial.current) return;
    handledClickSerial.current = clickedSpot.serial;
    if (!activeSection || !selectedFeatureId || !activeSourceMatched) return;
    noteViewEdit();
    restoreBarcode.current = null;
    if (!clickedSpot.spot) {
      clearSpotSelection();
      setClickNotice(
        `No spot circle at hires (${clickedSpot.point.x.toFixed(1)}, ${clickedSpot.point.y.toFixed(1)}) px.`,
      );
      return;
    }
    setBarcodeInput(clickedSpot.spot.barcode);
    void inspectBarcode(clickedSpot.spot.barcode);
  }, [active, clickedSpot, activeSection, selectedFeatureId, activeSourceMatched, inspectBarcode, noteViewEdit, clearSpotSelection]);

  const handleImport = async () => {
    if (!source || !api.importCytAssistSection || importing || busy) return;
    setImportError(null);
    setImportStatus(null);
    let validated;
    try {
      validated = checkedCytAssistImportRequest({
        source_id: source.id,
        source_sha256: source.sha256,
        library_id: libraryId,
        section_id: sectionId,
        sample_id: sampleId,
        space_ranger_version: spaceRangerVersion,
      });
    } catch (error) {
      setImportError(readableError(error, "Complete all explicit CytAssist section fields."));
      return;
    }

    noteViewEdit();
    const importEdit = userEdits.current;
    const capturedScope = studyScopeRef.current;
    setImporting(true);
    try {
      const imported = await api.importCytAssistSection(validated);
      if (!mounted.current || studyScopeRef.current !== capturedScope) return;
      if (!imported) {
        setImportStatus("CytAssist import canceled.");
        return;
      }
      setSectionsState((previous) => {
        const base = previous.studyScope === capturedScope ? previous.items : [];
        return {
          studyScope: capturedScope,
          items: [imported, ...base.filter((item) => item.id !== imported.id)],
        };
      });
      if (userEdits.current === importEdit) {
        clearSpotSelection();
        setActiveSectionId(imported.id);
      }
      setImportOpen(false);
      setImportStatus(
        `Registered section ${imported.section_id} (${imported.library_id}), ${imported.in_tissue_count.toLocaleString()} in-tissue spots.`,
      );
    } catch (error) {
      if (!mounted.current || studyScopeRef.current !== capturedScope) return;
      setImportError(readableError(error, "CytAssist section import failed."));
    } finally {
      if (mounted.current && studyScopeRef.current === capturedScope) {
        setImporting(false);
      }
    }
  };

  const handleCancelImport = async () => {
    try {
      await api.cancelCytAssistImport?.();
    } catch (error) {
      setImportError(readableError(error, "Could not cancel the CytAssist import."));
    }
  };

  const runFeatureSearch = useCallback(async (query: string) => {
    if (!activeSection || !api.searchCytAssistFeatures) return;
    noteViewEdit();
    const token = ++searchToken.current;
    const capturedScope = studyScopeRef.current;
    const capturedSectionId = activeSection.id;
    setSearching(true);
    setSearchError(null);
    try {
      const features = await api.searchCytAssistFeatures({
        id: capturedSectionId,
        query: query.trim(),
        limit: FEATURE_SEARCH_LIMIT,
      });
      if (!mounted.current || token !== searchToken.current || studyScopeRef.current !== capturedScope) return;
      setSearchResultsState({
        studyScope: capturedScope,
        sectionRecordId: capturedSectionId,
        items: features,
      });
      setSearchHighlightIndex(features.length > 0 ? 0 : -1);
    } catch (error) {
      if (!mounted.current || token !== searchToken.current || studyScopeRef.current !== capturedScope) return;
      setSearchResultsState({ studyScope: capturedScope, sectionRecordId: capturedSectionId, items: [] });
      setSearchHighlightIndex(-1);
      setSearchError(readableError(error, "Feature search failed."));
    } finally {
      if (mounted.current && token === searchToken.current && studyScopeRef.current === capturedScope) {
        setSearching(false);
      }
    }
  }, [activeSection, api, noteViewEdit]);

  const selectFeatureById = useCallback((featureId: string) => {
    const trimmed = featureId.trim();
    if (!trimmed) return;
    noteViewEdit();
    clearSpotSelection();
    activeGeneToken.current += 1;
    comparisonGeneToken.current += 1;
    setActiveGene(null);
    setComparisonGene(null);
    setOpenCount(null);
    setSelectedFeatureId(trimmed);
    setGeneRead((read) => read + 1);
  }, [clearSpotSelection, noteViewEdit]);

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape" && (!splitOpen || searchResults.length > 0)) {
      event.preventDefault();
      resetFeatureSearch();
      return;
    }
    if (event.key === "ArrowDown" && searchResults.length > 0) {
      event.preventDefault();
      setSearchHighlightIndex((current) => (current + 1) % searchResults.length);
      return;
    }
    if (event.key === "ArrowUp" && searchResults.length > 0) {
      event.preventDefault();
      setSearchHighlightIndex((current) => (current <= 0 ? searchResults.length - 1 : current - 1));
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      if (searchHighlightIndex >= 0 && searchHighlightIndex < searchResults.length) {
        selectFeatureById(searchResults[searchHighlightIndex].feature_id);
        return;
      }
      void runFeatureSearch(queryText);
    }
  };

  const handleSelectActiveSection = (nextId: string) => {
    const target = sections.find((item) => item.id === nextId);
    noteViewEdit();
    clearSpotSelection();
    if (comparisonSectionId === nextId) setComparisonSectionId(null);
    setActiveSectionId(nextId);
    if (target && target.source_id !== source?.id) {
      onActivateSource(target.source_id);
    }
  };

  const handleSwapSections = () => {
    if (!activeSection || !comparisonSection) return;
    noteViewEdit();
    clearSpotSelection();
    const previousActive = activeSection.id;
    const nextActive = comparisonSection.id;
    setActiveSectionId(nextActive);
    setComparisonSectionId(previousActive);
    if (comparisonSection.source_id !== source?.id) {
      onActivateSource(comparisonSection.source_id);
    }
  };

  const canPersistView = Boolean(api.getCytAssistView && api.saveCytAssistView);
  const savedRegion = openCount && bindingMatches(openCount.active, activeSection) &&
    openCount.feature_id === selectedFeatureId ? openCount.region : undefined;
  const liveCount = regionOverlay && regionOverlay.sectionRecordId === activeSection?.id &&
    regionOverlay.sourceSha256 === activeSection.source_sha256 && regionOverlay.featureId === selectedFeatureId
    ? regionOverlay.countRef : undefined;
  const region = savedRegion ?? liveCount;
  const currentView: CytAssistView | null = activeSection && selectedFeatureId ? {
    active: sectionBinding(activeSection),
    ...(region ? { region } : {}),
    comparison: comparisonSection ? sectionBinding(comparisonSection) : null,
    feature_id: selectedFeatureId,
    barcode: selectedBarcode,
    color_transform: colorTransform,
    scale_scope: scaleScope,
    opacity,
    show_overlay: showOverlay,
    show_excluded: showExcluded,
  } : null;
  const matchesSavedView = sameView(currentView, savedDocument?.view ?? null);
  const activeGenePending = Boolean(
    activeSection && selectedFeatureId && (activeGeneLoading || (!resolvedActiveGene && !activeGeneError)),
  );
  const comparisonGenePending = Boolean(
    comparisonSection && selectedFeatureId && (comparisonGeneLoading || (!resolvedComparisonGene && !comparisonGeneError)),
  );
  const spotConfirmed = resolvedInspectedSpot?.lookup.state === "measured" ||
    resolvedInspectedSpot?.lookup.state === "excluded";
  const viewInputsReady = activeSourceMatched &&
    resolvedActiveGene?.state === "measured" &&
    (scaleScope !== "shared" || scaleInfo.sharedAvailable) &&
    (!comparisonSection || Boolean(resolvedComparisonGene && snapshot.sources.some((item) =>
      sectionMatchesSource(comparisonSection, item),
    ))) &&
    !lookupLoading && !restoreBarcode.current && (!selectedBarcode || spotConfirmed);

  const canSave = Boolean(active && !busy && !importing && !savingView && savedDocument && restoreSettled &&
    viewInputsReady && (!savedRegion || liveCount?.count_sha256 === savedRegion.count_sha256));
  const handleSaveView = async (count?: CytAssistCountRef) => {
    const target = count && currentView ? { ...currentView, region: count } : currentView;
    if (!api.getCytAssistView || !api.saveCytAssistView || !savedDocument || !target ||
      !canSave || sameView(target, savedDocument.view) || saveInFlight.current) return;
    const edits = userEdits.current;
    const expectedRevision = savedDocument.revision;
    saveInFlight.current = true;
    setSavingView(true);
    setViewIssue(null);
    try {
      const document = await api.saveCytAssistView({ expected_revision: expectedRevision, view: target });
      if (mounted.current) {
        setSavedDocument(document);
        if (edits === userEdits.current && document.view?.region) setOpenCount(document.view);
      }
    } catch (error) {
      if (!mounted.current) return;
      let latest: CytAssistViewDocument | null = null;
      try {
        latest = await api.getCytAssistView();
      } catch {
        // The revision could not be checked. An explicit retry must read it before saving.
      }
      if (!mounted.current) return;
      setSavedDocument(latest);
      if (latest && latest.revision !== expectedRevision) {
        if (!sameView(latest.view, target)) {
          setViewIssue({
            state: "conflict",
            message: "The saved view changed elsewhere. Your edits are still here. Save again to replace the latest saved view.",
          });
        }
      } else {
        setViewIssue({
          state: "offline",
          message: readableError(error, "Could not save the spatial view."),
        });
      }
    } finally {
      saveInFlight.current = false;
      if (mounted.current) setSavingView(false);
    }
  };

  let viewStatus = { state: "unsaved", message: "Spatial view has unsaved changes." };
  if (savingView) {
    viewStatus = { state: "saving", message: "Saving spatial view…" };
  } else if (viewIssue) {
    viewStatus = { ...viewIssue, message: `${viewIssue.state === "conflict" ? "Save conflict" :
      viewIssue.state === "stale" ? "Saved spatial view is stale" : "Spatial view is unavailable"}. ${viewIssue.message}` };
  } else if (generalError && !sectionsReady) {
    viewStatus = { state: "offline", message: "Spatial view is unavailable. The registered sections could not be read." };
  } else if (!savedDocument || !restoreSettled || (matchesSavedView &&
    (activeGenePending || comparisonGenePending || lookupLoading || restoreBarcode.current))) {
    viewStatus = { state: "loading", message: "Reading saved spatial view…" };
  } else if (matchesSavedView) {
    if (activeGeneError || comparisonGeneError || lookupError) {
      viewStatus = { state: "offline", message: "Saved spatial view is offline. Reconnect the original assay files and reopen the study to restore it." };
    } else if (!viewInputsReady) {
      viewStatus = { state: "stale", message: "Saved spatial view is stale. Select a valid section, feature and optional barcode to save a new view." };
    } else {
      viewStatus = { state: "saved", message: "Spatial view saved." };
    }
  } else if (!currentView) {
    viewStatus = { state: "unsaved", message: savedDocument.view
      ? "Select a feature to save a different spatial view."
      : "No spatial view saved for this study." };
  }

  const apiAvailable = Boolean(
    api.listCytAssistSections &&
    api.importCytAssistSection &&
    api.searchCytAssistFeatures &&
    api.getCytAssistGene &&
    api.lookupCytAssistSpot,
  );

  const comparisonSectionOptions = sections.filter((item) => item.id !== activeSectionId);
  const chooseComparisonSection = (id: string) => {
    noteViewEdit();
    setComparisonSectionId(id);
    if (!id) setScaleScope("section");
  };
  const findBoundImage = (section: CytAssistSection | null) =>
    splitOpen && section ? snapshot.sources.find((item) => sectionMatchesSource(section, item)) ?? null : null;
  const splitActiveImage = findBoundImage(activeSection);
  const splitPeerImage = findBoundImage(comparisonSection);
  const featurePicker = <>
    <div className="cytassist-field">
      <label htmlFor={`${searchListId}-input`}>Feature ID or gene symbol</label>
      <div className="cytassist-row">
        <input
          id={`${searchListId}-input`}
          type="search"
          role="combobox"
          aria-label="Search gene by feature ID or symbol"
          aria-autocomplete="list"
          aria-expanded={searchResults.length > 0}
          aria-controls={searchResults.length > 0 ? searchListId : undefined}
          aria-activedescendant={
            searchHighlightIndex >= 0 && searchResults[searchHighlightIndex]
              ? `${searchListId}-opt-${searchHighlightIndex}`
              : undefined
          }
          placeholder="ENSMUSG00000070570 or symbol"
          value={queryText}
          disabled={busy || importing}
          onChange={(event) => {
            noteViewEdit();
            resetFeatureSearch(event.target.value);
          }}
          onKeyDown={handleSearchKeyDown}
        />
        <button
          type="button"
          disabled={busy || importing || searching || !api.searchCytAssistFeatures}
          onClick={() => void runFeatureSearch(queryText)}
        >
          {searching ? "Searching…" : "Search"}
        </button>
        <button
          type="button"
          disabled={busy || importing || !queryText.trim()}
          title="Query the entered exact unique feature ID directly"
          onClick={() => selectFeatureById(queryText)}
        >
          Load ID
        </button>
      </div>
    </div>

    {searchError && <p className="cytassist-alert" role="alert">{searchError}</p>}

    {searchResults.length > 0 && (
      <div
        id={searchListId}
        className="cytassist-feature-list"
        role="listbox"
        aria-label="Matching CytAssist features"
      >
        {searchResults.map((feature, index) => (
          <button
            key={feature.feature_id}
            id={`${searchListId}-opt-${index}`}
            type="button"
            role="option"
            tabIndex={-1}
            aria-selected={feature.feature_id === selectedFeatureId}
            className={`cytassist-feature-option${index === searchHighlightIndex ? " is-active" : ""}`}
            data-feature-id={feature.feature_id}
            onMouseEnter={() => setSearchHighlightIndex(index)}
            onClick={() => selectFeatureById(feature.feature_id)}
          >
            <span>{feature.symbol || feature.feature_id}</span>
            <span className="cytassist-feature-id">{feature.feature_id}</span>
          </button>
        ))}
      </div>
    )}
  </>;

  return (
    <section
      className="research-panel cytassist-panel"
      aria-label="10x CytAssist spatial expression"
      data-cytassist-panel="true"
      data-cytassist-study-scope={studyScope}
      data-cytassist-active-section={activeSection?.id ?? ""}
      data-cytassist-active-source-sha={activeSection?.source_sha256 ?? ""}
      data-cytassist-feature-id={selectedFeatureId}
      data-cytassist-scale-scope={scaleInfo.scope}
    >
      <h2>Spatial expression</h2>
      <p className="cytassist-hint">
        Explicit 10x CytAssist FFPE Space Ranger 2 profile on a registered native hires H&amp;E PNG.
        Colors are display-only; click any spot to inspect exact raw UMI counts.
      </p>

      {!apiAvailable && (
        <p className="cytassist-alert" role="alert">
          The CytAssist spatial expression bridge is unavailable in this desktop session.
        </p>
      )}
      {generalError && <p className="cytassist-alert" role="alert">{generalError}</p>}

      {canPersistView && (
        <div className="cytassist-row">
          <button
            type="button"
            disabled={!canSave || matchesSavedView}
            onClick={() => void handleSaveView()}
          >
            {liveCount && !savedRegion ? "Save spatial view and count" : "Save spatial view"}
          </button>
          {activeSourceMatched && api.listCytAssistRegions && api.getCytAssistRegion && api.exportCytAssistRegion &&
            <button type="button" onClick={showCounts}>{savedRegion ? "Review saved count" : "Region counts"}</button>}
          {viewIssue?.state === "offline" && !savedDocument && (
            <button type="button" disabled={busy} onClick={() => void readSavedView()}>
              Retry reading saved view
            </button>
          )}
          <p className="cytassist-status" role="status" data-cytassist-view-status={viewStatus.state}>
            {viewStatus.message}
          </p>
        </div>
      )}

      {/* Saved sections & independent two-section selection */}
      <div className="cytassist-card" data-cytassist-sections-card="true">
        <div className="cytassist-card-header">
          <h3>Registered sections</h3>
          <button
            type="button"
            aria-expanded={importOpen}
            onClick={() => setImportOpen((open) => !open)}
          >
            {importOpen ? "Hide import" : "Import section"}
          </button>
        </div>

        {sectionsLoading ? (
          <p className="cytassist-status" role="status">Loading saved CytAssist sections…</p>
        ) : sections.length === 0 ? (
          <p className="cytassist-status" role="status">
            No CytAssist sections registered in this study yet.
          </p>
        ) : (
          <>
            <label className="cytassist-field">
              Active section
              <select
                aria-label="CytAssist active section"
                value={activeSectionId}
                disabled={busy || importing}
                onChange={(event) => handleSelectActiveSection(event.target.value)}
              >
                {sections.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.section_id}, {item.library_id} ({sourceNameForSection(snapshot.sources, item)})
                  </option>
                ))}
              </select>
            </label>

            {activeSection && (
              <dl className="cytassist-meta-grid" aria-label="Active section metadata" data-cytassist-section-meta="true">
                <div>
                  <dt>Section / Library</dt>
                  <dd>{activeSection.section_id}, {activeSection.library_id}</dd>
                </div>
                <div>
                  <dt>Sample / Assay</dt>
                  <dd>{activeSection.sample_id}, SR {activeSection.space_ranger_version}</dd>
                </div>
                <div>
                  <dt>Spots (in-tissue / total)</dt>
                  <dd>
                    {activeSection.in_tissue_count.toLocaleString()} / {activeSection.position_count.toLocaleString()}
                  </dd>
                </div>
                <div>
                  <dt>Features</dt>
                  <dd>{activeSection.feature_count.toLocaleString()}</dd>
                </div>
                <div>
                  <dt>Hires scale / Diameter</dt>
                  <dd>
                    {activeSection.hires_scale.toPrecision(5)}, {activeSection.spot_diameter_hires_px.toFixed(2)} px
                  </dd>
                </div>
                <div>
                  <dt>Bound PNG extent</dt>
                  <dd>{activeSection.width.toLocaleString()} × {activeSection.height.toLocaleString()} px</dd>
                </div>
              </dl>
            )}

            {activeSection && (
              <CytAssistRelinkControls
                key={activeSection.id}
                api={api}
                id={activeSection.id}
                disabled={busy || importing}
                onApplied={(receipt) => {
                  onRelinked?.(receipt);
                  if (receipt.id !== activeSection.id) return;
                  setGeneRead((read) => read + 1);
                  if (selectedBarcode) void inspectBarcode(selectedBarcode);
                }}
              />
            )}

            {activeSection && !activeSourceMatched && (
              <div className="cytassist-alert" role="alert">
                <p style={{ margin: "0 0 6px" }}>
                  This section is bound to {sourceNameForSection(snapshot.sources, activeSection)}, which does not match the currently displayed image.
                </p>
                {snapshot.sources.some((item) => sectionMatchesSource(activeSection, item)) && (
                  <button
                    type="button"
                    onClick={() => {
                      noteViewEdit();
                      onActivateSource(activeSection.source_id);
                    }}
                  >
                    Open bound H&amp;E image
                  </button>
                )}
              </div>
            )}

            {sections.length >= 2 ? (
              <div className="cytassist-field">
                <label className="cytassist-field">
                  Comparison section (shared feature ID)
                  <select
                    aria-label="Comparison CytAssist section"
                    value={comparisonSection?.id ?? ""}
                    disabled={busy || importing}
                    onChange={(event) => chooseComparisonSection(event.target.value)}
                  >
                    <option value="">None</option>
                    {comparisonSectionOptions.map((item) => (
                      <option key={item.id} value={item.id}>
                        {item.section_id}, {item.library_id}
                      </option>
                    ))}
                  </select>
                </label>
                {comparisonSection && (
                  <button
                    type="button"
                    disabled={busy || importing}
                    onClick={handleSwapSections}
                  >
                    View {comparisonSection.section_id} on image
                  </button>
                )}
              </div>
            ) : (
              <p className="cytassist-hint">
                Open a second hires H&amp;E PNG and import a second section to compare sections with a shared feature ID.
              </p>
            )}
          </>
        )}
      </div>

      {/* Explicit CytAssist FFPE Space Ranger 2 import */}
      {importOpen && (
        <div className="cytassist-card" data-cytassist-import-card="true">
          <h3>Import CytAssist section</h3>
          {sourceEligibility.eligible && source ? (
            <>
              <p className="cytassist-hint">
                Target registered PNG: <strong>{source.name}</strong> ({source.sha256.slice(0, 12)})
              </p>
              <label className="cytassist-field">
                Space Ranger 2 version
                <input
                  type="text"
                  aria-label="Space Ranger 2 version"
                  placeholder="2.0.0"
                  value={spaceRangerVersion}
                  disabled={importing || busy}
                  onChange={(event) => setSpaceRangerVersion(event.target.value)}
                />
                <span className="cytassist-hint">
                  Explicit Space Ranger 2.x version (for example 2.0.0 or 2.1.0).
                </span>
              </label>
              <label className="cytassist-field">
                Library ID
                <input
                  type="text"
                  aria-label="CytAssist library ID"
                  placeholder="CytAssist_FFPE_Mouse_Brain_Rep1"
                  value={libraryId}
                  disabled={importing || busy}
                  onChange={(event) => setLibraryId(event.target.value)}
                />
                <span className="cytassist-hint">
                  Must match the H5 root library_ids attribute for this assay.
                </span>
              </label>
              <label className="cytassist-field">
                Section ID
                <input
                  type="text"
                  aria-label="CytAssist section ID"
                  placeholder="A1"
                  value={sectionId}
                  disabled={importing || busy}
                  onChange={(event) => setSectionId(event.target.value)}
                />
              </label>
              <label className="cytassist-field">
                Sample ID
                <input
                  type="text"
                  aria-label="CytAssist sample ID"
                  placeholder="Mouse_Brain_Section_1"
                  value={sampleId}
                  disabled={importing || busy}
                  onChange={(event) => setSampleId(event.target.value)}
                />
              </label>
              <button
                type="button"
                className="research-primary"
                disabled={
                  !apiAvailable ||
                  importing ||
                  busy ||
                  !spaceRangerVersion.trim() ||
                  !libraryId.trim() ||
                  !sectionId.trim() ||
                  !sampleId.trim()
                }
                onClick={() => void handleImport()}
              >
                {importing ? "Importing CytAssist section…" : "Choose spatial folder & H5 matrix…"}
              </button>
              {importing && api.cancelCytAssistImport && (
                <button type="button" onClick={() => void handleCancelImport()}>
                  Cancel CytAssist import
                </button>
              )}
            </>
          ) : (
            <p className="cytassist-alert" role="alert">
              {sourceEligibility.reason ?? "Open a native hires H&E PNG image before importing."}
            </p>
          )}
          {importStatus && <p className="cytassist-status" role="status">{importStatus}</p>}
          {importError && <p className="cytassist-alert" role="alert">{importError}</p>}
        </div>
      )}

      {/* Gene search & selection by unique feature_id */}
      {activeSection && (
        <div className="cytassist-card" data-cytassist-gene-card="true">
          <h3>Feature query</h3>
          {!splitOpen && featurePicker}

          {activeGenePending && (
            <p className="cytassist-status" role="status">
              Loading exact counts for {selectedFeatureId} on {activeSection.section_id}…
            </p>
          )}
          {activeGeneError && <p className="cytassist-alert" role="alert">{activeGeneError}</p>}

          {resolvedActiveGene && resolvedActiveGene.state === "missing_feature" && (
            <div
              className="cytassist-alert"
              role="alert"
              data-cytassist-gene-state="missing_feature"
              data-cytassist-summary-section={activeSection.id}
              data-cytassist-summary-section-id={activeSection.section_id}
              data-cytassist-summary-source-sha={activeSection.source_sha256}
              data-cytassist-summary-feature-id={resolvedActiveGene.feature_id}
            >
              Feature <code>{resolvedActiveGene.feature_id}</code> is not present in section{" "}
              <strong>{activeSection.section_id}</strong> ({activeSection.library_id}).
            </div>
          )}

          {resolvedActiveGene && resolvedActiveGene.state === "measured" && resolvedActiveGene.summary && (
            <div
              data-cytassist-gene-state="measured"
              data-cytassist-summary-section={activeSection.id}
              data-cytassist-summary-section-id={activeSection.section_id}
              data-cytassist-summary-source-sha={activeSection.source_sha256}
              data-cytassist-summary-feature-id={resolvedActiveGene.feature_id}
            >
              <p className="cytassist-status">
                Selected feature:{" "}
                <strong>
                  {resolvedActiveGene.symbol ? `${resolvedActiveGene.symbol}, ` : ""}
                  {resolvedActiveGene.feature_id}
                </strong>{" "}
                on section <strong>{activeSection.section_id}</strong>
              </p>
              <div className="cytassist-summary-strip" aria-label="Active section gene summary">
                <div className="cytassist-stat" data-cytassist-positive-spots={resolvedActiveGene.summary.positive_spots}>
                  <span>Positive spots</span>
                  <strong>{resolvedActiveGene.summary.positive_spots.toLocaleString()}</strong>
                </div>
                <div className="cytassist-stat" data-cytassist-zero-spots={resolvedActiveGene.summary.zero_spots}>
                  <span>Zero spots</span>
                  <strong>{resolvedActiveGene.summary.zero_spots.toLocaleString()}</strong>
                </div>
                <div className="cytassist-stat" data-cytassist-total-umi={resolvedActiveGene.summary.total_umi}>
                  <span>Total UMI</span>
                  <strong>{resolvedActiveGene.summary.total_umi.toLocaleString()}</strong>
                </div>
              </div>
            </div>
          )}

          {/* Descriptive two-section comparison summary (strictly render-gated on exact section + feature) */}
          {comparisonSection && selectedFeatureId && (
            <div
              data-cytassist-comparison-summary="true"
              data-cytassist-comparison-section={comparisonSection.id}
              data-cytassist-comparison-feature-id={selectedFeatureId}
            >
              <p className="cytassist-hint" style={{ marginTop: 6 }}>
                Descriptive comparison for <code>{selectedFeatureId}</code> (barcodes stay local to each section):
              </p>
              <button type="button" disabled={busy || importing || !api.getCytAssistGene}
                onClick={() => setSplitOpenFor(splitOwner)}>
                Compare registered images
              </button>
              {api.findCytAssistRegions && <p className="cytassist-hint">
                Select a spot in the comparison to find regions by expression across all genes.
              </p>}
              {comparisonGenePending ? (
                <p className="cytassist-status" role="status">
                  Loading {selectedFeatureId} for {comparisonSection.section_id}…
                </p>
              ) : comparisonGeneError ? (
                <p className="cytassist-alert" role="alert">{comparisonGeneError}</p>
              ) : (
                <div className="cytassist-comparison-grid">
                  <div
                    className="cytassist-comparison-cell"
                    data-cytassist-compare-slot="active"
                    data-cytassist-compare-section={activeSection.id}
                  >
                    <strong>{activeSection.section_id} (active)</strong>
                    {resolvedActiveGene?.state === "measured" && resolvedActiveGene.summary ? (
                      <>
                        <span>
                          +{resolvedActiveGene.summary.positive_spots.toLocaleString()} / 0:
                          {resolvedActiveGene.summary.zero_spots.toLocaleString()}
                        </span>
                        <span>Total: {resolvedActiveGene.summary.total_umi.toLocaleString()} UMI</span>
                        <span>Max: {resolvedActiveGene.maxUmi.toLocaleString()} UMI</span>
                      </>
                    ) : (
                      <span>
                        {resolvedActiveGene?.state === "missing_feature"
                          ? "Missing feature"
                          : activeGenePending
                            ? "Loading…"
                            : "—"}
                      </span>
                    )}
                  </div>
                  <div
                    className="cytassist-comparison-cell"
                    data-cytassist-compare-slot="comparison"
                    data-cytassist-compare-section={comparisonSection.id}
                  >
                    <strong>{comparisonSection.section_id}</strong>
                    {resolvedComparisonGene?.state === "measured" && resolvedComparisonGene.summary ? (
                      <>
                        <span>
                          +{resolvedComparisonGene.summary.positive_spots.toLocaleString()} / 0:
                          {resolvedComparisonGene.summary.zero_spots.toLocaleString()}
                        </span>
                        <span>Total: {resolvedComparisonGene.summary.total_umi.toLocaleString()} UMI</span>
                        <span>Max: {resolvedComparisonGene.maxUmi.toLocaleString()} UMI</span>
                      </>
                    ) : (
                      <span>
                        {resolvedComparisonGene?.state === "missing_feature" ? "Missing feature" : "—"}
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {active && activeSection && sectionMatchesSource(activeSection, source) &&
        api.listCytAssistRegions && api.getCytAssistRegion && api.exportCytAssistRegion && (
          <CytAssistRegionCard
            key={`${activeSection.id}:${activeSection.source_sha256}:${savedRegion?.count_sha256 ?? ""}`}
            api={api}
            studyScope={studyScope}
            section={activeSection}
            featureId={selectedFeatureId}
            geneRead={geneRead}
            annotationRead={annotationRead}
            drawnRegion={drawnRegion}
            busy={busy || savingView}
            saved={savedRegion}
            canSave={canSave}
            onSave={(count) => void handleSaveView(count)}
            saveError={viewIssue?.message}
            barcode={resolvedSelectedBarcode}
            cardRef={countCard}
            spotList={spotList}
            onDrawRegion={onDrawRegion && (() => { returnToCounts.current = true; onDrawRegion(); })}
            onEdit={noteViewEdit}
            onOpenCount={(count) => {
              noteViewEdit();
              clearSpotSelection();
              setBarcodeInput("");
              if (!count) { setOpenCount(null); return; }
              const { feature_id, symbol, label, ...reference } = count;
              if (feature_id !== selectedFeatureId) {
                selectFeatureById(feature_id);
                resetFeatureSearch(feature_id);
              }
              setOpenCount({ active: sectionBinding(activeSection), feature_id, region: reference });
            }}
            onInspect={(row) => {
              setShowOverlay(true);
              if (row.umi === null) setShowExcluded(true);
              setReveal({ section: activeSection.id, feature: selectedFeatureId, barcode: row.barcode });
              setBarcodeInput(row.barcode);
              inspectCurrentBarcode(row.barcode);
            }}
            onOverlayChange={setRegionOverlay}
          />
        )}

      {splitOpen && activeSection && comparisonSection && selectedFeatureId && (
        <CytAssistComparison
          api={api}
          initialBarcode={resolvedSelectedBarcode}
          studyScope={studyScope}
          featureId={selectedFeatureId}
          activeInput={{
            section: activeSection, source: splitActiveImage,
            gene: splitActiveImage ? resolvedActiveGene : null, geneError: activeGeneError,
          }}
          comparisonInput={{
            section: comparisonSection, source: splitPeerImage,
            gene: splitPeerImage ? resolvedComparisonGene : null, geneError: comparisonGeneError,
          }}
          initialDisplay={{
            color_transform: colorTransform, scale_scope: scaleScope,
            show_overlay: showOverlay, show_excluded: showExcluded, opacity,
          }}
          selectionControls={<>
            {comparisonSectionOptions.length > 1 && <label className="cytassist-field">
              Comparison section
              <select aria-label="Section in comparison pane" value={comparisonSection.id}
                onChange={(event) => chooseComparisonSection(event.target.value)}>
                {comparisonSectionOptions.map((item) => <option key={item.id} value={item.id}>
                  {item.section_id}, {item.library_id}
                </option>)}
              </select>
            </label>}
            {featurePicker}
          </>}
          onRetryCounts={() => selectFeatureById(selectedFeatureId)}
          onClose={() => setSplitOpenFor(null)}
        />
      )}

      {/* Display-only overlay controls */}
      {activeSection && resolvedActiveGene?.state === "measured" && (
        <div className="cytassist-card" data-cytassist-display-card="true">
          <h3>Spot overlay display</h3>
          <label className="research-check">
            <input
              type="checkbox"
              aria-label="Show spot overlay"
              checked={showOverlay}
              onChange={(event) => {
                noteViewEdit();
                setShowOverlay(event.target.checked);
              }}
            />
            Show registered spot circles
          </label>
          <label className="research-check">
            <input
              type="checkbox"
              aria-label="Show excluded out-of-tissue positions"
              checked={showExcluded}
              disabled={!showOverlay}
              onChange={(event) => {
                noteViewEdit();
                setShowExcluded(event.target.checked);
              }}
            />
            Show excluded (out-of-tissue) positions
          </label>
          <label className="cytassist-field">
            Spot opacity
            <div className="cytassist-slider-row">
              <Slider
                aria-label="Spot overlay opacity"
                min={0.15}
                max={1}
                step={0.05}
                value={opacity}
                disabled={!showOverlay}
                onChange={(event) => {
                  noteViewEdit();
                  setOpacity(Number(event.target.value));
                }}
              />
              <span>{Math.round(opacity * 100)}%</span>
            </div>
          </label>
          <label className="cytassist-field">
            Display transform
            <select
              aria-label="Spot color transform"
              value={colorTransform}
              disabled={!showOverlay}
              onChange={(event) => {
                noteViewEdit();
                setColorTransform(event.target.value as CytAssistColorTransform);
              }}
            >
              <option value="linear">Raw UMI (linear)</option>
              <option value="per_10000">{NORMALIZED_UNIT}</option>
              <option value="log1p">Log1p ln(1 + UMI) (display color only)</option>
            </select>
          </label>
          <label className="cytassist-field">
            Color scale range
            <select
              aria-label="Spot color scale scope"
              value={scaleInfo.scope}
              disabled={!showOverlay}
              onChange={(event) => {
                noteViewEdit();
                setScaleScope(event.target.value as CytAssistScaleScope);
              }}
            >
              <option value="section">This section max (descriptive)</option>
              <option value="shared" disabled={!scaleInfo.sharedAvailable}>
                Shared max across both sections (descriptive)
              </option>
            </select>
          </label>
          {scaleScope !== scaleInfo.scope && <div className="cytassist-hint" role="status">
            {comparisonGenePending ? "Using this section’s range while the comparison loads." : <>
              {resolvedComparisonGene?.state === "missing_feature"
                ? `This feature is missing from ${comparisonSection?.section_id}.`
                : "A shared range needs measurements from both sections."}{" "}
              <button type="button" onClick={() => { noteViewEdit(); setScaleScope("section"); }}>
                Keep this section’s range
              </button>
            </>}
          </div>}
          <div className="cytassist-colorbar" aria-hidden="true" />
          <div className="cytassist-colorbar-labels">
            <span>0</span>
            <span>{formatDisplayValue(scaleInfo.maxValue, colorTransform)} {colorTransform === "per_10000" ? NORMALIZED_UNIT : "UMI"}</span>
          </div>
          <p className="cytassist-hint" data-cytassist-scale-label="true">
            {scaleInfo.label} {colorTransform === "per_10000" && <>{NORMALIZATION_NOTE} Magenta outline: undefined ratio.</>}
          </p>
          <div className="cytassist-legend-swatches">
            <span className="cytassist-swatch">
              <i className="cytassist-swatch-dot cytassist-swatch-zero" aria-hidden="true" />
              Measured zero (0 UMI)
            </span>
            <span className="cytassist-swatch">
              <i className="cytassist-swatch-dot cytassist-swatch-excluded" aria-hidden="true" />
              Excluded (no assay value)
            </span>
          </div>
        </div>
      )}

      {/* Single-spot exact raw UMI inspection (click on H&E or lookup barcode) */}
      {activeSection && selectedFeatureId && (
        <div className="cytassist-card" data-cytassist-inspector-card="true">
          <h3>Spot inspection</h3>
          <p className="cytassist-hint">
            Click a spot on the H&amp;E image or enter a barcode to read its exact raw UMI from this section.
          </p>
          <div className="cytassist-row">
            <input
              type="text"
              aria-label="Inspect spot barcode"
              placeholder="Barcode (e.g. AAACAAGTATCTCCCA-1)"
              value={barcodeInput}
              disabled={busy || importing || lookupLoading}
              onChange={(event) => {
                noteViewEdit();
                restoreBarcode.current = null;
                setBarcodeInput(event.target.value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && barcodeInput.trim()) {
                  event.preventDefault();
                  inspectCurrentBarcode(barcodeInput);
                }
              }}
            />
            <button
              type="button"
              disabled={busy || importing || lookupLoading || !barcodeInput.trim()}
              onClick={() => inspectCurrentBarcode(barcodeInput)}
            >
              Inspect
            </button>
          </div>

          {lookupLoading && <p className="cytassist-status" role="status">Reading exact spot count…</p>}
          {clickNotice && <p className="cytassist-status" role="status">{clickNotice}</p>}
          {lookupError && <p className="cytassist-alert" role="alert">{lookupError}</p>}

          {resolvedInspectedSpot && (
            <div
              data-cytassist-inspected-barcode={resolvedInspectedSpot.barcode}
              data-cytassist-inspected-state={resolvedInspectedSpot.lookup.state}
              data-cytassist-inspected-umi={
                resolvedInspectedSpot.lookup.umi === null ? "" : String(resolvedInspectedSpot.lookup.umi)
              }
              data-cytassist-inspected-section={resolvedInspectedSpot.sectionId}
              data-cytassist-inspected-section-record={resolvedInspectedSpot.sectionRecordId}
              data-cytassist-inspected-source-sha={resolvedInspectedSpot.sourceSha256}
              data-cytassist-inspected-feature-id={resolvedInspectedSpot.featureId}
            >
              <span
                className={`cytassist-state-badge ${
                  resolvedInspectedSpot.lookup.state === "measured"
                    ? "cytassist-state-measured"
                    : resolvedInspectedSpot.lookup.state === "excluded"
                      ? "cytassist-state-excluded"
                      : "cytassist-state-missing"
                }`}
              >
                {lookupStateLabel(resolvedInspectedSpot.lookup.state)}
              </span>
              <dl className="cytassist-meta-grid" style={{ marginTop: 8 }}>
                <div>
                  <dt>Section / Library</dt>
                  <dd>{resolvedInspectedSpot.sectionId}, {resolvedInspectedSpot.libraryId}</dd>
                </div>
                <div>
                  <dt>Barcode</dt>
                  <dd><code>{resolvedInspectedSpot.barcode}</code></dd>
                </div>
                <div>
                  <dt>Feature</dt>
                  <dd>
                    {resolvedInspectedSpot.symbol
                      ? `${resolvedInspectedSpot.symbol} (${resolvedInspectedSpot.featureId})`
                      : resolvedInspectedSpot.featureId}
                  </dd>
                </div>
                <div>
                  <dt>Exact raw UMI</dt>
                  <dd>
                    {resolvedInspectedSpot.lookup.state === "measured" && resolvedInspectedSpot.lookup.umi !== null ? (
                      <strong>{String(resolvedInspectedSpot.lookup.umi)}</strong>
                    ) : resolvedInspectedSpot.lookup.state === "excluded" ? (
                      "None (excluded out-of-tissue)"
                    ) : resolvedInspectedSpot.lookup.state === "missing_observation" ? (
                      "Unknown (not in section)"
                    ) : (
                      "Unavailable (missing feature)"
                    )}
                  </dd>
                </div>
                {colorTransform === "per_10000" && resolvedInspectedSpot.lookup.state === "measured" && <div>
                  <dt>Library-size display</dt><dd>{normalizedReadout(resolvedInspectedSpot.lookup)}</dd>
                </div>}
                {resolvedInspectedSpot.lookup.x !== undefined && resolvedInspectedSpot.lookup.y !== undefined && (
                  <div>
                    <dt>Hires (x, y) px</dt>
                    <dd>
                      {resolvedInspectedSpot.lookup.x.toFixed(2)}, {resolvedInspectedSpot.lookup.y.toFixed(2)}
                    </dd>
                  </div>
                )}
                {resolvedInspectedSpot.lookup.fullres_col !== undefined &&
                  resolvedInspectedSpot.lookup.fullres_row !== undefined && (
                    <div>
                      <dt>Fullres (col, row)</dt>
                      <dd>
                        {resolvedInspectedSpot.lookup.fullres_col}, {resolvedInspectedSpot.lookup.fullres_row}
                      </dd>
                    </div>
                  )}
                {resolvedInspectedSpot.lookup.in_tissue !== undefined && (
                  <div>
                    <dt>In tissue</dt>
                    <dd>{resolvedInspectedSpot.lookup.in_tissue ? "Yes" : "No"}</dd>
                  </div>
                )}
              </dl>
              {api.openMolecular && projectId && activeSection && activeSourceMatched && resolvedInspectedSpot.lookup.state === "measured" && (
                <button type="button" disabled={busy || lookupLoading} onClick={() => {
                  setGeneralError(null);
                  void api.openMolecular!({
                    projectId, section: activeSection,
                    feature: resolvedInspectedSpot.featureId, barcode: resolvedInspectedSpot.barcode,
                  }).catch(error => setGeneralError(readableError(error, "Could not locate this spot.")));
                }}>Find in molecular data</button>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
