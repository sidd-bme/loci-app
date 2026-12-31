import { ChevronRight, HardDrive, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { CELLPOSE_ZOO_FAMILY } from "../../shared/cellpose-zoo-family";
import { STAR_CHOICES } from "../../shared/stardist-zoo-family";
import { isSpotiflow3D, SPOTIFLOW_3D } from "../../shared/spotiflow3d";
import { isSpotiflowId, SPOTIFLOW_MODELS } from "../../shared/spotiflow";
import { isMicrosamId, microsamIsEM } from "../../shared/microsam";
import { MICROSAM_FAMILY } from "../../shared/microsam-zoo-family";
import { MODEL_LIBRARY_ENTRIES, type ModelLibrarySelectionId } from "../../shared/model-library";
import type { ModelStorage, SetupApi, StorageKey } from "../../shared/setup";

const groups = {
  compute: "Compute packs and cache", library: "Private model packages", stardist: "Shared StarDist and CARE runtime",
  plantseg: "PlantSeg runtime", spotiflow: "Spotiflow runtime", cuda: "CUDA runtime",
};

function format(n: number) {
  if (n >= 1e9) return `${(n / 1e9).toFixed(2)} GB`;
  if (n >= 1e6) return `${(n / 1e6).toFixed(1)} MB`;
  return `${Math.ceil(n / 1e3)} KB`;
}

function group(id: StorageKey): id is keyof typeof groups {
  return Object.hasOwn(groups, id);
}
function title(id: ModelLibrarySelectionId) {
  const star = STAR_CHOICES.find(choice => choice.id === id);
  if (star) return `StarDist 2D · ${star.name}`;
  if (isSpotiflow3D(id)) return `Spotiflow · ${SPOTIFLOW_3D[id].label}`;
  if (isSpotiflowId(id)) return `Spotiflow · ${SPOTIFLOW_MODELS[id].label}`;
  if (isMicrosamId(id)) return `µSAM ${microsamIsEM(id) ? "EM" : "LM"} · ${MICROSAM_FAMILY[id].label}`;
  if (id === "cellpose-sam" || id === "cellpose-sam-v2") return CELLPOSE_ZOO_FAMILY[id].title;
  return MODEL_LIBRARY_ENTRIES.find(entry => entry.id === id)?.title;
}

export function LocalModelStorage({ api, onInspect, disabled, installing = false }: {
  api: SetupApi; onInspect: (id: ModelLibrarySelectionId) => void; disabled: boolean; installing?: boolean;
}) {
  const [data, setData] = useState<ModelStorage>();
  const [error, setError] = useState(false);
  const [reading, setReading] = useState(false);
  const [request, setRequest] = useState(0);
  const activeRead = useRef<Promise<ModelStorage> | null>(null);
  useEffect(() => {
    const audit = api.storage;
    if (!audit) return;
    let live = true;
    setReading(true);
    setError(false);
    // The main process coalesces concurrent scans. A read started during
    // setup can miss published files, so start a fresh one after it settles.
    const read = async () => {
      if (activeRead.current) await activeRead.current.catch(() => {});
      if (!live) return;
      activeRead.current = audit();
      const value = await activeRead.current;
      if (live) setData(value);
    };
    void read()
      .catch(() => { if (live) setError(true); })
      .finally(() => { if (live) setReading(false); });
    return () => { live = false; };
  }, [api, request, installing, disabled]);
  if (!api.storage) return null;
  const items = data?.items.toSorted((a, b) => b.bytes - a.bytes) ?? [];
  const bytes = items.reduce((sum, item) => item.bytes + sum, 0);
  return <section className="zoo-storage" aria-label="Model storage">
    <header>
      <HardDrive size={16} aria-hidden />
      <h3>Model storage</h3>
      <button className="model-zoo-back-btn" type="button" disabled={disabled || reading}
        onClick={() => setRequest(n => n + 1)}><RefreshCw size={13} aria-hidden />Check storage</button>
    </header>
    <p role="status">{reading ? "Reading storage…" : error ? "Storage unavailable. Try checking again." :
      data && <>{format(bytes)} in managed files{data.incomplete && " (partial count)"}, {format(data.freeBytes)} free on this drive</>}</p>
    {data && !error && <>
      {items.length > 0 && <ul>{items.map(({ id, bytes }) => (
        <li key={id}>
          {group(id) ? <div><span>{groups[id]}</span><span>{format(bytes)}</span></div> :
            <button type="button" className="model-zoo-back-btn" disabled={disabled}
              title="Check this model and its runtime" onClick={() => onInspect(id)}>
              <span>{title(id)}</span><span>{format(bytes)}</span><ChevronRight size={13} aria-hidden />
            </button>}
        </li>
      ))}</ul>}
      <p>File sizes include managed runtimes and caches. Study copies and original files are excluded.
        {items.some(item => !group(item.id)) && " Select a model to check whether it can run."}
        {data.incomplete && " Some entries could not be counted safely."}</p>
    </>}
  </section>;
}
