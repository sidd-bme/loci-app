import { useId, type KeyboardEvent, type ReactNode } from "react";
import type { ResearchDimensions, ResearchSelection } from "../shared/research-contracts";

function isWholeImageSelection(
  selection: ResearchSelection,
  dimensions: ResearchDimensions,
): boolean {
  return (
    selection.x === 0 &&
    selection.y === 0 &&
    selection.width === dimensions.x &&
    selection.height === dimensions.y
  );
}

export function AnalysisScopeControl({
  selection,
  dimensions,
  drawing,
  onSelectWholeImage,
  onStartDrawRegion,
  onCancelDrawRegion,
  children,
}: {
  children?: ReactNode;
  selection: ResearchSelection;
  dimensions: ResearchDimensions;
  drawing: boolean;
  onSelectWholeImage: () => void;
  onStartDrawRegion: () => void;
  onCancelDrawRegion: () => void;
}) {
  const heading = useId();
  const wholeImage = isWholeImageSelection(selection, dimensions);
  const planeCount =
    selection.z_stop !== undefined
      ? Math.max(1, selection.z_stop - selection.z)
      : 1;
  const planeLabel = planeCount === 1 ? "1 plane" : `${planeCount} planes`;

  const axisParts: string[] = [];
  if (selection.z_stop !== undefined) {
    axisParts.push(`Z ${selection.z + 1}–${selection.z_stop}/${dimensions.z}`);
  } else if (dimensions.z > 1) {
    axisParts.push(`Z ${selection.z + 1}/${dimensions.z}`);
  }
  if (dimensions.t > 1) {
    axisParts.push(`T ${selection.t + 1}/${dimensions.t}`);
  }

  const handleScopeKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape" && drawing) {
      event.preventDefault();
      event.stopPropagation();
      onCancelDrawRegion();
    }
  };

  return (
    <section
      className="preprocess-scope"
      aria-label="Analysis scope"
      onKeyDown={handleScopeKeyDown}
    >
      <div className="preprocess-scope-row">
        <span className="preprocess-scope-label" id={heading}>
          Analysis scope
        </span>
        <div
          className="preprocess-scope-segmented"
          role="group"
          aria-labelledby={heading}
        >
          <button
            type="button"
            className="preprocess-scope-option"
            aria-pressed={wholeImage}
            onClick={onSelectWholeImage}
          >
            Whole image
          </button>
          <button
            type="button"
            className="preprocess-scope-option"
            aria-pressed={!wholeImage}
            aria-description={drawing ? "Drawing region on image" : undefined}
            data-drawing={drawing ? "true" : undefined}
            onClick={() => {
              if (drawing) {
                onCancelDrawRegion();
              } else {
                onStartDrawRegion();
              }
            }}
          >
            Region
          </button>
        </div>
      </div>
      <div className="preprocess-scope-meta">
        <span className="preprocess-scope-dimensions">
          {selection.width.toLocaleString()} × {selection.height.toLocaleString()}{" "}
          px, {planeLabel}
          {!wholeImage
            ? `, X ${selection.x.toLocaleString()}, Y ${selection.y.toLocaleString()}`
            : ""}
        </span>
        <span className="preprocess-scope-trailing">
          {axisParts.length > 0 && (
            <span className="preprocess-scope-axes">
              {axisParts.join(", ")}
            </span>
          )}
          {!wholeImage && !drawing && (
            <button
              type="button"
              className="preprocess-scope-inline-action"
              aria-label="Redraw region"
              onClick={onStartDrawRegion}
            >
              Redraw
            </button>
          )}
        </span>
      </div>
      {children}
      {drawing && (
        <div className="preprocess-scope-drawing" role="status">
          <div className="preprocess-scope-drawing-copy">
            <span className="preprocess-scope-drawing-title">
              <span className="preprocess-scope-drawing-dot" aria-hidden="true" />
              Drawing region
            </span>
            <span>Drag a rectangle on the image. Right-drag still pans.</span>
          </div>
          <button
            type="button"
            className="preprocess-scope-cancel"
            onClick={onCancelDrawRegion}
          >
            Cancel drawing
          </button>
        </div>
      )}
    </section>
  );
}
