import { Slider } from "../Slider";
import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import type { ModelLibraryEntry } from "../../shared/model-library";
import { exampleResultLabel, matchingPredictions, type ModelZooResolvedExample } from "./examples";

export type ComparisonViewMode = "compare" | "overlay" | "original";

interface ImageDimensions {
  width: number;
  height: number;
}

export interface ModelZooComparisonProps {
  entry: Readonly<ModelLibraryEntry>;
  example: Readonly<ModelZooResolvedExample>;
  reducedMotion: boolean;
}

const VIEW_MODES: ReadonlyArray<{
  readonly id: ComparisonViewMode;
  readonly label: string;
}> = [
  { id: "compare", label: "Compare" },
  { id: "overlay", label: "Overlay" },
  { id: "original", label: "Original" },
];

function clampSplit(value: number): number {
  if (!Number.isFinite(value)) return 50;
  return Math.max(0, Math.min(100, Math.round(value)));
}

// Overlay is on the right. A centred divider can hide an entire prompted object.
function openingSplit({ credit }: ModelZooResolvedExample): number {
  const { prompt, cropAndIntensity } = credit.extraMetadata;
  if (!prompt || typeof prompt !== "object" || !("boxXYXYInclusive" in prompt) ||
      !cropAndIntensity || typeof cropAndIntensity !== "object" || !("nativeCropWidth" in cropAndIntensity)) return 50;
  const box = prompt.boxXYXYInclusive, width = cropAndIntensity.nativeCropWidth;
  if (typeof width !== "number" || !Number.isSafeInteger(width) || width < 1 ||
      !Array.isArray(box) || box.length !== 4 || !box.every(Number.isSafeInteger) ||
      box[0] < 0 || box[0] > box[2] || box[2] >= width) return 50;
  return Math.min(50, clampSplit(100 * box[0] / width - 5));
}

export default function ModelZooComparison({
  entry,
  example,
  reducedMotion,
}: ModelZooComparisonProps): React.JSX.Element {
  const sliderId = useId();
  const predictions = useMemo(() => matchingPredictions(entry, example), [entry, example]);
  const primary = predictions.find(item => item.example === example);
  const peers = predictions.filter(item => item !== primary);
  const [referenceId, setReferenceId] = useState("");
  const reference = peers.find(item => item.example.modelId === referenceId);
  const leftLabel = reference?.label ?? "Original";
  // A crop caption may also report the number of detections for one checkpoint.
  const separateCaptions = reference && reference.example.credit.subject !== example.credit.subject;
  const leftUrl = reference?.example.overlayUrl ?? example.originalUrl;
  const [viewMode, setViewMode] = useState<ComparisonViewMode>("compare");
  const initialSplit = openingSplit(example);
  const [split, setSplit] = useState(initialSplit);
  const [originalDims, setOriginalDims] = useState<ImageDimensions | null>(null);
  const [overlayDims, setOverlayDims] = useState<ImageDimensions | null>(null);
  const [originalError, setOriginalError] = useState(false);
  const [overlayError, setOverlayError] = useState(false);
  const frameRef = useRef<HTMLDivElement>(null);
  const draggingRef = useRef(false);

  useEffect(() => {
    setViewMode("compare");
    setSplit(initialSplit);
    setOriginalDims(null);
    setOverlayDims(null);
    setOriginalError(false);
    setOverlayError(false);
    draggingRef.current = false;
  }, [entry.id, example.originalUrl, example.overlayUrl, initialSplit]);

  const isPrediction = example.kind === "prediction";
  const resultLabel = reference && primary ? primary.label : exampleResultLabel(entry.taskCategory, entry.id);
  const resultName = reference ? resultLabel : resultLabel.toLowerCase();
  const fallback = reference ? `Showing ${leftLabel} only.` : "Showing original input only.";
  const geometryMismatch =
    isPrediction &&
    originalDims !== null &&
    overlayDims !== null &&
    (originalDims.width !== overlayDims.width ||
      originalDims.height !== overlayDims.height);

  const canCompare = isPrediction && originalDims !== null && overlayDims !== null &&
    !geometryMismatch && !overlayError && !originalError;
  const activeDims = originalDims;
  const caption = isPrediction ? "Original input" : "Specimen example";
  const frameStyle: React.CSSProperties | undefined = activeDims
    ? {
        aspectRatio: `${activeDims.width} / ${activeDims.height}`,
        width: `min(100%, calc(var(--zoo-stage-max-h, 480px) * ${activeDims.width / activeDims.height}))`,
      }
    : undefined;

  const updateSplitFromClientX = (clientX: number) => {
    const rect = frameRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0) return;
    const ratio = ((clientX - rect.left) / rect.width) * 100;
    setSplit(clampSplit(ratio));
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!canCompare || viewMode !== "compare") return;
    if (event.button !== 0 && event.pointerType === "mouse") return;
    draggingRef.current = true;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    updateSplitFromClientX(event.clientX);
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current || !canCompare || viewMode !== "compare") return;
    updateSplitFromClientX(event.clientX);
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const onModeKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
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
    const radios = [
      ...event.currentTarget.querySelectorAll<HTMLButtonElement>("[role='radio']"),
    ];
    if (!radios.length) return;
    const current = radios.indexOf(document.activeElement as HTMLButtonElement);
    const backwards = event.key === "ArrowLeft" || event.key === "ArrowUp";
    const next =
      event.key === "Home"
        ? 0
        : event.key === "End"
          ? radios.length - 1
          : current === -1
            ? 0
            : (current + (backwards ? radios.length - 1 : 1)) % radios.length;
    event.preventDefault();
    radios[next].focus();
    radios[next].click();
  };

  const overlayClipPath =
    viewMode === "overlay"
      ? "inset(0 0 0 0)"
      : viewMode === "original"
        ? "inset(0 0 0 100%)"
        : `inset(0 0 0 ${split}%)`;

  const alignedGeometryAttr =
    isPrediction &&
    originalDims &&
    overlayDims &&
    !geometryMismatch
      ? `${originalDims.width}x${originalDims.height}`
      : undefined;

  return (
    <figure
      className="model-zoo-detail-stage"
      data-example-kind={example.kind}
      data-reference-id={reference?.example.modelId}
      data-view-mode={canCompare ? viewMode : "original"}
      data-reduced-motion={reducedMotion ? "true" : "false"}
      data-aligned-geometry={alignedGeometryAttr}
    >
      <div className="model-zoo-detail-stage__viewport">
        {originalError ? (
          <div className="model-zoo-stage-empty" role="status">
            <strong>Example image could not be decoded</strong>
            <span>{example.credit.subject}</span>
          </div>
        ) : (
          <div
            ref={frameRef}
            className={`model-zoo-compare__frame${
              canCompare && viewMode === "compare"
                ? " model-zoo-compare__frame--interactive"
                : ""
            }`}
            style={frameStyle}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerUp}
            onLostPointerCapture={() => { draggingRef.current = false; }}
          >
            <img
              key={leftUrl}
              src={leftUrl}
              alt={
                reference ? `${leftLabel} example prediction. ${reference.example.credit.subject}` : isPrediction
                  ? `Original reference input for ${entry.title}: ${example.credit.subject}`
                  : `Specimen example for ${entry.title}. ${example.credit.subject}`
              }
              decoding="async"
              draggable={false}
              className="model-zoo-compare__img model-zoo-compare__img--original"
              data-layer={reference ? "reference" : "original"}
              aria-hidden={canCompare && viewMode === "overlay"}
              onLoad={(event) => {
                const { naturalWidth, naturalHeight } = event.currentTarget;
                if (naturalWidth > 0 && naturalHeight > 0) {
                  setOriginalDims({ width: naturalWidth, height: naturalHeight });
                }
              }}
              onError={() => setOriginalError(true)}
            />

            {isPrediction && !overlayError && !geometryMismatch && (
              <img
                src={example.overlayUrl}
                alt={`${resultLabel} for ${entry.title}. ${example.credit.subject}`}
                decoding="async"
                draggable={false}
                className="model-zoo-compare__img model-zoo-compare__img--overlay"
                data-layer="overlay"
                aria-hidden={!canCompare || viewMode === "original"}
                style={{
                  clipPath: overlayClipPath,
                  opacity: !canCompare || viewMode === "original" ? 0 : 1,
                }}
                onLoad={(event) => {
                  const { naturalWidth, naturalHeight } = event.currentTarget;
                  if (naturalWidth > 0 && naturalHeight > 0) {
                    setOverlayDims({ width: naturalWidth, height: naturalHeight });
                  }
                }}
                onError={() => setOverlayError(true)}
              />
            )}

            {canCompare && viewMode === "compare" && <>
              {split > 13 && <span className="model-zoo-frame-label model-zoo-frame-label--original" aria-hidden="true">{leftLabel}</span>}
              {split < 87 && <span className="model-zoo-frame-label model-zoo-frame-label--prediction" aria-hidden="true">{resultLabel}</span>}
              <div
                className="model-zoo-compare__divider"
                style={{ left: `${split}%` }}
                aria-hidden="true"
              >
                <span className="model-zoo-compare__handle" />
              </div>
            </>}
          </div>
        )}
      </div>

      {geometryMismatch && originalDims && overlayDims && (
        <div className="model-zoo-compare__notice" role="status">
          {leftLabel} ({originalDims.width} × {originalDims.height} px) and {resultName} (
          {overlayDims.width} × {overlayDims.height} px) dimensions do not match.
          {fallback}
        </div>
      )}

      {isPrediction && overlayError && !originalError && (
        <div className="model-zoo-compare__notice" role="status">
          {resultLabel} could not be decoded. {fallback}
        </div>
      )}

      {canCompare && (
        <div className="model-zoo-compare__controls">
          <div
            className="model-zoo-compare__modes"
            role="radiogroup"
            aria-label="Example view mode"
            onKeyDown={onModeKeyDown}
          >
            {VIEW_MODES.map((option) => {
              const checked = viewMode === option.id;
              return (
                <button
                  key={option.id}
                  type="button"
                  role="radio"
                  className="model-zoo-compare__mode-btn"
                  aria-checked={checked}
                  tabIndex={checked ? 0 : -1}
                  onClick={() => setViewMode(option.id)}
                >
                  {option.id === "overlay" ? resultLabel : option.id === "original" ? leftLabel : option.label}
                </button>
              );
            })}
          </div>

          {viewMode === "compare" && (
            <div className="model-zoo-compare__slider-group">
              <label htmlFor={sliderId} className="model-zoo-compare__slider-label">
                <span>{leftLabel}</span>
                <span className="model-zoo-compare__slider-readout">
                  {split}% / {100 - split}%
                </span>
                <span>{resultLabel}</span>
              </label>
              <Slider
                id={sliderId}
                min={0}
                max={100}
                step={1}
                value={split}
                className="model-zoo-compare__slider"
                aria-label={`${leftLabel} and ${resultName} comparison split`}
                aria-describedby={sliderId + "-help"}
                aria-valuetext={`${split}% ${reference ? leftLabel : "original"}, ${100 - split}% ${resultName}`}
                onChange={(event) => setSplit(clampSplit(Number(event.target.value)))}
              />
              <small id={sliderId + "-help"} className="sr-only">Drag the divider or use the slider’s arrow keys.</small>
            </div>
          )}
        </div>
      )}

      <figcaption className="model-zoo-detail-stage__caption">
        <div className="model-zoo-detail-stage__caption-top">
          {primary && peers.length > 0 ? <label className="model-zoo-reference">Compare with
            <select aria-label="Compare with another example" value={referenceId} onChange={event => {
              // Only this example changes. Setup, the active checkpoint and the study stay untouched.
              setReferenceId(event.currentTarget.value);
              setViewMode("compare");
              setSplit(initialSplit);
              setOriginalDims(null);
              setOriginalError(false);
              setOverlayError(false);
              draggingRef.current = false;
            }}>
              <option value="">Original image</option>
              {peers.map(({ example: peer, label }) =>
                <option value={peer.modelId} key={peer.modelId}>{label}</option>)}
            </select>
          </label> : <span className="model-zoo-detail-stage__kind">
            {canCompare ? `Original and ${resultName}` : caption}
          </span>}
          {activeDims && (
            <span className="model-zoo-detail-stage__dims">
              {activeDims.width} × {activeDims.height} px
            </span>
          )}
        </div>
        <p className="model-zoo-detail-stage__subject">
          {separateCaptions ? `${leftLabel} and ${resultLabel} in the same field` : example.credit.subject}
          {!isPrediction && entry.id === "dynacell-ipsc-nucleus" && ". The model needs a reconstructed 3D Phase3D volume."}
          {!isPrediction && entry.id === "plantseg-ovules-ds1x" && ". This specimen has approximately 0.168 µm isotropic voxels, outside the supported acquisition spacing."}
        </p>
        <details className="model-zoo-detail-stage__transform">
          <summary>Example display settings</summary>
          {reference && <><strong>{reference.label}</strong>
            {separateCaptions && <p>{reference.example.credit.subject}</p>}
            <p>{reference.example.credit.displayTransform}</p>
            <p>{reference.example.credit.predictionOrigin}</p>
            <strong>{resultLabel}</strong></>}
          {separateCaptions && <p>{example.credit.subject}</p>}
          <p>{example.credit.displayTransform}</p>
          {reference && <p>{example.credit.predictionOrigin}</p>}
        </details>
      </figcaption>
    </figure>
  );
}
