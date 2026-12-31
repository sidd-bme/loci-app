// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ResearchDesktopApi, ResearchResult } from "../shared/research-contracts";
import { specialist } from "../shared/specialists";
import type { ZooTransfer } from "./model-zoo/ZooSetup";
import { TrackastraComparison, trackDifferences } from "./TrackastraComparison";

afterEach(cleanup);

const id = "trackastra-general-2d";
const m = specialist(id);
const results = [1,2,3].map((n) => ({ id: String(n).repeat(32), revision_hash: String(n).repeat(64),
  source_id: "4".repeat(32), source_sha256: "5".repeat(64), selection: { t: n + 224 } })) as ResearchResult[];
const [a,b,graph] = results;
const page = {
  schema: "loci.trackastra-comparison/v1", result_id: graph.id, revision_hash: graph.revision_hash,
  source_id: graph.source_id, source_sha256: graph.source_sha256, model: { id, archive_sha256: m.sha256 },
  preview_sha256: "6".repeat(64), frames: [a,b].map(r => ({ ...r, result_id: r.id })),
  summary: { frames: 2, objects: 2, disagreements: 1, same_link: 0, both_unlinked: 0 },
  rows: [{ ordinal: 0, from_t: 225, to_t: 226, source_frame_id: a.id, target_frame_id: b.id,
    source_label: "4000004024", loci_target: "4000004942", model_target: "4000001012" }],
  limit: 25, offset: 0, total: 1, next_offset: null,
};

it("compares exact sparse labels and opens the matching saved observation", async () => {
  const execute = vi.fn().mockResolvedValue(page);
  const onOpen = vi.fn().mockResolvedValue(undefined);
  const api = { execute, specialistStatus: async () => ({ model_id: id, sha256: m.sha256,
    size_bytes: m.size_bytes, platform_supported: true, runtime_ready: true, model_ready: true, ready: true }) };
  render(<TrackastraComparison api={api as unknown as ResearchDesktopApi} result={graph} results={results}
    transfer={{ busy: false } as ZooTransfer} focused busy={false} onBusy={vi.fn()} onOpen={onOpen}/>);
  fireEvent.click(await screen.findByRole("button", { name: "Compare links" }));
  expect(await screen.findByText(/Object 4000004024/)).toHaveTextContent("Trackastra 4000001012");
  fireEvent.click(screen.getByRole("button", { name: "Frame 227" }));
  expect(onOpen).toHaveBeenCalledWith(b);
  expect(execute).toHaveBeenCalledExactlyOnceWith("trackastra_compare", {
    result_id: graph.id, revision_hash: graph.revision_hash, offset: 0, limit: 25,
  });
});

it("rejects changed masks, wrong pages and mixed predictions", () => {
  for (const p of [{ ...page, revision_hash: a.revision_hash }, { ...page, next_offset: 1 },
    { ...page, rows: [{ ...page.rows[0], model_target: "4294967296" }] },
    { ...page, rows: [{ ...page.rows[0], model_target: page.rows[0].loci_target }] }])
    expect(() => trackDifferences(p, graph, results, 0)).toThrow();
  expect(() => trackDifferences(page, graph, [a, graph], 0)).toThrow();
  expect(() => trackDifferences(page, graph, results, 0, "a".repeat(64))).toThrow();
});
