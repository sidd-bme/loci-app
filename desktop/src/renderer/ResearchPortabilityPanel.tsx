import { useEffect, useMemo, useState } from "react";
import type {
  ResearchDesktopApi,
  ResearchResult,
  ResearchSnapshot,
  ResearchSource,
} from "../shared/research-contracts";
import { ResearchInterchangePanel } from "./ResearchInterchangePanel";
import { sourceRelinkKind } from "../shared/source-relink";
import "./ResearchPortabilityPanel.css";

type Report = <T>(
  work: () => Promise<T>,
  fallback: string,
) => Promise<T | undefined>;

type RecipeDocument = {
  id: string;
  revision?: number;
  data?: { name?: unknown };
};

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function recipeDocument(value: unknown): RecipeDocument | null {
  const item = record(value);
  return item && typeof item.id === "string"
    ? (item as unknown as RecipeDocument)
    : null;
}

function archiveHash(value: unknown): string | null {
  return typeof value === "string" && /^[a-f0-9]{64}$/iu.test(value)
    ? value
    : null;
}

export function ResearchPortabilityPanel({
  api,
  snapshot,
  selectedSourceId,
  selectedResult,
  report,
  busy,
  onBusyChange,
  onSnapshot,
  onResult,
  onOpenMethods, onOpenDrawings, onChooseResult,
}: {
  api: ResearchDesktopApi;
  onOpenMethods?: () => void;
  onOpenDrawings?: () => void;
  onChooseResult?: (result: ResearchResult) => void;
  snapshot: ResearchSnapshot;
  selectedSourceId: string | null;
  selectedResult: ResearchResult | null;
  report: Report;
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  onSnapshot: (snapshot: ResearchSnapshot | null) => void;
  onResult: (result: ResearchResult) => Promise<void>;
}): React.JSX.Element {
  const availableSources = snapshot.sources.filter(
    (source) => source.locator_state !== "relink-required",
  );
  const initialSource =
    availableSources.find((source) => source.id === selectedSourceId)?.id ??
    availableSources[0]?.id ??
    "";
  const [primary, setPrimary] = useState(initialSource);
  const [flatfield, setFlatfield] = useState("");
  const [darkfield, setDarkfield] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [archiveFingerprint, setArchiveFingerprint] = useState<string | null>(null);
  const projectIdentity = snapshot.project.project_id ?? snapshot.project;
  const [indexedStudy, setIndexedStudy] = useState<typeof projectIdentity | null>(null);
  const includeIndexed = indexedStudy === projectIdentity;
  const [localBusy, setLocalBusy] = useState(false);
  const locked = busy || localBusy;
  const missing = snapshot.sources.filter(
    (source) => source.locator_state === "relink-required",
  );
  const recipes = useMemo(
    () => snapshot.recipes.map(recipeDocument).filter(Boolean) as RecipeDocument[],
    [snapshot.recipes],
  );

  useEffect(() => {
    if (!availableSources.some((source) => source.id === primary))
      setPrimary(initialSource);
  }, [availableSources, initialSource, primary]);

  const run = async <T,>(work: () => Promise<T>, fallback: string) => {
    setLocalBusy(true);
    onBusyChange(true);
    setStatus(null);
    setArchiveFingerprint(null);
    try {
      return await report(work, fallback);
    } finally {
      setLocalBusy(false);
      onBusyChange(false);
    }
  };

  const exportStudy = async (includeCytAssist = false) => {
    if (!api.exportStudy) return;
    setIndexedStudy(null);
    const output = await run(
      () => includeIndexed ? api.exportStudy!(includeCytAssist, true) : includeCytAssist ? api.exportStudy!(true) : api.exportStudy!(),
      "Could not export this portable study.",
    );
    const receipt = record(output);
    if (!receipt) return;
    setArchiveFingerprint(archiveHash(receipt.archive_sha256));
    setStatus(
      `Exported ${String(receipt.export_name ?? "portable study")}${
        typeof receipt.member_count === "number"
          ? `, ${receipt.member_count} members`
          : ""
      }${receipt.boundary_fields_included === true ? ", includes saved molecular fields" : ""}${receipt.indexed_result_crops_included === true ? ", includes raw result crops, labels and object measurements" : ""}.`,
    );
  };

  const relink = async (source: ResearchSource) => {
    if (!api.relinkSource) return;
    const next = await run(
      () => api.relinkSource!(source.id, sourceRelinkKind(source)),
      "The selected source did not match the archived fingerprint and size.",
    );
    if (next) {
      onSnapshot(next);
      setStatus(`Relinked ${source.name} to its verified local source.`);
    }
  };

  const exportRecipe = async (recipe: RecipeDocument) => {
    if (!api.exportRecipe || !selectedSourceId) return;
    const output = await run(
      () => api.exportRecipe!(recipe.id, selectedSourceId),
      "Could not export this recipe for the selected source.",
    );
    const receipt = record(output);
    if (!receipt) return;
    const roles = Array.isArray(receipt.roles)
      ? receipt.roles.filter((role): role is string => typeof role === "string")
      : [];
    setStatus(
      `Exported ${String(receipt.export_name ?? "recipe template")}${
        roles.length ? ` with roles ${roles.join(", ")}` : ""
      }.`,
    );
  };

  const importRecipe = async () => {
    if (!api.importRecipe || !primary) return;
    const bindings: Record<string, string> = { primary };
    if (flatfield) bindings.flatfield = flatfield;
    if (darkfield) bindings.darkfield = darkfield;
    const output = await run(
      () => api.importRecipe!(bindings),
      "Could not import this recipe with the selected source roles.",
    );
    if (!output) return;
    const next = await run(
      () => api.getSnapshot(),
      "Recipe imported, but the study could not be refreshed.",
    );
    if (next) onSnapshot(next);
    const imported = record(record(output)?.recipe);
    const name = record(imported?.data)?.name;
    setStatus(
      `Imported and revalidated ${typeof name === "string" ? name : "recipe template"}.`,
    );
  };

  const sourceOptions = (label: string, value: string, change: (id: string) => void) => (
    <label>
      {label}
      <select
        aria-label={label}
        value={value}
        disabled={locked}
        onChange={(event) => change(event.target.value)}
      >
        {label !== "Primary source role" && <option value="">Not used</option>}
        {label === "Primary source role" && !availableSources.length && (
          <option value="">Relink a source first</option>
        )}
        {availableSources.map((source) => (
          <option key={source.id} value={source.id}>
            {source.name}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <div className="research-portability">
      {snapshot.project.schema === "loci.study/v1" && (
        <section className="research-panel">
          <h2>Legacy study</h2>
          <p>Create a schema 2 copy to use tiled results. The original stays open.</p>
          <button disabled={locked || !api.upgradeStudyCopy} onClick={() => void run(
            () => api.upgradeStudyCopy!(), "Could not create the upgraded copy.",
          ).then((saved) => { if (saved) setStatus("Upgraded copy saved. Use Open study to work in the copy."); })}>
            Create upgraded copy…
          </button>
        </section>
      )}
      <section className="research-panel">
        <h2>Portable study</h2>
        <p>Export results and settings. For registered CytAssist sections, choose the export with originals to include their H&amp;E images, matrices, positions and scale factors.</p>
        <label><input type="checkbox" checked={includeIndexed} disabled={locked}
          onChange={event => setIndexedStudy(event.target.checked ? projectIdentity : null)} />
          Include indexed result crops (raw pixels, labels and object measurements)
        </label>
        <button disabled={locked || !api.exportStudy} onClick={() => void exportStudy()}>
          Export portable study
        </button>
        <button disabled={locked || !api.exportStudy} onClick={() => void exportStudy(true)}>
          Export with all CytAssist originals
        </button>
        <button
          disabled={locked || !api.importStudy}
          onClick={() => void run(
            () => api.importStudy!(),
            "Could not import this archive into a new study directory.",
          ).then((next) => { if (next) onSnapshot(next); })}
        >
          Import portable study
        </button>
        <details><summary>Archive contents</summary><p>Includes derived records, artifacts and source fingerprints.
          Other source files require relinking. Both exports omit source locations, model packages, credentials and active processes.</p>
          <p>Saved cell masks and measurements are included. Training sets, run history, invitations and weights stay private.
            Use Save as to keep a local working copy with checkpoints, or export a permitted cell model from My models.</p></details>
        {missing.length > 0 && (
          <>
            <h3>Relink imported sources</h3>
            <p>Choose the original local images to restore access.</p>
            <ul className="research-portability-list">
              {missing.map((source) => (
                <li key={source.id}>
                  <span>
                    <strong>{source.name}</strong>
                    <small>
                      {source.source_kind ?? "native"}
                      {source.relink_hint?.selection_kind === "series" &&
                      source.relink_hint.file_count
                        ? `, ${source.relink_hint.file_count} files`
                        : ""}
                    </small>
                  </span>
                  <button disabled={locked} onClick={() => void relink(source)}>
                    Relink {sourceRelinkKind(source) === "dicom" ? "series" : "source"}
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </section>

      <section className="research-panel">
        <h2>Recipe templates</h2>
        {recipes.length ? (
          <ul className="research-portability-list">
            {recipes.map((recipe) => (
              <li key={recipe.id}>
                <span>{String(recipe.data?.name ?? "Saved recipe")}</span>
                <button
                  disabled={locked || !api.exportRecipe || !selectedSourceId}
                  onClick={() => void exportRecipe(recipe)}
                >
                  Export template
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p>No saved recipe is available to export.</p>
        )}
        <h3>Import and map roles</h3>
        {sourceOptions("Primary source role", primary, setPrimary)}
        {sourceOptions("Flatfield source role", flatfield, setFlatfield)}
        {sourceOptions("Darkfield source role", darkfield, setDarkfield)}
        <button
          disabled={locked || !api.importRecipe || !primary}
          onClick={() => void importRecipe()}
        >
          Choose template and import
        </button>
        <details><summary>Template source mapping</summary><p>Templates save processing settings and source roles.
          Map each declared role once; leave unused references unselected.
          Import checks the selected sources and settings.</p></details>
      </section>

      <ResearchInterchangePanel
        api={api}
        result={selectedResult}
        availableResults={snapshot.results.filter((item) => item.source_id === selectedSourceId && item.arrays?.labels)}
        onOpenMethods={onOpenMethods} onOpenDrawings={onOpenDrawings} onChooseResult={onChooseResult}
        report={report}
        busy={locked}
        onBusyChange={onBusyChange}
        onResult={onResult}
      />
      {archiveFingerprint && <section className="research-panel"><details><summary>Technical record</summary><p>Archive fingerprint <code style={{ overflowWrap: "anywhere" }}>{archiveFingerprint}</code></p></details></section>}
      {status && <p className="research-portability-status" role="status">{status}</p>}
    </div>
  );
}
