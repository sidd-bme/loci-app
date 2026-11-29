import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { setVolumeDetailsOpen } from '../../desktop/tests/workbench-qa-helpers.mjs';

/** Compare the rendered MPR bindings and Locate with the pinned, independent fixture NPY. */
export async function checkVolumeLabelRegion({ page, fixture, range, wait }) {
  const axes = ['X', 'Y', 'Z'];
  await setVolumeDetailsOpen(page);
  for (const [i, axis] of axes.entries()) await range(axis + ' slice', fixture.probe_source_xyz[i]);
  await page.getByLabel('Detail span', { exact: true }).selectOption('32');
  await page.getByRole('button', { name: 'Detail at crosshair', exact: true }).click();
  const inspect = page.getByRole('button', { name: 'Inspect labels in detail region', exact: true });
  await inspect.click();
  const [nx, ny, nz] = fixture.shape_zyx.toReversed();
  const focus = (await page.locator('.raw-volume').getAttribute('data-focus-extent')).split(',').map(Number);
  const origin = [fixture.selection.x, fixture.selection.y, fixture.selection.z];
  const bounds = [nx, ny, nz].map((n, i) => [Math.max(focus[i*2], origin[i]), Math.min(focus[i*2+1], origin[i]+n-1)]);
  const npy = await readFile(path.join(fixture.output, 'expected-labels.npy'));
  assert.equal(createHash('sha256').update(npy).digest('hex'), fixture.oracle_files['expected-labels.npy']);
  assert.equal(npy.subarray(1, 8).toString('hex'), '4e554d50590100');
  const offset = 10 + npy.readUInt16LE(8);
  assert.equal(npy.length - offset, nx*ny*nz*4);
  const hash = createHash('sha256');
  let first;
  for (let z = bounds[2][0]; z <= bounds[2][1]; ++z) for (let y = bounds[1][0]; y <= bounds[1][1]; ++y) {
    const start = offset + (((z-origin[2])*ny + y-origin[1])*nx + bounds[0][0]-origin[0])*4;
    const row = npy.subarray(start, start+(bounds[0][1]-bounds[0][0]+1)*4);
    hash.update(row);
    for (let x = 0; !first && x < row.length/4; ++x) {
      if (row.readUInt32LE(x*4) === fixture.target_label) first = [bounds[0][0]+x, y, z];
    }
  }
  assert.ok(first, 'the independent crop contains the selected object');
  const expected = hash.digest('hex');
  const planes = ['axial', 'coronal', 'sagittal'];
  await wait(() => Promise.all(planes.map(plane =>
    page.locator(`[data-pane="${plane}"] canvas`).evaluateAll(nodes =>
      nodes.length === 1 ? JSON.parse(nodes[0].dataset.renderBinding ?? '[]')[4] : null))),
  values => values.every(value => value === expected), 'each orthogonal pane is bound to the independent native crop bytes');
  assert.ok(await page.getByRole('button', { name: 'Correct', exact: true }).isDisabled());
  await page.getByRole('button', { name: 'Locate object', exact: true }).click();
  for (const [i, axis] of axes.entries()) assert.equal(Number(await page.getByLabel(axis + ' source index', { exact: true }).textContent()), first[i]);
  await inspect.click();
  await wait(() => page.getByRole('button', { name: 'Correct', exact: true }).isEnabled(), Boolean, 'whole-grid correction restored');
  await setVolumeDetailsOpen(page, false);
  return {route: 'native label detail', extent: bounds.flat(), crop_sha256: expected, located_xyz: first};
}
