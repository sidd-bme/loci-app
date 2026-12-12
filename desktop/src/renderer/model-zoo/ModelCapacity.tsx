import { ChevronDown, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import type { ModelLibraryEntry } from "../../shared/model-library";
import { modelSelection } from "../../shared/model-selection";
import { memorySize, type RecipeResources } from "../../shared/recipe-resources";

/** Only opening the disclosure samples host memory. Never load weights or inspect a study. */
export default function ModelCapacity({ entry }: { entry: Readonly<ModelLibraryEntry> }) {
  const [open, setOpen] = useState(false);
  const [sample, setSample] = useState(0);
  const [reading, setReading] = useState<RecipeResources | null | undefined>();
  const local = entry.filterGroup === "local";
  useEffect(() => {
    if (!open || !local) return;
    let active = true;
    setReading(undefined);
    const read = async () => {
      try {
        const value = await window.lociResearch?.recipeResources?.();
        if (active) setReading(value ?? null);
      } catch {
        if (active) setReading(null);
      }
    };
    void read();
    return () => { active = false; };
  }, [open, local, sample]);
  if (!local) return null;
  const { artifact_bytes: bytes, working_memory: budget } = modelSelection(entry);
  return <details className="model-library-details" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>
      <span>Memory &amp; storage</span>
      <ChevronDown className="model-library-details__chevron" size={14} aria-hidden="true" />
    </summary>
    {open && <div className="model-library-details__body">
      <dl className="model-library-details__kv">
        <div><dt>Model file</dt><dd>{bytes == null ? "Size unavailable" : memorySize(bytes)} · excludes the runtime</dd></div>
        <div><dt>System RAM</dt><dd aria-live="polite">
          {reading === undefined ? "Checking…" : reading === null ? "Reading unavailable" :
            <>{memorySize(reading.total_memory_bytes)} installed
              {reading.free_memory_bytes !== undefined && <>, {memorySize(reading.free_memory_bytes)} free now</>}</>}
        </dd></div>
        {budget && <div><dt>Working memory</dt><dd>{budget.control} · up to {memorySize(budget.max_bytes)}
          {reading && <> · suggested starting point {memorySize(Math.max(budget.min_bytes, reading.recommended_working_bytes))}</>}
        </dd></div>}
      </dl>
      <p>File size and free RAM do not predict peak memory. The runtime, image dimensions and intermediate arrays all contribute. Free RAM can change as caches are reclaimed.</p>
      {budget && <p>Adjust the allowance in Analyze. This starting point uses a quarter of installed memory within the tool’s range. It does not reserve RAM.</p>}
      <button type="button" className="model-library-action-btn" onClick={() => setSample(n => n + 1)}>
        <RefreshCw size={13} aria-hidden="true" /> Refresh memory
      </button>
    </div>}
  </details>;
}
