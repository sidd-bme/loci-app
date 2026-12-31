import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ResearchDesktopApi, ResearchResult } from "../shared/research-contracts";
import type { CareLayerField, CarePlanariaStatus } from "../shared/care-planaria";
import { histologyViews } from "../shared/specialists";
import { sameGeometry } from "./result-plane-overlay";
import { CarePlanariaPanel, type CarePlanariaPanelProps } from "./CarePlanariaPanel";

export type ImageLayerField = CareLayerField | "probability" | "boundary" | "foreground" | "spine" |
  "center_distance" | "boundary_distance" | "myelin" | "centromeres" | "sox2" | keyof typeof histologyViews;
const fieldNames: Record<CareLayerField, string> = {
  image: "Restored intensity",
  scale: "Laplace scale",
  raw: "Original detector values",
};

type WorkflowProps = Omit<
  CarePlanariaPanelProps,
  | "status"
  | "statusError"
  | "onRefreshStatus"
  | "onChooseRuntime"
  | "onChooseArchive"
  | "demoDownload"
  | "runtimeInstaller"
> & { api: ResearchDesktopApi };

export function CarePlanariaWorkflow({ api, ...props }: WorkflowProps) {
  const [status, setStatus] = useState<CarePlanariaStatus | null>(null);
  const [error, setError] = useState("");
  const sequence = useRef(0);
  const refresh = useCallback(async () => {
    const ticket = ++sequence.current;
    try {
      if (!api.carePlanariaStatus) throw new Error("The CARE runtime is unavailable.");
      const value = await api.carePlanariaStatus();
      if (ticket === sequence.current) {
        setStatus(value);
        setError("");
      }
    } catch (e) {
      if (ticket === sequence.current) {
        setStatus(null);
        setError(e instanceof Error ? e.message : "Could not check CARE setup.");
      }
    }
  }, [api]);
  useEffect(() => {
    void refresh();
    return () => {
      sequence.current++;
    };
  }, [refresh]);
  const {
    stardistInstallPlan,
    installStarDistRuntime,
    stardistInstallProgress,
    cancelStarDistInstall,
    setupTapenade,
    chooseCarePlanariaArchive,
    downloadCarePlanariaArchive,
    cancelCarePlanariaDownload,
  } = api;
  if (
    !setupTapenade ||
    !chooseCarePlanariaArchive ||
    !stardistInstallPlan ||
    !installStarDistRuntime ||
    !stardistInstallProgress ||
    !cancelStarDistInstall
  )
    return (
      <section className="research-panel">
        <h2>3D restoration</h2>
        <p>CARE setup is unavailable in this version of Loci.</p>
      </section>
    );
  return (
    <CarePlanariaPanel
      {...props}
      status={status}
      statusError={error}
      onRefreshStatus={refresh}
      runtimeInstaller={{
        stardistInstallPlan,
        installStarDistRuntime,
        stardistInstallProgress,
        cancelStarDistInstall,
      }}
      onChooseRuntime={async () => {
        if (await setupTapenade("runtime")) await refresh();
      }}
      onChooseArchive={async () => {
        if (await chooseCarePlanariaArchive()) await refresh();
      }}
      demoDownload={downloadCarePlanariaArchive && cancelCarePlanariaDownload ? {
        install: async () => { await downloadCarePlanariaArchive(); await refresh(); },
        cancel: cancelCarePlanariaDownload,
      } : undefined}
    />
  );
}

/** Verify the field and native crop before labeling these display pixels as measured or predicted. */
export function checkIntensityPlane(
  payload: Record<string, unknown>,
  result: ResearchResult,
  expected: ImageLayerField,
) {
  const s = result.selection,
    receipt = result.care_planaria ?? result.embryo_boundary ??
      (result.specialist && { layers: result.intensity_layers, series: result.series });
  const layers: ResearchResult["intensity_layers"] = receipt?.layers;
  const histology = result.kind === "specialist-histology-2d";
  const layer = histology && Object.hasOwn(histologyViews, expected)
    ? { role: histologyViews[expected as keyof typeof histologyViews], unit: "uint8 RGB samples", measured: false }
    : layers?.[expected];
  if (histology && (result.specialist?.declared_stain !== "hematoxylin-eosin" ||
    !result.geometry || !payload.geometry || !sameGeometry(result.geometry, payload.geometry as NonNullable<ResearchResult["geometry"]>) ||
    (expected === "image" ? typeof payload.label_image !== "string" ||
      !payload.label_image.startsWith("data:image/png;base64,") : payload.label_image !== null)))
    throw new Error("The H&E view does not match the requested sample or mask.");
  const plane = result.specialist && s && s.z_stop == null;
  const depth = s?.z_stop != null ? s.z_stop - s.z : plane ? 1 : 0;
  const binding = payload.selection as typeof s;
  const index = payload.index;
  if (
    !s ||
    !depth ||
    !binding ||
    !receipt ||
    !layer ||
    payload.result_id !== result.id ||
    payload.revision_hash !== result.revision_hash ||
    payload.source_id !== result.source_id ||
    payload.source_sha256 !== result.source_sha256 ||
    payload.axis !== "z" ||
    payload.field !== expected ||
    payload.series !== receipt.series ||
    typeof index !== "number" ||
    !Number.isSafeInteger(index) ||
    index < 0 ||
    index >= depth ||
    payload.native_z_index !== s.z + index ||
    payload.unit !== layer.unit ||
    payload.measured !== layer.measured ||
    payload.basis !== layer.role ||
    typeof payload.image !== "string" ||
    !payload.image.startsWith("data:image/png;base64,") ||
    !Array.isArray(payload.origin_zyx) ||
    payload.origin_zyx.join(",") !== [s.z, s.y, s.x].join(",") ||
    !Array.isArray(payload.shape) ||
    payload.shape.join(",") !== (plane ? [s.height, s.width] : [depth, s.height, s.width]).join(",") ||
    !(["x", "y", "z", "z_stop", "width", "height", "t", "c", "level"] as const).every(
      (k) => binding[k] === s[k],
    )
  )
    throw new Error("The intensity plane did not match the saved layer, units and source coordinates.");
  return expected;
}

export type ScoreArea = { total_px: number; levels: { score: number; pixels: number }[] };

/** Counts refer to the full stored float field, independent of zoom, preview size and contrast. */
export function checkScoreArea(payload: Record<string, unknown>, result: ResearchResult): ScoreArea | undefined {
  const raw = payload.score_area;
  if (raw === undefined) return undefined;
  const model = result.specialist?.model_id;
  const cutoffs = model === "scratch-unet-v3-seed42" ? [.5, .65] : model === "phase-pancreatic-unet" ? [.5] : [];
  const s = result.selection;
  const area = raw as ScoreArea & { operator: string };
  if (!area || !s || !cutoffs.length || result.kind !== "specialist-maps-2d" || payload.field !== "image" ||
      payload.measured !== false || payload.unit !== "unitless score" || area.operator !== ">" ||
      area.total_px !== s.width * s.height || !Number.isSafeInteger(area.total_px) || area.total_px < 1 ||
      !Array.isArray(area.levels) || area.levels.length !== cutoffs.length ||
      cutoffs.some((t, i) => {
        const item = area.levels[i];
        return !item || item.score !== t || !Number.isSafeInteger(item.pixels) ||
          item.pixels < 0 || item.pixels > (i ? area.levels[i-1].pixels : area.total_px);
      })) throw new Error("The area counts do not match this score map.");
  return area;
}

function fieldShare(pixels: number, total: number) {
  const percent = 100 * pixels / total;
  if (pixels && percent < .01) return "<0.01%";
  if (pixels < total && percent > 99.99) return ">99.99%";
  return Number(percent.toFixed(2)) + "%";
}

export type EstimateContrast = { low: number; high: number; full: boolean };

export function estimateContrast(payload: Record<string, unknown>): EstimateContrast | undefined {
  if (payload.unit !== "estimated component intensity") return undefined;
  const { low, high, auto_algorithm } = (payload.display ?? {}) as Record<string, unknown>;
  if (typeof low !== "number" || !Number.isFinite(low) || typeof high !== "number" ||
    !Number.isFinite(high) || high < low ||
    (auto_algorithm !== "estimate-p0.5-p99.5" && auto_algorithm !== "selected-plane-min-max")) {
    throw new Error("The estimate did not include a valid display range.");
  }
  return { low, high, full: auto_algorithm === "selected-plane-min-max" };
}

export function IntensityResultControls({
  result,
  field,
  index,
  contrast,
  area,
  onChange,
}: {
  result: ResearchResult;
  field: ImageLayerField;
  index: number;
  contrast?: EstimateContrast;
  area?: ScoreArea;
  onChange: (field: ImageLayerField, index: number, full?: boolean) => Promise<void>;
}) {
  const [reading, setReading] = useState(false);
  const layerDescription = useId();
  async function readPlane(nextField: ImageLayerField, nextIndex: number, full = false) {
    setReading(true);
    try {
      if (full) await onChange(nextField, nextIndex, true);
      else await onChange(nextField, nextIndex);
    } finally {
      setReading(false);
    }
  }
  const s = result.selection;
  const embryo = Boolean(result.embryo_boundary);
  const histology = result.kind === "specialist-histology-2d" && result.specialist?.declared_stain === "hematoxylin-eosin";
  const layers = result.specialist && result.intensity_layers;
  if (!s || (!histology && !layers && (s.z_stop == null || (!result.care_planaria && !embryo)))) return null;
  const names = histology ? histologyViews : layers ? Object.fromEntries(Object.entries(layers).map(([key, layer]) =>
    [key, layer.measured ? "Original detector values" : layer.role.charAt(0).toUpperCase() + layer.role.slice(1)])) : embryo
    ? { image: "Cell-boundary probability", raw: "Original detector values" }
    : fieldNames;
  return (
    <section
      className="research-panel intensity-result-controls"
      aria-busy={reading}
      aria-label={histology ? "H&E nuclei result" : layers ? "Image model result" : embryo ? "Boundary volume result" : "CARE result view"}
    >
      <label className="intensity-result-layer">
        <span>Layer</span>
        <select
          aria-label={histology ? "H&E result layer" : layers ? "Model result layer" : embryo ? "Boundary volume layer" : "CARE result layer"}
          aria-describedby={layerDescription}
          value={field}
          disabled={reading}
          onChange={(event) => void readPlane(event.target.value as ImageLayerField, index)}
        >
          {Object.entries(names).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {contrast && <label className="intensity-result-contrast">
        <span>Contrast</span>
        <select aria-label="Estimate contrast" aria-describedby={layerDescription} disabled={reading}
          value={contrast.full ? "full" : "auto"}
          onChange={event => void readPlane(field, index, event.target.value === "full")}>
          <option value="auto">Auto</option>
          <option value="full">Full range</option>
        </select>
      </label>}
      {s.z_stop != null && <label className="intensity-result-plane">
        <span>Source Z</span>
        <select
          aria-label={embryo || layers ? "Source Z plane" : "CARE source Z plane"}
          value={s.z + index + 1}
          disabled={reading}
          onChange={(event) => void readPlane(field, Number(event.target.value) - s.z - 1)}
        >
          {Array.from({ length: s.z_stop - s.z }, (_, i) => (
            <option key={i} value={s.z + i + 1}>
              {s.z + i + 1}
            </option>
          ))}
        </select>
      </label>}
      <small id={layerDescription}>
        {contrast && <span className="estimate-range">
          {contrast.full ? "Full range" : "Display (0.5–99.5%)"} {Number(contrast.low.toPrecision(4))} to {Number(contrast.high.toPrecision(4))}
        </span>}
        {field === "image" && area ? area.levels.map(({ score, pixels }) => (
          <span className="score-area" key={score}>
            <span>Score &gt; {score.toFixed(2)}</span>
            <strong>{fieldShare(pixels, area.total_px)}</strong>
            <span>{pixels.toLocaleString()} of {area.total_px.toLocaleString()} px</span>
          </span>
        )) : histology ? field === "image" ? "Candidate outlines on the H&E field. Areas and centroids use the native grid." :
          field === "rgb" ? "Stored RGB samples before display adjustments." : "One original RGB sample in gray, 0 to 255." :
          layers ? (layers[field]?.measured ? "Measured detector values" :
          layers[field]?.unit === "uint8 RGB samples" ? "Original 8-bit RGB samples" :
          layers[field]?.unit === "unitless response" ? "Signed response. Peaks can merge." :
          layers[field]?.unit === "estimated component intensity" ? "Signed estimate. Measure on acquired channels." :
          layers[field]?.unit === "normalized distance" ? "Relative distance inside cells, 0 to 1" :
          layers[field]?.unit === "probability" || layers[field]?.unit === "unitless score" ? "Model score, 0 to 1" : "Estimated intensity") :
          field === "raw"
          ? "Measured detector values"
          : embryo
            ? "Predicted probability, 0 to 1"
            : field === "scale"
              ? "Predicted spread, normalized units"
              : "Predicted signal, normalized units"}
      </small>
    </section>
  );
}
