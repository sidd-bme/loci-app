import { TileReveal } from "./model-zoo/TileReveal";
import { tileGroup, tileLead } from "./model-zoo/tiles";
import { isMicrosamId, MICROSAM_FAMILY_TITLE, MICROSAM_ID, microsamIsEM, type MicrosamId } from "../shared/microsam";
import { MICROSAM_OPTIONS, microsamQueryChoice, microsamZooEntry } from "../shared/microsam-zoo-family";
import {
  ArrowDown,
  ArrowDownUp,
  ArrowLeft,
  ArrowUp,
  ArrowUpRight,
  Boxes,
  ChevronDown,
  ChevronRight,
  Compass,
  ExternalLink,
  LayoutGrid,
  List,
  Search,
  X,
} from "lucide-react";
import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { SPOTIFLOW_DEFAULT_ID } from "../shared/spotiflow";
import { isSpotiflow3D } from "../shared/spotiflow3d";
import { SPOTIFLOW_FAMILY, isSpotiflowVariant, type SpotiflowVariant, spotiflowZooEntry } from "../shared/spotiflow-zoo-family";
import { STAR_CHOICES, STAR_PAPER_ID, starDistZooEntry } from "../shared/stardist-zoo-family";
import { STARDIST2D_DEFAULT_ID, STARDIST2D_MODELS, isStarDist2DId, type StarDist2DId } from "../shared/stardist2d";
import ModelCapacity from "./model-zoo/ModelCapacity";
import { TransferStatus, ZooSetup, type ZooTransfer } from "./model-zoo/ZooSetup";
import { LocalModelStorage } from "./model-zoo/LocalModelStorage";
import SetupModelLibrary from "./SetupModelLibrary";
import type { LocalModel } from "../shared/setup";
import type { ResearchDesktopApi } from "../shared/research-contracts";
import {
  MODEL_LIBRARY_ENTRIES,
  MODEL_LIBRARY_NATIVE_BASELINES,
  MODEL_LIBRARY_TASK_LABELS,
  findModelLibraryLinkIdByUrl,
  requireModelLibraryLinkId,
  type ModelLibraryEntry,
  type ModelLibraryFilterGroup,
  type ModelLibraryId,
  type ModelLibrarySelectionId,
  type ModelLibraryLinkId,
  type ModelLibraryTaskFilter,
  type ModelLibraryWorkbenchRouteKind,
} from "../shared/model-library";
import {
  BUNDLED_MODEL_ZOO_EXAMPLES,
  type ModelZooExampleRegistry,
  type ModelZooResolvedExample,
  exampleResultLabel,
} from "./model-zoo/examples";
import { CELLPOSE_ZOO_FAMILY, cellposeZooEntry, type CellposeZooVariant } from "../shared/cellpose-zoo-family";
import { MODEL_WORKFLOW_COVERAGE } from "../shared/model-workflow-coverage";
import { modelAssetBytes } from "../shared/model-selection";
import instansegLicence from "./model-zoo/examples/instanseg-fluorescence/LICENSE.txt?raw";
import ModelZooComparison from "./model-zoo/ModelZooComparison";
import {
  countModelZooEntries,
  filterModelZooEntries,
  normalizeModelZooQuery,
} from "./model-zoo/search";
import {
  NucleiModelInstallControl,
  type NucleiModelInstallController,
} from "./NucleiModelInstallControl";
import "./ModelLibraryDialog.css";

interface ZooControls {
  api?: ResearchDesktopApi;
  transfer?: ZooTransfer;
  onOpenInStudy?: (model: LocalModel) => Promise<void>;
  studyBlocked?: boolean;
}

export interface ModelLibraryDialogProps extends ZooControls {
  onTrain?: () => void;
  onClose: () => void;
  onOpenLink?: (linkId: ModelLibraryLinkId) => Promise<void> | void;
  onSelectWorkbenchRoute?: (
    route: ModelLibraryWorkbenchRouteKind,
    modelId: ModelLibrarySelectionId,
  ) => void;
  workbenchRouteUnavailableReason?: string | null;
  /** Override the shared reason for each destination. Return null when available. */
  getWorkbenchRouteUnavailableReason?: (
    route: ModelLibraryWorkbenchRouteKind,
    modelId: ModelLibrarySelectionId,
  ) => string | null;
  nucleiInstall?: NucleiModelInstallController | null;
  initialModelId?: ModelLibrarySelectionId;
  initialView?: "catalog" | "details";
  reducedMotion?: boolean;
  /** Optional synthetic or custom example registry for unit testing. */
  examples?: ModelZooExampleRegistry;
}

function detectReducedMotion(explicit?: boolean): boolean {
  if (explicit === true) return true;
  if (
    typeof document !== "undefined" &&
    document.documentElement.dataset.motion === "reduced"
  ) {
    return true;
  }
  if (
    typeof window !== "undefined" &&
    window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
  ) {
    return true;
  }
  return false;
}

function CreditAddressValue({
  url,
  label,
  caption,
  onOpenLink,
}: {
  url: string;
  label: string;
  caption?: string;
  onOpenLink: (linkId: ModelLibraryLinkId) => void;
}): React.JSX.Element {
  const registeredId = findModelLibraryLinkIdByUrl(url);
  if (registeredId) {
    return (
      <button
        type="button"
        className="model-zoo-inline-link"
        onClick={() => onOpenLink(registeredId)}
        title={`Open registered ${label} in your browser`}
      >
        <span>{caption ?? url}</span>
        <ArrowUpRight size={11} aria-hidden="true" />
      </button>
    );
  }
  return <code className="model-zoo-plain-address">{url}</code>;
}

function ImageReuseTerms({ example, onOpenLink }: {
  example: ModelZooResolvedExample;
  onOpenLink: (id: ModelLibraryLinkId) => void;
}): React.JSX.Element {
  const { credit } = example;
  const {
    licenseUrl, licenseText, licenseNotice, modelLicense, modelPackageLicense, modelPackageLicenseUrl,
    packageNotice, packageLicenseTerms,
  } = credit.extraMetadata;
  const licence = typeof licenseUrl === "string" ? findModelLibraryLinkIdByUrl(licenseUrl) : null;
  return (
    <>
      {licence === "image-cc-by-4" && (
        <div>
          <dt>Image reuse</dt>
          <dd>CC BY 4.0 permits sharing and adaptation. Credit the creators, link the licence
            and indicate changes. Keep supplied notices, avoid implying endorsement and
            preserve recipients’ licensed freedoms.</dd>
        </div>
      )}
      {licence === "image-cc0" && (
        <div>
          <dt>Image reuse</dt>
          <dd>The source is dedicated to the public domain under CC0 1.0. It may be copied,
            modified and redistributed, including commercially.</dd>
        </div>
      )}
      {typeof modelLicense === "string" && (
        <div><dt>Checkpoint terms</dt><dd>{modelLicense}</dd></div>
      )}
      {typeof modelPackageLicense === "string" && typeof modelPackageLicenseUrl === "string" && (
        <div>
          <dt>Package licence</dt>
          <dd>
            <CreditAddressValue
              url={modelPackageLicenseUrl}
              label="model package licence"
              caption={modelPackageLicense}
              onOpenLink={onOpenLink}
            />
          </dd>
        </div>
      )}
      {typeof packageNotice === "string" && typeof packageLicenseTerms === "string" && (
        <div><dt>Package notice</dt><dd className="model-zoo-licence-text">{packageNotice}{"\n\n"}{packageLicenseTerms}</dd></div>
      )}
      {typeof licenseText === "string" && (
        <div><dt>Template notice</dt><dd>{licenseText}</dd></div>
      )}
      {typeof licenseNotice === "string" && (
        <div><dt>Image licence notice</dt><dd className="model-zoo-licence-text">{licenseNotice}</dd></div>
      )}
      {licence === "instanseg-license" && (
        <div>
          <dt>Image reuse</dt>
          <dd>
            Include the Apache-2.0 licence, retain relevant notices and identify modified files.
            <details className="model-zoo-licence-disclosure">
              <summary>Read the publisher’s full licence and copyright notice</summary>
              <p className="model-zoo-licence-text">{instansegLicence}</p>
            </details>
          </dd>
        </div>
      )}
      <div><dt>Image changes</dt><dd>{credit.displayTransform}</dd></div>
    </>
  );
}

const TILE_ENTRIES = MODEL_LIBRARY_ENTRIES.filter(entry => tileLead(entry.id) === entry.id);
const LAYOUT_KEY = "loci.model-zoo-layout.v1";
const LAYOUTS = [
  { id: "grid", label: "Tile view", Icon: LayoutGrid },
  { id: "list", label: "List view", Icon: List },
] as const;
type CatalogLayout = typeof LAYOUTS[number]["id"];
const FILE_ORDERS = {
  catalog: { Icon: ArrowDownUp, next: "smallest", hint: "Sort smallest first" },
  smallest: { Icon: ArrowUp, next: "largest", hint: "Smallest first. Sort largest first" },
  largest: { Icon: ArrowDown, next: "catalog", hint: "Largest first. Restore catalog order" },
} as const;

function savedLayout(): CatalogLayout {
  try { return localStorage.getItem(LAYOUT_KEY) === "list" ? "list" : "grid"; }
  catch { return "grid"; }
}

/** File sizes describe individual artifacts, excluding runtime and working memory. */
function familyId(id: ModelLibrarySelectionId): ModelLibraryId {
  if (isMicrosamId(id)) return MICROSAM_ID;
  if (isStarDist2DId(id)) return STARDIST2D_DEFAULT_ID;
  if (isSpotiflowVariant(id)) return SPOTIFLOW_DEFAULT_ID;
  return id === "cellpose-sam" ? "cellpose-sam-v2" : id;
}

function cardFamily(entry: Readonly<ModelLibraryEntry>) {
  switch (entry.id) {
    case "cellpose-sam-v2":
      return { title: "Cellpose-SAM", sizes: Object.values(CELLPOSE_ZOO_FAMILY).map(item => item.bytes) };
    case STARDIST2D_DEFAULT_ID:
      return { title: "StarDist 2D · Fluorescence nuclei", sizes: STAR_CHOICES.map(item => STARDIST2D_MODELS[item.id].sizeBytes) };
    case SPOTIFLOW_DEFAULT_ID:
      return { title: "Spotiflow · Fluorescent spots", sizes: Object.values(SPOTIFLOW_FAMILY).map(item => item.sizeBytes) };
    case MICROSAM_ID:
      return { title: entry.title, sizes: MICROSAM_OPTIONS.map(item => item.sizeBytes) };
  }
}

function artifactSize(entry: Readonly<ModelLibraryEntry>, family: ReturnType<typeof cardFamily>): string {
  const format = (bytes: number) => bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(2)} GiB`
    : `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  if (family) {
    const min = format(Math.min(...family.sizes)), max = format(Math.max(...family.sizes));
    return min === max ? `${min} each` : `${min} – ${max}`;
  }
  const bytes = modelAssetBytes(entry);
  return bytes === null ? "Unspecified" : format(bytes);
}

function ModelZooCard({
  entry,
  example,
  list,
  grouped,
  reducedMotion,
  onSelect,
  selectButtonRef,
}: {
  entry: Readonly<ModelLibraryEntry>;
  example: Readonly<ModelZooResolvedExample> | null;
  list: boolean;
  grouped: boolean;
  reducedMotion: boolean;
  onSelect: (modelId: ModelLibraryId) => void;
  selectButtonRef?: React.Ref<HTMLButtonElement>;
}): React.JSX.Element {
  const family = cardFamily(entry);
  const group = grouped ? tileGroup(entry.id) : undefined;
  const checkpoints = group?.items.length ?? family?.sizes.length;
  const titleId = useId();
  // Keep both decoded images after the first comparison. Untouched tiles only load their thumbnail.
  const [originalSelected, setOriginalSelected] = useState<boolean | null>(null);
  const [reveal, setReveal] = useState(false);
  const showingOriginal = !list && originalSelected === true;
  const [thumbFallback, setThumbFallback] = useState(false);
  const [mediaError, setMediaError] = useState(false);

  useEffect(() => {
    setOriginalSelected(null);
    setReveal(false);
    setThumbFallback(false);
    setMediaError(false);
  }, [entry.id, example?.thumbnailUrl, example?.originalUrl, example?.overlayUrl]);

  const isPaired = example?.kind === "prediction";
  const canReveal = isPaired && !list && !reducedMotion && entry.filterGroup === "local" &&
    !mediaError && !showingOriginal && !isMicrosamId(entry.id);
  const resultLabel = exampleResultLabel(entry.taskCategory, entry.id);

  const cover = thumbFallback && example
    ? isPaired ? example.overlayUrl : example.originalUrl
    : example?.thumbnailUrl;

  const specimenDescription = example?.credit.subject.replaceAll(" · ", ", ");
  const activeImageAlt = example
    ? isPaired
      ? showingOriginal
        ? `Original reference input for ${entry.title}: ${specimenDescription}`
        : `${resultLabel === "Overlay" ? "Prediction overlay" : resultLabel} example for ${entry.title}. ${specimenDescription}`
      : `Specimen example for ${entry.title}. ${specimenDescription}`
    : "";

  const previewLayerAttr = example
    ? isPaired
      ? showingOriginal
        ? "original"
        : "overlay"
      : "original"
    : "none";

  return (
    <article
      className={entry.filterGroup === "external" ? "model-zoo-card model-zoo-card--import" : "model-zoo-card"}
      aria-labelledby={titleId}
      data-model-id={entry.id}
      data-execution-mode={entry.executionMode}
      data-example-kind={example?.kind ?? "unavailable"}
      data-preview-layer={previewLayerAttr}
      onPointerEnter={event => { if (canReveal && event.pointerType !== "touch") setReveal(true); }}
      onPointerLeave={() => setReveal(false)}
    >
      {example && (
        <div className="model-zoo-card__media">
          {cover && !mediaError ? (
            <>
              <img
                src={cover}
                loading="lazy"
                alt={showingOriginal ? "" : activeImageAlt}
                decoding="async"
                draggable={false}
                hidden={showingOriginal}
                className={showingOriginal ? undefined : "model-zoo-card__img"}
                data-layer={isPaired ? "overlay" : "original"}
                onError={() => thumbFallback ? setMediaError(true) : setThumbFallback(true)}
              />
              {!list && isPaired && originalSelected !== null && (
                <img
                  src={example.originalUrl}
                  alt={showingOriginal ? activeImageAlt : ""}
                  decoding="sync"
                  draggable={false}
                  hidden={!showingOriginal}
                  className={showingOriginal ? "model-zoo-card__img" : undefined}
                  data-layer="original"
                  onError={() => setMediaError(true)}
                />
              )}
            </>
          ) : (
            <p className="model-zoo-card__media-empty">
              {list ? "No preview" : "Example image could not be decoded"}
            </p>
          )}

          {canReveal && reveal && <TileReveal key={example.modelId} example={example} />}

          {!list && isPaired && entry.filterGroup === "local" && !mediaError && (
            <button
              type="button"
              className="model-zoo-card__layer-toggle"
              aria-pressed={showingOriginal}
              aria-label={`Show original input for ${entry.title}`}
              onClick={() => { setReveal(false); setOriginalSelected(current => !current); }}
            >
              <span data-active={!showingOriginal}>{resultLabel}</span>
              <span data-active={showingOriginal}>Original</span>
            </button>
          )}
        </div>
      )}

      <div className="model-zoo-card__body">
        <h3 id={titleId} className="model-zoo-card__title">
          <button
            ref={selectButtonRef}
            type="button"
            className="model-zoo-card__select"
            onFocus={event => { if (canReveal && event.currentTarget.matches(":focus-visible")) setReveal(true); }}
            onBlur={() => setReveal(false)}
            aria-describedby={list ? `${titleId}-task ${titleId}-input ${titleId}-size` : undefined}
            onClick={() => onSelect(entry.id)}
          >
            <span>{group?.title ?? family?.title ?? entry.title}</span>
            {!list && <ChevronRight size={16} aria-hidden="true" />}
          </button>
        </h3>

        <div id={`${titleId}-task`} className="model-zoo-card__meta">
          <span className="model-zoo-card__task">{entry.taskLabel}{checkpoints && `, ${checkpoints} checkpoints`}</span>
        </div>

        {!list && <p className="model-zoo-card__summary">{entry.cardSummary}</p>}
        {example?.kind === "input-only" && !mediaError && <p className="model-zoo-card__specimen">Specimen image only</p>}
      </div>
      {list && <>
        <span className="model-zoo-list__input" id={`${titleId}-input`}>{entry.modalitySummary}</span>
        <span className="model-zoo-list__size" id={`${titleId}-size`}>
          <span className="model-zoo-status--sr-only">File size </span>{artifactSize(entry, family)}
        </span>
        <ChevronRight className="model-zoo-list__arrow" size={16} aria-hidden="true" />
      </>}
    </article>
  );
}

function ModelZooDetail({
  api, transfer, entry,
  example,
  isReducedMotion,
  onProfile, variant, onVariant, microsamId, onMicrosam, starId, onStar, spotId, onSpot,
  onOpenLink,
  onSelectWorkbenchRoute,
  workbenchRouteUnavailableReason,
  importRouteUnavailableReason,
  nucleiInstall,
}: ZooControls & {
  entry: Readonly<ModelLibraryEntry>;
  example: Readonly<ModelZooResolvedExample> | null;
  isReducedMotion: boolean;
  variant?: CellposeZooVariant;
  microsamId?: MicrosamId;
  spotId?: SpotiflowVariant;
  onSpot: (id: SpotiflowVariant) => void;
  starId?: StarDist2DId;
  onStar: (id: StarDist2DId) => void;
  onMicrosam: (id: MicrosamId) => void;
  onProfile: (id: ModelLibraryId) => void;
  onVariant: (variant: CellposeZooVariant) => void;
  onOpenLink: (linkId: ModelLibraryLinkId) => void;
  onSelectWorkbenchRoute?: (
    route: ModelLibraryWorkbenchRouteKind,
    modelId: ModelLibrarySelectionId,
  ) => void;
  workbenchRouteUnavailableReason?: string | null;
  importRouteUnavailableReason?: string | null;
  nucleiInstall?: NucleiModelInstallController | null;
}): React.JSX.Element {
  const group = tileGroup(entry.id);
  const checkpoint = microsamId ?? variant ?? starId ?? spotId ?? (group && entry.id);
  const selectionId = checkpoint ?? entry.id;
  const options = starId ? {
    name: "StarDist", items: STAR_CHOICES.map(({ id, name }) => ({ id, name })),
    select: (id: string) => { if (isStarDist2DId(id)) onStar(id); },
  } : spotId ? {
    name: "Spotiflow", items: Object.entries(SPOTIFLOW_FAMILY).map(([id, item]) => ({ id, name: item.label })),
    select: (id: string) => { if (isSpotiflowVariant(id)) onSpot(id); },
  } : microsamId ? {
    name: "µSAM", items: MICROSAM_OPTIONS.map(item => ({
      id: item.id, name: `${item.em ? "EM organelles" : "Light microscopy"} · ${item.label} (${item.name}) ${item.size}`,
    })),
    select: (id: string) => { if (isMicrosamId(id)) onMicrosam(id); },
  } : variant ? {
    name: "Cellpose", items: Object.entries(CELLPOSE_ZOO_FAMILY).map(([id, item]) => ({ id, name: item.option })),
    select: (id: string) => { if (id === "cellpose-sam" || id === "cellpose-sam-v2") onVariant(id); },
  } : group ? {
    name: group.title, items: group.items,
    select: (id: string) => {
      const choice = group.items.find(item => item.id === id);
      if (choice) onProfile(choice.id);
    },
  } : null;
  const coverage = spotId && spotId !== SPOTIFLOW_DEFAULT_ID ? {
    macosArm64: isSpotiflow3D(spotId) ? "Checked on two public stacks in the source worker. Packaged verification pending."
      : "Shares the Spotiflow CPU runtime with other 2D spot detectors.",
    windowsX64: "This checkpoint has not been qualified on Windows.",
    linux: "Packaged execution is unverified.",
    testedUse: entry.verificationDetail,
  } : starId === STAR_PAPER_ID ? {
    macosArm64: "Requires the shared StarDist CPU environment.",
    windowsX64: "This checkpoint has not been qualified on Windows.",
    linux: "Packaged execution is unverified.",
    testedUse: "Use a pilot view to check the outlines before saving. The thresholds and weights differ from the versatile model.",
  } : variant === "cellpose-sam" ? {
    macosArm64: "The original checkpoint has a dedicated native CPU workflow.",
    windowsX64: "A packaged Windows run with this checkpoint is unverified.",
    linux: "Requires the pinned local runtime. A packaged Linux run is unverified.",
    testedUse: "The audited uint8 field checks similarity to the publisher’s website output. Its masks provide a technical reference.",
  } : microsamId && microsamIsEM(microsamId) ? {
    macosArm64: "Tested in the Apple silicon source worker. Packaged verification is pending.",
    windowsX64: "This EM checkpoint has not been qualified on Windows.",
    linux: "Packaged execution is unverified.",
    testedUse: entry.verificationDetail,
  } : microsamId && microsamId !== MICROSAM_ID ? {
    ...MODEL_WORKFLOW_COVERAGE[MICROSAM_ID],
    macosArm64: "Tested in the Apple silicon source worker on one DAPI section. Packaged verification is pending.",
    testedUse: "We checked every mask pixel against an independent replay, measured the original intensities, then edited and reopened a portable study without the checkpoint.",
  } : MODEL_WORKFLOW_COVERAGE[entry.id];
  const routeDisabled = Boolean(workbenchRouteUnavailableReason);
  const local = entry.localAlternative && MODEL_LIBRARY_ENTRIES.find(other => other.id === entry.localAlternative);
  const unavailableReasonId = useId();
  const importReasonId = useId();

  return (
    <div
      className={example ? "model-zoo-detail" : "model-zoo-detail model-zoo-detail--text"}
      data-model-id={entry.id}
      data-execution-mode={entry.executionMode}
      data-variant={checkpoint}
    >
      <div className="model-zoo-detail__intro">
        <p className="model-zoo-detail__purpose">{entry.cardSummary}</p>
        {options && <label className="model-zoo-variant">Checkpoint
          <select aria-label={`${options.name} checkpoint`} value={checkpoint} onChange={event => options.select(event.currentTarget.value)}>
            {options.items.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>}
        {api && transfer && entry.filterGroup === "local" && !entry.catalogInstall && (
          <ZooSetup key={selectionId}
            api={api} control={transfer} entry={entry} id={selectionId}
            blocked={nucleiInstall?.state.phase === "installing" || nucleiInstall?.state.phase === "cancelling"} />
        )}
        {entry.catalogInstall && nucleiInstall?.supported && (
          <NucleiModelInstallControl
            surface="model-zoo"
            install={nucleiInstall}
          />
        )}

        <div className="model-zoo-detail__primary-action">
          {onSelectWorkbenchRoute && (
            <button
              type="button"
              className="model-library-action-btn model-library-action-btn--primary"
              disabled={routeDisabled}
              aria-describedby={routeDisabled ? unavailableReasonId : undefined}
              title={
                workbenchRouteUnavailableReason ??
                `Open ${entry.workbenchRoute.inspectorLocation}`
              }
              onClick={() =>
                onSelectWorkbenchRoute(entry.workbenchRoute.kind, microsamId ?? starId ?? spotId ?? entry.id)
              }
            >
              <Compass size={14} aria-hidden="true" />
              <span>{entry.workbenchRoute.actionLabel}</span>
            </button>
          )}
          {workbenchRouteUnavailableReason && (
            <p id={unavailableReasonId} className="model-zoo-detail__unavailable-note">
              {workbenchRouteUnavailableReason}
            </p>
          )}
        </div>

        {local && <button type="button" className="model-zoo-inline-link"
          onClick={() => onProfile(local.id)}>
          Explore {local.title} in Loci <ChevronRight size={14} aria-hidden="true" />
        </button>}

        <button
          type="button"
          className="model-zoo-inline-link model-zoo-detail__source"
          title={`Open the official model source on ${entry.primaryLink.hostLabel} in your browser`}
          onClick={() => onOpenLink(entry.primaryLink.id)}
        >
          <span>{entry.primaryLink.label}</span>
          <ExternalLink size={12} aria-hidden="true" />
        </button>

      </div>
      {example && (
        <div className="model-zoo-detail__media-col">
          <ModelZooComparison
            key={example.modelId}
            entry={entry}
            example={example}
            reducedMotion={isReducedMotion}
          />
        </div>
      )}

      <div className="model-zoo-detail__info-col">
        <dl className="model-zoo-workflow">
          <div>
            <dt>Input</dt>
            <dd>
              <strong>{entry.modalitySummary}</strong>
            </dd>
          </div>
          <div>
            <dt>Output</dt>
            <dd>{entry.outputSummary}</dd>
          </div>
        </dl>

        <ModelCapacity entry={entry} />
        <details className="model-library-details">
          <summary><span>Setup &amp; workflow</span><ChevronDown className="model-library-details__chevron" size={14} aria-hidden="true" /></summary>
          <div className="model-library-details__body"><p>{entry.lociPathway}</p>
          {entry.importRoute && onSelectWorkbenchRoute && <button type="button" className="model-library-action-btn"
            disabled={Boolean(importRouteUnavailableReason)} aria-describedby={importRouteUnavailableReason ? importReasonId : undefined}
            onClick={() => onSelectWorkbenchRoute(entry.importRoute!.kind, entry.id)}>{entry.importRoute.actionLabel}</button>}
          {importRouteUnavailableReason && <p id={importReasonId} className="model-zoo-detail__unavailable-note">{importRouteUnavailableReason}</p>}
          </div>
        </details>
        <details className="model-library-details">
          <summary>
            <span>Platform support and tested use</span>
            <ChevronDown className="model-library-details__chevron" size={14} aria-hidden="true" />
          </summary>
          <div className="model-library-details__body">
            <dl className="model-library-details__kv">
              <div><dt>Apple silicon Mac</dt><dd>{coverage.macosArm64}</dd></div>
              <div><dt>Windows x64</dt><dd>{coverage.windowsX64}</dd></div>
              <div><dt>Linux</dt><dd>{coverage.linux}</dd></div>
            </dl>
            <p>{coverage.testedUse}</p>
            {coverage.currentQualification && <p>{coverage.currentQualification}</p>}
          </div>
        </details>

        <details className="model-library-details">
          <summary>
            <span>Model, runtime &amp; limitations</span>
            <ChevronDown className="model-library-details__chevron" size={14} aria-hidden="true" />
          </summary>
          <div className="model-library-details__body">
            <p className="model-zoo-detail__summary">{entry.summary}</p>
            <dl className="model-library-details__kv">
              <div>
                <dt>Input requirements</dt>
                <dd>{entry.inputContract}</dd>
              </div>
              <div>
                <dt>Biological target</dt>
                <dd>{entry.target}</dd>
              </div>
              {variant && <div>
                <dt>Architecture</dt>
                <dd>{CELLPOSE_ZOO_FAMILY[variant].architecture}</dd>
              </div>}
              <div>
                <dt>Runtime</dt>
                <dd>{entry.artifact.runtimeRequirement}</dd>
              </div>
            </dl>
            <section className="model-library-details__section" aria-label="Task and verification">
              <h4>{entry.verificationBadge}</h4>
              <p>{entry.taskSummary}</p>
              <p>{entry.verificationDetail}</p>
            </section>
            <section className="model-library-details__section" aria-label="Known limitations">
              <h4>Known limitations</h4>
              <ul>
                {entry.limitations.map((limit) => (
                  <li key={limit}>{limit}</li>
                ))}
              </ul>
            </section>
          </div>
        </details>

        <details className="model-library-details model-zoo-provenance">
          <summary>
            <span>Rights, reference &amp; provenance</span>
            <ChevronDown
              className="model-library-details__chevron"
              size={14}
              aria-hidden="true"
            />
          </summary>
          <div className="model-library-details__body">
            <section className="model-library-details__section" aria-label="Official sources">
              <h4>Official sources</h4>
              <div className="model-zoo-detail__links">
                {entry.secondaryLinks.map((link) => (
                  <button
                    key={link.id}
                    type="button"
                    className="model-library-action-btn"
                    title={`Open official external reference (${link.hostLabel}) in your browser`}
                    onClick={() => onOpenLink(link.id)}
                  >
                    <span>{link.label}</span>
                    <span className="model-library-action-btn__host">
                      ({link.hostLabel})
                    </span>
                    <ArrowUpRight size={12} aria-hidden="true" />
                  </button>
                ))}
              </div>
            </section>

            <section
              className="model-library-details__section"
              aria-label="Reference"
            >
              <h4>Reference</h4>
              <p>
                {entry.citation.authors} ({entry.citation.year}).{" "}
                <strong>{entry.citation.title}</strong>. {entry.citation.venue}.{" "}
                <span>Status: {entry.citation.publicationStatus}.</span> DOI:{" "}
                <code>{entry.citation.doi}</code>
              </p>
              {entry.citation.secondaryNote && (
                <p>{entry.citation.secondaryNote}</p>
              )}
            </section>

            <section
              className="model-library-details__section"
              aria-label="Artifact and rights provenance"
            >
              <h4>Artifact &amp; rights record</h4>
              <dl className="model-library-details__kv">
                <div>
                  <dt>Artifact ID</dt>
                  <dd>
                    <code>{entry.artifact.artifactId}</code>
                  </dd>
                </div>
                <div>
                  <dt>File / package</dt>
                  <dd>
                    <code>{entry.artifact.fileName}</code>
                  </dd>
                </div>
                <div>
                  <dt>Version / revision</dt>
                  <dd>{entry.artifact.version}</dd>
                </div>
                <div>
                  <dt>SHA-256 digest</dt>
                  <dd>
                    {entry.artifact.sha256 ? (
                      <code>{entry.artifact.sha256}</code>
                    ) : (
                      "No SHA-256 recorded"
                    )}
                  </dd>
                </div>
                <div>
                  <dt>Digest provenance</dt>
                  <dd>{entry.artifact.digestBasisLabel}</dd>
                </div>
                {entry.artifact.sizeBytes !== null && (
                  <div>
                    <dt>Exact size</dt>
                    <dd>{entry.artifact.sizeBytes.toLocaleString()} bytes</dd>
                  </div>
                )}
                <div>
                  <dt>Weights &amp; commercial</dt>
                  <dd>
                    {entry.rights.weightsLicense}. Commercial use:{" "}
                    {entry.rights.commercialUse}
                  </dd>
                </div>
                <div>
                  <dt>Code licence</dt>
                  <dd>{entry.rights.codeLicense}</dd>
                </div>
                <div>
                  <dt>Redistribution</dt>
                  <dd>{entry.rights.redistribution}</dd>
                </div>
                <div>
                  <dt>Training lineage</dt>
                  <dd>{entry.rights.trainingDataLineage}</dd>
                </div>
              </dl>
              {entry.artifact.companionNote && (
                <p>{entry.artifact.companionNote}</p>
              )}
            </section>

            {example && (
              <section
                className="model-library-details__section"
                aria-label="Example image credit"
              >
                <h4>Example image credit</h4>
                <dl className="model-library-details__kv">
                  <div>
                    <dt>Example version</dt>
                    <dd>{example.credit.modelVersion.replaceAll(" · ", ", ")}</dd>
                  </div>
                  <div>
                    <dt>Attribution</dt>
                    <dd>{example.credit.attribution}</dd>
                  </div>
                  <div>
                    <dt>Image licence</dt>
                    <dd>
                      {typeof example.credit.extraMetadata.licenseUrl === "string" ? (
                        <CreditAddressValue
                          url={example.credit.extraMetadata.licenseUrl}
                          label={example.credit.imageLicense}
                          onOpenLink={onOpenLink}
                          caption={example.credit.imageLicense}
                        />
                      ) : example.credit.imageLicense}
                    </dd>
                  </div>
                  <ImageReuseTerms example={example} onOpenLink={onOpenLink} />
                  <div>
                    <dt>Prediction origin</dt>
                    <dd>
                      {example.credit.predictionOrigin ??
                        "None (specimen example)"}
                    </dd>
                  </div>
                  <div>
                    <dt>Image source</dt>
                    <dd>
                      <CreditAddressValue
                        url={example.credit.sourceUrl}
                        label="example image source"
                        onOpenLink={onOpenLink}
                      />
                    </dd>
                  </div>
                  <div>
                    <dt>Publication</dt>
                    <dd>
                      <CreditAddressValue
                        url={example.credit.publicationUrl}
                        label="example publication"
                        onOpenLink={onOpenLink}
                      />
                    </dd>
                  </div>
                </dl>
              </section>
            )}
          </div>
        </details>
      </div>
    </div>
  );
}

const FILTER_LABELS: ReadonlyArray<{
  readonly id: ModelLibraryFilterGroup;
  readonly label: string;
}> = [
  { id: "local", label: "Runs in Loci" },
  { id: "external", label: "Import results" },
];

export default function ModelLibraryDialog({
  api, transfer, onOpenInStudy, studyBlocked, onTrain,
  onClose,
  onOpenLink,
  onSelectWorkbenchRoute,
  workbenchRouteUnavailableReason = null,
  getWorkbenchRouteUnavailableReason,
  nucleiInstall = null,
  initialModelId,
  initialView = "catalog",
  reducedMotion,
  examples = BUNDLED_MODEL_ZOO_EXAMPLES,
}: ModelLibraryDialogProps): React.JSX.Element {
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [libraryBusy, setLibraryBusy] = useState(false);
  const libraryButton = useRef<HTMLButtonElement>(null);
  const fromLocal = useRef(false);
  const libraryRef = useRef({ open: false, busy: false });
  libraryRef.current = { open: libraryOpen, busy: libraryBusy };
  const statusId = useId();
  const initialFamily = initialModelId && familyId(initialModelId);
  const [spotVariant, setSpotVariant] = useState<SpotiflowVariant>(isSpotiflowVariant(initialModelId) ? initialModelId : SPOTIFLOW_DEFAULT_ID);
  const [starVariant, setStarVariant] = useState<StarDist2DId>(isStarDist2DId(initialModelId) ? initialModelId : STARDIST2D_DEFAULT_ID);
  const [microsamVariant, setMicrosamVariant] = useState<MicrosamId>(isMicrosamId(initialModelId) ? initialModelId : MICROSAM_ID);
  const [filter, setFilter] = useState<ModelLibraryFilterGroup>(() =>
    MODEL_LIBRARY_ENTRIES.find(entry => entry.id === initialFamily)?.filterGroup ?? "local");
  const [cellposeVariant, setCellposeVariant] = useState<CellposeZooVariant>(initialModelId === "cellpose-sam" ? "cellpose-sam" : "cellpose-sam-v2");
  const [taskFilter, setTaskFilter] = useState<ModelLibraryTaskFilter>("all");
  const [layout, setLayout] = useState<CatalogLayout>(savedLayout);
  const [fileOrder, setFileOrder] = useState<keyof typeof FILE_ORDERS>("catalog");
  const { Icon: OrderIcon, next: nextOrder, hint: orderHint } = FILE_ORDERS[fileOrder];
  const [query, setQuery] = useState("");
  const [selectedModelId, setSelectedModelId] = useState<ModelLibraryId | null>(
    initialView === "details" ? initialFamily ?? null : null,
  );
  const [linkError, setLinkError] = useState<string | null>(null);
  const [isReducedMotion, setIsReducedMotion] = useState(() =>
    detectReducedMotion(reducedMotion),
  );

  const dialogRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const galleryScrollRef = useRef(0);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const backButtonRef = useRef<HTMLButtonElement>(null);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const cardSelectRefs = useRef<
    Partial<Record<ModelLibraryId, HTMLButtonElement | null>>
  >({});
  const openedCardRef = useRef<ModelLibraryId | null>(null);
  const returningModelIdRef = useRef<ModelLibraryId | null>(null);
  const selectedModelIdRef = useRef<ModelLibraryId | null>(selectedModelId);
  selectedModelIdRef.current = selectedModelId;
  const queryRef = useRef(query);
  queryRef.current = query;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    setIsReducedMotion(detectReducedMotion(reducedMotion));
    if (typeof window === "undefined") return;
    const media = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const update = () => setIsReducedMotion(detectReducedMotion(reducedMotion));
    media?.addEventListener?.("change", update);
    const observer =
      typeof MutationObserver !== "undefined"
        ? new MutationObserver(update)
        : null;
    if (observer && typeof document !== "undefined") {
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-motion"],
      });
    }
    return () => {
      media?.removeEventListener?.("change", update);
      observer?.disconnect();
    };
  }, [reducedMotion]);

  useEffect(() => {
    const prior =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;

    if (initialFamily && cardSelectRefs.current[initialFamily]) {
      const target = cardSelectRefs.current[initialFamily]!;
      target.scrollIntoView?.({ block: "nearest" });
      target.focus();
    } else if (searchInputRef.current) {
      searchInputRef.current.focus();
    } else {
      closeButtonRef.current?.focus();
    }

    const onKeyDown = (event: KeyboardEvent) => {
      const shell = dialogRef.current;
      if (!shell || shell.closest("[hidden], [inert]")) return;

      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        if (libraryRef.current.open) {
          if (!libraryRef.current.busy) setLibraryOpen(false);
          return;
        }
        if (selectedModelIdRef.current !== null) {
          if (fromLocal.current) {
            fromLocal.current = false;
            setLibraryOpen(true);
          } else returningModelIdRef.current = selectedModelIdRef.current;
          setSelectedModelId(null);
          return;
        }
        if (
          document.activeElement === searchInputRef.current &&
          queryRef.current.length > 0
        ) {
          setQuery("");
          return;
        }
        onCloseRef.current();
        return;
      }

      if (event.key !== "Tab" || event.defaultPrevented) return;
      const focusable = [
        ...shell.querySelectorAll<HTMLElement>(
          "button:not(:disabled), input:not(:disabled), select:not(:disabled), a[href], summary, [tabindex]:not([tabindex='-1'])",
        ),
      ].filter(
        (item) =>
          item.tabIndex >= 0 &&
          !item.closest("[hidden], [inert]") &&
          (!item.closest("details:not([open])") ||
            Boolean(item.closest("summary"))),
      );
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      if (prior?.isConnected) prior.focus();
    };
  }, [initialFamily]);

  const detailOpen = selectedModelId !== null;
  useEffect(() => {
    const body = bodyRef.current;
    if (libraryOpen || detailOpen) {
      if (body) body.scrollTop = 0;
      backButtonRef.current?.focus();
      return;
    }
    const returningId = returningModelIdRef.current;
    if (returningId) {
      returningModelIdRef.current = null;
      const cards = cardSelectRefs.current;
      const cardBtn = cards[openedCardRef.current ?? returningId] ?? cards[tileLead(returningId)];
      openedCardRef.current = null;
      if (cardBtn) {
        if (body) body.scrollTop = galleryScrollRef.current;
        cardBtn.focus();
      } else {
        searchInputRef.current?.focus();
      }
    }
  }, [detailOpen, libraryOpen]);

  const previousLibrary = useRef(false);
  useEffect(() => {
    if (previousLibrary.current && !libraryOpen && !fromLocal.current) {
      if (bodyRef.current) bodyRef.current.scrollTop = galleryScrollRef.current;
      libraryButton.current?.focus();
    }
    previousLibrary.current = libraryOpen;
  }, [libraryOpen]);

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [filter, query, taskFilter, layout]);

  const changeLayout = (next: CatalogLayout) => {
    setLayout(next);
    try { localStorage.setItem(LAYOUT_KEY, next); } catch { /* Optional display preference. */ }
  };

  // The family title mentions both modalities. Only a specific search should change the checkpoint.
  const normalizedQuery = normalizeModelZooQuery(query);
  const microsamCardId = normalizedQuery === normalizeModelZooQuery(MICROSAM_FAMILY_TITLE)
    ? microsamVariant : microsamQueryChoice(normalizedQuery) ?? microsamVariant;

  const handleSelectModel = (id: ModelLibraryId) => {
    openedCardRef.current = id;
    galleryScrollRef.current = bodyRef.current?.scrollTop ?? 0;
    if (id === "cellpose-sam-v2" && /(?:\boriginal\b|^cpsam$|^cellpose-sam$)/iu.test(normalizedQuery)) setCellposeVariant("cellpose-sam");
    else if (id === "cellpose-sam-v2" && /v2/iu.test(normalizedQuery)) setCellposeVariant("cellpose-sam-v2");
    if (id === SPOTIFLOW_DEFAULT_ID) {
      if (/smfish|mdn1|sut509/iu.test(normalizedQuery)) setSpotVariant("spotiflow-smfish-3d");
      else if (/3d|stack/iu.test(normalizedQuery)) setSpotVariant("spotiflow-synth-3d");
      else if (/hybiss|in situ/iu.test(normalizedQuery)) setSpotVariant("spotiflow-hybiss");
      else if (/synth/iu.test(normalizedQuery)) setSpotVariant("spotiflow-synth-complex");
      else if (/general/iu.test(normalizedQuery)) setSpotVariant("spotiflow-general");
      else if (/live|telomere|terra/iu.test(normalizedQuery)) setSpotVariant(SPOTIFLOW_DEFAULT_ID);
    }
    if (id === STARDIST2D_DEFAULT_ID) {
      if (/dsb|bowl|2018|paper/iu.test(normalizedQuery)) setStarVariant(STAR_PAPER_ID);
      else if (/versatile/iu.test(normalizedQuery)) setStarVariant(STARDIST2D_DEFAULT_ID);
    }
    if (id === MICROSAM_ID) setMicrosamVariant(microsamCardId);
    setSelectedModelId(id);
  };

  const handleOpenLink = (linkId: ModelLibraryLinkId) => {
    setLinkError(null);
    try {
      const validatedId = requireModelLibraryLinkId(linkId);
      const dispatcher =
        onOpenLink ?? window.lociResearch?.openModelLibraryLink;
      if (!dispatcher) {
        setLinkError(
          "External link opening is unavailable in this environment.",
        );
        return;
      }
      void Promise.resolve(dispatcher(validatedId)).catch((error) => {
        setLinkError(
          error instanceof Error
            ? error.message
            : "Could not open the official model source.",
        );
      });
    } catch (error) {
      setLinkError(
        error instanceof Error
          ? error.message
          : "Choose a registered official model-library source.",
      );
    }
  };

  const onRadioKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (
      ![
        "ArrowRight",
        "ArrowDown",
        "ArrowLeft",
        "ArrowUp",
        "Home",
        "End",
      ].includes(event.key)
    ) {
      return;
    }
    const buttons = [
      ...event.currentTarget.querySelectorAll<HTMLButtonElement>(
        "[role='radio']",
      ),
    ];
    if (!buttons.length) return;
    const current = buttons.indexOf(
      document.activeElement as HTMLButtonElement,
    );
    const backwards = event.key === "ArrowLeft" || event.key === "ArrowUp";
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? buttons.length - 1
          : current === -1
            ? 0
            : (current + (backwards ? buttons.length - 1 : 1)) % buttons.length;
    event.preventDefault();
    buttons[next].focus();
    buttons[next].click();
  };

  const grouped = layout === "grid" && !query.trim();
  const catalog = grouped ? TILE_ENTRIES : MODEL_LIBRARY_ENTRIES;
  const counts = useMemo(
    () => countModelZooEntries(catalog, query, examples, taskFilter),
    [catalog, query, examples, taskFilter],
  );

  const visibleEntries = useMemo(() => {
    const matches = filterModelZooEntries(catalog, filter, query, examples, taskFilter);
    if (layout !== "list" || fileOrder === "catalog") return matches;
    return matches.toSorted((left, right) => {
      const a = modelAssetBytes(left), b = modelAssetBytes(right);
      if (a === null || b === null) return Number(a === null) - Number(b === null);
      return fileOrder === "smallest" ? a - b : b - a;
    });
  }, [catalog, filter, query, examples, taskFilter, fileOrder, layout]);

  const familyEntry = MODEL_LIBRARY_ENTRIES.find(entry => entry.id === selectedModelId);
  const selectedEntry = familyEntry?.id === "cellpose-sam-v2" ? cellposeZooEntry(familyEntry, cellposeVariant)
    : familyEntry?.id === MICROSAM_ID ? microsamZooEntry(familyEntry, microsamVariant)
    : familyEntry?.id === SPOTIFLOW_DEFAULT_ID ? spotiflowZooEntry(familyEntry, spotVariant)
    : familyEntry?.id === STARDIST2D_DEFAULT_ID ? starDistZooEntry(familyEntry, starVariant) : familyEntry;
  const exampleId = selectedEntry?.id === "cellpose-sam-v2" ? cellposeVariant
    : selectedEntry?.id === MICROSAM_ID ? microsamVariant
    : selectedEntry?.id === STARDIST2D_DEFAULT_ID ? starVariant
    : selectedEntry?.id === SPOTIFLOW_DEFAULT_ID ? spotVariant : selectedEntry?.id;

  const trimmedQuery = query.trim();
  const matchingImports = filter === "local" && counts.external > 0 && (trimmedQuery.length > 0 || taskFilter !== "all");
  const localSuggestion = !visibleEntries.length && matchingImports && counts.external === 1
    ? filterModelZooEntries(MODEL_LIBRARY_ENTRIES, "external", query, examples, taskFilter)[0]?.localAlternative
    : null;
  const suggestedEntry = localSuggestion && MODEL_LIBRARY_ENTRIES.find(e => e.id === localSuggestion);
  const routeUnavailableReason = selectedEntry && getWorkbenchRouteUnavailableReason
    ? getWorkbenchRouteUnavailableReason(selectedEntry.workbenchRoute.kind, isSpotiflow3D(exampleId) ? exampleId : selectedEntry.id)
    : workbenchRouteUnavailableReason;
  const isFiltered = Boolean(trimmedQuery) || taskFilter !== "all";
  const cardExample = (entry: Readonly<ModelLibraryEntry>) =>
    examples[entry.id === MICROSAM_ID ? microsamCardId : entry.id];
  const illustratedEntries = visibleEntries.filter(cardExample);
  const textEntries = visibleEntries.filter((entry) => !cardExample(entry));

  const onListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.defaultPrevented) return;
    const index = visibleEntries.findIndex(entry => cardSelectRefs.current[entry.id] === event.target);
    if (index < 0) return;
    const last = visibleEntries.length - 1;
    let next: number;
    switch (event.key) {
      case "ArrowDown": next = Math.min(index + 1, last); break;
      case "ArrowUp": next = Math.max(index - 1, 0); break;
      case "Home": next = 0; break;
      case "End": next = last; break;
      default: return;
    }
    event.preventDefault();
    const button = cardSelectRefs.current[visibleEntries[next].id];
    button?.focus({ preventScroll: true });
    button?.closest("article")?.scrollIntoView?.({ block: "nearest" });
  };

  // The µSAM card covers both modalities. Its default profile names the LM Base checkpoint.
  const renderCard = (entry: Readonly<ModelLibraryEntry>) => (
    <ModelZooCard
      key={entry.id}
      entry={entry.id === MICROSAM_ID ? { ...entry, title: MICROSAM_FAMILY_TITLE } : entry}
      list={layout === "list"}
      grouped={grouped}
      reducedMotion={isReducedMotion}
      example={cardExample(entry) ?? null}
      onSelect={handleSelectModel}
      selectButtonRef={(node) => {
        cardSelectRefs.current[entry.id] = node;
      }}
    />
  );

  const countNoun = filter === "external" ? "import profile" : "runnable model";
  const countText = `${visibleEntries.length} ${countNoun}${visibleEntries.length === 1 ? "" : "s"}`;
  const statusText =
    visibleEntries.length === 0
      ? trimmedQuery
        ? `No models match “${trimmedQuery}” with the current filters.`
        : "No models match the current filters."
      : isFiltered
        ? `Showing ${countText}.`
        : `${countText}.`;

  return (
    <div
      className="modal-backdrop model-library-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !libraryBusy) onClose();
      }}
    >
      <section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Model Zoo"
        className="model-library-dialog"
        data-reduced-motion={isReducedMotion ? "true" : "false"}
        data-view={selectedEntry || libraryOpen ? "detail" : layout}
      >
        <header className="model-library-header">
          {selectedEntry || libraryOpen ? (
            <div className="model-zoo-header__detail-nav">
              <button
                ref={backButtonRef}
                type="button"
                className="model-zoo-back-btn"
                disabled={libraryBusy}
                onClick={() => {
                  if (!selectedEntry) { setLibraryOpen(false); return; }
                  if (fromLocal.current) {
                    fromLocal.current = false;
                    setLibraryOpen(true);
                  } else returningModelIdRef.current = selectedEntry.id;
                  setSelectedModelId(null);
                }}
              >
                <ArrowLeft size={14} aria-hidden="true" />
                <span>{fromLocal.current ? "On this computer" : "Model Zoo"}</span>
              </button>
              <span className="model-zoo-header__sep" aria-hidden="true">
                /
              </span>
              <h2 className="model-zoo-header__detail-title">
                {selectedEntry?.title ?? "On this computer"}
              </h2>
            </div>
          ) : (
            <div className="model-zoo-header__brand">
              <h2>
                <Boxes size={18} strokeWidth={1.65} aria-hidden="true" />
                Model Zoo
              </h2>

            </div>
          )}

          {!selectedEntry && !libraryOpen && (
            <div className="model-library-header__controls">
              <div className="model-zoo-search">
                <Search
                  className="model-zoo-search__icon"
                  size={13}
                  aria-hidden="true"
                />
                <input
                  ref={searchInputRef}
                  type="search"
                  className="model-zoo-search__input"
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  placeholder="Search models…"
                  aria-label="Search Model Zoo"
                  aria-describedby={statusId}
                />
                {query.length > 0 && (
                  <button
                    type="button"
                    className="model-zoo-search__clear"
                    aria-label="Clear search"
                    onClick={() => {
                      setQuery("");
                      searchInputRef.current?.focus();
                    }}
                  >
                    <X size={12} aria-hidden="true" />
                  </button>
                )}
              </div>

              <select
                className="model-zoo-task-filter"
                aria-label="Filter models by task"
                value={taskFilter}
                onChange={(event) => setTaskFilter(event.target.value as ModelLibraryTaskFilter)}
              >
                <option value="all">All tasks</option>
                {Object.entries(MODEL_LIBRARY_TASK_LABELS).map(([id, label]) => (
                  <option key={id} value={id}>{label}</option>
                ))}
              </select>

              <div
                className="model-library-filters"
                role="radiogroup"
                aria-label="Filter models by execution route"
                onKeyDown={onRadioKeyDown}
              >
                {FILTER_LABELS.map((option) => {
                  const checked = filter === option.id;
                  const count = counts[option.id];
                  return (
                    <button
                      key={option.id}
                      type="button"
                      role="radio"
                      className="model-library-filter-btn"
                      aria-checked={checked}
                      tabIndex={checked ? 0 : -1}
                      onClick={() => setFilter(option.id)}
                    >
                      <span>{option.label}</span>{" "}
                      <span className="model-library-filter-btn__count">
                        ({count})
                      </span>
                    </button>
                  );
                })}
              </div>
              <div
                className="model-library-filters model-zoo-layout"
                role="radiogroup"
                aria-label="Catalog layout"
                onKeyDown={onRadioKeyDown}
              >
                {LAYOUTS.map(({ id, label, Icon }) => (
                  <button key={id} type="button" role="radio" className="model-library-filter-btn"
                    aria-label={label} title={label} aria-checked={layout === id}
                    tabIndex={layout === id ? 0 : -1} onClick={() => changeLayout(id)}>
                    <Icon size={16} aria-hidden="true" />
                  </button>
                ))}
              </div>
            </div>
          )}

          <button
            ref={closeButtonRef}
            type="button"
            className="button button-quiet icon-button model-library-close-btn"
            aria-label="Close Model Zoo"
            title="Close Model Zoo (Esc)"
            disabled={libraryBusy}
            onClick={onClose}
          >
            <X size={17} aria-hidden="true" />
          </button>
        </header>

        <div
          ref={bodyRef}
          className="model-library-body"
          role="region"
          aria-label={
            libraryOpen ? "On this computer" : selectedEntry ? `${selectedEntry.title} details` : "Model Zoo catalog"
          }
          tabIndex={0}
        >
          {linkError && (
            <div className="model-library-error" role="alert">
              <span>{linkError}</span>
              <button
                type="button"
                className="button button-quiet"
                onClick={() => setLinkError(null)}
              >
                Dismiss
              </button>
            </div>
          )}

          {transfer?.transfer && <TransferStatus control={transfer} />}
          {libraryOpen && window.lociSetup ? (
            <div className="zoo-local">
              <LocalModelStorage api={window.lociSetup} disabled={libraryBusy} installing={transfer?.busy} onInspect={id => {
                fromLocal.current = true;
                if (isMicrosamId(id)) setMicrosamVariant(id);
                if (isStarDist2DId(id)) setStarVariant(id);
                if (id === "cellpose-sam" || id === "cellpose-sam-v2") setCellposeVariant(id);
                if (isSpotiflowVariant(id)) setSpotVariant(id);
                setSelectedModelId(familyId(id));
                setLibraryOpen(false);
              }} />
              <SetupModelLibrary api={window.lociSetup} inStudy={!!onOpenInStudy}
                disabled={!!studyBlocked} onBusyChange={setLibraryBusy} onOpenInStudy={onOpenInStudy} />
            </div>
          ) : selectedEntry ? (
            <ModelZooDetail
              api={api} transfer={transfer}
              entry={selectedEntry}
              variant={selectedEntry.id === "cellpose-sam-v2" ? cellposeVariant : undefined}
              onVariant={setCellposeVariant}
              onProfile={id => {
                if (selectedEntry.filterGroup === "external") {
                  if (bodyRef.current) bodyRef.current.scrollTop = 0;
                  backButtonRef.current?.focus();
                }
                setLinkError(null);
                setSelectedModelId(id);
              }}
              microsamId={selectedEntry.id === MICROSAM_ID ? microsamVariant : undefined}
              onMicrosam={setMicrosamVariant}
              starId={selectedEntry.id === STARDIST2D_DEFAULT_ID ? starVariant : undefined}
              onStar={setStarVariant}
              spotId={selectedEntry.id === SPOTIFLOW_DEFAULT_ID ? spotVariant : undefined}
              onSpot={setSpotVariant}
              example={exampleId ? examples[exampleId] ?? null : null}
              isReducedMotion={isReducedMotion}
              onOpenLink={handleOpenLink}
              onSelectWorkbenchRoute={onSelectWorkbenchRoute}
              workbenchRouteUnavailableReason={routeUnavailableReason}
              importRouteUnavailableReason={selectedEntry.importRoute && getWorkbenchRouteUnavailableReason
                ? getWorkbenchRouteUnavailableReason(selectedEntry.importRoute.kind, selectedEntry.id) : undefined}
              nucleiInstall={nucleiInstall}
            />
          ) : (
            <>
              {(window.lociSetup || onTrain) && <div className="zoo-catalog-tools">
                {window.lociSetup && <button ref={libraryButton} type="button" className="model-zoo-back-btn"
                  onClick={() => { galleryScrollRef.current = bodyRef.current?.scrollTop ?? 0; setLibraryOpen(true); }}>
                  On this computer <ChevronRight size={13} aria-hidden />
                </button>}
                {onTrain && <button type="button" className="model-zoo-back-btn" onClick={onTrain}
                  title="Train, adapt and use private cell models in this study">My cell models…</button>}
              </div>}
              <p
                id={statusId}
                className={
                  isFiltered && visibleEntries.length > 0
                    ? "model-zoo-status"
                    : "model-zoo-status model-zoo-status--sr-only"
                }
                role="status"
                aria-live="polite"
              >
                {statusText}
              </p>

              {visibleEntries.length > 0 && matchingImports && <button type="button" className="model-zoo-inline-link" onClick={() => setFilter("external")}>
                View matching import profiles ({counts.external})
              </button>}
              {visibleEntries.length === 0 ? (
                <div className="model-zoo-empty">
                  <p aria-hidden="true">{statusText}</p>
                  {suggestedEntry && <button type="button" className="model-library-action-btn"
                    onClick={() => handleSelectModel(suggestedEntry.id)}>
                    Explore {suggestedEntry.title} in Loci
                  </button>}
                  {matchingImports && <button type="button" className="model-library-action-btn" onClick={() => setFilter("external")}>
                    View matching import profiles ({counts.external})
                  </button>}
                  <button
                    type="button"
                    className="model-library-action-btn model-zoo-empty__reset"
                    onClick={() => {
                      setQuery("");
                      setFilter("local");
                      setTaskFilter("all");
                      searchInputRef.current?.focus();
                    }}
                  >
                    Reset search &amp; filter
                  </button>
                </div>
              ) : layout === "list" ? (
                <div className="model-zoo-list" onKeyDown={onListKeyDown}>
                  <div className="model-zoo-list__head">
                    <span>Model and task</span>
                    <span>Input</span>
                    <button type="button" className="model-zoo-list__sort" aria-label={`File size. ${orderHint}`}
                      title={orderHint} onClick={() => setFileOrder(nextOrder)}>
                      File size <OrderIcon aria-hidden="true" size={14} />
                    </button>
                  </div>
                  {visibleEntries.map(renderCard)}
                </div>
              ) : (
                <>
                  {illustratedEntries.length > 0 && (
                    <div className={filter === "external" ? "model-library-import-list" : "model-library-grid"}>
                      {illustratedEntries.map(renderCard)}
                    </div>
                  )}
                  {textEntries.length > 0 && (
                    <section className="model-library-secondary-grid" aria-label="Models without bundled examples">
                      <p className="model-library-secondary-grid__label">Models without bundled examples</p>
                      <div className="model-library-grid model-library-grid--text">
                        {textEntries.map(renderCard)}
                      </div>
                    </section>
                  )}
                </>
              )}

              {filter === "local" && <details className="model-library-baselines">
                <summary>
                  <span>
                    Deterministic offline baselines
                  </span>
                  <ChevronDown
                    className="model-library-details__chevron"
                    size={14}
                    aria-hidden="true"
                  />
                </summary>
                <div className="model-library-baselines__grid">
                  {MODEL_LIBRARY_NATIVE_BASELINES.map((baseline) => (
                    <div
                      key={baseline.id}
                      className="model-library-baseline-item"
                      data-baseline-id={baseline.id}
                    >
                      <div className="model-library-baseline-item__top">
                        <strong>{baseline.name}</strong>
                        <span className="model-library-badge model-library-badge--execution-local">
                          {baseline.license}
                        </span>
                      </div>
                      <p>{baseline.summary}</p>
                      <small>
                        {baseline.verificationBadge}, {baseline.inspectorLocation}
                      </small>
                    </div>
                  ))}
                </div>
              </details>}
            </>
          )}
        </div>
      </section>
    </div>
  );
}
