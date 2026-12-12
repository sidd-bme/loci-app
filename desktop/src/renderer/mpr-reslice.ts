import type { RawVolumeComponent, RawVolumePayload } from "./RawVolumeViewport";

export type MprPayload = Pick<RawVolumePayload,
  "dimensions_xyz" | "origin_xyz" | "spacing_xyz" | "direction_3x3" | "frame" | "components">;

export type Vec3 = [number, number, number];
export type MprPlane = {
  id: "axial" | "coronal" | "sagittal";
  label: string;
  u: Vec3;
  v: Vec3;
  normal: Vec3;
  edges: [string, string, string, string]; // left, right, top, bottom
};
export type MprGrid = {
  width: number; height: number;
  uMin: number; uMax: number; vMin: number; vMax: number;
  normalPosition: number;
};
export type MprScalars = Uint8Array | Int8Array | Uint16Array | Int16Array | Uint32Array | Int32Array | Float32Array;

export const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export function indexToWorld(payload: MprPayload, index: Vec3): Vec3 {
  return [0, 1, 2].map((row) => payload.origin_xyz[row] + [0, 1, 2].reduce(
    (sum, col) => sum + payload.direction_3x3[col * 3 + row] * payload.spacing_xyz[col] * index[col], 0,
  )) as Vec3;
}

// The payload validator requires an orthonormal direction matrix. Its inverse
// is the transpose; anisotropic spacing is removed after this rotation.
export function worldToIndex(payload: MprPayload, world: Vec3, index: Vec3 = [0, 0, 0]): Vec3 {
  const dx = world[0] - payload.origin_xyz[0];
  const dy = world[1] - payload.origin_xyz[1];
  const dz = world[2] - payload.origin_xyz[2];
  const direction = payload.direction_3x3;
  for (let col = 0; col < 3; col++) {
    const start = col * 3;
    // Keep the XYZ sum order for nearest-voxel rounding at boundaries.
    index[col] = (0 + direction[start] * dx + direction[start + 1] * dy + direction[start + 2] * dz) / payload.spacing_xyz[col];
  }
  return index;
}

export function sourceGridPlanes(direction: MprPayload["direction_3x3"]): (MprPlane & { sourcePlane: string })[] {
  const [x, y, z] = [0, 1, 2].map((axis) => direction.slice(axis * 3, axis * 3 + 3) as Vec3);
  const minusZ = z.map((value) => -value) as Vec3;
  return [
    { sourcePlane: "XY", id: "axial", label: "XY plane", u: x, v: y, normal: z, edges: ["−X", "+X", "−Y", "+Y"] },
    { sourcePlane: "XZ", id: "coronal", label: "XZ plane", u: x, v: minusZ, normal: y, edges: ["−X", "+X", "+Z", "−Z"] },
    { sourcePlane: "YZ", id: "sagittal", label: "YZ plane", u: y, v: minusZ, normal: x, edges: ["−Y", "+Y", "+Z", "−Z"] },
  ];
}

export function mprPlanes(payload: MprPayload): MprPlane[] {
  if (payload.frame === "image") return sourceGridPlanes(payload.direction_3x3);
  // Radiological convention, in the declared patient frame. These planes are
  // genuinely world-aligned even for oblique acquisition directions.
  const sign = payload.frame === "LPS" ? 1 : -1;
  return [
    { id: "axial", label: "Axial", u: [sign, 0, 0], v: [0, sign, 0], normal: [0, 0, 1], edges: ["R", "L", "A", "P"] },
    { id: "coronal", label: "Coronal", u: [sign, 0, 0], v: [0, 0, -1], normal: [0, sign, 0], edges: ["R", "L", "S", "I"] },
    { id: "sagittal", label: "Sagittal", u: [0, sign, 0], v: [0, 0, -1], normal: [sign, 0, 0], edges: ["A", "P", "S", "I"] },
  ];
}

export function planeGrid(payload: MprPayload, plane: MprPlane, crosshair: Vec3): MprGrid {
  const corners: Vec3[] = [];
  for (const x of [0, payload.dimensions_xyz[0] - 1])
    for (const y of [0, payload.dimensions_xyz[1] - 1])
      for (const z of [0, payload.dimensions_xyz[2] - 1]) corners.push(indexToWorld(payload, [x, y, z]));
  const us = corners.map((p) => dot(p, plane.u)), vs = corners.map((p) => dot(p, plane.v));
  const uMin = Math.min(...us), uMax = Math.max(...us), vMin = Math.min(...vs), vMax = Math.max(...vs);
  const span = Math.max(uMax - uMin, vMax - vMin, Math.min(...payload.spacing_xyz));
  const edge = Math.min(384, Math.max(...payload.dimensions_xyz));
  return { uMin, uMax, vMin, vMax, normalPosition: dot(crosshair, plane.normal),
    width: Math.max(1, Math.round((uMax - uMin) / span * (edge - 1)) + 1),
    height: Math.max(1, Math.round((vMax - vMin) / span * (edge - 1)) + 1) };
}

export function planePoint(plane: MprPlane, grid: MprGrid, x: number, y: number, world: Vec3 = [0, 0, 0]): Vec3 {
  const u = grid.uMin + x * (grid.uMax - grid.uMin);
  const v = grid.vMin + y * (grid.vMax - grid.vMin);
  for (let axis = 0; axis < 3; axis++) {
    world[axis] = plane.u[axis] * u + plane.v[axis] * v + plane.normal[axis] * grid.normalPosition;
  }
  return world;
}

export function sampleTrilinear(payload: MprPayload, values: MprScalars, index: Vec3, component: number): number | null {
  const dims = payload.dimensions_xyz;
  if (index.some((value, axis) => !Number.isFinite(value) || value < -1e-6 || value > dims[axis] - 1 + 1e-6)) return null;
  const p = index.map((value, axis) => Math.max(0, Math.min(dims[axis] - 1, value)));
  const lo = p.map(Math.floor), hi = lo.map((value, axis) => Math.min(value + 1, dims[axis] - 1));
  const f = p.map((value, axis) => value - lo[axis]);
  let sum = 0;
  for (let z = 0; z < 2; z++) for (let y = 0; y < 2; y++) for (let x = 0; x < 2; x++) {
    const offset = (((z ? hi[2] : lo[2]) * dims[1] + (y ? hi[1] : lo[1])) * dims[0] + (x ? hi[0] : lo[0])) * payload.components.length + component;
    sum += values[offset] * (x ? f[0] : 1 - f[0]) * (y ? f[1] : 1 - f[1]) * (z ? f[2] : 1 - f[2]);
  }
  return sum;
}

export function renderMpr(
  payload: MprPayload,
  values: MprScalars,
  plane: MprPlane,
  grid: MprGrid,
  transfers: RawVolumeComponent[],
  reusableOutput?: Uint8ClampedArray,
): Uint8ClampedArray {
  const outputLength = grid.width * grid.height * 4;
  const output = reusableOutput && reusableOutput.length === outputLength
    ? reusableOutput
    : new Uint8ClampedArray(outputLength);
  // The world-to-index mapping is affine. Transform three points once instead
  // of allocating and multiplying matrices for every rendered pixel.
  const uStart = grid.width > 1 ? 0 : 0.5;
  const vStart = grid.height > 1 ? 0 : 0.5;
  const origin = worldToIndex(payload, planePoint(plane, grid, uStart, vStart));
  const endU = worldToIndex(payload, planePoint(plane, grid, grid.width > 1 ? 1 : 0.5, vStart));
  const endV = worldToIndex(payload, planePoint(plane, grid, uStart, grid.height > 1 ? 1 : 0.5));
  const uSteps = Math.max(1, grid.width - 1);
  const vSteps = Math.max(1, grid.height - 1);
  const dux = (endU[0] - origin[0]) / uSteps;
  const duy = (endU[1] - origin[1]) / uSteps;
  const duz = (endU[2] - origin[2]) / uSteps;
  const dvx = (endV[0] - origin[0]) / vSteps;
  const dvy = (endV[1] - origin[1]) / vSteps;
  const dvz = (endV[2] - origin[2]) / vSteps;

  const dims = payload.dimensions_xyz;
  const nx = dims[0];
  const ny = dims[1];
  const nz = dims[2];
  const maxX = nx - 1;
  const maxY = ny - 1;
  const maxZ = nz - 1;
  const nComp = payload.components.length;
  const activeChannels: Array<{
    component: number;
    low: number;
    span: number;
    invGamma: number;
    gammaIsOne: boolean;
    opacity: number;
    r: number;
    g: number;
    b: number;
  }> = [];
  for (let component = 0; component < transfers.length; component++) {
    const t = transfers[component];
    if (!t.visible || t.opacity <= 0) continue;
    activeChannels.push({
      component,
      low: t.window.low,
      span: t.window.high - t.window.low,
      invGamma: 1 / t.window.gamma,
      gammaIsOne: t.window.gamma === 1,
      opacity: t.opacity,
      r: t.color_rgb[0],
      g: t.color_rgb[1],
      b: t.color_rgb[2],
    });
  }

  const originX = origin[0];
  const originY = origin[1];
  const originZ = origin[2];

  for (let y = 0; y < grid.height; y++) {
    const yDvX = y * dvx;
    const yDvY = y * dvy;
    const yDvZ = y * dvz;
    for (let x = 0; x < grid.width; x++) {
      // Preserve left-to-right (origin + x*du) + y*dv order to stay byte-identical with affine stepping.
      const px = originX + x * dux + yDvX;
      const py = originY + x * duy + yDvY;
      const pz = originZ + x * duz + yDvZ;
      const offset = (y * grid.width + x) * 4;
      output[offset + 3] = 255;
      if (
        !activeChannels.length ||
        !Number.isFinite(px) || px < -1e-6 || px > maxX + 1e-6 ||
        !Number.isFinite(py) || py < -1e-6 || py > maxY + 1e-6 ||
        !Number.isFinite(pz) || pz < -1e-6 || pz > maxZ + 1e-6
      ) {
        output[offset] = 0;
        output[offset + 1] = 0;
        output[offset + 2] = 0;
        continue;
      }
      const cx = px < 0 ? 0 : px > maxX ? maxX : px;
      const cy = py < 0 ? 0 : py > maxY ? maxY : py;
      const cz = pz < 0 ? 0 : pz > maxZ ? maxZ : pz;
      const lx = Math.floor(cx);
      const ly = Math.floor(cy);
      const lz = Math.floor(cz);
      const hx = lx + 1 < maxX ? lx + 1 : maxX;
      const hy = ly + 1 < maxY ? ly + 1 : maxY;
      const hz = lz + 1 < maxZ ? lz + 1 : maxZ;
      const fx = cx - lx;
      const fy = cy - ly;
      const fz = cz - lz;
      const ox = 1 - fx;
      const oy = 1 - fy;
      const oz = 1 - fz;

      const rowLo = lz * ny;
      const rowHi = hz * ny;
      const base00 = (rowLo + ly) * nx;
      const base01 = (rowLo + hy) * nx;
      const base10 = (rowHi + ly) * nx;
      const base11 = (rowHi + hy) * nx;
      const o000 = (base00 + lx) * nComp;
      const o001 = (base00 + hx) * nComp;
      const o010 = (base01 + lx) * nComp;
      const o011 = (base01 + hx) * nComp;
      const o100 = (base10 + lx) * nComp;
      const o101 = (base10 + hx) * nComp;
      const o110 = (base11 + lx) * nComp;
      const o111 = (base11 + hx) * nComp;

      let r = 0;
      let g = 0;
      let b = 0;
      for (let i = 0; i < activeChannels.length; i++) {
        const ch = activeChannels[i];
        const c = ch.component;
        // Preserve sampleTrilinear's (((v * wx) * wy) * wz) multiplication and z/y/x sum order.
        const scalar =
          values[o000 + c] * ox * oy * oz +
          values[o001 + c] * fx * oy * oz +
          values[o010 + c] * ox * fy * oz +
          values[o011 + c] * fx * fy * oz +
          values[o100 + c] * ox * oy * fz +
          values[o101 + c] * fx * oy * fz +
          values[o110 + c] * ox * fy * fz +
          values[o111 + c] * fx * fy * fz;
        const clamped = Math.max(0, Math.min(1, (scalar - ch.low) / ch.span));
        const normalized = ch.gammaIsOne ? clamped : Math.pow(clamped, ch.invGamma);
        const intensity = normalized * ch.opacity;
        r += intensity * ch.r;
        g += intensity * ch.g;
        b += intensity * ch.b;
      }
      output[offset] = Math.round(Math.min(1, r) * 255);
      output[offset + 1] = Math.round(Math.min(1, g) * 255);
      output[offset + 2] = Math.round(Math.min(1, b) * 255);
    }
  }
  return output;
}
