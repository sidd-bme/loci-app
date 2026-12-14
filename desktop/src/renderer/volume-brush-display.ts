import { planePoint, worldToIndex, type MprGrid, type MprPlane, type Vec3 } from "./mpr-reslice";
import { labelGeometry, type VerifiedVolumeLabels, type VolumeLabelPayload } from "./volume-label-display";
import type { StrokeController } from "./VolumeContactPanel";
import { MAX_BRUSH_POINTS } from "./volume-contact-data";

export function brushPoint(
  labels: VolumeLabelPayload, plane: MprPlane, grid: MprGrid, u: number, v: number,
): Vec3 | null {
  if (!(u >= 0 && u <= 1 && v >= 0 && v <= 1)) return null;
  const index = worldToIndex(labelGeometry(labels), planePoint(plane, grid, u, v)).map(Math.round);
  if (!index.every((n, axis) => n >= 0 && n < labels.dimensions_xyz[axis])) return null;
  return index.map((n, axis) => n + labels.source_offset_xyz[axis]) as Vec3;
}

// Only a slice guide. The worker checks the full native volume and binds the
// exact mask and stroke to the preview. Use offsets, never subtract large world
// origins to measure short distances.
type Segment = { a: Vec3; b: Vec3; tangent: Vec3; length: number };
type Node = { low: Vec3; high: Vec3 } & ({ segments: Segment[] } | { left: Node; right: Node });
type Shape = Pick<StrokeController, "radius" | "points">;
export function brushContains(payload: VolumeLabelPayload, { radius, points }: Shape) {
  if (!(radius > 0) || !Number.isFinite(radius) || !points.length || points.length > MAX_BRUSH_POINTS) {
    return () => false;
  }
  const [sx, sy, sz] = payload.spacing_xyz;
  const d = payload.direction_3x3;
  const segments: Segment[] = [];
  for (let i = 0; i < Math.max(1, points.length - 1); i++) {
    const a = points[i], b = points[i + 1] ?? a;
    const x = (b[0] - a[0]) * sx, y = (b[1] - a[1]) * sy, z = (b[2] - a[2]) * sz;
    const vector = [0, 1, 2].map(k => x * d[k] + y * d[k + 3] + z * d[k + 6]);
    const length = Math.hypot(...vector);
    const tangent = vector.map(v => length ? v / length : 0) as Vec3;
    segments.push({ a, b, tangent, length });
  }

  // Balanced bounding boxes avoid scanning up to 2,047 segments for every
  // sample. Widen by one voxel to accommodate round-off in the direction basis.
  function tree(items: Segment[]): Node {
    const low: Vec3 = [Infinity, Infinity, Infinity], high: Vec3 = [-Infinity, -Infinity, -Infinity];
    let axis = 0, span = -1;
    for (let k = 0; k < 3; k++) {
      for (const { a, b } of items) {
        low[k] = Math.min(low[k], a[k], b[k]);
        high[k] = Math.max(high[k], a[k], b[k]);
      }
      const range = (high[k] - low[k]) * payload.spacing_xyz[k];
      if (range > span) { axis = k; span = range; }
      const reach = Math.floor(radius * (1 + 1e-6) / payload.spacing_xyz[k]) + 1;
      low[k] -= reach;
      high[k] += reach;
    }
    if (items.length <= 6) return { low, high, segments: items };
    items.sort((p, q) => (p.a[axis] - q.a[axis]) + (p.b[axis] - q.b[axis]));
    const mid = items.length >> 1;
    return { low, high, left: tree(items.slice(0, mid)), right: tree(items.slice(mid)) };
  }
  const root = tree(segments);
  function hit(node: Node, x: number, y: number, z: number): boolean {
    const { low, high } = node;
    if (x < low[0] || x > high[0] || y < low[1] || y > high[1] || z < low[2] || z > high[2]) return false;
    if ("left" in node) return hit(node.left, x, y, z) || hit(node.right, x, y, z);
    for (const { a, b, tangent: t, length } of node.segments) {
      const u = (x - a[0]) * sx, v = (y - a[1]) * sy, w = (z - a[2]) * sz;
      const dx = d[0] * u + d[3] * v + d[6] * w;
      const dy = d[1] * u + d[4] * v + d[7] * w;
      const dz = d[2] * u + d[5] * v + d[8] * w;
      const s = Math.min(length, Math.max(0, dx * t[0] + dy * t[1] + dz * t[2]));
      if ((x === b[0] && y === b[1] && z === b[2]) ||
          Math.hypot(dx - s * t[0], dy - s * t[1], dz - s * t[2]) <= radius) return true;
    }
    return false;
  }
  return (x: number, y: number, z: number) => hit(root, x, y, z);
}

// Render matching voxels at the same sample locations as compositeLabelPlane.
// A missing or out-of-detail voxel is not background (even when from === 0).
export function* paintBrushSamples(
  rgba: Uint8ClampedArray, labels: VerifiedVolumeLabels, plane: MprPlane, grid: MprGrid,
  stroke: Shape & Pick<StrokeController, "from">,
) {
  const { width, height } = grid;
  if (rgba.length !== width * height * 4) throw new Error("The brush guide dimensions changed.");
  const { payload, values } = labels;
  const [nx, ny, nz] = payload.dimensions_xyz, [ox, oy, oz] = payload.source_offset_xyz;
  const contains = brushContains(payload, stroke);
  const geometry = labelGeometry(payload), world: Vec3 = [0, 0, 0], index: Vec3 = [0, 0, 0];
  for (let offset = 0; offset < width * height; offset++) {
    if (offset && !(offset % 512)) yield;
    const u = width > 1 ? (offset % width) / (width - 1) : 0.5;
    const v = height > 1 ? Math.floor(offset / width) / (height - 1) : 0.5;
    worldToIndex(geometry, planePoint(plane, grid, u, v, world), index);
    const x = Math.round(index[0]), y = Math.round(index[1]), z = Math.round(index[2]);
    if (x < 0 || x >= nx || y < 0 || y >= ny || z < 0 || z >= nz ||
        values[(z * ny + y) * nx + x] !== stroke.from || !contains(ox + x, oy + y, oz + z)) continue;
    const i = offset * 4;
    rgba[i] = 255; rgba[i + 1] = 204; rgba[i + 2] = 67; rgba[i + 3] = 180;
  }
}
