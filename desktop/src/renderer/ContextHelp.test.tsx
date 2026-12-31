// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ContextHelp, ResearchError, sanitizeRendererError } from "./ContextHelp";

afterEach(() => { cleanup(); vi.useRealTimers(); });

describe("context help", () => {
  it("suppresses native bubbles and retains one tooltip across SVG children", () => {
    vi.useFakeTimers();
    render(<><button title="Fit the full image" aria-describedby="existing"><svg data-testid="icon"><path data-testid="path" /></svg></button><ContextHelp /></>);
    const button = screen.getByRole("button"), icon = screen.getByTestId("icon"), path = screen.getByTestId("path");
    expect(button).not.toHaveAttribute("title");
    fireEvent.pointerOver(icon);
    act(() => vi.advanceTimersByTime(500));
    const tooltip = screen.getByRole("tooltip");
    expect(button.getAttribute("aria-describedby")).toBe(`existing ${tooltip.id}`);
    fireEvent.pointerOut(icon, { relatedTarget: path });
    fireEvent.pointerOver(path);
    expect(screen.getByRole("tooltip")).toBe(tooltip);
    fireEvent.pointerOut(path, { relatedTarget: document.body });
    act(() => vi.advanceTimersByTime(80));
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(button).toHaveAttribute("aria-describedby", "existing");
  });

  it("waits for rest, keeps one surface across siblings and gutters, and resets outside the group", () => {
    vi.useFakeTimers();
    render(<><nav data-help-group="side" aria-label="Images">
      <button title="First image">First</button><button title="Second image">Second</button>
    </nav><nav data-help-group="side"><button title="Third image">Third</button></nav><ContextHelp /></>);
    const [first, second, third] = screen.getAllByRole("button");
    const group = screen.getByRole("navigation", { name: "Images" });
    const tick = (ms: number) => act(() => vi.advanceTimersByTime(ms));
    fireEvent.mouseOver(first);
    tick(400);
    fireEvent.mouseMove(first, { clientX: 23 });
    tick(499);
    expect(screen.queryByRole("tooltip")).toBeNull();
    tick(1);
    const tip = screen.getByRole("tooltip");
    fireEvent.mouseOut(first, { relatedTarget: group });
    fireEvent.mouseOver(group);
    tick(200);
    // A neighboring row in the warm group can overlap the previous tip's passive text.
    vi.spyOn(tip.parentElement!, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 40, 180, 36));
    fireEvent.mouseOver(second, { clientX: 64, clientY: 54 });
    expect(screen.getByRole("tooltip")).toBe(tip);
    expect(tip).toHaveTextContent("Second image");
    expect(second).toHaveAttribute("aria-describedby", tip.id);
    expect(first).not.toHaveAttribute("aria-describedby");
    fireEvent.mouseOut(second, { relatedTarget: third });
    fireEvent.mouseOver(third);
    expect(screen.queryByRole("tooltip")).toBeNull();
    tick(500);
    expect(screen.getByRole("tooltip")).toHaveTextContent("Third image");
    fireEvent.scroll(document);
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.mouseOver(third); tick(499);
    expect(screen.queryByRole("tooltip")).toBeNull();
    tick(1);
    fireEvent.keyDown(third, { key: "Escape" });
    fireEvent.mouseOver(third); tick(499);
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("ignores touch and its compatibility mouse events, and accepts a subsequent mouse", () => {
    vi.useFakeTimers();
    render(<><button title="Image details">Image</button><ContextHelp /></>);
    const button = screen.getByRole("button");
    fireEvent(button, new PointerEvent("pointerover", { bubbles: true, pointerType: "touch" }));
    fireEvent.mouseOver(button);
    act(() => vi.advanceTimersByTime(600));
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent(button, new PointerEvent("pointerover", { bubbles: true, pointerType: "mouse" }));
    act(() => vi.advanceTimersByTime(500));
    expect(screen.getByRole("tooltip")).toHaveTextContent("Image details");
  });

  it("supports keyboard focus and Escape without duplicating help in a status area", () => {
    vi.useFakeTimers();
    render(<><button title="Stable display range">Auto</button><ContextHelp /></>);
    const button = screen.getByRole("button");
    fireEvent.keyDown(document.body, { key: "Tab" });
    fireEvent.focusIn(button);
    act(() => vi.advanceTimersByTime(0));
    expect(screen.getByRole("tooltip")).toHaveTextContent("Stable display range");
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.keyDown(button, { key: "Escape" });
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(button).not.toHaveAttribute("aria-describedby");
  });

  it("clears help after clicking even when the button keeps pointer focus", () => {
    vi.useFakeTimers();
    render(<><button title="Explore the complete raw volume">3D volume</button><ContextHelp /></>);
    const button = screen.getByRole("button");
    fireEvent.pointerOver(button);
    act(() => vi.advanceTimersByTime(500));
    expect(screen.getByRole("tooltip")).toBeVisible();
    fireEvent.pointerDown(button);
    fireEvent.focusIn(button);
    fireEvent.click(button);
    fireEvent.pointerOut(button, { relatedTarget: document.body });
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(button).not.toHaveAttribute("aria-describedby");
  });

  it("does not open a new explanation under a stationary pointer when a tool changes", async () => {
    vi.useFakeTimers();
    const { rerender } = render(<><button key="2d" title="Explore volume">3D volume</button><ContextHelp /></>);
    const spot = { clientX: 94, clientY: 41 };
    const start = screen.getByRole("button");
    const halfPixel = { clientX: spot.clientX + 0.5, clientY: spot.clientY + 0.5 };
    fireEvent.pointerDown(start, halfPixel);
    await act(async () => rerender(<><button key="3d" title="Return to the source plane">2D image</button><ContextHelp /></>));
    const next = screen.getByRole("button");
    expect(start).toHaveAttribute("title", "Explore volume");
    expect(start).not.toHaveAttribute("data-loci-help");
    fireEvent.pointerOver(next, halfPixel);
    fireEvent.mouseOver(next, spot);
    fireEvent.mouseMove(next, spot);
    act(() => vi.advanceTimersByTime(700));
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.mouseOut(next, { relatedTarget: document.body, clientX: 12 });
    fireEvent.mouseOver(next, spot);
    act(() => vi.advanceTimersByTime(500));
    expect(screen.getByRole("tooltip")).toHaveTextContent("Return to the source plane");
  });

  it("restores only native titles when contextual help is unmounted", () => {
    const controls = <><span title="Area">A</span><span data-loci-help="Mean">B</span></>;
    const { rerender } = render(<main>{controls}<ContextHelp /></main>);
    expect(screen.getByText("A")).not.toHaveAttribute("title");
    rerender(<main>{controls}</main>);
    expect(screen.getByText("A")).toHaveAttribute("title", "Area");
    expect(screen.getByText("B")).toHaveAttribute("data-loci-help", "Mean");
    expect(screen.getByText("B")).not.toHaveAttribute("title");
  });

  it("keeps hover help readable over the tooltip and cancels a pending hover on exit", () => {
    vi.useFakeTimers();
    render(<><button title="Secondary explanation">Action</button><ContextHelp /></>);
    const button = screen.getByRole("button");
    fireEvent.pointerOver(button);
    fireEvent.pointerOut(button, { relatedTarget: document.body });
    act(() => vi.advanceTimersByTime(1000));
    expect(screen.queryByRole("tooltip")).toBeNull();
    fireEvent.pointerOver(button);
    act(() => vi.advanceTimersByTime(500));
    const tooltip = screen.getByRole("tooltip");
    fireEvent.pointerOut(button, { relatedTarget: tooltip });
    fireEvent.pointerOver(tooltip);
    act(() => vi.advanceTimersByTime(1000));
    expect(tooltip).toBeVisible();
    fireEvent.pointerOut(tooltip, { relatedTarget: document.body });
    act(() => vi.advanceTimersByTime(80));
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("keeps the tip readable while its passive text overlaps an actionable disclosure", () => {
    vi.useFakeTimers();
    const helpStyles = readFileSync(resolve("src/renderer/ContextHelp.css"), "utf8");
    render(<><style>{helpStyles}</style>
      <button title="Expand or collapse display controls">Display channels</button>
      <details><summary title="Rendering & detail">Rendering &amp; detail</summary><p>Settings</p></details>
      <ContextHelp /></>);
    const owner = screen.getByRole("button", { name: "Display channels" });
    const summary = screen.getByText("Rendering & detail");
    fireEvent.pointerOver(owner);
    act(() => vi.advanceTimersByTime(500));
    const tip = screen.getByRole("tooltip"), surface = tip.parentElement!;
    vi.spyOn(surface, "getBoundingClientRect").mockReturnValue(new DOMRect(20, 40, 180, 36));
    expect(getComputedStyle(tip).pointerEvents).toBe("none");
    expect(surface.querySelector("button, a, [tabindex]")).toBeNull();

    const inside = { clientX: 64, clientY: 54 };
    fireEvent.pointerOut(owner, { ...inside, relatedTarget: summary });
    fireEvent.pointerOver(summary, inside);
    fireEvent.pointerMove(summary, inside);
    act(() => vi.advanceTimersByTime(600));
    expect(tip).toHaveTextContent("Expand or collapse display controls");
    expect(owner).toHaveAttribute("aria-describedby", tip.id);

    fireEvent.pointerDown(summary, inside);
    fireEvent.click(summary, inside);
    expect(summary.parentElement).toHaveAttribute("open");
    expect(screen.queryByRole("tooltip")).toBeNull();
    expect(owner).not.toHaveAttribute("aria-describedby");
  });

  it("dismisses help when the pointer leaves its text without changing underlying element", () => {
    vi.useFakeTimers();
    render(<><button title="Display controls">Display</button><main /><ContextHelp /></>);
    const owner = screen.getByRole("button"), pane = screen.getByRole("main");
    fireEvent.mouseOver(owner);
    act(() => vi.advanceTimersByTime(500));
    const tip = screen.getByRole("tooltip");
    vi.spyOn(tip.parentElement!, "getBoundingClientRect").mockReturnValue(new DOMRect(10, 30, 100, 32));
    fireEvent.mouseOut(owner, { relatedTarget: pane, clientX: 30, clientY: 38 });
    fireEvent.mouseOver(pane, { clientX: 30, clientY: 38 });
    act(() => vi.advanceTimersByTime(500));
    expect(tip).toBeVisible();
    fireEvent.mouseMove(pane, { clientX: 30, clientY: 80 });
    act(() => vi.advanceTimersByTime(80));
    expect(screen.queryByRole("tooltip")).toBeNull();
  });

  it("supports mouse hover events when a host does not dispatch pointer events", () => {
    vi.useFakeTimers();
    render(<><button title="Mouse explanation"><svg data-testid="mouse-icon" /></button><ContextHelp /></>);
    const button = screen.getByRole("button");
    fireEvent.mouseOver(screen.getByTestId("mouse-icon"));
    act(() => vi.advanceTimersByTime(500));
    expect(screen.getByRole("tooltip")).toHaveTextContent("Mouse explanation");
    fireEvent.mouseOut(button, { relatedTarget: document.body });
    act(() => vi.advanceTimersByTime(80));
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});

it("keeps hover guidance passive and dismisses it without another tab stop", () => {
  vi.useFakeTimers();
  render(<><button title="Fit the full image">Fit</button><ContextHelp /></>);
  const owner = screen.getByRole("button");
  fireEvent.pointerOver(owner);
  act(() => vi.advanceTimersByTime(500));
  expect(screen.getByRole("tooltip")).toHaveTextContent("Fit the full image");
  expect(screen.getAllByRole("button")).toEqual([owner]);
  fireEvent.pointerOut(owner, { relatedTarget: document.body });
  act(() => vi.advanceTimersByTime(80));
  expect(screen.queryByRole("tooltip")).toBeNull();
  expect(owner).not.toHaveAttribute("aria-describedby");
});

it("skips repeated labels and keeps names for icons and truncated rows", () => {
  vi.useFakeTimers();
  render(<><button title="Fit">Fit</button><button aria-label="Fit image" title="Fit image"><svg /></button>
    <button title="Image.tiff"><span>Image.tiff</span></button><ContextHelp /></>);
  const [fit, icon, image] = screen.getAllByRole("button");
  Object.defineProperty(image.firstElementChild!, "scrollWidth", { value: 200 });
  fireEvent.focusIn(fit);
  expect(screen.queryByRole("tooltip")).toBeNull();
  fireEvent.focusIn(icon);
  expect(screen.getByRole("tooltip")).toHaveTextContent("Fit image");
  fireEvent.focusIn(image);
  expect(screen.getByRole("tooltip")).toHaveTextContent("Image.tiff");
  fireEvent.focusIn(fit);
  expect(screen.queryByRole("tooltip")).toBeNull();
});

describe("sanitizeRendererError and ResearchError", () => {
  it("redacts macOS paths with spaces while preserving subsequent error context", () => {
    const raw = "Failed to open /Users/alice/my experiment/specimen.tif: unsupported tile format";
    const sanitized = sanitizeRendererError(raw);
    expect(sanitized).toBe("Failed to open [local path redacted]: unsupported tile format");
    expect(sanitized).not.toContain("selected source");
    expect(sanitized).not.toContain("experiment/specimen.tif");

    const volumesRaw = "Could not load /Volumes/Example/Laboratory Data/specimen_01.ome.tiff: file corrupted";
    const sanitizedVolumes = sanitizeRendererError(volumesRaw);
    expect(sanitizedVolumes).toBe("Could not load [local path redacted]: file corrupted");
    expect(sanitizedVolumes).not.toContain("selected source");
    expect(sanitizedVolumes).not.toContain("Laboratory Data");
  });

  it("redacts Linux paths including /home/ and system roots", () => {
    const raw = "Error: /home/bob/project/data.ims: HDF5 header damaged";
    const sanitized = sanitizeRendererError(raw);
    expect(sanitized).toBe("Error: [local path redacted]: HDF5 header damaged");

    const tmpError = "Failed to read /tmp/scratch/buffer.raw: unexpected EOF";
    expect(sanitizeRendererError(tmpError)).toBe("Failed to read [local path redacted]: unexpected EOF");

    const dataError = "Error: /data/research/image.tif: failed";
    expect(sanitizeRendererError(dataError)).toBe("Error: [local path redacted]: failed");

    const srvError = "Cannot read /srv/images/slice.svs: io error";
    expect(sanitizeRendererError(srvError)).toBe("Cannot read [local path redacted]: io error");

    const procError = "Kernel info /proc/sys/kernel: error";
    expect(sanitizeRendererError(procError)).toBe("Kernel info [local path redacted]: error");
  });

  it("redacts paths with commas in directory or file names", () => {
    const commaDir = "Failed to open /home/alice/my, data/file.tif: unsupported tile format";
    expect(sanitizeRendererError(commaDir)).toBe("Failed to open [local path redacted]: unsupported tile format");

    const commaQuoted = "Failed to load '/home/alice/my, data/file.tif': corrupt";
    expect(sanitizeRendererError(commaQuoted)).toBe("Failed to load '[local path redacted]': corrupt");

    const commaFile = "Failed to open /data/project/sample, 1.tif: corrupt";
    expect(sanitizeRendererError(commaFile)).toBe("Failed to open [local path redacted]: corrupt");

    const sentenceWithComma = "Error at /home/alice/a.tif, please check permissions";
    expect(sanitizeRendererError(sentenceWithComma)).toBe("Error at [local path redacted], please check permissions");

    const multiPaths = "Files: /home/alice/a.tif, /home/bob/b.tif";
    expect(sanitizeRendererError(multiPaths)).toBe("Files: [local path redacted], [local path redacted]");
  });

  it("preserves scratch-path redaction for remote jobs", () => {
    expect(sanitizeRendererError("Remote job failed at /scratch/team/private run/output.tif: unavailable"))
      .toBe("Remote job failed at [local path redacted]: unavailable");
    expect(sanitizeRendererError("Cannot read '/scratch/team/private, run/output.tif': denied"))
      .toBe("Cannot read '[local path redacted]': denied");
  });

  it("redacts quoted paths under custom roots and bounds long details", () => {
    expect(sanitizeRendererError("Cannot read '/research/private sample/image.tif': denied"))
      .toBe("Cannot read '[local path redacted]': denied");
    expect(sanitizeRendererError("Safe detail ".repeat(500))).toHaveLength(4000);
  });

  it("redacts Windows drive letters and UNC network paths", () => {
    const driveError = "Cannot access C:\\Users\\bob\\data\\test.ndpi: file locked";
    expect(sanitizeRendererError(driveError)).toBe("Cannot access [local path redacted]: file locked");

    const uncError = "Cannot access \\\\server\\share\\data\\test.ndpi: network timeout";
    expect(sanitizeRendererError(uncError)).toBe("Cannot access [local path redacted]: network timeout");
  });

  it("redacts quoted paths with single, double, or backtick quotes preserving delimiters and context", () => {
    const single = "Failed to load '/Users/sid/my lab/image.tif': corrupt file";
    expect(sanitizeRendererError(single)).toBe("Failed to load '[local path redacted]': corrupt file");

    const double = 'Failed to load "/home/alice/test with spaces.tif": bad magic';
    expect(sanitizeRendererError(double)).toBe('Failed to load "[local path redacted]": bad magic');

    const backtick = "Failed to load `C:\\Data\\specimen.tif`: invalid compression";
    expect(sanitizeRendererError(backtick)).toBe("Failed to load `[local path redacted]`: invalid compression");
  });

  it("strips IPC remote method wrapper prefix", () => {
    const raw = "Error invoking remote method 'loci-research-view': Error: Failed to open /Volumes/Ext/img.tif: corrupt";
    expect(sanitizeRendererError(raw)).toBe("Failed to open [local path redacted]: corrupt");
  });

  it("preserves safe non-path errors untouched", () => {
    const nonPathErrors = [
      "Value out of range: 10 > 5",
      "Division by zero in calculation",
      "Saved display settings do not match this source.",
      "HTTP 404: Not Found",
      "Channel index 3 is greater than total channels 2",
    ];
    for (const err of nonPathErrors) {
      expect(sanitizeRendererError(err)).toBe(err);
    }
  });

  it("names the required JPEG-XR runtime only on Mac and keeps the original diagnostic", () => {
    const error = "The selected Java runtime cannot decode JPEG-XR with this reader. Choose a compatible Java runtime, or convert with a trusted external reader.";
    try {
      vi.stubGlobal("loci", { platform: "darwin" });
      const { rerender } = render(<ResearchError error={error} onDismiss={vi.fn()} />);
      expect(screen.getByText(/x86-64 Java for JPEG-XR/)).toBeVisible();
      fireEvent.click(screen.getByText("Details"));
      expect(screen.getByText(error)).toBeVisible();
      vi.stubGlobal("loci", { platform: "win32" });
      rerender(<ResearchError error={error} onDismiss={vi.fn()} />);
      expect(screen.queryByText(/x86-64/)).toBeNull();
      expect(screen.getByText(error)).toBeVisible();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("offers details only when they add context and preserves the OME-Zarr recovery advice", () => {
    const { rerender } = render(<ResearchError error="Choose an image first." onDismiss={vi.fn()} />);
    expect(screen.getByRole("alert")).toHaveTextContent("Choose an image first.");
    expect(screen.queryByText("Details")).not.toBeInTheDocument();
    const changed = "The OME-Zarr store changed after this session was opened. Changes include the macOS .DS_Store entry. Verify the original folder before reopening. Use a read-only copy to prevent further changes.";
    rerender(<ResearchError error={changed} onDismiss={vi.fn()} />);
    expect(screen.getByText(/OME-Zarr folder changed, including macOS metadata/)).toBeVisible();
    fireEvent.click(screen.getByText("Details"));
    expect(screen.getByRole("alert")).toHaveTextContent(changed);
  });

  it("renders ResearchError with alert role, redacted details, and responsive dismiss control", () => {
    const onDismiss = vi.fn();
    render(
      <ResearchError
        error="Failed to open /Users/researcher/data/image.tif: file corrupted"
        onDismiss={onDismiss}
      />
    );

    const alert = screen.getByRole("alert");
    expect(alert).toBeInTheDocument();
    expect(alert).toHaveTextContent("Failed to open [local path redacted]: file corrupted");

    // Path must not appear in plaintext anywhere in the rendered alert
    expect(alert.textContent).not.toContain("/Users/researcher/data/image.tif");

    // Dismissing calls the onDismiss callback
    const dismissButton = screen.getByRole("button", { name: "Dismiss" });
    fireEvent.click(dismissButton);
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("provides tailored summaries for source changes and unavailable studies", () => {
    const { rerender } = render(
      <ResearchError
        error="Source sha256 checksum mismatch for /Volumes/Ext/sample.tif: expected abc, got def"
        onDismiss={() => {}}
      />
    );
    expect(screen.getByText("This source has changed. Reopen an intact copy to continue.")).toBeInTheDocument();

    rerender(
      <ResearchError
        error="The source does not match the expected full SHA-256 fingerprint."
        onDismiss={() => {}}
      />
    );
    expect(screen.getByText("The image does not match the saved fingerprint. Choose an exact copy of the original.")).toBeVisible();

    rerender(
      <ResearchError
        error="Target study path is an unavailable study directory"
        onDismiss={() => {}}
      />
    );
    expect(screen.getByText("This study is unavailable. Locate it again or open another image.")).toBeInTheDocument();
  });
});
