import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { setVolumeDetailsOpen, waitForSnapshot } from '../../desktop/tests/workbench-qa-helpers.mjs';

const start = [56, 40, 4], stop = [58, 46, 8];
const digest = bytes => createHash('sha256').update(bytes).digest('hex');

// Change the fixture oracle's in-memory copy only. Its NPY header is the same
// canonical little-endian C-order v1.0 used by this study's label artifacts.
async function correctedOracle(fixture, spherical, brush) {
  assert.deepEqual(fixture.shape_zyx, [34, 512, 512]);
  assert.deepEqual(fixture.affine, [[.5,0,0,0],[0,1.5,0,0],[0,0,2.5,5],[0,0,0,1]]);
  const buffer = await readFile(path.join(fixture.output, 'expected-labels.npy'));
  assert.equal(digest(buffer), fixture.oracle_files['expected-labels.npy']);
  assert.equal(buffer.subarray(1, 8).toString('hex'), '4e554d50590100');
  const labels = buffer.subarray(10 + buffer.readUInt16LE(8));
  assert.equal(digest(labels), fixture.data_sha256);
  const offset = (x, y, z) => 4 * (((z - 2) * 512 + y) * 512 + x);
  let changed = 0;
  if (brush) {
    // A straight capsule down Z through four sections. The two lateral
    // samples at ±1 X lie exactly on its 0.5 µm boundary. The brush edits
    // background only, so the entire left rail of label 17 must survive.
    for (let z = 4; z <= 7; z++) {
      assert.equal(labels.readUInt32LE(offset(55, 42, z)), 17);
      for (const x of [56, 57]) {
        assert.equal(labels.readUInt32LE(offset(x, 42, z)), 0);
        labels.writeUInt32LE(65536, offset(x, 42, z));
        changed++;
      }
    }
    assert.equal(changed, 8);
  } else if (spherical) {
    // Independent integer oracle in half-micrometre units, including the exact boundary.
    for (let z = 4; z <= 6; z++) for (let y = 40; y <= 44; y++) for (let x = 51; x <= 61; x++) {
      if ((x - 56)**2 + 9*(y - 42)**2 + 25*(z - 5)**2 > 25) continue;
      if (labels.readUInt32LE(offset(x,y,z)) !== 0) continue;
      labels.writeUInt32LE(65536, offset(x,y,z));
      changed++;
    }
    assert.equal(changed, 18);
  } else {
    for (let z = 4; z < 8; ++z) for (let y = 40; y < 46; ++y) {
      assert.equal(labels.readUInt32LE(offset(55,y,z)), 17);
      for (const x of [56, 57]) {
        assert.equal(labels.readUInt32LE(offset(x,y,z)), 0);
        labels.writeUInt32LE(65536, offset(x,y,z));
        changed++;
      }
    }
    assert.equal(changed, 48);
  }
  const labelHash = createHash('sha256').update('loci-label-array-v1\0{"dtype":"<u4","shape":[34,512,512]}\0').update(labels).digest('hex');
  function regionHash([x0,x1,y0,y1,z0,z1]) {
    const hash = createHash('sha256');
    for (let z = Math.max(z0, 2); z <= Math.min(z1, 35); ++z) for (let y = y0; y <= y1; ++y)
      hash.update(labels.subarray(offset(x0, y, z), offset(x1 + 1, y, z)));
    return hash.digest('hex');
  }
  return { labelHash, artifactHash: digest(buffer), regionHash, changed };
}

function verifyCsv(text, fixture, child, labelHash, spherical, brush) {
  const [header, ...lines] = text.trimEnd().split(/\r?\n/u);
  assert.equal(header, 'label_a,label_b,a_x,a_y,a_z,b_x,b_y,b_z,voxels_a,voxels_b,volume_a,volume_b,volume_unit,x_faces,y_faces,z_faces,shared_face_area,area_unit,source_id,source_sha256,result_id,revision_hash,label_sha256,t,channel,level,coordinate_basis,offset_x,offset_y,offset_z,affine_local_xyz,review,review_sha256,schema,engine_version');
  assert.equal(lines.length, 3, 'one pair and two isolated labels');
  const expected = [
    brush ? [17,65536,55,42,4,56,42,4,145,152,4,0,0,15] :
    spherical ? [17,65536,55,42,4,56,42,4,145,162,5,0,0,18.75] : [17,65536,55,40,4,56,40,4,145,192,24,0,0,90],
    [70001,'',48,38,4,'','','',5,'','','','',''],
    [4294967295,'',240,220,14,'','','',108,'','','','',''],
  ];
  const rows = lines.map((line, index) => {
    // This pinned fixture has exactly one quoted field, its affine JSON.
    const fields = line.split('"');
    assert.equal(fields.length, 3);
    assert.deepEqual(JSON.parse(fields[1]), fixture.affine);
    const row = fields[0].slice(0, -1).split(',');
    const expectedRow = expected[index];
    assert.deepEqual(row.slice(0, 10), expectedRow.slice(0, 10).map(String));
    assert.equal(row[12], 'um^3');
    for (const i of [0, 1]) {
      const count = expectedRow[8 + i];
      if (count === '') assert.equal(row[10 + i], '');
      else assert.ok(Math.abs(Number(row[10 + i]) - count * 1.875) < 1e-10);
    }
    assert.deepEqual(row.slice(13, 17).map(v => v === '' ? '' : Number(v)), expectedRow.slice(10));
    assert.deepEqual(row.slice(17), ['um^2', child.source_id, fixture.source.sha256, child.id, child.revision_hash,
      labelHash, '1', '1', '0', 'source-xyz-zero-based', '0', '0', '2']);
    assert.match(fields[2], /^,pending,,loci\.volume-contacts\/v1,\d+\.\d+\.\d+$/u);
    return row;
  });
  return rows[0];
}

/** Run after the original box and sphere checks on each launch. */
export async function checkVolumeContacts({ page, fixture, study, output, parent, child, hash, shot, report, spherical = false, brush = false }) {
  assert.ok(!(spherical && brush));
  const reopen = Boolean(child);
  const oracle = await correctedOracle(fixture, spherical, brush);
  const panel = page.getByRole('region', { name: 'Object contacts', exact: true });
  const button = name => panel.getByRole('button', { name, exact: true });
  const open = async () => {
    const toggle = button('Object contacts');
    if (await toggle.getAttribute('aria-expanded') === 'false') await toggle.click();
    await panel.getByRole('table').waitFor();
  };
  const fill = (name, value) => panel.getByLabel(name, { exact: true }).fill(String(value));
  if (!reopen) {
    await open();
    await panel.getByRole('table', { name: 'Object volumes' }).waitFor();
    assert.equal(await panel.locator('tbody tr').count(), 4);
    await button('Correct labels').click();
    await fill('From label', 0);
    await fill('To label', 65536);
    if (spherical || brush) {
      await button('Sphere').click();
      await fill('X center', 56);
      await fill('Y center', 42);
      await fill('Z center', 5);
      await fill('Radius (µm)', 2.5);
      const warning = panel.getByText('Part of this sphere is outside the loaded labels.', { exact: true });
      await warning.waitFor();
      await button('Go to center').click();
      await page.waitForFunction(() => {
        const extent = document.querySelector('.raw-volume')?.dataset.focusExtent?.split(',').map(Number);
        return extent && [51, 40, 4].every((v,i) => v >= extent[2*i] && [61,44,6][i] <= extent[2*i+1]);
      });
      await panel.getByRole('group', { name: 'Correction sphere' }).waitFor();
      assert.equal(await warning.count(), 0);
      assert.equal(await panel.getByLabel('Radius (µm)', { exact: true }).inputValue(), '2.5');
      await page.waitForFunction(() => document.querySelectorAll('svg[aria-label="Correction sphere section"] ellipse').length === 3);
      assert.deepEqual((await page.locator('.raw-volume-slices output').allTextContents()).map(Number), [56,42,5]);
      if (brush) {
        await button('Brush').click();
        await fill('Radius (µm)', .5);
        const addPoint = async (keys, expected) => {
          await setVolumeDetailsOpen(page);
          const z = page.getByLabel('Z slice', { exact: true });
          for (const key of keys) await z.press(key);
          assert.equal(Number(await z.inputValue()), expected);
          await setVolumeDetailsOpen(page, false);
          await button('Add crosshair point').click();
          await panel.getByText('Last XYZ 56, 42, ' + expected, { exact: false }).waitFor();
        };
        await addPoint(['ArrowLeft'], 4);
        await addPoint(['ArrowRight', 'ArrowRight', 'ArrowRight'], 7);
        await page.waitForFunction(() => {
          const guides = [...document.querySelectorAll('.mpr-pane canvas.volume-brush-layer')];
          return guides.length === 3 && guides.every(canvas => canvas.style.pointerEvents === 'none');
        });
      }
    } else for (const [i, axis] of ['X','Y','Z'].entries()) {
      await fill(axis + ' start', start[i]);
      await fill(axis + ' stop', stop[i]);
    }
    await button('Preview correction').click();
    await panel.getByRole('status').filter({ hasText: oracle.changed + ' voxels will change from 0 to 65536.' }).waitFor();
    await shot('contact-preview');
    await button('Save new result').click();
  } else {
    await page.locator(`button[data-result-id="${child.id}"]`).click();
  }
  const snapshot = await waitForSnapshot(page, state => state?.results.some(r => r.parent_id === parent.id), 'volume correction');
  assert.equal(snapshot.results.length, 2);
  const original = snapshot.results.find(r => r.id === parent.id);
  assert.equal(original.revision_hash, parent.revision_hash);
  assert.deepEqual(original.arrays, parent.arrays);
  const saved = snapshot.results.find(r => r.parent_id === parent.id);
  if (reopen) assert.equal(saved.id, child.id);
  if (reopen) assert.equal(saved.revision_hash, child.revision_hash);
  assert.equal(saved.kind, 'volume-correction');
  assert.equal(saved.source_id, parent.source_id);
  assert.equal(saved.source_sha256, fixture.source.sha256);
  assert.deepEqual(saved.selection, fixture.selection);
  assert.deepEqual(saved.arrays.image, parent.arrays.image);
  assert.equal(saved.review, null);
  assert.equal(saved.object_count, 4);
  assert.equal(saved.arrays.labels.sha256, oracle.artifactHash);
  for (const record of [original, saved]) {
    const sha = record.arrays.labels.sha256;
    assert.match(sha, /^[0-9a-f]{64}$/u);
    assert.equal(await hash(path.join(study, 'artifacts', sha + '.npy')), sha);
  }

  await page.locator(`button[data-result-id="${saved.id}"][aria-pressed="true"]`).waitFor();
  await page.locator('.volume-workspace-result').filter({ hasText: saved.revision_hash.slice(0, 8) }).waitFor();
  const table = page.locator('.population-explorer');
  await table.locator('tr[data-label="65536"]').waitFor();
  assert.equal(await table.locator('tr[data-label]').count(), 4);
  assert.ok((await table.locator('tr[data-label="65536"] td').allTextContents()).includes(brush ? '285' : spherical ? '303.75' : '360'),
    'the statistics table must contain the corrected volume in cubic micrometres');
  assert.equal(await table.getByRole('button', {name: 'Retry population'}).count(), 0);
  const go = table.getByRole('button', {name: 'Go', exact: true});
  assert.ok(await go.evaluate(b => b.scrollWidth <= b.clientWidth && b.getBoundingClientRect().height <= 42));
  await open();
  const pair = panel.getByRole('table', { name: 'Shared faces' });
  assert.deepEqual(await pair.locator('tbody td').allTextContents(), brush ? ['17', '65536', '4, 0, 0', '15']
    : spherical ? ['17', '65536', '5, 0, 0', '18.75'] : ['17', '65536', '24, 0, 0', '90']);
  await button('Export CSV…').click();
  const filename = (reopen ? '2-' : '1-') + 'Loci-object-contacts.csv';
  await panel.getByText('Exported ' + filename, { exact: true }).waitFor();
  const csv = await readFile(path.join(output, filename));
  const row = verifyCsv(csv.toString('utf8'), fixture, saved, oracle.labelHash, spherical, brush);
  if (reopen) assert.equal(digest(csv), await hash(path.join(output, '1-Loci-object-contacts.csv')));

  const locations = [];
  for (const i of [0,1]) {
    const label = Number(row[i]), point = row.slice(2 + i*3, 5 + i*3).map(Number);
    await open();
    await button(`Locate object ${label} next to ${row[1-i]}`).click();
    await page.getByRole('group', { name: 'Selected object ' + label, exact: true }).waitFor();
    await page.waitForFunction(point => {
      const extent = document.querySelector('.raw-volume')?.dataset.focusExtent?.split(',').map(Number);
      return extent && point.every((v,i) => v >= extent[2*i] && v <= extent[2*i+1]);
    }, point);
    const extent = (await page.locator('.raw-volume').getAttribute('data-focus-extent')).split(',').map(Number);
    const cropHash = oracle.regionHash(extent);
    const world = point.map((v, axis) => v * fixture.affine[axis][axis]);
    await page.waitForFunction(({ world, label, cropHash }) =>
      ['axial','coronal','sagittal'].every(plane => {
        const canvas = document.querySelector(`[data-pane="${plane}"] canvas`);
        const binding = JSON.parse(canvas?.dataset.renderBinding || '[]');
        return binding[4] === cropHash && binding[6] === label &&
          world.every((v,i) => Math.abs(binding[2][i] - v) < 1e-8);
      }), { world, label, cropHash });
    const actual = await page.locator('.raw-volume-slices output').allTextContents();
    assert.deepEqual(actual.map(Number), point);
    await open();
    await pair.scrollIntoViewIfNeeded();
    await shot((reopen ? 'contact-reopened-' : 'contact-created-') + label);
    locations.push({ label, point, extent, cropHash });
  }
  report.checks.push({ route: 'whole-grid contact correction', reopen, parent_id: original.id, child_id: saved.id,
    revision_hash: saved.revision_hash, label_sha256: oracle.labelHash, changed_voxels: oracle.changed, shape: brush ? "brush" : spherical ? "sphere" : "box",
    x_faces: brush ? 4 : spherical ? 5 : 24, area_um2: brush ? 15 : spherical ? 18.75 : 90, csv_sha256: digest(csv), locations });
  return saved;
}
