// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ManagedSessionState, ResearchDesktopApi, ResearchSource } from "../shared/research-contracts";
import type { SetupChoice } from "../shared/setup";
import { ImageWelcome, WorkbenchTools } from "./WorkbenchChrome";

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

function welcome(recent: Array<Record<string, unknown>> = [],
  presentation: { dragActive?: boolean; busy?: boolean; state?: ManagedSessionState } = {},
  readList = vi.fn(async () => recent)) {
  const onMolecular = vi.fn(), onExample = vi.fn(), onOpen = vi.fn(), onStudy = vi.fn(), onLegacy = vi.fn(), onEmptyStudy = vi.fn(), onConvert = vi.fn(), onRecovery = vi.fn();
  const onCytometry = vi.fn();
  const api = {
    recoveryList: readList,
    recoveryKeep: vi.fn(),
  } as unknown as ResearchDesktopApi;
  const view = render(<ImageWelcome api={api} state={{ status: "empty" } as ManagedSessionState}
    onOpen={onOpen} onStudy={onStudy} onLegacy={onLegacy} onEmptyStudy={onEmptyStudy} onConvert={onConvert}
    onError={vi.fn()} onRecovery={onRecovery} onExample={onExample} onMolecular={onMolecular} onCytometry={onCytometry} {...presentation} />);
  return { ...view, onCytometry, onMolecular, onOpen, onStudy, onLegacy, onEmptyStudy, onRecovery, onExample, onConvert, api };
}

describe("image-first welcome", () => {
  it("identifies an earlier local copy and never opens it as the latest saved work", async () => {
    const entry = {
      sessionId: "earlier", title: "Acini", status: "recoverable", storage: "saved",
      saved: true, reason: "saved-study-missing", canDiscard: true, canKeep: true,
    } as const;
    const recent = welcome([entry]);
    const copy = await screen.findByRole("button", { name: "Open earlier local copy of Acini" });
    expect(copy).toHaveAccessibleDescription(/unavailable/i);
    expect(copy).toHaveTextContent("Open earlier local copy");
    expect(recent.api.recoveryKeep).not.toHaveBeenCalled();
    fireEvent.click(copy);
    expect(recent.api.recoveryKeep).toHaveBeenCalledWith("earlier", "earlier");
    await waitFor(() => expect(recent.onRecovery).toHaveBeenCalledTimes(1));
    recent.unmount();

    const active = welcome([entry], { state: entry });
    expect(screen.getByText(/may be missing/i)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "Locate study" }));
    expect(active.onStudy).toHaveBeenCalledOnce();
    expect(active.api.recoveryKeep).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Open earlier local copy" }));
    expect(active.api.recoveryKeep).toHaveBeenCalledWith("earlier", "earlier");
    await waitFor(() => expect(active.onRecovery).toHaveBeenCalledTimes(1));
  });

  it("offers an optional offline example without blocking normal opening", () => {
    const { onExample, onOpen } = welcome();
    fireEvent.click(screen.getByRole("button", { name: "Try a synthetic example" }));
    expect(onExample).toHaveBeenCalledOnce();
    expect(screen.getByRole("button", { name: "Try a synthetic example" })).toBeVisible();
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("keeps the main entry and reveals optional formats without remounting it", async () => {
    const { onCytometry, onMolecular, onOpen, onStudy, onLegacy, onEmptyStudy, onConvert, api } = welcome();
    await waitFor(() => expect(api.recoveryList).toHaveBeenCalled());
    const primary = screen.getByRole("button", { name: "Open images" });
    const options = screen.getByRole("button", { name: "More opening options" });
    const region = document.getElementById(options.getAttribute("aria-controls")!)!;
    expect(region).toHaveAttribute("inert");
    fireEvent.click(primary);
    expect(onOpen).toHaveBeenCalledWith();
    fireEvent.click(screen.getByRole("button", { name: "Open folder" }));
    expect(onOpen).toHaveBeenLastCalledWith("folder");
    fireEvent.click(screen.getByRole("button", { name: "Open study" }));
    expect(onStudy).toHaveBeenCalledOnce();
    const create = screen.getByRole("button", { name: "New empty study" });
    expect(region).not.toContainElement(create);
    const molecular = screen.getByRole("button", { name: "Open molecular data" });
    expect(region).not.toContainElement(molecular);
    expect(molecular).toHaveAccessibleDescription("AnnData, Xenium or Visium HD");
    fireEvent.click(molecular);
    expect(onMolecular).toHaveBeenCalledOnce();
    const fcs = screen.getByRole("button", { name: "Open FCS" });
    expect(molecular.nextElementSibling).toBe(fcs);
    expect(fcs).toHaveAccessibleDescription("Flow cytometry samples and gates");
    fireEvent.click(fcs);
    expect(onCytometry).toHaveBeenCalledOnce();
    const conversion = screen.getByRole("button", { name: "Convert vendor images" });
    expect(region).not.toContainElement(conversion);
    expect(conversion).toHaveAccessibleDescription("Create a study from CZI, LIF or ND2");
    fireEvent.click(create);
    expect(onEmptyStudy).toHaveBeenCalledOnce();
    fireEvent.click(options);
    expect(options).toHaveAttribute("aria-expanded", "true");
    expect(region).not.toHaveAttribute("inert");
    expect(screen.getByRole("button", { name: "Open images" })).toBe(primary);
    fireEvent.click(screen.getByRole("button", { name: "DICOM series" }));
    expect(onOpen).toHaveBeenLastCalledWith("dicom");
    fireEvent.click(screen.getByRole("button", { name: "OME-Zarr store" }));
    expect(onOpen).toHaveBeenLastCalledWith("ome_zarr");
    fireEvent.click(screen.getByRole("button", { name: "Convert vendor images" }));
    expect(onConvert).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Open .loci-project" }));
    expect(onLegacy).toHaveBeenCalledOnce();
    fireEvent.click(options);
    expect(region).toHaveAttribute("inert");
    expect(options).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: "New empty study" })).toBe(create);
  });

  it("keeps the optical pulse keyboard accessible, independent, and bounded", async () => {
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: false })));
    const { container } = welcome();
    const emblem = screen.getByRole("button", { name: "Activate the Loci optical phase pulse" });
    emblem.focus();
    expect(emblem).toHaveFocus();
    fireEvent.click(emblem, { detail: 0 });
    expect(container.querySelectorAll(".welcome-phase-pulse")).toHaveLength(1);
    fireEvent.click(emblem, { detail: 0 });
    fireEvent.click(emblem, { detail: 0 });
    let pulses = container.querySelectorAll(".welcome-phase-pulse");
    expect(pulses).toHaveLength(3);
    const retainedIds = [pulses[0].getAttribute("data-pulse-id"), pulses[2].getAttribute("data-pulse-id")];
    // jsdom lacks AnimationEvent, so React registers the WebKit fallback.
    fireEvent(pulses[1], new Event("webkitAnimationEnd", { bubbles: true }));
    pulses = container.querySelectorAll(".welcome-phase-pulse");
    expect(pulses).toHaveLength(2);
    expect([...pulses].map((pulse) => pulse.getAttribute("data-pulse-id"))).toEqual(retainedIds);
    for (let index = 0; index < 12; index++) fireEvent.click(emblem, { detail: 0 });
    pulses = container.querySelectorAll(".welcome-phase-pulse");
    expect(pulses).toHaveLength(6);
    for (const pulse of pulses) fireEvent(pulse, new Event("webkitAnimationEnd", { bubbles: true }));
    expect(container.querySelectorAll(".welcome-phase-pulse")).toHaveLength(0);
  });

  it("respects reduced motion when the mark is activated", async () => {
    vi.stubGlobal("matchMedia", vi.fn(() => ({ matches: true })));
    const { container, api } = welcome();
    fireEvent.click(screen.getByRole("button", { name: "Activate the Loci optical phase pulse" }));
    await waitFor(() => expect(api.recoveryList).toHaveBeenCalled());
    expect(container.querySelectorAll(".welcome-phase-pulse")).toHaveLength(0);
  });

  it("cleans active propagation when reduced motion is enabled", () => {
    let change: (() => void) | undefined;
    const preference = {
      matches: false,
      addEventListener: vi.fn((_event: string, listener: () => void) => { change = listener; }),
      removeEventListener: vi.fn(),
    };
    vi.stubGlobal("matchMedia", vi.fn(() => preference));
    const { container } = welcome();
    fireEvent.click(screen.getByRole("button", { name: "Activate the Loci optical phase pulse" }));
    expect(container.querySelectorAll(".welcome-phase-pulse")).toHaveLength(1);
    preference.matches = true;
    act(() => change?.());
    expect(container.querySelectorAll(".welcome-phase-pulse")).toHaveLength(0);
  });

  it("shows a truthful drop state and disables opening actions while busy", () => {
    const { onOpen } = welcome([], { dragActive: true, busy: true });
    expect(screen.getByRole("heading", { name: "Drop to open" })).toBeVisible();
    expect(screen.getByText("Release to check and open files.")).toBeVisible();
    const primary = screen.getByRole("button", { name: "Open images" });
    expect(primary).toBeDisabled();
    expect(screen.getByRole("button", { name: "Try a synthetic example" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Convert vendor images" })).toBeDisabled();
    fireEvent.click(primary);
    expect(onOpen).not.toHaveBeenCalled();
  });

  it("keeps the empty history concise without duplicated opening guidance", async () => {
    const { api } = welcome();
    await waitFor(() => expect(api.recoveryList).toHaveBeenCalled());
    expect(screen.getByRole("heading", { name: "Recent work" })).toBeVisible();
    expect(screen.getByText("No recent work yet")).toBeVisible();
    expect(screen.queryByRole("region", { name: "Research tips" })).not.toBeInTheDocument();
    expect(screen.queryByText(/Explore, annotate/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Opened sessions and saved studies/)).not.toBeInTheDocument();
    expect(screen.getAllByRole("button", { name: "Open images" })).toHaveLength(1);
  });

  it("offers a path-free retry after an unknown read failure and only reports empty after a successful read", async () => {
    const readList = vi.fn().mockRejectedValueOnce(new Error("EACCES /private/lab/study")).mockResolvedValue([]);
    const { onStudy } = welcome([], {}, readList);
    expect(await screen.findByRole("alert")).toHaveTextContent("Recent work is unavailable.");
    expect(screen.queryByText(/private|EACCES/)).not.toBeInTheDocument();
    expect(screen.queryByText("No recent work yet")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Open study" }));
    expect(onStudy).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("button", { name: "Retry Recent work" }));
    expect(await screen.findByText("No recent work yet")).toBeVisible();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(readList).toHaveBeenCalledTimes(2);
  });

  it("ignores a late successful read after a newer read reports a damaged registry", async () => {
    let finish!: (rows: []) => void;
    const readList = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockRejectedValue(new Error("Recent work could not be verified. Restore an intact session record and try again."));
    const { rerender, api, onOpen, onStudy, onLegacy, onRecovery } = welcome([], {}, readList);
    expect(screen.getByText("Loading recent work…")).toBeVisible();
    rerender(<ImageWelcome api={api} state={{ status: "empty" }} onOpen={onOpen} onStudy={onStudy}
      onLegacy={onLegacy} onError={vi.fn()} onRecovery={onRecovery} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("Restore an intact session record");
    await act(async () => { finish([]); });
    expect(screen.getByRole("button", { name: "Retry Recent work" })).toBeEnabled();
    expect(screen.queryByText("No recent work yet")).not.toBeInTheDocument();
  });

  it("shows five recent sessions until View all, exposes registry update time, and reopens one", async () => {
    const recent = Array.from({ length: 6 }, (_, index) => ({
      sessionId: `session-${index}`,
      title: `Study ${index}`,
      storage: "managed",
      saved: false,
      status: "ready",
      reason: null,
      canKeep: true,
      canDiscard: false,
      updatedAt: index === 0 ? "2026-09-08T02:30:00.000Z" : undefined,
    }));
    const { api, onRecovery } = welcome(recent);
    vi.mocked(api.recoveryKeep!).mockResolvedValue({ project: { title: "Study 0" } } as never);
    await screen.findByRole("button", { name: /Study 0/ });
    expect(screen.getAllByRole("button", { name: /Study [0-9]/ })).toHaveLength(5);
    expect(screen.getByText(/^Updated /)).toHaveAttribute("datetime", "2026-09-08T02:30:00.000Z");
    fireEvent.click(screen.getByRole("button", { name: "View all" }));
    expect(screen.getAllByRole("button", { name: /Study [0-9]/ })).toHaveLength(6);
    fireEvent.click(screen.getByRole("button", { name: "Show fewer" }));
    expect(screen.getAllByRole("button", { name: /Study [0-9]/ })).toHaveLength(5);
    fireEvent.click(screen.getByRole("button", { name: /Study 0/ }));
    await waitFor(() => expect(api.recoveryKeep).toHaveBeenCalledWith("session-0"));
    await waitFor(() => expect(onRecovery).toHaveBeenCalled());
  });


  it("filters all recent titles locally, preserving exact identities and the previous expansion on Escape", async () => {
    const sessions = Array.from({ length: 8 }, (_, i) => ({
      title: i < 6 ? "Stack " + i : "Ovary series " + i,
      storage: "saved", status: i === 6 ? "recoverable" : "ready", sessionId: "id-" + i,
    }));
    const { api } = welcome(sessions);
    const search = await screen.findByRole("searchbox", { name: "Search recent work" });
    fireEvent.change(search, { target: { value: "  SERIES    ovary " } });
    expect(screen.getByRole("status")).toHaveTextContent("2 of 8");
    expect(screen.getByRole("button", { name: "Ovary series 6" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Ovary series 7" })).toHaveAccessibleDescription("Saved study");
    fireEvent.change(search, { target: { value: "unknown" } });
    expect(screen.getByText("No matching titles")).toBeVisible();
    fireEvent.keyDown(search, { key: "Escape" });
    expect(search).toHaveValue("");
    expect(screen.queryByRole("button", { name: "Ovary series 7" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "View all" }));
    fireEvent.change(search, { target: { value: "7" } });
    fireEvent.keyDown(search, { key: "Escape" });
    expect(screen.getByRole("button", { name: "Show fewer" })).toHaveAttribute("aria-expanded", "true");
    fireEvent.change(search, { target: { value: "7" } });
    expect(api.recoveryList).toHaveBeenCalledOnce();
    expect(api.recoveryKeep).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Ovary series 7" }));
    expect(api.recoveryKeep).toHaveBeenCalledWith("id-7");
  });

  it("keeps unavailable sessions disabled and preserves discard with undo", async () => {
    const recent = [
      { sessionId: "ready", title: "Ready study", status: "ready", storage: "managed", canDiscard: true },
      { sessionId: "missing", title: "Disconnected study", status: "recoverable", storage: "study", canDiscard: false },
    ];
    const { api, onRecovery } = welcome(recent);
    const unavailable = await screen.findByRole("button", { name: "Disconnected study" });
    expect(unavailable).toBeDisabled();
    expect(unavailable).toHaveTextContent("unavailable");
    fireEvent.click(unavailable);
    expect(api.recoveryKeep).not.toHaveBeenCalled();
    api.recoveryDiscard = vi.fn().mockResolvedValue({ undoToken: "undo-ready" });
    api.recoveryUndo = vi.fn().mockResolvedValue(undefined);
    api.getSnapshot = vi.fn().mockResolvedValue(null);
    fireEvent.click(screen.getByRole("button", { name: "Discard Ready study" }));
    await screen.findByRole("button", { name: "Undo" });
    expect(api.recoveryDiscard).toHaveBeenCalledWith("ready");
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(api.recoveryUndo).toHaveBeenCalledWith("undo-ready"));
    await waitFor(() => expect(onRecovery).toHaveBeenCalledWith(null));
    expect(screen.queryByRole("button", { name: "Undo" })).not.toBeInTheDocument();
  });

});

describe("workbench tool selector", () => {
  it.each(["NanoDrop", "SparkControl", "RDES", "RDML", "qPCR"])("opens %s from tool search without an image or a panel switch", query => {
    const open = vi.fn(), onTab = vi.fn();
    render(<WorkbenchTools tab="Analyze" onTab={onTab} source={null} hasResult={false}
      commands={{ instrument: { open } }} />);
    fireEvent.click(screen.getByRole("button", { name: "Search all tools" }));
    fireEvent.change(screen.getByRole("combobox", { name: "Search all tools" }), { target: { value: query } });
    fireEvent.click(screen.getByRole("option", { name: /Data Analysis/ }));
    expect(open).toHaveBeenCalledOnce();
    expect(onTab).not.toHaveBeenCalled();
  });

  it.each(["Xenium", "Visium HD", "H5AD", "feature_slice.h5", "AnnData"])(
    "opens %s without sending a researcher to the CytAssist panel", query => {
      const open = vi.fn(), onTab = vi.fn();
      render(<WorkbenchTools tab="Analyze" onTab={onTab} source={null} hasResult={false}
        commands={{ molecular: { open } }} />);
      fireEvent.click(screen.getByRole("button", { name: "Search all tools" }));
      const input = screen.getByRole("combobox", { name: "Search all tools" });
      fireEvent.change(input, { target: { value: query } });
      expect(screen.queryByText(/tissue_hires_image/)).toBeNull();
      expect(screen.getByRole("option", { name: "Molecular data" })).toHaveAttribute("aria-selected", "true");
      fireEvent.keyDown(input, { key: "Enter" });
      expect(open).toHaveBeenCalledOnce();
      expect(onTab).not.toHaveBeenCalled();
    });

  it("keeps the current image requirement and training lock in search", () => {
    const open = vi.fn();
    render(<WorkbenchTools tab="Study" onTab={vi.fn()} source={null} hasResult={false}
      commands={{ transmitted: { open }, training: { open, issue: "Finish the current edit" } }} />);
    fireEvent.click(screen.getByRole("button", { name: "Search all tools" }));
    const input = screen.getByRole("combobox", { name: "Search all tools" });
    for (const [query, name] of [["brightfield", "Transmitted light"], ["train", "Train & adapt"]]) {
      fireEvent.change(input, { target: { value: query } });
      expect(screen.getByRole("option", { name })).toBeDisabled();
      fireEvent.keyDown(input, { key: "Enter" });
      expect(open).not.toHaveBeenCalled();
    }
  });
  it("uses an anchored listbox that supports keyboard selection and dismissal", () => {
    const onTab = vi.fn();
    const source = { id: "source-1", metadata: { dimensions: { t: 1 } } } as unknown as ResearchSource;
    render(<WorkbenchTools tab="Study" onTab={onTab} source={source} hasResult={false} />);
    const trigger = screen.getByRole("combobox", { name: "Results tool" });
    vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue({
      x: 30, y: 100, top: 100, right: 270, bottom: 136, left: 30, width: 240, height: 36,
      toJSON: () => ({}),
    });

    fireEvent.click(trigger);
    const listbox = screen.getByRole("listbox", { name: "Results tool" });
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(listbox).toHaveStyle({ top: "140px", left: "30px", width: "240px" });
    expect(listbox.style.maxHeight).toMatch(/px$/);

    fireEvent.keyDown(trigger, { key: "Home" });
    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(onTab).toHaveBeenCalledWith("Info");
    expect(screen.queryByRole("listbox", { name: "Results tool" })).not.toBeInTheDocument();

    fireEvent.click(trigger);
    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(trigger).toHaveFocus();
    expect(screen.queryByRole("listbox", { name: "Results tool" })).not.toBeInTheDocument();

    fireEvent.click(trigger);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole("listbox", { name: "Results tool" })).not.toBeInTheDocument();
  });

  it("closes tool search with Escape and returns focus to the search button", () => {
    const onTab = vi.fn();
    const source = { id: "source-1", metadata: { dimensions: { t: 1 } } } as unknown as ResearchSource;
    render(<WorkbenchTools tab="Analyze" onTab={onTab} source={source} hasResult={false} />);
    const searchButton = screen.getByRole("button", { name: "Search all tools" });
    fireEvent.click(searchButton);

    const searchInput = screen.getByRole("combobox", { name: "Search all tools" });
    expect(searchInput).toHaveFocus();
    fireEvent.change(searchInput, { target: { value: "cell" } });
    expect(screen.getByRole("listbox", { name: "All tools" })).toBeInTheDocument();

    fireEvent.keyDown(searchInput, { key: "Escape" });
    expect(screen.queryByRole("combobox", { name: "Search all tools" })).not.toBeInTheDocument();
    expect(screen.queryByRole("listbox", { name: "All tools" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Search all tools" })).toHaveFocus();
  });

  it("constrains tool selector popup within viewport boundaries", () => {
    const onTab = vi.fn();
    const source = { id: "source-1", metadata: { dimensions: { t: 1 } } } as unknown as ResearchSource;
    window.innerWidth = 1024;
    window.innerHeight = 720;
    render(<WorkbenchTools tab="Analyze" onTab={onTab} source={source} hasResult={false} />);
    const trigger = screen.getByRole("combobox", { name: "Analyze tool" });

    // Place near bottom-right edge of a 1024x720 viewport
    vi.spyOn(trigger, "getBoundingClientRect").mockReturnValue({
      x: 800, y: 650, top: 650, right: 1020, bottom: 690, left: 800, width: 220, height: 40,
      toJSON: () => ({}),
    });

    fireEvent.click(trigger);
    const listbox = screen.getByRole("listbox", { name: "Analyze tool" });
    expect(listbox.className).toContain("is-above");
    const left = parseInt(listbox.style.left, 10);
    const width = parseInt(listbox.style.width, 10);
    expect(left + width).toBeLessThanOrEqual(1024 - 8);
    expect(left).toBeGreaterThanOrEqual(8);
  });

  it("opens measured results with statistics from Results or the shortcut, preserving explicit study choices", () => {
    const onTab = vi.fn();
    const source = { id: "source", metadata: { dimensions: { t: 1 } } } as ResearchSource;
    const tools = (tab: "Analyze" | "Population" | "Study", suggested: "Info" | "Population") =>
      <WorkbenchTools tab={tab} onTab={onTab} source={source} hasResult suggested={suggested} />;
    const view = render(tools("Analyze", "Population"));
    fireEvent.click(screen.getByRole("button", { name: "Results" }));
    expect(onTab).toHaveBeenLastCalledWith("Population");
    fireEvent.keyDown(window, { key: "4", ctrlKey: true });
    expect(onTab.mock.calls).toEqual([["Population"], ["Population"]]);
    view.rerender(tools("Population", "Population"));
    view.rerender(tools("Analyze", "Info"));
    fireEvent.keyDown(window, { key: "4", metaKey: true });
    expect(onTab).toHaveBeenLastCalledWith("Info");
    view.rerender(tools("Study", "Population"));
    view.rerender(tools("Analyze", "Population"));
    fireEvent.click(screen.getByRole("button", { name: "Results" }));
    expect(onTab).toHaveBeenLastCalledWith("Study");
  });

  it("remembers a chosen tool when returning to its group", () => {
    const onTab = vi.fn();
    const source = { id: "source-1", metadata: { dimensions: { t: 1 } } } as unknown as ResearchSource;
    const view = render(<WorkbenchTools tab="Analyze" onTab={onTab} source={source} hasResult={false} />);
    fireEvent.click(screen.getByRole("combobox", { name: "Analyze tool" }));
    fireEvent.click(screen.getByRole("option", { name: "Preprocess" }));
    expect(onTab).toHaveBeenLastCalledWith("Process");
    view.rerender(<WorkbenchTools tab="Process" onTab={onTab} source={source} hasResult={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Results" }));
    view.rerender(<WorkbenchTools tab="Info" onTab={onTab} source={source} hasResult={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Analyze" }));
    expect(onTab).toHaveBeenLastCalledWith("Process");
  });

  it("remembers externally selected tools and falls back when their requirements change", () => {
    const onTab = vi.fn();
    const source = { id: "source-1", metadata: { dimensions: { t: 3 } } } as unknown as ResearchSource;
    const view = render(<WorkbenchTools tab="Display" onTab={onTab} source={source} hasResult={false} />);
    view.rerender(<WorkbenchTools tab="Temporal" onTab={onTab} source={source} hasResult={false} />);
    view.rerender(<WorkbenchTools tab="Study" onTab={onTab} source={source} hasResult={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Analyze" }));
    expect(onTab).toHaveBeenLastCalledWith("Temporal");
    const stillSource = { ...source, metadata: { dimensions: { t: 1 } } } as unknown as ResearchSource;
    view.rerender(<WorkbenchTools tab="Study" onTab={onTab} source={stillSource} hasResult={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Analyze" }));
    expect(onTab).toHaveBeenLastCalledWith("Analyze");
  });

  it.each([
    ["Display", "View", "Import & conversion", "Convert image format", "Vendor import"],
    ["Analyze", "Analyze", "Connections", "Remote compute", "Remote"],
    ["Study", "Results", "Portable results", "Import & share results", "Portability"],
  ] as const)("exposes secondary tools from the %s selector", (tab, group, section, label, selected) => {
    const onTab = vi.fn();
    const source = { id: "source-1", metadata: { dimensions: { t: 1 } } } as unknown as ResearchSource;
    render(<WorkbenchTools tab={tab} onTab={onTab} source={source} hasResult={false} />);
    const trigger = screen.getByRole("combobox", { name: `${group} tool` });
    fireEvent.click(trigger);
    expect(screen.getByRole("group", { name: section })).toBeVisible();
    fireEvent.click(screen.getByRole("option", { name: label }));
    expect(onTab).toHaveBeenLastCalledWith(selected);
    expect(trigger).toHaveFocus();
  });

  it("exposes spatial donor density as a Results tool and searchable assay", () => {
    const onTab = vi.fn();
    const source = { id: "source-1", metadata: {} } as unknown as ResearchSource;
    render(<WorkbenchTools tab="Info" onTab={onTab} source={source} hasResult />);
    fireEvent.click(screen.getByRole("combobox", { name: "Results tool" }));
    fireEvent.click(screen.getByRole("option", { name: "Spatial donor density" }));
    expect(onTab).toHaveBeenLastCalledWith("Density");
    fireEvent.click(screen.getByRole("button", { name: "Search all tools" }));
    const input = screen.getByRole("combobox", { name: "Search all tools" });
    fireEvent.change(input, { target: { value: "donor" } });
    fireEvent.keyDown(input, { key: "ArrowDown" }); fireEvent.keyDown(input, { key: "Enter" });
    expect(onTab).toHaveBeenLastCalledWith("Density");
  });

  it("finds wound closure from the Analyze selector and scratch-assay search", () => {
    const onTab = vi.fn();
    const source = { id: "source-1", metadata: {} } as unknown as ResearchSource;
    render(<WorkbenchTools tab="Analyze" onTab={onTab} source={source} hasResult />);
    fireEvent.click(screen.getByRole("combobox", { name: "Analyze tool" }));
    fireEvent.click(screen.getByRole("option", { name: "Wound closure" }));
    expect(onTab).toHaveBeenLastCalledWith("Wound");
    fireEvent.click(screen.getByRole("button", { name: "Search all tools" }));
    const input = screen.getByRole("combobox", { name: "Search all tools" });
    fireEvent.change(input, { target: { value: "scratch" } });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onTab).toHaveBeenLastCalledWith("Wound");
  });

  it("selects filtered search results with the keyboard and restores focus", () => {
    const onTab = vi.fn();
    const source = { id: "source-1", metadata: { dimensions: { t: 1 } } } as unknown as ResearchSource;
    render(<WorkbenchTools tab="Display" onTab={onTab} source={source} hasResult={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Search all tools" }));
    const input = screen.getByRole("combobox", { name: "Search all tools" });
    fireEvent.change(input, { target: { value: " remote " } });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    const option = screen.getByRole("option", { name: /Remote compute/ });
    expect(input).toHaveAttribute("aria-activedescendant", option.id);
    expect(input).toHaveFocus();
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onTab).toHaveBeenLastCalledWith("Remote");
    expect(screen.queryByRole("listbox", { name: "All tools" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Search all tools" })).toHaveFocus();
  });

  it("skips unavailable search results and supports wraparound and endpoints", () => {
    const onTab = vi.fn();
    render(<WorkbenchTools tab="Display" onTab={onTab} source={null} hasResult={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Search all tools" }));
    const input = screen.getByRole("combobox", { name: "Search all tools" });
    const first = screen.getByRole("option", { name: /Import & share results/ });
    const last = screen.getByRole("option", { name: /Convert image format/ });
    expect(last.id).not.toMatch(/\s/); // aria-activedescendant requires one valid IDREF.
    expect(screen.getByRole("option", { name: /Segment & measure/ })).toBeDisabled();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input).toHaveAttribute("aria-activedescendant", first.id);
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(input).toHaveAttribute("aria-activedescendant", last.id);
    fireEvent.keyDown(input, { key: "Home" });
    expect(input).toHaveAttribute("aria-activedescendant", first.id);
    fireEvent.keyDown(input, { key: "End" });
    expect(input).toHaveAttribute("aria-activedescendant", last.id);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onTab).toHaveBeenCalledWith("Vendor import");
  });

  it("shows no-match recovery and never activates an unavailable result", () => {
    const onTab = vi.fn();
    const source = { id: "source-1", metadata: { dimensions: { t: 1 } } } as unknown as ResearchSource;
    render(<WorkbenchTools tab="Analyze" onTab={onTab} source={source} hasResult={false} />);
    fireEvent.click(screen.getByRole("button", { name: "Search all tools" }));
    const input = screen.getByRole("combobox", { name: "Search all tools" });
    fireEvent.change(input, { target: { value: "track" } });
    const unavailable = screen.getByRole("option", { name: /Track over time/ });
    expect(unavailable).toBeDisabled();
    expect(unavailable).toHaveTextContent("Requires a time series or timed results");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input).not.toHaveAttribute("aria-activedescendant");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onTab).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: "no-such-tool" } });
    expect(screen.getByRole("status")).toHaveTextContent("No tools match “no-such-tool”.");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onTab).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
    expect(input).toHaveValue("");
    expect(input).toHaveFocus();
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getAllByRole("option")).toHaveLength(35);
    expect(screen.getByRole("option", { name: "µSAM box prompt" })).toBeVisible();
    expect(screen.getByRole("option", { name: /3D plant cells/ })).toBeVisible();
    expect(screen.getByRole("option", { name: /2D nuclei/ })).toBeVisible();
    expect(screen.getByRole("option", { name: /Nuclei and cells/ })).toBeVisible();
    expect(screen.getByRole("option", { name: /3D nuclei/ })).toBeVisible();
    expect(screen.getByRole("option", { name: /Detected points/ })).toBeVisible();
    expect(screen.getByRole("option", { name: "Brain extraction" })).toBeInTheDocument();
    expect(screen.getByRole("option", { name: "Virtual nuclear stain" })).toBeVisible();
    expect(screen.getByRole("option", { name: "Epidermis model" })).toBeEnabled();
    expect(screen.getByRole("option", { name: "Spatial expression" })).toBeEnabled();
    expect(screen.getByRole("option", { name: "Nuclear & cell shape" })).toBeEnabled();
    expect(screen.getByRole("option", { name: "Wound closure" })).toBeEnabled();
    expect(screen.getByRole("option", { name: /Spatial donor density/ })).toBeVisible();
    expect(screen.getByRole("option", { name: /Workflow builder/ })).toBeEnabled();
    fireEvent.click(screen.getByRole("option", { name: "Epidermis model" }));
    expect(onTab).toHaveBeenLastCalledWith("Tissue model");
  });

  it("opens prerequisite routes for scalar fluorescence and correction", () => {
    const onTab = vi.fn();
    const source = { id: "source-1", metadata: { dimensions: { t: 1 }, sample_semantics: "RGB" } } as unknown as ResearchSource;
    const view = render(<WorkbenchTools tab="Analyze" onTab={onTab} source={source} hasResult={false} />);
    fireEvent.click(screen.getByRole("combobox", { name: "Analyze tool" }));
    const fluorescence = screen.getByRole("option", { name: /Fluorescence & field assay/ });
    expect(fluorescence).toBeEnabled();
    fireEvent.click(fluorescence);
    expect(onTab).toHaveBeenLastCalledWith("Quantify");
    view.rerender(<WorkbenchTools tab="Annotate" onTab={onTab} source={source} hasResult={false} />);
    fireEvent.click(screen.getByRole("combobox", { name: "Annotate tool" }));
    const correction = screen.getByRole("option", { name: /Edit labels & ROIs/ });
    expect(correction).toBeEnabled();
    fireEvent.click(correction);
    expect(onTab).toHaveBeenLastCalledWith("Correction");
  });
});

describe("scientific toolbox", () => {
  const source = { id: "source-1", metadata: { dimensions: { t: 1 } } } as unknown as ResearchSource;
  const choice = (...tools: SetupChoice["tools"]): SetupChoice => ({
    schema: "loci.setup/v1", mode: "custom", tools, profiles: [], execution: "local",
  });
  const changed = (detail: SetupChoice) => fireEvent(window, new CustomEvent("loci-setup-changed", { detail }));

  it("keeps an explicit keyboard choice across context changes and never substitutes a disabled choice", () => {
    const onTab = vi.fn();
    const tools = (frames: number, selected = false) => <WorkbenchTools tab="Display" onTab={onTab}
      source={{ ...source, metadata: { dimensions: { x: 24, y: 24, c: 1, z: 1, t: frames } } }}
      hasResult={selected} suggested={selected ? "Info" : frames > 1 ? "Temporal" : "Annotate"} />;
    const view = render(tools(1));
    fireEvent.click(screen.getByRole("button", { name: "Search all tools" }));
    const input = screen.getByRole("combobox", { name: "Search all tools" });
    const first = () => screen.getAllByRole("option")[0];
    expect(first()).toHaveAccessibleName("Draw & measure");
    view.rerender(tools(8));
    expect(first()).toHaveAccessibleName("Track over time");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    const chosen = first().id;
    view.rerender(tools(8, true));
    expect(first()).toHaveAccessibleName("Details & export");
    expect(input).toHaveAttribute("aria-activedescendant", chosen);
    view.rerender(tools(1));
    expect(input).not.toHaveAttribute("aria-activedescendant");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onTab).not.toHaveBeenCalled();
    expect(input).toHaveFocus();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onTab).toHaveBeenCalledExactlyOnceWith("Annotate");
  });

  it("puts workspace tasks after recents, keeping all tools and their prerequisites", async () => {
    const read = vi.fn(async () => ({ saved: choice("remote-compute", "spatial", "cell-analysis") }));
    vi.stubGlobal("lociSetup", { preferences: read });
    const onTab = vi.fn();
    const tools = (tab: "Remote" | "Wound" | "Display") =>
      <WorkbenchTools tab={tab} onTab={onTab} source={source} hasResult={false} suggested="Annotate" />;
    const view = render(tools("Remote"), { wrapper: StrictMode });
    view.rerender(tools("Wound"));
    view.rerender(tools("Display"));
    fireEvent.keyDown(window, { key: "k", ctrlKey: true });
    const input = screen.getByRole("combobox", { name: "Search all tools" });
    await waitFor(() => expect(screen.getByRole("option", { name: "Spatial expression" }))
      .toHaveTextContent("Analyze in workspace"));
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(35);
    expect(new Set(options.map(item => item.id)).size).toBe(35);
    expect(options[0]).toHaveTextContent("Wound closureRecent in Analyze");
    expect(options[1]).toHaveTextContent("Remote computeRecent in Analyze");
    expect(options[2]).toHaveAccessibleName("Spatial expression");
    expect(options[3]).toHaveAccessibleName("Segment & measure");
    expect(options[6]).toHaveAccessibleName("Draw & measure");
    expect(screen.getByRole("option", { name: "Track over time" })).toBeDisabled();
    expect(onTab).not.toHaveBeenCalled();
    for (let i = 0; i < 3; i++) fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(input).toHaveAttribute("aria-activedescendant", options[2].id);
    fireEvent.keyDown(input, { key: "Enter" });
    expect(onTab).toHaveBeenCalledWith("Spatial expression");
    expect(screen.getByRole("button", { name: "Search all tools" })).toHaveFocus();
    expect(read).toHaveBeenCalledOnce();
  });

  it("keeps newer settings over a late read and leaves typed matches and skip order unchanged", async () => {
    let finish!: (value: { saved: SetupChoice }) => void;
    const read = vi.fn(() => new Promise<{ saved: SetupChoice }>(resolve => { finish = resolve; }));
    vi.stubGlobal("lociSetup", { preferences: read });
    const onTab = vi.fn();
    render(<WorkbenchTools tab="Display" onTab={onTab} source={source} hasResult={false} />);
    await waitFor(() => expect(read).toHaveBeenCalledOnce());
    fireEvent.click(screen.getByRole("button", { name: "Search all tools" }));
    const input = screen.getByRole("combobox", { name: "Search all tools" });
    const labels = () => screen.getAllByRole("option").map(item => item.textContent);
    const original = labels();
    changed(choice("scientific-volumes"));
    expect(labels()[0]).toBe("Register & resampleAnalyze in workspace");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    const active = input.getAttribute("aria-activedescendant");
    changed({ ...choice("pathology-large-2d"), mode: "guided" });
    await act(async () => { finish({ saved: choice("remote-compute") }); });
    expect(labels()[0]).toBe("Draw & measureAnnotate in workspace");
    expect(input).toHaveAttribute("aria-activedescendant", active);
    fireEvent.change(input, { target: { value: "nuclei" } });
    const matches = labels();
    changed(choice("scientific-volumes", "cell-analysis"));
    expect(labels()).toEqual(matches);
    changed({ ...choice("remote-compute"), mode: "skip" });
    fireEvent.change(input, { target: { value: "" } });
    expect(labels()).toEqual(original);
    expect(onTab).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledOnce();
  });

  it("shows every analysis destination once and moves between sections without moving focus", () => {
    const onTab = vi.fn();
    render(<WorkbenchTools tab="Analyze" onTab={onTab} source={source} hasResult={false} />);
    const trigger = screen.getByRole("combobox", { name: "Analyze tool" });
    fireEvent.click(trigger);
    const options = screen.getAllByRole("option");
    expect(new Set(options.map(option => option.id)).size).toBe(25);
    expect(options).toHaveLength(25);
    expect(screen.getByRole("option", { name: "Image models" })).toBeVisible();
    expect(screen.getAllByRole("group")).toHaveLength(6);
    fireEvent.keyDown(trigger, { key: "ArrowRight" });
    expect(trigger).toHaveAttribute("aria-activedescendant", screen.getByRole("option", { name: "2D nuclei" }).id);
    const nuclei = screen.getByRole("option", { name: "2D nuclei" });
    expect(nuclei).not.toHaveAttribute("title");
    expect(nuclei).toHaveAttribute("aria-description", expect.stringContaining("StarDist"));
    expect(screen.getByRole("listbox").querySelector(".analysis-toolbox__description"))
      .toHaveTextContent(nuclei.getAttribute("aria-description")!);
    fireEvent.keyDown(trigger, { key: "ArrowRight" });
    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(onTab).toHaveBeenCalledWith("3D nuclei");
    expect(trigger).toHaveFocus();
  });

  it.each([["MCP", "Agent"], ["Zeiss CZI", "Vendor import"], ["μsam", "µSAM box prompt"], ["nuclei count 2d", "2D nuclei"]])(
    "finds %s by task, synonym or file extension", (query, expected) => {
      const onTab = vi.fn();
      render(<WorkbenchTools tab="Display" onTab={onTab} source={source} hasResult={false} />);
      fireEvent.keyDown(window, { key: "k", ctrlKey: true });
      const input = screen.getByRole("combobox", { name: "Search all tools" });
      fireEvent.change(input, { target: { value: query } });
      fireEvent.keyDown(input, { key: "Enter" });
      expect(onTab).toHaveBeenCalledWith(expected);
    },
  );

  it("opens vendor input for acquisition searches and preserves study conversion for ordinary queries", () => {
    const onTab = vi.fn(), onVendor = vi.fn();
    render(<WorkbenchTools tab="Display" onTab={onTab} onVendor={onVendor} source={source} hasResult />);
    const search = (value: string) => {
      fireEvent.keyDown(window, { key: "k", ctrlKey: true });
      const input = screen.getByRole("combobox", { name: "Search all tools" });
      fireEvent.change(input, { target: { value } });
      fireEvent.keyDown(input, { key: "Enter" });
    };
    for (const term of ["open .lif", "Zeiss CZI", "Nikon ND2", "Leica lambda scan", "Bio-Formats", "emission spectrum"])
      search(term);
    expect(onVendor).toHaveBeenCalledTimes(6);
    expect(onTab).not.toHaveBeenCalled();
    search("Convert image format");
    expect(onTab).toHaveBeenCalledExactlyOnceWith("Vendor import");
  });

  it("offers recently visited panels once, ahead of the complete list", () => {
    const onTab = vi.fn();
    const view = render(<WorkbenchTools tab="Model" onTab={onTab} source={source} hasResult />);
    view.rerender(<WorkbenchTools tab="Wound" onTab={onTab} source={source} hasResult />);
    view.rerender(<WorkbenchTools tab="Display" onTab={onTab} source={source} hasResult />);
    fireEvent.click(screen.getByRole("button", { name: "Search all tools" }));
    const options = screen.getAllByRole("option");
    expect(options).toHaveLength(35);
    expect(options[0]).toHaveTextContent("Wound closureRecent in Analyze");
    expect(options[1]).toHaveTextContent("Use a modelRecent in Analyze");
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Search all tools" }), { key: "Enter" });
    expect(onTab).toHaveBeenCalledWith("Wound");
  });

  it("offers exact, read-only checkpoints, unavailable model explanations and other destinations", () => {
    const onTab = vi.fn(), onModel = vi.fn(), onSettings = vi.fn(), onGuide = vi.fn(), open = vi.fn();
    const results = vi.fn(() => [{ id: "result-1", label: "Test measurement", detail: "Reviewed · 6 cells", issue: null, open }]);
    render(<WorkbenchTools tab="Display" onTab={onTab} source={source} hasResult={false}
      onModel={onModel} onSettings={onSettings} onGuide={onGuide} modelIssue={() => "Open a compatible image."} results={results} />);
    function search(query: string) {
      fireEvent.click(screen.getByRole("button", { name: "Search all tools" }));
      const input = screen.getByRole("combobox", { name: "Search all tools" });
      fireEvent.change(input, { target: { value: query } });
      return input;
    }
    expect(results).not.toHaveBeenCalled();
    search("cellpose");
    const original = screen.getByRole("option", { name: "Cellpose-SAM original" });
    expect(original).toHaveTextContent("Open a compatible image.");
    fireEvent.click(original);
    expect(onModel).toHaveBeenCalledWith("cellpose-sam");
    fireEvent.keyDown(search("Cellpose-SAM v2"), { key: "Enter" });
    expect(onModel).toHaveBeenLastCalledWith("cellpose-sam-v2");
    fireEvent.keyDown(search("model zoo"), { key: "Enter" });
    expect(onModel).toHaveBeenLastCalledWith();
    search("Nimbus");
    expect(screen.getByRole("option", { name: /Nimbus/ })).toBeVisible();
    expect(screen.queryByRole("option", { name: /CochleaNet/ })).toBeNull();
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Search all tools" }), { key: "Escape" });
    for (const [terms, checkpoint] of [
      ["Spotiflow smFISH", "spotiflow-smfish-3d"],
      ["HybISS", "spotiflow-hybiss"],
      ["StarDist DSB 2018", "stardist-2d-paper-dsb2018"],
      ["µSAM EM Tiny", "micro-sam-vit-t-em-organelles"],
      ["µSAM light Large", "micro-sam-vit-l-lm"],
      ["Scratch U-Net", "scratch-unet-v3-seed42"],
    ]) {
      fireEvent.keyDown(search(terms), { key: "Enter" });
      expect(onModel).toHaveBeenLastCalledWith(checkpoint);
    }
    fireEvent.keyDown(search("theme"), { key: "Enter" });
    fireEvent.keyDown(search("user guide"), { key: "Enter" });
    fireEvent.keyDown(search("measurement reviewed"), { key: "Enter" });
    expect(onSettings).toHaveBeenCalledOnce();
    expect(onGuide).toHaveBeenCalledOnce();
    expect(open).toHaveBeenCalledOnce();
    expect(onTab).not.toHaveBeenCalled();
  });
});
