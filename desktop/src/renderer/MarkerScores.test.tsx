// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { ResearchSource, ResearchResult } from "../shared/research-contracts";
import { specialist } from "../shared/specialists";
import { DetachedDisplayInspector } from "./DetachedDisplayInspector";
import { inspectorPair } from "./score-inspector.test-utils";
import { MarkerScores, verifyScores, wholeFieldMasks } from "./MarkerScores";

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const source: ResearchSource = {
  id: "1".repeat(32), name: "Field", sha256: "2".repeat(64), source_kind: "native",
  metadata: {
    levels: [{ index: 0, dimensions: { x: 96, y: 64, c: 3, t: 1, z: 1, s: 1 } }],
    channel_names: ["Reference", "Marker", "Signed"], channel_dtypes: ["uint8", "uint16", "int16"],
  },
};
const selection = { x: 0, y: 0, width: 96, height: 64, t: 0, z: 0, c: 0, level: 0 };
const mask: ResearchResult = {
  id: "3".repeat(32), source_id: source.id, source_sha256: source.sha256, kind: "external-labels",
  revision_hash: "4".repeat(64), object_count: 2, created_at: "2026-12-27", selection,
  arrays: { labels: { shape: [64, 96] } },
};
const rows = [
  { label: 7, score: 0.11023987, mean_intensity: 12.25, area_px: 75 },
  { label: 55, score: 0.820165, mean_intensity: 10.5, area_px: 64 },
];
const scores = {
  schema: "loci.nimbus-scores/v1", result_id: mask.id, revision_hash: mask.revision_hash,
  source_id: source.id, source_sha256: source.sha256, marker: "Marker", channel: 1,
  model_id: "nimbus-v1", model_sha256: specialist("nimbus-v1").sha256,
  quantile: 0.999, single_field_dataset: true, normalization_value: 23.625, total: 2, rows,
};
const props = () => ({
  source, results: [mask], selected: mask, activeLabel: 7, initialChannel: 1, busy: false,
  onScore: vi.fn(async () => scores), onLocate: vi.fn(), onSelect: vi.fn(),
});

it("offers the original field and its saved edits, never a subregion or edited nucleus-only result", () => {
  const edit = { ...mask, id: "child", parent_id: mask.id, kind: "corrected-labels" };
  const nuclei = { ...mask, id: "nuclei", kind: "instanseg-nuclei-2d" };
  const unavailable = [
    nuclei, { ...edit, id: "edit-nuclei", parent_id: nuclei.id },
    { ...edit, id: "cycle", parent_id: "cycle" }, { ...edit, id: "missing", parent_id: "absent" },
    { ...mask, id: "other", source_sha256: "a".repeat(64) },
    { ...mask, id: "swap", arrays: { labels: { shape: [96, 64] } } },
    { ...mask, id: "crop", selection: { ...selection, x: 1 } },
    { ...mask, id: "z", selection: { ...selection, z_stop: 1 } },
    { ...mask, id: "large", object_count: 1025 },
  ];
  expect(wholeFieldMasks(source, [edit, ...unavailable, mask])).toEqual([edit, mask]);
  render(<MarkerScores {...props()} results={unavailable}/>);
  expect(screen.getByText(/import a registered cell mask/)).toBeVisible();
  expect(screen.queryByRole("button", { name: "Score this field" })).toBeNull();
});

it("retains one verified channel and sort while panels move, clearing on revision changes", async () => {
  const session = {};
  const p = props();
  const view = render(<MarkerScores {...p} session={session}/>);
  fireEvent.click(screen.getByText("Score this field"));
  await screen.findByRole("region", { name: "Marker scores" });
  fireEvent.click(screen.getByRole("button", { name: "Mean" }));
  view.unmount();
  const moved = render(<MarkerScores {...p} session={session} initialChannel={0}/>);
  const table = await screen.findByRole("region", { name: "Marker scores" });
  expect(screen.getByRole("combobox", { name: "Marker channel" })).toHaveValue("1");
  expect(within(table).getAllByRole("row")[1]).toHaveTextContent(/^7/);
  expect(p.onScore).toHaveBeenCalledTimes(1);
  const revised = { ...mask, revision_hash: "a".repeat(64) };
  moved.rerender(<MarkerScores {...p} session={session} selected={revised} results={[revised]}/>);
  expect(screen.queryByRole("region", { name: "Marker scores" })).toBeNull();
  expect(session).toEqual({});
  moved.rerender(<MarkerScores {...p} session={session}/>);
  expect(screen.queryByRole("region", { name: "Marker scores" })).toBeNull();
});

it("checks exact field, marker, result, model, ID order, numeric bounds and occupied area", () => {
  expect(verifyScores(scores, mask, 1)).toEqual(scores);
  const replace = (change: Partial<typeof rows[number]>) => ({ rows: [{ ...rows[0], ...change }, rows[1]] });
  for (const bad of [
    { result_id: "other" }, { revision_hash: "b".repeat(64) }, { channel: 0 }, { source_sha256: "" },
    { source_id: "elsewhere" }, { model_sha256: "f".repeat(64) }, { marker: "/tmp/source" },
    { quantile: 0.9999 }, { normalization_value: NaN }, { single_field_dataset: false },
    { total: 12 }, { rows: rows.slice(1) }, { rows: [...rows].reverse() },
    replace({ label: 55 }), replace({ label: 0 }), replace({ score: Infinity }), replace({ score: -0.01 }),
    replace({ area_px: 64 * 96 }), replace({ area_px: 0.5 }), replace({ mean_intensity: NaN }),
  ]) expect(() => verifyScores({ ...scores, ...bad }, mask, 1)).toThrow(/mask and channel/);
});

it("links by original label, copies the current sort at full precision and clears on channel change", async () => {
  const p = props(), writeText = vi.fn(async (_: string) => {});
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const view = render(<MarkerScores {...p}/>);
  const picker = screen.getByRole("combobox", { name: "Marker channel" });
  expect(within(picker).getAllByRole("option")).toHaveLength(2);
  fireEvent.click(screen.getByRole("button", { name: "Score this field" }));
  const table = await screen.findByRole("region", { name: "Marker scores" });
  expect(p.onScore).toHaveBeenCalledWith(mask, 1);
  expect(within(table).getAllByRole("row")[1]).toHaveTextContent("550.820");
  fireEvent.click(screen.getByRole("button", { name: "Locate cell 55" }));
  expect(p.onLocate).toHaveBeenCalledExactlyOnceWith(55);
  fireEvent.click(screen.getByRole("button", { name: "Copy table" }));
  await screen.findByText("Table copied");
  const text = writeText.mock.calls[0][0].split("\n");
  expect(text[1].split("\t")).toEqual(["55","0.820165","10.5","64","1","23.625",
    mask.id,mask.revision_hash,source.sha256,"nimbus-v1",scores.model_sha256]);
  expect(text[2]).toContain("7\t0.11023987\t12.25");
  fireEvent.click(screen.getByRole("button", { name: "Mean" }));
  expect(within(table).getAllByRole("row")[1]).toHaveAttribute("aria-selected", "true");
  view.rerender(<MarkerScores {...p} selected={null}/>);
  expect(screen.getByRole("button", { name: "Locate cell 55" })).toBeDisabled();
  fireEvent.click(screen.getByRole("button", { name: "Show masks" }));
  expect(p.onSelect).toHaveBeenCalledWith(mask);
  fireEvent.change(picker, { target: { value: "0" } });
  expect(table).not.toBeInTheDocument();
});

it("discards late scores when the mask revision changes", async () => {
  let finish!: (s: typeof scores) => void;
  const p = { ...props(), onScore: () => new Promise(resolve => { finish = resolve; }) };
  const view = render(<MarkerScores {...p}/>);
  fireEvent.click(screen.getByRole("button", { name: "Score this field" }));
  const next = { ...mask, revision_hash: "e".repeat(64) };
  view.rerender(<MarkerScores {...p} results={[next]} selected={next}/>);
  await act(async () => finish(scores));
  expect(screen.queryByRole("table")).toBeNull();
  expect(screen.getByRole("button", { name: "Score this field" })).toBeEnabled();
});

const inspectorScope = { studyGeneration: 3, documentGeneration: 4, otherDisplayAvailable: true };

it("opens at the workspace sort, locates by ID, follows confirmed selections, copies native values and returns focus", async () => {
  const { owner, child } = inspectorPair();
  const writeText = vi.fn(async (_text: string) => {});
  vi.stubGlobal("navigator", { clipboard: { writeText } });
  const p = { ...props(), inspectorScope };
  const workspace = render(<MarkerScores {...p} />);
  const home = within(workspace.container);
  fireEvent.click(home.getByText("Score this field"));
  fireEvent.click(await home.findByRole("button", { name: "Mean" }));
  fireEvent.click(home.getByRole("button", { name: "Table on other display" }));
  const focus = home.getByRole("button", { name: "Focus table" });
  const { binding, snapshot } = await child.state();
  expect(snapshot).toEqual({ kind: "scores", source: { id: source.id, name: source.name, sha256: source.sha256 },
    data: scores, selected: 7, busy: false, initialSort: { by: "mean_intensity", direction: -1 } });
  expect(binding).toMatchObject({ resultId: mask.id, resultRevisionHash: mask.revision_hash, channel: 1,
    studyGeneration: 3, documentGeneration: 4, modelSha256: scores.model_sha256 });
  expect(owner.revoke).not.toHaveBeenCalled();
  fireEvent.click(focus);
  expect(owner.focus).toHaveBeenCalledExactlyOnceWith(binding);
  const display = within(render(<DetachedDisplayInspector api={child} />).container);
  const dock = await display.findByRole("button", { name: "Dock table" });
  expect(dock).toHaveFocus();
  expect(display.queryByRole("button", { name: "Detach table" })).toBeNull();
  expect(display.getAllByRole("row")[1]).toHaveAttribute("aria-selected", "true");
  fireEvent.click(display.getByRole("button", { name: "Cell" }));
  const row = display.getAllByRole("row")[1];
  row.scrollIntoView = vi.fn();
  const button = within(row).getByRole("button", { name: "Locate cell 55" });
  button.focus();
  fireEvent.click(button);
  expect(child.edit).toHaveBeenCalledExactlyOnceWith(binding, { kind: "locate-label", label: 55 });
  expect(p.onLocate).toHaveBeenCalledExactlyOnceWith(55);
  expect(row).toHaveAttribute("aria-selected", "false");
  workspace.rerender(<MarkerScores {...p} activeLabel={55} />);
  expect(row).toHaveAttribute("aria-selected", "true");
  expect(row.scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
  expect(button).toHaveFocus();
  fireEvent.click(display.getByRole("button", { name: "Copy table" }));
  await display.findByText("Table copied");
  expect(writeText.mock.calls[0][0].split("\n").slice(1)).toEqual([55, 7].map(label => {
    const r = rows.find(row => row.label === label)!;
    return [label, r.score, r.mean_intensity, r.area_px, 1, 23.625, mask.id, mask.revision_hash, source.sha256,
      "nimbus-v1", scores.model_sha256].join("\t");
  }));
  fireEvent.click(display.getByRole("button", { name: "Score" }));
  expect(display.queryByText("Table copied")).toBeNull();
  writeText.mockRejectedValueOnce(new Error("unavailable"));
  fireEvent.click(display.getByRole("button", { name: "Copy table" }));
  await display.findByText("Clipboard unavailable");
  workspace.rerender(<MarkerScores {...p} busy />);
  expect(button).toBeDisabled();
  await act(async () => child.edit(binding, { kind: "locate-label", label: 7 }));
  workspace.rerender(<MarkerScores {...p} />);
  await act(async () => {
    await child.edit(binding, { kind: "locate-label", label: 17 });
    await child.edit({ ...binding, generation: 4 }, { kind: "locate-label", label: 7 });
    await child.edit({ ...binding, studyGeneration: 5 }, { kind: "locate-label", label: 7 });
  });
  expect(p.onLocate).toHaveBeenCalledTimes(1);
  fireEvent.click(dock);
  expect(child.dock).toHaveBeenCalledExactlyOnceWith(binding);
  expect(home.getByRole("button", { name: "Table on other display" })).toHaveFocus();
  expect(p.onScore).toHaveBeenCalledOnce();
});

it("recovers native close and fails closed when a selection cannot be published", async () => {
  const { owner, child, closed } = inspectorPair();
  const p = { ...props(), inspectorScope };
  const view = render(<MarkerScores {...p} />);
  fireEvent.click(screen.getByText("Score this field"));
  fireEvent.click(await screen.findByText("Table on other display"));
  await act(async () => closed("native-close"));
  expect(screen.getByText("Table on other display")).toHaveFocus();
  fireEvent.click(screen.getByText("Table on other display"));
  const { binding } = await child.state();
  vi.mocked(owner.publish).mockRejectedValueOnce(new Error("stale"));
  view.rerender(<MarkerScores {...p} activeLabel={55} />);
  expect(await screen.findByRole("alert")).toHaveTextContent("lost its connection");
  expect(owner.revoke).toHaveBeenCalledWith(binding);
  await act(async () => child.edit(binding, { kind: "locate-label", label: 55 }));
  expect(p.onLocate).not.toHaveBeenCalled();
});

it.each(["result", "source", "channel", "study", "document", "relink", "overlay", "model"])(
  "closes the table and drops delayed label requests on %s change", async change => {
    const { owner, child } = inspectorPair();
    const p = { ...props(), inspectorScope: { ...inspectorScope, otherDisplayAvailable: false } };
    const view = render(<MarkerScores {...p} />);
    fireEvent.click(screen.getByText("Score this field"));
    fireEvent.click(await screen.findByRole("button", { name: "Detach table" }));
    const { binding } = await child.state();
    if (change === "result") view.rerender(<MarkerScores {...p} selected={{ ...mask, id: "another-mask" }} />);
    if (change === "source") view.rerender(<MarkerScores {...p} source={{ ...source, sha256: "a".repeat(64) }} />);
    if (change === "channel") fireEvent.change(screen.getByLabelText("Marker channel"), { target: { value: "0" } });
    if (change === "study") view.rerender(<MarkerScores {...p} inspectorScope={{ ...inspectorScope, studyGeneration: 9 }} />);
    if (change === "document") view.rerender(<MarkerScores {...p} inspectorScope={{ ...inspectorScope, documentGeneration: 9 }} />);
    if (change === "relink") view.rerender(<MarkerScores {...p} source={{ ...source, locator_state: "relink-required" }} />);
    if (change === "overlay") view.rerender(<MarkerScores {...p} inspectorScope={undefined} />);
    if (change === "model") view.unmount();
    await act(async () => child.edit(binding, { kind: "locate-label", label: 55 }));
    expect(owner.revoke).toHaveBeenCalledWith(binding);
    expect(p.onLocate).not.toHaveBeenCalled();
  },
);
