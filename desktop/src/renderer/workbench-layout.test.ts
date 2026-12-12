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
  "ResearchWorkbench", "ResearchPropertyGrid",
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
