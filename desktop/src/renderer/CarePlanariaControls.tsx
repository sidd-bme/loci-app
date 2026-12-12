import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { ResearchDesktopApi, ResearchResult } from "../shared/research-contracts";
import type { CareLayerField, CarePlanariaStatus } from "../shared/care-planaria";
import { CarePlanariaPanel, type CarePlanariaPanelProps } from "./CarePlanariaPanel";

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
  expected: CareLayerField,
) {
  const s = result.selection,
    receipt = result.care_planaria ?? result.embryo_boundary,
    layer = receipt?.layers[expected];
  const binding = payload.selection as typeof s;
  const index = payload.index;
  if (
    !s ||
    s.z_stop == null ||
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
    index >= s.z_stop - s.z ||
    payload.native_z_index !== s.z + index ||
    payload.unit !== layer.unit ||
    payload.measured !== layer.measured ||
    payload.basis !== layer.role ||
    typeof payload.image !== "string" ||
    !payload.image.startsWith("data:image/png;base64,") ||
    !Array.isArray(payload.origin_zyx) ||
    payload.origin_zyx.join(",") !== [s.z, s.y, s.x].join(",") ||
    !Array.isArray(payload.shape) ||
    payload.shape.join(",") !== [s.z_stop - s.z, s.height, s.width].join(",") ||
    !(["x", "y", "z", "z_stop", "width", "height", "t", "c", "level"] as const).every(
      (k) => binding[k] === s[k],
    )
  )
    throw new Error("The intensity plane did not match the saved layer, units and source coordinates.");
  return expected;
}

export function IntensityResultControls({
  result,
  field,
  index,
  onChange,
}: {
  result: ResearchResult;
  field: CareLayerField;
  index: number;
  onChange: (field: CareLayerField, index: number) => Promise<void>;
}) {
  const [reading, setReading] = useState(false);
  const layerDescription = useId();
  async function readPlane(nextField: CareLayerField, nextIndex: number) {
    setReading(true);
    try {
      await onChange(nextField, nextIndex);
    } finally {
      setReading(false);
    }
  }
  const s = result.selection;
  const embryo = Boolean(result.embryo_boundary);
  if (!s || s.z_stop == null || (!result.care_planaria && !embryo)) return null;
  const names = embryo
    ? { image: "Cell-boundary probability", raw: "Original detector values" }
    : fieldNames;
  return (
    <section
      className="research-panel intensity-result-controls"
      aria-busy={reading}
      aria-label={embryo ? "Boundary volume result" : "CARE result view"}
    >
      <label className="intensity-result-layer">
        <span>Layer</span>
        <select
          aria-label={embryo ? "Boundary volume layer" : "CARE result layer"}
          aria-describedby={layerDescription}
          value={field}
          disabled={reading}
          onChange={(event) => void readPlane(event.target.value as CareLayerField, index)}
        >
          {Object.entries(names).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="intensity-result-plane">
        <span>Source Z</span>
        <select
          aria-label={embryo ? "Source Z plane" : "CARE source Z plane"}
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
      </label>
      <small id={layerDescription}>
        {field === "raw"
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
