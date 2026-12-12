import assert from "node:assert/strict";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { checkFixture, identify, summarize } from "./workbench.mjs";

test("preserve samples in order and keep the first interaction out of the warm median", () => {
  assert.deepEqual(summarize([200, 10, 0, 8]), {
    first_ms: 200, warm_median_ms: 8, samples_ms: [200, 10, 0, 8],
  });
  assert.equal(summarize([200, 3, 6, 5, 8]).warm_median_ms, 5.5);
  for (const invalid of [[], [1, 2], [1, NaN, 1], [1, 2, Infinity], [1, -1, 2]]) {
    assert.throws(() => summarize(invalid));
  }
});

test("both apps must open the same credited InstanSeg crop", async () => {
  const fixture = await checkFixture();
  assert.equal(fixture.sha256, "b8f6449b0ead621eac704493ad4bb1f3e7406df5726cde1868867ba228a0d610");
  assert.deepEqual(fixture.dimensionsXY, [256, 256]);
});

test("changing any packaged artifact changes the observation identity", async (t) => {
  const bundle = await fs.mkdtemp(path.join(os.tmpdir(), "loci-benchmark-test-"));
  t.after(() => fs.rm(bundle, { recursive: true, force: true }));
  const contents = path.join(bundle, "Contents");
  const files = ["MacOS/Loci", "Resources/app.asar", "Resources/loci-engine/loci-engine"];
  for (const file of files) {
    await fs.mkdir(path.dirname(path.join(contents, file)), { recursive: true });
    await fs.writeFile(path.join(contents, file), "fixture");
  }
  const identity = path.join(contents, "Resources/loci-build-identity.json");
  await fs.writeFile(identity, JSON.stringify({ schema: "loci.development-build/v1",
    sourceRevision: "a".repeat(40), sourceTree: "b".repeat(40), buildNumber: 99, sourceDirty: false }));
  for (const file of files) {
    const before = await identify(bundle);
    await fs.appendFile(path.join(contents, file), "changed");
    assert.notDeepEqual(await identify(bundle), before);
  }
  await fs.writeFile(identity, "{}");
  await assert.rejects(identify(bundle));
});
