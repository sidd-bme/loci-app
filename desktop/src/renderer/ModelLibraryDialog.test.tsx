// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { readFileSync } from "node:fs";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MODEL_LIBRARY_ENTRIES } from "../shared/model-library";
import ModelLibraryDialog from "./ModelLibraryDialog";
import { tileGroup } from "./model-zoo/tiles";
import ResearchWorkbench from "./ResearchWorkbench";
import {
  BUNDLED_MODEL_ZOO_EXAMPLES,
  buildModelZooExampleRegistry,
  type ModelZooExampleRegistry,
} from "./model-zoo/examples";
import type {
  ResearchDesktopApi,
  ResearchSnapshot,
  ResearchSource,
} from "../shared/research-contracts";

const hash = "a".repeat(64);
const sourceId = "b".repeat(32);
const pngDataUrl = "data:image/png;base64,AAAA";

// Minimal distinct 1x1 WebP/PNG data URLs used strictly as synthetic UI test doubles.
const syntheticThumbOverlay =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const syntheticOriginal =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const syntheticOverlay =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

function makeSyntheticExamples(): ModelZooExampleRegistry {
  return buildModelZooExampleRegistry(
    {
      "./examples/cellpose-sam-v2/credit.json": {
        modelId: "cellpose-sam-v2",
        modelVersion: "cpsam_v2 · rev 7c61431b",
        kind: "prediction",
        subject: "Synthetic UI test double: confluent 2D brightfield cells.",
        attribution: "UI Test Double Attribution",
        imageLicense: "CC0-1.0",
        sourceUrl: "https://example.org/cellpose-test-double-source",
        publicationUrl: "https://doi.org/10.1101/2025.04.28.651001",
        displayTransform: "Linear uint8 display copy.",
        predictionOrigin: "Synthetic UI test double prediction overlay.",
      },
      "./examples/micro-sam-vit-b-lm/credit.json": {
        modelId: "micro-sam-vit-b-lm",
        modelVersion: "micro-sam v2.0.1 · diplomatic-bug v3",
        kind: "prediction",
        subject: "Synthetic UI test double: one prompted nucleus.",
        attribution: "UI Test Double Attribution",
        imageLicense: "CC-BY-4.0",
        sourceUrl: "https://doi.org/10.5281/zenodo.4462097",
        publicationUrl: "https://doi.org/10.1186/s12859-022-04737-4",
        displayTransform: "Shared display window and a crop for the thumbnail.",
        predictionOrigin: "Synthetic UI test double for one box prompt.",
      },
      "./examples/mesmer-multiplex-tissue/credit.json": {
        modelId: "mesmer-multiplex-tissue",
        modelVersion: "Mesmer specimen example",
        kind: "input-only",
        subject: "Synthetic UI test double: light microscopy input field.",
        attribution: "UI Test Double Attribution",
        imageLicense: "CC0-1.0",
        sourceUrl: "https://example.org/mesmer-test-double-source",
        publicationUrl: "https://doi.org/10.1038/s41587-021-01094-0",
        displayTransform: "Scalar input.",
        predictionOrigin: null,
      },
      "./examples/puma-tissue-cpu/credit.json": {
        modelId: "puma-tissue-cpu",
        modelVersion: "0.1.0 · nnU-Net PlainConvUNet, fold 4",
        kind: "prediction",
        subject:
          "H&E-stained primary melanoma, training region 004. The overlay highlights predicted epidermis.",
        attribution:
          "Mark Schuiveling, University Medical Center Utrecht, with Willeke Blokx and Gerben E. Breimer.",
        imageLicense: "CC0-1.0",
        sourceUrl: "https://zenodo.org/records/15050523",
        publicationUrl: "https://doi.org/10.1093/gigascience/giaf011",
        displayTransform:
          "Full native 1024 × 1024 field, series 0. Class 4 has a 22% teal tint and a two-pixel inner contour.",
        predictionOrigin:
          "Loci CPU inference on the published PUMA training image using fold 4 of the nnU-Net tissue baseline.",
      },
    },
    {
      "./examples/cellpose-sam-v2/thumbnail.webp": syntheticThumbOverlay,
      "./examples/cellpose-sam-v2/original.webp": syntheticOriginal,
      "./examples/cellpose-sam-v2/overlay.webp": syntheticOverlay,
      "./examples/micro-sam-vit-b-lm/thumbnail.webp": syntheticThumbOverlay,
      "./examples/micro-sam-vit-b-lm/original.webp": syntheticOriginal,
      "./examples/micro-sam-vit-b-lm/overlay.webp": syntheticOverlay,
      "./examples/mesmer-multiplex-tissue/thumbnail.webp": syntheticOriginal,
      "./examples/mesmer-multiplex-tissue/original.webp": syntheticOriginal,
      "./examples/puma-tissue-cpu/thumbnail.webp": syntheticThumbOverlay,
      "./examples/puma-tissue-cpu/original.webp": syntheticOriginal,
      "./examples/puma-tissue-cpu/overlay.webp": syntheticOverlay,
    },
  );
}

function setNaturalDimensions(
  img: HTMLImageElement,
  width: number,
  height: number,
): void {
  Object.defineProperty(img, "naturalWidth", {
    configurable: true,
    value: width,
  });
  Object.defineProperty(img, "naturalHeight", {
    configurable: true,
    value: height,
  });
}

const scalarSource: ResearchSource = {
  id: sourceId,
  sha256: hash,
  name: "Fluorescence Nuclei.tif",
  source_kind: "native",
  metadata: {
    selected_series: 0,
    dimensions: { x: 256, y: 256, c: 2, s: 1, z: 1, t: 1 },
    levels: [{ index: 0, dimensions: { x: 256, y: 256, c: 2, s: 1, z: 1, t: 1 } }],
    sample_semantics: "scalar",
    channel_dtypes: ["uint16", "uint16"],
    channel_names: ["DAPI", "GFP"],
  },
};

function makeLoadedSnapshot(): ResearchSnapshot {
  return {
    project: {
      project_id: "study-model-zoo",
      title: "Microscopy Study",
      first_study: { example_id: "", source_id: "", source_sha256: "" },
    },
    sources: [scalarSource],
    results: [],
    jobs: [],
    samples: [],
    recipes: [],
    displays: [],
    selections: [],
    operations: {
      view: { mutates: false, summary: "view" },
      volume_view: { mutates: false, summary: "volume" },
      preview_recipe: { mutates: false, summary: "preview" },
      run_recipe: { mutates: true, summary: "run" },
      result: { mutates: false, summary: "result" },
      sample: { mutates: true, summary: "sample" },
    },
    workspace: { revision: 1, closed_sources: [], hidden_results: [] },
  };
}

function makeWorkbenchApi(
  openModelLibraryLink = vi.fn(async () => undefined),
  snapshot = makeLoadedSnapshot(),
): ResearchDesktopApi {
  return {
    createStudy: vi.fn(async () => snapshot),
    openStudy: vi.fn(async () => snapshot),
    getSnapshot: vi.fn(async () => snapshot),
    addSources: vi.fn(async () => snapshot),
    sessionState: vi.fn(async () => ({
      sessionId: "session-1",
      title: "Microscopy Study",
      storage: "managed" as const,
      saved: false,
      status: "ready" as const,
      reason: null,
      canKeep: true,
      canDiscard: true,
    })),
    openModelLibraryLink,
    execute: vi.fn(async (op: string, req: Record<string, unknown> = {}) => {
      if (op === "viewer_defaults") {
        return {
          source_id: sourceId,
          source_sha256: hash,
          basis: "Source acquisition range",
          channels: [
            { channel: 0, low: 0, high: 4095, gamma: 1, color: "#4da3ff", opacity: 1, visible: true },
            { channel: 1, low: 0, high: 4095, gamma: 1, color: "#52d17c", opacity: 1, visible: true },
          ],
        };
      }
      if (op === "source_annotations") {
        return { source_id: sourceId, source_sha256: hash, annotations: [] };
      }
      if (op === "source_view") {
        return { source_id: sourceId, source_sha256: hash, revision: 0, state: null };
      }
      if (op === "save_source_view") {
        return {
          source_id: sourceId,
          source_sha256: hash,
          revision: Number(req.expected_revision ?? 0) + 1,
          state: req.state ?? null,
        };
      }
      if (op === "view") {
        return { image: pngDataUrl };
      }
      if (op === "model_list") {
        return { models: [] };
      }
      return {};
    }),
    reviewResult: vi.fn(async () => ({})),
    exportResult: vi.fn(async () => ({})),
    cancelJob: vi.fn(async () => ({})),
  };
}

function browseImports() { fireEvent.click(screen.getByRole("radio", {name: /^Import results/i})); }
function browseLocal() { fireEvent.click(screen.getByRole("radio", {name: /^Runs in Loci/i})); }
function openWorkflowDetails() { fireEvent.click(screen.getByText("Setup & workflow", {selector:"summary span"})); }

describe("Model Zoo dialog", () => {
  afterEach(() => {
    cleanup();
    localStorage.removeItem("loci.model-zoo-layout.v1");
    delete document.documentElement.dataset.motion;
  });

  it("compares local and import profiles in compact rows with the actual thumbnail, task, input and file size", () => {
    render(<ModelLibraryDialog onClose={vi.fn()} />);
    const tiles = screen.getByRole("radio", { name: "Tile view" });
    const list = screen.getByRole("radio", { name: "List view" });
    expect(tiles).toBeChecked();
    expect(list.tabIndex).toBe(-1);
    tiles.focus();
    fireEvent.keyDown(tiles, { key: "ArrowRight" });
    expect(list).toHaveFocus();
    expect(list).toBeChecked();
    expect(screen.getByRole("radio", { name: /^Runs in Loci/ })).toBeChecked();
    for (const group of ["local", "external"]) {
      if (group === "external") browseImports();
      const entries = MODEL_LIBRARY_ENTRIES.filter(e => e.filterGroup === group);
      const rows = screen.getAllByRole("article");
      expect(rows.map(row => row.dataset.modelId)).toEqual(entries.map(entry => entry.id));
      rows.forEach((row, i) => {
        const entry = entries[i];
        const example = BUNDLED_MODEL_ZOO_EXAMPLES[entry.id]!;
        expect(within(row).getByRole("img")).toHaveAttribute("src", example.thumbnailUrl);
        expect(row).toHaveTextContent(entry.modalitySummary);
        expect(row).toHaveTextContent(entry.taskLabel);
        expect(within(row).getByRole("button")).toHaveAccessibleDescription(/File size/);
        if (entry.artifact.sizeBytes === null && !entry.catalogInstall) expect(row).toHaveTextContent("Unspecified");
        if (entry.id === "cellpose-sam-v2") expect(row).toHaveTextContent("1.15 GiB each");
        if (entry.id === "stardist-2d-versatile-fluo") {
          expect(row).toHaveTextContent("5.0 MiB – 5.1 MiB");
          expect(row).toHaveTextContent("2 checkpoints");
        }
        if (entry.id === "micro-sam-vit-b-lm") expect(row).toHaveTextContent("6 checkpoints");
      });
    }
  });

  it("sorts exact file and archive bytes with unspecified sizes last, without changing the tile catalog", () => {
    render(<ModelLibraryDialog onClose={vi.fn()} />);
    const order = () => screen.getAllByRole("article").map(row => row.dataset.modelId);
    const initial = order();
    fireEvent.click(screen.getByRole("radio", { name: "List view" }));
    const sort = screen.getByRole("button", { name: /^File size/ });
    const bySize = (group: "local" | "external") => MODEL_LIBRARY_ENTRIES
      .filter(entry => entry.filterGroup === group)
      .map(entry => ({ id: entry.id, size: entry.catalogInstall?.downloadBytes ?? entry.artifact.sizeBytes }));
    const local = bySize("local");
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "General" } });
    const results = order();
    expect(results[0]).toBe("spotiflow-fluo-live");
    fireEvent.click(sort);
    fireEvent.click(sort);
    expect(order()).toEqual(local.filter(e => results.includes(e.id))
      .toSorted((a, b) => (b.size ?? -1) - (a.size ?? -1)).map(e => e.id));
    fireEvent.click(sort);
    expect(order()).toEqual(results);
    fireEvent.change(search, { target: { value: "" } });
    fireEvent.click(sort);
    expect(order()).toEqual(local.toSorted((a, b) => (a.size ?? Infinity) - (b.size ?? Infinity)).map(e => e.id));
    fireEvent.click(sort);
    expect(order()).toEqual(local.toSorted((a, b) => (b.size ?? -1) - (a.size ?? -1)).map(e => e.id));
    browseImports();
    expect(order().at(-1)).toBe(bySize("external").find(e => e.size === null)?.id);
    fireEvent.click(sort);
    expect(order()).toEqual(bySize("external").map(e => e.id));
    fireEvent.click(sort);
    expect(order().at(-1)).toBe(bySize("external").find(e => e.size === null)?.id);
    browseLocal();
    fireEvent.click(screen.getByRole("radio", { name: "Tile view" }));
    expect(order()).toEqual(initial);
  });

  it("keeps list navigation, search, scroll and focus when returning from a model, and saves only the layout", () => {
    const { unmount } = render(<ModelLibraryDialog onClose={vi.fn()} />);
    fireEvent.click(screen.getByRole("radio", { name: "List view" }));
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, { target: { value: "fluorescence" } });
    const rows = screen.getAllByRole("article").map(row => within(row).getByRole("button"));
    expect(rows.length).toBeGreaterThan(1);
    rows[0].focus();
    fireEvent.keyDown(rows[0], { key: "ArrowDown" });
    expect(rows[1]).toHaveFocus();
    fireEvent.keyDown(rows[1], { key: "End" });
    const last = rows.at(-1)!;
    expect(last).toHaveFocus();
    const name = last.textContent!;
    const body = screen.getByRole("region", { name: "Model Zoo catalog" });
    body.scrollTop = 180;
    fireEvent.click(last);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.getByRole("button", { name })).toHaveFocus();
    expect(body.scrollTop).toBe(180);
    expect(screen.getByRole("searchbox")).toHaveValue("fluorescence");
    expect(screen.getByRole("radio", { name: "List view" })).toBeChecked();
    unmount();

    render(<ModelLibraryDialog onClose={vi.fn()} />);
    expect(screen.getByRole("radio", { name: "List view" })).toBeChecked();
    expect(screen.getByRole("searchbox")).toHaveValue("");
    fireEvent.click(screen.getByRole("radio", { name: "Tile view" }));
    expect(screen.getByRole("radio", { name: "Tile view" })).toBeChecked();
    expect(screen.getByRole("button", { name: /Show original input for Cellpose/ })).toBeVisible();
  });

  it.each([
    ["care-planaria-3d", "Restored"],
    ["n2v2-sem", "Restored"],
    ["organoidtracker-2", "Nuclear positions"],
    ["spotiflow-fluo-live", "Detections"],
  ])("names the actual image returned by %s", (id, resultName) => {
    render(<ModelLibraryDialog onClose={vi.fn()} onOpenLink={vi.fn()} />);
    const external = MODEL_LIBRARY_ENTRIES.find(entry => entry.id === id)?.filterGroup === "external";
    if (external) browseImports();
    const card = document.querySelector<HTMLElement>(`article[data-model-id="${id}"]`)!;
    if (external) expect(card.closest(".model-library-import-list")).not.toBeNull();
    else expect(within(card).getByText(resultName)).toBeInTheDocument();
    fireEvent.click(card.querySelector(".model-zoo-card__select")!);
    const figure = screen.getByRole("figure");
    for (const img of figure.querySelectorAll("img")) {
      setNaturalDimensions(img, 256, 256);
      fireEvent.load(img);
    }
    fireEvent.click(within(figure).getByRole("radio", { name: resultName }));
    expect(figure).toHaveAttribute("data-view-mode", "overlay");
    expect(within(figure).getByRole("img")).toHaveAccessibleName(new RegExp(resultName));
    expect(within(figure).queryByRole("radio", { name: "Overlay" })).toBeNull();
  });

  it.each([
    ["Mesmer for multiplex tissue", "InstanSeg for fluorescence", "instanseg-fluorescence"],
    ["Noise2Void 2 for SEM", "N2V2 for SEM", "n2v2-sem-torch"],
  ])("keeps imports available and opens a distinct local model from %s", (title, alternative, modelId) => {
    const onOpenLink = vi.fn();
    const onSelectWorkbenchRoute = vi.fn();
    render(<ModelLibraryDialog onClose={vi.fn()} {...{onOpenLink, onSelectWorkbenchRoute}} />);
    browseImports();
    fireEvent.click(screen.getByRole("button", {name:title}));
    fireEvent.click(screen.getByRole("button", {name:`Explore ${alternative} in Loci`}));
    expect(document.querySelector(".model-zoo-detail")).toHaveAttribute("data-model-id", modelId);
    expect(onOpenLink).not.toHaveBeenCalled();
    expect(onSelectWorkbenchRoute).not.toHaveBeenCalled();
    fireEvent.keyDown(window, {key:"Escape"});
    expect(screen.getByRole("button", {name:title})).toHaveFocus();
  });

  it("reveals a registered pair on interest, gives priority to a deliberate choice and keeps list images still", () => {
    const { container, rerender } = render(<ModelLibraryDialog reducedMotion={false} onClose={vi.fn()} />);
    const card = () => container.querySelector<HTMLElement>('article[data-model-id="livecell-phase-contrast"]')!;
    const pair = () => card().querySelector(".model-zoo-reveal");
    expect(pair()).toBeNull();
    fireEvent.pointerEnter(card());
    const [prediction, original] = card().querySelectorAll<HTMLImageElement>(".model-zoo-reveal img");
    expect(pair()).toHaveAttribute("aria-hidden", "true");
    expect(prediction).toHaveAttribute("src", BUNDLED_MODEL_ZOO_EXAMPLES["livecell-phase-contrast"]!.overlayUrl);
    expect(original).toHaveAttribute("src", BUNDLED_MODEL_ZOO_EXAMPLES["livecell-phase-contrast"]!.originalUrl);
    setNaturalDimensions(prediction, 384, 240);
    setNaturalDimensions(original, 320, 200);
    fireEvent.load(prediction);
    expect(pair()).toHaveAttribute("data-ready", "false");
    setNaturalDimensions(original, 384, 240);
    fireEvent.load(original);
    expect(pair()).toHaveAttribute("data-ready", "true");
    fireEvent.click(within(card()).getByRole("button", { name: /Show original input/ }));
    expect(pair()).toBeNull();
    fireEvent.pointerLeave(card());
    fireEvent.pointerEnter(card());
    expect(card()).toHaveAttribute("data-preview-layer", "original");
    expect(pair()).toBeNull();
    fireEvent.click(within(card()).getByRole("button", { name: /Show original input/ }));
    rerender(<ModelLibraryDialog reducedMotion={true} onClose={vi.fn()} />);
    fireEvent.pointerEnter(card());
    expect(pair()).toBeNull();
    fireEvent.click(screen.getByRole("radio", {name: "List view"}));
    rerender(<ModelLibraryDialog reducedMotion={false} onClose={vi.fn()} />);
    fireEvent.pointerEnter(card());
    expect(pair()).toBeNull();
    expect(within(card()).getAllByRole("img")).toHaveLength(1);
  });

  it("keeps the chosen model separate from the same-field comparison and restores the originating tile", () => {
    const run = vi.fn();
    render(<ModelLibraryDialog onClose={vi.fn()} onSelectWorkbenchRoute={run} />);
    const tile = screen.getByRole("button", {name:"DeepD3"});
    expect(tile.closest("article")).toHaveTextContent("6 checkpoints");
    expect(document.querySelectorAll('article[data-model-id^="deepd3-"]')).toHaveLength(1);
    fireEvent.click(tile);
    const select = screen.getByRole("combobox", {name:"DeepD3 checkpoint"});
    select.focus();
    fireEvent.change(select, {target:{value:"deepd3-32f-94nm"}});
    expect(select).toHaveFocus();
    const compare = screen.getByRole("combobox", {name:"Compare with another example"});
    fireEvent.change(compare, {target:{value:"deepd3-8f-mixed"}});
    expect(select).toHaveValue("deepd3-32f-94nm");
    fireEvent.click(screen.getByRole("button", {name:"Map dendrites"}));
    expect(run).toHaveBeenCalledExactlyOnceWith("specialist", "deepd3-32f-94nm");
    fireEvent.keyDown(window, {key:"Escape"});
    expect(screen.getByRole("button", {name:"DeepD3"})).toHaveFocus();
    fireEvent.change(screen.getByRole("searchbox"), {target:{value:"deepd3-32f-94nm"}});
    fireEvent.click(screen.getByRole("button", {name:"DeepD3 32F (94 nm)"}));
    expect(screen.getByRole("combobox", {name:"DeepD3 checkpoint"})).toHaveValue("deepd3-32f-94nm");
  });

  it.each(MODEL_LIBRARY_ENTRIES)("discloses the bundled image rights offline for $id", (entry) => {
    const credit = BUNDLED_MODEL_ZOO_EXAMPLES[entry.id]!.credit;
    const onOpenLink = vi.fn();
    render(<ModelLibraryDialog onClose={vi.fn()} onOpenLink={onOpenLink} />);
    if (entry.filterGroup === "external") browseImports();
    const familyTitles: Record<string, string> = {
      "cellpose-sam-v2": "Cellpose-SAM",
      "micro-sam-vit-b-lm": "μSAM for light and electron microscopy",
      "stardist-2d-versatile-fluo": "StarDist 2D · Fluorescence nuclei",
      "spotiflow-fluo-live": "Spotiflow · Fluorescent spots",
    };
    const group = tileGroup(entry.id);
    fireEvent.click(screen.getByRole("button", { name: group?.title ?? familyTitles[entry.id] ?? entry.title }));
    if (group) {
      const select = screen.getByRole("combobox", { name: group.title + " checkpoint" });
      fireEvent.change(select, { target: { value: entry.id } });
      expect(select).toHaveValue(entry.id);
      expect(document.querySelector(".model-zoo-detail")).toHaveAttribute("data-model-id", entry.id);
    }
    const disclosure = screen.getByText("Rights, reference & provenance").closest("details")!;
    expect(disclosure).not.toHaveAttribute("open");
    fireEvent.click(disclosure.querySelector("summary")!);
    const section = screen.getByRole("region", { name: "Example image credit" });
    expect(section).toHaveTextContent(credit.attribution);
    expect(section).toHaveTextContent(credit.displayTransform);
    expect(disclosure).toHaveTextContent(entry.rights.redistribution);
    const notices = readFileSync("../THIRD_PARTY_NOTICES.md", "utf8");
    expect(notices).toContain(credit.sourceUrl);
    if (entry.id === "trailmap-axon-210409") {
      const notice = String(credit.extraMetadata.licenseNotice);
      expect(notice).toContain("Battelle Memorial Institute");
      expect(within(section).getByText("Image licence notice").nextElementSibling?.textContent).toBe(notice);
      expect(notices).toContain(notice.trim());
    }
    if (entry.id === "mouse-embryo-live-3d") {
      const notice = String(credit.extraMetadata.licenseNotice);
      expect(notice).toContain("Permission is hereby granted");
      expect(within(section).getByText("Image licence notice").nextElementSibling?.textContent).toBe(notice);
    }
    if (credit.extraMetadata.licenseUrl === "https://creativecommons.org/licenses/by/4.0/") {
      expect(section).toHaveTextContent("Credit the creators, link the licence and indicate changes");
    }
    if (credit.extraMetadata.licenseUrl === "https://creativecommons.org/publicdomain/zero/1.0/") {
      expect(section).toHaveTextContent("public domain under CC0");
    }
    if (entry.id === "n2v2-sem") {
      const notice = String(credit.extraMetadata.packageNotice);
      const terms = String(credit.extraMetadata.packageLicenseTerms);
      expect(section).toHaveTextContent(notice);
      expect(section).toHaveTextContent(terms.replace(/\s+/g, " "));
      expect(notices).toContain(notice);
      expect(notices).toContain(terms);
      expect(onOpenLink).not.toHaveBeenCalled();
      fireEvent.click(within(section).getByRole("button", { name: "BSD-3-Clause" }));
      expect(onOpenLink).toHaveBeenCalledExactlyOnceWith("image-bsd-3");
    } else if (entry.id === "mindgrab") {
      const terms = String(credit.extraMetadata.licenseText);
      expect(section).toHaveTextContent(terms);
      expect(notices).toContain(terms);
    } else if (entry.id === "instanseg-fluorescence") {
      const summary = within(section).getByText("Read the publisher’s full licence and copyright notice");
      fireEvent.click(summary);
      expect(summary.closest("details")).toHaveTextContent("Copyright [Thibaut Goldsborough]");
      expect(summary.closest("details")).toHaveTextContent("END OF TERMS AND CONDITIONS");
    } else if (entry.id === "care-planaria-3d") {
      expect(section).toHaveTextContent("CC BY 4.0");
      expect(section).toHaveTextContent("gives no separate redistribution licence for the checkpoint");
      expect(entry.rights.redistribution).toContain("a rendering of its CARE restoration");
    }
  });

  it("renders the minimal scientific atlas with zero schematic SVGs, equal-structure cards, and quiet native baselines", () => {
    const onOpenLink = vi.fn();
    render(
      <div className="research-workbench">
        <ModelLibraryDialog
          onClose={vi.fn()}
          onOpenLink={onOpenLink}
          examples={makeSyntheticExamples()}
        />
      </div>,
    );

    const dialog = screen.getByRole("dialog", { name: /^Model Zoo$/i });
    expect(dialog).toBeInTheDocument();
    expect(onOpenLink).not.toHaveBeenCalled();

    // No schematic SVG or demo states exist anywhere in the DOM
    expect(document.querySelectorAll(".model-library-stage__svg")).toHaveLength(0);
    expect(document.querySelectorAll(".model-schematic__task-layer")).toHaveLength(0);
    // No nested buttons anywhere
    expect(dialog.querySelectorAll("button button")).toHaveLength(0);

    // Existing gallery models keep their titles
    expect(screen.getByRole("heading", { name: "Cellpose-SAM" })).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "μSAM for light and electron microscopy" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "StarDist 2D · Fluorescence nuclei" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "BioImage.IO 2D Nuclei Boundary ONNX" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "PUMA tissue nnU-Net (fold 4)" }),
    ).toBeInTheDocument();

    // Quiet native baselines live in a collapsed bottom <details> disclosure
    const baselinesDetails = document.querySelector<HTMLDetailsElement>(
      "details.model-library-baselines",
    )!;
    expect(baselinesDetails).not.toHaveAttribute("open");
    expect(
      within(baselinesDetails).getByText("Classical threshold & watershed"),
    ).toBeInTheDocument();
    expect(
      within(baselinesDetails).getByText("Loci Adaptive Watershed"),
    ).toBeInTheDocument();
  });

  it("shows overlay initially on paired cards with accessible Original/Overlay toggle, and omits prediction controls on input-only or unbundled cards", () => {
    render(
      <ModelLibraryDialog
        onClose={vi.fn()}
        examples={makeSyntheticExamples()}
      />,
    );

    // Paired prediction card starts on overlay thumbnail and toggles to original
    const cellposeCard = document.querySelector<HTMLElement>(
      '[data-model-id="cellpose-sam-v2"]',
    )!;
    expect(cellposeCard).toHaveAttribute("data-example-kind", "prediction");
    expect(cellposeCard).toHaveAttribute("data-preview-layer", "overlay");
    const cellposeImg = within(cellposeCard).getByRole("img");
    expect(cellposeImg).toHaveAttribute("src", syntheticThumbOverlay);
    expect(cellposeImg.getAttribute("alt")).toMatch(/prediction overlay/i);

    const toggleBtn = within(cellposeCard).getByRole("button", {
      name: /show original input/i,
    });
    expect(toggleBtn).toHaveAttribute("aria-pressed", "false");

    fireEvent.click(toggleBtn);
    expect(cellposeCard).toHaveAttribute("data-preview-layer", "original");
    expect(toggleBtn).toHaveAttribute("aria-pressed", "true");
    expect(within(cellposeCard).getByRole("img")).toHaveAttribute(
      "src",
      syntheticOriginal,
    );

    const original = within(cellposeCard).getByRole("img");
    expect(original).not.toBe(cellposeImg);
    expect(cellposeImg).not.toBeVisible();
    fireEvent.click(toggleBtn);
    expect(within(cellposeCard).getByRole("img")).toBe(cellposeImg);
    expect(original).not.toBeVisible();
    expect(cellposeCard).toHaveAttribute("data-preview-layer", "overlay");
    expect(within(cellposeCard).getByRole("img")).toHaveAttribute(
      "src",
      syntheticThumbOverlay,
    );

    fireEvent.click(toggleBtn);
    expect(within(cellposeCard).getByRole("img")).toBe(original);
    fireEvent.click(toggleBtn);

    const usamCard = document.querySelector<HTMLElement>(
      '[data-model-id="micro-sam-vit-b-lm"]',
    )!;
    expect(usamCard).toHaveAttribute("data-example-kind", "prediction");
    expect(within(usamCard).getByRole("img", { name: /one prompted nucleus/i })).toHaveAttribute(
      "src", syntheticThumbOverlay,
    );
    fireEvent.click(within(usamCard).getByRole("button", { name: /show original input/i }));
    expect(usamCard).toHaveAttribute("data-preview-layer", "original");
    expect(within(usamCard).getByRole("img")).toHaveAttribute("src", syntheticOriginal);
    fireEvent.click(within(usamCard).getByRole("button", { name: /show original input/i }));

    // Unbundled models remain discoverable without taking up specimen image space.
    const stardistCard = document.querySelector<HTMLElement>(
      '[data-model-id="stardist-2d-versatile-fluo"]',
    )!;
    expect(stardistCard).toHaveAttribute("data-example-kind", "unavailable");
    expect(within(stardistCard).queryByRole("img")).toBeNull();
    const textResults = screen.getByRole("region", { name: "Models without bundled examples" });
    expect(textResults).toContainElement(stardistCard);
    expect(stardistCard.querySelector(".model-zoo-card__media")).toBeNull();
    expect(screen.getByRole("radio", {name: /^Runs in Loci/})).toBeChecked();
    expect(
      stardistCard.querySelector(".model-zoo-card__layer-toggle"),
    ).toBeNull();

    // Decode error on card image falls back honestly without broken icon
    fireEvent.error(within(usamCard).getByRole("img"));
    fireEvent.error(within(usamCard).getByRole("img"));
    expect(
      within(usamCard).getByText(/example image could not be decoded/i),
    ).toBeInTheDocument();
    browseImports();
    const mesmerCard = document.querySelector<HTMLElement>(
      '[data-model-id="mesmer-multiplex-tissue"]',
    )!;
    expect(mesmerCard).toHaveAttribute("data-example-kind", "input-only");
    expect(mesmerCard).toHaveAttribute("data-preview-layer", "original");
    expect(within(mesmerCard).getByRole("img")).toHaveAttribute("src", syntheticOriginal);
    expect(mesmerCard.querySelector(".model-zoo-card__layer-toggle")).toBeNull();
    expect(within(mesmerCard).getByText("Specimen image only")).toBeVisible();

  });

  it.each([
    ["box prompt", "μSAM for light and electron microscopy", "Segment with a box", "microsam-segment", "micro-sam-vit-b-lm"],
    ["ovule confocal", "PlantSeg for Arabidopsis ovules", "Segment 3D plant cells", "plantseg-segment", "plantseg-ovules-ds1x"],
    ["multiplex tissue", "Mesmer for multiplex tissue", "Open plane label importer", "labels-import", "mesmer-multiplex-tissue"],
    ["Phase3D", "DynaCell iPSC nuclear virtual stain", "Open virtual stain control", "virtual-stain", "dynacell-ipsc-nucleus"],
    ["planarian low light fluorescence", "CARE for low-light 3D planaria", "Restore a 3D region", "care-planaria-restore", "care-planaria-3d"],
    ["hiding-tiger", "LIVECell for phase contrast", "Run LIVECell on this plane", "livecell-segment", "livecell-phase-contrast"],
    ["powerful-fish", "Mouse Embryo Live 3D boundaries", "Predict boundaries in this volume", "embryo-boundary", "mouse-embryo-live-3d"],
    ["time lapse marginal probability", "OrganoidTracker 2.0", "Detect nuclear positions", "organoid-positions", "organoidtracker-2"],
  ])("opens the published workflow for %s from a text-only card", (query, title, action, route, modelId) => {
    const selectRoute = vi.fn();
    const openLink = vi.fn();
    render(<ModelLibraryDialog onClose={vi.fn()} onOpenLink={openLink} onSelectWorkbenchRoute={selectRoute} examples={{}} />);
    if (MODEL_LIBRARY_ENTRIES.find(entry => entry.id === modelId)?.filterGroup === "external") browseImports();
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: query } });
    fireEvent.click(screen.getByRole("button", { name: title }));
    expect(screen.queryByRole("slider")).toBeNull();
    expect(document.querySelector(".model-zoo-detail-stage")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: action }));
    expect(selectRoute).toHaveBeenCalledExactlyOnceWith(route, modelId);
    expect(openLink).not.toHaveBeenCalled();
  });

  it("supports search, empty-state feedback, Escape-to-clear search, and keyboard navigation between runnable models and separate import profiles", () => {
    render(
      <ModelLibraryDialog
        onClose={vi.fn()}
        examples={makeSyntheticExamples()}
      />,
    );

    const search = screen.getByRole("searchbox", { name: /search model zoo/i });
    const filterGroup = screen.getByRole("radiogroup", {
      name: /filter models by execution route/i,
    });

    // Search for PUMA by architecture token
    fireEvent.change(search, { target: { value: "PlainConvUNet" } });
    expect(
      screen.getByRole("heading", { name: "PUMA tissue nnU-Net (fold 4)" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("heading", { name: "Cellpose-SAM" }),
    ).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Showing 1 runnable model.");

    // Non-matching search shows explicit empty state with reset action
    fireEvent.change(search, { target: { value: "unmatched-modality-777" } });
    expect(
      screen.getAllByText(/no models match “unmatched-modality-777”/i).length,
    ).toBeGreaterThanOrEqual(1);

    // Escape while search has focus & text clears search without closing dialog
    search.focus();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(search).toHaveValue("");
    expect(screen.getByRole("dialog", { name: /^Model Zoo$/i })).toBeInTheDocument();

    // Filter radiogroup switches via keyboard ArrowRight
    const localRadio = within(filterGroup).getByRole("radio", { name: /^Runs in Loci/i });
    const externalRadio = within(filterGroup).getByRole("radio", { name: /^Import results/i });

    expect(document.querySelector('article[data-model-id="organoidtracker-2"]')).not.toBeNull();
    localRadio.focus();
    expect(localRadio).toHaveAttribute("aria-checked", "true");
    expect(screen.getByRole("heading", { name: "Cellpose-SAM" })).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "BioImage.IO 2D Nuclei Boundary ONNX" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "PUMA tissue nnU-Net (fold 4)" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "StarDist 2D · Fluorescence nuclei" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "μSAM for light and electron microscopy" }),
    ).toBeInTheDocument();

    expect(
      screen.getByRole("heading", { name: "PlantSeg for Arabidopsis ovules" }),
    ).toBeInTheDocument();
    fireEvent.keyDown(filterGroup, { key: "ArrowRight" });
    expect(externalRadio).toHaveAttribute("aria-checked", "true");
    expect(
      screen.queryByRole("heading", { name: "μSAM for light and electron microscopy" }),
    ).not.toBeInTheDocument();

    expect(
      screen.queryByRole("heading", { name: "Cellpose-SAM" }),
    ).not.toBeInTheDocument();
  });

  it("discovers matching offline import profiles through search and restores the compact import row on Back", () => {
    render(<ModelLibraryDialog onClose={vi.fn()} />);
    const search = screen.getByRole("searchbox");
    fireEvent.change(search, {target: {value: "Mesmer"}});
    expect(screen.queryByRole("button", {name: "Mesmer for multiplex tissue"})).toBeNull();
    fireEvent.click(screen.getByRole("button", {name: /View matching import profiles/}));
    const row = screen.getByRole("button", {name: "Mesmer for multiplex tissue"});
    expect(row.closest(".model-library-import-list")).not.toBeNull();
    fireEvent.click(row);
    expect(screen.getByRole("heading", {name:"Mesmer for multiplex tissue"})).toBeVisible();
    fireEvent.keyDown(window, {key: "Escape"});
    expect(document.activeElement).toBe(screen.getByRole("button", {name: "Mesmer for multiplex tissue"}));
    expect(screen.getByRole("searchbox")).toHaveValue("Mesmer");
  });

  it("compares registered predictions on the same field without changing the run target", () => {
    const run = vi.fn();
    const paper = "stardist-2d-paper-dsb2018", versatile = "stardist-2d-versatile-fluo";
    const { container } = render(<ModelLibraryDialog initialModelId={paper} initialView="details"
      onClose={vi.fn()} onSelectWorkbenchRoute={run} />);
    const reference = screen.getByRole("combobox", { name: "Compare with another example" });
    const selected = screen.getByRole("combobox", { name: "StarDist checkpoint" });
    expect(within(reference).getAllByRole("option").map(o => o.textContent)).toEqual(["Original image", "Versatile"]);
    const layer = (kind: string) => container.querySelector<HTMLImageElement>(`figure img[data-layer="${kind}"]`)!;
    function load(kind: string, width = 640) {
      const img = layer(kind);
      setNaturalDimensions(img, width, 512);
      fireEvent.load(img);
    }
    load("original");
    load("overlay");
    fireEvent.change(reference, { target: { value: versatile } });
    expect(screen.queryByRole("slider")).toBeNull();
    load("reference");
    expect(layer("reference")).toHaveAttribute("src", BUNDLED_MODEL_ZOO_EXAMPLES[versatile]!.overlayUrl!);
    expect(layer("overlay")).toHaveAttribute("src", BUNDLED_MODEL_ZOO_EXAMPLES[paper]!.overlayUrl!);
    const slider = screen.getByRole("slider", { name: "Versatile and DSB 2018 comparison split" });
    fireEvent.change(slider, { target: { value: "32" } });
    expect(slider).toHaveAttribute("aria-valuetext", "32% Versatile, 68% DSB 2018");
    expect(selected).toHaveValue(paper);
    fireEvent.click(screen.getByRole("button", { name: "Run on this plane" }));
    expect(run).toHaveBeenCalledExactlyOnceWith("stardist2d-segment", paper);
  });

  it("fails closed on a mismatched example and restores the original when switching checkpoints", () => {
    const { container } = render(<ModelLibraryDialog initialModelId="spotiflow-hybiss" initialView="details" onClose={vi.fn()} />);
    const comparison = () => screen.getByRole("combobox", { name: "Compare with another example" });
    fireEvent.change(comparison(), { target: { value: "spotiflow-general" } });
    for (const image of container.querySelectorAll<HTMLImageElement>("figure img")) {
      setNaturalDimensions(image, image.dataset.layer === "reference" ? 224 : 220, 224);
      fireEvent.load(image);
    }
    expect(screen.getByText(/Showing General only/)).toBeVisible();
    expect(screen.queryByRole("slider")).toBeNull();
    fireEvent.change(screen.getByRole("combobox", { name: "Spotiflow checkpoint" }), { target: { value: "spotiflow-synth-complex" } });
    expect(comparison()).toHaveValue("");
    expect(container.querySelector('figure img[data-layer="reference"]')).toBeNull();
  });

  it("routes the selected 3D detector and compares only overlays on the identical MDN1 crop", () => {
    const run = vi.fn(), available = vi.fn(() => null);
    const { container } = render(<ModelLibraryDialog onClose={vi.fn()} onSelectWorkbenchRoute={run}
      getWorkbenchRouteUnavailableReason={available} />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "smFISH" } });
    fireEvent.click(screen.getByRole("button", { name: "Spotiflow · Fluorescent spots" }));
    const selector = screen.getByRole("combobox", { name: "Spotiflow checkpoint" });
    expect(selector).toHaveValue("spotiflow-smfish-3d");
    const detail = container.querySelector(".model-zoo-detail");
    expect(detail).toHaveTextContent("smfish_3d.zip");
    expect(detail).toHaveTextContent("99 and 24");
    const compare = screen.getByRole("combobox", { name: "Compare with another example" }) as HTMLSelectElement;
    expect(Array.from(compare.options, o => o.value)).toEqual(["", "spotiflow-synth-3d"]);
    fireEvent.change(compare, { target: { value: "spotiflow-synth-3d" } });
    expect(container.querySelector('figure img[data-layer="reference"]')).not.toBeNull();
    fireEvent.change(selector, { target: { value: "spotiflow-synth-3d" } });
    expect(detail).toHaveTextContent("synth_3d.zip");
    expect(available).toHaveBeenLastCalledWith("spotiflow-points", "spotiflow-synth-3d");
    fireEvent.click(screen.getByRole("button", { name: "Detect in Z stack" }));
    expect(run).toHaveBeenCalledExactlyOnceWith("spotiflow-points", "spotiflow-synth-3d");
  });

  it("opens the named checkpoint from the first match and remembers it for a family search", () => {
    render(<ModelLibraryDialog onClose={vi.fn()} />);
    function openFirst(query: string, id: string) {
      fireEvent.change(screen.getByRole("searchbox"), { target: { value: query } });
      const first = screen.getAllByRole("article")[0];
      fireEvent.click(first.querySelector(".model-zoo-card__select")!);
      expect(screen.getByRole("combobox", { name: / checkpoint$/ })).toHaveValue(id);
      fireEvent.click(screen.getByRole("button", { name: "Model Zoo" }));
    }
    openFirst("General", "spotiflow-general");
    openFirst("Spotiflow", "spotiflow-general");
    openFirst("Live cells", "spotiflow-fluo-live");
    openFirst("Ｇｅｎｅｒａｌ", "spotiflow-general");
    openFirst("micro-sam-vit-l-lm", "micro-sam-vit-l-lm");
    openFirst("μSAM for light and electron microscopy", "micro-sam-vit-l-lm");
  });

  it("finds a Spotiflow checkpoint by acquisition and keeps the action bound to the displayed detector", () => {
    const run = vi.fn();
    const { container } = render(<ModelLibraryDialog onClose={vi.fn()} onSelectWorkbenchRoute={run} />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "HybISS" } });
    fireEvent.click(screen.getByRole("button", { name: "Spotiflow · Fluorescent spots" }));
    const selector = screen.getByRole("combobox", { name: "Spotiflow checkpoint" });
    expect(selector).toHaveValue("spotiflow-hybiss");
    expect(container.querySelector(".model-zoo-detail")).toHaveTextContent("hybiss.zip");
    fireEvent.change(selector, { target: { value: "spotiflow-general" } });
    expect(container.querySelector(".model-zoo-detail")).toHaveAttribute("data-variant", "spotiflow-general");
    expect(container.querySelector(".model-zoo-detail")).toHaveTextContent("general.zip");
    fireEvent.click(screen.getByRole("button", { name: "Detect spots" }));
    expect(run).toHaveBeenCalledExactlyOnceWith("spotiflow-points", "spotiflow-general");
  });
  it("changes the µSAM example, source, artifact and native action as a unit", () => {
    const run = vi.fn(), link = vi.fn();
    const { container } = render(<ModelLibraryDialog initialModelId="micro-sam-vit-t-lm" initialView="details"
      onClose={vi.fn()} onSelectWorkbenchRoute={run} onOpenLink={link} />);
    const selector = screen.getByRole("combobox", { name: "µSAM checkpoint" });
    expect(selector).toHaveValue("micro-sam-vit-t-lm");
    for (const [letter, repo, sourceId] of [
      ["t", "faithful-chicken", "micro-sam-tiny-card"],
      ["l", "idealistic-rat", "micro-sam-large-card"],
      ["b", "diplomatic-bug", "micro-sam-bioimageio-card"],
    ] as const) {
      const id = `micro-sam-vit-${letter}-lm` as const;
      fireEvent.change(selector, { target: { value: id } });
      expect(container.querySelector(".model-zoo-detail")).toHaveAttribute("data-variant", id);
      expect(container.querySelector(".model-zoo-detail")).toHaveTextContent(`vit_${letter}.pt`);
      expect(container.querySelector(".model-zoo-detail")).toHaveTextContent(BUNDLED_MODEL_ZOO_EXAMPLES[id]!.credit.modelVersion.replaceAll(" · ", ", "));
      const figure = screen.getByRole("figure");
      for (const image of figure.querySelectorAll("img")) {
        setNaturalDimensions(image, 1360, 1020);
        fireEvent.load(image);
      }
      const divider = within(figure).getByRole("slider");
      // The DAPI prompt starts at X=414. Show the entire result on first open.
      expect(divider).toHaveValue("25");
      fireEvent.change(divider, { target: { value: "70" } });
      expect(divider).toHaveValue("70");
      fireEvent.click(screen.getByRole("button", { name: new RegExp(repo) }));
      expect(link).toHaveBeenLastCalledWith(sourceId);
      fireEvent.click(screen.getByRole("button", { name: "Segment with a box" }));
      expect(run).toHaveBeenLastCalledWith("microsam-segment", id);
    }
  });

  it("keeps EM installs, links and example comparisons on the selected organelle checkpoint", () => {
    const run = vi.fn(), link = vi.fn();
    const { container } = render(<ModelLibraryDialog onClose={vi.fn()} onSelectWorkbenchRoute={run} onOpenLink={link} />);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "electron microscopy mitochondrion" } });
    expect(screen.getByRole("img", { name: /U2-OS/ })).not.toHaveAccessibleName(/Light Microscopy Generalist/);
    expect(screen.getByRole("img", { name: /U2-OS/ })).toHaveAttribute("src",
      BUNDLED_MODEL_ZOO_EXAMPLES["micro-sam-vit-b-em-organelles"]!.thumbnailUrl);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "vit_t_em_organelles" } });
    expect(screen.getByRole("img", { name: /U2-OS/ })).toHaveAttribute("src",
      BUNDLED_MODEL_ZOO_EXAMPLES["micro-sam-vit-t-em-organelles"]!.thumbnailUrl);
    fireEvent.click(screen.getByRole("button", { name: "μSAM for light and electron microscopy" }));
    const selector = screen.getByRole("combobox", { name: "µSAM checkpoint" });
    expect(selector).toHaveValue("micro-sam-vit-t-em-organelles");
    for (const [letter, repo, sourceId] of [
      ["t", "greedy-whale", "micro-sam-em-tiny-card"],
      ["b", "noisy-ox", "micro-sam-em-base-card"],
      ["l", "humorous-crab", "micro-sam-em-large-card"],
    ] as const) {
      const id = `micro-sam-vit-${letter}-em-organelles` as const;
      fireEvent.change(selector, { target: { value: id } });
      const detail = container.querySelector(".model-zoo-detail");
      expect(detail).toHaveAttribute("data-variant", id);
      expect(detail).toHaveTextContent(`vit_${letter}_em_organelles`);
      expect(detail).toHaveTextContent("U2-OS");
      expect(detail).toHaveTextContent("MitoEM");
      expect(detail).not.toHaveTextContent(/DAPI|TIFF handoff|diplomatic-bug|vit_b_lm/);
      expect(screen.queryByRole("button", { name: /handoff in Analyze/ })).toBeNull();
      const reference = screen.getByRole("combobox", { name: "Compare with another example" });
      expect(within(reference).getAllByRole("option").map(o => o.getAttribute("value"))).toEqual([
        "", ...["t", "b", "l"].filter(key => key !== letter).map(key => `micro-sam-vit-${key}-em-organelles`),
      ]);
      expect(container.querySelector('figure img[data-layer="overlay"]')).toHaveAttribute("src", BUNDLED_MODEL_ZOO_EXAMPLES[id]!.overlayUrl!);
      fireEvent.click(screen.getByRole("button", { name: new RegExp(repo) }));
      expect(link).toHaveBeenLastCalledWith(sourceId);
      fireEvent.click(screen.getByRole("button", { name: "Segment with a box" }));
      expect(run).toHaveBeenLastCalledWith("microsam-segment", id);
    }
    fireEvent.change(selector, { target: { value: "micro-sam-vit-b-lm" } });
    expect(screen.getByRole("button", { name: /handoff in Analyze/ })).toBeInTheDocument();
    expect(container.querySelector(".model-zoo-detail")).toHaveTextContent("DAPI");
  });

  it("binds both selectable Cellpose checkpoints to their own native routes, identifiers and official source links", () => {
    const run = vi.fn(), link = vi.fn();
    render(<ModelLibraryDialog initialModelId="cellpose-sam" onClose={vi.fn()} onSelectWorkbenchRoute={run} onOpenLink={link} />);
    fireEvent.click(screen.getByRole("button", {name:"Cellpose-SAM"}));
    const selector = screen.getByRole("combobox", {name:"Cellpose checkpoint"});
    expect(selector).toHaveValue("cellpose-sam");
    expect(screen.getByRole("heading", {name:"Cellpose-SAM original"})).toBeVisible();
    fireEvent.click(screen.getByRole("button", {name:"Open original Cellpose-SAM in Analyze"}));
    expect(run).toHaveBeenLastCalledWith("segment-cellpose-original", "cellpose-sam-v2");
    fireEvent.click(screen.getByRole("button", {name:/Original cpsam file card/}));
    expect(link).toHaveBeenLastCalledWith("cellpose-sam-v1-checkpoint");
    fireEvent.change(selector, {target:{value:"cellpose-sam-v2"}});
    fireEvent.click(screen.getByRole("button", {name:"Open Cellpose-SAM v2 in Analyze"}));
    expect(run).toHaveBeenLastCalledWith("segment-cellpose-v2", "cellpose-sam-v2");
    expect(screen.getByRole("heading", {name:"Cellpose-SAM v2"})).toBeVisible();
  });

  it("keeps the original pixels aligned while switching between checkpoint-specific predictions", () => {
    const examples = makeSyntheticExamples();
    const v2 = examples["cellpose-sam-v2"];
    if (v2?.kind !== "prediction") throw new Error("The test requires a v2 prediction.");
    const original = { ...v2, modelId: "cellpose-sam", overlayUrl: syntheticThumbOverlay,
      credit: { ...v2.credit, modelId: "cellpose-sam" } } as const;
    render(<ModelLibraryDialog onClose={vi.fn()} examples={{...examples, "cellpose-sam": original}} />);
    fireEvent.click(screen.getByRole("button", { name: "Cellpose-SAM" }));
    const checkpoint = screen.getByRole("combobox", { name: "Cellpose checkpoint" });
    for (const [id, result] of [["cellpose-sam-v2", v2.overlayUrl], ["cellpose-sam", original.overlayUrl]]) {
      fireEvent.change(checkpoint, { target: { value: id } });
      const figure = screen.getByRole("figure");
      const images = Array.from(figure.querySelectorAll("img"));
      expect(images.map(image => image.getAttribute("src"))).toEqual([syntheticOriginal, result]);
      for (const image of images) {
        setNaturalDimensions(image, 924, 624);
        fireEvent.load(image);
      }
      expect(within(figure).getByRole("slider")).toHaveValue("50");
    }
  });

  it("combines task, execution, and modality filters and resets them together", () => {
    render(<ModelLibraryDialog onClose={vi.fn()} />);
    const task = screen.getByRole("combobox", { name: "Filter models by task" });
    const search = screen.getByRole("searchbox");
    const execution = screen.getByRole("radiogroup", { name: /execution route/i });
    fireEvent.change(task, { target: { value: "restore" } });
    fireEvent.change(search, { target: { value: "confocal fluorescence" } });

    expect(screen.getByRole("button", { name: "CARE for low-light 3D planaria" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "OrganoidTracker 2.0" })).toBeNull();
    expect(screen.getByRole("button", { name: "Noise2Void for actin" })).toBeVisible();
    expect(screen.getByRole("button", { name: "NAFNet for nuclei" })).toBeVisible();
    expect(screen.getByRole("button", { name: "NAFNet for Poisson–Gaussian noise" })).toBeVisible();
    expect(screen.getByRole("button", { name: "scSplit Golgi and SOX2" })).toBeVisible();
    expect(within(execution).getByRole("radio", { name: "Runs in Loci (5)" })).toBeInTheDocument();
    fireEvent.click(within(execution).getByRole("radio", { name: "Import results (0)" }));
    expect(screen.getByRole("status")).toHaveTextContent(/no models match/i);

    fireEvent.click(screen.getByRole("button", { name: "Reset search & filter" }));
    expect(task).toHaveValue("all");
    expect(search).toHaveValue("");
    expect(within(execution).getByRole("radio", { name: /^Runs in Loci/ })).toBeChecked();
    fireEvent.change(task, { target: { value: "track" } });
    expect(screen.getByRole("button", { name: "OrganoidTracker 2.0" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "CARE for low-light 3D planaria" })).toBeNull();
  });

  it("leaves the restored image picker available when tracking needs a time series", () => {
    const selectRoute = vi.fn();
    render(
      <ModelLibraryDialog
        onClose={vi.fn()}
        onSelectWorkbenchRoute={selectRoute}
        workbenchRouteUnavailableReason="Open an image first."
        getWorkbenchRouteUnavailableReason={(route) =>
          route === "open-restored-volume" ? null : "Open a calibrated 3D time series first."
        }
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "OrganoidTracker 2.0" }));
    expect(screen.getByRole("button", { name: "Detect nuclear positions" })).toBeDisabled();
    openWorkflowDetails();
    const track = screen.getByRole("button", { name: "Open Track over time" });
    expect(track).toBeDisabled();
    expect(track).toHaveAccessibleDescription("Open a calibrated 3D time series first.");
    fireEvent.click(track);
    expect(selectRoute).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Model Zoo" }));
    browseLocal();
    fireEvent.click(screen.getByRole("button", { name: "CARE for low-light 3D planaria" }));
    openWorkflowDetails();
    const restore = screen.getByRole("button", { name: "Open restored volume…" });
    expect(restore).toBeEnabled();
    fireEvent.click(restore);
    expect(selectRoute).toHaveBeenCalledExactlyOnceWith("open-restored-volume", "care-planaria-3d");
  });

  it("opens contextual detail without nested dialogs, provides aligned keyboard-accessible comparison for pairs, and enforces fixed-ID links & plain credit addresses", () => {
    const onClose = vi.fn();
    const onOpenLink = vi.fn();
    const onSelectWorkbenchRoute = vi.fn();

    render(
      <ModelLibraryDialog
        onClose={onClose}
        onOpenLink={onOpenLink}
        onSelectWorkbenchRoute={onSelectWorkbenchRoute}
        examples={makeSyntheticExamples()}
      />,
    );

    // Select PUMA from the gallery
    const pumaSelectBtn = screen.getByRole("button", {
      name: "PUMA tissue nnU-Net (fold 4)",
    });
    fireEvent.click(pumaSelectBtn);

    // Still a single modal dialog (no nested dialogs)
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(
      screen.getByRole("heading", { name: "PUMA tissue nnU-Net (fold 4)" }),
    ).toBeInTheDocument();

    expect(screen.getByText("2D H&E melanoma histopathology (uint8 RGB, ≤1024 px)")).toBeVisible();
    expect(screen.getByText("Epidermis regions and the original six-class tissue prediction on the H&E image.")).toBeVisible();
    const modelDisclosure = screen.getByText("Model, runtime & limitations").closest("details")!;
    expect(modelDisclosure).not.toHaveAttribute("open");
    const technical = within(modelDisclosure);
    const fullInput = technical.getByText(/complete native level-0 uint8 RGB or RGBA plane/i);
    const tissueClass = technical.getByText("Epidermis (class 4) within a six-class map, including background");
    expect(fullInput).not.toBeVisible();
    expect(tissueClass).not.toBeVisible();
    fireEvent.click(within(modelDisclosure).getByText("Model, runtime & limitations"));
    expect(fullInput).toBeVisible();
    expect(tissueClass).toBeVisible();
    const detailSummary = document.querySelector<HTMLElement>(".model-zoo-detail__summary")!;
    expect(detailSummary).toHaveTextContent(/Six-class PlainConvUNet/i);
    expect(detailSummary).toHaveTextContent(/paper's ensemble differs/i);

    // Aligned pixel-space comparison: original & overlay decode to identical 1024x1024 geometry
    const originalImg = document.querySelector<HTMLImageElement>(
      'img[data-layer="original"]',
    )!;
    const overlayImg = document.querySelector<HTMLImageElement>(
      'img[data-layer="overlay"]',
    )!;
    setNaturalDimensions(originalImg, 1024, 1024);
    setNaturalDimensions(overlayImg, 1024, 1024);
    fireEvent.load(originalImg);
    expect(screen.queryByRole("slider")).toBeNull();
    expect(overlayImg).toHaveAttribute("aria-hidden", "true");
    expect(overlayImg.style.opacity).toBe("0");
    fireEvent.load(overlayImg);

    const stage = document.querySelector<HTMLElement>(".model-zoo-detail-stage")!;
    expect(stage).toHaveAttribute("data-aligned-geometry", "1024x1024");
    expect(screen.getByText("1024 × 1024 px")).toBeInTheDocument();

    // Native range slider adjusts overlay clip-path cleanly
    const slider = screen.getByRole("slider", {
      name: /original and overlay comparison split/i,
    });
    expect(slider).toHaveValue("50");
    fireEvent.change(slider, { target: { value: "72" } });
    expect(slider).toHaveValue("72");
    expect(overlayImg.style.clipPath).toBe("inset(0 0 0 72%)");

    // Mode radiogroup switches to Original and back to Overlay
    const modeGroup = screen.getByRole("radiogroup", {
      name: /example view mode/i,
    });
    fireEvent.click(within(modeGroup).getByRole("radio", { name: "Original" }));
    expect(stage).toHaveAttribute("data-view-mode", "original");
    expect(overlayImg.style.opacity).toBe("0");

    fireEvent.click(within(modeGroup).getByRole("radio", { name: "Overlay" }));
    expect(stage).toHaveAttribute("data-view-mode", "overlay");
    expect(overlayImg.style.clipPath).toBe("inset(0 0 0 0)");

    // Rights and secondary official sources start collapsed.
    const provenance = document.querySelector<HTMLDetailsElement>(
      "details.model-zoo-provenance",
    )!;
    expect(provenance).not.toHaveAttribute("open");
    fireEvent.click(within(provenance).getByText("Rights, reference & provenance"));
    fireEvent.click(
      within(provenance).getByRole("button", { name: /PUMA baseline code \(21178205\)/i }),
    );
    expect(onOpenLink).toHaveBeenCalledExactlyOnceWith("puma-baseline-repo");

    // Registered publicationUrl in credit.json opens via fixed link ID "puma-paper"
    fireEvent.click(
      within(provenance).getByRole("button", {
        name: "https://doi.org/10.1093/gigascience/giaf011",
      }),
    );
    expect(onOpenLink).toHaveBeenLastCalledWith("puma-paper");

    // Unregistered sourceUrl in credit.json renders as plain non-clickable address text
    const plainAddress = within(provenance).getByText(
      "https://zenodo.org/records/15050523",
    );
    expect(plainAddress.tagName).toBe("CODE");
    expect(plainAddress.closest("button, a")).toBeNull();

    // Launch action routes cleanly
    fireEvent.click(
      screen.getByRole("button", {
        name: /^open epidermis model$/i,
      }),
    );
    expect(onSelectWorkbenchRoute).toHaveBeenCalledExactlyOnceWith(
      "tissue-epidermis",
      "puma-tissue-cpu",
    );

    // Escape closes detail view (NOT the whole dialog) and returns focus to PUMA card button
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(
      screen.getByRole("dialog", { name: /^Model Zoo$/i }),
    ).toHaveAttribute("data-view", "grid");
    expect(document.activeElement).toBe(
      screen.getByRole("button", { name: "PUMA tissue nnU-Net (fold 4)" }),
    );

    fireEvent.click(screen.getByRole("button", { name: "μSAM for light and electron microscopy" }));
    const usamStage = document.querySelector<HTMLElement>(".model-zoo-detail-stage")!;
    for (const layer of ["original", "overlay"]) {
      const img = usamStage.querySelector<HTMLImageElement>(`img[data-layer="${layer}"]`)!;
      setNaturalDimensions(img, 1360, 1020);
      fireEvent.load(img);
    }
    expect(usamStage).toHaveAttribute("data-aligned-geometry", "1360x1020");
    expect(screen.getByRole("slider")).toBeInTheDocument();
    expect(screen.getByRole("radiogroup", { name: /example view mode/i })).toBeInTheDocument();
    fireEvent.keyDown(window, { key: "Escape" });

    browseImports();
    fireEvent.click(screen.getByRole("button", { name: "Mesmer for multiplex tissue" }));
    expect(screen.queryByRole("slider")).toBeNull();
    expect(screen.queryByRole("radiogroup", { name: /example view mode/i })).toBeNull();
    expect(screen.getByText("Specimen example")).toBeInTheDocument();
  });

  it("fails closed when a prediction pair reports mismatched natural dimensions and respects reduced motion", () => {
    document.documentElement.dataset.motion = "reduced";
    render(
      <ModelLibraryDialog
        onClose={vi.fn()}
        examples={makeSyntheticExamples()}
      />,
    );

    const dialog = screen.getByRole("dialog", { name: /^Model Zoo$/i });
    expect(dialog).toHaveAttribute("data-reduced-motion", "true");

    fireEvent.click(screen.getByRole("button", { name: "Cellpose-SAM" }));
    const originalImg = document.querySelector<HTMLImageElement>(
      'img[data-layer="original"]',
    )!;
    const overlayImg = document.querySelector<HTMLImageElement>(
      'img[data-layer="overlay"]',
    )!;
    setNaturalDimensions(originalImg, 512, 512);
    setNaturalDimensions(overlayImg, 640, 480);
    fireEvent.load(originalImg);
    fireEvent.load(overlayImg);

    expect(
      screen.getByText(/dimensions do not match/i),
    ).toBeInTheDocument();
    expect(screen.queryByRole("slider")).toBeNull();
    expect(document.querySelector('img[data-layer="overlay"]')).toBeNull();
  });

  it("exposes destination-specific repository links for Cellpose and StarDist and disabled route reason when no image is open", () => {
    const onOpenLink = vi.fn();
    render(
      <ModelLibraryDialog
        onClose={vi.fn()}
        onOpenLink={onOpenLink}
        onSelectWorkbenchRoute={vi.fn()}
        workbenchRouteUnavailableReason="Open an image first to configure this tool in the inspector."
        examples={makeSyntheticExamples()}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "Cellpose-SAM" }));
    fireEvent.click(screen.getByText("Rights, reference & provenance"));
    fireEvent.click(
      screen.getByRole("button", { name: /MouseLand\/cellpose repository/i }),
    );
    expect(onOpenLink).toHaveBeenCalledWith("cellpose-github-repo");

    const disabledLaunch = screen.getByRole("button", {
      name: /open cellpose-sam v2 in analyze/i,
    });
    expect(disabledLaunch).toBeDisabled();
    expect(
      screen.getByText(
        "Open an image first to configure this tool in the inspector.",
      ),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Model Zoo" }));
    fireEvent.click(
      screen.getByRole("button", {
        name: "StarDist 2D · Fluorescence nuclei",
      }),
    );
    fireEvent.click(screen.getByText("Rights, reference & provenance"));
    fireEvent.click(
      screen.getByRole("button", { name: /stardist\/stardist repository/i }),
    );
    expect(onOpenLink).toHaveBeenLastCalledWith("stardist-github-repo");
    fireEvent.click(
      screen.getByRole("button", { name: /stardist-models v0\.1 release notes/i }),
    );
    expect(onOpenLink).toHaveBeenLastCalledWith("stardist-v01-release");
  });

  it("closes on Escape from the grid and restores focus to the launching control", () => {
    const launcher = document.createElement("button");
    launcher.textContent = "Launch Model Zoo";
    document.body.appendChild(launcher);
    launcher.focus();
    expect(document.activeElement).toBe(launcher);

    const onClose = vi.fn();
    const { unmount } = render(
      <ModelLibraryDialog onClose={onClose} examples={makeSyntheticExamples()} />,
    );
    expect(document.activeElement).not.toBe(launcher);

    fireEvent.keyDown(window, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);

    unmount();
    expect(document.activeElement).toBe(launcher);
    launcher.remove();
  });
});

describe("ResearchWorkbench Model Zoo integration on a loaded study", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "ResizeObserver",
      class {
        observe() {}
        disconnect() {}
      },
    );
    window.HTMLElement.prototype.scrollIntoView = vi.fn();
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
      setTransform: vi.fn(),
      fillRect: vi.fn(),
      clearRect: vi.fn(),
      scale: vi.fn(),
      drawImage: vi.fn(),
      beginPath: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      closePath: vi.fn(),
      arc: vi.fn(),
      stroke: vi.fn(),
      fillText: vi.fn(),
      setLineDash: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      ellipse: vi.fn(),
      fill: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("runs MindGrab from Model Zoo on the chosen registered medical source", async () => {
    const snapshot = makeLoadedSnapshot();
    snapshot.project.project_id = "c".repeat(32);
    snapshot.sources = [{ id: sourceId, sha256: hash, name: "Structural MRI.nii", source_kind: "medical",
      metadata: { format: "nifti", shape: [10, 12, 16], geometry: { axes: "ZYX", unit: "mm", frame: "LPS",
        affine: [[1,0,0,0],[0,1,0,0],[0,0,1,0],[0,0,0,1]] } } }];
    const api = makeWorkbenchApi(undefined, snapshot);
    api.mindGrabSupported = true;
    api.extractBrain = vi.fn(async () => ({ source_id: sourceId, source_sha256: hash, mask_sha256: hash,
      stripped_sha256: hash, voxel_count: 1920, brain_voxels: 500, volume_mm3: 500,
      shape_zyx: [10, 12, 16] as [number, number, number], model: "MindGrab" as const, version: "1.1.3" as const }));
    render(<ResearchWorkbench api={api} onBack={vi.fn()} />);
    await screen.findByRole("button", { name: /Structural MRI.nii/ });
    const fileMenu = document.querySelector<HTMLElement>("details.workbench-file-menu")!;
    fireEvent.click(fileMenu.querySelector("summary")!);
    fireEvent.click(within(fileMenu).getByRole("button", { name: "Model Zoo…" }));
    const dialog = await screen.findByRole("dialog", { name: "Model Zoo" });
    fireEvent.click(within(dialog).getByRole("button", { name: "MindGrab" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Open brain extraction" }));
    const panel = await screen.findByTestId("mindgrab-panel");
    fireEvent.click(within(panel).getByRole("button", { name: /choose runtime/i }));
    expect(await screen.findByTestId("mindgrab-receipt")).toHaveTextContent("500 voxels");
    expect(api.extractBrain).toHaveBeenCalledExactlyOnceWith({ project_id: snapshot.project.project_id,
      source_id: sourceId, source_sha256: hash, confirmed_structural_head_mri: true });
    expect(api.addSources).not.toHaveBeenCalled();
  });

  it("opens the Model Zoo from Analyze and restores focus to the card and launcher on Escape", async () => {
    const openModelLibraryLink = vi.fn(async () => undefined);
    const api = makeWorkbenchApi(openModelLibraryLink);
    render(<ResearchWorkbench api={api} onBack={vi.fn()} />);

    await screen.findByRole("button", { name: /Fluorescence Nuclei\.tif/i });

    // Switch to Analyze group (Segment & measure)
    fireEvent.click(screen.getByRole("button", { name: "Analyze" }));
    const analyzeLauncher = await screen.findByRole("button", {
      name: "Browse Model Zoo…",
    });
    analyzeLauncher.focus();
    expect(document.activeElement).toBe(analyzeLauncher);

    // Click Browse Model Zoo… in Analyze -> Segment & measure
    fireEvent.click(analyzeLauncher);
    const dialog = await screen.findByRole("dialog", { name: /^Model Zoo$/i });
    expect(dialog).toBeInTheDocument();
    expect(openModelLibraryLink).not.toHaveBeenCalled();

    // Selecting the model stays local. Clicking its official artifact opens the registered link.
    fireEvent.click(within(dialog).getByRole("button", { name: "StarDist 2D · Fluorescence nuclei" }));
    expect(openModelLibraryLink).not.toHaveBeenCalled();
    const stardist = MODEL_LIBRARY_ENTRIES.find((entry) => entry.id === "stardist-2d-versatile-fluo")!;
    fireEvent.click(within(dialog).getByRole("button", { name: stardist.primaryLink.label }));

    expect(openModelLibraryLink).toHaveBeenCalledExactlyOnceWith(
      "stardist-2d-versatile-fluo-zip",
    );

    // First Escape returns to the model card. The second restores the Analyze launcher.
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.activeElement).toBe(within(dialog).getByRole("button", { name: "StarDist 2D · Fluorescence nuclei" }));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(
      screen.queryByRole("dialog", { name: /^Model Zoo$/i }),
    ).not.toBeInTheDocument();
    expect(document.activeElement).toBe(analyzeLauncher);

  });

  it("opens the alternate μSAM handoff from Analyze and the native ONNX workflow from File", async () => {
    const api = makeWorkbenchApi(vi.fn(async () => undefined));
    render(<ResearchWorkbench api={api} onBack={vi.fn()} />);
    await screen.findByRole("button", { name: /Fluorescence Nuclei\.tif/i });
    fireEvent.click(screen.getByRole("button", { name: "Analyze" }));
    fireEvent.click(await screen.findByRole("button", { name: "Browse Model Zoo…" }));
    const reopenedDialog = await screen.findByRole("dialog", {
      name: /^Model Zoo$/i,
    });
    fireEvent.click(
      within(reopenedDialog).getByRole("button", {
        name: "μSAM for light and electron microscopy",
      }),
    );
    openWorkflowDetails();
    fireEvent.click(
      within(reopenedDialog).getByRole("button", {
        name: /open μsam handoff in analyze/i,
      }),
    );
    expect(
      screen.queryByRole("dialog", { name: /^Model Zoo$/i }),
    ).not.toBeInTheDocument();
    const importLabelsDetails = screen
      .getByText("Import existing labels", { selector: "summary" })
      .closest("details");
    expect(importLabelsDetails).toHaveAttribute("open");
    expect(screen.getByText("μSAM (standalone)", { selector: "summary" }).closest("details")).toHaveAttribute("open");
    expect(screen.getByRole("button", { name: "Export native TIFF for μSAM" })).toBeVisible();

    // Also open from the header File menu and route to Use a model
    const fileMenuSummary = document.querySelector<HTMLElement>(
      "details.workbench-file-menu > summary",
    )!;
    fireEvent.click(fileMenuSummary);
    const fileMenuButton = within(
      document.querySelector<HTMLElement>("details.workbench-file-menu")!,
    ).getByRole("button", { name: "Model Zoo…" });
    fireEvent.click(fileMenuButton);

    const fileDialog = await screen.findByRole("dialog", {
      name: /^Model Zoo$/i,
    });
    fireEvent.click(
      within(fileDialog).getByRole("button", {
        name: "BioImage.IO 2D Nuclei Boundary ONNX",
      }),
    );
    fireEvent.click(
      within(fileDialog).getByRole("button", {
        name: /open use a model in analyze/i,
      }),
    );
    expect(
      screen.queryByRole("dialog", { name: /^Model Zoo$/i }),
    ).not.toBeInTheDocument();
    expect(
      await screen.findByRole("heading", {
        name: /no model packages in this study|use a model/i,
      }),
    ).toBeInTheDocument();
  });
});
