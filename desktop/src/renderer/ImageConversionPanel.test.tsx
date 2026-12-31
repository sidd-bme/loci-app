// @vitest-environment jsdom
import { StrictMode, useState, type ComponentProps } from "react";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ImageConversionBinding, ImageConversionPlan, ImageConversionReceipt, ImageFormat } from "../shared/image-conversion";
import { ImageConversionPanel as Panel } from "./ImageConversionPanel";
import type { ResearchDesktopApi, ResearchSnapshot, ResearchSource } from "../shared/research-contracts";

afterEach(cleanup);

function ImageConversionPanel(props: Omit<ComponentProps<typeof Panel>, "mode" | "setMode">) {
  const [mode, setMode] = useState<"study" | "vendor">(props.source ? "study" : "vendor");
  return <Panel {...props} mode={mode} setMode={setMode} />;
}

const source: ResearchSource = { id: "a".repeat(32), sha256: "b".repeat(64), name: "Kidney",
  source_kind: "native", metadata: { sample_semantics: "none", channel_dtypes: ["uint16", "uint16"],
    dimensions: {t: 2, c: 2, z: 3, y:20, x:32} } };
const snapshot = { project: { title: "Cells" }, sources: [source] } as ResearchSnapshot;
const report = async <T,>(work: () => Promise<T>) => work();
const tiff: ImageConversionBinding = { source_id: source.id, source_sha256: source.sha256, format: "ome-tiff" };
const zarr: ImageConversionBinding = { ...tiff, format: "ome-zarr" };
function receipt(format: ImageFormat): ImageConversionReceipt {
  return { format, artifact: format === "ome-tiff" ? "image.ome.tif" : "image.ome.zarr", axes: "TCZYX",
    shape: [2, 2, 3, 20, 32], dtype: "uint16", bytes: 9_250, pixel_sha256: "c".repeat(64), output_sha256: "d".repeat(64) };
}
function plan(binding: ImageConversionBinding): ImageConversionPlan {
  return { ...binding, shape: [2, 2, 3, 20, 32], dtype: "uint16", raw_bytes: 15_360,
    required_free_bytes: binding.format === "ome-tiff" ? 1_085_440 : 1_103_872, blocks: 12,
    block_yx: binding.format === "ome-tiff" ? [32, 32] : [20, 32], planes: 12, bigtiff: false };
}
const convertButton = () => screen.getByRole("button", { name: "Convert image…" }) as HTMLButtonElement;
const select = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
function preparedView(planStudyImage: ResearchDesktopApi["planStudyImage"] = async input => plan(input),
  convertStudyImage: ResearchDesktopApi["convertStudyImage"] = async input => receipt(input.format)) {
  const api = { planStudyImage, convertStudyImage } as ResearchDesktopApi;
  const onBusyChange = vi.fn(), onError = vi.fn();
  const handle = async <T,>(work: () => Promise<T>) => {
    try { return await work(); } catch (error) { onError(error); return undefined; }
  };
  const panel = (selected: ResearchSource) => <StrictMode>
    <ImageConversionPanel source={selected} api={api} snapshot={snapshot} report={handle}
      busy={false} onBusyChange={onBusyChange} onSnapshot={vi.fn()} />
  </StrictMode>;
  const { rerender } = render(panel(source));
  return { show: (selected: ResearchSource) => rerender(panel(selected)), onBusyChange, onError };
}

function view(selected: ResearchSource | null, convertStudyImage = vi.fn()) {
  const api = { convertStudyImage } as unknown as ResearchDesktopApi;
  return render(<ImageConversionPanel source={selected} api={api} snapshot={snapshot} report={report}
    busy={false} onBusyChange={vi.fn()} onSnapshot={vi.fn()} />);
}

it("copies the bound full-resolution study series and reports success only after verification", async () => {
  const convert = vi.fn().mockResolvedValue(receipt("ome-zarr"));
  view(source, convert);
  expect(screen.getByText("Kidney")).toBeTruthy();
  expect(screen.queryByLabelText("Lossless compression")).toBeNull();
  fireEvent.change(screen.getByLabelText("Output format"), {target:{value:"ome-zarr"}});
  fireEvent.click(screen.getByRole("button", {name:"Convert image…"}));
  expect(convert).toHaveBeenCalledWith({source_id:source.id,source_sha256:source.sha256,format:"ome-zarr"});
  expect(await screen.findByText("Conversion verified")).toBeTruthy();
});

it("offers vendor input without an image and explains the empty study selection", () => {
  view(null);
  expect(screen.getByRole("button", {name:"Choose vendor image…"})).toBeTruthy();
  fireEvent.click(screen.getByRole("button", {name:"Study image"}));
  expect(screen.getByText(/Select an image in the study/)).toBeTruthy();
});

it("does not offer an ambiguous scalar conversion for RGB", () => {
  view({...source,metadata:{...source.metadata,sample_semantics:"RGB"}});
  expect(screen.queryByRole("button",{name:"Convert image…"})).toBeNull();
});

it("plans once under StrictMode, retains a reselected format and reports the full reserve", async () => {
  const check = vi.fn(async (input: ImageConversionBinding) => plan(input));
  const convert = vi.fn(async () => receipt("ome-tiff"));
  preparedView(check, convert);
  expect(convertButton().disabled).toBe(true);
  expect(await screen.findByText("15 KiB")).toBeTruthy();
  expect(screen.getByText("1.04 MiB")).toBeTruthy();
  expect(screen.getByText(/12 tiles of 32 × 32 px/)).toBeTruthy();
  select("Output format", "ome-tiff");
  expect(convertButton().disabled).toBe(false);
  expect(check).toHaveBeenCalledTimes(1);
  expect(check).toHaveBeenCalledWith(tiff);
  fireEvent.click(convertButton());
  expect(await screen.findByText("Conversion verified")).toBeTruthy();
  expect(convert).toHaveBeenCalledWith(tiff);
  expect(screen.getByText("File SHA-256")).toBeTruthy();
  expect(screen.getByText(receipt("ome-tiff").pixel_sha256)).toBeTruthy();
});

it("preserves explicit lossless choices and compares pixel hashes between formats", async () => {
  const convert = vi.fn(async (request: ImageConversionBinding) => receipt(request.format));
  preparedView(undefined, convert);
  await screen.findByText("Estimated space needed");
  select("Lossless compression", "fast");
  expect(screen.getByText(/Deflate compression at level 1/)).toBeTruthy();
  fireEvent.click(convertButton());
  await screen.findByText("Conversion verified");
  expect(convert).toHaveBeenCalledWith({ ...tiff, compression: "fast" });
  select("Lossless compression", "compact");
  expect(screen.queryByText("Conversion verified")).toBeNull();
  select("Output format", "ome-zarr");
  expect(convertButton().disabled).toBe(true);
  await screen.findByText(/12 chunks of 32 × 20 px/);
  expect(screen.getByText(/zlib compression at level 9/)).toBeTruthy();
  fireEvent.click(convertButton());
  await screen.findByText("Conversion verified");
  expect(convert).toHaveBeenLastCalledWith({ ...zarr, compression: "compact" });
  expect(screen.getByText("Store manifest SHA-256")).toBeTruthy();
  expect(screen.getByText(/Pixel hashes match the previous OME-TIFF copy/)).toBeTruthy();
  select("Output format", "ome-tiff");
  expect(screen.queryByText("Conversion verified")).toBeNull();
  await screen.findByText("Estimated space needed");
});

it("discards stale plans after a format or source change", async () => {
  let resolve!: (value: ImageConversionPlan) => void;
  const pending = new Promise<ImageConversionPlan>(done => { resolve = done; });
  const check = vi.fn().mockReturnValueOnce(pending).mockResolvedValueOnce(plan(zarr)).mockReturnValueOnce(pending);
  const { show } = preparedView(check);
  await waitFor(() => expect(check).toHaveBeenCalledTimes(1));
  select("Output format", "ome-zarr");
  await screen.findByText(/12 chunks/);
  await act(async () => resolve(plan(tiff)));
  expect(screen.getByText(/12 chunks/)).toBeTruthy();
  show({ ...source, sha256: "e".repeat(64) });
  expect(convertButton().disabled).toBe(true);
  expect(screen.queryByText(/12 chunks/)).toBeNull();
  expect((await screen.findByRole("alert")).textContent).toMatch(/verify the conversion plan/);
});

it("rejects a different grid or inconsistent reserve, then retries only when asked", async () => {
  const check = vi.fn().mockResolvedValueOnce({ ...plan(tiff), shape: [3, 2, 2, 20, 32] })
    .mockResolvedValueOnce({ ...plan(tiff), required_free_bytes: 1 })
    .mockRejectedValueOnce(new Error("This output exceeds the plane limit."))
    .mockResolvedValueOnce(plan(tiff));
  preparedView(check);
  expect((await screen.findByRole("alert")).textContent).toMatch(/image has changed/);
  for (const text of [/verify the conversion plan/, /exceeds the plane limit/]) {
    expect(convertButton().disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", {name: "Check again"}));
    await screen.findByText(text);
  }
  fireEvent.click(screen.getByRole("button", {name: "Check again"}));
  await screen.findByText("Estimated space needed");
  expect(convertButton().disabled).toBe(false);
  expect(check).toHaveBeenCalledTimes(4);
});

it("keeps the original binding while awaiting a save and handles cancellation without success", async () => {
  let resolve!: () => void;
  const pending = new Promise<null>(done => { resolve = () => done(null); });
  const { onBusyChange } = preparedView(undefined, async () => pending);
  await screen.findByText("Estimated space needed");
  fireEvent.click(convertButton());
  expect(screen.getByRole("button", { name: "Converting and verifying…" }).hasAttribute("disabled")).toBe(true);
  expect(screen.getByLabelText("Output format").hasAttribute("disabled")).toBe(true);
  expect(screen.getByLabelText("Lossless compression").hasAttribute("disabled")).toBe(true);
  expect(onBusyChange).toHaveBeenCalledWith(true);
  await act(async () => resolve());
  expect(screen.getByText("Conversion cancelled.")).toBeTruthy();
  expect(screen.queryByText("Conversion verified")).toBeNull();
  expect(convertButton().disabled).toBe(false);
  expect(onBusyChange).toHaveBeenLastCalledWith(false);
});

it("withholds success on incomplete evidence, different axes or conflicting copy hashes", async () => {
  const convert = vi.fn().mockResolvedValueOnce({ artifact: "image.ome.tif" })
    .mockResolvedValueOnce({ ...receipt("ome-tiff"), shape: [2, 2, 3, 32, 20] })
    .mockResolvedValueOnce(receipt("ome-tiff"))
    .mockResolvedValueOnce({ ...receipt("ome-zarr"), pixel_sha256: "e".repeat(64) });
  const { onError } = preparedView(undefined, convert);
  await screen.findByText("Estimated space needed");
  for (let count = 1; count <= 2; count++) {
    fireEvent.click(convertButton());
    await waitFor(() => expect(onError).toHaveBeenCalledTimes(count));
    expect(screen.queryByText("Conversion verified")).toBeNull();
  }
  fireEvent.click(convertButton());
  await screen.findByText("Conversion verified");
  select("Output format", "ome-zarr");
  await screen.findByText("Estimated space needed");
  fireEvent.click(convertButton());
  await waitFor(() => expect(onError).toHaveBeenCalledTimes(3));
  expect(onError.mock.lastCall?.[0].message).toMatch(/Pixel hashes differ/);
  expect(screen.queryByText("Conversion verified")).toBeNull();
});

it("shows acquisition labels, native spacings and timing without assuming calibration", () => {
  const metadata = { ...source.metadata, channel_names: ["F1", "F2"],
    physical_calibration: { axes: "ZYX", spacing: [0.5, 0.1, 0.1], unit: "µm" },
    timing: { uniform_interval: 1.5, interval_unit: "s" } };
  view({ ...source, metadata });
  expect(screen.getByText("F1, F2")).toBeTruthy();
  expect(screen.getByText("Z 0.5 µm, Y 0.1 µm, X 0.1 µm")).toBeTruthy();
  expect(screen.getByText("Time interval 1.5 s")).toBeTruthy();
});

it("starts 64-bit integers in OME-Zarr and explains incompatible choices", () => {
  view({ ...source, metadata: { ...source.metadata, channel_dtypes: ["uint64", "uint64"] } });
  expect((screen.getByLabelText("Output format") as HTMLSelectElement).value).toBe("ome-zarr");
  expect(screen.getByText("Physical spacing unavailable")).toBeTruthy();
  select("Output format", "ome-tiff");
  expect(screen.getByRole("status").textContent).toMatch(/OME-Zarr to preserve uint64/);
  expect(convertButton().disabled).toBe(true);
});

it("does not preflight a mixed, unlinked or malformed series", async () => {
  const check = vi.fn(async (input: ImageConversionBinding) => plan(input));
  const { show } = preparedView(check);
  show({ ...source, metadata: { ...source.metadata, channel_dtypes: ["float32", "uint16"] } });
  expect(convertButton().disabled).toBe(true);
  show({ ...source, locator_state: "relink-required" });
  expect(screen.getByText(/Relink this image/)).toBeTruthy();
  show({ ...source, metadata: { ...source.metadata, dimensions: { ...source.metadata.dimensions!, c: 0 } } });
  expect(screen.getByText(/dimensions are unavailable/)).toBeTruthy();
  await act(async () => {});
  expect(check).not.toHaveBeenCalled();
});

it("redacts a failed preflight and keeps the save dialog closed", async () => {
  const convert = vi.fn();
  preparedView(vi.fn().mockRejectedValue(new Error("Cannot inspect /tmp/sample.ome.tif")), convert);
  const text = (await screen.findByRole("alert")).textContent;
  expect(text).toContain("[local path redacted]");
  expect(text).not.toContain("sample.ome.tif");
  fireEvent.click(convertButton());
  expect(convert).not.toHaveBeenCalled();
});
