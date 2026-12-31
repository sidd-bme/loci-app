import {
  ArrowLeft,
  ArrowRight,
  BookOpen,
  ChevronRight,
  ExternalLink,
  PanelLeft,
  Search,
  X,
} from "lucide-react";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import guide from "../../../docs/USING_LOCI.md?raw";
import trainingGuide from "../../../docs/TRAIN_AND_ADAPT.md?raw";
import workbench from "../../../engine/src/loci_engine/workbench_guide.json";
import type { UpdateState } from "../shared/update-api";
import type { WorkbenchTab } from "./workbench-discovery";
import type { GuideTask } from "./user-guide-tasks";
import {
  parseGuide,
  withTrainingGuide,
  resolveGuideTarget,
  safeLink,
  searchGuide,
  slug,
  splitHighlight,
  taskGroups,
  taskSections,
} from "./user-guide-model";
import "./UserGuideDialog.css";

const { sections: chapters, groups } = parseGuide(withTrainingGuide(guide, trainingGuide));
const sections = [...taskSections, ...chapters];
const COMPACT_BREAKPOINT = "(max-width: 820px)";

function readIsCompact(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia(COMPACT_BREAKPOINT).matches
    : false;
}

/** Render the bundled, repository-owned manual as text and JSX, never raw HTML. */
export function guideInline(text: string): ReactNode[] {
  return text
    .split(/(\*\*[^*]+\*\*|\*[^*\n]+\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g)
    .map((part, index) => {
      if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
        return <strong key={index}>{part.slice(2, -2)}</strong>;
      }
      if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
        return <em key={index}>{part.slice(1, -1)}</em>;
      }
      if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
        return <code key={index}>{part.slice(1, -1)}</code>;
      }
      const link = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(part);
      if (link) {
        const href = safeLink(link[2]);
        if (!href) return link[1];
        const internal = href.startsWith("#");
        return (
          <a
            key={index}
            href={href}
            className={internal ? undefined : "manual-external-link"}
            target={internal ? undefined : "_blank"}
            rel={internal ? undefined : "noreferrer"}
          >
            {link[1]}
            {!internal && <ExternalLink size={12} strokeWidth={1.75} aria-hidden="true" />}
          </a>
        );
      }
      return part;
    });
}

function HighlightText({ text, terms }: { text: string; terms: string[] }) {
  const parts = splitHighlight(text, terms);
  return (
    <>
      {parts.map((part, index) => (part.match ? <mark key={index}>{part.text}</mark> : part.text))}
    </>
  );
}

export function GuideBody({ text }: { text: string }) {
  const lines = text.split("\n");
  const blocks: ReactNode[] = [];
  for (let index = 0; index < lines.length; ) {
    if (!lines[index].trim()) {
      index++;
      continue;
    }
    const key = index;
    if (lines[index].startsWith("```")) {
      const content: string[] = [];
      index++;
      while (index < lines.length && !lines[index].startsWith("```")) content.push(lines[index++]);
      index++;
      blocks.push(
        <pre key={key}>
          <code>{content.join("\n")}</code>
        </pre>,
      );
      continue;
    }
    if (lines[index].startsWith("### ")) {
      const heading = lines[index++].slice(4).trim();
      blocks.push(
        <h3 key={key} id={`manual-${slug(heading)}`} tabIndex={-1}>
          {guideInline(heading)}
        </h3>,
      );
      continue;
    }
    if (lines[index].startsWith("#### ")) {
      const heading = lines[index++].slice(5).trim();
      blocks.push(
        <h4 key={key} id={`manual-${slug(heading)}`} tabIndex={-1}>
          {guideInline(heading)}
        </h4>,
      );
      continue;
    }
    if (lines[index].startsWith(">")) {
      const paragraphs: string[][] = [[]];
      while (index < lines.length && lines[index].startsWith(">")) {
        const line = lines[index++].replace(/^>\s?/, "").trim();
        if (!line) {
          if (paragraphs[paragraphs.length - 1].length > 0) paragraphs.push([]);
        } else {
          paragraphs[paragraphs.length - 1].push(line);
        }
      }
      blocks.push(
        <aside className="manual-callout" key={key}>
          {paragraphs
            .filter((paragraph) => paragraph.length > 0)
            .map((paragraph, pIndex) => (
              <p key={pIndex}>{guideInline(paragraph.join(" "))}</p>
            ))}
        </aside>,
      );
      continue;
    }
    if (lines[index].startsWith("|")) {
      const rows: string[][] = [];
      while (index < lines.length && lines[index].startsWith("|")) {
        const row = lines[index++]
          .trim()
          .replace(/^\||\|$/g, "")
          .split("|")
          .map((cell) => cell.trim());
        if (!row.every((cell) => /^:?-+:?$/.test(cell))) rows.push(row);
      }
      blocks.push(
        <div className="manual-table" key={key}>
          <table>
            <thead>
              <tr>
                {rows[0]?.map((cell, cellIndex) => (
                  <th key={cellIndex} scope="col">
                    {guideInline(cell)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.slice(1).map((row, rowIndex) => (
                <tr key={rowIndex}>
                  {row.map((cell, cellIndex) => (
                    <td key={cellIndex}>{guideInline(cell)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (/^[-*] /.test(lines[index]) || /^\d+\. /.test(lines[index])) {
      const ordered = /^\d+\. /.test(lines[index]);
      const items: ReactNode[] = [];
      const pattern = ordered ? /^\d+\. / : /^[-*] /;
      while (index < lines.length && pattern.test(lines[index])) {
        const itemKey = index;
        let content = lines[index++].replace(pattern, "");
        const subItems: string[] = [];
        while (index < lines.length && /^  +\S/.test(lines[index])) {
          const line = lines[index++];
          if (/^  +[-*] /.test(line)) {
            subItems.push(line.replace(/^  +[-*] /, "").trim());
          } else if (subItems.length > 0) {
            subItems[subItems.length - 1] += ` ${line.trim()}`;
          } else {
            content += ` ${line.trim()}`;
          }
        }
        items.push(
          <li key={itemKey}>
            {guideInline(content)}
            {subItems.length > 0 && (
              <ul>
                {subItems.map((sub, subIndex) => (
                  <li key={subIndex}>{guideInline(sub)}</li>
                ))}
              </ul>
            )}
          </li>,
        );
      }
      blocks.push(ordered ? <ol key={key}>{items}</ol> : <ul key={key}>{items}</ul>);
      continue;
    }
    const content: string[] = [];
    while (
      index < lines.length &&
      lines[index].trim() &&
      !/^(#{3,4} |\||>|[-*] |\d+\. |```)/.test(lines[index])
    ) {
      content.push(lines[index++].trim());
    }
    blocks.push(<p key={key}>{guideInline(content.join(" "))}</p>);
  }
  return <>{blocks}</>;
}

function ManualVersion() {
  const [installed, setInstalled] = useState("");
  useEffect(() => {
    let mounted = true;
    // Only the local snapshot. Opening the manual never initiates an update check.
    window.lociUpdates?.getState().then(({ installedVersion, installedBuild }: UpdateState) => {
      if (mounted) setInstalled(`Loci ${installedVersion}${installedBuild === null ? "" : ` (build ${installedBuild})`}`);
    }).catch(() => { /* The guide is also available in windows without update access. */ });
    return () => { mounted = false; };
  }, []);
  return <span className="manual-version">{installed || "Bundled with this installation"}</span>;
}

function TaskDirectory() {
  return (
    <div className="manual-task-directory manual-prose">
      <p>Choose a task for a short walkthrough, or search for a tool, shortcut or problem.</p>
      <nav aria-label="Guide tasks">
        {taskGroups.map((group) => (
          <div key={group.id}>
            <h3>{group.title}</h3>
            {group.tasks.map((task) => (
              <a key={task.id} href={`#manual-${task.id}`}>{task.title}</a>
            ))}
          </div>
        ))}
      </nav>
    </div>
  );
}

type OpenTool = (tab: WorkbenchTab) => void;

function TaskInstructions({ task, onOpenTool }: { task: GuideTask; onOpenTool?: OpenTool }) {
  const tab = task.tool;
  return (
    <>
      <p>{guideInline(task.start)}</p>
      {tab && onOpenTool && (
        <button type="button" className="button" onClick={() => onOpenTool(tab)}>
          Open {workbench.tools[tab].label} <ArrowRight size={15} aria-hidden="true" />
        </button>
      )}
      <h3>What to expect</h3>
      <p>{guideInline(task.result)}</p>
      <h3>{task.problem}</h3>
      <p>{guideInline(task.recovery)}</p>
      <nav className="manual-task-details" aria-label="Detailed instructions">
        {task.details.map((target) => {
          const resolved = resolveGuideTarget(chapters, target);
          if (!resolved) return null;
          const heading = resolved.section.headings.find((item) => item.id === target);
          return <a key={target} href={`#manual-${target}`}>{heading?.title ?? resolved.section.title}</a>;
        })}
      </nav>
    </>
  );
}

type HistoryEntry = {
  sectionId: string;
  headingId: string | null;
  scrollTop?: number;
  returnLink?: string;
  search?: { query: string; index: number; scrollTop: number };
};

function resolveInitialEntry(initialSection?: string): HistoryEntry {
  const resolved = resolveGuideTarget(sections, initialSection);
  if (resolved) return { sectionId: resolved.section.id, headingId: resolved.headingId };
  return { sectionId: "welcome", headingId: null };
}

export default function UserGuideDialog({
  onClose,
  initialSection,
  onOpenTool,
}: {
  onClose: () => void;
  initialSection?: string;
  /** Supply only where the host can navigate the active workbench. No tool runs automatically. */
  onOpenTool?: OpenTool;
}) {
  const [query, setQuery] = useState("");
  const [history, setHistory] = useState<{ entries: HistoryEntry[]; index: number }>(() => ({
    entries: [resolveInitialEntry(initialSection)],
    index: 0,
  }));
  const [destination, setDestination] = useState<HistoryEntry | null>(() => {
    const entry = resolveInitialEntry(initialSection);
    return entry.headingId ? entry : null;
  });
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(
    () => resolveInitialEntry(initialSection).headingId,
  );
  const [activeSearchIndex, setActiveSearchIndex] = useState(-1);
  const [isCompact, setIsCompact] = useState(readIsCompact);
  const [contentsOpen, setContentsOpen] = useState(() => !readIsCompact());

  const panel = useRef<HTMLDialogElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  const search = useRef<HTMLInputElement>(null);
  const article = useRef<HTMLElement>(null);
  const readingPosition = useRef(0);
  const contentsToggle = useRef<HTMLButtonElement>(null);
  const contentsNavId = useId();
  const searchResultsId = useId();

  const currentEntry = history.entries[history.index] ?? { sectionId: "welcome", headingId: null };
  const active = currentEntry.sectionId;
  const terms = useMemo(() => query.trim().toLowerCase().split(/\s+/).filter(Boolean), [query]);
  const searchMatches = useMemo(() => searchGuide(sections, query), [query]);
  const current = sections.find((section) => section.id === active) ?? chapters[0];
  const sequence = current.task ? taskSections : chapters;
  const currentIndex = sequence.indexOf(current);
  const headings = current.headings;
  const canGoBack = history.index > 0;
  const canGoForward = history.index < history.entries.length - 1;
  const activeHeading = headings.find((heading) => heading.id === activeHeadingId) ?? null;

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(COMPACT_BREAKPOINT);
    const update = () => {
      setIsCompact(media.matches);
      setContentsOpen(!media.matches);
    };
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, []);

  // A search is a temporary view over the current article. Only choosing a
  // destination records it, so typing never fills the reading history.
  const changeQuery = (value: string) => {
    if (!terms.length) readingPosition.current = article.current?.scrollTop ?? 0;
    setDestination(null);
    setQuery(value);
    setActiveSearchIndex(-1);
    if (isCompact && value.trim()) setContentsOpen(false);
  };

  const snapshot = (chosenId?: string): HistoryEntry => {
    const scrollTop = article.current?.scrollTop ?? 0;
    const focused = document.activeElement;
    const returnLink = focused instanceof HTMLAnchorElement && article.current?.contains(focused)
      ? focused.getAttribute("href") ?? undefined
      : undefined;
    const index = chosenId ? searchMatches.findIndex((match) => match.section.id === chosenId) : -1;
    return {
      sectionId: active,
      headingId: currentEntry.headingId,
      returnLink,
      scrollTop: terms.length ? readingPosition.current : scrollTop,
      search: terms.length ? { query, index: index < 0 ? activeSearchIndex : index, scrollTop } : undefined,
    };
  };

  const visit = (entry: HistoryEntry) => {
    if (entry.search) readingPosition.current = entry.scrollTop ?? 0;
    setQuery(entry.search?.query ?? "");
    setActiveSearchIndex(entry.search?.index ?? -1);
    setActiveHeadingId(entry.headingId);
    setDestination(entry);
    if (isCompact) setContentsOpen(false);
  };

  const openTopic = (id: string) => {
    const resolved = resolveGuideTarget(sections, id);
    if (!resolved) return;
    const next = { sectionId: resolved.section.id, headingId: resolved.headingId };
    if (terms.length || active !== next.sectionId || currentEntry.headingId !== next.headingId) {
      const entries = [...history.entries.slice(0, history.index), snapshot(next.sectionId), next].slice(-40);
      setHistory({ entries, index: entries.length - 1 });
    }
    visit(next);
  };

  const stepHistory = (direction: -1 | 1) => {
    const index = history.index + direction;
    const target = history.entries[index];
    if (!target) return;
    const entries = history.entries.slice();
    entries[history.index] = snapshot();
    setHistory({ entries, index });
    visit(target);
  };

  const priorEntry = useRef(initialSection);
  useEffect(() => {
    if (priorEntry.current === initialSection) return;
    priorEntry.current = initialSection;
    const entry = resolveInitialEntry(initialSection);
    openTopic(entry.headingId ?? entry.sectionId);
  }, [initialSection, openTopic]);

  useEffect(() => {
    const scroller = article.current;
    if (!scroller || terms.length > 0 || headings.length < 2) return;
    const syncOutline = () => {
      const top = scroller.getBoundingClientRect().top + 40;
      let reached: string | null = null;
      for (const heading of headings) {
        const node = document.getElementById(`manual-${heading.id}`);
        if (node && node.getBoundingClientRect().top <= top) reached = heading.id;
      }
      setActiveHeadingId(reached);
    };
    scroller.addEventListener("scroll", syncOutline, { passive: true });
    return () => scroller.removeEventListener("scroll", syncOutline);
  }, [active, headings, terms.length]);

  const historyNavRef = useRef(stepHistory);
  historyNavRef.current = stepHistory;

  const dismissStep = () => {
    if (query) {
      changeQuery("");
      search.current?.focus({ preventScroll: true });
    } else if (isCompact && contentsOpen) {
      setContentsOpen(false);
      contentsToggle.current?.focus({ preventScroll: true });
    } else {
      close.current();
    }
  };
  const dismissRef = useRef(dismissStep);
  dismissRef.current = dismissStep;

  useLayoutEffect(() => {
    const shell = panel.current;
    if (!shell) return;
    const prior = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    if (typeof shell.showModal === "function") {
      if (!shell.open) shell.showModal();
    } else {
      shell.setAttribute("open", "");
    }
    search.current?.focus({ preventScroll: true });
    return () => {
      if (typeof shell.close === "function") {
        if (shell.open) shell.close();
      } else {
        shell.removeAttribute("open");
      }
      if (prior?.isConnected) prior.focus({ preventScroll: true });
    };
  }, []);

  useLayoutEffect(() => {
    const scroller = article.current;
    if (!scroller) return;
    if (!destination) {
      scroller.scrollTop = query.trim() ? 0 : readingPosition.current;
      return;
    }
    if (destination.search) {
      scroller.scrollTop = destination.search.scrollTop;
      search.current?.focus({ preventScroll: true });
    } else {
      const heading = document.getElementById(`manual-${destination.headingId ?? destination.sectionId}`);
      const returnLink = destination.returnLink
        ? [...scroller.querySelectorAll("a")].find((a) => a.getAttribute("href") === destination.returnLink)
        : null;
      if (destination.scrollTop !== undefined || !destination.headingId) {
        scroller.scrollTop = destination.scrollTop ?? 0;
      } else {
        heading?.scrollIntoView?.({ block: "start" });
      }
      (returnLink ?? heading)?.focus({ preventScroll: true });
    }
  }, [query, destination]);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        event.preventDefault();
        dismissRef.current();
        return;
      }
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.shiftKey &&
        !event.altKey &&
        event.key.toLowerCase() === "f"
      ) {
        event.preventDefault();
        search.current?.focus();
        search.current?.select();
        return;
      }
      if (
        event.key === "/" &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        document.activeElement !== search.current &&
        !(document.activeElement instanceof HTMLInputElement || document.activeElement instanceof HTMLTextAreaElement)
      ) {
        event.preventDefault();
        search.current?.focus();
        return;
      }
      if (
        event.altKey &&
        !event.metaKey &&
        !event.ctrlKey &&
        (event.key === "ArrowLeft" || event.key === "ArrowRight")
      ) {
        event.preventDefault();
        historyNavRef.current(event.key === "ArrowLeft" ? -1 : 1);
        return;
      }
      if (event.key === "Tab") {
        const nodes = [
          ...(panel.current?.querySelectorAll<HTMLElement>(
            "button:not(:disabled),input:not(:disabled),a[href],[tabindex='0']",
          ) ?? []),
        ]
          .filter(
            (node) =>
              node.tabIndex >= 0 &&
              !node.closest("[hidden],[inert]") &&
              getComputedStyle(node).display !== "none" &&
              getComputedStyle(node).visibility !== "hidden",
          )
          .sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
        if (!nodes.length) return;
        if (event.shiftKey && document.activeElement === nodes[0]) {
          event.preventDefault();
          nodes.at(-1)?.focus();
        } else if (!event.shiftKey && document.activeElement === nodes.at(-1)) {
          event.preventDefault();
          nodes[0]?.focus();
        }
      }
    };
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
    };
  }, []);

  const onSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Escape" && query) {
      event.preventDefault();
      event.stopPropagation();
      changeQuery("");
      return;
    }
    if (!terms.length || !searchMatches.length) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const index = event.key === "ArrowDown"
        ? (activeSearchIndex + 1) % searchMatches.length
        : activeSearchIndex <= 0 ? searchMatches.length - 1 : activeSearchIndex - 1;
      setActiveSearchIndex(index);
      document.getElementById(`${searchResultsId}-${index}`)?.scrollIntoView?.({ block: "nearest" });
    } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
      const chosen = searchMatches[activeSearchIndex >= 0 ? activeSearchIndex : 0];
      if (chosen) {
        event.preventDefault();
        openTopic(chosen.target?.id ?? chosen.section.id);
      }
    }
  };

  const sidebarVisible = contentsOpen;
  const hasOutline = !terms.length && headings.length > 1;

  return (
    <dialog
      ref={panel}
      role="dialog"
      aria-modal="true"
      aria-labelledby="user-guide-title"
      className={`user-guide-dialog${sidebarVisible ? " is-contents-open" : " is-contents-closed"}${isCompact ? " is-compact" : ""}`}
      onCancel={(event) => {
        event.preventDefault();
        dismissRef.current();
      }}
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="manual-shell">
        <header className="dialog-header manual-header">
          <div className="manual-header-left">
            <button
              ref={contentsToggle}
              type="button"
              className="manual-icon-btn"
              aria-label={sidebarVisible ? "Hide manual contents" : "Show manual contents"}
              aria-expanded={sidebarVisible}
              aria-controls={contentsNavId}
              title={sidebarVisible ? "Hide contents" : "Show contents"}
              onClick={() => setContentsOpen((open) => !open)}
            >
              <PanelLeft size={16} strokeWidth={1.75} aria-hidden="true" />
            </button>
            <div className="manual-history" role="group" aria-label="Reading history">
              <button
                type="button"
                className="manual-icon-btn"
                aria-label="Back to previous topic"
                aria-keyshortcuts="Alt+ArrowLeft"
                title="Back (Alt+←)"
                disabled={!canGoBack}
                onClick={() => stepHistory(-1)}
              >
                <ArrowLeft size={15} strokeWidth={1.75} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="manual-icon-btn"
                aria-label="Forward to next topic"
                aria-keyshortcuts="Alt+ArrowRight"
                title="Forward (Alt+→)"
                disabled={!canGoForward}
                onClick={() => stepHistory(1)}
              >
                <ArrowRight size={15} strokeWidth={1.75} aria-hidden="true" />
              </button>
            </div>
            <div className="manual-title">
              <h2 id="user-guide-title">
                <BookOpen size={18} strokeWidth={1.65} aria-hidden="true" />
                User manual
              </h2>
              <ManualVersion />
            </div>
          </div>

          <label className="manual-search">
            <Search size={15} strokeWidth={1.75} aria-hidden="true" />
            <input
              ref={search}
              type="search"
              aria-label="Search user manual"
              aria-description="Use the up and down arrows to choose a result, Enter to open it and Escape to clear the search."
              aria-controls={terms.length ? searchResultsId : undefined}
              placeholder="Search topics, tools, or shortcuts…"
              value={query}
              onChange={(event) => changeQuery(event.target.value)}
              onKeyDown={onSearchKeyDown}
            />
            {query ? (
              <button
                type="button"
                className="manual-search-clear"
                aria-label="Clear manual search"
                onClick={() => {
                  changeQuery("");
                  search.current?.focus();
                }}
              >
                <X size={14} aria-hidden="true" />
              </button>
            ) : (
              <kbd className="manual-search-hint" aria-hidden="true">
                /
              </kbd>
            )}
          </label>

          <button
            type="button"
            className="button button-quiet icon-button manual-close"
            aria-label="Close user manual"
            onClick={onClose}
          >
            <X size={18} aria-hidden="true" />
          </button>
        </header>

        <div className="manual-layout">
          {isCompact && sidebarVisible && (
            <div
              className="manual-drawer-scrim"
              aria-hidden="true"
              onMouseDown={() => setContentsOpen(false)}
            />
          )}
          <aside
            id={contentsNavId}
            className="manual-sidebar"
            hidden={!sidebarVisible}
            aria-label="Manual navigation"
          >
            <nav aria-label="Manual contents">
              {groups.map((group) => (
                <div className="manual-nav-group" key={group.id}>
                  <div className="manual-nav-group-label">{group.label}</div>
                  <div className="manual-nav-group-list">
                    {group.sections.map((section) => (
                      <button
                        type="button"
                        key={section.id}
                        aria-current={!terms.length && active === section.id ? "page" : undefined}
                        onClick={() => openTopic(section.id)}
                      >
                        {section.id === "welcome" ? "Welcome & task index" : section.title}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </nav>
            <p className="manual-offline">Available offline with F1</p>
          </aside>

          <article
            ref={article}
            className="manual-article"
            aria-label="Loci user manual"
            inert={isCompact && sidebarVisible}
            tabIndex={0}
            onClick={(event) => {
              const target =
                event.target instanceof Element
                  ? event.target.closest<HTMLAnchorElement>("a[href^='#manual-']")
                  : null;
              if (target) {
                event.preventDefault();
                openTopic(target.getAttribute("href")!.slice("#manual-".length));
              }
            }}
          >
            {terms.length ? (
              <div className="manual-results" id={searchResultsId}>
                <h2>Search the manual</h2>
                <p role="status">
                  {searchMatches.length
                    ? `${searchMatches.length} matching ${searchMatches.length === 1 ? "topic" : "topics"}`
                    : "No matching section. Try a tool name such as “histogram”, “batch”, “MPR”, or “recovery”."}
                  {activeSearchIndex >= 0 && ` (${activeSearchIndex + 1}. ${searchMatches[activeSearchIndex].target?.title ?? searchMatches[activeSearchIndex].section.title})`}
                </p>
                <ul className="manual-result-list">
                  {searchMatches.map((match, index) => (
                    <li
                      key={match.section.id}
                      id={`${searchResultsId}-${index}`}
                      className={index === activeSearchIndex ? "is-highlighted" : undefined}
                    >
                      <button
                        type="button"
                        className="manual-result-card"
                        onClick={() => openTopic(match.target?.id ?? match.section.id)}
                      >
                        <span className="manual-result-group">{match.target ? match.section.title : match.section.groupLabel}</span>
                        <strong>
                          <HighlightText text={match.target?.title ?? match.section.title} terms={terms} />
                        </strong>
                        <span className="manual-result-excerpt">
                          <HighlightText text={match.excerpt} terms={terms} />
                        </span>
                        <span className="manual-result-action">
                          {match.section.task ? "View task" : "Read topic"}
                          <ArrowRight size={14} aria-hidden="true" />
                        </span>
                      </button>
                      {match.matchedHeadings.length > 0 && (
                        <div className="manual-result-subheadings" aria-label={`Matching sections in ${match.section.title}`}>
                          {match.matchedHeadings.map((heading) => (
                            <button
                              type="button"
                              key={heading.id}
                              className="manual-result-chip"
                              onClick={() => openTopic(heading.id)}
                            >
                              <HighlightText text={heading.title} terms={terms} />
                            </button>
                          ))}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <div className={`manual-article-shell${hasOutline ? " has-outline" : ""}`}>
                <div className="manual-article-header">
                  <nav className="manual-breadcrumb" aria-label="Breadcrumb">
                    <button
                      type="button"
                      onClick={() => openTopic("welcome")}
                      disabled={current.id === "welcome" && !activeHeading}
                    >
                      {current.task ? "All tasks" : "User manual"}
                    </button>
                    <ChevronRight size={13} aria-hidden="true" />
                    <span className="manual-breadcrumb-group">{current.groupLabel}</span>
                    <ChevronRight size={13} aria-hidden="true" />
                    <button
                      type="button"
                      className="manual-breadcrumb-current"
                      aria-current={!activeHeading ? "page" : undefined}
                      onClick={() => openTopic(current.id)}
                    >
                      {current.title}
                    </button>
                    {activeHeading && (
                      <>
                        <ChevronRight size={13} aria-hidden="true" />
                        <span className="manual-breadcrumb-sub" aria-current="location">
                          {activeHeading.title}
                        </span>
                      </>
                    )}
                  </nav>

                  <h2 id={`manual-${current.id}`} tabIndex={-1}>
                    {current.title}
                  </h2>
                </div>

                {active === "welcome" && <TaskDirectory />}
                {hasOutline && (
                  <nav className="manual-on-page" aria-label="On this page">
                    <span>On this page</span>
                    <div className="manual-on-page-links">
                      {headings.map((heading) => (
                        <a
                          key={heading.id}
                          href={`#manual-${heading.id}`}
                          aria-current={activeHeadingId === heading.id ? "location" : undefined}
                        >
                          {heading.title}
                        </a>
                      ))}
                    </div>
                  </nav>
                )}

                <div className="manual-article-body">
                  <section aria-labelledby={`manual-${current.id}`} className="manual-prose">
                    {current.task ? (
                      <TaskInstructions
                        task={current.task}
                        onOpenTool={onOpenTool && ((tab) => { onClose(); onOpenTool(tab); })}
                      />
                    ) : <GuideBody text={current.body} />}
                  </section>

                  <nav className="manual-pagination" aria-label="Adjacent topics">
                    <div>
                      {currentIndex > 0 && (
                        <button
                          type="button"
                          onClick={() => openTopic(sequence[currentIndex - 1].id)}
                        >
                          <ArrowLeft size={16} aria-hidden="true" />
                          <span>
                            <small>Previous</small> {sequence[currentIndex - 1].title}
                          </span>
                        </button>
                      )}
                    </div>
                    <div>
                      {currentIndex < sequence.length - 1 && (
                        <button
                          type="button"
                          onClick={() => openTopic(sequence[currentIndex + 1].id)}
                        >
                          <span>
                            <small>Next</small> {sequence[currentIndex + 1].title}
                          </span>
                          <ArrowRight size={16} aria-hidden="true" />
                        </button>
                      )}
                    </div>
                  </nav>
                </div>
              </div>
            )}
          </article>
        </div>
      </div>
    </dialog>
  );
}
