// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ResearchSource } from "../shared/research-contracts";
import { SourceTree } from "./SourceTree";

afterEach(cleanup);
const image = (id: string, path?: string): ResearchSource => ({ id, name: `${id}.tif`, sha256: id.repeat(64), metadata: {},
  ...(path ? { browser_location: { relative_path: path, root: null } } : {}) });
const sources = [image("first", "FBS/first.tif"), image("second", "FBS/second.tif"), image("third", "SFM/third.tif")];
function setup(items = sources, active = items[0].id) {
  const onActivate = vi.fn(), onReorder = vi.fn(), onToggleSelection = vi.fn();
  const props = { sources: items, activeSourceId: active, selectedSourceIds: [active], onActivate, onReorder,
    onToggleSelection, reorderDisabled: false };
  return { ...render(<SourceTree {...props} />), props, onActivate, onReorder };
}

it("renders compact folder controls, counts and exact source identity with full path tooltips", () => {
  const { container } = setup();
  expect(screen.getByRole("button", { name: "Folder tree" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("tree", { name: "Study images" })).toHaveAttribute("aria-multiselectable", "true");
  const folder = screen.getByRole("treeitem", { name: "FBS" });
  expect(folder).toHaveAttribute("aria-description", "2 images");
  const ownedGroup = document.getElementById(folder.getAttribute("aria-owns")!);
  expect(ownedGroup).toHaveAttribute("role", "group");
  expect(ownedGroup!.querySelectorAll('[role="treeitem"]')).toHaveLength(2);
  const leaf = container.querySelector('button[data-source-id="first"]')!;
  expect(leaf).toHaveClass("research-source-item", "selected");
  expect(leaf).toHaveAttribute("aria-current", "true");
  expect(leaf).toHaveAttribute("title", "FBS/first.tif");
  fireEvent.click(folder);
  expect(screen.queryByRole("treeitem", { name: "first.tif" })).not.toBeInTheDocument();
  expect(onTreeImageCount(folder)).toBe("2");
  expect(folder).not.toHaveAttribute("aria-owns");
  expect(ownedGroup).not.toBeInTheDocument();
});
function onTreeImageCount(element: HTMLElement) { return element.querySelector(".source-browser__count")?.textContent; }

it("retains the full accessible filename when the flat list abbreviates it visually", () => {
  const name = "Long kidney acquisition.ome.tiff";
  setup([{ ...image("first"), name, metadata: { dimensions: { t: 1, c: 1, z: 1, y: 32, x: 32 } } }]);
  const row = screen.getByRole("button", { name });
  expect(row).toHaveAccessibleDescription("Channels 1, Z planes 1");
  // With just one single-channel image, this belongs in its description.
  expect(row.querySelector(".source-browser__dimensions")).toBeNull();
  expect(row).toHaveAttribute("title", name);
  expect(row).toHaveAttribute("data-help-caption", "32 × 32 px, 1 C");
  expect(row.querySelector("[title]")).toBeNull();
  expect(row).toHaveAttribute("data-source-id", "first");
});

it("keeps the selected field visible and searchable even when several scenes have the same long filename", () => {
  const file = "ztacktimeposition16bit.czi";
  const items = [2, 3].map(n => ({
    ...image("scene" + n, "Survey/" + file), name: file + " (series " + n + ")",
    metadata: { format: "CZI", selected_series: n - 1, series_count: 3 },
  }));
  setup(items);
  for (const item of items) {
    const row = screen.getByRole("treeitem", { name: item.name });
    expect(row).toHaveAttribute("title", "Survey/" + item.name);
    expect(row.querySelector(".workbench-filename-suffix")).toHaveTextContent(item.name.slice(file.length).trim());
  }
  fireEvent.click(screen.getByRole("button", { name: "Flat list" }));
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "series 3" } });
  expect(screen.queryByRole("button", { name: items[0].name })).toBeNull();
  expect(screen.getByRole("button", { name: items[1].name })).toHaveAttribute("title", "Survey/" + items[1].name);
  expect(items[0].browser_location?.relative_path).toBe("Survey/" + file);
});

it("distinguishes stacks from series in the working list without treating RGB samples as channels", () => {
  setup([
    { ...image("stack"), metadata: { axes: "TCZYX", shape: [6, 2, 3, 35, 30] } },
    { ...image("movie"), metadata: { axes: "TYXS", shape: [45, 35, 30, 3], sample_semantics: "RGB" } },
  ]);
  const stack = screen.getByRole("button", { name: "stack.tif" });
  expect(stack).toHaveTextContent("2C, 3Z, 6T");
  expect(stack).toHaveAccessibleDescription("Channels 2, Z planes 3, Time frames 6");
  const movie = screen.getByRole("button", { name: "movie.tif" });
  expect(movie).toHaveTextContent("RGB, 45T");
  expect(movie).toHaveAccessibleDescription("3 RGB components, Time frames 45");
});

it("shows verified scalar channels and interleaved components without guessing missing Z planes", () => {
  setup([
    { ...image("scalar"), metadata: { axes: "CYX", shape: [3, 20, 35] } },
    { ...image("rgba"), metadata: { axes: "YXS", shape: [20, 35, 4], sample_semantics: "RGBA" } },
    { ...image("unknown"), metadata: { shape: [3, 20, 35] } },
  ]);
  const scalar = screen.getByRole("button", { name: "scalar.tif" });
  expect(scalar).toHaveTextContent("3C");
  expect(scalar).toHaveAccessibleDescription("Channels 3");
  const rgba = screen.getByRole("button", { name: "rgba.tif" });
  expect(rgba).toHaveTextContent("RGBA");
  expect(rgba).toHaveAccessibleDescription("4 RGBA components");
  const unknown = screen.getByRole("button", { name: "unknown.tif" });
  expect(unknown).not.toHaveAttribute("aria-description");
  expect(unknown).toHaveAttribute("title", "unknown.tif");
});

it("filters by folder and filename, retains ancestors and reveals the active source without activating another image", () => {
  const { onActivate } = setup();
  const search = screen.getByRole("searchbox", { name: "Search images and folders" });
  fireEvent.change(search, { target: { value: "THIRD" } });
  expect(screen.getByRole("treeitem", { name: "SFM" })).toBeVisible();
  expect(screen.getByRole("treeitem", { name: "third.tif" })).toBeVisible();
  expect(screen.queryByRole("treeitem", { name: "FBS" })).not.toBeInTheDocument();
  expect(onActivate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Reveal current image" }));
  expect(search).toHaveValue("");
  expect(screen.getByRole("treeitem", { name: "first.tif" })).toHaveAttribute("aria-current", "true");
  fireEvent.change(search, { target: { value: "FBS" } });
  expect(within(screen.getByRole("tree")).getAllByRole("treeitem")).toHaveLength(3);
  fireEvent.click(screen.getByRole("button", { name: "Clear image search" }));
  expect(search).toHaveValue("");
});

it("navigates tree focus with arrows, Home/End and typeahead without loading images", () => {
  const { onActivate, props } = setup();
  const first = screen.getByRole("treeitem", { name: "first.tif" }); first.focus();
  fireEvent.keyDown(first, { key: "ArrowDown" });
  expect(screen.getByRole("treeitem", { name: "second.tif" })).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: "Home" });
  const folder = screen.getByRole("treeitem", { name: "FBS" }); expect(folder).toHaveFocus();
  fireEvent.keyDown(folder, { key: "ArrowLeft" }); expect(folder).toHaveAttribute("aria-expanded", "false");
  fireEvent.keyDown(folder, { key: "ArrowRight" }); expect(folder).toHaveAttribute("aria-expanded", "true");
  fireEvent.keyDown(folder, { key: "ArrowRight" }); expect(screen.getByRole("treeitem", { name: "first.tif" })).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" }); expect(folder).toHaveFocus();
  fireEvent.keyDown(folder, { key: "End" }); expect(screen.getByRole("treeitem", { name: "third.tif" })).toHaveFocus();
  fireEvent.keyDown(document.activeElement!, { key: "f" }); expect(folder).toHaveFocus();
  expect(onActivate).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByRole("treeitem", { name: "first.tif" }), { key: " " });
  expect(props.onToggleSelection).toHaveBeenCalledWith(sources[0]);
  expect(onActivate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("treeitem", { name: "first.tif" }), { metaKey: true });
  expect(onActivate).toHaveBeenCalledWith(sources[0], expect.objectContaining({ metaKey: true }), sources.map(source => source.id));
});

it("reveals an externally activated hidden source after expansion commits and does not reopen a later manual collapse", () => {
  const scroll = vi.fn();
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", { configurable: true, value: scroll });
  const { props, rerender } = setup();
  fireEvent.click(screen.getByRole("treeitem", { name: "SFM" }));
  expect(screen.queryByRole("treeitem", { name: "third.tif" })).not.toBeInTheDocument();
  scroll.mockClear();
  rerender(<SourceTree {...props} activeSourceId="third" />);
  expect(screen.getByRole("treeitem", { name: "third.tif" })).toHaveAttribute("aria-current", "true");
  expect(scroll).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole("treeitem", { name: "SFM" }));
  rerender(<SourceTree {...props} activeSourceId="third" selectedSourceIds={["third"]} />);
  expect(screen.queryByRole("treeitem", { name: "third.tif" })).not.toBeInTheDocument();
  expect(scroll).toHaveBeenCalledOnce();
  Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
});

it("retains flat ordering and disables reordering while any search filter is active", () => {
  const { onReorder } = setup([image("first"), image("second"), image("third")]);
  const first = screen.getByRole("button", { name: /first.tif/ });
  fireEvent.keyDown(first, { key: "ArrowDown", altKey: true });
  expect(onReorder.mock.calls[0][0].map((source: ResearchSource) => source.id)).toEqual(["second", "first", "third"]);
  onReorder.mockClear();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "first" } });
  fireEvent.keyDown(screen.getByRole("button", { name: /first.tif/ }), { key: "ArrowDown", altKey: true });
  fireEvent.pointerDown(screen.getByRole("button", { name: /first.tif/ }), { button: 0, clientX: 10, clientY: 10 });
  fireEvent(window, new MouseEvent("pointermove", { clientX: 10, clientY: 90 }));
  fireEvent(window, new MouseEvent("pointerup", { clientX: 10, clientY: 90 }));
  expect(onReorder).not.toHaveBeenCalled();
});

it("aborts pointer cancellation and view changes without persisting a reorder or leaving drag styles", () => {
  const { container, onReorder } = setup([image("first"), image("second"), image("third")]);
  const rows = [...container.querySelectorAll<HTMLButtonElement>("button[data-source-id]")];
  rows.forEach((row, index) => { row.getBoundingClientRect = () => ({ top: index * 32, bottom: index * 32 + 30,
    left: 0, right: 200, width: 200, height: 30, x: 0, y: index * 32, toJSON: () => ({}) }); });
  const drag = () => {
    fireEvent.pointerDown(rows[0], { button: 0, clientX: 10, clientY: 15 });
    fireEvent(window, new MouseEvent("pointermove", { clientX: 10, clientY: 40 }));
    fireEvent(window, new MouseEvent("pointermove", { clientX: 10, clientY: 90 }));
    expect(rows[0]).toHaveClass("is-ghost");
  };
  drag(); fireEvent(window, new MouseEvent("pointercancel"));
  expect(rows[0]).not.toHaveClass("is-ghost"); expect(onReorder).not.toHaveBeenCalled();
  expect(document.body.style.cursor).toBe(""); expect(document.body.style.userSelect).toBe("");
  drag(); fireEvent.click(screen.getByRole("button", { name: "Folder tree" }));
  fireEvent(window, new MouseEvent("pointerup", { clientY: 90 }));
  expect(onReorder).not.toHaveBeenCalled(); expect(document.body.style.cursor).toBe("");
});

it("progressively discloses search and view controls only when multiple images or folders exist", () => {
  const single = [image("solo")];
  const { props, rerender } = setup(single, "solo");
  expect(screen.queryByRole("searchbox", { name: "Search images and folders" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Folder tree" })).not.toBeInTheDocument();
  expect(screen.queryByRole("button", { name: "Reveal current image" })).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "solo.tif" })).toHaveAttribute("aria-current", "true");

  rerender(<SourceTree {...props} sources={[image("solo", "Batch/solo.tif")]} />);
  expect(screen.getByRole("searchbox", { name: "Search images and folders" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Folder tree" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.getByRole("button", { name: "Reveal current image" })).toBeEnabled();

  rerender(<SourceTree {...props} sources={[image("solo"), image("second")]} />);
  expect(screen.getByRole("searchbox", { name: "Search images and folders" })).toBeVisible();
  expect(screen.getByRole("button", { name: "Flat list" })).toHaveAttribute("aria-pressed", "true");
});
