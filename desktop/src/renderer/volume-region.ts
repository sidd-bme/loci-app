import { dot, indexToWorld, type Vec3, type MprGrid, type MprPlane } from "./mpr-reslice";
import { labelGeometry, type VolumeLabelPayload } from "./volume-label-display";

export type RegionBox = { name: string; start_xyz: Vec3; stop_xyz: Vec3; rule: "any" | "full" };

// Intersect the voxel *faces* of the source box with the actual MPR world plane.
// Projecting all eight corners would falsely show the box on unrelated slices.
export function boxSection(box: RegionBox, payload: VolumeLabelPayload, plane: MprPlane, grid: MprGrid) {
  const corners = Array.from({ length: 8 }, (_, i) => indexToWorld(labelGeometry(payload),
    payload.source_offset_xyz.map((offset, axis) =>
      (i & (1 << axis) ? box.stop_xyz : box.start_xyz)[axis] - offset - 0.5) as Vec3));
  const points: number[][] = [];
  if (grid.uMax <= grid.uMin || grid.vMax <= grid.vMin) return [];
  for (let i = 0; i < 8; i++) for (let axis = 0; axis < 3; axis++) {
    if (i & (1 << axis)) continue;
    const a = corners[i], b = corners[i | (1 << axis)];
    const da = dot(a, plane.normal) - grid.normalPosition, db = dot(b, plane.normal) - grid.normalPosition;
    if ((da > 0 && db > 0) || (da < 0 && db < 0) || da === db) continue;
    const p = a.map((v, k) => v + (b[k] - v) * da / (da - db)) as Vec3;
    points.push([(dot(p, plane.u) - grid.uMin) / (grid.uMax - grid.uMin),
      (dot(p, plane.v) - grid.vMin) / (grid.vMax - grid.vMin)]);
  }
  if (points.length < 3) return [];
  const centre = [0, 1].map(axis => points.reduce((sum, p) => sum + p[axis], 0) / points.length);
  return points.sort((a, b) => Math.atan2(a[1] - centre[1], a[0] - centre[0]) - Math.atan2(b[1] - centre[1], b[0] - centre[0]));
}

export type RegionSphere = {
  name: string; center_source_xyz: Vec3; radius: number; unit: VolumeLabelPayload["unit"]; rule: RegionBox["rule"];
};
export type VolumeRegion = RegionBox | RegionSphere;

export function sphereSection(sphere: RegionSphere, payload: VolumeLabelPayload, plane: MprPlane, grid: MprGrid) {
  const center = indexToWorld(labelGeometry(payload),
    sphere.center_source_xyz.map((value, axis) => value - payload.source_offset_xyz[axis]) as Vec3);
  const distance = Math.abs(dot(center, plane.normal) - grid.normalPosition);
  const width = grid.uMax - grid.uMin, height = grid.vMax - grid.vMin;
  if (distance > sphere.radius || width <= 0 || height <= 0) return null;
  // All measured voxels and faces lie within this enclosing radius about
  // the anchor. Capping only the clipped drawing avoids SVG overflow for
  // very large valid user radii; the saved physical radius stays exact.
  const enclosingRadius = Math.hypot(...payload.dimensions_xyz.map((n,i) => n * payload.spacing_xyz[i]));
  const drawRadius = Math.min(sphere.radius, enclosingRadius);
  if (distance > drawRadius) return null;
  const ratio = distance / drawRadius;
  const radius = drawRadius * Math.sqrt((1 - ratio) * (1 + ratio));
  const extent = boxSection({name: sphere.name, rule: sphere.rule, start_xyz: payload.source_offset_xyz,
    stop_xyz: payload.source_offset_xyz.map((v,i) => v + payload.dimensions_xyz[i]) as Vec3}, payload, plane, grid);
  if (extent.length < 3) return null;
  return {cx: (dot(center, plane.u) - grid.uMin) / width, cy: (dot(center, plane.v) - grid.vMin) / height,
    rx: radius / width, ry: radius / height, extent};
}
