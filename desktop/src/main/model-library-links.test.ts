// @vitest-environment node

import { describe, expect, it, vi } from "vitest";
import {
  MODEL_LIBRARY_OFFICIAL_LINKS,
  openModelLibraryLink,
  requireModelLibraryLinkId,
  resolveModelLibraryLinkUrl,
  type ModelLibraryLinkId,
} from "./model-library-links";

describe("main-process fixed-ID model library link dispatcher", () => {
  it("opens each registered fixed-ID link with its exact pinned HTTPS URL", async () => {
    const keys = Object.keys(MODEL_LIBRARY_OFFICIAL_LINKS) as ModelLibraryLinkId[];
    expect(keys).toHaveLength(235);
    expect(MODEL_LIBRARY_OFFICIAL_LINKS).toMatchObject({
      "specialist-deepprofiler-cell-painting-v1": "https://zenodo.org/records/7114558",
      "cell-painting-paper": "https://doi.org/10.1038/s41467-024-45999-1",
      "jump-pilot-gallery": "https://doi.org/10.1038/s41592-024-02399-z",
      "jump-pilot-study": "https://doi.org/10.1038/s41592-024-02241-6",
      "specialist-nimbus-v1": "https://huggingface.co/JLrumberger/Nimbus-Inference/tree/3affc9e774d68408701e44ed6136b1e13503c639",
      "nimbus-paper": "https://doi.org/10.1038/s41592-025-02826-9",
      "cellbindb-fields": "https://doi.org/10.5281/zenodo.15370205",
      "cellbindb-paper": "https://doi.org/10.1093/gigascience/giaf069",
      "morphographx-paper": "https://doi.org/10.7554/eLife.72601",
      "dncnn-paper": "https://doi.org/10.1109/TIP.2017.2662206",
      "vnc-model": "https://doi.org/10.5281/zenodo.6406804",
      "platynereis-paper": "https://doi.org/10.1016/j.cell.2021.07.017",
      "axon-bf-paper": "https://doi.org/10.1038/s41598-022-10066-6",
      "specialist-axon-bf-rat": "https://github.com/axondeepseg/default-BF-model/blob/71e238da22bab07a8480827aca7a6cde2c9ad133/model_seg_rat_axon-myelin_bf/model_seg_rat_axon-myelin_bf.json",
      "scsplit-paper": "https://doi.org/10.52202/085713-2160",
      "specialist-scsplit-htlif24": "https://bioimage.io/#/artifacts/amiable-otter/v0",
      "specialist-scsplit-htt24": "https://bioimage.io/#/artifacts/faithful-swan/v0",
      "cochleanet-paper": "https://doi.org/10.1016/j.ymthe.2026.10.025",
      "specialist-cochlea-ribbon": "https://bioimage.io/#/artifacts/loyal-ant/v0",
      "nafnet-paper": "https://doi.org/10.1109/ISBI61048.2026.11515733",
      "phase-pancreatic-model": "https://doi.org/10.5281/zenodo.8186255",
      "enteric-paper": "https://doi.org/10.1242/jcs.261950",
      "subcell-paper": "https://doi.org/10.64898/2026.11.10.765799",
      "scratch-model": "https://doi.org/10.5281/zenodo.23453791",
      "trailmap-paper": "https://doi.org/10.1073/pnas.1918465117",
      "trailmap-volume": "https://doi.org/10.25584/2308772",
    });
    expect(new Set(Object.values(MODEL_LIBRARY_OFFICIAL_LINKS)).size).toBe(keys.length);
    expect(MODEL_LIBRARY_OFFICIAL_LINKS["stardist-2d-paper-dsb2018-zip"]).toBe(
      "https://github.com/stardist/stardist-models/releases/download/v0.1/python_2D_paper_dsb2018.zip",
    );
    expect(MODEL_LIBRARY_OFFICIAL_LINKS).toMatchObject({
      "micro-sam-tiny-card": "https://bioimage.io/#/artifacts/faithful-chicken/v3",
      "micro-sam-large-card": "https://bioimage.io/#/artifacts/idealistic-rat/v3",
      "micro-sam-em-tiny-card": "https://bioimage.io/#/artifacts/greedy-whale/v3",
      "micro-sam-em-base-card": "https://bioimage.io/#/artifacts/noisy-ox/v3",
      "micro-sam-em-large-card": "https://bioimage.io/#/artifacts/humorous-crab/v3",
      "micro-sam-em-example": "https://doi.org/10.5281/zenodo.10043461",
      "micro-sam-em-training": "https://github.com/computational-cell-analytics/micro-sam/blob/d201e917384daeb70790886eea0a121a6a9c5b25/doc/datasets/em_organelles_v2.md",
      "micro-sam-v202-registry": "https://github.com/computational-cell-analytics/micro-sam/blob/d201e917384daeb70790886eea0a121a6a9c5b25/micro_sam/v1/util.py",
    });
    expect(MODEL_LIBRARY_OFFICIAL_LINKS).toMatchObject({
      "livecell-release": "https://zenodo.org/records/6647688",
      "livecell-data-paper": "https://doi.org/10.1038/s41592-021-01249-6",
      "evican-data": "https://doi.org/10.17617/3.AJBV1S",
      "evican-paper": "https://doi.org/10.1093/bioinformatics/btaa225",
      "embryo-live-release": "https://zenodo.org/records/7774490",
      "embryo-record-doi": "https://doi.org/10.5281/zenodo.7774490",
      "embryo-live-paper": "https://doi.org/10.15252/embj.2022113280",
      "image-mit-terms": "https://opensource.org/license/mit/",
    });
    expect(MODEL_LIBRARY_OFFICIAL_LINKS["spotiflow-release"]).toBe("https://github.com/weigertlab/spotiflow-models/releases/tag/0.6.0");
    expect(MODEL_LIBRARY_OFFICIAL_LINKS["spotiflow-data"]).toBe("https://doi.org/10.5281/zenodo.14914082");
    expect(MODEL_LIBRARY_OFFICIAL_LINKS["instanseg-release"]).toBe("https://github.com/instanseg/instanseg/releases/tag/instanseg_models_v0.1.1");
    expect(MODEL_LIBRARY_OFFICIAL_LINKS["tapenade-record"]).toBe("https://doi.org/10.5281/zenodo.14748083");
    expect(MODEL_LIBRARY_OFFICIAL_LINKS["n2v2-record"]).toBe("https://doi.org/10.5281/zenodo.7386107");
    expect(MODEL_LIBRARY_OFFICIAL_LINKS["mindgrab-release"]).toBe("https://github.com/neuroneural/brainchop-core/releases/tag/v1.1.3");
    expect(MODEL_LIBRARY_OFFICIAL_LINKS["mindgrab-paper"]).toBe("https://doi.org/10.1016/j.neuroimage.2026.122074");
    expect(MODEL_LIBRARY_OFFICIAL_LINKS["care-planaria-scenario"]).toBe(
      "https://csbdeep.bioimagecomputing.com/scenarios/denoisingplanaria/",
    );
    expect(MODEL_LIBRARY_OFFICIAL_LINKS["organoidtracker-organoid-weights"]).toBe(
      "https://doi.org/10.5281/zenodo.18479952",
    );
    expect(MODEL_LIBRARY_OFFICIAL_LINKS["cellpose-github-repo"]).toBe(
      "https://github.com/MouseLand/cellpose",
    );
    expect(MODEL_LIBRARY_OFFICIAL_LINKS["stardist-github-repo"]).toBe(
      "https://github.com/stardist/stardist",
    );
    expect(MODEL_LIBRARY_OFFICIAL_LINKS["puma-baseline-repo"]).toBe(
      "https://github.com/tueimage/PUMA-challenge-baseline-track1/tree/211782054387f0d28e170ed565cdfb6e8b53d1a7",
    );
    expect(MODEL_LIBRARY_OFFICIAL_LINKS["micro-sam-bioimageio-card"]).toBe(
      "https://bioimage.io/#/artifacts/diplomatic-bug/v3",
    );
    expect(MODEL_LIBRARY_OFFICIAL_LINKS["micro-sam-upstream-registry"]).toBe(
      "https://github.com/computational-cell-analytics/micro-sam/blob/d45ab70ece93a9eb3ca1e237b9067767b0a18263/micro_sam/v1/util.py",
    );
    expect(Object.values(MODEL_LIBRARY_OFFICIAL_LINKS)).not.toContain(
      "https://doi.org/10.5281/zenodo.10524791",
    );

    for (const key of keys) {
      const openExternal = vi.fn(async () => undefined);
      const resolved = await openModelLibraryLink(key, openExternal);
      expect(resolved).toBe(MODEL_LIBRARY_OFFICIAL_LINKS[key]);
      expect(openExternal).toHaveBeenCalledExactlyOnceWith(MODEL_LIBRARY_OFFICIAL_LINKS[key]);
    }
  });

  it("rejects raw URLs, prototype properties, and unallowlisted identifiers before calling openExternal", async () => {
    const openExternal = vi.fn(async () => undefined);
    const rejectedInputs: unknown[] = [
      "",
      "   ",
      null,
      undefined,
      42,
      {},
      ["cellpose-sam-v2-checkpoint"],
      "__proto__",
      "constructor",
      "toString",
      "valueOf",
      "micro-sam-weights-zenodo",
      "https://doi.org/10.5281/zenodo.10524791",
      "cellpose-sam-v2-checkpoint?extra=1",
      "../cellpose-sam-v2-checkpoint",
      // Even an allowlisted destination passed as a raw URL must be rejected:
      MODEL_LIBRARY_OFFICIAL_LINKS["cellpose-sam-v2-checkpoint"],
      "https://bioimage.io/#/models",
      "https://evil.example/cpsam_v2",
      "javascript:alert(1)",
      "file:///etc/passwd",
    ];

    for (const candidate of rejectedInputs) {
      expect(() => requireModelLibraryLinkId(candidate)).toThrow(
        "Choose a registered official model-library source.",
      );
      expect(() => resolveModelLibraryLinkUrl(candidate)).toThrow(
        "Choose a registered official model-library source.",
      );
      await expect(openModelLibraryLink(candidate, openExternal)).rejects.toThrow(
        "Choose a registered official model-library source.",
      );
    }
    expect(openExternal).not.toHaveBeenCalled();
  });
});
