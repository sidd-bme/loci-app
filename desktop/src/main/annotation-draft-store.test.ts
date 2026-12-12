import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { AnnotationDraftStore } from "./annotation-draft-store";
import {
  ANNOTATION_DRAFT_RETENTION_DAYS, DEFAULT_ANNOTATION_DRAFT_FIELDS, MAX_ANNOTATION_DRAFTS,
  isAnnotationDraftRequest, type AnnotationDraftData, type AnnotationDraftRequest,
} from "../shared/annotation-drafts";
import type { ResearchSource } from "../shared/research-contracts";

const study = "a".repeat(64);
const projectId = "b".repeat(32);
const owner = "bd87e098-35cf-48cd-9c47-f0dd172415ce";
const source: ResearchSource = {
  id: "c".repeat(32), sha256: "d".repeat(64), name: "Private fixture name",
  metadata: { dimensions: { t: 2, c: 1, z: 256, y: 48, x: 64 } },
};
const binding = { projectId, sourceId: source.id, sourceSha256: source.sha256 };
const list = { ...binding, action: "list" } as const;
const draft: AnnotationDraftData = {
  sourceId: source.id, sourceSha256: source.sha256, mode: "general", tool: "line", z: 5, t: 1,
  points: [{ x: 4.123456789012345, y: 0 }],
  fields: { ...DEFAULT_ANNOTATION_DRAFT_FIELDS, label: "Private fixture draft label" },
};
const keep = (value = draft, replaces: string | null = null) => ({
  ...binding, action: "keep", owner, revision: 4, replaces, draft: value,
}) as const;
const unbound = () => {};

let directory: string;
let filename: string;
let store: AnnotationDraftStore;
beforeEach(async () => {
  directory = await fs.mkdtemp(path.join(os.tmpdir(), "loci-annotation-drafts-test-"));
  filename = path.join(directory, "annotation-drafts-v1.json");
  store = new AnnotationDraftStore(directory);
});
afterEach(async () => { await fs.rm(directory, { recursive: true, force: true }); });

function access(request: AnnotationDraftRequest, revision = 4, image = source, studyKey = study, instance = store) {
  return instance.access(request, studyKey, owner, image, revision, unbound);
}

describe("desktop annotation draft checkpoints", () => {
  it("reopens exact unfinished text and points in a fresh store without disclosing a path or crossing study owners", async () => {
    const kept = await access(keep());
    expect(kept.drafts[0]).toMatchObject({ revision: 4, draft });
    const file = await fs.readFile(filename, "utf8");
    expect(file).not.toContain(source.name);
    expect(file).not.toContain(directory);
    expect(file).not.toContain(projectId);
    if (process.platform !== "win32") expect((await fs.stat(filename)).mode & 0o777).toBe(0o600);
    const restarted = new AnnotationDraftStore(directory);
    expect((await access(list, 4, source, study, restarted)).drafts).toEqual(kept.drafts);
    expect((await access(list, 4, source, "e".repeat(64), restarted)).drafts).toEqual([]);
  });

  it("refuses invalid points, altered source fingerprints, out-of-bounds Z/T, and changed annotation revisions", async () => {
    for (const bad of [
      { ...draft, points: [{ x: Infinity, y: 2 }] },
      { ...draft, points: [{ x: 1, y: 2, z: 0 }] },
      { ...draft, fields: { ...draft.fields, approved: true } },
      { ...draft, mode: "epidermis" },
      { ...draft, sourceSha256: "e".repeat(64) },
    ]) expect(isAnnotationDraftRequest(keep(bad as AnnotationDraftData))).toBe(false);
    for (const bad of [{ ...draft, z: 256 }, { ...draft, t: 2 }, { ...draft, points: [{ x: 65, y: 0 }] }])
      await expect(access(keep(bad))).rejects.toThrow(/plane changed/);
    await access(keep());
    const changedSource = { ...source, sha256: "e".repeat(64) };
    const replaced = await access({ ...list, sourceSha256: changedSource.sha256 }, 4, changedSource);
    expect(replaced).toMatchObject({ drafts: [], staleCount: 1 });
    expect(await access(list, 5)).toMatchObject({ drafts: [], staleCount: 1 });
    expect(await access({ ...binding, action: "discard-stale", owner }, 5))
      .toMatchObject({ drafts: [], staleCount: 0 });
  });

  it("removes only the submitted checkpoint after a verified annotation save and preserves different planes and tools", async () => {
    const [{ id }] = (await access(keep())).drafts;
    const sibling = { ...draft, t: 0, tool: "transect" } as const;
    await access(keep(sibling));
    // An interrupted cleanup leaves old copies unavailable at the new annotation revision.
    expect((await access(list, 5)).drafts).toEqual([]);
    const saved = await access({ ...binding, action: "reconcile", owner, revision: 5,
      submitted: { id, mode: draft.mode, tool: draft.tool, z: draft.z, t: draft.t } }, 5);
    expect(saved).toMatchObject({ staleCount: 0, drafts: [{ draft: sibling, revision: 5 }] });
    expect((await access(list, 5, source, study, new AnnotationDraftStore(directory))).drafts).toEqual(saved.drafts);
  });

  it("keeps a replacement checkpoint stale if it raced a save submitted from another renderer", async () => {
    const [{ id }] = (await access(keep())).drafts;
    await expect(access(keep())).rejects.toThrow(/kept draft changed/i);
    await access(keep({ ...draft, points: [{ x: 10, y: 20 }] }, id));
    const response = await access({ ...binding, action: "reconcile", owner, revision: 5,
      submitted: { id, mode: draft.mode, tool: draft.tool, z: draft.z, t: draft.t } }, 5);
    expect(response).toMatchObject({ staleCount: 1, drafts: [] });
  });

  it("bounds local storage without eviction and reclaims expired checkpoints", async () => {
    let now = Date.now();
    store = new AnnotationDraftStore(directory, () => now);
    for (let z = 0; z < MAX_ANNOTATION_DRAFTS; z++) await access(keep({ ...draft, z }));
    await expect(access(keep({ ...draft, z: MAX_ANNOTATION_DRAFTS }))).rejects.toThrow(/128 local drafts/);
    const retained = await access(list);
    expect(retained.drafts).toHaveLength(MAX_ANNOTATION_DRAFTS);
    expect(retained.drafts[0].draft.z).toBe(0);
    now += ANNOTATION_DRAFT_RETENTION_DAYS * 24 * 60 * 60 * 1000 + 1;
    expect((await access(keep({ ...draft, z: MAX_ANNOTATION_DRAFTS }))).drafts).toHaveLength(1);
  });

  it("preserves invalid local storage and refuses redirected files", async () => {
    const corrupted = "[{\"wrong\":42}]";
    await fs.writeFile(filename, corrupted, { mode: 0o600 });
    await expect(access(keep())).rejects.toThrow(/could not verify/);
    expect(await fs.readFile(filename, "utf8")).toBe(corrupted);
    if (process.platform !== "win32") {
      const original = path.join(directory, "original.json");
      await fs.rename(filename, original);
      await fs.symlink(original, filename);
      await expect(access(list)).rejects.toThrow(/could not verify/);
      expect(await fs.readFile(original, "utf8")).toBe(corrupted);
    }
  });
});
