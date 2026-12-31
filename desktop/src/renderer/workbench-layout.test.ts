// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";

function element(parent: HTMLElement, tag: string, className: string) {
  const node = document.createElement(tag);
  node.className = className;
  parent.append(node);
  return node;
}

// Exercise the component styles with the shared inspector cascade. Pixel bounds
// and keyboard hit testing are covered by the packaged workbench journeys.
const styles = document.createElement("style");
styles.textContent = [
  "styles", "OrganoidPositionsPanel", "SourceTree", "CompactChannelControls",
  "ResearchWorkbench", "ResearchPropertyGrid", "SettingsDialog", "ModelLibraryDialog",
].map(name => readFileSync(resolve("src/renderer", name + ".css"), "utf8")).join("\n");
const root = document.createElement("main");
beforeEach(() => {
  document.head.append(styles);
  document.body.append(root);
  root.className = "research-workbench image-first-workbench";
});
afterEach(() => {
  styles.remove();
  root.replaceChildren();
  root.remove();
});

it("keeps source and layer headings in flow and reserves the measured tool header for focus", () => {
  const sources = element(root, "aside", "research-sources");
  for (const heading of ["research-sources-header", "research-layers-heading"]) {
    const style = getComputedStyle(element(sources, "div", heading));
    expect(style.position).not.toBe("sticky");
    expect(style.flexWrap).toBe("wrap");
  }
  const inspector = element(root, "aside", "research-inspector");
  const header = element(inspector, "div", "research-tool-header has-layout-tools");
  const tools = element(header, "div", "workbench-tools");
  expect(getComputedStyle(header).position).toBe("sticky");
  expect(getComputedStyle(tools).position).not.toBe("sticky");
  expect(getComputedStyle(inspector).scrollPaddingTop).toContain("--research-tool-header-height");
});

it("aligns paired preview and save actions without inheriting standalone button spacing or list floats", () => {
  const panel = element(root, "section", "research-panel organoid-positions-panel");
  const actions = element(panel, "div", "research-actions");
  const primary = element(actions, "button", "research-primary");
  const save = element(actions, "button", "");
  expect(getComputedStyle(actions).flexWrap).toBe("wrap");
  expect(getComputedStyle(primary).marginTop).toBe("0px");
  expect(getComputedStyle(primary).minHeight).toBe(getComputedStyle(save).minHeight);
  const list = element(panel, "ol", "organoid-position-list");
  const position = element(element(list, "li", ""), "button", "");
  expect(getComputedStyle(list).paddingLeft).toBe("0px");
  expect(getComputedStyle(position).float).toBe("none");
  expect(getComputedStyle(position).display).toBe("grid");
});

it("leaves room for welcome feedback without covering opening actions", () => {
  root.className = "image-first-empty";
  for (const feedback of ["welcome-progress", "research-alert"]) {
    const style = getComputedStyle(element(root, "div", feedback));
    expect(["absolute", "fixed"]).not.toContain(style.position);
    expect(style.flexShrink).toBe("0");
  }
});

it("reserves the same chevron inset in the inspector, model picker and appearance settings", () => {
  const panel = element(root, "div", "research-panel");
  const dialog = element(root, "div", "settings-shell");
  const zoo = element(element(root, "div", "model-library-backdrop"), "div", "model-library-dialog");
  const font = element(element(dialog, "div", "settings-row"), "select", "interface-field");
  for (const select of [font, element(panel, "select", ""), element(zoo, "select", "model-zoo-task-filter")]) {
    const style = getComputedStyle(select);
    expect(style.appearance).toBe("none");
    expect(style.paddingInlineEnd).toBe("var(--space-7)");
    expect(style.getPropertyValue("--select-right-stroke")).toBe("right 9px");
  }
  font.dir = "rtl";
  expect(getComputedStyle(font).getPropertyValue("--select-left-stroke")).toBe("left 9px");
  font.setAttribute("disabled", "");
  expect(getComputedStyle(font).getPropertyValue("--select-chevron")).toBe("var(--ink-muted)");
});

it("uses restrained even-tint selection on theme preview radios without solid-edge accents", () => {
  const dialog = element(root, "dialog", "settings-shell");
  const grid = element(dialog, "div", "settings-theme-grid");
  const inactive = element(grid, "button", "settings-theme-option");
  const active = element(grid, "button", "settings-theme-option");
  active.setAttribute("aria-checked", "true");
  const preview = element(active, "span", "settings-theme-preview");
  const activeStyle = getComputedStyle(active);
  expect(getComputedStyle(inactive).backgroundColor).toBe("var(--surface-2)");
  expect(activeStyle.backgroundColor).toBe("var(--accent-wash)");
  expect(activeStyle.color).toBe("var(--ink)");
  expect(activeStyle.padding).toBe("var(--space-2)");
  expect(activeStyle.borderRadius).toBe("var(--radius-panel)");
  expect(getComputedStyle(preview).borderRadius).toBe("var(--radius-control)");
  expect(getComputedStyle(preview).boxShadow).toBe("");
});

it("leaves list boxes native and avoids a second chevron on legacy selects", () => {
  for (const [attribute, value] of [["multiple", ""], ["size", "5"]]) {
    const list = element(root, "select", "");
    list.setAttribute(attribute, value);
    expect(getComputedStyle(list).appearance).toBe("auto");
  }
  for (const wrapper of ["select-shell", "workspace-open-as"]) {
    const select = element(element(root, "div", wrapper), "select", "");
    expect(getComputedStyle(select).getPropertyValue("--select-chevron")).toBe("");
  }
});
