import { useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { CircleCheck, FolderOutput, LoaderCircle } from "lucide-react";
import {
  checkedImageConversionPlan, checkedImageConversionReceipt,
  type ImageConversionPlan, type ImageConversionReceipt, type ImageFormat,
} from "../shared/image-conversion";
import type { ResearchDimensions, ResearchSource } from "../shared/research-contracts";
import { sanitizeRendererError } from "./ContextHelp";
import { ResearchVendorPanel } from "./ResearchVendorPanel";
import "./ImageConversionPanel.css";

type Props = ComponentProps<typeof ResearchVendorPanel> & { source: ResearchSource | null };
type Compression = "auto" | "fast" | "compact";
type Preparation = { plan: ImageConversionPlan } | { issue: string };
type VerifiedCopy = { receipt: ImageConversionReceipt; previous?: ImageFormat };
const formats = { "ome-tiff": "OME-TIFF", "ome-zarr": "OME-Zarr" };

function size(bytes: number, minimum = false) {
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  const power = Math.min(units.length - 1, Math.floor(Math.log2(bytes) / 10));
  const value = bytes / 1024 ** power;
  // Round the planned budget up to the displayed precision.
  return (minimum ? Math.ceil(value * 100) / 100 : value).toLocaleString(undefined,
    { maximumFractionDigits: 2 }) + " " + units[power];
}

function sourceIssue(source: ResearchSource | null) {
  if (!source) return "Select an image in the study, or choose a vendor file.";
  if (source.locator_state) return "Relink this image to the exact source file before converting it.";
  if (source.source_kind === "medical" || source.source_kind === "whole_slide")
    return "Choose a scalar microscopy image. Whole slides and medical series have separate export workflows.";
  const { dimensions, sample_semantics, palette } = source.metadata;
  if (sample_semantics !== "none" || palette || (dimensions?.s ?? 1) !== 1)
    return "Choose a scalar image. This converter keeps acquisition channels separate and cannot expand palettes or RGB samples.";
  if (!dimensions || ![dimensions.t, dimensions.c, dimensions.z, dimensions.y, dimensions.x]
    .every(n => Number.isSafeInteger(n) && n > 0)) return "The full image dimensions are unavailable. Reopen the source to check its grid.";
  return null;
}

export function ImageConversionPanel({ source, mode, setMode, ...props }: Props & {
  mode: "study" | "vendor";
  setMode: (mode: "study" | "vendor") => void;
}) {
  const issue = sourceIssue(source);
  const dims = source?.metadata.dimensions;
  const identity = JSON.stringify([props.snapshot.project.project_id, source?.id, source?.sha256,
    source?.metadata.selected_series, dims?.t, dims?.c, dims?.z, dims?.y, dims?.x, source?.metadata.channel_dtypes]);
  return <div className="image-conversion">
    <div className="image-conversion__modes" role="group" aria-label="Conversion input">
      <button type="button" aria-pressed={mode === "study"} disabled={props.busy}
        onClick={() => setMode("study")}>Study image</button>
      <button type="button" aria-pressed={mode === "vendor"} disabled={props.busy}
        onClick={() => setMode("vendor")}>Vendor file</button>
    </div>
    {mode === "study" ? <section className="research-panel image-conversion__study">
      <h2>Convert image format</h2>
      {issue || !source || !dims ? <p>{issue}</p> :
        <StudyConversion key={identity} source={source} dims={dims} {...props} />}
    </section> : <ResearchVendorPanel key={props.snapshot.project.project_id} {...props} />}
  </div>;
}

function SourceGrid({ source, dims, dtype }: { source: ResearchSource; dims: ResearchDimensions; dtype: string | null }) {
  const { channel_names, physical_calibration: cal, timing, levels } = source.metadata;
  const calibrated = cal?.axes && cal.unit && cal.spacing && cal.axes.length === cal.spacing.length &&
    cal.spacing.every(v => Number.isFinite(v) && v > 0);
  return <div className="image-conversion__grid">
    <strong>{source.name}</strong>
    <p>{dims.x.toLocaleString()} × {dims.y.toLocaleString()} px{dtype && ", " + dtype}</p>
    <dl className="image-conversion__dimensions">
      <div><dt>Time points</dt><dd>{dims.t.toLocaleString()}</dd></div>
      <div><dt>Channels</dt><dd>{dims.c.toLocaleString()}</dd></div>
      <div><dt>Z slices</dt><dd>{dims.z.toLocaleString()}</dd></div>
    </dl>
    <details>
      <summary>Channels and calibration</summary>
      <div className="image-conversion__facts">
        <p className="image-conversion__channels">{channel_names?.length === dims.c ? channel_names.join(", ") : "Channel labels unavailable"}</p>
        <p>{calibrated ? Array.from(cal.axes!).map((axis, i) =>
          axis + " " + cal.spacing![i] + " " + cal.unit).join(", ") : "Physical spacing unavailable"}</p>
        {timing?.uniform_interval && Number.isFinite(timing.uniform_interval) && timing.uniform_interval > 0 && timing.interval_unit ?
          <p>Time interval {timing.uniform_interval} {timing.interval_unit}</p> :
          dims.t > 1 && <p>No uniform time interval reported</p>}
        {levels && levels.length > 1 && <p>Only full resolution is copied from the {levels.length} levels.</p>}
      </div>
    </details>
  </div>;
}

function VerifiedOutput({ copy }: { copy: VerifiedCopy }) {
  const { receipt, previous } = copy;
  return <div className="image-conversion__verified">
    <div role="status">
      <strong><CircleCheck aria-hidden="true" size={16} />Conversion verified</strong>
      <p>{receipt.artifact} ({size(receipt.bytes)}) and conversion.json were saved together.</p>
      {previous && <p>Pixel hashes match the previous {formats[previous]} copy.</p>}
    </div>
    <details>
      <summary>Verification details</summary>
      <dl className="image-conversion__facts">
        <div><dt>Grid ({receipt.axes})</dt><dd>{receipt.shape.join(" × ")}, {receipt.dtype}</dd></div>
        <div><dt>Image size</dt><dd>{receipt.bytes.toLocaleString()} bytes</dd></div>
        <div><dt>Pixel SHA-256</dt><dd><code>{receipt.pixel_sha256}</code></dd></div>
        <div><dt>{receipt.format === "ome-tiff" ? "File" : "Store manifest"} SHA-256</dt>
          <dd><code>{receipt.output_sha256}</code></dd></div>
      </dl>
    </details>
  </div>;
}

function StudyConversion({ source, dims, api, busy, onBusyChange, report }:
  Props & { source: ResearchSource; dims: ResearchDimensions }) {
  const types = new Set(source.metadata.channel_dtypes);
  const dtype = types.size === 1 ? source.metadata.channel_dtypes![0] : null;
  const tiffCompatible = !!dtype && /^(u?int(8|16|32)|float(32|64))$/.test(dtype);
  const [format, setFormat] = useState<ImageFormat>(tiffCompatible ? "ome-tiff" : "ome-zarr");
  const [compression, setCompression] = useState<Compression>("auto");
  const [preparation, setPreparation] = useState<Preparation | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [copy, setCopy] = useState<VerifiedCopy | null>(null);
  const [running, setRunning] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const previous = useRef<ImageConversionReceipt | null>(null);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  const binding = useMemo(() => ({ source_id: source.id, source_sha256: source.sha256, format }),
    [source.id, source.sha256, format]);
  const shape = useMemo(() => [dims.t, dims.c, dims.z, dims.y, dims.x], [dims.t, dims.c, dims.z, dims.y, dims.x]);
  const issue = !api.convertStudyImage ? "This desktop build cannot convert study images."
    : types.size > 1 ? "The channels have different pixel types. One lossless image requires a single type."
    : !dtype || !/^(u?int(8|16|32|64)|float(16|32|64))$/.test(dtype) ? "Choose an image with a supported numeric pixel type."
    : format === "ome-tiff" && !tiffCompatible ? "Choose OME-Zarr to preserve " + dtype + " values." : null;
  const planImage = api.planStudyImage;
  const suspended = busy && !running;
  useEffect(() => {
    if (!planImage || issue || suspended) return;
    let current = true;
    setPreparation(null);
    // StrictMode replays effects before the next microtask. Send only the live request.
    void Promise.resolve().then(async () => {
      if (!current) return;
      try {
        const result = await planImage(binding);
        if (!current) return;
        const plan = checkedImageConversionPlan(result, binding);
        if (plan.dtype !== dtype || !shape.every((n, i) => plan.shape[i] === n)) {
          setPreparation({ issue: "The image has changed. Check the selected series and try again." });
        } else setPreparation({ plan });
      } catch (error) {
        if (current) setPreparation({ issue: error instanceof Error && error.message
          ? sanitizeRendererError(error.message) : "Could not check this conversion." });
      }
    });
    return () => { current = false; };
  }, [binding, dtype, shape, attempt, issue, planImage, suspended]);

  const plan = preparation && "plan" in preparation ? preparation.plan : null;
  const disabled = busy || running;
  const ready = !disabled && !issue && (!planImage || !!plan);
  const clear = () => { setCopy(null); setCancelled(false); };
  const convert = async () => {
    if (!api.convertStudyImage || !ready) return;
    clear();
    setRunning(true);
    onBusyChange(true);
    try {
      const result = await report(async () => {
        const response = await api.convertStudyImage!({
          ...binding, ...(planImage && compression !== "auto" ? { compression } : {}),
        });
        if (response === null) return null;
        const receipt = checkedImageConversionReceipt(response, format);
        if (receipt.dtype !== dtype || !shape.every((n, i) => receipt.shape[i] === n))
          throw new Error("The saved grid differs from the source. Inspect the destination before retrying.");
        if (previous.current && previous.current.pixel_sha256 !== receipt.pixel_sha256)
          throw new Error("Pixel hashes differ between copies of this series. Inspect both conversion.json files before using them.");
        return receipt;
      }, "Could not convert this study image.");
      if (!mounted.current || result === undefined) return;
      if (result === null) setCancelled(true);
      else {
        setCopy({ receipt: result, previous: previous.current?.format });
        previous.current = result;
      }
    } finally {
      if (mounted.current) setRunning(false);
      onBusyChange(false);
    }
  };

  const tiff = format === "ome-tiff";
  const codec = tiff ? "Deflate" : "zlib";
  return <>
    <SourceGrid source={source} dims={dims} dtype={dtype} />
    <div className="image-conversion__options">
      <label>Output format<select value={format} disabled={disabled} onChange={e => {
        if (e.target.value === format) return;
        clear(); setPreparation(null); setFormat(e.target.value as ImageFormat);
      }}>
        <option value="ome-tiff">OME-TIFF</option><option value="ome-zarr">OME-Zarr</option>
      </select></label>
      <p>{plan?.bigtiff ? "A tiled BigTIFF file. Check that the receiving tool supports BigTIFF." :
        tiff ? "One tiled file for tools such as Fiji." : "A local, chunked store for reading regions."}</p>
      {planImage && <label>Lossless compression<select value={compression} disabled={disabled}
        onChange={e => { clear(); setCompression(e.target.value as Compression); }}>
        <option value="auto">Automatic</option>
        <option value="fast">Fast</option>
        <option value="compact">Compact</option>
      </select></label>}
    </div>
    {issue ? <p role="status">{issue}</p> : planImage && preparation && "issue" in preparation ?
      <div className="image-conversion__issue">
        <p role="alert">{preparation.issue}</p>
        <button type="button" disabled={disabled} onClick={() => setAttempt(n => n + 1)}>Check again</button>
      </div> : planImage && !plan ?
        <p role="status">{suspended ? "Waiting for the current study task…" : "Checking output requirements…"}</p> :
      <div className="image-conversion__plan">
        {plan && <dl>
          <div><dt>Uncompressed pixels</dt><dd>{size(plan.raw_bytes)}</dd></div>
          <div><dt>Estimated space needed</dt><dd title={plan.required_free_bytes.toLocaleString() + " bytes"}>
            {size(plan.required_free_bytes, true)}</dd></div>
        </dl>}
        <details>
          <summary>What the copy includes</summary>
          <div className="image-conversion__facts">
            <p>All channels, Z slices and time points at full resolution. Loci reopens the copy and checks every pixel.</p>
            {plan && <p>{plan.bigtiff ? "BigTIFF" : tiff ? "TIFF" : "OME-NGFF 0.4, Zarr v2"}, {plan.blocks.toLocaleString()} {tiff ? "tile" : "chunk"}{plan.blocks !== 1 && "s"} of {plan.block_yx[1]} × {plan.block_yx[0]} px.
              {" "}{compression === "auto" ? "Default " + codec + " compression." :
                codec + " compression at level " + (compression === "fast" ? "1." : "9.")}
              {" "}Loci checks free space on the selected drive before writing.
              {!tiff && " The estimate allows 4 KiB per allocation unit. Larger units can increase space per chunk."}</p>}
            <p>Keep conversion.json with the image for its fingerprints, channel labels, recognized timing, stage positions and grid transforms.</p>
            <p>Other levels, vendor tags, display edits and study results stay with the original files.</p>
          </div>
        </details>
      </div>}
    <button type="button" className="research-primary" aria-live="polite" aria-busy={running} disabled={!ready} onClick={() => void convert()}>
      {running ? <LoaderCircle className="image-conversion__working" aria-hidden="true" /> : <FolderOutput aria-hidden="true" />}
      {running ? "Converting and verifying…" : "Convert image…"}
    </button>
    {cancelled && <p role="status">Conversion cancelled.</p>}
    {copy && <VerifiedOutput copy={copy} />}
  </>;
}
