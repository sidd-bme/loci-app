import { useEffect, useState } from "react";
import type { ResearchDesktopApi } from "../shared/research-contracts";
import { localModelBudgets, memorySize, RECIPE_BUDGETS, type RecipeResources } from "../shared/recipe-resources";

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
  localModel?: "cellpose" | "tissue";
  extended?: boolean;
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
  localModel,
  extended = false,
  estimate,
  onRecheck,
}: SegmentationAllowanceControlProps) {
  const [resources, setResources] = useState<RecipeResources | null>(null);
  const [capacityError, setCapacityError] = useState("");
  const [refresh, setRefresh] = useState(0);

  useEffect(() => {
    let cancelled = false;
    if (remote) return;
    setCapacityError("");
    if (!api.recipeResources) {
      setCapacityError("Hardware recommendation unavailable.");
      return;
    }
    void api.recipeResources().then(
      (value) => {
        if (!cancelled) setResources(value);
      },
      () => {
        if (!cancelled) {
          setResources(null);
          setCapacityError("Hardware recommendation unavailable.");
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, remote, refresh]);

  const budgets = localModel && extended && !remote ? localModelBudgets(resources?.total_memory_bytes) : RECIPE_BUDGETS;
  const tissue = localModel === "tissue";
  const options = [...new Set([...budgets, workingBytes])]
    .filter(bytes => !tissue || bytes >= 2 * 1024 ** 3).sort((a, b) => a - b);
  const current = typeof estimate === "object" ? estimate : null;
  const overBudget = current && current.requiredBytes > workingBytes;
  const minimum = current && options.find(bytes => bytes >= current.requiredBytes);
  const recommended = !tissue && !remote && resources && (!current || resources.recommended_working_bytes >= current.requiredBytes)
    ? resources.recommended_working_bytes : null;
  const free = !remote && localModel ? resources?.free_memory_bytes : undefined;

  return (
    <section className="recipe-resources" aria-label={tissue ? "Tissue model resources" : "Segmentation resources"}>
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
            {free !== undefined && <><br />{memorySize(free)} free at last check</>}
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
      {localModel && !remote && <details>
        <summary>About this limit</summary>
        <div className="recipe-resources-body">
          <small>The allowance sets a ceiling for this run. It reserves no RAM and does not increase GPU memory.</small>
          {extended && <small>Choices above 8 GiB leave at least 2 GiB or 10% of installed RAM for other work, whichever is larger.</small>}
          {tissue && <small>The 1,024-pixel input limit and one-tile CPU processing stay the same.</small>}
          <button type="button" disabled={busy} onClick={() => setRefresh(n => n + 1)}>Refresh memory</button>
        </div>
      </details>}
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
            `This crop exceeds the ${memorySize(options.at(-1)!)} allowance. Select a smaller crop.`}</p>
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
      {tissue && window.loci?.platform === "win32" && workingBytes < 4 * 1024 ** 3 ? (
        <p className="recipe-resources-warning">On Windows this model can run out of memory at 2 GiB. Try 4 GiB or more.</p>
      ) : free !== undefined && workingBytes > free ? (
        <p className="recipe-resources-warning">This limit exceeds free RAM. Close other apps or choose a lower allowance if memory runs low.</p>
      ) : !tissue && !remote && resources && workingBytes > resources.recommended_working_bytes && (
        <p className="recipe-resources-warning">
          Above the {memorySize(resources.recommended_working_bytes)} recommendation; runs may exhaust memory.
        </p>
      )}
      {note && <small>{note}</small>}
    </section>
  );
}
