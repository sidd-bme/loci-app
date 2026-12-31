import { promises as fs } from "node:fs";
import path from "node:path";
import { specialistIds } from "../shared/specialists";
import { CELLPOSE_RUNTIME_VERSION } from "../shared/model-registry";
import { isSpotiflowId, SPOTIFLOW_MODELS, SPOTIFLOW_DEFAULT_ID } from "../shared/spotiflow";
import { mindGrabArchive } from "../shared/mindgrab";
import type { ModelStorage, StorageKey } from "../shared/setup";

// Fixed, app-owned locations. Neither the directories nor any filenames discovered
// there cross the preload boundary. Studies, exports and the originals are out of scope.
const locations: Partial<Record<StorageKey, string>> = {
  "cellpose-sam": `models/cellpose/${CELLPOSE_RUNTIME_VERSION}/cpsam`,
  "cellpose-sam-v2": `models/cellpose/${CELLPOSE_RUNTIME_VERSION}/cpsam_v2`,
  "micro-sam-vit-t-lm": "models/microsam-vit-t-lm-v3",
  "micro-sam-vit-b-lm": "models/microsam-vit-b-lm-v3",
  "micro-sam-vit-l-lm": "models/microsam-vit-l-lm-v3",
  ...Object.fromEntries(specialistIds.map(id => [id, "models/" + id])),
  "micro-sam-vit-t-em-organelles": "models/microsam-vit-t-em-organelles-v3",
  "micro-sam-vit-b-em-organelles": "models/microsam-vit-b-em-organelles-v3",
  "micro-sam-vit-l-em-organelles": "models/microsam-vit-l-em-organelles-v3",
  "livecell-phase-contrast": "models/livecell-phase-contrast",
  "mouse-embryo-live-3d": "models/mouse-embryo-live-3d",
  "instanseg-fluorescence": "models/instanseg-fluorescence-0.1.1",
  "care-planaria-3d": "models/care-planaria-csbdeep-v1",
  "organoidtracker-2": "models/organoid-positions-18479952",
  "stardist-tapenade-3d": "models/tapenade-zenodo-14748083",
  "stardist-2d-paper-dsb2018": "models/stardist-2d-paper-dsb2018",
  "stardist-2d-versatile-fluo": "models/stardist-2d-versatile-fluo",
  "spotiflow-synth-3d": "models/spotiflow-synth-3d",
  "spotiflow-smfish-3d": "models/spotiflow-smfish-3d",
  "spotiflow-fluo-live": "models/spotiflow-fluo-live-0.6.0",
  "plantseg-ovules-ds1x": "models/plantseg-ovules-7772553",
  "puma-tissue-cpu": "models/puma-tissue-store-v1",
  "dynacell-ipsc-nucleus": "dynacell-ipsc-nucleus",
  mindgrab: `mindgrab-core-1.1.3-${mindGrabArchive(process.platform).platform}`,
  library: "model-library-v1",
  compute: "components-v1",
  stardist: "models/stardist-provision-v1",
  plantseg: "models/plantseg-provision-v1",
  spotiflow: "models/spotiflow-provision-v1",
  cuda: "models/cuda-provision-v1",
};

// Registration records can exist without any checkpoint, especially when one
// model provisions a Python environment used by several model families.
const registrations: Partial<Record<StorageKey, StorageKey>> = {
  "stardist-tapenade-3d": "stardist",
  "stardist-2d-versatile-fluo": "stardist",
  "stardist-2d-paper-dsb2018": "stardist",
  "plantseg-ovules-ds1x": "plantseg",
};

export async function auditModelStorage(root: string): Promise<ModelStorage> {
  const info = await fs.statfs(root);
  const freeBytes = info.bavail * info.bsize;
  if (!Number.isSafeInteger(freeBytes) || freeBytes < 0) throw Error("Storage unavailable.");
  const result: ModelStorage = { freeBytes, items: [], incomplete: false };
  const device = (await fs.stat(root)).dev;
  let remaining = 120_000;
  const links = new Set<bigint>();
  const sizes = new Map<StorageKey, number>();
  function add(key: StorageKey, size: number) {
    const next = (sizes.get(key) ?? 0) + size;
    if (!Number.isSafeInteger(next)) throw Error("Storage unavailable.");
    if (next) sizes.set(key, next);
  }
  async function count(file: string, depth: number, base: string, key: StorageKey): Promise<number> {
    if (--remaining < 0 || depth > 32) { result.incomplete = true; return 0; }
    const stat = await fs.lstat(file, { bigint: true });
    if (stat.dev !== BigInt(device)) { result.incomplete = true; return 0; }
    if (stat.isSymbolicLink()) {
      // Python creates internal aliases (python3 -> python3.12). Never follow
      // them, or double-count the file. Flag links leaving this managed tree.
      const relative = path.relative(base, path.resolve(path.dirname(file), await fs.readlink(file)));
      if (relative === ".." || relative.startsWith(".." + path.sep) || path.isAbsolute(relative)) result.incomplete = true;
      return 0;
    }
    if (stat.isFile()) {
      if (stat.nlink > 1n) {
        if (links.has(stat.ino)) return 0;
        links.add(stat.ino);
      }
      // All four archives share the original Spotiflow home. Registration,
      // cache files and partial downloads belong with the shared runtime.
      if (key === SPOTIFLOW_DEFAULT_ID) {
        const name = path.basename(file);
        const variant = depth === 1 ? Object.entries(SPOTIFLOW_MODELS).find(([, model]) => name === model.filename)?.[0] : undefined;
        add(isSpotiflowId(variant) ? variant : "spotiflow", Number(stat.size));
        return 0;
      }
      const owner = registrations[key];
      if (depth === 1 && owner && path.basename(file) === "runtime.json") {
        add(owner, Number(stat.size));
        return 0;
      }
      return Number(stat.size);
    }
    if (!stat.isDirectory() || await fs.realpath(file) !== file) { result.incomplete = true; return 0; }
    let bytes = 0;
    for await (const child of await fs.opendir(file)) {
      if (remaining <= 0) { result.incomplete = true; break; }
      bytes += await count(path.join(file, child.name), depth + 1, base, key);
    }
    return bytes;
  }
  for (const [id, target] of Object.entries(locations)) {
    let file = root;
    try {
      // Inspect every ancestor before descending, including the common models folder.
      for (const segment of target.split("/")) {
        file = path.join(file, segment);
        const stat = await fs.lstat(file);
        if (stat.isSymbolicLink() || stat.dev !== device || await fs.realpath(file) !== file) throw Error();
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") result.incomplete = true;
      continue;
    }
    try {
      const key = id as StorageKey;
      add(key, await count(file, 0, file, key));
    } catch { result.incomplete = true; }
  }
  result.items = [...sizes].map(([id, bytes]) => ({ id, bytes }));
  return result;
}
