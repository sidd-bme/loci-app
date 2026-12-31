import { useEffect, useRef, useState } from "react";
import type { ResearchDesktopApi, ResearchResult } from "../shared/research-contracts";
import { specialist } from "../shared/specialists";
import { SpecialistSetup } from "./SpecialistPanel";
import type { ZooTransfer } from "./model-zoo/ZooSetup";

const id = "trackastra-general-2d";
const limit = 25;
interface Difference {
  ordinal: number;
  from_t: number;
  to_t: number;
  source_frame_id: string;
  target_frame_id: string;
  source_label: string;
  loci_target: string | null;
  model_target: string | null;
}
interface Page {
  schema: string;
  result_id: string;
  revision_hash: string;
  source_id: string;
  source_sha256: string;
  model: { id: string; archive_sha256: string };
  summary: { frames: number; objects: number; disagreements: number; same_link: number; both_unlinked: number };
  frames: { result_id: string; revision_hash: string; selection: { t: number } }[];
  rows: Difference[];
  offset: number;
  next_offset: number | null;
  total: number;
  limit: number;
  preview_sha256: string;
}

const count = (n: number) => Number.isSafeInteger(n) && n >= 0;
// Tracking serializes instance IDs as exact decimal strings, including sparse uint32 labels.
const label = (n: unknown) => n === null ||
  (typeof n === "string" && /^[1-9][0-9]{0,9}$/.test(n) && Number(n) <= 0xffffffff);

export function trackDifferences(value: unknown, result: ResearchResult, results: ResearchResult[],
  offset: number, previous?: string): Page {
  const p = value as Page;
  const mismatch = () => new Error("The links or source frames changed. Compare again.");
  if (p?.schema !== "loci.trackastra-comparison/v1" || p.result_id !== result.id ||
      p.revision_hash !== result.revision_hash || p.source_id !== result.source_id || p.source_sha256 !== result.source_sha256 ||
      p.model?.id !== id || p.model.archive_sha256 !== specialist(id).sha256 ||
      typeof p.preview_sha256 !== "string" || !/^[a-f0-9]{64}$/.test(p.preview_sha256) ||
      (previous && p.preview_sha256 !== previous) || p.offset !== offset || p.limit !== limit ||
      !p.summary || !count(p.summary.objects) || !count(p.total) || p.total > p.summary.objects || !count(p.summary.disagreements) || !count(p.summary.same_link) ||
      !count(p.summary.both_unlinked) || p.summary.disagreements + p.summary.same_link + p.summary.both_unlinked !== p.total ||
      !Array.isArray(p.rows) || p.rows.length > limit || !Array.isArray(p.frames) ||
      p.frames.length !== p.summary.frames || p.frames.length < 2 || p.frames.length > 32) throw mismatch();
  const frames = new Map(p.frames.map(f => [f.result_id, f]));
  if (frames.size !== p.frames.length || p.frames.some(f => !count(f.selection?.t) || !results.some(r =>
    r.id === f.result_id && r.revision_hash === f.revision_hash && r.source_id === result.source_id &&
    r.source_sha256 === result.source_sha256 && r.selection?.t === f.selection.t))) throw mismatch();
  const end = offset + p.rows.length;
  if (end > p.total || (end < p.total && !p.rows.length) || p.next_offset !== (end < p.total ? end : null) ||
      !p.rows.every((row, i) => row.ordinal === i + offset &&
        count(row.from_t) && row.to_t === row.from_t + 1 && frames.get(row.source_frame_id)?.selection.t === row.from_t &&
        frames.get(row.target_frame_id)?.selection.t === row.to_t && row.source_label != null && label(row.source_label) &&
        label(row.loci_target) && label(row.model_target) &&
        (row.loci_target !== row.model_target) === (row.ordinal < p.summary.disagreements))) throw mismatch();
  return p;
}

export function TrackastraComparison({ api, result, results, transfer, focused, busy, onOpen, onBusy }: {
  api: ResearchDesktopApi; result: ResearchResult; results: ResearchResult[]; transfer: ZooTransfer;
  focused: boolean; busy: boolean; onOpen: (r: ResearchResult) => Promise<void>; onBusy: (busy: boolean) => void;
}) {
  const [open, setOpen] = useState(focused);
  const [running, setRunning] = useState(false);
  const [page, setPage] = useState<Page>();
  const [position, setPosition] = useState(0);
  const [issue, setIssue] = useState("");
  const latest = useRef(0);
  useEffect(() => () => { latest.current += 1; }, []);
  useEffect(() => { if (focused) setOpen(true); }, [focused]);
  const row = page?.rows[position];
  const total = page?.summary.disagreements ?? 0;
  const locked = busy || transfer.busy || running;
  async function compare(index = 0, previous?: string) {
    if (locked) return;
    const request = ++latest.current;
    setIssue("");
    setRunning(true);
    onBusy(true);
    try {
      const offset = Math.max(0, index - (previous && row && index < row.ordinal ? limit - 1 : 0));
      const next = trackDifferences(await api.execute("trackastra_compare", {
        result_id: result.id, revision_hash: result.revision_hash, offset, limit,
      }), result, results, offset, previous);
      if (latest.current !== request) return;
      setPage(next);
      setPosition(index - offset);
    } catch (e) {
      if (latest.current === request) {
        setPage(undefined);
        setIssue(e instanceof Error ? e.message : "Could not compare these tracks.");
      }
    } finally {
      if (latest.current === request) setRunning(false);
      onBusy(false);
    }
  }
  async function go(index: number) {
    if (!page || locked || index < 0 || index >= total) return;
    const slot = index - page.offset;
    if (page.rows[slot]) setPosition(slot);
    else await compare(index, page.preview_sha256);
  }
  async function jump(frame: string) {
    const saved = page?.frames.find(f => f.result_id === frame);
    const exact = saved && results.find(r => r.id === saved.result_id && r.revision_hash === saved.revision_hash);
    if (!exact) { setIssue("The observed frame is unavailable. Compare again."); return; }
    try { await onOpen(exact); }
    catch { setIssue("Could not open the measured frame."); }
  }
  return <details className="trackastra-comparison" open={open} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>Compare links with Trackastra</summary>
    {open && <>
      <p>Check consecutive 2D frames without divisions. The saved track stays unchanged.</p>
      <SpecialistSetup id={id} api={api} transfer={transfer} busy={busy}>
        <button type="button" disabled={locked} onClick={() => void compare()}>{running ? "Comparing…" : page ? "Compare again" : "Compare links"}</button>
      </SpecialistSetup>
      {issue && <p role="alert">{issue}</p>}
      {page && <p role="status">{total === 0 ? "No differences" : total + (total === 1 ? " difference" : " differences")} across {page.summary.frames} frames.</p>}
      {row && row.ordinal < total && <>
        <div className="research-actions">
          <button disabled={locked || row.ordinal === 0} onClick={() => void go(row.ordinal - 1)}>Previous</button>
          <span>{row.ordinal + 1} of {total}</span>
          <button disabled={locked || row.ordinal + 1 === total} onClick={() => void go(row.ordinal + 1)}>Next</button>
        </div>
        <p>Object {row.source_label} → saved {row.loci_target ?? "unlinked"}, Trackastra {row.model_target ?? "unlinked"}</p>
        <div className="research-actions">
          <button disabled={locked} onClick={() => void jump(row.source_frame_id)}>Frame {row.from_t + 1}</button>
          <button disabled={locked} onClick={() => void jump(row.target_frame_id)}>Frame {row.to_t + 1}</button>
        </div>
      </>}
    </>}
  </details>;
}
