// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { createRef } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import WorkspaceSettings, { type WorkspaceSettingsHandle } from "./WorkspaceSettings";
import { DEFAULT_PREFERENCES } from "./preferences";

afterEach(cleanup);

function renderSettings() {
  const ref = createRef<WorkspaceSettingsHandle>();
  const openTool = vi.fn(() => true);
  const openModels = vi.fn(() => true);
  render(<WorkspaceSettings ref={ref} preferences={DEFAULT_PREFERENCES} preferenceError="" onChange={vi.fn()} />);
  const context = { openTool, openModels, study: { project: { project_id: "a".repeat(32), title: "Live study" } } };
  return { ref, context };
}

it("disables study actions on switch and dismisses Settings only for an accepted destination", () => {
  const { ref, context } = renderSettings();
  act(() => ref.current?.open("agents"));
  const permissions = () => screen.queryByRole("button", { name: "Open study permissions" });
  expect(permissions()).toBeNull();
  act(() => ref.current?.updateWorkbench(context));
  expect(permissions()).toBeVisible();
  act(() => ref.current?.updateWorkbench(null));
  expect(permissions()).toBeNull();
  act(() => ref.current?.updateWorkbench(context));
  context.openTool.mockReturnValueOnce(false);
  fireEvent.click(permissions()!);
  expect(ref.current?.isOpen()).toBe(true);
  fireEvent.click(permissions()!);
  expect(context.openTool).toHaveBeenLastCalledWith("Agent");
  expect(ref.current?.isOpen()).toBe(false);
});

it("returns from the nested manual to the exact workbench tool without granting anything", () => {
  const { ref, context } = renderSettings();
  act(() => {
    ref.current?.updateWorkbench(context);
    ref.current?.open("guide");
    ref.current?.openGuide("measure-channels");
  });
  expect(context.openTool).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Open Segment & measure" }));
  expect(context.openTool).toHaveBeenCalledExactlyOnceWith("Analyze");
  expect(ref.current?.isOpen()).toBe(false);
});

it("links the capability inventory to the actual model and compute setup", async () => {
  const { ref, context } = renderSettings();
  act(() => {
    ref.current?.updateWorkbench(context);
    ref.current?.open("capabilities");
  });
  fireEvent.click(screen.getByRole("button", { name: "Open Compute" }));
  expect(screen.getByRole("tab", { name: "Compute" })).toHaveAttribute("aria-selected", "true");
  fireEvent.click(screen.getByRole("tab", { name: "Capabilities" }));
  expect(context.openModels).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: /Open LIVECell .* in Model Zoo/ }));
  expect(context.openModels).toHaveBeenCalledExactlyOnceWith("livecell-phase-contrast");
  expect(ref.current?.isOpen()).toBe(false);
});
