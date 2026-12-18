import assert from "node:assert/strict";
import test from "node:test";
import { imagingConfiguration, resizeReviewWindow } from "../../desktop/tests/imaging-tools.qa.mjs";

const windows = { platform: "win32", arch: "x64" };
const env = {
  LOCI_PACKAGED_APP: "C:\\Local Apps\\Loci\\app-0.2.0",
  LOCI_QA_OUTPUT_ROOT: "D:\\Private QA\\OME copies",
  LOCI_QA_PYTHON: "D:/QA Tools/engine/.venv/Scripts/python.exe",
  LOCI_QA_BIO_IMAGE: "D:/Public fixtures/µm/kidney.ome.tif",
  LOCI_QA_BIO_IMAGE_SHA256: "83f9df040b58d0d4ee175730e3087216bb313cb4d450c59ac5d612525c6c9564",
  LOCI_QA_SOURCE_COMMIT: "a".repeat(40),
};
const config = changes => imagingConfiguration({ ...env, ...changes }, windows, "D:\\Loci");

test("imaging QA resolves the direct installed and unpacked Windows directories", () => {
  for (const app of [env.LOCI_PACKAGED_APP, "D:\\Loci\\desktop\\out\\Loci-win32-x64"]) {
    const value = config({ LOCI_PACKAGED_APP: app });
    assert.equal(value.executable, app + "\\Loci.exe");
    assert.equal(value.asar, app + "\\resources\\app.asar");
    assert.equal(value.worker, app + "\\resources\\loci-engine\\loci-engine.exe");
    assert.equal(value.buildFile, app + "\\resources\\loci-build-identity.json");
    assert.equal(value.source, "D:\\Public fixtures\\µm\\kidney.ome.tif");
    assert.equal(value.python, "D:\\QA Tools\\engine\\.venv\\Scripts\\python.exe");
    assert.equal(value.root, env.LOCI_QA_OUTPUT_ROOT);
  }
  assert.throws(() => config({ LOCI_PACKAGED_APP: env.LOCI_PACKAGED_APP + "\\Loci.exe" }), /directory containing/);
});

test("Windows imaging QA rejects network paths, shell expansion and writes in the installation or checkout", () => {
  for (const key of ["LOCI_PACKAGED_APP", "LOCI_QA_OUTPUT_ROOT", "LOCI_QA_PYTHON", "LOCI_QA_BIO_IMAGE"]) {
    for (const value of [undefined, ".\\local", "\\rooted", "\\\\server\\share\\item"]) {
      assert.throws(() => config({ [key]: value }), /absolute path|local drive/);
    }
  }
  for (const root of ["D:\\LOCI\\.loci\\qa", "C:\\LOCAL APPS\\Loci\\reports", "D:\\%USERPROFILE%\\qa"]) {
    assert.throws(() => config({ LOCI_QA_OUTPUT_ROOT: root }), /checkout|installation|literal/);
  }
  assert.throws(() => config({ LOCI_QA_BIO_IMAGE: "D:\\loci\\input.ome.tif" }), /outside the checkout/);
  assert.throws(() => config({ LOCI_QA_PYTHON: "D:\\tools\\python.cmd" }), /interpreter/);
});

test("imaging QA requires the exact public kidney and package pins in a foreground session", () => {
  for (const hash of [undefined, "0".repeat(64)]) {
    assert.throws(() => config({ LOCI_QA_BIO_IMAGE_SHA256: hash }), /public OME kidney/);
  }
  assert.throws(() => config({ LOCI_QA_SOURCE_COMMIT: "abcdef" }), /exact LOCI_QA_SOURCE_COMMIT/);
  assert.throws(() => config({ LOCI_QA_BACKGROUND: "1" }), /foreground/);
  assert.throws(() => config({ LOCI_QA_SECONDARY_DISPLAY: "Sidecar" }), /one Windows display/);
  assert.throws(() => config({ LOCI_QA_SECONDARY_DISPLAY_ID: "42" }), /one Windows display/);
  assert.throws(() => imagingConfiguration(env, { ...windows, arch: "arm64" }), /Windows x64/);
});

test("macOS keeps its arm64 bundle, explicit evidence directory and optional Sidecar", () => {
  const mac = { ...env, LOCI_PACKAGED_APP: "/Apps/Loci.app", LOCI_QA_BIO_IMAGE: "/QA/kidney.ome.tiff",
    LOCI_QA_OUTPUT_ROOT: "/repo/.loci/evidence", LOCI_QA_PYTHON: "/repo/engine/.venv/bin/python",
    LOCI_QA_SECONDARY_DISPLAY: "Sidecar" };
  const target = { platform: "darwin", arch: "arm64" };
  const value = imagingConfiguration(mac, target, "/repo");
  assert.equal(value.executable, "/Apps/Loci.app/Contents/MacOS/Loci");
  assert.equal(value.worker, "/Apps/Loci.app/Contents/Resources/loci-engine/loci-engine");
  assert.equal(value.root, mac.LOCI_QA_OUTPUT_ROOT);
  assert.throws(() => imagingConfiguration({ ...mac, LOCI_QA_OUTPUT_ROOT: undefined }, target, "/repo"), /absolute path/);
  assert.throws(() => imagingConfiguration(mac, { ...target, arch: "x64" }, "/repo"), /macOS arm64/);
});

test("the two conversion review sizes stay inside one 200% display and preserve macOS sizing", () => {
  const area = { x: 0, y: 0, width: 1440, height: 852 };
  let frame;
  const win = {
    setBounds: value => { frame = value; },
    getBounds: () => frame,
    getContentSize: () => [frame.width - 16, frame.height - 39],
    setSize: (width, height) => { frame = { width, height }; },
  };
  for (const [width, height, x, y] of [[1120, 740, 160, 56], [1280, 840, 80, 6]]) {
    const result = resizeReviewWindow(win, { width, height, area });
    assert.deepEqual(result.frame, { x, y, width, height });
    assert.deepEqual(result.content, [width - 16, height - 39]);
    resizeReviewWindow(win, { width, height });
    assert.deepEqual(frame, { width, height });
  }
  assert.throws(() => resizeReviewWindow(win, { area, width: 1280, height: 900 }), /fit/);
  assert.throws(() => resizeReviewWindow({ ...win, setBounds() {} }, { area, width: 1280, height: 840 }), /bounds/);
});
