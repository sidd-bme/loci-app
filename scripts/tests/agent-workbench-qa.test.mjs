import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { resolvePackagedAppLayout } from '../packaged-qa-platform.mjs';

const windows = process.platform === 'win32';
const supported = process.platform === 'darwin' || (windows && process.arch === 'x64');
const journey = path.resolve(import.meta.dirname, '../../desktop/tests/agent-workbench.qa.mjs');

test('workbench QA rejects a mismatched or dirty package before touching the SDK, worker or GUI',
  { skip: !supported }, async t => {
    const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'assistant QA 助手 ')));
    t.after(() => fs.rm(root, { recursive: true }));
    const app = resolvePackagedAppLayout(path.join(root, 'Private apps', windows ? 'app-0.2.0' : 'Loci.app'));
    for (const file of [app.executable, app.worker, app.asar]) {
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, 'inert placeholder', { mode: 0o700 });
    }
    const revision = 'a'.repeat(40);
    for (const [sourceRevision, sourceDirty, reason] of [
      ['b'.repeat(40), false, /Package source differs/],
      [revision, true, /recorded clean candidate/],
    ]) {
      const output = path.join(root, sourceRevision);
      const identity = {
        schema: 'loci.development-build/v1', channel: 'development', buildNumber: 116,
        bundleVersion: '116.0.0', compatibilityVersion: '0.2.0', sourceRevision, sourceTree: 'c'.repeat(40), sourceDirty,
      };
      await fs.writeFile(path.join(app.resourcesDir, 'loci-build-identity.json'), JSON.stringify(identity));
      const result = spawnSync(process.execPath, [journey], { encoding: 'utf8', timeout: 15000, windowsHide: true, env: {
        ...(windows ? { SystemRoot: process.env.SystemRoot } : {}),
        LOCI_PACKAGED_APP: app.appPath, LOCI_QA_PYTHON: process.execPath,
        LOCI_QA_SOURCE_COMMIT: revision, LOCI_QA_OUTPUT_ROOT: output,
      } });
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, reason);
      const [run] = await fs.readdir(output);
      assert.match(run, /^run-助手 /);
      assert.deepEqual(await fs.readdir(path.join(output, run)), ['receipt.json']);
      const receipt = JSON.parse(await fs.readFile(path.join(output, run, 'receipt.json'), 'utf8'));
      assert.equal(receipt.status, 'failed');
      assert.match(receipt.failure, reason);
      assert.deepEqual(receipt.embedded_build_identity, identity);
      assert.equal(receipt.source_commit, revision);
      assert.deepEqual(receipt.calls, []);
      assert.deepEqual(receipt.launches, []);
    }
  });
