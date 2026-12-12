import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { projectRoot, run } from "./research-model-workbench.qa.mjs";
import { waitForSnapshot } from "./workbench-qa-helpers.mjs";

const action = { dynacell: "Preview nuclear stain", mindgrab: "Choose runtime and preview mask…" };
const snapshot = (page) => page.evaluate(() => window.lociResearch.getSnapshot());
export async function inspectNativePreview(page, panel, model, folder) {
  const operation = model + "_preview";
  const before = await snapshot(page);
  const previousJobs = new Set(before.jobs.map((j) => j.id));
  await panel.getByRole("button", { name: action[model] ?? "Preview segmentation", exact: true }).click();
  const after = await waitForSnapshot(
    page,
    (s) => {
      const attempt = s?.jobs.find((j) => j.operation === operation && !previousJobs.has(j.id));
      if (attempt && ["failed", "cancelled", "interrupted"].includes(attempt.state))
        throw new Error(attempt.error ?? attempt.state);
      return attempt?.state === "succeeded";
    },
    "completed nonpublishing " + operation,
    660_000,
  );
  const job = after.jobs.find((j) => j.operation === operation && !previousJobs.has(j.id));
  assert.deepEqual(after.results, before.results);
  assert.deepEqual(
    after.sources.map((s) => [s.id, s.sha256]),
    before.sources.map((s) => [s.id, s.sha256]),
  );
  assert.deepEqual(job.result_ids, []);
  const cached = await page.evaluate(
    (job_id) => window.lociResearch.execute("task_preview_get", { job_id }),
    job.id,
  );
  assert.equal(cached.preview.adopted, false);
  assert.deepEqual(cached.preview.output.request, job.request.task_request);
  const { output } = cached.preview;
  const images = output.layers ? output.layers.map((v) => v.overlay) : [output.raw, output.predicted];
  const frame = output.layers
    ? panel.getByRole("region", { name: "Segmentation preview", exact: true })
    : panel.getByRole("figure", { name: "Native model preview", exact: true });
  await frame.waitFor({ state: "visible" });
  const elements = frame.getByRole("img");
  assert.equal(await elements.count(), images.length);
  for (const [i, expected] of images.entries()) {
    const img = elements.nth(i);
    assert.equal(await img.getAttribute("src"), expected);
    assert.equal(
      await img.evaluate(async (e) => {
        await e.decode();
        return e.complete && e.naturalWidth > 0;
      }),
      true,
    );
    await fs.writeFile(path.join(folder, `preview-${i}.png`), Buffer.from(expected.split(",")[1], "base64"), {
      flag: "wx",
    });
  }
  return { job_id: job.id, source_z: output.source_z, output_sha256: cached.preview.output_sha256 };
}
export async function compareNativePreview(python, model, committed, folder, preview) {
  const interpreter = process.env.LOCI_QA_PREVIEW_PYTHON ?? python;
  const { stdout } = await run(
    interpreter,
    [
      "-I",
      path.join(projectRoot, "scripts/qa/verify_native_model_preview.py"),
      model,
      committed,
      folder,
      String(preview.source_z),
    ],
    { timeout: 120_000 },
  );
  return JSON.parse(stdout);
}
