// @vitest-environment node
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { modelGuideProfiles } from "./model-guide";

it("keeps offline model guidance identical to the catalog researchers open in Loci", () => {
  const file = fileURLToPath(
    new URL("../../../engine/src/loci_engine/model_guide.json", import.meta.url),
  );
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(modelGuideProfiles());
});
