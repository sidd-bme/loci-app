// @vitest-environment jsdom

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { ResearchDesktopApi } from "../shared/research-contracts";
import { CytAssistRelinkControls } from "./CytAssistRelinkControls";

it("shows role outcomes and applies only after explicit confirmation of a complete preview", async () => {
  const id = "a".repeat(32);
  const receipt = { id, source_id: "b".repeat(32) };
  const roles = { histology: "matched", positions: "changed", scalefactors: "missing", matrix: "unreadable" } as const;
  const preview = vi.fn<NonNullable<ResearchDesktopApi["previewCytAssistRelink"]>>()
    .mockResolvedValueOnce({ id, roles, token: null })
    .mockResolvedValueOnce({ id, roles: { histology: "matched", positions: "matched", scalefactors: "matched", matrix: "matched" }, token: "opaque" });
  const apply = vi.fn(async () => receipt);
  const onApplied = vi.fn();
  const api = { previewCytAssistRelink: preview, applyCytAssistRelink: apply } as unknown as ResearchDesktopApi;
  render(<CytAssistRelinkControls api={api} id={id} disabled={false} onApplied={onApplied} />);

  const choose = () => fireEvent.click(screen.getByRole("button", { name: "Preview moved acquisition folder" }));
  const applyButton = () => screen.getByRole<HTMLButtonElement>("button", { name: "Apply spatial relink" });
  choose();
  const report = await screen.findByLabelText("Spatial relink preview");
  Object.entries(roles).forEach(([role, state]) => {
    expect(report.querySelector(`[data-cytassist-relink-role="${role}"] dd`)?.textContent).toBe(state);
  });
  expect(applyButton().disabled).toBe(true);
  expect(apply).not.toHaveBeenCalled();
  choose();
  await waitFor(() => expect(applyButton().disabled).toBe(false));
  expect(preview).toHaveBeenLastCalledWith(id);
  expect(apply).not.toHaveBeenCalled();
  fireEvent.click(applyButton());
  await screen.findByText("Spatial originals relinked.");
  expect(apply).toHaveBeenCalledOnce();
  expect(apply).toHaveBeenCalledWith("opaque");
  expect(onApplied).toHaveBeenCalledWith(receipt);
});
