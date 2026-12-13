import { useEffect, useState } from "react";
import type { ResearchDesktopApi } from "../shared/research-contracts";
import { memorySize, RECIPE_BUDGETS, type RecipeResources } from "../shared/recipe-resources";

export interface SegmentationEstimate {
  requiredBytes: number;
  availableBytes: number | null;
  checkpointBytes: number;
  acceleratorBytes: number | null;
}

export interface SegmentationAllowanceControlProps {
  api: ResearchDesktopApi;
  workingBytes: number;
  onWorkingBytesChange: (bytes: number) => void;
  busy: boolean;
  accessibleName: string;
  note?: string;
  remote?: boolean;
  estimate?: SegmentationEstimate | "checking" | "unavailable";
  onRecheck?: () => void;
}

export function SegmentationAllowanceControl({
  api,
  workingBytes,
  onWorkingBytesChange,
  busy,
  accessibleName,
  note,
  remote = false,
  estimate,
  onRecheck,
}: SegmentationAllowanceControlProps) {
  const [resources, setResources] = useState<RecipeResources | null>(null);
  const [capacityError, setCapacityError] = useState("");

  useEffect(() => {
    let cancelled = false;
    if (remote) return;
    if (!api.recipeResources) {
      setCapacityError("Hardware recommendation unavailable.");
      return;
    }
    void api.recipeResources().then(
      (value) => {
        if (!cancelled) setResources(value);
      },
      () => {
        if (!cancelled) setCapacityError("Hardware recommendation unavailable.");
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, remote]);

  const options = [...new Set([...RECIPE_BUDGETS, workingBytes])].sort((a, b) => a - b);
  const current = typeof estimate === "object" ? estimate : null;
  const overBudget = current && current.requiredBytes > workingBytes;
  const minimum = current && options.find(bytes => bytes >= current.requiredBytes);
  const recommended = !remote && resources && (!current || resources.recommended_working_bytes >= current.requiredBytes)
    ? resources.recommended_working_bytes : null;

  return (
    <section className="recipe-resources" aria-label="Segmentation resources">
      <label>
        Memory allowance
        <select
          aria-label={accessibleName}
          value={workingBytes}
          disabled={busy}
          onChange={(event) => onWorkingBytesChange(Number(event.target.value))}
        >
          {options.map((bytes) => (
            <option key={bytes} value={bytes}>
              {memorySize(bytes)}
              {bytes === recommended ? ", recommended" : ""}
            </option>
          ))}
        </select>
      </label>
      {!remote && (resources ? (
        <div className="recipe-resources-recommendation">
          <small>
            {memorySize(resources.total_memory_bytes)} installed
            {recommended && `, ${memorySize(recommended)} recommended`}
          </small>
          {recommended && workingBytes !== recommended && (
            <button
              type="button"
              disabled={busy}
              onClick={() => onWorkingBytesChange(recommended)}
            >
              Use recommended
            </button>
          )}
        </div>
      ) : (
        <small>{capacityError || "Checking installed memory…"}</small>
      ))}
      {current && <>
        <details>
          <summary>Estimated workspace<strong>{current.requiredBytes < 1024 ** 2 ? "<1 MiB" : memorySize(current.requiredBytes)}</strong></summary>
          <div className="recipe-resources-body">
            <small>{current.availableBytes === null ? "Available RAM unknown." :
              `${memorySize(current.availableBytes)} RAM available at last check.`} Memory availability can change.</small>
            <small>The allowance covers image processing.{current.checkpointBytes > 0 && <> The model file is {memorySize(current.checkpointBytes)}. Loading and running it requires additional memory.</>}</small>
            {current.acceleratorBytes !== null && <small>Estimated GPU requirement {memorySize(current.acceleratorBytes)}, including model copies and batch buffers. Loci checks the device at run time and can fall back to CPU.</small>}
            {onRecheck && <button type="button" disabled={busy} onClick={onRecheck}>Refresh estimate</button>}
          </div>
        </details>
        {overBudget && <div className="recipe-resources-recommendation">
          <p className="recipe-resources-warning">{minimum ? "Increase the allowance or select a smaller crop." :
            "This crop exceeds the 8 GiB allowance. Select a smaller crop."}</p>
          {minimum && minimum !== recommended &&
            <button type="button" disabled={busy} onClick={() => onWorkingBytesChange(minimum)}>Use {memorySize(minimum)}</button>}
        </div>}
        {current.availableBytes !== null && (current.requiredBytes > current.availableBytes
          ? <p className="recipe-resources-warning">The image workspace exceeds available RAM at last check. Close other apps or select a smaller crop.</p>
          : current.checkpointBytes > current.availableBytes &&
            <p className="recipe-resources-warning">Available RAM was smaller than the model file at last check. Loading the model may fail.</p>)}
      </>}
      {estimate === "checking" && <small>Estimating workspace…</small>}
      {estimate === "unavailable" && <div className="recipe-resources-recommendation">
        <small>Estimate unavailable. Loci checks the allowance when you run.</small>
        {onRecheck && <button type="button" disabled={busy} onClick={onRecheck}>Retry estimate</button>}
      </div>}
      {!remote && resources && workingBytes > resources.recommended_working_bytes && (
        <p className="recipe-resources-warning">
          Above the {memorySize(resources.recommended_working_bytes)} recommendation; runs may exhaust memory.
        </p>
      )}
      {note && <small>{note}</small>}
    </section>
  );
}
