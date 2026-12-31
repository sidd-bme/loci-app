import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowRight, ChevronLeft, ChevronRight, Eye, EyeOff, RotateCcw, X } from "lucide-react";
import type {
  BatchChannelColorSource,
  BatchChannelColorsResponse,
  ResearchDesktopApi,
  ResearchSource,
} from "../shared/research-contracts";
import { sanitizeRendererError } from "./ContextHelp";
import { checkColorPreview, describeMatches, planColors, validColor, type ColorDraft, type MatchMode } from "./batch-color-mapping";
import type { ViewerChannel } from "./ImageViewport";
import "./BatchChannelColorsDialog.css";

export interface BatchChannelColorsDialogProps {
  open: boolean;
  onClose: () => void;
  api: Pick<ResearchDesktopApi, "execute">;
  activeSource: ResearchSource;
  sources: ResearchSource[];
  selectedSourceIds: string[];
  activeChannels: ViewerChannel[];
  onBeforeRequest?: () => Promise<void>;
  onApplied?: (response: BatchChannelColorsResponse, activeChannels: ViewerChannel[] | null) => void;
}

const presets = [
  { id: "fluorescence-4", name: "Blue, green, red, cyan", colors: ["#0000ff", "#00ff00", "#ff0000", "#00ffff"] },
  { id: "fluorescence-far-red", name: "Blue, green, red, magenta", colors: ["#0000ff", "#00ff00", "#ff0000", "#ff00ff"] },
  { id: "rgb-primary", name: "Red, green, blue", colors: ["#ff0000", "#00ff00", "#0000ff"] },
  { id: "cmy-subtractive", name: "Cyan, yellow, magenta", colors: ["#00ffff", "#ffff00", "#ff00ff"] },
  { id: "greyscale", name: "Greyscale", colors: ["#ffffff"] },
];
const pageSize = 25;
type Matches = ReturnType<typeof describeMatches>;

function Changes({ row, matches }: { row: BatchChannelColorSource; matches: Matches }) {
  if (row.status === "skipped") return <span className="batch-colour-issue">{row.reason}</span>;
  return <>
    {row.changes.map(change => <div key={change.channel} className="batch-colour-delta">
      <span>Ch {change.channel + 1}{change.channel_name && `, ${change.channel_name}`}</span>
      <span className="batch-colour-transition">
        <i style={{ backgroundColor: change.old_color }} /><span>{change.old_color}</span>
        <ArrowRight size={13} aria-label="to" />
        <i style={{ backgroundColor: change.new_color }} /><span>{change.new_color}</span>
      </span>
    </div>)}
    {matches.fallback.size > 0 && <span className="batch-colour-issue">
      Matched by index on target {matches.fallback.size === 1 ? "channel" : "channels"} {[...matches.fallback].map(i => i + 1).join(", ")}
    </span>}
    {matches.missing.length > 0 && <span className="batch-colour-issue">
      No match for reference {matches.missing.length === 1 ? "channel" : "channels"} {matches.missing.map(i => i + 1).join(", ")}
    </span>}
  </>;
}

function sourceKey(source: ResearchSource) {
  return [source.id, source.sha256, source.metadata.channel_names, source.metadata.dimensions?.c, source.metadata.sample_semantics];
}

export function batchColourError(reason: unknown, undo = false) {
  const text = reason instanceof Error ? sanitizeRendererError(reason.message) : "";
  if (/saved view changed for source/i.test(text)) return undo
    ? "Display settings changed after the copy. Undo stopped to keep the newer settings."
    : "Display settings changed. Preview the colours again before applying.";
  return text || (undo ? "Could not restore channel colours." : "Could not check display settings. Preview again.");
}

export function BatchChannelColorsDialog(props: BatchChannelColorsDialogProps) {
  return props.open ? <BatchEditor {...props} /> : null;
}

function BatchEditor({ onClose, api, activeSource, sources, selectedSourceIds, activeChannels,
  onBeforeRequest, onApplied }: BatchChannelColorsDialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [initial] = useState<ColorDraft[]>(() => activeChannels.map(ch => ({
    channel: ch.channel, color: ch.color, included: true,
    name: activeSource.metadata.channel_names?.[ch.channel] ?? "",
  })));
  const [drafts, setDrafts] = useState(initial);
  const [preset, setPreset] = useState("original");
  const [scope, setScope] = useState<"selected" | "all">("selected");
  const [mode, setMode] = useState<MatchMode>("auto");
  const [excluded, setExcluded] = useState(new Set<string>());
  const [preview, setPreview] = useState<BatchChannelColorsResponse>();
  const [showPreview, setShowPreview] = useState(false);
  const [busy, setBusy] = useState<"preview" | "apply" | null>(null);
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  const [query, setQuery] = useState("");
  const [issuesOnly, setIssuesOnly] = useState(false);
  const [page, setPage] = useState(0);
  const [reference] = useState(activeSource);
  const [selected] = useState(() => selectedSourceIds.length ? selectedSourceIds : [activeSource.id]);
  const [loaded] = useState(sources);
  const images = useMemo(() => {
    const byId = new Map(loaded.map(source => [source.id, source]));
    return scope === "all" ? loaded : selected.flatMap(id => byId.get(id) ?? []);
  }, [loaded, scope, selected]);
  const targets = useMemo(() => images.filter(source => !excluded.has(source.id)), [images, excluded]);
  const planned = useMemo(() => planColors(drafts, mode, targets), [targets, drafts, mode]);
  // Keep the dialog's audience fixed as snapshots arrive. Never broaden a pending request.
  const identity = useMemo(() => JSON.stringify([
    sourceKey(activeSource), activeChannels.map(ch => ch.channel), sources.map(sourceKey), selectedSourceIds,
  ]), [activeSource, activeChannels, sources, selectedSourceIds]);
  const [openedOn] = useState(identity);
  const stale = identity !== openedOn || (scope === "selected" && selected.length !== images.length);
  const issue = stale ? "The available images changed. Reopen this dialog to review the current selection." : planned.error;
  const locked = Boolean(busy || success || stale);
  const current = useRef(0);
  const close = useRef(onClose);
  useLayoutEffect(() => { close.current = onClose; });
  useLayoutEffect(() => {
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const node = dialog.current!;
    if (typeof node.showModal === "function") node.showModal();
    else node.setAttribute("open", "");
    return () => {
      current.current++;
      if (node.open && typeof node.close === "function") node.close();
      if (previous?.isConnected) previous.focus();
    };
  }, []);
  useLayoutEffect(() => {
    if (stale) {
      current.current++;
      setPreview(undefined);
      setBusy(null);
    }
  }, [stale]);
  useEffect(() => {
    if (!success) return;
    const timeout = window.setTimeout(() => close.current(), 900);
    return () => window.clearTimeout(timeout);
  }, [success]);

  const byId = useMemo(() => new Map(targets.map(source => [source.id, source])), [targets]);
  const review = useMemo(() => {
    const records = new Map<string, { row: BatchChannelColorSource; matches: Matches; flagged: boolean }>();
    let warnings = 0;
    for (const row of preview?.affected_sources ?? []) {
      const source = byId.get(row.source_id);
      if (!source) continue;
      const matches = describeMatches(drafts, mode, source);
      const flagged = row.status === "skipped" || Boolean(matches.fallback.size || matches.missing.length);
      if (flagged) warnings++;
      records.set(source.id, { row, matches, flagged });
    }
    return { records, warnings };
  }, [preview, byId, drafts, mode]);
  const needle = query.trim().toLowerCase();
  const filtered = useMemo(() => images.filter(source =>
    (!issuesOnly || review.records.get(source.id)?.flagged) &&
    (!needle || source.name.toLowerCase().includes(needle))), [images, issuesOnly, needle, review]);
  const imageNames = useMemo(() => {
    const counts = new Map<string, number>(), sequence = new Map<string, number>();
    for (const image of loaded) counts.set(image.name, (counts.get(image.name) ?? 0) + 1);
    return new Map(loaded.map(image => {
      const index = (sequence.get(image.name) ?? 0) + 1;
      sequence.set(image.name, index);
      const label = counts.get(image.name) === 1 ? image.name : `${image.name} (${index} of ${counts.get(image.name)})`;
      return [image.id, label];
    }));
  }, [loaded]);
  const hasPreview = showPreview && preview;
  const count = targets.length;
  const filtering = Boolean(needle || issuesOnly);
  const allListed = filtered.every(image => !excluded.has(image.id));
  const channelCount = drafts.filter(item => item.included).length;
  const actionLabel = count === 1 ? "Apply colour to 1 image" : `Apply colour to all ${count} images`;

  function invalidate() {
    setError("");
    setPreview(undefined);
    setShowPreview(false);
    if (issuesOnly) setPage(0);
    setIssuesOnly(false);
  }

  function choosePreset(id: string) {
    const palette = presets.find(option => option.id === id);
    invalidate();
    setPreset(id);
    setDrafts(rows => rows.map((row, i) => !row.included ? row : {
      ...row, color: palette ? palette.colors[i % palette.colors.length] : initial[i].color,
    }));
  }

  function changeChannel(index: number, change: Partial<Pick<ColorDraft, "color" | "included">>) {
    invalidate();
    setPreset("custom");
    setDrafts(rows => rows.with(index, { ...rows[index], ...change }));
  }

  async function request(apply: boolean) {
    if (locked || issue || !planned.map) return;
    const ticket = ++current.current;
    setBusy(apply ? "apply" : "preview");
    setError("");
    try {
      await onBeforeRequest?.();
      if (current.current !== ticket) return;
      const ids = targets.map(image => image.id);
      const args = { source_ids: ids, mapping_mode: mode, color_map: planned.map };
      const checked = apply && preview ? preview : checkColorPreview(
        await api.execute("batch_channel_colors", { ...args, preview_only: true }) as BatchChannelColorsResponse, ids,
      );
      if (current.current !== ticket) return;
      if (!apply || !checked.applicable_count || (!preview && checked.affected_sources.some(row => {
        if (row.status === "skipped") return true;
        const matches = describeMatches(drafts, mode, byId.get(row.source_id)!);
        return matches.missing.length || matches.fallback.size;
      }))) {
        setPreview(checked);
        setShowPreview(true);
        setPage(0);
        setQuery("");
        setIssuesOnly(false);
        return;
      }
      const response = await api.execute("batch_channel_colors", {
        ...args, preview_only: false, expected_revisions: checked.new_revisions,
      }) as BatchChannelColorsResponse;
      if (current.current !== ticket) return;
      const active = response.affected_sources.find(row => row.source_id === reference.id && row.status === "applied");
      const colors = new Map(active?.changes.map(item => [item.channel, item.new_color]));
      onApplied?.(response, active ? activeChannels.map(channel =>
        colors.has(channel.channel) ? { ...channel, color: colors.get(channel.channel)! } : channel,
      ) : null);
      setSuccess(`Applied channel colours to ${response.applied_count} ${response.applied_count === 1 ? "image" : "images"}.`);
      setPreview(response);
    } catch (reason) {
      if (current.current !== ticket) return;
      invalidate();
      setError(batchColourError(reason));
    } finally {
      if (current.current === ticket) setBusy(null);
    }
  }

  return <dialog ref={dialog} className="batch-colours" aria-modal="true" aria-labelledby={titleId}
    onCancel={event => { event.preventDefault(); if (busy !== "apply") onClose(); }}
    onKeyDown={event => {
      event.stopPropagation();
      if (event.key === "Escape") {
        event.preventDefault();
        if (busy !== "apply") onClose();
      }
    }}>
    <header>
      <h2 id={titleId}>Apply channel colours</h2>
      <span>{count} {scope === "all" && !excluded.size ? "loaded" : "selected"}</span>
      <button type="button" aria-label="Close dialog" onClick={onClose} disabled={busy === "apply"}><X /></button>
    </header>
    <div className="batch-colour-body">
      <section aria-label="Reference palette">
        <div className="batch-colour-bar">
          <strong>Reference</strong>
          <span title={reference.name}>{imageNames.get(reference.id) ?? reference.name}</span>
        </div>
        <div className="batch-colour-controls">
          <label>Palette preset
            <select aria-label="Palette preset" value={preset} disabled={locked} onChange={e => choosePreset(e.target.value)}>
              <option value="original">Current image colours</option>
              {presets.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
              {preset === "custom" && <option value="custom" disabled>Custom</option>}
            </select>
          </label>
          <button type="button" className="batch-colour-reset" disabled={locked || drafts === initial}
            title="Restore reference colours and include every channel"
            onClick={() => { invalidate(); setDrafts(initial); setPreset("original"); }}><RotateCcw />Reset</button>
        </div>
        <div className="batch-colour-bar">
          <strong>{channelCount} of {drafts.length} channels</strong>
          <button type="button" disabled={locked} onClick={() => {
            invalidate();
            setPreset("custom");
            setDrafts(drafts.map(row => ({ ...row, included: channelCount !== drafts.length })));
          }}>{channelCount === drafts.length ? "Clear channels" : "All channels"}</button>
        </div>
        <datalist id={titleId + "-hues"}>
          {["#0000ff", "#00ff00", "#ff0000", "#00ffff", "#ff00ff", "#ffff00", "#ff8000", "#ffffff"].map(value =>
            <option key={value} value={value} />)}
        </datalist>
        <div className="batch-colour-rows">
          {drafts.map(({ channel, name, color, included }, index) => {
            const label = name ? `Ch ${channel + 1}, ${name}` : `Channel ${channel + 1}`;
            return <div key={channel} className="batch-colour-channel" data-included={included}>
              <label title={label}>
                <input type="checkbox" aria-label={`Include ${label}`} checked={included} disabled={locked}
                  onChange={e => changeChannel(index, { included: e.target.checked })} />
                <span>{label}</span>
              </label>
              <input type="color" list={titleId + "-hues"} aria-label={`Color for ${label}`} value={validColor(color) ? color : initial[index].color}
                disabled={locked || !included} onChange={e => changeChannel(index, { color: e.target.value })} />
              <input type="text" aria-label={`Hex code for ${label}`} value={color} maxLength={32} spellCheck={false}
                aria-invalid={included && !validColor(color)} disabled={locked || !included}
                onChange={e => changeChannel(index, { color: e.target.value })} />
            </div>;
          })}
        </div>
        <div className="batch-colour-note">
          Only checked channels supply colours. Applying a palette changes the display and clears RGB plane mapping on changed images. Raw values stay intact.
        </div>
      </section>
      <section aria-label="Image selection and preview">
        <div className="batch-colour-controls batch-colour-targets">
          <label>Apply to<select aria-label="Target images" value={scope} disabled={locked}
            onChange={e => {
              invalidate(); setScope(e.target.value as typeof scope); setExcluded(new Set()); setPage(0); setQuery("");
            }}>
            <option value="selected">Selected images</option><option value="all">All loaded images</option>
          </select></label>
          <label>Match channels<select aria-label="Channel mapping" value={mode} disabled={locked}
            onChange={e => { invalidate(); setMode(e.target.value as MatchMode); }}>
            <option value="auto">Name, then index</option><option value="name">Channel name</option><option value="index">Channel index</option>
          </select></label>
        </div>
        <div className="batch-colour-bar">
          {images.length > 5 ? <input type="search" aria-label="Find images" placeholder="Find images" value={query}
            onChange={e => { setQuery(e.target.value); setPage(0); }} /> : <strong>Images</strong>}
          {hasPreview && review.warnings > 0 && <button type="button" aria-pressed={issuesOnly}
            onClick={() => { setIssuesOnly(!issuesOnly); setPage(0); }}>Review {review.warnings}</button>}
          <button type="button" disabled={locked || !filtered.length} onClick={() => {
            invalidate();
            const next = new Set(excluded);
            for (const image of filtered) {
              if (allListed) next.add(image.id); else next.delete(image.id);
            }
            setExcluded(next);
          }}>{filtering ? (allListed ? "Clear matches" : "Select matches") : (allListed ? "Clear images" : "All images")}</button>
        </div>
        <div key={page} className="batch-colour-rows" aria-busy={Boolean(busy)}>
          <table aria-label={hasPreview ? "Colour changes" : "Images in scope"}>
            <thead><tr><th>Image</th><th>{hasPreview ? "Status" : "Channels"}</th></tr></thead>
            <tbody>
              {filtered.slice(page * pageSize, (page + 1) * pageSize).map(image => {
                const detail = hasPreview ? review.records.get(image.id) : undefined;
                const displayName = imageNames.get(image.id) ?? image.name;
                const included = !excluded.has(image.id);
                const rgb = ["RGB", "RGBA"].includes(image.metadata.sample_semantics ?? "");
                return <tr key={image.id}>
                  <td><label title={image.browser_location?.relative_path ?? displayName}>
                    <input type="checkbox" aria-label={`Include ${displayName}`} checked={included} disabled={locked}
                      onChange={() => {
                        invalidate();
                        const next = new Set(excluded);
                        if (included) next.add(image.id); else next.delete(image.id);
                        setExcluded(next);
                      }}/>
                    <span>{displayName}</span>
                  </label>
                  {detail && <Changes {...detail} />}</td>
                  <td data-status={detail?.row.status}>
                    {!included ? "Excluded" : detail ? detail.row.status.toUpperCase() :
                      rgb ? "RGB skip" : image.metadata.dimensions?.c ?? 1}
                  </td>
                </tr>;
              })}
            </tbody>
          </table>
          {!filtered.length && <div className="batch-colour-note">No images match this filter.</div>}
        </div>
        {filtered.length > pageSize && <div className="batch-colour-bar">
          <span>{page * pageSize + 1}–{Math.min(filtered.length, (page + 1) * pageSize)} of {filtered.length}</span>
          <button type="button" aria-label="Previous images" disabled={!page} onClick={() => setPage(page - 1)}><ChevronLeft /></button>
          <button type="button" aria-label="Next images" disabled={(page + 1) * pageSize >= filtered.length}
            onClick={() => setPage(page + 1)}><ChevronRight /></button>
        </div>}
      </section>
    </div>
    <footer>
      {issue || error ? <div role="alert">{issue || error}</div> :
        <div role="status">{success || (busy === "preview" ? "Checking saved displays…" : busy === "apply" ? "Preparing batch…" :
          preview ? `${preview.applicable_count} to change, ${count - preview.applicable_count - preview.skipped_count} unchanged, ${preview.skipped_count} skipped${review.warnings ? `. Review ${review.warnings} before applying.` : "."}` :
            "Preview to check each image before applying.")}</div>}
      <div className="batch-colour-actions">
        <button type="button" onClick={() => {
          if (preview) { setShowPreview(!showPreview); setIssuesOnly(false); setPage(0); }
          else void request(false);
        }} disabled={locked || Boolean(issue)}>
          {hasPreview ? <EyeOff /> : <Eye />}{hasPreview ? "Hide preview" : "Preview"}
        </button>
        <button type="button" onClick={onClose} disabled={busy === "apply"}>Cancel</button>
        <button type="button" className="research-primary" disabled={locked || Boolean(issue) || preview?.applicable_count === 0}
          onClick={() => void request(true)}>{busy === "apply" ? "Applying…" : actionLabel}</button>
      </div>
    </footer>
  </dialog>;
}
