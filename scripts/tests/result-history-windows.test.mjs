import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import { historyLayout, historyScenario } from "../qa/packaged-result-history-journey.mjs";

const windows = { platform: "win32", arch: "x64", pathApi: path.win32 };
const app = "C:\\Loci test\\app-0.2.116";
const checkout = "D:\\repo";
const manifest = "D:\\QA\\révisions 一\\fixture.json";
const output = "D:\\QA\\evidence";

test("history uses the selected Windows package and the generated sibling study", () => {
  const layout = historyLayout(app, manifest, output, checkout, windows);
  assert.equal(layout.executable, app + "\\Loci.exe");
  assert.equal(layout.worker, app + "\\resources\\loci-engine\\loci-engine.exe");
  assert.equal(layout.asar, app + "\\resources\\app.asar");
  assert.equal(layout.study, "D:\\QA\\révisions 一\\History.loci-study");
  assert.equal(layout.source, "D:\\QA\\révisions 一\\history.ome.tif");
  assert.throws(() => historyLayout(app, manifest, output, checkout, { ...windows, arch: "arm64" }), /x64/);
});

test("Windows profile and generated fixture stay on local drives outside the checkout and app", () => {
  for (const boundary of ["d:\\REPO\\.loci\\evidence", app.toLowerCase(), "\\\\other\\share"]) {
    assert.throws(() => historyLayout(app, manifest, boundary, checkout, windows), /outside|local/);
    assert.throws(() => historyLayout(app, boundary + "\\fixture.json", output, checkout, windows), /outside|local/);
  }
  assert.throws(() => historyLayout(app, manifest, "d:\\QA\\révisions 一\\out", checkout, windows), /fixture/);
});

test("macOS retains bundle layout and repository evidence paths", () => {
  const layout = historyLayout("/Loci.app", "/repo/.loci/evidence/history/fixture.json",
    "/repo/.loci/evidence/output", "/repo", { platform: "darwin", pathApi: path.posix });
  assert.equal(layout.executable, "/Loci.app/Contents/MacOS/Loci");
  assert.equal(layout.worker, "/Loci.app/Contents/Resources/loci-engine/loci-engine");
});

test("the reviewed revision anchors the previous page across all three catalog sizes", () => {
  const fixture = {
    schema: "loci.synthetic-result-history/v1", filename: "history.ome.tif", object_count: 2,
    results: Array.from({ length: 10_000 }, (_, index) => ({
      id: index.toString(16).padStart(32, "0"), revision_hash: index.toString(16).padStart(64, "0"),
    })),
  };
  for (const count of [100, 1000, 10_000]) {
    const scenario = historyScenario({ ...fixture, results: fixture.results.slice(0, count) });
    assert.equal(scenario.older, fixture.results[count - 100]);
    assert.equal(scenario.initialRange, `Results ${count - 49}–${count} of ${count}`);
    assert.equal(scenario.previousRange, `Results ${count - 99}–${count - 50} of ${count}`);
  }
  assert.throws(() => historyScenario({ ...fixture, results: fixture.results.slice(1) }), /10000/);
  fixture.results[9999].revision_hash = fixture.results[0].revision_hash;
  assert.throws(() => historyScenario(fixture), assert.AssertionError);
});
