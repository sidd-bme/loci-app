// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MODEL_LIBRARY_ENTRIES, type ModelLibraryId } from "../../shared/model-library";
import { recipeResources } from "../../shared/recipe-resources";
import ModelCapacity from "./ModelCapacity";

const entry = (id: ModelLibraryId) => MODEL_LIBRARY_ENTRIES.find(item => item.id === id)!;
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
it("samples only on request, keeps zero distinct from unavailable, and never loads a model", async () => {
  const resources = vi.fn()
    .mockResolvedValueOnce(recipeResources(8 * 1024 ** 3, 0))
    .mockRejectedValueOnce(new Error("private diagnostic"));
  const execute = vi.fn();
  vi.stubGlobal("lociResearch", { recipeResources: resources, execute });
  render(<ModelCapacity entry={entry("cellpose-sam-v2")} />);
  expect(resources).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("Memory & storage"));
  expect(await screen.findByText(/8 GiB installed, 0 MiB free now/)).toBeVisible();
  expect(screen.getByText(/suggested starting point/)).toHaveTextContent("2 GiB");
  fireEvent.click(screen.getByRole("button", { name: "Refresh memory" }));
  await waitFor(() => expect(screen.getByText("Reading unavailable")).toBeVisible());
  expect(screen.queryByText(/private diagnostic/)).toBeNull();
  expect(resources).toHaveBeenCalledTimes(2);
  expect(execute).not.toHaveBeenCalled();
});
it("keeps import-only workflows out of local capacity planning", () => {
  render(<ModelCapacity entry={entry("mesmer-multiplex-tissue")} />);
  expect(screen.queryByText("Memory & storage")).toBeNull();
});
