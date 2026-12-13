// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { LocalModel, SetupApi } from "../shared/setup";
import SetupModelLibrary from "./SetupModelLibrary";

const model: LocalModel = {
  id: "fixture-model", version: "1.2.3", source_format: "loci",
  package_sha256: "a".repeat(64), model_sha256: "b".repeat(64), status: "compatible",
  description: "Synthetic reference", creator: "Test lab", rights: "Review with author",
  license: "CC0-1.0", thumbnail_data_url: null,
};
const awaiting: LocalModel = {
  ...model, package_sha256: "c".repeat(64), status: "awaiting-validation", source_format: "bioimage.io-0.5",
};
const damaged: LocalModel = {
  ...model, package_sha256: "d".repeat(64), status: "needs-attention",
  id: null, version: null, source_format: null, model_sha256: null,
  description: "", creator: "", rights: "", license: "",
};
const button = (name: string) => screen.getByRole("button", { name });
const bring = () => button("Choose folder and import…");
const importButton = () => screen.findByRole("button", { name: "Import model…" });
const localError = new Error("Could not open /Users/private/location");

function props(list: LocalModel[] = []) {
  const api = {
    read: vi.fn(), save: vi.fn(), runtime: vi.fn(), cancel: vi.fn(), onProgress: vi.fn(),
    models: vi.fn<SetupApi["models"]>().mockResolvedValue(list),
    importModel: vi.fn<SetupApi["importModel"]>().mockResolvedValue(model),
    checkModel: vi.fn<SetupApi["checkModel"]>().mockResolvedValue(model),
    useModel: vi.fn<SetupApi["useModel"]>().mockResolvedValue(undefined),
  } satisfies SetupApi;
  return { api, inStudy: false, disabled: false, onBusyChange: vi.fn() };
}

afterEach(cleanup);

describe("Private model library", () => {
  it("requires confirmation, keeps the notes on picker cancellation and never auto-adopts", async () => {
    const options = props();
    options.api.importModel.mockResolvedValueOnce(null);
    render(<SetupModelLibrary {...options} />);
    expect(screen.getByRole("region", { name: "Your models" })).toBeVisible();
    fireEvent.click(await importButton());
    const description = screen.getByLabelText("Description");
    expect(description).toHaveFocus();
    expect(description).toHaveAttribute("maxlength", "500");
    fireEvent.change(description, { target: { value: model.description } });
    fireEvent.change(screen.getByLabelText("Creator"), { target: { value: model.creator } });
    fireEvent.change(screen.getByLabelText("Rights notes"), { target: { value: model.rights } });
    fireEvent.click(screen.getByRole("checkbox", { name: "Choose a thumbnail" }));
    expect(screen.getByText(/5 MiB/)).toBeVisible();
    expect(options.api.importModel).not.toHaveBeenCalled();
    fireEvent.click(bring());
    expect(await screen.findByText("Import cancelled.")).toBeVisible();
    expect(description).toHaveValue(model.description);
    expect(options.api.importModel).toHaveBeenCalledWith({
      description: model.description, creator: model.creator, rights: model.rights, chooseThumbnail: true,
    });
    fireEvent.click(bring());
    expect(await screen.findByText("fixture-model 1.2.3")).toBeVisible();
    expect(options.onBusyChange.mock.calls).toEqual([[true], [false], [true], [false]]);
    expect(screen.queryByLabelText("Description")).toBeNull();
    expect(screen.queryByRole("button", { name: "Add to study" })).toBeNull();
    expect(options.api.useModel).not.toHaveBeenCalled();
    expect(options.api.checkModel).not.toHaveBeenCalled();
  });

  it("closes optional details with Escape and restores keyboard focus", async () => {
    const options = props();
    const outer = vi.fn();
    render(<div onKeyDown={outer}><SetupModelLibrary {...options} /></div>);
    fireEvent.click(await importButton());
    fireEvent.keyDown(screen.getByLabelText("Creator"), { key: "Escape" });
    expect(await importButton()).toHaveFocus();
    expect(outer).not.toHaveBeenCalled();
    expect(options.api.importModel).not.toHaveBeenCalled();
  });

  it("uses only a compatible package in the current study, once per explicit request", async () => {
    const options = props([awaiting, model, damaged]);
    let complete!: () => void;
    options.api.useModel.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
    render(<SetupModelLibrary {...options} inStudy />);
    await importButton();
    const [pending, ready, broken] = screen.getAllByRole("listitem");
    expect(within(pending).getByText("Awaiting validation")).toBeVisible();
    expect(within(ready).getByText("Compatible on this CPU")).toBeVisible();
    expect(within(broken).getByText("Needs attention")).toBeVisible();
    expect(within(broken).getByText("Unreadable model")).toBeVisible();
    fireEvent.click(within(ready).getByText(/Package/, { selector: "summary" }));
    expect(within(ready).getByText(model.license)).toBeVisible();
    expect(within(ready).getByText(model.rights)).toBeVisible();
    expect(within(ready).getByText(model.package_sha256)).toBeVisible();
    const use = button("Add to study");
    fireEvent.click(use);
    expect(use).toBeDisabled();
    expect(within(pending).getByRole("button", { name: "Recheck" })).toBeDisabled();
    fireEvent.click(use);
    expect(options.api.useModel).toHaveBeenCalledExactlyOnceWith(model.package_sha256);
    await act(async () => complete());
    expect(screen.getByRole("status")).toHaveTextContent("Added the model to this study.");
    expect(options.onBusyChange.mock.calls).toEqual([[true], [false]]);
  });

  it("rechecks the selected digest, then withdraws a stale pass after failure", async () => {
    const options = props([awaiting]);
    options.api.checkModel.mockResolvedValueOnce({ ...awaiting, status: "compatible" })
      .mockRejectedValueOnce(localError);
    render(<SetupModelLibrary {...options} inStudy />);
    await importButton();
    expect(screen.queryByRole("button", { name: "Add to study" })).toBeNull();
    fireEvent.click(button("Recheck"));
    expect(await screen.findByRole("button", { name: "Add to study" })).toBeEnabled();
    expect(options.api.checkModel).toHaveBeenCalledWith(awaiting.package_sha256);
    fireEvent.click(button("Recheck"));
    expect(await screen.findByRole("alert")).not.toHaveTextContent("/Users");
    expect(screen.queryByRole("button", { name: "Add to study" })).toBeNull();
    expect(options.api.useModel).not.toHaveBeenCalled();
    expect(screen.getByText("Needs attention")).toBeVisible();
  });

  it("never substitutes another package returned by a recheck", async () => {
    const options = props([awaiting]);
    render(<SetupModelLibrary {...options} inStudy />);
    await importButton();
    fireEvent.click(button("Recheck"));
    expect(await screen.findByRole("alert")).toHaveTextContent(/verify/);
    expect(screen.queryByRole("button", { name: "Add to study" })).toBeNull();
  });

  it("redacts native errors, supports retry and respects disabled state", async () => {
    const options = props([model]);
    options.api.models.mockRejectedValueOnce(localError);
    options.api.importModel.mockRejectedValueOnce(localError);
    const screenView = render(<SetupModelLibrary {...options} inStudy />);
    expect(await screen.findByRole("alert")).not.toHaveTextContent("/Users");
    fireEvent.click(button("Retry"));
    fireEvent.click(await importButton());
    fireEvent.click(bring());
    expect(await screen.findByRole("alert")).not.toHaveTextContent("/Users");
    fireEvent.click(button("Cancel"));
    screenView.rerender(<SetupModelLibrary {...options} inStudy disabled />);
    expect(await importButton()).toBeDisabled();
    expect(button("Recheck")).toBeDisabled();
    expect(button("Add to study")).toBeDisabled();
  });

  it("ignores an older list and never loads a thumbnail from a URL", async () => {
    const old = props();
    let complete!: (value: LocalModel[]) => void;
    old.api.models.mockReturnValueOnce(new Promise(resolve => { complete = resolve; }));
    const screenView = render(<SetupModelLibrary {...old} />);
    const current = props([
      { ...model, thumbnail_data_url: "https://example.invalid/model.png" },
      { ...awaiting, thumbnail_data_url: "data:image/png;base64,iVBORw0KGgo=" },
    ]);
    screenView.rerender(<SetupModelLibrary {...current} />);
    await importButton();
    await act(async () => complete([damaged]));
    expect(screen.queryByText("Unreadable model")).toBeNull();
    const image = screen.getByRole("img", { name: "Thumbnail for fixture-model 1.2.3" });
    expect(image.getAttribute("src")).toMatch(/^data:image\/png;base64,/);
    expect(screen.getAllByRole("img")).toHaveLength(1);
  });
});
