import { randomUUID } from "node:crypto";
import { constants, promises as fs } from "node:fs";
import path from "node:path";
import {
  ANNOTATION_DRAFT_RETENTION_DAYS, MAX_ANNOTATION_DRAFTS, annotationDraftFitsSource, annotationDraftKey,
  isAnnotationDraftData, isAnnotationDraftDigest, isAnnotationDraftId, isDraftIndex, isDraftObject,
  type AnnotationDraftRequest, type AnnotationDraftList, type KeptAnnotationDraft,
} from "../shared/annotation-drafts";
import type { ResearchSource } from "../shared/research-contracts";

const MAX_BYTES = 15 * 1024 * 1024;
const RETENTION_MS = ANNOTATION_DRAFT_RETENTION_DAYS * 24 * 60 * 60 * 1000;
const STORAGE_NAME = "annotation-drafts-v1.json";

type Stored = KeptAnnotationDraft & { study: string; keptAt: number };

function validEntry(value: unknown): value is Stored {
  return isDraftObject(value) && Object.keys(value).length === 5 &&
    isAnnotationDraftDigest(value.study) && isAnnotationDraftId(value.id) && isDraftIndex(value.revision) &&
    Number.isSafeInteger(value.keptAt) && Number(value.keptAt) > 0 && isAnnotationDraftData(value.draft);
}

export class AnnotationDraftStore {
  private tail: Promise<unknown> = Promise.resolve();

  constructor(private readonly userData: string, private readonly now = Date.now) {}

  drain() { return this.tail; }

  access(request: AnnotationDraftRequest, study: string, owner: string, source: ResearchSource,
    revision: number, assertCurrent: () => void): Promise<AnnotationDraftList> {
    const run = this.tail.then(async () => {
      assertCurrent();
      const directory = await fs.realpath(this.userData);
      const filename = path.join(directory, STORAGE_NAME);
      const original = await this.read(filename);
      const now = this.now();
      let entries = original.filter((entry) => entry.keptAt >= now - RETENTION_MS);
      const scopedSource = (entry: Stored) => entry.study === study && entry.draft.sourceId === source.id;
      const sameSource = (entry: Stored) => scopedSource(entry) && entry.draft.sourceSha256 === source.sha256;
      const present = (entry: Stored) => entry.revision === revision && annotationDraftFitsSource(entry.draft, source);
      assertCurrent();
      if (request.action === "keep") {
        if (request.revision !== revision || !annotationDraftFitsSource(request.draft, source))
          throw new Error("Source annotations or the image plane changed. Reopen the image before keeping this draft.");
        const key = annotationDraftKey(request.draft);
        const previous = entries.find((entry) => sameSource(entry) && annotationDraftKey(entry.draft) === key);
        const previousId = previous && present(previous) ? previous.id : null;
        if (previousId !== request.replaces)
          throw new Error("The kept draft changed. Reopen the image to refresh kept drafts.");
        entries = entries.filter((entry) => entry !== previous);
        if (entries.length >= MAX_ANNOTATION_DRAFTS)
          throw new Error("128 local drafts are retained. Discard a kept draft before keeping another.");
        entries.push({ id: randomUUID(), keptAt: now, study, revision, draft: request.draft });
      } else if (request.action === "discard") {
        entries = entries.filter((entry) => !sameSource(entry) || entry.id !== request.id);
      } else if (request.action === "discard-stale") {
        entries = entries.filter((entry) => !scopedSource(entry) || present(entry));
      } else if (request.action === "reconcile") {
        if (request.revision !== revision) throw new Error("Source annotations changed again before draft cleanup.");
        const { submitted } = request;
        const submittedKey = submitted ? annotationDraftKey({ ...request, ...submitted }) : null;
        const wasSubmitted = (entry: Stored) => annotationDraftKey(entry.draft) === submittedKey;
        entries = entries.filter((entry) => !sameSource(entry) || !wasSubmitted(entry) ||
          entry.id !== submitted?.id || entry.revision !== revision - 1);
        // A successful one-revision annotation edit preserves other unfinished drafts.
        // A concurrently replaced copy in the submitted slot remains stale.
        entries = entries.map((entry) => sameSource(entry) && !wasSubmitted(entry) && entry.revision === revision - 1
          ? { ...entry, revision } : entry);
      }
      if (request.action !== "list" || original.length !== entries.length)
        await this.write(filename, entries, assertCurrent);
      assertCurrent();
      const scoped = entries.filter(scopedSource);
      const valid = scoped.filter(present);
      return {
        owner, revision,
        drafts: valid.map(({ id, revision, draft }) => ({ id, revision, draft })),
        staleCount: scoped.length - valid.length,
      };
    });
    this.tail = run.catch(() => undefined);
    return run;
  }

  private async read(filename: string): Promise<Stored[]> {
    const invalid = () => new Error("Loci could not verify the local annotation draft file. Existing drafts were left in place.");
    const original = await fs.lstat(filename).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw new Error("Loci could not safely read the local annotation drafts.");
    });
    if (!original) return [];
    if (!original.isFile() || original.nlink !== 1 || original.size < 2 || original.size > MAX_BYTES ||
      (process.platform !== "win32" && ((original.mode & 0o077) !== 0 || original.uid !== process.getuid?.())))
      throw invalid();
    const file = await fs.open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0)).catch(() => { throw invalid(); });
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.dev !== original.dev || stat.ino !== original.ino ||
        stat.size !== original.size || stat.ctimeMs !== original.ctimeMs) throw invalid();
      const bytes = Buffer.alloc(stat.size);
      let offset = 0;
      while (offset < bytes.length) {
        const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
        if (!bytesRead) throw invalid();
        offset += bytesRead;
      }
      const end = await file.stat();
      if (end.size !== stat.size || end.ctimeMs !== stat.ctimeMs) throw invalid();
      const values: unknown = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
      if (!Array.isArray(values) || values.length > MAX_ANNOTATION_DRAFTS || !values.every(validEntry)) throw new Error();
      const keys = new Set(values.map((entry) => JSON.stringify([entry.study, annotationDraftKey(entry.draft)])));
      if (keys.size !== values.length || new Set(values.map((entry) => entry.id)).size !== values.length) throw new Error();
      return values;
    } catch {
      throw invalid();
    } finally {
      await file.close();
    }
  }

  private async write(filename: string, entries: Stored[], assertCurrent: () => void) {
    const contents = JSON.stringify(entries);
    if (Buffer.byteLength(contents) > MAX_BYTES) throw new Error("Local annotation draft storage is full.");
    const temporary = `${filename}.${randomUUID()}.tmp`;
    try {
      const file = await fs.open(temporary, "wx", 0o600);
      try {
        await file.writeFile(contents);
        await file.sync();
      } finally {
        await file.close();
      }
      assertCurrent();
      await fs.rename(temporary, filename);
    } catch {
      throw new Error("Loci could not safely update the local annotation drafts.");
    } finally {
      await fs.unlink(temporary).catch(() => undefined);
    }
  }
}
