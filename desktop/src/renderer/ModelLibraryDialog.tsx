import { isMicrosamId, MICROSAM_ID, type MicrosamId } from "../shared/microsam";
import { MICROSAM_OPTIONS, microsamZooEntry } from "../shared/microsam-zoo-family";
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
import ModelCapacity from "./model-zoo/ModelCapacity";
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
} from "./model-zoo/search";
import {
  NucleiModelInstallControl,
  type NucleiModelInstallController,
} from "./NucleiModelInstallControl";
import "./ModelLibraryDialog.css";

export interface ModelLibraryDialogProps {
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
    modelId: ModelLibraryId,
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
function artifactSize(entry: Readonly<ModelLibraryEntry>): string {
  const format = (bytes: number) => bytes >= 1024 ** 3
    ? `${(bytes / 1024 ** 3).toFixed(2)} GiB`
    : `${(bytes / 1024 ** 2).toFixed(1)} MiB`;
  if (entry.id === "cellpose-sam-v2") {
    const sizes = new Set(Object.values(CELLPOSE_ZOO_FAMILY).map(item => format(item.bytes)));
    return sizes.size === 1 ? `${[...sizes][0]} each` : [...sizes].join(" / ");
  }
  const bytes = modelAssetBytes(entry);
  return bytes === null ? "Unspecified" : format(bytes);
}

function ModelZooCard({
  entry,
  example,
  list,
  onSelect,
  selectButtonRef,
}: {
  entry: Readonly<ModelLibraryEntry>;
  example: Readonly<ModelZooResolvedExample> | null;
  list: boolean;
  onSelect: (modelId: ModelLibraryId) => void;
  selectButtonRef?: React.Ref<HTMLButtonElement>;
}): React.JSX.Element {
  const titleId = useId();
  const [originalSelected, setOriginalSelected] = useState(false);
  const showingOriginal = !list && originalSelected;
  const [thumbFallback, setThumbFallback] = useState(false);
  const [mediaError, setMediaError] = useState(false);

  useEffect(() => {
    setOriginalSelected(false);
    setThumbFallback(false);
    setMediaError(false);
  }, [entry.id, example?.thumbnailUrl, example?.originalUrl, example?.overlayUrl]);

  const isPaired = example?.kind === "prediction";
  const resultLabel = exampleResultLabel(entry.taskCategory, entry.id);

  const activeImageSrc = example
    ? isPaired && showingOriginal
      ? example.originalUrl
      : thumbFallback
        ? isPaired
          ? example.overlayUrl
          : example.originalUrl
        : example.thumbnailUrl
    : null;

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
    >
      {example && (
        <div className="model-zoo-card__media">
          {activeImageSrc && !mediaError ? (
            <img
              src={activeImageSrc}
              alt={activeImageAlt}
              decoding="async"
              draggable={false}
              className="model-zoo-card__img"
              data-layer={previewLayerAttr}
              onError={() => {
                if (!showingOriginal && !thumbFallback) {
                  setThumbFallback(true);
                } else {
                  setMediaError(true);
                }
              }}
            />
          ) : (
            <p className="model-zoo-card__media-empty">
              {list ? "No preview" : "Example image could not be decoded"}
            </p>
          )}

          {!list && isPaired && entry.filterGroup === "local" && !mediaError && (
            <button
              type="button"
              className="model-zoo-card__layer-toggle"
              aria-pressed={showingOriginal}
              aria-label={`Show original input for ${entry.title}`}
              onClick={() => setOriginalSelected((current) => !current)}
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
            aria-describedby={list ? `${titleId}-task ${titleId}-input ${titleId}-size` : undefined}
            onClick={() => onSelect(entry.id)}
          >
            <span>{entry.id === "cellpose-sam-v2" ? "Cellpose-SAM" : entry.title}</span>
            {!list && <ChevronRight size={16} aria-hidden="true" />}
          </button>
        </h3>

        <div id={`${titleId}-task`} className="model-zoo-card__meta">
          <span className="model-zoo-card__task">{entry.taskLabel}{entry.id === "cellpose-sam-v2" && `, ${Object.keys(CELLPOSE_ZOO_FAMILY).length} checkpoints`}</span>
        </div>

        {!list && <p className="model-zoo-card__summary">{entry.cardSummary}</p>}
        {example?.kind === "input-only" && !mediaError && <p className="model-zoo-card__specimen">Specimen image only</p>}
      </div>
      {list && <>
        <span className="model-zoo-list__input" id={`${titleId}-input`}>{entry.modalitySummary}</span>
        <span className="model-zoo-list__size" id={`${titleId}-size`}>
          <span className="model-zoo-status--sr-only">File size </span>{artifactSize(entry)}
        </span>
        <ChevronRight className="model-zoo-list__arrow" size={16} aria-hidden="true" />
      </>}
    </article>
  );
}

function ModelZooDetail({
  entry,
  example,
  isReducedMotion,
  variant, onVariant, microsamId, onMicrosam,
  onOpenLink,
  onSelectWorkbenchRoute,
  workbenchRouteUnavailableReason,
  importRouteUnavailableReason,
  nucleiInstall,
}: {
  entry: Readonly<ModelLibraryEntry>;
  example: Readonly<ModelZooResolvedExample> | null;
  isReducedMotion: boolean;
  variant?: CellposeZooVariant;
  microsamId?: MicrosamId;
  onMicrosam: (id: MicrosamId) => void;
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
  const coverage = variant === "cellpose-sam" ? {
    macosArm64: "The original checkpoint has a dedicated native CPU workflow.",
    windowsX64: "A packaged Windows run with this checkpoint is unverified.",
    linux: "Requires the pinned local runtime. A packaged Linux run is unverified.",
    testedUse: "The audited uint8 field checks similarity to the publisher’s website output. Its masks provide a technical reference.",
  } : microsamId && microsamId !== MICROSAM_ID ? {
    ...MODEL_WORKFLOW_COVERAGE[MICROSAM_ID],
    macosArm64: "Tested in the Apple silicon source worker on one DAPI section. Packaged verification is pending.",
    testedUse: "We checked every mask pixel against an independent replay, measured the original intensities, then edited and reopened a portable study without the checkpoint.",
  } : MODEL_WORKFLOW_COVERAGE[entry.id];
  const routeDisabled = Boolean(workbenchRouteUnavailableReason);
  const unavailableReasonId = useId();
  const importReasonId = useId();

  return (
    <div
      className={example ? "model-zoo-detail" : "model-zoo-detail model-zoo-detail--text"}
      data-model-id={entry.id}
      data-execution-mode={entry.executionMode}
      data-variant={microsamId ?? variant}
    >
      <div className="model-zoo-detail__intro">
        <p className="model-zoo-detail__purpose">{entry.cardSummary}</p>
        {microsamId && <label className="model-zoo-variant">Checkpoint
          <select aria-label="µSAM checkpoint" value={microsamId} onChange={event => {
            const id = event.currentTarget.value;
            if (isMicrosamId(id)) onMicrosam(id);
          }}>
            {MICROSAM_OPTIONS.map(item => <option key={item.id} value={item.id}>{item.label} ({item.name}) {item.size}</option>)}
          </select>
        </label>}
        {variant && <label className="model-zoo-variant">Checkpoint
          <select aria-label="Cellpose checkpoint" value={variant} onChange={event => {
            const id = event.currentTarget.value;
            if (id === "cellpose-sam" || id === "cellpose-sam-v2") onVariant(id);
          }}>
            {Object.entries(CELLPOSE_ZOO_FAMILY).map(([id, item]) => <option key={id} value={id}>{item.option}</option>)}
          </select>
        </label>}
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
                onSelectWorkbenchRoute(entry.workbenchRoute.kind, microsamId ?? entry.id)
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
  onTrain,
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
  const statusId = useId();
  const initialFamily = initialModelId === "cellpose-sam" ? "cellpose-sam-v2"
    : isMicrosamId(initialModelId) ? MICROSAM_ID : initialModelId;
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
        if (selectedModelIdRef.current !== null) {
          returningModelIdRef.current = selectedModelIdRef.current;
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

  useEffect(() => {
    const body = bodyRef.current;
    if (selectedModelId !== null) {
      if (body) body.scrollTop = 0;
      backButtonRef.current?.focus();
      return;
    }
    const returningId = returningModelIdRef.current;
    if (returningId) {
      returningModelIdRef.current = null;
      const cardBtn = cardSelectRefs.current[returningId];
      if (cardBtn) {
        if (body) body.scrollTop = galleryScrollRef.current;
        cardBtn.focus();
      } else {
        searchInputRef.current?.focus();
      }
    }
  }, [selectedModelId]);

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [filter, query, taskFilter, layout]);

  const changeLayout = (next: CatalogLayout) => {
    setLayout(next);
    try { localStorage.setItem(LAYOUT_KEY, next); } catch { /* Optional display preference. */ }
  };

  const handleSelectModel = (id: ModelLibraryId) => {
    galleryScrollRef.current = bodyRef.current?.scrollTop ?? 0;
    if (id === "cellpose-sam-v2" && /(?:\boriginal\b|^cpsam$|^cellpose-sam$)/iu.test(query.trim())) setCellposeVariant("cellpose-sam");
    else if (id === "cellpose-sam-v2" && /v2/iu.test(query)) setCellposeVariant("cellpose-sam-v2");
    if (id === MICROSAM_ID) {
      const q = query.toLowerCase().replaceAll("_", "-");
      const exact = MICROSAM_OPTIONS.filter(item =>
        q.includes(item.name.toLowerCase()) || q.includes(item.artifact) || q.split(/\s+/u).includes(item.label.toLowerCase()));
      if (exact.length === 1) setMicrosamVariant(exact[0].id);
    }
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

  const counts = useMemo(
    () => countModelZooEntries(MODEL_LIBRARY_ENTRIES, query, examples, taskFilter),
    [query, examples, taskFilter],
  );

  const visibleEntries = useMemo(() => {
    const matches = filterModelZooEntries(MODEL_LIBRARY_ENTRIES, filter, query, examples, taskFilter);
    if (layout !== "list" || fileOrder === "catalog") return matches;
    return matches.toSorted((left, right) => {
      const a = modelAssetBytes(left), b = modelAssetBytes(right);
      if (a === null || b === null) return Number(a === null) - Number(b === null);
      return fileOrder === "smallest" ? a - b : b - a;
    });
  }, [filter, query, examples, taskFilter, fileOrder, layout]);

  const familyEntry = MODEL_LIBRARY_ENTRIES.find(entry => entry.id === selectedModelId);
  const selectedEntry = familyEntry?.id === "cellpose-sam-v2" ? cellposeZooEntry(familyEntry, cellposeVariant)
    : familyEntry?.id === MICROSAM_ID ? microsamZooEntry(familyEntry, microsamVariant) : familyEntry;

  const trimmedQuery = query.trim();
  const matchingImports = filter === "local" && counts.external > 0 && (trimmedQuery.length > 0 || taskFilter !== "all");
  const routeUnavailableReason = selectedEntry && getWorkbenchRouteUnavailableReason
    ? getWorkbenchRouteUnavailableReason(selectedEntry.workbenchRoute.kind, selectedEntry.id)
    : workbenchRouteUnavailableReason;
  const isFiltered = Boolean(trimmedQuery) || taskFilter !== "all";
  const illustratedEntries = visibleEntries.filter((entry) => examples[entry.id]);
  const textEntries = visibleEntries.filter((entry) => !examples[entry.id]);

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

  const renderCard = (entry: Readonly<ModelLibraryEntry>) => (
    <ModelZooCard
      key={entry.id}
      entry={entry}
      list={layout === "list"}
      example={examples[entry.id] ?? null}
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
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label="Model Zoo"
        className="model-library-dialog"
        data-reduced-motion={isReducedMotion ? "true" : "false"}
        data-view={selectedEntry ? "detail" : layout}
      >
        <header className="model-library-header">
          {selectedEntry ? (
            <div className="model-zoo-header__detail-nav">
              <button
                ref={backButtonRef}
                type="button"
                className="model-zoo-back-btn"
                onClick={() => {
                  returningModelIdRef.current = selectedEntry.id;
                  setSelectedModelId(null);
                }}
              >
                <ArrowLeft size={14} aria-hidden="true" />
                <span>Model Zoo</span>
              </button>
              <span className="model-zoo-header__sep" aria-hidden="true">
                /
              </span>
              <h2 className="model-zoo-header__detail-title">
                {selectedEntry.title}
              </h2>
            </div>
          ) : (
            <div className="model-zoo-header__brand">
              <h2>
                <Boxes size={18} strokeWidth={1.65} aria-hidden="true" />
                Model Zoo
              </h2>
              {onTrain && <button type="button" className="model-zoo-back-btn" onClick={onTrain}
                title="Train, adapt and use private cell models in this study">My cell models…</button>}
            </div>
          )}

          {!selectedEntry && (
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
            selectedEntry ? `${selectedEntry.title} details` : "Model Zoo catalog"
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

          {selectedEntry ? (
            <ModelZooDetail
              entry={selectedEntry}
              variant={selectedEntry.id === "cellpose-sam-v2" ? cellposeVariant : undefined}
              onVariant={setCellposeVariant}
              microsamId={selectedEntry.id === MICROSAM_ID ? microsamVariant : undefined}
              onMicrosam={setMicrosamVariant}
              example={examples[selectedEntry.id === "cellpose-sam-v2" ? cellposeVariant : selectedEntry.id === MICROSAM_ID ? microsamVariant : selectedEntry.id] ?? null}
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
