import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { brushEnvironment, brushLayout, verifyBrushEdit } from "../../desktop/tests/plantseg-brush.qa.mjs";

const windows = { platform: "win32", arch: "x64", pathApi: path.win32 };
const installed = "C:\\Loci test\\app-0.2.116";
const fixture = "D:\\QA\\prépared";
const output = "D:\\QA\\journey";
const checkout = "D:\\repo";

test("a 34-voxel correction must retain the exact physical stroke, including interior points", () => {
  const edit = {
    schema: "loci.volume-edit/v1", operation: "replace-id-in-physical-brush", from_label: 11, to_label: 20,
    radius: 0.28, unit: "um", changed_voxels: 34,
    points_source_xyz: Array.from({ length: 14 }, (_, i) => [71 + i, 48, 29]),
  };
  verifyBrushEdit(edit);
  assert.throws(() => verifyBrushEdit({ ...edit, radius: 0.29 }));
  edit.points_source_xyz[6][2]++;
  assert.throws(() => verifyBrushEdit(edit));
});

test("N590 targets packaged workers, excluding app, checkout and fixture from evidence", () => {
  for (const app of [installed, "D:\\repo\\desktop\\out\\Loci-win32-x64"]) {
    const layout = brushLayout(app, fixture, output, checkout, windows);
    assert.equal(layout.executable, app + "\\Loci.exe");
    assert.equal(layout.worker, app + "\\resources\\loci-engine\\loci-engine.exe");
  }
  for (const dir of ["d:\\REPO\\test", installed.toLowerCase() + "\\logs", fixture + "\\out"]) {
    assert.throws(() => brushLayout(installed, fixture, dir, checkout, windows), /outside/);
  }
  assert.throws(() => brushLayout(installed, checkout, output, checkout, windows), /outside/);
  assert.throws(() => brushLayout(installed, fixture, "\\\\share\\qa", checkout, windows), /local/);
  assert.throws(() => brushLayout(installed, fixture, output, checkout, { ...windows, arch: "arm64" }), /x64/);
  const mac = brushLayout("/Loci.app", "/fixture", "/qa", "/repo", { platform: "darwin", pathApi: path.posix });
  assert.equal(mac.worker, "/Loci.app/Contents/Resources/loci-engine/loci-engine");
  assert.equal(mac.executable, "/Loci.app/Contents/MacOS/Loci");
});

test("N590 cold profile uses offline settings without inherited tokens or model paths", () => {
  const dirty = {
    SYSTEMROOT: "C:\\Windows", HF_TOKEN: "private", HTTPS_PROXY: "https://private.invalid",
    PYTHONPATH: "untrusted", LOCI_MODEL_HOME: "private", LOCI_QA_SECONDARY_DISPLAY: "iPad",
  };
  const first = brushEnvironment(output + "\\profile", "win32", dirty);
  const cold = brushEnvironment(output + "\\cold-profile", "win32", dirty);
  assert.deepEqual(first, brushEnvironment(output + "\\profile", "win32", { SYSTEMROOT: dirty.SYSTEMROOT }));
  assert.ok(first.directories.every(dir => !cold.directories.includes(dir)));
  assert.equal(cold.env.USERPROFILE, output + "\\cold-profile\\home");
  assert.equal(cold.env.TEMP, output + "\\cold-profile\\tmp");
  assert.equal(cold.env.HTTPS_PROXY, "http://127.0.0.1:9");
  assert.equal(cold.env.HF_HUB_OFFLINE, "1");
  const mac = brushEnvironment("/qa/profile", "darwin", dirty);
  assert.equal(mac.env.LOCI_QA_SECONDARY_DISPLAY, "iPad");
  assert.equal(mac.env.HF_TOKEN, undefined);
});

// Only package paths and metadata are exercised. No worker or app is executed.
test("receipt preflight creates no evidence and rejects reuse and worker drift", {
  skip: !["darwin", "win32"].includes(process.platform),
}, async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "brush metadata "));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const bundle = path.join(dir, process.platform === "win32" ? "app-0.2.116" : "Loci.app");
  const prepared = path.join(dir, "fixture"), root = path.join(dir, "evidence");
  const layout = brushLayout(bundle, prepared, root);
  const hash = createHash("sha256").update("metadata").digest("hex");
  for (const file of [layout.executable, layout.worker, layout.asar, path.join(prepared, "N590.loci-study", "study.sqlite3")]) {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, "metadata", { mode: 0o700 });
  }
  const sourceRevision = "1".repeat(40);
  await fs.writeFile(path.join(layout.resourcesDir, "loci-build-identity.json"), JSON.stringify({
    schema: "loci.development-build/v1", channel: "development", buildNumber: 116, bundleVersion: "116.0.0",
    compatibilityVersion: "0.2.0", sourceRevision, sourceTree: "2".repeat(40), sourceDirty: false,
  }));
  const source = "abd5af62f702dcc710edac832a9ac7187621bad7d87a7e41b8a149c0f06a8e21";
  await fs.writeFile(path.join(prepared, "prepared.json"), JSON.stringify({
    schema: "loci.n590-brush-check/v1", worker: hash, source,
    labels: "4885493629e480f29e35edaa4121eaba4ee08aadccafda4c5c02d80e6357998e",
    states: [{
      source_id: "3".repeat(32), result_id: "4".repeat(32), revision_hash: "5".repeat(64),
      source_sha256: source, label_sha256: "d9ff26db4ea1f5c627f1433e1c3f43c38895b5a33f8ad8f00176e54f4a27e0b7",
    }],
  }));
  const driver = path.resolve(import.meta.dirname, "../../desktop/tests/plantseg-brush.qa.mjs");
  const check = () => execFileSync(process.execPath, [driver, "--fixture-preflight"], {
    stdio: "pipe", encoding: "utf8", env: {
      ...brushEnvironment(dir).env, LOCI_QA_DISPOSABLE: "1", LOCI_QA_SOURCE_COMMIT: sourceRevision,
      LOCI_PACKAGED_APP: bundle, LOCI_QA_BRUSH_FIXTURE: prepared, LOCI_QA_OUTPUT_ROOT: root,
    },
  });
  assert.equal(JSON.parse(check()).worker_sha256, hash);
  await fs.writeFile(layout.worker, "changed");
  assert.throws(check, /Worker differs/);
  await fs.mkdir(root);
  assert.throws(check, /fresh output/);
});
