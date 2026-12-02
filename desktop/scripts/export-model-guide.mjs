import { writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

// Regenerate after changing a curated desktop profile. Read the same typed
// declarations Vite packages for Electron, without starting a network listener.
const root = fileURLToPath(new URL("../", import.meta.url));
const output = new URL("../../engine/src/loci_engine/model_guide.json", import.meta.url);
const server = await createServer({
  root,
  configFile: false,
  logLevel: "error",
  appType: "custom",
  server: { middlewareMode: true, hmr: false, watch: null, ws: false },
  optimizeDeps: { noDiscovery: true },
});
try {
  const { modelGuideProfiles } = await server.ssrLoadModule("/src/shared/model-guide.ts");
  await writeFile(output, JSON.stringify(modelGuideProfiles(), null, 2) + "\n");
} finally {
  await server.close();
}
