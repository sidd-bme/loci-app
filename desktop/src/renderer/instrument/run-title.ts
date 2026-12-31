import type { SavedRun } from "../../shared/instrument";

type Run = Pick<SavedRun, "file_labels" | "sha256">;

function filename({ file_labels, sha256 }: Run) {
  return file_labels.rdml ?? file_labels.amplification ?? file_labels.melting ?? file_labels.plate ?? file_labels.spectra ?? file_labels.summary ?? "Run " + sha256.slice(0, 8);
}

/** The run selector and the study must distinguish the same repeated filenames. */
export function runNames(runs: readonly Run[]) {
  const names = new Set<string>();
  const repeated = new Set<string>();
  for (const run of runs) {
    const name = filename(run);
    if (names.has(name)) repeated.add(name);
    names.add(name);
  }
  return (run: Run) => {
    const name = filename(run);
    return repeated.has(name) ? name + " (" + run.sha256.slice(0, 8) + ")" : name;
  };
}
