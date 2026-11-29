import assert from "node:assert/strict";

// The input is two actual backing-store reads from the native source canvas,
// with the overlay hidden and then shown at full opacity. Pixel centers are i + 0.5.
export function measureSpot(before, after, patch, projection) {
  assert.equal(before.length, patch.width * patch.height * 4);
  assert.equal(before.length, after.length);
  const changed = [];
  for (let row = 0; row < patch.height; row++) {
    for (let col = 0; col < patch.width; col++) {
      const offset = 4 * (row * patch.width + col);
      const difference = Math.max(...[0, 1, 2].map(channel =>
        Math.abs(before[offset + channel] - after[offset + channel])));
      if (difference >= 8) changed.push({ x: col + patch.left + 0.5, y: row + patch.top + 0.5 });
    }
  }
  assert.ok(changed.length > 30, "Expected a rasterized native spot in the independently projected patch");
  const xs = changed.map(({ x }) => x);
  const ys = changed.map(({ y }) => y);
  const left = Math.min(...xs), right = Math.max(...xs);
  const top = Math.min(...ys), bottom = Math.max(...ys);
  assert.ok(left > patch.left + 1 && right < patch.left + patch.width - 1
    && top > patch.top + 1 && bottom < patch.top + patch.height - 1,
  "The changed spot is clipped or joined by an unrelated change");
  const painted = { x: (left + right) / 2, y: (top + bottom) / 2 };
  const errorHires = Math.hypot(
    (painted.x - projection.x) / projection.scale,
    (painted.y - projection.y) / projection.scale,
  );
  assert.ok(errorHires <= 0.5, `Canvas landmark differs by ${errorHires} hires pixels`);
  for (const actual of [right - left + 1, bottom - top + 1]) {
    assert.ok(Math.abs(actual - projection.diameter) <= 4,
      `Canvas landmark diameter ${actual} differs from expected ${projection.diameter} backing pixels`);
  }
  return { painted, error_hires_px: errorHires, changed_pixels: changed.length,
    painted_diameter_backing_px: [right - left + 1, bottom - top + 1] };
}
