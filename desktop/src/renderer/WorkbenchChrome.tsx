import {
  ArchiveRestore,
  ArrowLeftRight,
  Box,
  Boxes,
  ChevronDown,
  ChevronRight,
  Database,
  FilePlus2,
  FolderOpen,
  ImagePlus,
  FileSearch,
  ChartScatter,
  ChartSpline,
  ScanLine,
  Search,
  X,
} from "lucide-react";
import { useEffect, useId, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { flushSync } from "react-dom";
import { RECENT_WORK_READ_ERRORS, type ManagedSessionState, type ManagedSessionSummary, type ResearchDesktopApi, type ResearchSnapshot, type ResearchSource } from "../shared/research-contracts";
import BrandMark from "./BrandMark";
import { sanitizeRendererError } from "./ContextHelp";
import { useSetupPreferences } from "./setup-preferences";
import "./WorkbenchChrome.css";

import {
  ANALYSIS_SECTIONS, GROUPS, TOOLS, findDestinations, panelIssue, toolHelp,
  type DiscoveryActions, type Group, type ImageTask, type WorkbenchTab,
} from "./workbench-discovery";
import "./WorkbenchDiscovery.css";

export type { WorkbenchTab } from "./workbench-discovery";

const GROUP_HELP: Record<Group, string> = {
  View: "Image channels, display and import", Annotate: "Drawing, measurements and label correction",
  Analyze: "Segmentation, preprocessing, models and workflows", Results: "Plot measurements, compare results and export data",
};
const tabId = (tab: string) => tab.replaceAll(" ", "-");
const ADVANCED_LABELS: Partial<Record<Group, string>> = {
  View: "Import & conversion", Analyze: "Connections", Results: "Portable results",
};
export const workbenchModifier = () => /Mac/i.test(navigator.platform) ? "⌘" : "Ctrl+";

export function workbenchShortcutAvailable(event: globalThis.KeyboardEvent) {
  return (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && !event.repeat &&
    !event.defaultPrevented && !event.isComposing && !document.querySelector('dialog[open], [aria-modal="true"]:not([hidden])') &&
    !(event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"], [inert], .agent-workspace')) &&
    !document.querySelector("main.research-workbench[inert]");
}

/** Native disclosure semantics with predictable keyboard travel between commands. */
export function WorkbenchFileMenu({ children }: { children: ReactNode }) {
  const menu = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      if (menu.current?.open && event.target instanceof Node && !menu.current.contains(event.target)) menu.current.open = false;
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, []);
  const handleKey = (event: KeyboardEvent<HTMLDetailsElement>) => {
    const panel = event.currentTarget;
    if (event.key === "Escape" && panel.open) {
      event.preventDefault();
      event.stopPropagation();
      panel.open = false;
      panel.querySelector("summary")?.focus();
      return;
    }
    if (!["ArrowUp", "ArrowDown", "Home", "End"].includes(event.key) || event.altKey || event.metaKey || event.ctrlKey) return;
    event.preventDefault();
    panel.open = true;
    const items = Array.from(panel.querySelectorAll<HTMLButtonElement>("button:enabled"));
    const index = items.findIndex(item => item === document.activeElement);
    const next = event.key === "Home" ? 0 : event.key === "End" ? items.length - 1
      : event.key === "ArrowDown" ? (index + 1) % items.length : index <= 0 ? items.length - 1 : index - 1;
    items[next]?.focus();
  };
  return <details className="workbench-file-menu" ref={menu} onKeyDown={handleKey}
    onBlur={event => { if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false; }}
    onClick={event => {
      if (event.target instanceof Element && event.target.closest("button")) event.currentTarget.open = false;
    }}>
    <summary title="Open files and manage this study">File<ChevronDown aria-hidden="true" /></summary>
    <div>{children}</div>
  </details>;
}

export function WorkbenchTools({ tab, onTab, source, hasResult, hasStudyResults = hasResult, suggested, layoutControl, onReveal, dismissSearchRef, ...actions }: DiscoveryActions & {
  tab: WorkbenchTab; onTab: (tab: WorkbenchTab) => void; source: ResearchSource | null; hasResult: boolean; hasStudyResults?: boolean;
  suggested?: ImageTask; layoutControl?: ReactNode; onReveal?: () => void;
  dismissSearchRef?: React.Ref<() => void>;
}) {
  const [search, setSearch] = useState<string | null>(null);
  const [activeSearchTab, setActiveSearchTab] = useState<string | null>(null);
  const searchToggleRef = useRef<HTMLButtonElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchId = useId();
  const setup = useSetupPreferences();
  const lastTools = useRef<Partial<Record<Group, WorkbenchTab>>>({});
  const recentTools = useRef<WorkbenchTab[]>([]);
  const group = TOOLS.find((tool) => tool.tab === tab)?.group ?? "View";
  useEffect(() => {
    lastTools.current[group] = tab;
    recentTools.current = [tab, ...recentTools.current.filter(item => item !== tab)].slice(0, 5);
  }, [group, tab]);
  const imageOpen = Boolean(source);
  const frames = source?.metadata.dimensions?.t ?? 1;
  const reason = (target: WorkbenchTab) => panelIssue(target, imageOpen, hasStudyResults, frames);
  const visible = search === null ? [] : findDestinations(search, reason, selectTool, actions,
    recentTools.current.filter(item => item !== tab), setup, suggested === tab ? undefined : suggested);
  const enabledSearchTools = visible.filter((tool) => !tool.issue);
  const activeSearchTool = activeSearchTab ? enabledSearchTools.find(tool => tool.id === activeSearchTab)
    : search?.trim() ? enabledSearchTools[0] : undefined;
  // Panning and playback don't change the available tools.
  const groupTools = useMemo(() => TOOLS.filter(tool => tool.group === group).map(tool => ({
    ...tool, reason: panelIssue(tool.tab, imageOpen, hasStudyResults, frames),
  })), [group, imageOpen, hasStudyResults, frames]);
  useEffect(() => {
    if (search !== null && activeSearchTool) document.getElementById(`${searchId}-${tabId(activeSearchTool.id)}`)?.scrollIntoView?.({ block: "nearest" });
  }, [search, searchId, activeSearchTool?.id, setup, suggested, tab]);
  const dismissSearch = () => {
    setSearch(null);
    setActiveSearchTab(null);
  };
  useImperativeHandle(dismissSearchRef, () => () => {
    // Panel shortcuts need the selector back in the DOM before moving focus.
    if (search !== null) flushSync(dismissSearch);
  }, [search !== null]);
  const closeSearch = () => {
    dismissSearch();
    searchToggleRef.current?.focus();
  };
  function selectTool(next: WorkbenchTab) {
    if (reason(next)) return;
    const selectedGroup = TOOLS.find((tool) => tool.tab === next)!.group;
    lastTools.current[selectedGroup] = next;
    onTab(next);
  }
  const onSearchKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Escape") {
      event.preventDefault();
      closeSearch();
    } else if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      if (!enabledSearchTools.length) return;
      const current = enabledSearchTools.findIndex((tool) => tool.id === activeSearchTool?.id);
      const next = event.key === "Home" ? 0 : event.key === "End" ? enabledSearchTools.length - 1
        : current < 0 ? (event.key === "ArrowDown" ? 0 : enabledSearchTools.length - 1)
        : (current + (event.key === "ArrowDown" ? 1 : -1) + enabledSearchTools.length) % enabledSearchTools.length;
      setActiveSearchTab(enabledSearchTools[next].id);
      searchInputRef.current?.focus();
    } else if (event.key === "Enter") {
      // An explicit choice may have become unavailable while the image changed.
      const selected = activeSearchTab ? activeSearchTool : enabledSearchTools[0];
      if (!selected) return;
      event.preventDefault();
      closeSearch();
      selected.open();
    }
  };
  function openGroup(item: Group) {
    const remembered = lastTools.current[item];
    const next = remembered && !reason(remembered) && !(remembered === "Population" && suggested === "Info") ? remembered
      : item === "Results" && suggested === "Population" && !reason("Population") ? "Population"
      : TOOLS.find((tool) => tool.group === item && !tool.advanced)!.tab;
    onTab(next);
    setSearch(null);
    setActiveSearchTab(null);
  }
  useEffect(() => {
    const shortcut = (event: globalThis.KeyboardEvent) => {
      if (!workbenchShortcutAvailable(event) || !(event.key.toLowerCase() === "k" || /^[1-4]$/.test(event.key))) return;
      event.preventDefault();
      onReveal?.();
      if (event.key.toLowerCase() === "k") {
        setSearch(""); setActiveSearchTab(null);
        searchInputRef.current?.focus();
      } else openGroup(GROUPS[Number(event.key) - 1]);
    };
    window.addEventListener("keydown", shortcut);
    return () => window.removeEventListener("keydown", shortcut);
  });
  return <div className="workbench-tools">
    <nav className="task-groups" data-help-group="below" aria-label="Task groups">
      {GROUPS.map((item, index) => <button key={item}
        aria-pressed={group === item} className={group === item ? "active" : ""}
        title={`${GROUP_HELP[item]} (${workbenchModifier()}${index + 1})`}
        onClick={() => openGroup(item)}>{item}</button>)}
    </nav>
    <div className="task-tool-row">
      {search === null ? <ToolSelect
        label={`${group} tool`}
        value={tab}
        tools={groupTools}
        grouped={group === "Analyze"}
        secondaryLabel={ADVANCED_LABELS[group]}
        onChange={selectTool}
      /> : <input ref={searchInputRef} autoFocus role="combobox" aria-label="Search all tools" aria-autocomplete="list"
        aria-expanded="true" aria-controls={searchId}
        aria-activedescendant={activeSearchTool ? `${searchId}-${tabId(activeSearchTool.id)}` : undefined}
        placeholder="Tools, models, results…" maxLength={128} value={search}
        onChange={(event) => { setSearch(event.target.value); setActiveSearchTab(null); }}
        onKeyDown={onSearchKeyDown}
      />}
      <button ref={searchToggleRef} aria-label={search === null ? "Search all tools" : "Close tool search"} title={`Find tools (${workbenchModifier()}K)`} onClick={() => {
        if (search === null) { setSearch(""); setActiveSearchTab(null); } else closeSearch();
      }}>{search === null ? <Search /> : <X />}</button>
      {layoutControl}
    </div>
    {search !== null && <>
      <div id={searchId} className="tool-search-results" data-help-group="side" role="listbox" aria-label="All tools" onKeyDown={onSearchKeyDown}>
        {visible.map((tool) => <button key={tool.id} id={`${searchId}-${tabId(tool.id)}`} type="button" role="option" tabIndex={-1}
          aria-label={tool.label} aria-description={tool.issue ?? tool.detail}
          aria-selected={tool.id === activeSearchTool?.id} aria-disabled={Boolean(tool.issue)} disabled={Boolean(tool.issue)}
          className={tool.id === activeSearchTool?.id ? "is-active" : ""}
          title={tool.issue ?? tool.description} onMouseDown={(event) => event.preventDefault()}
          onMouseMove={() => !tool.issue && tool.id !== activeSearchTab && setActiveSearchTab(tool.id)}
          onClick={() => { closeSearch(); tool.open(); }}>
          <span>{tool.label}</span><small>{tool.issue ?? tool.detail}</small>
        </button>)}
      </div>
      {!visible.length && <div className="tool-search-empty" role="status">
        <p>No tools match “{search.trim()}”.</p>
        <button type="button" onClick={() => { setSearch(""); setActiveSearchTab(null); searchInputRef.current?.focus(); }}>Clear search</button>
      </div>}
    </>}
  </div>;
}

type ToolSelectItem = { tab: WorkbenchTab; label: string; reason: string | null; advanced?: boolean };
type PopupPosition = { left: number; top: number; width: number; maxHeight: number; placement: "above" | "below" };

function ToolSelect({ label, value, tools, grouped, secondaryLabel, onChange }: {
  label: string; value: WorkbenchTab; tools: ToolSelectItem[]; grouped: boolean; secondaryLabel?: string; onChange: (tab: WorkbenchTab) => void;
}) {
  const [open, setOpen] = useState(false);
  const [activeTab, setActiveTab] = useState(value);
  const [position, setPosition] = useState<PopupPosition | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popupRef = useRef<HTMLDivElement>(null);
  const selectId = useId();
  const selected = tools.find((tool) => tool.tab === value) ?? tools[0];
  const sections = useMemo(() => grouped ? ANALYSIS_SECTIONS.map(({ title, tabs }) => ({
    title, items: tabs.map(tab => tools.find(tool => tool.tab === tab)!),
  })) : [], [grouped, tools]);
  const enabledTools = (grouped ? sections.flatMap(section => section.items) : tools).filter(tool => !tool.reason);


  useEffect(() => { setActiveTab(value); setOpen(false); }, [value]);
  useEffect(() => {
    if (open) document.getElementById(`${selectId}-${tabId(activeTab)}`)?.scrollIntoView?.({ block: "nearest" });
  }, [activeTab, open, selectId]);
  useEffect(() => {
    if (!open) return;
    const closeFromOutside = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && !triggerRef.current?.contains(target) && !popupRef.current?.contains(target)) setOpen(false);
    };
    document.addEventListener("pointerdown", closeFromOutside, true);
    return () => document.removeEventListener("pointerdown", closeFromOutside, true);
  }, [open]);
  // Reopening after a resize must never paint with the previous anchor position.
  useLayoutEffect(() => {
    if (!open) return;
    const place = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const gutter = 8;
      const viewportWidth = window.visualViewport?.width ?? window.innerWidth;
      const viewportHeight = window.visualViewport?.height ?? window.innerHeight;
      const below = viewportHeight - rect.bottom - gutter;
      const above = rect.top - gutter;
      const placement = below >= 152 || below >= above ? "below" : "above";
      const available = Math.max(0, placement === "below" ? below : above);
      const maxWidth = Math.max(120, viewportWidth - 2 * gutter);
      const width = Math.min(maxWidth, grouped ? 738 : Math.min(320, Math.max(rect.width, 176)));
      const left = Math.max(gutter, Math.min(grouped ? rect.right - width : rect.left, viewportWidth - width - gutter));
      const maxHeight = Math.min(grouped ? 584 : 280, Math.max(60, available - 4));
      setPosition({
        left: Math.round(left),
        top: Math.round(placement === "below" ? rect.bottom + 4 : rect.top - 4),
        width: Math.round(width),
        maxHeight: Math.round(maxHeight),
        placement,
      });
    };
    place();
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    window.visualViewport?.addEventListener("resize", place);
    window.visualViewport?.addEventListener("scroll", place);
    return () => {
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
      window.visualViewport?.removeEventListener("resize", place);
      window.visualViewport?.removeEventListener("scroll", place);
    };
  }, [open, grouped]);

  const select = (next: WorkbenchTab) => {
    const item = tools.find((tool) => tool.tab === next);
    if (!item || item.reason) return;
    onChange(next);
    setOpen(false);
    triggerRef.current?.focus();
  };
  const move = (direction: 1 | -1) => {
    if (!enabledTools.length) return;
    const current = enabledTools.findIndex((tool) => tool.tab === activeTab);
    const next = current < 0 ? (direction === 1 ? 0 : enabledTools.length - 1)
      : (current + direction + enabledTools.length) % enabledTools.length;
    setActiveTab(enabledTools[next].tab);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key === "Tab") { setOpen(false); return; }
    if (event.key === "Escape" && open) {
      event.preventDefault();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (open && grouped && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
      event.preventDefault();
      const current = sections.findIndex(s => s.items.some(t => t.tab === activeTab));
      const row = sections[current]?.items.findIndex(t => t.tab === activeTab) ?? 0;
      const step = event.key === "ArrowRight" ? 1 : -1;
      for (let i = 1; i <= sections.length; i++) {
        const section = sections[(current + step * i + sections.length) % sections.length];
        const next = section.items[Math.min(row, section.items.length - 1)];
        const enabled = next.reason ? section.items.find(t => !t.reason) : next;
        if (enabled) { setActiveTab(enabled.tab); break; }
      }
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) setOpen(true);
      move(event.key === "ArrowDown" ? 1 : -1);
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      event.preventDefault();
      if (!open) setOpen(true);
      const endpoint = enabledTools[event.key === "Home" ? 0 : enabledTools.length - 1];
      if (endpoint) setActiveTab(endpoint.tab);
      return;
    }
    if ((event.key === "Enter" || event.key === " ") && open) {
      event.preventDefault();
      select(activeTab);
    }
  };
  const renderOption = (tool: ToolSelectItem) => <button
    key={tool.tab} id={`${selectId}-${tabId(tool.tab)}`} type="button" role="option" tabIndex={-1}
    aria-selected={tool.tab === value} aria-disabled={Boolean(tool.reason)}
    className={tool.tab === activeTab ? "is-active" : ""} disabled={Boolean(tool.reason)}
    title={grouped ? undefined : tool.reason ?? toolHelp(tool.tab)}
    aria-description={grouped && !tool.reason ? toolHelp(tool.tab) : undefined}
    onMouseDown={(event) => event.preventDefault()}
    onMouseEnter={() => !tool.reason && setActiveTab(tool.tab)} onClick={() => select(tool.tab)}
  ><span>{tool.label}</span>{tool.reason && <small>{tool.reason}</small>}</button>;
  return <div className="workbench-tool-select">
    <button
      ref={triggerRef}
      type="button"
      role="combobox"
      className="workbench-tool-select__trigger"
      aria-label={label}
      aria-haspopup="listbox"
      aria-controls={open ? selectId : undefined}
      aria-activedescendant={open ? `${selectId}-${tabId(activeTab)}` : undefined}
      aria-expanded={open}
      onClick={() => setOpen((shown) => !shown)}
      onKeyDown={onKeyDown}
      onBlur={(event) => {
        if (!popupRef.current?.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
    >{grouped && <Boxes aria-hidden="true" className="toolbox-symbol" />}<span>{selected?.label}</span><ChevronDown aria-hidden="true" /></button>
    {open && position && <div
      ref={popupRef}
      id={selectId}
      data-help-group={grouped ? undefined : "side"}
      className={`workbench-tool-select__popup is-${position.placement}${grouped ? " analysis-toolbox" : ""}`}
      role="listbox"
      aria-label={label}
      style={{ left: position.left, top: position.top, width: position.width, maxHeight: position.maxHeight }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          setOpen(false);
          triggerRef.current?.focus();
        }
      }}
    >{grouped ? sections.map(({ title, items }) => <div key={title} role="group" aria-label={title}>
        <div className="workbench-tool-select__section" aria-hidden="true">{title}</div>
        {items.map(renderOption)}
      </div>) : tools.filter((tool) => !tool.advanced).map(renderOption)}
      {grouped && <div className="analysis-toolbox__description" aria-hidden="true">
        {toolHelp(activeTab)}
      </div>}
      {!grouped && tools.some((tool) => tool.advanced) && <div role="group" aria-label={secondaryLabel ?? "More tools"}>
        <div className="workbench-tool-select__section" aria-hidden="true">{secondaryLabel ?? "More tools"}</div>
        {tools.filter((tool) => tool.advanced).map(renderOption)}
      </div>}
    </div>}
  </div>;
}

function WelcomeEmblem() {
  const sequence = useRef(0);
  const [pulses, setPulses] = useState<Array<{ id: number }>>([]);
  useEffect(() => {
    const preference = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    if (!preference) return;
    const clearPropagation = () => {
      if (preference.matches || document.documentElement.dataset.motion === "reduced") setPulses([]);
    };
    const observer = new MutationObserver(clearPropagation);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-motion"] });
    preference.addEventListener?.("change", clearPropagation);
    return () => { observer.disconnect(); preference.removeEventListener?.("change", clearPropagation); };
  }, []);
  return <button className="welcome-emblem" aria-label="Activate the Loci optical phase pulse" onClick={() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches || document.documentElement.dataset.motion === "reduced") {
      setPulses([]);
      return;
    }
    const pulse = { id: ++sequence.current };
    setPulses((old) => [...old.slice(-5), pulse]);
  }}>
    <BrandMark />
    {pulses.map((pulse) => <span key={pulse.id} className="welcome-phase-pulse" aria-hidden="true"
      data-pulse-id={pulse.id}
      onAnimationEnd={() => setPulses((old) => old.filter((item) => item.id !== pulse.id))} />)}
  </button>;
}

function updatedLabel(value?: string) {
  if (!value) return null;
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return null;
  return `Updated ${new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium", timeStyle: "short",
  }).format(date)}`;
}

export function recentRegistryError(value: unknown): string | null {
  const text = value instanceof Error ? value.message : typeof value === "string" ? value : "";
  const clean = sanitizeRendererError(text);
  return Object.values(RECENT_WORK_READ_ERRORS).find(message => clean === message) ?? null;
}

export function ImageWelcome({ api, onOpen, onOpenVolumeImage, onStudy, onLegacy, onEmptyStudy, onConvert, onMolecular, onCytometry, onOpenData, onExample, state, onRecovery, onError, onRetryRecent, onRecentReadError,
  dragActive = false, busy = false }: {
  api: ResearchDesktopApi; onOpen: (kind?: "files" | "folder" | "dicom" | "ome_zarr") => void;
  onOpenVolumeImage?: () => void;
  onStudy: () => void; onLegacy: () => void; state: ManagedSessionState;
  onMolecular?: () => void;
  onCytometry?: () => void;
  onOpenData?: () => void;
  onEmptyStudy?: () => void;
  onExample?: () => void;
  onConvert?: () => void;
  onRecovery: (snapshot: ResearchSnapshot | null) => void; onError: (message: string) => void;
  onRetryRecent?: () => void;
  onRecentReadError?: (error: string | null) => void;
  dragActive?: boolean; busy?: boolean;
}) {
  const [recent, setRecent] = useState<{
    entries: ManagedSessionSummary[]; status: "loading" | "ready" | "unavailable"; message?: string;
  }>({ entries: [], status: "loading" });
  const [recentAttempt, setRecentAttempt] = useState(0);
  const [undo, setUndo] = useState<string | null>(null);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const [showAllRecent, setShowAllRecent] = useState(false);
  const [recentQuery, setRecentQuery] = useState("");
  const recentListId = useId();

  useEffect(() => {
    let current = true;
    setRecent({ entries: [], status: "loading" });
    if (!api.recoveryList) {
      setRecent({ entries: [], status: "unavailable", message: "Recent work is unavailable." });
      onRecentReadError?.(null);
      return;
    }
    const readList = api.recoveryList;
    const read = async () => {
      try {
        const entries = await readList();
        if (current) {
          setRecent({ entries, status: "ready" });
          onRecentReadError?.(null);
        }
      } catch (error) {
        if (current) {
          const message = recentRegistryError(error) ?? "Recent work is unavailable.";
          setRecent({ entries: [], status: "unavailable", message });
          onRecentReadError?.(message);
        }
      }
    };
    void read();
    return () => { current = false; };
  }, [api, state, undo, recentAttempt, onRecentReadError]);
  const keep = async (sessionId: string, earlier = false) => {
    if (!api.recoveryKeep) return;
    try {
      onRecovery(await (earlier ? api.recoveryKeep(sessionId, "earlier") : api.recoveryKeep(sessionId)));
    } catch (error) {
      setRecentAttempt(attempt => attempt + 1);
      onError(error instanceof Error ? error.message : "Could not reopen this session.");
    }
  };
  // Search all registry titles, including those beyond the initial five. No
  // study is opened and no source metadata is requested to filter the list.
  const terms = recentQuery.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const filtering = terms.length > 0;
  const visibleRecent = filtering
    ? recent.entries.filter(item => {
      const title = item.title.toLocaleLowerCase();
      return terms.every(term => title.includes(term));
    })
    : showAllRecent ? recent.entries : recent.entries.slice(0, 5);
  return <div className={`image-welcome${dragActive ? " is-drag-active" : ""}`} aria-busy={busy || undefined}>
    <div className="welcome-heading"><WelcomeEmblem /><span>Loci</span></div>
    {dragActive && <p role="status">Release to check and open files.</p>}
    {state.status === "recoverable" && <div className="session-recovery" role="status">
      <strong>{state.title} is unavailable</strong>
      <p>{state.reason?.includes("unsafe") ? "This location cannot be opened safely. Choose the original study or an intact copy." : "The study may have moved or its drive may be disconnected."}</p>
      <div className="session-recovery-actions">
        <button disabled={busy} onClick={onStudy}><FolderOpen /> Locate study</button>
        {state.canKeep && api.recoveryKeep && <button disabled={busy}
          onClick={() => void keep(state.sessionId, true)}>Open earlier local copy</button>}
      </div>
      <span>{state.canKeep && api.recoveryKeep
        ? "Changes made after saving to the original location may be missing from the local copy."
        : "Opening images keeps this session available for recovery."}</span>
    </div>}
    <div className="welcome-columns">
    <section className="welcome-open-section" aria-label="Open data">
    <h1>{dragActive ? "Drop to open" : "Open data"}</h1>
    <div className="welcome-main-actions">
      <button aria-label="Open images" className="welcome-open" disabled={busy} onClick={() => onOpen()}><ImagePlus /><span>Open images</span><kbd aria-hidden="true">{workbenchModifier()}O</kbd></button>
      {onOpenVolumeImage && <button type="button" disabled={busy} onClick={onOpenVolumeImage}><Box aria-hidden="true" /><span>Open image in 3D…</span></button>}
      <button aria-label="Open folder" disabled={busy} onClick={() => onOpen("folder")}><FolderOpen /><span>Open folder</span><kbd aria-hidden="true">{workbenchModifier()}⇧O</kbd></button>
      {onOpenData && <button type="button" className="welcome-source-option" aria-label="Open instrument data"
        aria-describedby="welcome-data-formats" disabled={busy} onClick={onOpenData}>
        <ChartSpline aria-hidden="true" /><span><strong>Open instrument data</strong>
          <small id="welcome-data-formats">NanoDrop, plates and qPCR</small></span>
      </button>}
      {onMolecular && <button type="button" className="welcome-source-option" aria-label="Open molecular data"
        aria-describedby="welcome-molecular-formats" disabled={busy} onClick={onMolecular}>
        <FileSearch aria-hidden="true" /><span><strong>Open molecular data</strong>
          <small id="welcome-molecular-formats">AnnData, Xenium or Visium HD</small></span>
      </button>}
      {onCytometry && <button type="button" className="welcome-source-option" aria-label="Open FCS"
        aria-describedby="welcome-cytometry-formats" disabled={busy} onClick={onCytometry}>
        <ChartScatter aria-hidden="true" /><span><strong>Open FCS</strong>
          <small id="welcome-cytometry-formats">Flow cytometry samples and gates</small></span>
      </button>}
      <div className="welcome-action-divider" aria-hidden="true" />
      <button aria-label="Open study" disabled={busy} onClick={onStudy}><Database /><span>Open study</span><kbd aria-hidden="true">{workbenchModifier()}⇧P</kbd></button>
      {onEmptyStudy && <button type="button" disabled={busy} onClick={onEmptyStudy}><FilePlus2 /><span>New empty study</span></button>}
    </div>
    <div className="welcome-secondary-actions">
      {onExample && <button disabled={busy} onClick={onExample}>Try a synthetic example</button>}
      <button aria-label="More opening options" className="welcome-options-toggle" disabled={busy} aria-expanded={optionsOpen} aria-controls="welcome-opening-options" onClick={() => setOptionsOpen((open) => !open)}>More sources <ChevronDown /></button>
    </div>
    <div className={`welcome-options-reveal${optionsOpen ? " is-open" : ""}`} id="welcome-opening-options" inert={!optionsOpen}>
      <div><div className="welcome-options-content">
        <button className="welcome-source-option" aria-label="DICOM series" disabled={busy} onClick={() => onOpen("dicom")}><ScanLine /><span><strong>DICOM series</strong><small>Medical image series</small></span></button>
        <button className="welcome-source-option" aria-label="OME-Zarr store" disabled={busy} onClick={() => onOpen("ome_zarr")}><Boxes /><span><strong>OME-Zarr store</strong><small>Multiscale array store</small></span></button>
        <button className="welcome-source-option" aria-label="Open .loci-project" disabled={busy} onClick={onLegacy}><ArchiveRestore /><span><strong>Loci project</strong><small>Import an earlier workspace</small></span></button>
      </div></div>
    </div>
    {onConvert && <button type="button" className="welcome-source-option welcome-convert" disabled={busy}
      onClick={onConvert} aria-label="Convert vendor images" aria-describedby="welcome-convert-study">
      <ArrowLeftRight aria-hidden="true" />
      <span><strong>Convert vendor images</strong>
        <small id="welcome-convert-study">Create a study from CZI, LIF or ND2</small></span>
      <ChevronRight aria-hidden="true" />
    </button>}
    </section>
    <div className="welcome-researcher-panels">
      <section className="recent-sessions" aria-labelledby="recent-work-heading">
        <header>
          <h2 id="recent-work-heading">Recent work</h2>
          {recent.status === "ready" && (filtering
            ? <span className="recent-match-count" role="status">{visibleRecent.length} of {recent.entries.length}</span>
            : recent.entries.length > 5 && <button type="button" disabled={busy} aria-expanded={showAllRecent}
              aria-controls={recentListId} onClick={() => setShowAllRecent(shown => !shown)}>
              {showAllRecent ? "Show fewer" : "View all"}<ChevronDown aria-hidden="true" />
            </button>)}
        </header>
        {recent.status === "ready" && (recent.entries.length > 5 || recentQuery) &&
          <label className="recent-search">
            <Search aria-hidden="true" />
            <input type="search" aria-label="Search recent work" placeholder="Search all recent titles"
              className="interface-field" value={recentQuery} disabled={busy} aria-controls={recentListId}
              onChange={event => setRecentQuery(event.target.value)}
              onKeyDown={event => {
                if (event.key === "Escape" && !event.nativeEvent.isComposing && recentQuery) {
                  event.preventDefault();
                  setRecentQuery("");
                }
              }} />
          </label>}
        {recent.status === "loading" ? <div className="recent-empty" role="status">Loading recent work…</div>
          : recent.status === "unavailable" ? <div className="recent-empty"><span role={api.recoveryList ? "alert" : undefined}>{recent.message}</span>
            {api.recoveryList && <button type="button" aria-label="Retry Recent work" disabled={busy} onClick={() => {
              setRecentAttempt(n => n + 1); onRetryRecent?.();
            }}>Retry</button>}
          </div>
          : recent.entries.length === 0 ? <div id={recentListId} className="recent-empty">
            <span>No recent work yet</span>
            {api.openDropped && <small>{onOpenData ? "Drop images or instrument exports to begin." : "Drop images anywhere to begin."}</small>}
          </div>
          : !visibleRecent.length ? <div className="recent-empty" id={recentListId}>No matching titles</div>
          : <div className="recent-list" id={recentListId} data-help-group="side">
            {visibleRecent.map((item, index) => {
              const updated = updatedLabel(item.updatedAt);
              const details = recentListId + "-" + index;
              const earlier = item.status === "recoverable" && item.canKeep &&
                !(state.status === "recoverable" && state.canKeep && state.sessionId === item.sessionId);
              return <div key={item.sessionId}>
                <button aria-label={earlier ? `Open earlier local copy of ${item.title}` : item.title}
                  aria-describedby={details} title={[item.title, updated].filter(Boolean).join(", ")}
                  disabled={busy || (item.status !== "ready" && !earlier) || !api.recoveryKeep}
                  onClick={() => void keep(item.sessionId, earlier)}>
                  <span>{item.title}</span>
                  <small id={details}>
                    <span>{item.storage === "managed" ? "Autosaved session" : "Saved study"}{item.status === "recoverable" ? ", unavailable" : ""}</span>
                    {updated && <time dateTime={item.updatedAt}>{updated}</time>}
                  </small>
                  {earlier && <span className="recent-open-copy">Open earlier local copy</span>}
                </button>
                {item.canDiscard && <button className="recent-discard" disabled={busy} aria-label={`Discard ${item.title}`}
                  title="Discard this session. You can undo this." onClick={() => {
                    void api.recoveryDiscard?.(item.sessionId).then(receipt => setUndo(receipt.undoToken)).catch(error => onError(error.message));
                  }}><X /></button>}
              </div>;
            })}
          </div>}
      </section>
    </div>
    </div>
    {undo && <div role="status">Session discarded. <button disabled={busy} onClick={() => {
      void api.recoveryUndo?.(undo).then(async () => { setUndo(null); onRecovery(await api.getSnapshot()); }).catch((error) => onError(error.message));
    }}>Undo</button></div>}
  </div>;
}
