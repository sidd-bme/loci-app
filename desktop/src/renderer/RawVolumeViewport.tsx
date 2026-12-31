import { Slider } from "./Slider";
import { normalizeVolumeBytes, validateStrictBase64, volumeByteDigest, VOLUME_SCALAR_ENCODINGS as TYPE_INFO } from "./volume-bytes";
import "@kitware/vtk.js/Rendering/Profiles/Volume";
import "@kitware/vtk.js/Rendering/Profiles/Geometry";
import vtkDataArray from "@kitware/vtk.js/Common/Core/DataArray";
import vtkImageData from "@kitware/vtk.js/Common/DataModel/ImageData";
import vtkPolyData from "@kitware/vtk.js/Common/DataModel/PolyData";
import vtkActor from "@kitware/vtk.js/Rendering/Core/Actor";
import vtkMapper from "@kitware/vtk.js/Rendering/Core/Mapper";
import vtkCoordinate from "@kitware/vtk.js/Rendering/Core/Coordinate";
import vtkPiecewiseFunction from "@kitware/vtk.js/Common/DataModel/PiecewiseFunction";
import vtkPlane from "@kitware/vtk.js/Common/DataModel/Plane";
import vtkMouseCameraTrackballPanManipulator from "@kitware/vtk.js/Interaction/Manipulators/MouseCameraTrackballPanManipulator";
import vtkMouseCameraTrackballRotateManipulator from "@kitware/vtk.js/Interaction/Manipulators/MouseCameraTrackballRotateManipulator";
import vtkMouseCameraTrackballZoomManipulator from "@kitware/vtk.js/Interaction/Manipulators/MouseCameraTrackballZoomManipulator";
import vtkInteractorStyleManipulator from "@kitware/vtk.js/Interaction/Style/InteractorStyleManipulator";
import vtkOrientationMarkerWidget from "@kitware/vtk.js/Interaction/Widgets/OrientationMarkerWidget";
import { Corners } from "@kitware/vtk.js/Interaction/Widgets/OrientationMarkerWidget/Constants";
import vtkAxesActor from "@kitware/vtk.js/Rendering/Core/AxesActor";
import type vtkCamera from "@kitware/vtk.js/Rendering/Core/Camera";
import vtkColorTransferFunction from "@kitware/vtk.js/Rendering/Core/ColorTransferFunction";
import vtkImageMapper from "@kitware/vtk.js/Rendering/Core/ImageMapper";
import { SlicingMode } from "@kitware/vtk.js/Rendering/Core/ImageMapper/Constants";
import vtkImageSlice from "@kitware/vtk.js/Rendering/Core/ImageSlice";
import vtkVolume from "@kitware/vtk.js/Rendering/Core/Volume";
import vtkVolumeMapper from "@kitware/vtk.js/Rendering/Core/VolumeMapper";
import { BlendMode } from "@kitware/vtk.js/Rendering/Core/VolumeMapper/Constants";
import vtkGenericRenderWindow from "@kitware/vtk.js/Rendering/Misc/GenericRenderWindow";
import { createPortal } from "react-dom";
import { type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type RefObject, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import type { VolumeFigureExportReceipt, VolumeFigureExportRequest, VolumeFigurePayloadRecord, VolumeLevelZeroIndexTransform } from "../shared/research-contracts";
import { validateVolumeFocusGeometry, validateVolumeLevelZeroSampling, volumeLevelZeroGeometry,
  worldAtVolumeIndex } from "../shared/volume-coordinate-mapping";
import { HistogramPlot, type HistogramRecord } from "./DisplayHistogram";
import { buildRawVolumeHistograms, type RawVolumeHistogramRecord } from "./raw-volume-histogram";
import { ArrowLeftRight, ChevronDown, Grid2X2, Maximize2, Minimize2, Box, RotateCcw, SlidersHorizontal } from "lucide-react";
import { VolumeContactPanel, type CorrectionOutline, type PendingCorrection, type StrokeController } from "./VolumeContactPanel";
import { VolumeRegionPanel, type RegionExecute } from "./VolumeRegionPanel";
import type { VolumeRegion } from "./volume-region";
import { MprSlicePane } from "./MprSlicePane";
import { indexToWorld, mprPlanes, sourceGridPlanes, worldToIndex, type MprScalars, type Vec3 } from "./mpr-reslice";
import { orientToSourcePlane, panVolumeCamera, wheelZoomFactor, zoomVolumeCamera } from "./volume-camera";
import { VolumeWorkspaceControls } from "./VolumeWorkspaceControls";
import { labelBoundaryMesh, labelGeometry, mprCanvasSignature, pickLabelRay, verifyVolumeLabels, wholeResultLabelPayload, type VolumeLabelPayload, type VolumeLabelRegion, type VerifiedVolumeLabels, type VolumeLabelStyle } from "./volume-label-display";
import type { VolumeSceneAdapter, VolumeViewState, VolumeSceneSnapshot, VolumePane } from "./volume-scene-types";
import { configureVolumeChannelColorMix, VOLUME_AVERAGE_PROJECTION_ALGORITHM, VOLUME_CHANNEL_COMPOSITING_ALGORITHM } from "./volume-channel-mix";
import { applyVolumeDisplayChannels, volumeDisplayChannels, type VolumeDisplayControls } from "./raw-volume-display";
import { disposeVolumeRenderWindow } from "./dispose-volume-render-window";
import "./RawVolumeViewport.css";

export type RawVolumeScalarType =
  | "uint8"
  | "int8"
  | "uint16"
  | "int16"
  | "uint32"
  | "int32"
  | "float32";

export type RawVolumeComponent = {
  channel_index: number;
  name: string;
  color_rgb: [number, number, number];
  window: { low: number; high: number; gamma: number };
  opacity: number;
  visible: boolean;
  opacity_points: [number, number][];
  provenance: Record<string, string>;
};

export type RawVolumePayload = {
  schema_version: 1;
  role: "whole-volume-context" | "level-zero-focus" | "native-detail-focus";
  source_id: string;
  source_sha256: string;
  source_identity?: string;
  t: number;
  level: number;
  dimensions_xyz: [number, number, number];
  native_level_dimensions_xyz: [number, number, number];
  source_dimensions_xyz: [number, number, number];
  source_extent_xyzxyz: [number, number, number, number, number, number];
  origin_xyz: [number, number, number];
  spacing_xyz: [number, number, number];
  direction_3x3: [number, number, number, number, number, number, number, number, number];
  affine_4x4: number[][];
  unit: "pixel" | "nm" | "um" | "mm" | "m";
  frame: "image" | "RAS" | "LPS";
  scalar_type: RawVolumeScalarType;
  source_dtypes: string[];
  encoding_basis: string;
  interleave: "voxel-major";
  components: RawVolumeComponent[];
  data_base64?: string;
  data_bytes?: Uint8Array;
  data_sha256: string;
  byte_length: number;
  sampling: {
    method: string;
    source_indices_xyz: [number[], number[], number[]];
    level_zero_indices_xyz: [number[], number[], number[]];
    level_zero_index_transform?: VolumeLevelZeroIndexTransform;
    aggregate_budget_bytes: number;
    estimated_aggregate_bytes: number;
  };
  refinement?: {
    available: boolean;
    maximum_target_long_axis: number;
    focus_supported: boolean;
  };
};

export type RawVolumeResponse = {
  schema_version: 1;
  context: RawVolumePayload;
  focus: RawVolumePayload | null;
};

export type RawVolumeOpeningRenderStatus =
  | { kind: "painted"; volume: RawVolumeResponse }
  | { kind: "failed" };

export type RawVolumeRefinementRequest = {
  target_long_axis: number;
  focus_region_xyzxyz?: [number, number, number, number, number, number];
};

type CameraSnapshot = {
  position: Vec3;
  focalPoint: Vec3;
  viewUp: Vec3;
  parallelProjection: boolean;
  parallelScale: number;
  viewAngle: number;
};

type ExtentCamera = {
  key: string;
  fitted: CameraSnapshot;
  pose: CameraSnapshot;
};

type VolumeCameras = {
  binding: string;
  context: ExtentCamera | null;
  focus: ExtentCamera | null;
};

function readVolumeCamera(camera: vtkCamera): CameraSnapshot {
  return {
    position: [...camera.getPosition()] as Vec3,
    focalPoint: [...camera.getFocalPoint()] as Vec3,
    viewUp: [...camera.getViewUp()] as Vec3,
    parallelProjection: camera.getParallelProjection(),
    parallelScale: camera.getParallelScale(),
    viewAngle: camera.getViewAngle(),
  };
}

function restoreVolumeCamera(camera: vtkCamera, pose: CameraSnapshot) {
  camera.setPosition(...pose.position);
  camera.setFocalPoint(...pose.focalPoint);
  camera.setViewUp(...pose.viewUp);
  camera.setParallelProjection(pose.parallelProjection);
  camera.setParallelScale(pose.parallelScale);
  camera.setViewAngle(pose.viewAngle);
}

function focusCameraKey(payload: RawVolumePayload): string {
  return JSON.stringify([
    payload.source_extent_xyzxyz, payload.dimensions_xyz, payload.affine_4x4,
  ]);
}

const sceneKey = (value: unknown): string => JSON.stringify(value, (_key, v) =>
  v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v);
const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));

function verifiedOverviewKey(payload: RawVolumePayload): string {
  // Snapshot the verified digest and all sampling, binding, geometry and
  // display metadata. The refinement hint does not change the VTK inputs.
  return sceneKey({ ...payload, data_base64: undefined, data_bytes: undefined, refinement: undefined });
}

function displayMemory(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${Math.round(bytes / 1024)} KiB`;
  return `${Number((bytes / 1024 ** 2).toFixed(1))} MiB`;
}

type Props = {
  contactHost?: HTMLElement | null;
  regionExecute?: RegionExecute;
  onVolumeCorrected?: (id: string, revision: string) => void;
  externalDisplay?: VolumeDisplayControls;
  sourceChannels?: {
    names: string[];
    requested?: number[];
    disabled: boolean;
    onVisibility: (channel: number, visible: boolean) => void;
  };
  onDisplayChange?: (display: VolumeDisplayControls) => void;
  volume: RawVolumeResponse | null;
  loading?: boolean;
  error?: string | null;
  onRequestRefinement?: (request: RawVolumeRefinementRequest) => void;
  onExportFigure?: (request: VolumeFigureExportRequest) => Promise<VolumeFigureExportReceipt | null>;
  labelPayload?: VolumeLabelPayload | null;
  labelResult?: { result_id: string; revision_hash: string; name: string; region?: VolumeLabelRegion } | null;
  labelsLoading?: boolean;
  labelsError?: string | null;
  selectedLabel?: number | null;
  onSelectLabel?: (label: number | null) => void;
  onCorrectLabel?: (label: number, localZ: number) => void;
  sceneHandleRef?: RefObject<VolumeSceneAdapter | null>;
  onSceneChange?: () => void;
  onOpeningVolumeRender?: (status: RawVolumeOpeningRenderStatus) => void;
  locateRequest?: number;
};

type TransferState = RawVolumeComponent & { opacity: number; visible: boolean };

export type VolumeRenderMode = "blend" | "normal_shading" | "mip" | "average" | "minip";

export const RENDER_MODE_DETAILS: Record<VolumeRenderMode, {
  label: string;
  title: string;
  blendMode: number;
  shade: boolean;
}> = {
  blend: {
    label: "Blend",
    title: "Alpha-composited volumetric emission-absorption rendering (unshaded)",
    blendMode: BlendMode.COMPOSITE_BLEND,
    shade: false,
  },
  normal_shading: {
    label: "Normal Shading",
    title: "Directional surface normal lighting (Phong shading) computed from volume gradients",
    blendMode: BlendMode.COMPOSITE_BLEND,
    shade: true,
  },
  mip: {
    label: "MIP",
    title: "Maximum Intensity Projection — brightest voxel along each ray",
    blendMode: BlendMode.MAXIMUM_INTENSITY_BLEND,
    shade: false,
  },
  average: {
    label: "Average",
    title: "Average Intensity Projection — X-ray-like transmission mean along each ray",
    blendMode: BlendMode.AVERAGE_INTENSITY_BLEND,
    shade: false,
  },
  minip: {
    label: "MinIP",
    title: "Minimum Intensity Projection — darkest voxel along each ray",
    blendMode: BlendMode.MINIMUM_INTENSITY_BLEND,
    shade: false,
  },
};

/** Convert 10–100 quality slider to ray sampling factor (quality 10: 2.5x spacing, quality 50: 1.0x spacing, quality 100: 0.35x spacing). */
export function qualityToSamplingFactor(quality: number): number {
  const clamped = Math.max(10, Math.min(100, quality));
  if (clamped <= 50) {
    const t = (clamped - 10) / 40;
    return 2.5 - t * 1.5;
  }
  const t = (clamped - 50) / 50;
  return 1.0 - t * 0.65;
}

const MAX_SCALAR_BYTES = 64 * 1024 * 1024;
const MAX_AGGREGATE_BYTES = 128 * 1024 * 1024;
const MAX_FIGURE_EDGE = 8192;
const MAX_FIGURE_PIXELS = 16 * 1024 * 1024;

function finiteVector(value: unknown, count: number, positive = false): value is number[] {
  return (
    Array.isArray(value) &&
    value.length === count &&
    value.every((item) =>
      typeof item === "number" && Number.isFinite(item) && (!positive || item > 0)
    )
  );
}

const VOLUME_ROLES = ["whole-volume-context", "level-zero-focus", "native-detail-focus"] as const;
const VOLUME_FRAMES = ["image", "RAS", "LPS"] as const;
const VOLUME_UNITS = ["pixel", "nm", "um", "mm", "m"] as const;

export function validateRawVolumePayload(payload: RawVolumePayload): void {
  if (payload.schema_version !== 1 || payload.interleave !== "voxel-major") {
    throw new Error("Unsupported raw-volume payload schema.");
  }
  if (!VOLUME_ROLES.includes(payload.role) || !VOLUME_FRAMES.includes(payload.frame) ||
      !VOLUME_UNITS.includes(payload.unit) || !Number.isInteger(payload.level) || payload.level < 0) {
    throw new Error("Raw-volume role, frame, unit, or level is invalid.");
  }
  if (
    !finiteVector(payload.dimensions_xyz, 3, true) ||
    payload.dimensions_xyz.some((value) => !Number.isInteger(value)) ||
    payload.dimensions_xyz[2] < 2
  ) {
    throw new Error("Raw-volume dimensions must be positive XYZ integers with at least two Z planes.");
  }
  if (
    !finiteVector(payload.native_level_dimensions_xyz, 3, true) ||
    !finiteVector(payload.source_dimensions_xyz, 3, true) ||
    payload.native_level_dimensions_xyz.some((value) => !Number.isInteger(value)) ||
    payload.source_dimensions_xyz.some((value) => !Number.isInteger(value)) ||
    !finiteVector(payload.source_extent_xyzxyz, 6) ||
    payload.source_extent_xyzxyz.some((value) => !Number.isInteger(value))
  ) {
    throw new Error("Raw-volume source dimensions or extent are invalid.");
  }
  if (payload.native_level_dimensions_xyz.some((value, axis) => value > payload.source_dimensions_xyz[axis])) {
    throw new Error("Raw-volume native dimensions exceed the level-zero source.");
  }
  for (let axis = 0; axis < 3; axis += 1) {
    const low = payload.source_extent_xyzxyz[axis * 2];
    const high = payload.source_extent_xyzxyz[axis * 2 + 1];
    if (low < 0 || low > high || high >= payload.native_level_dimensions_xyz[axis]) {
      throw new Error("Raw-volume source extent is outside its native level.");
    }
    if (payload.role === "whole-volume-context" &&
        (low !== 0 || high !== payload.native_level_dimensions_xyz[axis] - 1)) {
      throw new Error("Whole-volume context does not cover its complete native level.");
    }
  }
  if (payload.role !== "whole-volume-context" &&
      (payload.level !== 0 || payload.native_level_dimensions_xyz.some(
        (value, axis) => value !== payload.source_dimensions_xyz[axis],
      ))) {
    throw new Error("Raw-volume focus must use level-zero source coordinates.");
  }
  if (!finiteVector(payload.origin_xyz, 3) || !finiteVector(payload.spacing_xyz, 3, true)) {
    throw new Error("Raw-volume origin and spacing are invalid.");
  }
  if (!finiteVector(payload.direction_3x3, 9)) {
    throw new Error("Raw-volume direction is invalid.");
  }
  if (
    !Array.isArray(payload.affine_4x4) ||
    payload.affine_4x4.length !== 4 ||
    payload.affine_4x4.some((row) => !finiteVector(row, 4)) ||
    payload.affine_4x4[3].some((value, index) => value !== (index === 3 ? 1 : 0))
  ) {
    throw new Error("Raw-volume affine is invalid.");
  }
  for (let column = 0; column < 3; column += 1) {
    for (let row = 0; row < 3; row += 1) {
      const expectedBasis = payload.direction_3x3[column * 3 + row] * payload.spacing_xyz[column];
      if (Math.abs(payload.affine_4x4[row][column] - expectedBasis) > 1e-7) {
        throw new Error("Raw-volume affine disagrees with direction and spacing.");
      }
    }
    if (Math.abs(payload.affine_4x4[column][3] - payload.origin_xyz[column]) > 1e-7) {
      throw new Error("Raw-volume affine disagrees with its origin.");
    }
  }
  const direction = payload.direction_3x3;
  for (let column = 0; column < 3; column += 1) {
    for (let other = 0; other < 3; other += 1) {
      let dot = 0;
      for (let row = 0; row < 3; row += 1) dot += direction[column * 3 + row] * direction[other * 3 + row];
      if (Math.abs(dot - (column === other ? 1 : 0)) > 1e-5) {
        throw new Error("Raw-volume direction must be orthonormal.");
      }
    }
  }
  if (!TYPE_INFO[payload.scalar_type] || !Number.isInteger(payload.byte_length)) {
    throw new Error("Raw-volume scalar encoding is invalid.");
  }
  if (!Array.isArray(payload.components) || payload.components.length < 1 || payload.components.length > 4) {
    throw new Error("Raw-volume payloads require one to four components.");
  }
  if (!/^[0-9a-f]{64}$/.test(payload.source_sha256)) {
    throw new Error("Raw-volume source fingerprint is invalid.");
  }
  const samplingAxes = [payload.sampling.source_indices_xyz, payload.sampling.level_zero_indices_xyz];
  if (samplingAxes.some((axes) => !Array.isArray(axes) || axes.length !== 3)) {
    throw new Error("Raw-volume sampling coordinates are invalid.");
  }
  samplingAxes.forEach((axes, coordinateLevel) => {
    axes.forEach((indices, axis) => {
      const nativeLow = payload.source_extent_xyzxyz[axis * 2];
      const nativeHigh = payload.source_extent_xyzxyz[axis * 2 + 1];
      const maximum = (coordinateLevel === 0
        ? payload.native_level_dimensions_xyz
        : payload.source_dimensions_xyz)[axis] - 1;
      if (
        !Array.isArray(indices) ||
        indices.length !== payload.dimensions_xyz[axis] ||
        indices.some((value) => !Number.isSafeInteger(value) || value < 0 || value > maximum) ||
        indices.some((value, index) => index > 0 && value <= indices[index - 1]) ||
        (coordinateLevel === 0 && (indices[0] !== nativeLow || indices.at(-1) !== nativeHigh))
      ) {
        throw new Error("Raw-volume sampling coordinates are invalid.");
      }
    });
  });
  validateVolumeLevelZeroSampling(payload);
  const [itemSize] = TYPE_INFO[payload.scalar_type];
  const expected = payload.dimensions_xyz.reduce((total, value) => total * value, 1) * payload.components.length * itemSize;
  if (payload.byte_length !== expected || expected > MAX_SCALAR_BYTES) {
    throw new Error("Raw-volume byte length violates the bounded payload contract.");
  }
  const minimumAggregate = Math.ceil(expected * (3 + 4 / 3));
  if (
    !Number.isInteger(payload.sampling.aggregate_budget_bytes) ||
    !Number.isInteger(payload.sampling.estimated_aggregate_bytes) ||
    payload.sampling.aggregate_budget_bytes > MAX_AGGREGATE_BYTES ||
    payload.sampling.estimated_aggregate_bytes < minimumAggregate ||
    payload.sampling.estimated_aggregate_bytes > payload.sampling.aggregate_budget_bytes
  ) {
    throw new Error("Raw-volume aggregate memory accounting is invalid.");
  }
  if (!/^[0-9a-f]{64}$/.test(payload.data_sha256)) {
    throw new Error("Raw-volume data identity or base64 encoding is invalid.");
  }
  if (payload.data_bytes !== undefined) {
    if (!(payload.data_bytes instanceof Uint8Array)) {
      throw new Error("Raw-volume data identity or base64 encoding is invalid.");
    }
    if (payload.data_bytes.byteLength !== expected) {
      throw new Error("Raw-volume byte length violates the bounded payload contract.");
    }
  } else {
    validateStrictBase64(payload.data_base64 as string, expected);
  }
  for (const component of payload.components) {
    if (
      !finiteVector(component.color_rgb, 3) ||
      component.color_rgb.some((value) => value < 0 || value > 1) ||
      !Number.isFinite(component.window.low) ||
      !Number.isFinite(component.window.high) ||
      component.window.high <= component.window.low ||
      !Number.isFinite(component.window.gamma) ||
      component.window.gamma < 0.1 ||
      component.window.gamma > 10 ||
      !Number.isFinite(component.opacity) ||
      component.opacity < 0 ||
      component.opacity > 1
    ) {
      throw new Error("A raw-volume channel transfer mapping is invalid.");
    }
  }
}

export function validateRawVolumeResponse(response: RawVolumeResponse): void {
  if (response.schema_version !== 1) throw new Error("Unsupported raw-volume response schema.");
  validateRawVolumePayload(response.context);
  if (response.context.role !== "whole-volume-context") {
    throw new Error("Raw-volume response requires a whole-volume context.");
  }
  if (!response.focus) return;
  validateRawVolumePayload(response.focus);
  if (
    response.context.sampling.estimated_aggregate_bytes +
      response.focus.sampling.estimated_aggregate_bytes >
    MAX_AGGREGATE_BYTES
  ) {
    throw new Error("Combined context and focus exceed the raw-volume memory budget.");
  }
  if (
    response.context.role !== "whole-volume-context" ||
    response.focus.role === "whole-volume-context" ||
    response.focus.source_id !== response.context.source_id ||
    response.focus.source_sha256 !== response.context.source_sha256 ||
    response.focus.t !== response.context.t ||
    response.focus.frame !== response.context.frame ||
    response.focus.unit !== response.context.unit ||
    response.focus.source_dimensions_xyz.some(
      (value, axis) => value !== response.context.source_dimensions_xyz[axis],
    ) ||
    response.focus.direction_3x3.some(
      (value, index) => Math.abs(value - response.context.direction_3x3[index]) > 1e-5,
    ) ||
    response.focus.components.map((value) => value.channel_index).join(",") !==
      response.context.components.map((value) => value.channel_index).join(",")
  ) {
    throw new Error("Raw-volume focus is not bound to its whole-volume context.");
  }
  validateVolumeFocusGeometry(response.context, response.focus);
}

function decodeScalars(payload: RawVolumePayload) {
  // validateRawVolumeResponse checked dimensions, budget and encoding before decoding.
  const bytes = normalizeVolumeBytes(payload);
  const [, construct] = TYPE_INFO[payload.scalar_type];
  return { bytes, values: construct(bytes.buffer) };
}

function histogramBinding(payload: RawVolumePayload): string {
  return JSON.stringify([
    payload.source_id,
    payload.source_sha256,
    payload.data_sha256,
    payload.role,
    payload.t,
    payload.level,
    payload.dimensions_xyz,
    payload.scalar_type,
    payload.components.map(({ channel_index, name }) => [channel_index, name]),
  ]);
}

function asHistogramRecord(record: RawVolumeHistogramRecord): HistogramRecord {
  return {
    component: record.channel_index,
    label: record.label,
    units: record.units,
    dtype: record.dtype,
    sample_count: record.sample_count,
    min: record.min,
    max: record.max,
    bin_range: record.bin_range,
    counts: record.counts,
    percentile_1: record.percentile_1,
    percentile_99: record.percentile_99,
  };
}


export function createRawVolumeTransferFunctions(component: TransferState, colorMode: "constant" | "intensity" | "volume") {
  const color = vtkColorTransferFunction.newInstance();
  const opacity = vtkPiecewiseFunction.newInstance();
  const { low, high, gamma } = component.window;
  const isGrayscale = component.color_rgb.every((val) => Math.abs(val - component.color_rgb[0]) < 0.05);

  if (colorMode === "volume") {
    const baseColor = component.color_rgb;
    if (isGrayscale) {
      color.addRGBPoint(low, 0.04, 0.04, 0.04);
      for (let step = 1; step <= 4; step += 1) {
        const output = step / 4;
        const sourceFraction = output ** gamma;
        const value = low + sourceFraction * (high - low);
        const level = 0.04 + 0.96 * output;
        color.addRGBPoint(value, level, level, level);
      }
    } else {
      color.addRGBPoint(low, baseColor[0] * 0.15, baseColor[1] * 0.15, baseColor[2] * 0.15);
      for (let step = 1; step <= 4; step += 1) {
        const output = step / 4;
        const sourceFraction = output ** gamma;
        const value = low + sourceFraction * (high - low);
        const intensity = 0.25 + 0.75 * output;
        color.addRGBPoint(value, baseColor[0] * intensity, baseColor[1] * intensity, baseColor[2] * intensity);
      }
    }

    opacity.addPoint(low, 0);
    for (let step = 1; step <= 4; step += 1) {
      const output = step / 4;
      const sourceFraction = output ** gamma;
      const value = low + sourceFraction * (high - low);
      const stepOpacity = (output ** 1.8) * component.opacity * 0.60;
      opacity.addPoint(value, stepOpacity);
    }
  } else {
    color.addRGBPoint(low, ...component.color_rgb.map((value) => colorMode === "constant" ? value : 0) as [number, number, number]);
    opacity.addPoint(low, 0);
    for (let step = 1; step <= 4; step += 1) {
      const output = step / 4;
      const sourceFraction = output ** gamma;
      const value = low + sourceFraction * (high - low);
      const colorLevel = colorMode === "constant" ? 1 : output;
      color.addRGBPoint(value, component.color_rgb[0] * colorLevel, component.color_rgb[1] * colorLevel, component.color_rgb[2] * colorLevel);
      opacity.addPoint(value, output * component.opacity);
    }
  }
  return { color, opacity };
}

function resolvedTransferPoints(component: TransferState, colorMode: "constant" | "intensity") {
  const { low, high, gamma } = component.window;
  return Array.from({ length: 5 }, (_, step) => {
    const output = step / 4;
    const scalar = step === 0 ? low : low + output ** gamma * (high - low);
    const colorLevel = colorMode === "constant" ? 1 : output;
    return {
      scalar,
      opacity: output * component.opacity,
      color_rgb: component.color_rgb.map((value) => value * colorLevel) as [number, number, number],
    };
  });
}

function nearestIndex(values: number[], target: number): number {
  let nearest = 0;
  for (let index = 1; index < values.length; index += 1) {
    if (Math.abs(values[index] - target) < Math.abs(values[nearest] - target)) nearest = index;
  }
  return nearest;
}

export function worldAtDisplayIndex(payload: RawVolumePayload, index: [number, number, number]): [number, number, number] {
  return worldAtVolumeIndex(payload.origin_xyz, payload.spacing_xyz, payload.direction_3x3, index);
}

export function contextClippingPlane(payload: RawVolumePayload, axis: 0 | 1 | 2, percentage: number) {
  if (!Number.isFinite(percentage) || percentage < 0 || percentage > 100)
    throw new Error("Clipping position must be a percentage from 0 to 100.");
  const index: [number, number, number] = [0, 0, 0];
  index[axis] = (payload.dimensions_xyz[axis] - 1) * percentage / 100;
  return {
    origin: worldAtDisplayIndex(payload, index),
    normal: [0, 1, 2].map((row) => payload.direction_3x3[axis * 3 + row]) as [number, number, number],
  };
}

function rgbHex(rgb: [number, number, number]): string {
  return `#${rgb.map((value) => Math.round(value * 255).toString(16).padStart(2, "0")).join("")}`;
}

function figurePayload(payload: RawVolumePayload): VolumeFigurePayloadRecord {
  return {
    role: payload.role,
    data_sha256: payload.data_sha256,
    t: payload.t,
    level: payload.level,
    dimensions_xyz: [...payload.dimensions_xyz],
    native_level_dimensions_xyz: [...payload.native_level_dimensions_xyz],
    source_dimensions_xyz: [...payload.source_dimensions_xyz],
    source_extent_xyzxyz: [...payload.source_extent_xyzxyz],
    origin_xyz: [...payload.origin_xyz],
    spacing_xyz: [...payload.spacing_xyz],
    direction_3x3: [...payload.direction_3x3],
    affine_4x4: payload.affine_4x4.map((row) => [...row]),
    unit: payload.unit,
    frame: payload.frame,
    scalar_type: payload.scalar_type,
    source_dtypes: [...payload.source_dtypes],
    component_indices: payload.components.map((component) => component.channel_index),
    encoding_basis: payload.encoding_basis,
    byte_length: payload.byte_length,
    sampling: {
      method: payload.sampling.method,
      source_indices_xyz: payload.sampling.source_indices_xyz.map((axis) => [...axis]) as [number[], number[], number[]],
      level_zero_indices_xyz: payload.sampling.level_zero_indices_xyz.map((axis) => [...axis]) as [number[], number[], number[]],
      ...(payload.sampling.level_zero_index_transform ? {
        level_zero_index_transform: {
          scale_xyz: [...payload.sampling.level_zero_index_transform.scale_xyz],
          translation_xyz: [...payload.sampling.level_zero_index_transform.translation_xyz],
        },
      } : {}),
    },
  };
}

function figureRenderStateSignature(
  volume: RawVolumeResponse,
  mode: "volume" | "mpr",
  detailView: "context" | "focus",
  transfers: TransferState[],
  clipEnabled: boolean,
  clipAxis: 0 | 1 | 2,
  clipPosition: number,
  slices: [number, number, number],
  shadingEnabled?: boolean,
  renderMode?: VolumeRenderMode,
  quality?: number,
): string {
  return JSON.stringify({
    context: volume.context.data_sha256,
    focus: volume.focus?.data_sha256 ?? null,
    mode,
    detailView,
    transfers,
    clipping: clipEnabled ? [clipAxis, clipPosition] : null,
    slices,
    shading: shadingEnabled ?? false,
    renderMode: renderMode ?? "blend",
    quality: quality ?? 50,
  });
}

function hexRgb(value: string): [number, number, number] | null {
  if (!/^#[0-9a-f]{6}$/iu.test(value)) return null;
  return [1, 3, 5].map((offset) => Number.parseInt(value.slice(offset, offset + 2), 16) / 255) as [number, number, number];
}

function channelKey(event: ReactKeyboardEvent<HTMLDivElement>) {
  const target = event.target as HTMLElement;
  const current = target.closest<HTMLDetailsElement>(".raw-volume-channel");
  if (!current || event.altKey || event.metaKey || event.ctrlKey || event.shiftKey) return;
  if (event.key === "Escape" && current.open) {
    event.preventDefault();
    event.stopPropagation();
    current.open = false;
    current.querySelector("summary")?.focus();
    return;
  }
  if (target.tagName !== "SUMMARY") return;
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLDetailsElement>(".raw-volume-channel"));
  const i = items.indexOf(current);
  const index = event.key === "ArrowRight" ? (i + 1) % items.length :
    event.key === "ArrowLeft" ? (i + items.length - 1) % items.length :
    event.key === "Home" ? 0 : event.key === "End" ? items.length - 1 : -1;
  if (index < 0) return;
  event.preventDefault();
  event.stopPropagation();
  if (current.open) items[index].open = true;
  items[index].querySelector("summary")?.focus();
}

function TransferNumber({ label, value, minimum, maximum, onCommit }: {
  label: string; value: number; minimum?: number; maximum?: number; onCommit: (value: number) => boolean;
}) {
  const [text, setText] = useState(String(value));
  const [invalid, setInvalid] = useState(false);
  useEffect(() => { setText(String(value)); setInvalid(false); }, [value]);
  return (
    <input
      aria-label={label}
      value={text}
      aria-invalid={invalid}
      className={invalid ? "invalid" : undefined}
      onChange={(event) => {
        setText(event.target.value);
        const parsed = Number(event.target.value);
        setInvalid(
          !event.target.value.trim() || !Number.isFinite(parsed) ||
          (minimum !== undefined && parsed < minimum) ||
          (maximum !== undefined && parsed > maximum),
        );
      }}
      onBlur={() => {
        const parsed = Number(text);
        if (text.trim() && Number.isFinite(parsed) && (minimum === undefined || parsed >= minimum) &&
            (maximum === undefined || parsed <= maximum) && onCommit(parsed)) {
          setInvalid(false);
        } else {
          setText(String(value)); setInvalid(false);
        }
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") (event.target as HTMLInputElement).blur();
        if (event.key === "Escape") { event.stopPropagation(); setText(String(value)); setInvalid(false); }
      }}
    />
  );
}

export function RawVolumeViewport({
  externalDisplay,
  sourceChannels,
  onDisplayChange,
  volume,
  loading = false,
  error = null,
  onRequestRefinement,
  onExportFigure,
  labelPayload = null, labelResult = null, labelsLoading = false, labelsError = null,
  selectedLabel = null, onSelectLabel, onCorrectLabel, sceneHandleRef, onSceneChange, onOpeningVolumeRender,
  locateRequest = 0, regionExecute, onVolumeCorrected, contactHost,
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const workspaceRef = useRef<HTMLElement | null>(null);
  const channelGroup = useId();
  const settingsRef = useRef<HTMLDetailsElement>(null);
  const sceneRef = useRef<any>(null);
  const [checkedLabels, setVerifiedLabels] = useState<VerifiedVolumeLabels | null>(null);
  const [pendingCorrection, setPendingCorrection] = useState<PendingCorrection | null>(null);
  const [stroke, setStroke] = useState<StrokeController | null>(null);
  const [outline, setOutline] = useState<CorrectionOutline | null>(null);
  const [region, setRegion] = useState<{ payload: VolumeLabelPayload; box: VolumeRegion } | null>(null);
  const [labelError, setLabelError] = useState<string | null>(null);
  const [meshError, setMeshError] = useState<string | null>(null);
  const regionKey = JSON.stringify(labelResult?.region);
  const verifiedLabels = checkedLabels && checkedLabels.payload === labelPayload && volume &&
    labelPayload.source_id === volume.context.source_id && labelPayload.source_sha256 === volume.context.source_sha256 &&
    labelPayload.t === volume.context.t &&
    checkedLabels.payload.result.result_id === labelResult?.result_id &&
    checkedLabels.payload.result.revision_hash === labelResult?.revision_hash &&
    JSON.stringify(checkedLabels.payload.region?.source_extent_xyzxyz) === JSON.stringify(labelResult?.region?.source_extent_xyzxyz)
    ? checkedLabels : null;
  const regionPayload = useMemo(() => (
    verifiedLabels && volume && !labelsLoading && !labelsError && !loading && !error
      ? wholeResultLabelPayload(verifiedLabels.payload, volume.context) : null
  ), [verifiedLabels, volume, labelsLoading, labelsError, loading, error]);
  // A detail request temporarily unmounts the editor. Resume only on the same
  // verified whole-grid identity, without carrying a preview across the reload.
  useEffect(() => {
    if (regionPayload || error || labelError || labelsError || !labelResult) setPendingCorrection(null);
  }, [regionPayload, error, labelError, labelsError, labelResult?.result_id, labelResult?.revision_hash]);
  const sameRegionBinding = (a: VolumeLabelPayload, b: VolumeLabelPayload) =>
    a.source_id === b.source_id && a.source_sha256 === b.source_sha256 && a.t === b.t &&
    a.result.result_id === b.result.result_id && a.result.revision_hash === b.result.revision_hash &&
    a.result.label_sha256 === b.result.label_sha256;
  // The correction outline temporarily takes precedence without replacing the saved region.
  const activeRegion: VolumeRegion | null = outline && regionPayload && sameRegionBinding(outline.payload, regionPayload)
    ? { ...outline.sphere, name: "Correction", rule: "any" }
    : region && regionPayload && sameRegionBinding(region.payload, regionPayload) ? region.box : null;
  const firstCropIndex = useMemo(() => verifiedLabels?.payload.region && selectedLabel
    ? verifiedLabels.values.indexOf(selectedLabel) : -1, [verifiedLabels, selectedLabel]);
  const [labelStyle, setLabelStyle] = useState<VolumeLabelStyle>({ visible: true, opacity: 0.45, selected_only: false });
  const [boundCrosshair, setBoundCrosshair] = useState<{ binding: string; source: Vec3 } | null>(null);
  const liveEpochRef = useRef(0);
  const gestureRef = useRef(false);
  const wheelTimer = useRef<number | null>(null);
  const sceneLockedRef = useRef(false);
  const [sceneLocked, setSceneLocked] = useState(false);
  useEffect(() => {
    if (contactHost) return;
    const dismissOutside = (event: PointerEvent | FocusEvent) => {
      const settings = settingsRef.current;
      if (settings?.open && event.target instanceof Node && !settings.contains(event.target)) settings.open = false;
    };
    document.addEventListener("pointerdown", dismissOutside, true);
    document.addEventListener("focusin", dismissOutside);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside, true);
      document.removeEventListener("focusin", dismissOutside);
    };
  }, [contactHost]);
  const [targetLongAxis, setTargetLongAxis] = useState(128);
  const lastOverviewRequest = useRef<number | "explicit" | null>(null);
  const snapshotRef = useRef<() => VolumeSceneSnapshot | null>(() => null);
  const snapshotKeyRef = useRef<string | null>(null);
  const pendingApply = useRef<{ state: VolumeViewState; resolve: () => void; reject: (e: Error) => void; timer: number } | null>(null);
  const appliedCameraRef = useRef<string | null>(null);
  const selectRef = useRef(onSelectLabel); selectRef.current = onSelectLabel;
  const labelPickRef = useRef<{ labels: VerifiedVolumeLabels | null; style: VolumeLabelStyle; selected: number | null; clip: { origin: Vec3; normal: Vec3 } | null }>({ labels: null, style: labelStyle, selected: null, clip: null });

  const syncContainer = useCallback((node: HTMLDivElement | null) => {
    containerRef.current = node;
    const scene = sceneRef.current;
    if (node && scene?.generic && !scene.contextLost) {
      if (scene.generic.getContainer() !== node) {
        scene.generic.setContainer(node);
        if (scene.resize) {
          scene.resize.disconnect();
          scene.resize.observe(node);
        }
      }
      try {
        scene.generic.resize();
        scene.renderWindow?.render();
      } catch {
        /* best-effort */
      }
    }
  }, []);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [contextState, setContextState] = useState<"ready" | "lost" | "restoring">("ready");
  const [openingRenderCandidate, setOpeningRenderCandidate] = useState<RawVolumeResponse | null>(null);
  const reportedOpeningContext = useRef<RawVolumeResponse | null>(null);
  const [mode, setMode] = useState<"volume" | "mpr">("volume");
  const [renderMode, setRenderMode] = useState<VolumeRenderMode>("blend");
  const [quality, setQuality] = useState(50);
  const [layout, setLayout] = useState<"four" | "single">("four");
  const [expandedPane, setExpandedPane] = useState<string | null>(null);
  const [colSplit, setColSplit] = useState(50);
  const [rowSplit, setRowSplit] = useState(50);
  const [paneOrder, setPaneOrder] = useState<string[]>(["axial", "coronal", "sagittal", "volume"]);
  const panesContainerRef = useRef<HTMLDivElement>(null);
  const splitDrag = useRef<{
    type: "col" | "row" | "both";
    startX: number;
    startY: number;
    startCol: number;
    startRow: number;
    rect: DOMRect;
  } | null>(null);
  const [isDraggingSplit, setIsDraggingSplit] = useState(false);
  const [verifiedPlanes, setVerifiedPlanes] = useState<{ volume: RawVolumeResponse; values: MprScalars[] } | null>(null);
  const [clipEnabled, setClipEnabled] = useState(false);
  const [clipAxis, setClipAxis] = useState<0 | 1 | 2>(2);
  const [clipPosition, setClipPosition] = useState(50);
  const [transfers, setTransfers] = useState<TransferState[]>([]);
  const [detailView, setDetailView] = useState<"context" | "focus">("context");
  const [detailSpan, setDetailSpan] = useState("96");
  const [sceneRevision, setSceneRevision] = useState(0);
  const [rendererGeneration, setRendererGeneration] = useState(0);
  const [exporting, setExporting] = useState(false);
  const capturingFigure = useRef(false);
  const [exportStatus, setExportStatus] = useState("");
  const [exportError, setExportError] = useState("");
  const previousContextRef = useRef<RawVolumePayload | null>(null);
  const cameraViewsRef = useRef<VolumeCameras | null>(null);
  const selectedFocusRef = useRef<string | null>(null);
  const changedRef = useRef(onSceneChange); changedRef.current = onSceneChange;
  const context = volume?.context;
  const sourceBinding = context ? `${context.source_id}:${context.source_sha256}:${context.t}` : null;
  const sourcePoint = useMemo(() => {
    if (!context) return null;
    if (boundCrosshair?.binding === sourceBinding) return boundCrosshair.source;
    return context.sampling.level_zero_indices_xyz.map((indices) => indices[Math.floor(indices.length / 2)]) as Vec3;
  }, [boundCrosshair, context, sourceBinding]);
  const slices = useMemo<Vec3>(() => context && sourcePoint
    ? context.sampling.level_zero_indices_xyz.map((indices, axis) => nearestIndex(indices, sourcePoint[axis])) as Vec3
    : [0, 0, 0], [context, sourcePoint]);
  const setSourceCrosshair = (source: Vec3) => {
    if (sourceBinding !== null) setBoundCrosshair({ binding: sourceBinding, source });
  };

  useEffect(() => {
    setVerifiedLabels(null); setLabelError(null);
    if (!labelPayload || !labelResult || !volume) return;
    let cancelled = false;
    void verifyVolumeLabels(labelPayload, volume.context, labelResult).then((labels) => {
      if (!cancelled) setVerifiedLabels(labels);
    }).catch((caught) => { if (!cancelled) setLabelError(caught instanceof Error ? caught.message : "Could not verify volume labels."); });
    return () => { cancelled = true; };
  }, [labelPayload, labelResult?.result_id, labelResult?.revision_hash, regionKey, volume]);

  useEffect(() => {
    // Anchor the initial point to this source and time so a refined overview
    // cannot move it to the nearest sample of a different display grid.
    setBoundCrosshair((current) => {
      // A channel change can leave a gap between payloads. The binding
      // above prevents carrying a point across sources, fingerprints or time.
      if (sourceBinding === null || sourcePoint === null) return current;
      return current?.binding === sourceBinding ? current : { binding: sourceBinding, source: sourcePoint };
    });
  }, [sourceBinding, sourcePoint]);

  useEffect(() => {
    if (!volume) return;
    const previous = previousContextRef.current;
    const sameBinding =
      previous?.source_id === volume.context.source_id &&
      previous.source_sha256 === volume.context.source_sha256 &&
      previous.t === volume.context.t &&
      previous.components.map((item) => item.channel_index).join(",") ===
        volume.context.components.map((item) => item.channel_index).join(",");
    setTransfers((current) =>
      volume.context.components.map((component) => {
        const retained = sameBinding
          ? current.find((item) => item.channel_index === component.channel_index)
          : undefined;
        return retained
          ? { ...component, window: retained.window, color_rgb: retained.color_rgb,
              opacity: retained.opacity, visible: retained.visible }
          : { ...component };
      }),
    );
    previousContextRef.current = volume.context;
  }, [volume]);

  // Detached controls use the same native scalar transfers as this viewport.
  // Standalone workbench volumes retain their existing independent settings.
  const externalDisplayKey = JSON.stringify(externalDisplay ?? null);
  useEffect(() => {
    if (!externalDisplay || !volume) return;
    try {
      if (sceneRef.current) sceneRef.current.stateEpoch += 1;
      setTransfers(applyVolumeDisplayChannels(volume.context.components, externalDisplay.channels));
      setRenderMode(externalDisplay.renderMode);
      setQuality(externalDisplay.quality);
    } catch (caught) { setRenderError(caught instanceof Error ? caught.message : "Invalid volume display settings."); }
  }, [externalDisplayKey, volume]);

  useEffect(() => {
    if (!volume || !externalDisplay || !onDisplayChange || !transfers.length || verifiedPlanes?.volume !== volume || sceneLockedRef.current) return;
    // Persist the effective native ranges used by this renderer, including any
    // source defaults, so a later exact scene receipt has reproducible transfers.
    const effective = volumeDisplayChannels(transfers);
    if (effective.some(channel => {
      const declared = externalDisplay.channels.find(c => c.channel === channel.channel);
      return declared && (declared.low == null || declared.high == null);
    })) onDisplayChange({ channels: effective, renderMode, quality });
  }, [transfers, verifiedPlanes, volume, externalDisplayKey]);

  // Track the request inputs, not the returned grid, pyramid level, callback
  // identity or VTK generation. Focus and context share a single request budget.
  const overviewSelection = volume && JSON.stringify([
    sourceBinding, volume.context.components.map(item => item.channel_index),
    volume.context.sampling.aggregate_budget_bytes + (volume.focus?.sampling.aggregate_budget_bytes ?? 0),
  ]);
  useEffect(() => {
    lastOverviewRequest.current = null;
    if (!volume?.focus) setTargetLongAxis(128);
  }, [overviewSelection]);

  useEffect(() => {
    if (loading || error || renderError || sceneLocked || contextState !== "ready" || onOpeningVolumeRender ||
        !volume?.context.refinement?.available || volume.focus || !onRequestRefinement) return;
    // Preserve the first verified render before starting any further work.
    const scene = sceneRef.current;
    if (verifiedPlanes?.volume !== volume || scene?.imageRecords[0]?.payload !== volume.context) return;
    const current = Math.max(...volume.context.dimensions_xyz);
    const maximum = volume.context.refinement.maximum_target_long_axis;
    if (!Number.isInteger(maximum) || maximum < 16 || maximum > 256 || current >= maximum) return;
    const previous = lastOverviewRequest.current;
    // Older workers can keep advertising refinement at the budget ceiling.
    // Only advance once a verified grid has actually reached the last target.
    if (previous === "explicit" || (previous !== null && current < previous)) return;
    const target = Math.min(maximum, Math.max(128, current * 2));
    const timer = window.setTimeout(() => {
      // Spend only at dispatch. Explicit detail/scene requests can supersede
      // this timer before React commits loading or cleans up the effect.
      if (sceneLockedRef.current || lastOverviewRequest.current !== previous ||
          sceneRef.current !== scene || scene.contextLost || scene.imageRecords[0]?.payload !== volume.context) return;
      lastOverviewRequest.current = target;
      setTargetLongAxis(target);
      onRequestRefinement({ target_long_axis: target });
    }, 450);
    return () => window.clearTimeout(timer);
  }, [contextState, error, loading, onOpeningVolumeRender, onRequestRefinement, renderError,
    sceneLocked, sceneRevision, verifiedPlanes, volume]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let generic: any = null;
    let renderer: any = null;
    let canvas: HTMLCanvasElement | null = null;
    let resize: ResizeObserver | null = null;
    let resizeScheduled = false;
    const releaseRenderWindow = () => {
      if (!generic) return;
      try { disposeVolumeRenderWindow(generic); }
      catch { /* release is best-effort after a device failure */ }
      finally { generic = null; }
    };
    const onLost = (event: Event) => {
      event.preventDefault();
      const scene = sceneRef.current;
      if (scene) {
        // React state updates are asynchronous. Invalidate this scene immediately
        // so pending verification and display effects cannot revive its GPU state.
        scene.contextLost = true;
        scene.renderStateSignature = null;
        scene.stateEpoch += 1;
      }
      const camera = scene?.renderer.getActiveCamera?.();
      if (camera && scene.activeCamera) scene.activeCamera.pose = readVolumeCamera(camera);
      setContextState("lost");
    };
    const onRestored = () => {
      if (sceneRef.current) sceneRef.current.stateEpoch += 1;
      setContextState("restoring");
      // WebGL resources owned by vtk.js are invalid after a genuine device
      // context loss. Recreate the renderer and rebind the already verified
      // payload instead of treating a successful render() call as recovery.
      window.requestAnimationFrame(() => setRendererGeneration((value) => value + 1));
    };
    try {
      generic = vtkGenericRenderWindow.newInstance({ background: [0.082, 0.082, 0.082], listenWindowResize: false });
      generic.setContainer(container);
      generic.resize();
      renderer = generic.getRenderer();
      const renderWindow = generic.getRenderWindow();
      const interactor = renderWindow.getInteractor();
      interactor.setDesiredUpdateRate(45);
      const interactorStyle = vtkInteractorStyleManipulator.newInstance();
      const mouseManipulators = [
        vtkMouseCameraTrackballRotateManipulator.newInstance({ button: 1, useFocalPointAsCenterOfRotation: true }),
        vtkMouseCameraTrackballPanManipulator.newInstance({ button: 3 }),
        vtkMouseCameraTrackballPanManipulator.newInstance({ button: 1, shift: true }),
        vtkMouseCameraTrackballRotateManipulator.newInstance({ button: 2, useFocalPointAsCenterOfRotation: true }),
        vtkMouseCameraTrackballRotateManipulator.newInstance({ button: 1, alt: true, useFocalPointAsCenterOfRotation: true }),
        vtkMouseCameraTrackballPanManipulator.newInstance({ button: 2, shift: true }),
        vtkMouseCameraTrackballZoomManipulator.newInstance({ button: 1, control: true }),
        vtkMouseCameraTrackballZoomManipulator.newInstance({ button: 3, control: true }),
      ];
      mouseManipulators.forEach((manipulator) => interactorStyle.addMouseManipulator(manipulator));
      interactor.setInteractorStyle(interactorStyle);
      const apiWindow: any = generic.getApiSpecificRenderWindow();
      canvas = apiWindow.getCanvas?.() as HTMLCanvasElement | null;
      if (!canvas) throw new Error("The graphics device did not provide a volume canvas.");
      canvas.addEventListener("webglcontextlost", onLost);
      canvas.addEventListener("webglcontextrestored", onRestored);
      resize = new ResizeObserver(() => {
        if (resizeScheduled) return;
        resizeScheduled = true;
        window.requestAnimationFrame(() => {
          resizeScheduled = false;
          if (sceneRef.current?.generic !== generic || sceneRef.current.contextLost) return;
          try {
            generic.resize();
            sceneRef.current?.renderWindow?.render();
          } catch (caught) {
            setRenderError(caught instanceof Error ? caught.message : "Could not resize the volume renderer.");
          }
        });
      });
      resize.observe(container);
      const axesActor = vtkAxesActor.newInstance();
      const orientationWidget = vtkOrientationMarkerWidget.newInstance({
        actor: axesActor,
        interactor,
        parentRenderer: renderer,
        viewportCorner: Corners.BOTTOM_LEFT,
        viewportSize: 0.13,
        minPixelSize: 64,
        maxPixelSize: 120,
      });
      orientationWidget.setEnabled(true);
      // vtk.js sets its enabled flag after the first internal viewport update.
      // Update once more so a constructor-provided corner/size is applied even
      // when the canvas does not resize after widget creation.
      orientationWidget.updateViewport();
      sceneRef.current = { generic, renderer, renderWindow, apiWindow, canvas, imageRecords: [], sliceRecords: [],
        transferObjects: [], appliedTransferKey: null, clippingPlanes: [], binding: null, activeCamera: null,
        contextHistogram: null, stateEpoch: 0, renderStateSignature: null, contextLost: false,
        axesActor, orientationWidget, interactorStyle, mouseManipulators, resize };
    } catch (caught) {
      setRenderError(caught instanceof Error ? caught.message : "Could not initialize the volume renderer.");
      releaseRenderWindow();
    }
    return () => {
      resize?.disconnect();
      canvas?.removeEventListener("webglcontextlost", onLost);
      canvas?.removeEventListener("webglcontextrestored", onRestored);
      const scene = sceneRef.current;
      try { scene?.orientationWidget.setEnabled(false); scene?.orientationWidget.delete(); scene?.axesActor.delete(); }
      catch { /* release is best-effort after a device failure */ }
      try {
        scene?.interactorStyle.removeAllMouseManipulators();
        scene?.mouseManipulators.forEach((item: any) => item.delete());
        scene?.interactorStyle.delete();
      } catch { /* release is best-effort after a device failure */ }
      sceneRef.current = null;
      try {
        scene?.clippingPlanes.forEach((item: any) => item.delete());
        scene?.transferObjects.forEach((item: any) => item.delete());
        scene?.sliceRecords.forEach((record: any) => {
          renderer?.removeActor(record.actor); record.actor.delete(); record.mapper.delete();
        });
        scene?.imageRecords.forEach((record: any) => {
          renderer?.removeVolume(record.actor); record.actor.delete(); record.mapper.delete();
          record.image.getPointData().getScalars()?.delete(); record.image.delete();
        });
      } finally { releaseRenderWindow(); }
    };
  }, [rendererGeneration]);

  useEffect(() => {
    const scene = sceneRef.current;
    const stage = containerRef.current;
    if (!stage || !scene) return;
    const interactor = scene.renderWindow.getInteractor();
    const wheel = (event: WheelEvent) => {
      // Consume the native wheel before vtk's bubbling interactor. Chromium
      // delivers trackpad pinch through this same event with ctrlKey set.
      event.preventDefault();
      event.stopImmediatePropagation();
      if (sceneLockedRef.current || scene.contextLost || !scene.activeCamera) return;
      const factor = wheelZoomFactor(event, stage.clientHeight);
      if (!Number.isFinite(factor) || factor === 1) return;
      try {
        zoomVolumeCamera(scene.renderer.getActiveCamera(), factor);
        scene.renderer.resetCameraClippingRange();
        scene.stateEpoch++;
        liveEpochRef.current++;
        if (wheelTimer.current === null) interactor.requestAnimation(wheel);
        else window.clearTimeout(wheelTimer.current);
        wheelTimer.current = window.setTimeout(() => {
          wheelTimer.current = null;
          interactor.cancelAnimation(wheel);
          changedRef.current?.();
        }, 160);
      } catch (caught) { setRenderError(caught instanceof Error ? caught.message : "Could not zoom the volume camera."); }
    };
    stage.addEventListener("wheel", wheel, { capture: true, passive: false });
    return () => {
      stage.removeEventListener("wheel", wheel, true);
      if (wheelTimer.current !== null) window.clearTimeout(wheelTimer.current);
      wheelTimer.current = null;
    };
  }, [rendererGeneration]);

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene || scene.contextLost || !volume) return;
    let cancelled = false;
    setRenderError(null);
    void (async () => {
      try {
        validateRawVolumeResponse(volume);
        const payloads = [volume.context, ...(volume.focus ? [volume.focus] : [])];
        const decoded = payloads.map(decodeScalars);
        const digests = await Promise.all(decoded.map((item) => volumeByteDigest(item.bytes)));
        if (digests.some((digest, index) => digest !== payloads[index].data_sha256)) {
          throw new Error("Raw-volume bytes failed their SHA-256 integrity check.");
        }
        if (cancelled || sceneRef.current !== scene || scene.contextLost) return;
        const overviewKey = volume.focus ? null : verifiedOverviewKey(volume.context);
        const previous = scene.imageRecords[0];
        if (overviewKey !== null && previous?.overviewKey === overviewKey) {
          // An unchanged reply still owns the new scene receipt. Share VTK's
          // verified scalars with the slice panes and keep the existing actors.
          previous.payload = volume.context;
          setVerifiedPlanes({ volume, values: [previous.image.getPointData().getScalars().getData()] });
          return;
        }
        setVerifiedPlanes({ volume, values: decoded.map((item) => item.values) });
        const contextHistogramKey = histogramBinding(volume.context);
        const contextHistogram = scene.contextHistogram?.binding === contextHistogramKey
          ? scene.contextHistogram.records
          : buildRawVolumeHistograms(volume.context, decoded[0].values);
        const nextImageRecords = payloads.map((payload, payloadIndex) => {
          const image = vtkImageData.newInstance();
          image.setDimensions(...payload.dimensions_xyz);
          image.setOrigin(payload.origin_xyz);
          image.setSpacing(payload.spacing_xyz);
          image.setDirection(payload.direction_3x3);
          image.getPointData().setScalars(
            vtkDataArray.newInstance({
              name: `${payload.role}-scalars`,
              numberOfComponents: payload.components.length,
              values: decoded[payloadIndex].values,
            }),
          );
          const mapper = vtkVolumeMapper.newInstance({ autoAdjustSampleDistances: true });
          mapper.setInputData(image);
          // Start moving Retina views at half resolution in each dimension;
          // VTK adapts during interaction and restores full resolution at rest.
          mapper.setInitialInteractionScale(4);
          mapper.setInteractionSampleDistanceFactor(2);
          const actor = vtkVolume.newInstance();
          actor.setMapper(mapper);
          actor.setVisibility(false);
          actor.getProperty().setIndependentComponents(true);
          actor.getProperty().setInterpolationTypeToLinear();
          actor.getProperty().setShade(false);
          configureVolumeChannelColorMix(mapper, actor.getProperty());
          return { payload, image, mapper, actor, overviewKey };
        });
        const nextSliceRecords = nextImageRecords.flatMap((imageRecord, payloadIndex) =>
          ([SlicingMode.I, SlicingMode.J, SlicingMode.K] as const).map((slicingMode, axis) => {
            const mapper = vtkImageMapper.newInstance();
            mapper.setInputData(imageRecord.image);
            mapper.setSlicingMode(slicingMode);
            mapper.setSlice(Math.floor(imageRecord.payload.dimensions_xyz[axis] / 2));
            const actor = vtkImageSlice.newInstance();
            actor.setMapper(mapper);
            actor.getProperty().setIndependentComponents(true);
            actor.getProperty().setInterpolationTypeToLinear();
            actor.setVisibility(false);
            return { mapper, actor, payloadIndex, axis };
          }),
        );
        const nextBinding = `${volume.context.source_id}:${volume.context.source_sha256}:${volume.context.t}`;
        if (cameraViewsRef.current?.binding !== nextBinding) {
          cameraViewsRef.current = { binding: nextBinding, context: null, focus: null };
          scene.activeCamera = null;
        }
        scene.axesActor.setUserMatrix([
          volume.context.direction_3x3[0], volume.context.direction_3x3[1], volume.context.direction_3x3[2], 0,
          volume.context.direction_3x3[3], volume.context.direction_3x3[4], volume.context.direction_3x3[5], 0,
          volume.context.direction_3x3[6], volume.context.direction_3x3[7], volume.context.direction_3x3[8], 0,
          0, 0, 0, 1,
        ]);
        scene.orientationWidget.updateMarkerOrientation();
        nextImageRecords.forEach((record) => scene.renderer.addVolume(record.actor));
        nextSliceRecords.forEach((record) => scene.renderer.addActor(record.actor));
        const oldImages = scene.imageRecords;
        const oldSlices = scene.sliceRecords;
        scene.imageRecords = nextImageRecords;
        scene.sliceRecords = nextSliceRecords;
        scene.binding = nextBinding;
        scene.contextHistogram = { binding: contextHistogramKey, records: contextHistogram };
        oldSlices.forEach((record: any) => {
          scene.renderer.removeActor(record.actor);
          record.actor.delete();
          record.mapper.delete();
        });
        oldImages.forEach((record: any) => {
          scene.renderer.removeVolume(record.actor);
          record.actor.delete();
          record.mapper.delete();
          record.image.getPointData().getScalars()?.delete();
          record.image.delete();
        });
        setSceneRevision((value) => value + 1);
      } catch (caught) {
        if (!cancelled) setRenderError(caught instanceof Error ? caught.message : String(caught));
      }
    })();
    return () => { cancelled = true; };
  }, [rendererGeneration, volume]);

  useEffect(() => {
    if (volume) return;
    setTransfers([]); setDetailView("context"); setVerifiedPlanes(null);
    const scene = sceneRef.current;
    if (!scene || scene.contextLost) return;
    scene.imageRecords.forEach((record: any) => record.actor.setVisibility(false));
    scene.sliceRecords.forEach((record: any) => record.actor.setVisibility(false));
    try { scene.renderWindow.render(); }
    catch (caught) { setRenderError(caught instanceof Error ? caught.message : "Could not clear the prior volume."); }
  }, [volume]);

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene || scene.contextLost || !volume || verifiedPlanes?.volume !== volume || transfers.length === 0 ||
        scene.imageRecords[0]?.payload !== volume.context ||
        (volume.focus && scene.imageRecords[1]?.payload !== volume.focus)) return;
    const activePayloadIndex = detailView === "focus" && volume.focus ? 1 : 0;
    const sourceCrosshair = slices.map((index, axis) =>
      volume.context.sampling.level_zero_indices_xyz[axis][index]) as [number, number, number];
    const transferKey = `${sceneRevision}:${JSON.stringify(transfers)}`;
    const transfersChanged = scene.appliedTransferKey !== transferKey;
    if (transfersChanged) {
      scene.transferObjects.forEach((item: any) => item.delete());
      scene.transferObjects = [];
    }
    scene.clippingPlanes.forEach((item: any) => item.delete());
    scene.clippingPlanes = [];
    const activeModeDetails = RENDER_MODE_DETAILS[renderMode] ?? RENDER_MODE_DETAILS.blend;
    const qualityFactor = qualityToSamplingFactor(quality);
    for (const [recordIndex, record] of scene.imageRecords.entries()) {
      record.actor.setVisibility(mode === "volume" && recordIndex === activePayloadIndex);
      if (typeof record.mapper.setBlendMode === "function") {
        record.mapper.setBlendMode(activeModeDetails.blendMode);
      }
      if (typeof record.mapper.setSampleDistance === "function") {
        const minSpacing = Math.min(...record.payload.spacing_xyz);
        const nominalDistance = Math.max(0.01, minSpacing * qualityFactor);
        record.mapper.setSampleDistance(nominalDistance);
        const maxRayLength = Math.hypot(...record.payload.dimensions_xyz.map(
          (length: number, axis: number) => (length - 1) * record.payload.spacing_xyz[axis],
        ));
        if (typeof record.mapper.setMaximumSamplesPerRay === "function") {
          record.mapper.setMaximumSamplesPerRay(Math.max(1000, Math.ceil(maxRayLength / nominalDistance) + 200));
        }
      }
      const property = record.actor.getProperty();
      if (typeof property.setShade === "function") {
        property.setShade(activeModeDetails.shade);
        property.setAmbient(0.22);
        property.setDiffuse(0.68);
        property.setSpecular(0.25);
        property.setSpecularPower(20.0);
      }
      if (transfersChanged) {
        configureVolumeChannelColorMix(record.mapper, property);
        const physicalDiagonal = Math.hypot(...record.payload.dimensions_xyz.map(
          (length: number, axis: number) => (length - 1) * record.payload.spacing_xyz[axis],
        ));
        const unitDistance = physicalDiagonal / Math.max(...record.payload.dimensions_xyz);
        transfers.forEach((component, index) => {
          // Composite volume color carries channel identity. Scalar intensity is
          // encoded by opacity, with optional explicitly recorded Phong lighting.
          const { color, opacity } = createRawVolumeTransferFunctions(component, "constant");
          scene.transferObjects.push(color, opacity);
          property.setRGBTransferFunction(index, color);
          property.setScalarOpacity(index, opacity);
          property.setComponentWeight(index, component.visible ? 1 : 0);
          if (typeof property.setUseGradientOpacity === "function") {
            property.setUseGradientOpacity(index, false);
          }
          property.setScalarOpacityUnitDistance(index, unitDistance);
        });
      }
    }
    scene.sliceRecords.forEach((record: any) => {
      record.actor.setVisibility(mode === "mpr" && record.payloadIndex === activePayloadIndex);
      const payload = scene.imageRecords[record.payloadIndex].payload as RawVolumePayload;
      record.mapper.setSlice(nearestIndex(payload.sampling.level_zero_indices_xyz[record.axis], sourceCrosshair[record.axis]));
      if (transfersChanged) {
        const property = record.actor.getProperty();
        transfers.forEach((component, index) => {
          const { color, opacity } = createRawVolumeTransferFunctions(component, "intensity");
          scene.transferObjects.push(color, opacity);
          property.setRGBTransferFunction(index, color);
          property.setPiecewiseFunction(index, opacity);
          property.setComponentWeight(index, component.visible ? component.opacity : 0);
        });
      }
    });
    scene.appliedTransferKey = transferKey;
    scene.imageRecords.forEach((record: any) => record.mapper.removeAllClippingPlanes());
    if (clipEnabled) {
      const { origin, normal } = contextClippingPlane(volume.context, clipAxis, clipPosition);
      const plane = vtkPlane.newInstance({ origin, normal });
      scene.clippingPlanes.push(plane);
      scene.imageRecords.forEach((record: any) => record.mapper.addClippingPlane(plane));
    }
    try {
      if (containerRef.current && scene.generic && scene.generic.getContainer() !== containerRef.current) {
        scene.generic.setContainer(containerRef.current);
        if (scene.resize) {
          scene.resize.disconnect();
          scene.resize.observe(containerRef.current);
        }
        scene.generic.resize();
      }
      const views = cameraViewsRef.current;
      if (views && views.binding === scene.binding) {
        const extent = activePayloadIndex === 1 ? "focus" : "context";
        const active = scene.imageRecords[activePayloadIndex];
        const key = extent === "focus" ? focusCameraKey(active.payload) : "context";
        if (scene.activeCamera !== views[extent] || views[extent]?.key !== key) {
          const camera = scene.renderer.getActiveCamera();
          if (scene.activeCamera) scene.activeCamera.pose = readVolumeCamera(camera);
          const previous = views[extent];
          if (previous?.key === key) {
            restoreVolumeCamera(camera, previous.pose);
          } else {
            // Explicit actor bounds exclude the whole volume and label props.
            // vtk.js retains the incoming world-facing direction on the fit.
            scene.renderer.resetCamera(active.actor.getBounds());
            const fitted = readVolumeCamera(camera);
            views[extent] = { key, fitted, pose: fitted };
          }
          scene.activeCamera = views[extent];
          scene.orientationWidget.updateMarkerOrientation();
        }
      }
      scene.renderer.resetCameraClippingRange?.();
      scene.renderWindow.render();
      scene.stateEpoch += 1;
      scene.renderStateSignature = figureRenderStateSignature(
        volume, mode, detailView, transfers, clipEnabled, clipAxis, clipPosition, slices,
        activeModeDetails.shade, renderMode, quality,
      );
      setContextState("ready");
      if (onOpeningVolumeRender && activePayloadIndex === 0) setOpeningRenderCandidate(volume);
    }
    catch (caught) { setRenderError(caught instanceof Error ? caught.message : "Could not render the volume."); }
  }, [clipAxis, clipEnabled, clipPosition, detailView, mode, quality, renderMode, sceneRevision, slices, transfers, verifiedPlanes, volume, onOpeningVolumeRender]);

  useEffect(() => {
    if (!onOpeningVolumeRender) {
      reportedOpeningContext.current = null;
      if (openingRenderCandidate) setOpeningRenderCandidate(null);
      return;
    }
    if (error || renderError || contextState === "lost") {
      onOpeningVolumeRender({ kind: "failed" });
      return;
    }
    if (!volume || openingRenderCandidate !== volume || reportedOpeningContext.current === volume) return;
    const scene = sceneRef.current;
    // VTK has submitted the checked context. Wait through a browser frame
    // before handing off the preview, and reject a replaced or lost canvas.
    let frame = 0;
    frame = window.requestAnimationFrame(() => {
      frame = window.requestAnimationFrame(() => {
        if (sceneRef.current !== scene || !scene || scene.contextLost ||
            scene.imageRecords[0]?.payload !== volume.context) return;
        if (!scene.canvas?.isConnected || scene.canvas.closest("[hidden]") ||
            scene.canvas.width < 1 || scene.canvas.height < 1) {
          onOpeningVolumeRender({ kind: "failed" });
          return;
        }
        reportedOpeningContext.current = volume;
        onOpeningVolumeRender({ kind: "painted", volume });
      });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [contextState, error, onOpeningVolumeRender, openingRenderCandidate, renderError, volume]);

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene || scene.contextLost) return;
    if (containerRef.current && scene.generic && scene.generic.getContainer() !== containerRef.current) {
      scene.generic.setContainer(containerRef.current);
      if (scene.resize) {
        scene.resize.disconnect();
        scene.resize.observe(containerRef.current);
      }
    }
    const frame = window.requestAnimationFrame(() => {
      if (sceneRef.current !== scene || scene.contextLost) return;
      try {
        scene.generic.resize();
        scene.renderWindow.render();
      } catch { /* best-effort */ }
    });
    return () => window.cancelAnimationFrame(frame);
  }, [layout, expandedPane, colSplit, rowSplit, paneOrder]);

  // A sampled categorical surface shares the raw volume's world coordinates.
  // Labels are never linearly interpolated; picking uses the verified native grid.
  const labelSurfaceObjectRef = useRef<{
    scene: any;
    actor: any;
    mapper: any;
    poly: any;
    colors: any;
    clip: any;
    labels: VerifiedVolumeLabels;
    stride: number;
  } | null>(null);
  const labelSurfaceActive = Boolean(verifiedLabels && labelStyle.visible && labelStyle.opacity > 0);
  useEffect(() => {
    const scene = sceneRef.current;
    labelSurfaceObjectRef.current = null;
    if (!scene || scene.contextLost) return;
    setMeshError(null);
    let actor: any = null, mapper: any = null, poly: any = null, colors: any = null;
    scene.labelSurface = null;
    if (labelSurfaceActive && verifiedLabels) {
      try {
        const mesh = labelBoundaryMesh(verifiedLabels, selectedLabel, labelStyle.selected_only);
        poly = vtkPolyData.newInstance(); poly.getPoints().setData(mesh.points, 3); poly.getPolys().setData(mesh.polys);
        colors = vtkDataArray.newInstance({ name: "Exact label identity colors", numberOfComponents: 3, values: mesh.colors });
        poly.getCellData().setScalars(colors);
        mapper = vtkMapper.newInstance(); mapper.setInputData(poly); mapper.setScalarModeToUseCellData(); mapper.setColorModeToDirectScalars();
        actor = vtkActor.newInstance(); actor.setMapper(mapper);
        actor.getProperty().setAmbient(0.55); actor.getProperty().setDiffuse(0.45);
        scene.renderer.addActor(actor);
        labelSurfaceObjectRef.current = { scene, actor, mapper, poly, colors, clip: null, labels: verifiedLabels, stride: mesh.stride };
      } catch (caught) {
        setMeshError(caught instanceof Error ? caught.message : "Could not render the label surface.");
      }
    }
    return () => {
      const current = labelSurfaceObjectRef.current;
      labelSurfaceObjectRef.current = null;
      current?.clip?.delete();
      if (actor) { scene.renderer.removeActor(actor); actor.delete(); }
      mapper?.delete(); colors?.delete(); poly?.delete(); scene.labelSurface = null;
    };
  }, [verifiedLabels, labelStyle.visible, labelSurfaceActive, labelStyle.selected_only, selectedLabel, rendererGeneration, sceneRevision]);

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene || scene.contextLost) return;
    const obj = labelSurfaceObjectRef.current;
    if (obj && obj.scene === scene) {
      obj.actor.getProperty().setOpacity(labelStyle.opacity);
      obj.clip?.delete();
      obj.clip = null;
      obj.mapper.removeAllClippingPlanes();
      if (clipEnabled && volume) {
        obj.clip = vtkPlane.newInstance(contextClippingPlane(volume.context, clipAxis, clipPosition));
        obj.mapper.addClippingPlane(obj.clip);
      }
      scene.labelSurface = {
        labels: obj.labels,
        stride: obj.stride,
        signature: sceneKey([obj.labels.payload.data_sha256, labelStyle, selectedLabel]),
      };
    } else {
      scene.labelSurface = null;
    }
    scene.stateEpoch += 1;
    try { scene.renderWindow.render(); } catch { /* renderer error is reported by its owning effect */ }
  }, [verifiedLabels, labelStyle, selectedLabel, clipEnabled, clipAxis, clipPosition, volume, rendererGeneration, sceneRevision]);

  useEffect(() => {
    const scene = sceneRef.current, stage = containerRef.current;
    if (!scene || !stage) return;
    let down: { x: number; y: number } | null = null;
    const start = (event: PointerEvent) => { down = event.button === 0 && !event.shiftKey && !event.altKey && !event.ctrlKey ? { x: event.clientX, y: event.clientY } : null; };
    const end = (event: PointerEvent) => {
      if (!down || Math.hypot(event.clientX - down.x, event.clientY - down.y) > 4 || sceneLockedRef.current) { down = null; return; }
      down = null;
      const current = labelPickRef.current;
      if (!current.labels || !current.style.visible || current.style.opacity <= 0 || !scene.labelSurface || scene.contextLost) return;
      const rect = scene.canvas.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const coord = vtkCoordinate.newInstance(); coord.setCoordinateSystemToDisplay();
      const x = (event.clientX - rect.left) * scene.canvas.width / rect.width;
      const y = (rect.bottom - event.clientY) * scene.canvas.height / rect.height;
      coord.setValue([x, y, 0]); const a = [...coord.getComputedWorldValue(scene.renderer)] as Vec3;
      coord.setValue([x, y, 1]); const b = [...coord.getComputedWorldValue(scene.renderer)] as Vec3; coord.delete();
      const label = pickLabelRay(current.labels, a, b, current.style.selected_only ? current.selected : null, current.clip ? (p) =>
        p.reduce((sum, n, i) => sum + (n - current.clip!.origin[i]) * current.clip!.normal[i], 0) >= 0 : undefined);
      selectRef.current?.(label || null);
    };
    stage.addEventListener("pointerdown", start); stage.addEventListener("pointerup", end);
    return () => { stage.removeEventListener("pointerdown", start); stage.removeEventListener("pointerup", end); };
  }, [rendererGeneration, layout]);

  const activePayload = detailView === "focus" && volume?.focus ? volume.focus : volume?.context ?? null;
  const caption = useMemo(() => {
    if (!activePayload) return null;
    const extent = activePayload.role === "whole-volume-context" ? "" : "focus ";
    return `${activePayload.source_dimensions_xyz.join(" × ")} source voxels, ${activePayload.dimensions_xyz.join(" × ")} ${extent}display, ${activePayload.unit === "um" ? "µm" : activePayload.unit}, ${activePayload.frame}`;
  }, [activePayload]);

  const crosshair = useMemo(() => {
    if (!context || !sourcePoint) return null;
    const { origin, spacing } = volumeLevelZeroGeometry(context);
    return { source: sourcePoint, world: worldAtVolumeIndex(origin, spacing, context.direction_3x3, sourcePoint) };
  }, [context, sourcePoint]);
  const focusContainsCrosshair = Boolean(volume?.focus && crosshair && crosshair.source.every(
    (value, axis) => value >= volume.focus!.source_extent_xyzxyz[axis * 2] &&
      value <= volume.focus!.source_extent_xyzxyz[axis * 2 + 1],
  ));
  labelPickRef.current = { labels: verifiedLabels, style: labelStyle, selected: selectedLabel,
    clip: clipEnabled && volume ? contextClippingPlane(volume.context, clipAxis, clipPosition) : null };
  useEffect(() => {
    const focus = volume?.focus;
    if (!focus) {
      selectedFocusRef.current = null;
      setDetailView("context");
      return;
    }
    // Wait until this exact response has passed schema and byte-digest checks.
    if (verifiedPlanes?.volume !== volume) return;
    const binding = `${focus.source_id}:${focus.source_sha256}:${focus.data_sha256}:${focus.source_extent_xyzxyz.join(",")}`;
    if (selectedFocusRef.current !== binding) {
      selectedFocusRef.current = binding;
      // A saved scene can retain the focus brick while showing the whole volume.
      const extent = pendingApply.current?.state.representation.extent ?? "focus";
      setDetailView(focusContainsCrosshair ? extent : "context");
    } else if (!focusContainsCrosshair) {
      // Keep the user's source location and fall back to the whole context.
      setDetailView("context");
    }
  }, [focusContainsCrosshair, verifiedPlanes, volume]);

  const changeCamera = (change: (camera: vtkCamera, extent: ExtentCamera) => void) => {
    const scene = sceneRef.current;
    if (sceneLockedRef.current || !scene?.activeCamera || scene.contextLost ||
        scene.imageRecords[0]?.payload !== volume?.context) return;
    try {
      const camera = scene.renderer.getActiveCamera();
      change(camera, scene.activeCamera);
      scene.renderer.resetCameraClippingRange();
      scene.orientationWidget.updateMarkerOrientation();
      scene.renderWindow.render();
      scene.stateEpoch += 1;
      changedRef.current?.();
    }
    catch (caught) { setRenderError(caught instanceof Error ? caught.message : "Could not move the volume camera."); }
  };

  const resetCamera = () => changeCamera((camera, extent) => restoreVolumeCamera(camera, extent.fitted));

  const moveSlice = (axis: 0 | 1 | 2, delta: number) => {
    if (!volume) return;
    if (sceneRef.current) sceneRef.current.stateEpoch += 1;
    const point = (crosshair?.source ?? [0, 0, 0]).map((n, i) => i === axis ? Math.max(0, Math.min(volume.context.source_dimensions_xyz[axis] - 1, n + delta)) : n) as Vec3;
    setSourceCrosshair(point);
  };

  const onStageKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const key = event.key.toLowerCase();
    const x = key === "arrowright" ? 1 : key === "arrowleft" ? -1 : 0;
    const y = key === "arrowup" ? 1 : key === "arrowdown" ? -1 : 0;
    if (key === "r") resetCamera();
    else if (["+", "=", "-", "_"].includes(key))
      changeCamera(camera => zoomVolumeCamera(camera, key === "+" || key === "=" ? 1.1 : 1 / 1.1));
    else if (event.shiftKey && (x || y)) changeCamera(camera => panVolumeCamera(camera, x, y));
    else if (mode === "mpr" && (x || y || key === "pageup" || key === "pagedown"))
      moveSlice(x ? 0 : y ? 1 : 2, x || y || (key === "pageup" ? 1 : -1));
    else if (x || y) changeCamera(camera => {
      if (x) camera.azimuth(x * 5);
      else camera.elevation(y * 5);
      camera.orthogonalizeViewUp();
    });
    else return;
    event.preventDefault();
    event.stopPropagation();
  };

  const requestFocus = (centre = crosshair?.source) => {
    if (!volume || !centre || !onRequestRefinement) return;
    if (sceneRef.current) sceneRef.current.stateEpoch += 1;
    const context = volume.context;
    const full = context.source_dimensions_xyz;
    const bounds = full.map((length, axis) => {
      const requested = detailSpan === "wide" ? [256, 256, 64][axis] : Number(detailSpan);
      const span = Math.min(requested, length);
      const start = Math.max(0, Math.min(length - span, centre[axis] - Math.floor(span / 2)));
      return [start, start + span - 1] as const;
    });
    const extent: [number, number, number, number, number, number] = [
      bounds[0][0], bounds[0][1], bounds[1][0], bounds[1][1], bounds[2][0], bounds[2][1],
    ];
    lastOverviewRequest.current = "explicit";
    setTargetLongAxis(256);
    onRequestRefinement({ target_long_axis: 256, focus_region_xyzxyz: extent });
  };

  const exportFigure = async () => {
    const scene = sceneRef.current;
    if (!onExportFigure || !volume || !scene || exporting || capturingFigure.current) return;
    capturingFigure.current = true;
    setExporting(true); setExportStatus(""); setExportError("");
    try {
      validateRawVolumeResponse(volume);
      const activeModeDetails = RENDER_MODE_DETAILS[renderMode] ?? RENDER_MODE_DETAILS.blend;
      const expectedBinding = `${volume.context.source_id}:${volume.context.source_sha256}:${volume.context.t}`;
      const expectedRenderState = figureRenderStateSignature(
        volume, mode, detailView, transfers, clipEnabled, clipAxis, clipPosition, slices,
        activeModeDetails.shade, renderMode, quality,
      );
      if (scene.contextLost || contextState !== "ready" || scene.binding !== expectedBinding ||
          wheelTimer.current !== null || gestureRef.current || isDraggingSplit || sceneLockedRef.current ||
          scene.renderStateSignature !== expectedRenderState ||
          scene.imageRecords[0]?.payload !== volume.context ||
          (volume.focus && scene.imageRecords[1]?.payload !== volume.focus))
        throw new Error("Wait for the current verified volume to finish rendering before export.");
      const canvas = scene.canvas as HTMLCanvasElement;
      const width = canvas.width;
      const height = canvas.height;
      if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 ||
          width > MAX_FIGURE_EDGE || height > MAX_FIGURE_EDGE || width * height > MAX_FIGURE_PIXELS)
        throw new Error("The current volume canvas exceeds the bounded figure export size.");
      const camera = scene.renderer.getActiveCamera?.();
      if (!camera) throw new Error("The current volume camera is unavailable.");
      const cameraBefore = {
        position: [...camera.getPosition()],
        focalPoint: [...camera.getFocalPoint()],
        viewUp: [...camera.getViewUp()],
        clippingRange: [...camera.getClippingRange()],
        viewAngle: camera.getViewAngle(),
        parallel: camera.getParallelProjection(),
        parallelScale: camera.getParallelScale(),
      };
      const stateEpoch = scene.stateEpoch;
      if ([cameraBefore.position, cameraBefore.focalPoint, cameraBefore.viewUp].some(
        (items) => items.length !== 3 || items.some((item) => !Number.isFinite(item)),
      ) || cameraBefore.clippingRange.length !== 2 || cameraBefore.clippingRange.some((item) => !Number.isFinite(item)) ||
          !Number.isFinite(cameraBefore.viewAngle) || !Number.isFinite(cameraBefore.parallelScale))
        throw new Error("The current volume camera cannot be recorded exactly.");
      const capture = scene.apiWindow.captureNextImage?.("image/png", {
        resetCamera: false,
        size: null,
        scale: 1,
      }) as Promise<string> | null | undefined;
      if (!capture) throw new Error("The graphics device cannot capture this volume figure.");
      scene.renderWindow.render();
      const dataUrl = await capture;
      if (typeof dataUrl !== "string" || !dataUrl.startsWith("data:image/png;base64,"))
        throw new Error("The graphics device did not return a PNG capture.");
      const cameraAfter = [
        [...camera.getPosition()], [...camera.getFocalPoint()], [...camera.getViewUp()],
        [...camera.getClippingRange()], camera.getViewAngle(), camera.getParallelProjection(), camera.getParallelScale(),
      ];
      if (JSON.stringify(cameraAfter) !== JSON.stringify([
        cameraBefore.position, cameraBefore.focalPoint, cameraBefore.viewUp,
        cameraBefore.clippingRange, cameraBefore.viewAngle, cameraBefore.parallel, cameraBefore.parallelScale,
      ]) || canvas.width !== width || canvas.height !== height || scene.binding !== expectedBinding ||
          scene.stateEpoch !== stateEpoch || scene.renderStateSignature !== expectedRenderState ||
          sceneRef.current !== scene || scene.contextLost || scene.imageRecords[0]?.payload !== volume.context ||
          (volume.focus && scene.imageRecords[1]?.payload !== volume.focus))
        throw new Error("The volume view changed during figure capture; try again.");
      const clipping = clipEnabled ? contextClippingPlane(volume.context, clipAxis, clipPosition) : null;
      const sourceIndices = slices.map((index, axis) =>
        volume.context.sampling.level_zero_indices_xyz[axis][index]) as [number, number, number];
      const renderedPayload = activePayload ?? volume.context;
      const activePayloadIndices = renderedPayload.sampling.level_zero_indices_xyz.map((indices, axis) =>
        nearestIndex(indices, sourceIndices[axis])) as Vec3;
      const request: VolumeFigureExportRequest = {
        schema_version: "loci.volume-figure-request/v1",
        source_id: volume.context.source_id,
        source_sha256: volume.context.source_sha256,
        width_px: width,
        height_px: height,
        png_base64: dataUrl.slice("data:image/png;base64,".length),
        manifest: {
          schema_version: "loci.volume-figure/v2",
          figure: {
            kind: "screen-resolution-rendered-figure",
            format: "png",
            width_px: width,
            height_px: height,
            device_pixel_ratio: window.devicePixelRatio || 1,
            capture_scale: 1,
          },
          source: {
            source_id: volume.context.source_id,
            source_sha256: volume.context.source_sha256,
            t: volume.context.t,
          },
          payloads: {
            context: figurePayload(volume.context),
            focus: volume.focus ? figurePayload(volume.focus) : null,
          },
          representation: {
            mode,
            extent: detailView,
            interpolation: "linear",
            channel_compositing: mode === "volume" ? VOLUME_CHANNEL_COMPOSITING_ALGORITHM : null,
            projection_reducer: mode === "volume" && renderMode === "average" ? VOLUME_AVERAGE_PROJECTION_ALGORITHM : null,
            shading: mode === "volume" && activeModeDetails.shade,
            blend_mode: mode === "volume" ? renderMode : null,
            quality: mode === "volume" ? quality : null,
            lighting: mode === "volume" && activeModeDetails.shade
              ? { ambient: 0.22, diffuse: 0.68, specular: 0.25, specular_power: 20, gradient_opacity: false }
              : null,
            orientation_axes: true,
          },
          camera: {
            projection: cameraBefore.parallel ? "parallel" : "perspective",
            position_xyz: cameraBefore.position as [number, number, number],
            focal_point_xyz: cameraBefore.focalPoint as [number, number, number],
            view_up_xyz: cameraBefore.viewUp as [number, number, number],
            clipping_range: cameraBefore.clippingRange as [number, number],
            view_angle_degrees: cameraBefore.viewAngle,
            parallel_scale: cameraBefore.parallel ? cameraBefore.parallelScale : null,
          },
          transfers: transfers.map((transfer) => ({
            channel_index: transfer.channel_index,
            name: transfer.name,
            color_rgb: [...transfer.color_rgb],
            color_mode: mode === "volume" ? "constant" : "intensity",
            window: { ...transfer.window },
            opacity: transfer.opacity,
            visible: transfer.visible,
            source_opacity_points: transfer.opacity_points.map((point) => [...point]),
            resolved_points: resolvedTransferPoints(
              transfer,
              mode === "volume" ? "constant" : "intensity",
            ),
            opacity_unit_distance: mode === "volume" && activePayload
              ? Math.hypot(...activePayload.dimensions_xyz.map(
                (length, axis) => (length - 1) * activePayload.spacing_xyz[axis],
              )) / Math.max(...activePayload.dimensions_xyz)
              : null,
            provenance: { ...transfer.provenance },
          })),
          clipping: clipping ? {
            enabled: true,
            axis: (["x", "y", "z"] as const)[clipAxis],
            position_percent: clipPosition,
            plane_origin_xyz: clipping.origin,
            plane_normal_xyz: clipping.normal,
          } : { enabled: false },
          mpr: mode === "mpr" && crosshair ? {
            context_display_indices_xyz: [...slices],
            active_payload_indices_xyz: activePayloadIndices,
            source_indices_xyz: sourceIndices,
            world_xyz: worldAtDisplayIndex(renderedPayload, activePayloadIndices),
          } : null,
          background: { rgb: [0.082, 0.082, 0.082] },
          software: {
            renderer: "vtk.js",
            renderer_version: "36.12.0",
            capture_method: "captureNextImage",
          },
          provenance: {
            artifact_semantics: "Rendered display RGB at native canvas resolution; not original-value scientific data.",
            screen_resolution_only: true,
            scale_bar_included: false,
            high_resolution_claim: false,
            biological_or_clinical_validation_claim: false,
            metadata_contains_source_pixel_data: false,
          },
        },
      };
      // The PNG and its provenance are now fixed. The native dialog must be
      // able to flush this idle scene, while repeat exports stay disabled.
      capturingFigure.current = false;
      const receipt = await onExportFigure(request);
      if (receipt) setExportStatus(`Saved ${receipt.width} × ${receipt.height}, ${receipt.basename}`);
    } catch (caught) {
      setExportError(caught instanceof Error ? caught.message : "Could not export this volume figure.");
    } finally {
      capturingFigure.current = false;
      setExporting(false);
    }
  };

  const invalidateFigureCapture = () => {
    if (sceneRef.current) sceneRef.current.stateEpoch += 1;
  };

  const updateTransfer = (channelIndex: number, change: (value: TransferState) => TransferState) => {
    invalidateFigureCapture();
    if (!onDisplayChange) {
      setTransfers((current) => current.map((value) => value.channel_index === channelIndex ? change(value) : value));
      return;
    }
    const next = transfers.map((value) => value.channel_index === channelIndex ? change(value) : value);
    setTransfers(next);
    onDisplayChange?.({ channels: volumeDisplayChannels(next), renderMode, quality });
  };

  const focusUsesNativeSteps = volume?.focus ? volume.focus.sampling.level_zero_indices_xyz.every((indices) =>
    indices.every((value, index) => index === 0 || value === indices[index - 1] + 1)) : false;
  const contextHistograms = useMemo(() => {
    if (!volume) return [];
    const histogram = sceneRef.current?.contextHistogram;
    return histogram?.binding === histogramBinding(volume.context)
      ? histogram.records as RawVolumeHistogramRecord[]
      : [];
  }, [sceneRevision, volume]);

  const slicePlanes = useMemo(() => activePayload ? mprPlanes(activePayload) : [], [activePayload]);
  const cameraReady = Boolean(activePayload && verifiedPlanes?.volume === volume && contextState === "ready" && !renderError && !error);
  const sourcePlanes = useMemo(() => activePayload && cameraReady ? sourceGridPlanes(activePayload.direction_3x3) : [], [activePayload, cameraReady]);
  const sliceValues = verifiedPlanes?.volume === volume ? verifiedPlanes?.values[detailView === "focus" && volume?.focus ? 1 : 0] : null;
  const showFour = layout === "four";
  const togglePane = (id: string) => { invalidateFigureCapture(); setExpandedPane((current) => current === id ? null : id); };
  const moveCrosshair = (world: Vec3) => {
    if (!volume) return;
    const context = volume.context;
    const { origin, spacing } = volumeLevelZeroGeometry(context);
    const index = worldToIndex({ ...context, origin_xyz: origin, spacing_xyz: spacing }, world);
    const sourceIndex = index.map((value, axis) =>
      Math.max(0, Math.min(context.source_dimensions_xyz[axis] - 1, Math.round(value)))) as Vec3;
    invalidateFigureCapture();
    setSourceCrosshair(sourceIndex);
  };

  const swapWithNext = (paneId: string) => {
    invalidateFigureCapture();
    setPaneOrder((current) => {
      const index = current.indexOf(paneId);
      if (index === -1) return current;
      const nextIndex = (index + 1) % current.length;
      const next = [...current];
      const temp = next[index];
      next[index] = next[nextIndex];
      next[nextIndex] = temp;
      return next;
    });
  };

  const handleSplitPointerDown = (type: "col" | "row" | "both", event: React.PointerEvent) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const container = panesContainerRef.current?.getBoundingClientRect();
    if (!container) return;
    splitDrag.current = {
      type,
      startX: event.clientX,
      startY: event.clientY,
      startCol: colSplit,
      startRow: rowSplit,
      rect: container,
    };
    setIsDraggingSplit(true);
  };

  const handleSplitPointerMove = (event: React.PointerEvent) => {
    const d = splitDrag.current;
    if (!d) return;
    if (d.type === "col" || d.type === "both") {
      const pct = ((event.clientX - d.rect.left) / d.rect.width) * 100;
      setColSplit(Math.max(20, Math.min(80, Math.round(pct))));
    }
    if (d.type === "row" || d.type === "both") {
      const pct = ((event.clientY - d.rect.top) / d.rect.height) * 100;
      setRowSplit(Math.max(20, Math.min(80, Math.round(pct))));
    }
  };

  const handleSplitPointerUp = (event: React.PointerEvent) => {
    if (splitDrag.current) {
      if (event.currentTarget.hasPointerCapture(event.pointerId)) {
        event.currentTarget.releasePointerCapture(event.pointerId);
      }
      splitDrag.current = null;
      setIsDraggingSplit(false);
    }
  };

  const resizeSplitByKey = (axis: "col" | "row", event: ReactKeyboardEvent) => {
    const change = axis === "col" ? setColSplit : setRowSplit;
    const smaller = axis === "col" ? "ArrowLeft" : "ArrowUp";
    const larger = axis === "col" ? "ArrowRight" : "ArrowDown";
    if (event.key === "Home") change(20);
    else if (event.key === "End") change(80);
    else if (event.key === smaller || event.key === larger) {
      const delta = event.key === smaller ? -1 : 1;
      change(current => Math.min(80, Math.max(20, current + delta)));
    } else if (event.key === "Enter") { setColSplit(50); setRowSplit(50); }
    else return;
    event.preventDefault();
  };

  const locateLabel = () => {
    if (!verifiedLabels || !selectedLabel || !volume) return;
    const dims = verifiedLabels.payload.dimensions_xyz;
    const min = [...dims], max = [-1, -1, -1];
    if (verifiedLabels.payload.region && firstCropIndex < 0) return;
    const start = verifiedLabels.payload.region ? firstCropIndex : 0;
    const stop = verifiedLabels.payload.region ? firstCropIndex + 1 : verifiedLabels.values.length;
    for (let i = start; i < stop; i++) if (verifiedLabels.values[i] === selectedLabel) {
      const p = [i % dims[0], Math.floor(i / dims[0]) % dims[1], Math.floor(i / (dims[0] * dims[1]))];
      p.forEach((n, a) => { min[a] = Math.min(min[a], n); max[a] = Math.max(max[a], n); });
    }
    if (max[0] < 0) return;
    const center = min.map((n, i) => Math.round((n + max[i]) / 2)) as Vec3;
    const sourcePoint = center.map((n, i) => n + verifiedLabels.payload.source_offset_xyz[i]) as Vec3;
    const world = indexToWorld(labelGeometry(verifiedLabels.payload), center);
    setSourceCrosshair(sourcePoint);
    if (detailView === "focus" && volume.focus && !sourcePoint.every((n, i) => n >= volume.focus!.source_extent_xyzxyz[i * 2] && n <= volume.focus!.source_extent_xyzxyz[i * 2 + 1])) setDetailView("context");
    const scene = sceneRef.current;
    if (scene && !scene.contextLost) {
      const camera = scene.renderer.getActiveCamera(), oldFocal = camera.getFocalPoint(), oldPosition = camera.getPosition();
      camera.setFocalPoint(...world); camera.setPosition(...oldPosition.map((n: number, i: number) => n + world[i] - oldFocal[i]));
      scene.renderer.resetCameraClippingRange(); scene.renderWindow.render();
    }
    invalidateFigureCapture();
  };
  useEffect(() => { if (locateRequest) locateLabel(); }, [locateRequest]);

  snapshotRef.current = () => {
    const scene = sceneRef.current;
    if (!volume || !crosshair || !scene || scene.contextLost || !scene.renderer.getActiveCamera) return null;
    const camera = scene.renderer.getActiveCamera();
    const boundLabels = verifiedLabels?.payload === labelPayload && labelPayload?.result.result_id === labelResult?.result_id && labelPayload?.result.revision_hash === labelResult?.revision_hash ? verifiedLabels : null;
    const state: VolumeViewState = {
      t: volume.context.t, channels: volume.context.components.map(c => c.channel_index),
      result: boundLabels?.payload.result ?? null,
      selected_object: boundLabels && selectedLabel ? { ...boundLabels.payload.result, label_id: selectedLabel } : null,
      representation: { mode, extent: detailView, render_mode: renderMode, quality },
      camera: {
        projection: camera.getParallelProjection() ? "parallel" : "perspective",
        position_xyz: [...camera.getPosition()] as Vec3, focal_point_xyz: [...camera.getFocalPoint()] as Vec3,
        view_up_xyz: [...camera.getViewUp()] as Vec3, clipping_range: [...camera.getClippingRange()] as [number, number],
        view_angle_degrees: camera.getViewAngle(), parallel_scale: camera.getParallelProjection() ? camera.getParallelScale() : null,
        frame: volume.context.frame, unit: volume.context.unit,
      },
      crosshair_source_xyz: crosshair.source,
      clipping: { enabled: clipEnabled, axis: (["x", "y", "z"] as const)[clipAxis], position_percent: clipPosition },
      refinement: { target_long_axis: targetLongAxis, focus_region_xyzxyz: volume.focus?.source_extent_xyzxyz ?? null },
      layout: { mode: layout, expanded_pane: expandedPane as VolumePane | null, pane_order: paneOrder as VolumePane[], col_split: colSplit, row_split: rowSplit },
      labels: { ...labelStyle, visible: Boolean(boundLabels && labelStyle.visible) },
    };
    const key = sceneKey([state, externalDisplay]);
    if (snapshotKeyRef.current !== key) {
      if (snapshotKeyRef.current !== null && !sceneLockedRef.current) liveEpochRef.current++;
      snapshotKeyRef.current = key;
    }
    const activeMode = RENDER_MODE_DETAILS[renderMode];
    const rawReady = scene.renderStateSignature === figureRenderStateSignature(volume, mode, detailView, transfers, clipEnabled, clipAxis, clipPosition, slices, activeMode.shade, renderMode, quality);
    const labelsReady = !boundLabels || !labelStyle.visible || labelStyle.opacity <= 0 ? !scene.labelSurface : scene.labelSurface?.labels === boundLabels &&
      scene.labelSurface.signature === sceneKey([boundLabels.payload.data_sha256, labelStyle, selectedLabel]);
    const panesReady = !showFour || !activePayload || slicePlanes.filter(p => !expandedPane || expandedPane === p.id).every(p =>
      workspaceRef.current?.querySelector<HTMLCanvasElement>(`[data-pane="${p.id}"] canvas`)?.dataset.renderBinding === mprCanvasSignature(activePayload, p, crosshair.world, transfers, verifiedLabels, labelStyle, selectedLabel));
    const available = !boundLabels?.payload.region && rawReady && labelsReady && panesReady && !loading && !labelsLoading && !error && !renderError && !labelError && !labelsError && !meshError &&
      contextState === "ready" && verifiedPlanes?.volume === volume && (!labelResult || Boolean(boundLabels)) &&
      scene.imageRecords[0]?.payload === volume.context && (!volume.focus || scene.imageRecords[1]?.payload === volume.focus);
    return { state, liveEpoch: liveEpochRef.current, rendererGeneration, busy: gestureRef.current || wheelTimer.current !== null || isDraggingSplit || capturingFigure.current, available };
  };

  useEffect(() => {
    if (!pendingApply.current || !sceneLockedRef.current) return;
    const pending = pendingApply.current, state = pending.state, scene = sceneRef.current;
    const snapshot = snapshotRef.current();
    if (!snapshot?.available || !scene || !volume) return;
    // Set the camera after all data/representation effects which can refit its clipping range.
    if (state.camera && sceneKey(snapshot.state.camera) !== sceneKey(state.camera)) {
      const camera = scene.renderer.getActiveCamera(), c = state.camera;
      camera.setPosition(...c.position_xyz); camera.setFocalPoint(...c.focal_point_xyz); camera.setViewUp(...c.view_up_xyz);
      camera.setParallelProjection(c.projection === "parallel"); camera.setViewAngle(c.view_angle_degrees);
      if (c.parallel_scale !== null) camera.setParallelScale(c.parallel_scale);
      camera.setClippingRange(...c.clipping_range); scene.orientationWidget.updateMarkerOrientation();
      scene.renderWindow.render(); appliedCameraRef.current = sceneKey(c);
    }
    const frame = requestAnimationFrame(() => {
      if (pendingApply.current !== pending) return;
      const actual = snapshotRef.current();
      const expected = { ...state, camera: state.camera ?? actual?.state.camera };
      if (actual?.available && sceneKey(actual.state) === sceneKey(expected)) {
        clearTimeout(pending.timer); pendingApply.current = null; pending.resolve();
      }
    });
    return () => cancelAnimationFrame(frame);
  });

  if (sceneHandleRef) sceneHandleRef.current = {
    snapshot: () => snapshotRef.current(),
    lock: (locked) => { sceneLockedRef.current = locked; setSceneLocked(locked); },
    apply: async (state) => {
      if (!sceneLockedRef.current || gestureRef.current || wheelTimer.current !== null || !volume) throw new Error("The volume must be idle and locked before applying a shared scene.");
      if (state.t !== volume.context.t || sceneKey(state.channels) !== sceneKey(volume.context.components.map(c => c.channel_index)) ||
          state.result?.result_id !== (verifiedLabels?.payload.result.result_id) || state.result?.revision_hash !== (verifiedLabels?.payload.result.revision_hash))
        throw new Error("Load the exact source, channels and labels before applying this scene.");
      if (pendingApply.current) throw new Error("A shared scene is already being applied.");
      lastOverviewRequest.current = "explicit";
      setMode(state.representation.mode); setRenderMode(state.representation.render_mode); setQuality(state.representation.quality);
      setLayout(state.layout.mode); setExpandedPane(state.layout.expanded_pane); setPaneOrder(state.layout.pane_order); setColSplit(state.layout.col_split); setRowSplit(state.layout.row_split);
      setClipEnabled(state.clipping.enabled); setClipAxis(["x", "y", "z"].indexOf(state.clipping.axis) as 0 | 1 | 2); setClipPosition(state.clipping.position_percent);
      setLabelStyle(state.labels); setSourceCrosshair(state.crosshair_source_xyz);
      setDetailView(state.representation.extent); setTargetLongAxis(state.refinement.target_long_axis);
      selectRef.current?.(state.selected_object?.label_id ?? null);
      if (sceneKey(state.refinement.focus_region_xyzxyz) !== sceneKey(volume.focus?.source_extent_xyzxyz ?? null) || state.refinement.target_long_axis !== targetLongAxis) {
        onRequestRefinement?.({ target_long_axis: state.refinement.target_long_axis, ...(state.refinement.focus_region_xyzxyz ? { focus_region_xyzxyz: state.refinement.focus_region_xyzxyz } : {}) });
      }
      appliedCameraRef.current = null;
      await new Promise<void>((resolve, reject) => {
        const timer = window.setTimeout(() => { if (pendingApply.current?.timer === timer) { pendingApply.current = null; reject(new Error("The exact shared scene did not finish rendering.")); } }, 15000);
        pendingApply.current = { state, resolve, reject, timer };
      });
    },
    capture: async (panes, maxSize) => {
      const before = snapshotRef.current(), scene = sceneRef.current;
      if (!sceneLockedRef.current || !before?.available || before.busy || !scene || !volume || !panes.length) throw new Error("The native volume view is unavailable or changing.");
      const epoch = scene.stateEpoch, renderSignature = scene.renderStateSignature, labelsAtCapture = scene.labelSurface;
      const contextAtCapture = scene.imageRecords[0]?.payload, focusAtCapture = scene.imageRecords[1]?.payload;
      const frames: { pane: VolumePane; source: CanvasImageSource; width: number; height: number }[] = [];
      for (const pane of panes) {
        const host = workspaceRef.current?.querySelector(pane === "volume" ? ".mpr-pane-volume" : `[data-pane="${pane}"]`) as HTMLElement | null;
        if (!host || host.closest("[hidden]") || host.getBoundingClientRect().width < 1) throw new Error("A requested pane is hidden. Show it before capture.");
        if (pane === "volume") {
          const captured = scene.apiWindow.captureNextImage("image/png", { resetCamera: false, size: null, scale: 1 }) as Promise<string>;
          scene.renderWindow.render(); const uri = await captured;
          const img = new Image(); img.src = uri; await img.decode(); frames.push({ pane, source: img, width: img.naturalWidth, height: img.naturalHeight });
        } else {
          const canvas = host.querySelector("canvas"); if (!canvas?.width || !canvas.height) throw new Error("The requested slice is not rendered.");
          frames.push({ pane, source: canvas, width: canvas.width, height: canvas.height });
        }
      }
      await nextFrame();
      const after = snapshotRef.current();
      if (!after?.available || after.busy || after.liveEpoch !== before.liveEpoch || after.rendererGeneration !== before.rendererGeneration || sceneKey(before.state) !== sceneKey(after.state) ||
          sceneRef.current !== scene || scene.contextLost || scene.stateEpoch !== epoch || scene.renderStateSignature !== renderSignature || scene.labelSurface !== labelsAtCapture ||
          scene.imageRecords[0]?.payload !== contextAtCapture || contextAtCapture !== volume.context || scene.imageRecords[1]?.payload !== focusAtCapture || (volume.focus && focusAtCapture !== volume.focus))
        throw new Error("The native scene changed during capture.");
      const cols = frames.length > 1 ? 2 : 1, rows = Math.ceil(frames.length / cols);
      const width = Math.min(maxSize, Math.max(...frames.map(f => f.width)) * cols), cell = Math.floor(width / cols);
      const height = Math.min(maxSize, cell * rows);
      const canvas = document.createElement("canvas"); canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext("2d"); if (!ctx) throw new Error("Cannot compose the rendered panes.");
      ctx.fillStyle = "#151515"; ctx.fillRect(0, 0, width, height);
      frames.forEach((f, i) => { const h = height / rows, scale = Math.min(cell / f.width, (h - 20) / f.height);
        ctx.drawImage(f.source, i % cols * cell + (cell - f.width * scale) / 2, Math.floor(i / cols) * h + 20 + (h - 20 - f.height * scale) / 2, f.width * scale, f.height * scale);
        ctx.fillStyle = "#e0e0e0"; ctx.font = "12px system-ui"; ctx.fillText(f.pane, i % cols * cell + 6, Math.floor(i / cols) * h + 14); });
      return { image: canvas.toDataURL("image/png"), width, height, manifest: {
        schema: "loci.volume-scene-capture/v1", source_id: volume.context.source_id, source_sha256: volume.context.source_sha256,
        state: after.state, display_channels: volumeDisplayChannels(transfers),
        raw_payloads: { context_data_sha256: volume.context.data_sha256, focus_data_sha256: volume.focus?.data_sha256 ?? null },
        labels: verifiedLabels && labelStyle.visible ? { binding: verifiedLabels.payload.result, data_sha256: verifiedLabels.payload.data_sha256,
          rendering: "nearest-sampled-voxel-boundaries", mpr_interpolation: "nearest-native", stride: Array(3).fill(scene.labelSurface?.stride ?? 1) } : null,
        panes, composition: "gui-pane-contact-sheet", image_size: [width, height],
      } };
    },
  };

  useEffect(() => {
    if (!sceneLockedRef.current) changedRef.current?.();
  }, [volume, verifiedPlanes, verifiedLabels, labelStyle, selectedLabel, sourcePoint, slices, mode, renderMode, quality, layout, expandedPane, paneOrder, colSplit, rowSplit, clipEnabled, clipAxis, clipPosition, detailView, targetLongAxis, contextState]);
  useEffect(() => () => {
    if (sceneHandleRef) sceneHandleRef.current = null;
    if (pendingApply.current) { clearTimeout(pendingApply.current.timer); pendingApply.current.reject(new Error("The native volume view closed.")); pendingApply.current = null; }
  }, []);

  const settings = (
    <details ref={settingsRef} open={contactHost ? true : undefined} className="raw-volume-disclosure raw-volume-rendering-detail"
      onKeyDown={(event) => {
        if (event.key === "Escape" && event.currentTarget.open) {
          event.preventDefault(); event.stopPropagation();
          event.currentTarget.open = false;
          event.currentTarget.querySelector("summary")?.focus();
        }
      }}>
      <summary aria-label="Rendering & detail" title="Rendering & detail">{!contactHost && <SlidersHorizontal aria-hidden="true" />}<span>{contactHost ? "Volume" : "Rendering & detail"}</span>
        {clipEnabled && <small className="raw-volume-active-setting">Clip {(["X", "Y", "Z"] as const)[clipAxis]}, {clipPosition}%</small>}
      </summary>
      <div className="raw-volume-settings-panel">
        {volume && crosshair && <fieldset>
          <legend>Source crosshair</legend>
          <div className="raw-volume-slices">
            {(["X", "Y", "Z"] as const).map((label, axis) => <label key={label}>
              {label}<Slider aria-label={`${label} slice`} min={0} max={volume.context.source_dimensions_xyz[axis] - 1}
                value={crosshair.source[axis]} onChange={(event) => {
                  invalidateFigureCapture();
                  const point: Vec3 = [...crosshair.source];
                  point[axis] = Number(event.target.value);
                  setSourceCrosshair(point);
                }} /><output aria-label={`${label} source index`}>{crosshair.source[axis]}</output>
            </label>)}
            <span className="raw-volume-world">World {crosshair.world.map(value => value.toFixed(3)).join(", ")} {volume.context.unit === "um" ? "µm" : volume.context.unit}</span>
          </div>
        </fieldset>}
        <fieldset><legend>Rendering</legend>
          <div className="raw-volume-advanced-controls">
            {mode === "volume" && <label className="raw-volume-quality-control" title="Adjust ray sampling density for the rendered volume">
              <span>Quality</span>
              <Slider
                aria-label="3D rendering quality"
                min={10}
                max={100}
                step={1}
                value={quality}
                aria-valuetext={`${quality}%`}
                onChange={(event) => {
                  invalidateFigureCapture();
                  const next = Number(event.target.value);
                  setQuality(next);
                  onDisplayChange?.({ channels: transfers.length ? volumeDisplayChannels(transfers) : externalDisplay?.channels ?? [], renderMode, quality: next });
                }}
              />
              <span className="raw-volume-quality-val">{quality}%</span>
            </label>}
            <label title="Clip the volume rendering and visible 3D label surface"><input type="checkbox" checked={clipEnabled} onChange={(event) => { invalidateFigureCapture(); setClipEnabled(event.target.checked); }} />Clip</label>
            {clipEnabled ? (
              <><label>Axis<select aria-label="Clipping axis" value={clipAxis} onChange={(event) => { invalidateFigureCapture(); setClipAxis(Number(event.target.value) as 0 | 1 | 2); }}><option value={0}>X</option><option value={1}>Y</option><option value={2}>Z</option></select></label><label>Position<Slider aria-label="Clipping position" min={0} max={100} value={clipPosition} onChange={(event) => { invalidateFigureCapture(); setClipPosition(Number(event.target.value)); }} /></label></>
            ) : null}
            {volume?.context.refinement?.focus_supported && onRequestRefinement ? <>
              <label>Detail span<select aria-label="Detail span" value={detailSpan}
                onChange={(event) => setDetailSpan(event.target.value)}>
                <option value={32}>32 voxels</option><option value={64}>64 voxels</option><option value={96}>96 voxels</option>
                <option value="wide">256 × 256 × 64 voxels (XYZ)</option>
              </select></label>
              <button type="button" onClick={() => requestFocus()}>Detail at crosshair</button>
            </> : null}
            {activePayload && verifiedPlanes?.volume === volume && <span className="raw-volume-world">
              {activePayload.role === "whole-volume-context" ? "Whole volume" : "Focus"} {activePayload.dimensions_xyz.join(" × ")} (XYZ), level {activePayload.level}
              <br />Estimated memory {displayMemory(activePayload.sampling.estimated_aggregate_bytes)} of {displayMemory(activePayload.sampling.aggregate_budget_bytes)} budget
            </span>}
          </div>
        </fieldset>
        <details className="raw-volume-controls-guide">
          <summary>Controls &amp; sampling</summary>
          <div className="raw-volume-guide-content">
            <p><strong>Slice panes.</strong> {verifiedLabels ? "Click a label to select it. " : ""}Drag the crosshair to pick a location. Scroll or use ↑ and ↓ to step through slices.</p>
            <p><strong>3D view.</strong> Drag to orbit. Right-drag or Shift-drag to pan. Scroll, pinch or Ctrl-drag to zoom. XY, XZ and YZ face the corresponding source plane.</p>
            <p>{mode === "volume" ? "Arrow keys orbit." : "Arrow keys move the source X and Y indices. Page Up and Page Down move Z."} Shift plus an arrow key pans. + and − zoom. R restores the fitted camera for the active extent.</p>
            {volume?.focus && mode === "volume" && <p>MIP shows the brightest sample along each ray through the focus volume.</p>}
            <p><strong>Sampling.</strong> Raw slices use linear interpolation. {verifiedLabels && "Labels use nearest native sampling. The 3D label surface is a bounded voxel approximation. "}{activePayload?.frame === "image" ? "Slice panes follow source coordinates." : activePayload ? "Slice panes follow the radiological patient frame." : ""} The linked crosshair gives the level-zero source location. Use native source data for measurements.</p>
            {onExportFigure && <p><strong>Figure export.</strong> The PNG records the 3D pane and its display provenance. Hide labels to export the raw-volume figure.</p>}
          </div>
        </details>
        {onExportFigure ? <button type="button" disabled={exporting || loading || !volume || contextState !== "ready" || Boolean(error || renderError) || Boolean(verifiedLabels && labelStyle.visible)}
          onClick={() => void exportFigure()} title={verifiedLabels && labelStyle.visible ? "Hide labels to export a raw-volume figure. Open Controls & sampling for the figure scope." : "Export the 3D pane with its exact display provenance; the separate slice panes are not included"}>
          {exporting ? "Exporting…" : "Export PNG…"}
        </button> : null}
      </div>
    </details>
  );

  // The renderer only holds the requested subset. Keep other source channels
  // reachable here, without inventing a range or loading their voxels.
  const dockChannels = sourceChannels && externalDisplay
    ? externalDisplay.channels.map(({ channel, visible }) => {
        const transfer = volume && transfers.find(item => item.channel_index === channel);
        return { channel, transfer, visible: visible && (sourceChannels.requested?.includes(channel) ?? true) };
      })
    : transfers.map(transfer => ({ channel: transfer.channel_index, transfer, visible: transfer.visible }));
  const atCapacity = Boolean(sourceChannels) && dockChannels.filter(item => item.visible).length >= 4;
  const pendingChannels = sceneLocked || sourceChannels?.disabled;

  return (
    <section ref={workspaceRef} className="raw-volume" aria-label="Raw whole-volume viewport" aria-busy={sceneLocked}
      onPointerDownCapture={(event) => { if (sceneLockedRef.current) { event.preventDefault(); event.stopPropagation(); return; } gestureRef.current = true; liveEpochRef.current++; }}
      onPointerUpCapture={() => { gestureRef.current = false; window.setTimeout(() => changedRef.current?.(), 0); }}
      onPointerCancelCapture={() => { gestureRef.current = false; changedRef.current?.(); }}
      onWheelCapture={(event) => { if (sceneLockedRef.current && !containerRef.current?.contains(event.target as Node)) event.stopPropagation(); }}
      onKeyDownCapture={(event) => { if (sceneLockedRef.current) { event.preventDefault(); event.stopPropagation(); return; } liveEpochRef.current++; window.setTimeout(() => changedRef.current?.(), 0); }}
      data-layout={showFour ? "four" : "single"}
      data-expanded-pane={expandedPane ?? "none"}
      data-source-id={volume?.context.source_id}
      data-source-sha256={volume?.context.source_sha256}
      data-context-dimensions={volume?.context.dimensions_xyz.join("x")}
      data-context-byte-length={volume?.context.byte_length}
      data-context-level={volume?.context.level}
      data-context-target={targetLongAxis}
      data-active-view={activePayload?.role}
      data-focus-extent={volume?.focus?.source_extent_xyzxyz.join(",")}
      data-focus-byte-length={volume?.focus?.byte_length}
      data-focus-native-steps={volume?.focus ? String(focusUsesNativeSteps) : undefined}
      data-transfer-ranges={transfers.map((component) => `${component.window.low}:${component.window.high}`).join(",")}
      data-transfer-range-basis={volume?.context.components.map((component) => component.provenance.range).join(",")}>
      <div className="raw-volume-toolbar" role="group" aria-label="Volume view controls">
        <div className="raw-volume-segment" role="group" aria-label="Volume layout">
          <button type="button" aria-label="Four panes" title="Four panes" aria-pressed={showFour} onClick={() => { invalidateFigureCapture(); setLayout("four"); setExpandedPane(null); }}><Grid2X2 aria-hidden="true" /><span>Four panes</span></button>
          <button type="button" aria-label="3D view" title="Single 3D view" aria-pressed={!showFour} onClick={() => { invalidateFigureCapture(); setLayout("single"); setExpandedPane(null); }}><Box aria-hidden="true" /><span>3D view</span></button>
        </div>
        <div className="raw-volume-segment" role="group" aria-label="Rendering mode">
          <button type="button" aria-pressed={mode === "volume"} onClick={() => { invalidateFigureCapture(); setMode("volume"); }} title="Render the volume along each camera ray">Volume</button>
          <button type="button" aria-pressed={mode === "mpr"} onClick={() => { invalidateFigureCapture(); setMode("mpr"); }} title="Show the three intersecting source-grid planes in 3D">MPR</button>
        </div>
        {mode === "volume" &&
          <label className="raw-volume-control" title="Volume rendering mode">
            <span className="raw-volume-mode-label">Mode</span>
            <select
              aria-label="3D rendering mode"
              value={renderMode}
              onChange={(event) => {
                invalidateFigureCapture();
                const next = event.target.value as VolumeRenderMode;
                setRenderMode(next);
                onDisplayChange?.({ channels: transfers.length ? volumeDisplayChannels(transfers) : externalDisplay?.channels ?? [], renderMode: next, quality });
              }}
            >
              {Object.entries(RENDER_MODE_DETAILS).map(([key, details]) => (
                <option key={key} value={key} title={details.title}>
                  {details.label}
                </option>
              ))}
            </select>
          </label>
        }
        {contactHost ? createPortal(settings, contactHost) : settings}
      </div>
      <div
        ref={panesContainerRef}
        className={`raw-volume-panes ${showFour && !expandedPane ? "raw-volume-panes-four" : "raw-volume-panes-single"} ${isDraggingSplit ? "is-splitting" : ""}`}
        style={{ "--volume-column": `${colSplit}%`, "--volume-row": `${rowSplit}%` } as CSSProperties}
      >
        {slicePlanes.map((plane) => (
          <div
            className="mpr-pane-slot"
            key={plane.id}
            hidden={Boolean(!showFour || (expandedPane && expandedPane !== plane.id))}
            style={{ order: paneOrder.indexOf(plane.id) >= 0 ? paneOrder.indexOf(plane.id) : 0 }}
          >
            {activePayload && sliceValues && crosshair ? (
              <MprSlicePane
                payload={activePayload}
                values={sliceValues}
                plane={plane}
                crosshair={crosshair.world}
                visible={showFour && (!expandedPane || expandedPane === plane.id)}
                transfers={transfers}
                expanded={expandedPane === plane.id}
                onExpand={() => togglePane(plane.id)}
                onCrosshair={moveCrosshair}
                onSwap={() => swapWithNext(plane.id)}
                stroke={!sceneLocked && stroke?.payload === regionPayload ? stroke : null}
                region={activeRegion}
                regionPayload={activeRegion ? regionPayload : null}
                labels={verifiedLabels} labelStyle={labelStyle} selectedLabel={selectedLabel} onSelectLabel={onSelectLabel}
              />
            ) : null}
          </div>
        ))}
        <section
          key="volume"
          className="mpr-pane mpr-pane-volume"
          aria-label="3D view"
          hidden={Boolean(showFour && expandedPane && expandedPane !== "volume")}
          style={{ order: paneOrder.indexOf("volume") >= 0 ? paneOrder.indexOf("volume") : 3 }}
        >
          <header className="mpr-pane-header">
            <span className="mpr-plane-mark" />
            <strong>3D</strong>
            <div className="raw-volume-camera-tools" role="group" aria-label="3D camera">
              {sourcePlanes.map(plane => <button key={plane.sourcePlane} type="button"
                aria-label={`View along source ${plane.sourcePlane}`} title={`Face the source ${plane.sourcePlane} plane`}
                disabled={sceneLocked}
                onClick={() => changeCamera(camera => orientToSourcePlane(camera, plane))}>{plane.sourcePlane}</button>)}
              <button type="button" aria-label="Reset camera" title="Restore the fitted camera for this extent (R)"
                disabled={sceneLocked || !cameraReady}
                onClick={resetCamera}><RotateCcw aria-hidden="true" /></button>
            </div>
            {showFour ? (
              <button
                type="button"
                className="mpr-swap"
                aria-label="Swap 3D view position"
                title="Swap with next quadrant"
                onClick={() => swapWithNext("volume")}
              >
                <ArrowLeftRight size={13} aria-hidden="true" />
              </button>
            ) : null}
            {showFour ? (
              <button type="button" className="mpr-expand" aria-label={`${expandedPane === "volume" ? "Restore" : "Expand"} 3D view`} onClick={() => togglePane("volume")}>
                {expandedPane === "volume" ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}
              </button>
            ) : null}
          </header>
          <div className="raw-volume-stage" ref={syncContainer} aria-label="Interactive three-dimensional volume"
            tabIndex={0} onKeyDownCapture={onStageKeyDown} onPointerDown={(event) => {
              event.currentTarget.focus({ preventScroll: true }); invalidateFigureCapture();
            }} onContextMenu={(event) => event.preventDefault()} />
          <footer className="mpr-pane-footer" aria-label="3D display sampling">
            <span>{activePayload ? `${mode === "mpr" ? "MPR" : "Volume"}, L${activePayload.level}` : "3D display unavailable"}</span>
            <span title={`Rotating source XYZ axes, ${activePayload?.frame ?? "image"} frame`}>
              <span className="raw-volume-axis-detail">Rotating source XYZ axes, </span>{activePayload?.frame ?? "image"}<span className="raw-volume-axis-detail"> frame</span>
            </span>
            {verifiedLabels && labelStyle.visible && <span title="Bounded voxel surface for display, not native measurement geometry">Labels: bounded surface</span>}
          </footer>
        </section>
        {showFour && !expandedPane && (
          <>
            <div
              className={`raw-volume-divider-v ${splitDrag.current?.type === "col" ? "is-dragging" : ""}`}
              tabIndex={0} role="separator" aria-label="Resize pane columns" aria-orientation="vertical"
              aria-valuemin={20} aria-valuemax={80} aria-valuenow={colSplit} onKeyDown={event => resizeSplitByKey("col", event)}
              title="Drag or use Left and Right to resize columns. Double-click or press Enter to reset."
              onPointerDown={(e) => handleSplitPointerDown("col", e)}
              onPointerMove={handleSplitPointerMove}
              onPointerUp={handleSplitPointerUp}
              onPointerCancel={handleSplitPointerUp}
              onDoubleClick={() => { setColSplit(50); setRowSplit(50); }}
            />
            <div
              className={`raw-volume-divider-h ${splitDrag.current?.type === "row" ? "is-dragging" : ""}`}
              tabIndex={0} role="separator" aria-label="Resize pane rows" aria-orientation="horizontal"
              aria-valuemin={20} aria-valuemax={80} aria-valuenow={rowSplit} onKeyDown={event => resizeSplitByKey("row", event)}
              title="Drag or use Up and Down to resize rows. Double-click or press Enter to reset."
              onPointerDown={(e) => handleSplitPointerDown("row", e)}
              onPointerMove={handleSplitPointerMove}
              onPointerUp={handleSplitPointerUp}
              onPointerCancel={handleSplitPointerUp}
              onDoubleClick={() => { setColSplit(50); setRowSplit(50); }}
            />
            <div
              className={`raw-volume-divider-center ${splitDrag.current?.type === "both" ? "is-dragging" : ""}`}
              title="Drag to resize both dimensions; double-click to reset"
              onPointerDown={(e) => handleSplitPointerDown("both", e)}
              onPointerMove={handleSplitPointerMove}
              onPointerUp={handleSplitPointerUp}
              onPointerCancel={handleSplitPointerUp}
              onDoubleClick={() => { setColSplit(50); setRowSplit(50); }}
            />
          </>
        )}
      </div>
      {dockChannels.length > 0 ? <div className="raw-volume-dock" role="group" aria-label="Volume channels" onKeyDown={channelKey}>
        <div className="raw-volume-channels">{dockChannels.map(({ channel, transfer: component, visible }) => {
        const limit = atCapacity && !visible ? "Hide a channel first. Up to four can be shown in 3D." : undefined;
        const name = component?.name || sourceChannels?.names[channel] || `Channel ${channel + 1}`;
        const id = channelGroup + "-" + channel;
        const defaults = volume?.context.components.find(item => item.channel_index === channel);
        const histogram = contextHistograms.find(item => item.channel_index === channel);
        return <div className="raw-volume-tab" key={channel}>
          <label className="raw-volume-visibility" title={limit}>
          <input type="checkbox" id={id} aria-label={`${name} visible`} checked={visible}
            disabled={pendingChannels || Boolean(limit)} aria-description={limit}
            onChange={event => {
              const checked = event.target.checked;
              if (sourceChannels) sourceChannels.onVisibility(channel, checked);
              else updateTransfer(channel, value => ({ ...value, visible: checked }));
            }} />
          </label>
          {!component ? <label className="raw-volume-unloaded" htmlFor={id} title={limit ?? name}>
            <span className="raw-volume-channel-name">{name}</span>
          </label> : <details className="raw-volume-channel" name={channelGroup}>
          <summary title={component.name + " — Edit display range, colour and opacity"}>
            <span className="raw-volume-swatch" style={{ backgroundColor: rgbHex(component.color_rgb) }} />
            <span className="raw-volume-channel-name">{component.name}</span><small>{component.window.low.toLocaleString()}–{component.window.high.toLocaleString()}</small><ChevronDown aria-hidden="true" /></summary>
          <div className="raw-volume-channel-settings" role="group" aria-label={component.name + " display settings"}>
            <div className="raw-volume-adjustments">
            <label>Colour<input aria-label={`${component.name} colour`} type="color" value={rgbHex(component.color_rgb)}
              onChange={(event) => { const color = hexRgb(event.target.value); if (color) updateTransfer(component.channel_index, (value) => ({ ...value, color_rgb: color })); }} /></label>
            <label>Low<TransferNumber label={`${component.name} low`} value={component.window.low}
              onCommit={(low) => { if (low >= component.window.high) return false; updateTransfer(component.channel_index, (value) => ({ ...value, window: { ...value.window, low } })); return true; }} /></label>
            <label>High<TransferNumber label={`${component.name} high`} value={component.window.high}
              onCommit={(high) => { if (high <= component.window.low) return false; updateTransfer(component.channel_index, (value) => ({ ...value, window: { ...value.window, high } })); return true; }} /></label>
            <label>Gamma<TransferNumber label={`${component.name} gamma`} value={component.window.gamma} minimum={0.1} maximum={10}
              onCommit={(gamma) => { updateTransfer(component.channel_index, (value) => ({ ...value, window: { ...value.window, gamma } })); return true; }} /></label>
            <label className="raw-volume-opacity">Opacity <output aria-label={`${component.name} opacity value`}>{component.opacity}</output><Slider aria-label={`${component.name} opacity`} min={0} max={1} step={0.01} value={component.opacity}
              onChange={(event) => updateTransfer(component.channel_index, (value) => ({ ...value, opacity: Number(event.target.value) }))} /></label>
            <button type="button" disabled={!defaults} onClick={() => defaults && updateTransfer(component.channel_index, () => ({ ...defaults }))}>Reset channel</button>
            </div>
            {histogram ? <div className="raw-volume-histogram">
              <HistogramPlot records={[asHistogramRecord(histogram)]} low={component.window.low} high={component.window.high}
                colors={[rgbHex(component.color_rgb)]} label={`${component.name} whole-context display volume`}
                onRange={(low, high) => updateTransfer(component.channel_index, (value) => ({ ...value, window: { ...value.window, low, high } }))} />
              <small>Whole-context display sample, level {histogram.basis.level}, T {histogram.basis.t}, {histogram.sample_count.toLocaleString()} values, {histogram.basis.seed.replaceAll("-", " ")}</small>
            </div> : null}
          </div>
          </details>}
        </div>;
      })}</div>
      </div> : null}
      <div className="raw-volume-review">
      {activeRegion && <p>Slice outline <strong>{outline ? "Correction sphere" : activeRegion.name}</strong></p>}
      {verifiedLabels?.payload.region && <p role="status">Native label region with inclusive XYZ bounds {verifiedLabels.payload.region.source_extent_xyzxyz.join(", ")}, Objects may extend beyond these bounds.</p>}
      {meshError ? <p className="raw-volume-export-status" role="status">{meshError}</p> : null}
      {exportError ? <p className="raw-volume-export-status raw-volume-export-error" role="alert">{exportError}</p> : null}
      {exportStatus ? <p className="raw-volume-export-status" role="status">{exportStatus}</p> : null}
      {regionExecute && regionPayload && <VolumeContactPanel host={contactHost} payload={regionPayload}
        execute={regionExecute} onCorrected={onVolumeCorrected} selectedLabel={selectedLabel}
        getCrosshair={() => sourcePoint} onOutline={setOutline}
        onBrush={setStroke} slicesVisible={showFour && expandedPane !== "volume" && !sceneLocked}
        onShowSlices={() => {
          invalidateFigureCapture();
          setLayout("four");
          if (expandedPane === "volume") setExpandedPane(null);
        }}
        resume={pendingCorrection}
        onCenter={(point, resume, needsDetail) => {
          setSourceCrosshair(point);
          setLayout("four");
          setExpandedPane(null);
          if (needsDetail && onRequestRefinement) {
            setPendingCorrection(resume);
            requestFocus(point);
          }
        }}
        onLocate={(label, point) => {
          onSelectLabel?.(label);
          setSourceCrosshair(point);
          setLayout("four");
          setExpandedPane(null);
          const extent = verifiedLabels?.payload.region?.source_extent_xyzxyz;
          if (extent && point.some((v, i) => v < extent[2*i] || v > extent[2*i+1])) requestFocus(point);
        }} />}
      {regionExecute && regionPayload && <VolumeRegionPanel key={regionPayload.result.revision_hash} execute={regionExecute} payload={regionPayload}
        onLocate={box => {
          setOutline(null);
          setSourceCrosshair("center_source_xyz" in box ? box.center_source_xyz : box.start_xyz.map((n,i) => Math.floor((n + box.stop_xyz[i] - 1) / 2)) as Vec3);
          setLayout("four"); setExpandedPane(null);
        }}
        onBox={box => {
          if (box) setOutline(null);
          setRegion(box ? {payload: regionPayload, box} : null);
        }} />}
      {onSelectLabel && (labelResult || labelsLoading || labelsError || labelError) ? <VolumeWorkspaceControls resultName={labelResult?.name} revisionShort={labelResult?.revision_hash.slice(0, 8)}
        selectedObject={selectedLabel} readiness={labelsLoading ? "loading" : !labelResult ? "raw-only" : verifiedLabels ? "ready" : "unavailable"}
        busy={sceneLocked} error={labelsError || labelError} labelsVisible={labelStyle.visible} labelOpacity={labelStyle.opacity} selectedOnly={labelStyle.selected_only}
        canLocate={Boolean(verifiedLabels && selectedLabel && (!verifiedLabels.payload.region || firstCropIndex >= 0))} canCorrect={Boolean(verifiedLabels && !verifiedLabels.payload.region && selectedLabel && onCorrectLabel)}
        correctionReason={verifiedLabels?.payload.region ? "Locate moves to the first matching voxel in this crop (ZYX order). Plane corrections require the complete result grid." : selectedLabel ? "Corrections open on an exact native source plane and create a new measured result." : null}
        selectionHiddenReason={selectedLabel && clipEnabled ? "Clipping may hide the selected object. Locate object moves the crosshair; clipping stays unchanged." : undefined}
        onVisibilityChange={(visible) => setLabelStyle(s => ({ ...s, visible }))} onOpacityChange={(opacity) => setLabelStyle(s => ({ ...s, opacity }))}
        onSelectedOnlyChange={(selected_only) => setLabelStyle(s => ({ ...s, selected_only }))} onLocateObject={locateLabel}
        onCorrectObject={() => { if (verifiedLabels && selectedLabel) onCorrectLabel?.(selectedLabel, Math.max(0, Math.min(verifiedLabels.payload.dimensions_xyz[2] - 1, (crosshair?.source[2] ?? verifiedLabels.payload.source_offset_xyz[2]) - verifiedLabels.payload.source_offset_xyz[2]))); }}
        onClearSelection={() => {
          setLabelStyle(style => style.selected_only ? { ...style, selected_only: false } : style);
          onSelectLabel(null);
        }} /> : null}
      </div>
      <footer className="raw-volume-status" aria-live="polite">
        {volume?.focus ? <div className="raw-volume-segment" role="group" aria-label="Displayed volume extent">
          <button type="button" aria-pressed={detailView === "context"} onClick={() => { invalidateFigureCapture(); setDetailView("context"); }}>Whole</button>
          <button type="button" aria-pressed={detailView === "focus"} disabled={!focusContainsCrosshair}
            title={focusContainsCrosshair ? "Show detail around the current crosshair" : "Move the crosshair into this focus region, or request new detail"}
            onClick={() => { invalidateFigureCapture(); setDetailView("focus"); }}>Focus</button>
        </div> : null}
        <span>{error ?? renderError ?? (loading ? "Loading bounded whole-volume detail…" : (contextState === "ready" ? caption : contextState === "lost" ? "Graphics context lost. Waiting for restoration…" : "Restoring volume renderer…") ?? "Choose a 3D scalar source.")}</span>
        {volume ? <details className="raw-volume-grid-info"><summary>Grid details</summary><small>Whole context, nearest whole extent, level {volume.context.level}, {volume.context.byte_length.toLocaleString()} bytes
          {volume.focus ? `, Focus ${volume.focus.source_extent_xyzxyz.join(", ")} shown separately (${volume.focus.byte_length.toLocaleString()} bytes; ${focusUsesNativeSteps ? "native source steps" : "sampled source steps"})` : ""}</small></details> : null}
      </footer>
    </section>
  );
}
