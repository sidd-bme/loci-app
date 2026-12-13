// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { BatchChannelColorsDialog } from "./BatchChannelColorsDialog";
import type {
  BatchChannelColorsResponse,
  ResearchSource,
} from "../shared/research-contracts";
import type { ViewerChannel } from "./ImageViewport";

afterEach(cleanup);

const mockSource1: ResearchSource = {
  id: "a".repeat(32),
  name: "control_5.ims",
  sha256: "1".repeat(64),
  metadata: {
    dimensions: { x: 512, y: 512, z: 10, c: 3, t: 1 },
    channel_names: ["DAPI", "GFP", "Cy5"],
    pixel_size: { x: 0.2, y: 0.2, z: 1.0, unit: "um" },
  } as any,
};

const mockSource2: ResearchSource = {
  id: "b".repeat(32),
  name: "treated_2.ims",
  sha256: "2".repeat(64),
  metadata: {
    dimensions: { x: 512, y: 512, z: 10, c: 3, t: 1 },
    channel_names: ["DAPI", "GFP", "Cy5"],
    pixel_size: { x: 0.2, y: 0.2, z: 1.0, unit: "um" },
  } as any,
};

const mockChannels: ViewerChannel[] = [
  { channel: 0, color: "#0000ff", low: 0, high: 255, gamma: 1, visible: true },
  { channel: 1, color: "#00ff00", low: 0, high: 255, gamma: 1, visible: true },
  { channel: 2, color: "#ff0000", low: 0, high: 255, gamma: 1, visible: true },
];

describe("BatchChannelColorsDialog", () => {
  it("applies the selected palette after checking saved display revisions", async () => {
    const response: BatchChannelColorsResponse = {
      preview_only: false,
      total_sources: 2,
      applicable_count: 2,
      affected_sources: [
        {
          source_id: mockSource1.id,
          source_name: "control_5.ims",
          revision: 1,
          status: "applied",
          reason: null,
          changes: [{ channel: 0, channel_name: "DAPI", old_color: "#0000ff", new_color: "#00ffff" }],
        },
        {
          source_id: mockSource2.id,
          source_name: "treated_2.ims",
          revision: 1,
          status: "applied",
          reason: null,
          changes: [{ channel: 0, channel_name: "DAPI", old_color: "#0000ff", new_color: "#00ffff" }],
        },
      ],
      applied_count: 2,
      skipped_count: 0,
      previous_palettes: {
        [mockSource1.id]: [{ channel: 0, color: "#0000ff" }],
        [mockSource2.id]: [{ channel: 0, color: "#0000ff" }],
      },
      new_revisions: { [mockSource1.id]: 1, [mockSource2.id]: 1 },
    };
    const execute = vi.fn().mockResolvedValueOnce({
      ...response, preview_only: true, applied_count: 0,
      affected_sources: response.affected_sources.map(row => ({...row, status: "ready"})),
    }).mockResolvedValueOnce(response);

    const onClose = vi.fn();
    const onBeforeRequest = vi.fn(async () => {});
    const onApplied = vi.fn();

    render(
      <BatchChannelColorsDialog
        open={true}
        onClose={onClose}
        api={{ execute }}
        activeSource={mockSource1}
        sources={[mockSource1, mockSource2]}
        selectedSourceIds={[mockSource1.id, mockSource2.id]}
        activeChannels={mockChannels}
        onBeforeRequest={onBeforeRequest}
        onApplied={onApplied}
      />,
    );

    // Shows modal and selected badge
    expect(screen.getByRole("dialog", { name: "Apply channel colours" })).toBeVisible();
    expect(screen.getByText("2 selected")).toBeVisible();

    // Primary button states target count
    const applyButton = screen.getByRole("button", { name: "Apply colour to all 2 images" });
    expect(applyButton).toBeVisible();

    // Change preset
    const presetSelect = screen.getByRole("combobox", { name: "Palette preset" });
    fireEvent.change(presetSelect, { target: { value: "cmy-subtractive" } });

    // Click apply
    fireEvent.click(applyButton);

    await waitFor(() => {
      expect(execute).toHaveBeenCalledWith("batch_channel_colors", expect.objectContaining({
        source_ids: [mockSource1.id, mockSource2.id],
        preview_only: false,
        mapping_mode: "auto",
        expected_revisions: response.new_revisions,
      }));
    });

    await waitFor(() => {
      expect(onBeforeRequest).toHaveBeenCalledOnce();
      expect(execute.mock.calls[0][1]).toMatchObject({ preview_only: true });
      expect(onApplied).toHaveBeenCalledWith(response, expect.arrayContaining([
        expect.objectContaining({ channel: 0, color: "#00ffff" }),
      ]));
    });
  });
  it("previews all loaded images with an explicit index mapping", async () => {
    const execute = vi.fn().mockResolvedValue({ affected_sources: [], new_revisions: {} });
    render(<BatchChannelColorsDialog open onClose={vi.fn()} api={{ execute }}
      activeSource={mockSource1} sources={[mockSource1, mockSource2]}
      selectedSourceIds={[mockSource1.id]} activeChannels={mockChannels} />);
    fireEvent.change(screen.getByLabelText("Target images"), { target: { value: "all" } });
    fireEvent.change(screen.getByLabelText("Channel mapping"), { target: { value: "index" } });
    fireEvent.click(screen.getByRole("button", { name: "Preview" }));
    await waitFor(() => expect(execute).toHaveBeenCalledWith("batch_channel_colors", {
      source_ids: [mockSource1.id, mockSource2.id], preview_only: true,
      mapping_mode: "index", color_map: { "0": "#0000ff", "1": "#00ff00", "2": "#ff0000" },
    }));
    expect(screen.getByText("2 loaded")).toBeVisible();
  });

});

function displayPreview(images: ResearchSource[]): BatchChannelColorsResponse {
  return {
    preview_only: true, total_sources: images.length, applied_count: 0, applicable_count: images.length, skipped_count: 0,
    affected_sources: images.map(source => ({
      source_id: source.id, source_name: source.name, status: "ready", reason: null, revision: 4,
      changes: [{ channel: 0, channel_name: source.metadata.channel_names?.[0] ?? "", old_color: "#ffffff", new_color: "#0000ff" }],
    })),
    previous_palettes: Object.fromEntries(images.map(source => [source.id, [{ channel: 0, color: "#ffffff" }]])),
    new_revisions: Object.fromEntries(images.map(source => [source.id, 4])),
  };
}

function editor(images = [mockSource1, mockSource2]) {
  const execute = vi.fn().mockResolvedValue(displayPreview(images));
  const props = { open: true, activeSource: images[0], activeChannels: mockChannels,
    sources: images, selectedSourceIds: images.map(source => source.id), api: { execute }, onClose: vi.fn() };
  const view = render(<BatchChannelColorsDialog {...props} />);
  return { ...view, props, execute };
}

const button = (name: string) => screen.getByRole("button", { name });
const change = (name: string, value: string) => fireEvent.change(screen.getByLabelText(name), { target: { value } });
const named = (source: ResearchSource, ...names: string[]) => ({
  ...source, metadata: { ...source.metadata, channel_names: names },
});

it("sends only checked channels and images, keeping exact hexadecimal drafts and invalidating stale previews", async () => {
  const { execute } = editor();
  fireEvent.click(screen.getByLabelText("Include Ch 2, GFP"));
  fireEvent.click(screen.getByLabelText("Include treated_2.ims"));
  execute.mockResolvedValueOnce(displayPreview([mockSource1]));
  fireEvent.click(button("Preview"));
  expect(await screen.findByText("READY")).toBeVisible();
  expect(screen.getByText("#ffffff")).toBeVisible();
  expect(screen.getByText("#0000ff")).toBeVisible();
  expect(execute.mock.calls[0][1]).toMatchObject({ source_ids: [mockSource1.id] });
  expect(execute.mock.calls[0][1].color_map).toEqual({ 0: "#0000ff", 2: "#ff0000", DAPI: "#0000ff", Cy5: "#ff0000" });
  change("Hex code for Ch 1, DAPI", "#0F");
  expect(screen.getByLabelText("Hex code for Ch 1, DAPI")).toHaveValue("#0F");
  expect(screen.getByRole("alert")).toHaveTextContent("six-digit hex colour");
  expect(screen.queryByText("READY")).toBeNull();
  expect(button("Apply colour to 1 image")).toBeDisabled();
  expect(button("Preview")).toBeDisabled();
  change("Hex code for Ch 1, DAPI", "#0FAB12");
  change("Channel mapping", "name");
  execute.mockResolvedValueOnce(displayPreview([mockSource1]));
  fireEvent.click(button("Preview"));
  await screen.findByText("READY");
  expect(execute.mock.calls[1][1].color_map).toEqual({ DAPI: "#0FAB12", Cy5: "#ff0000" });
  fireEvent.click(button("Reset"));
  expect(screen.getByLabelText("Include Ch 2, GFP")).toBeChecked();
  expect(screen.getByLabelText("Hex code for Ch 1, DAPI")).toHaveValue("#0000ff");
  expect(screen.queryByText("READY")).toBeNull();
  expect(screen.getByLabelText("Include treated_2.ims")).not.toBeChecked();
});

it("flags a missing or duplicate reference name and prevents numeric names from aliasing an index", () => {
  for (const [names, conflict] of [
    [["A", "A", "C"], "duplicate name"],
    [["0", "A", "B"], "overlaps an index"],
    [[" 01 ", "A", "B"], "overlaps an index"],
  ] as const) {
    const { unmount } = editor([named(mockSource1, ...names)]);
    expect(screen.getByRole("alert")).toHaveTextContent(conflict);
    expect(button("Preview")).toBeDisabled();
    change("Channel mapping", "index");
    expect(button("Preview")).toBeEnabled();
    unmount();
  }
  editor([named(mockSource1, "A", "", "C")]);
  change("Channel mapping", "name");
  expect(screen.getByRole("alert")).toHaveTextContent("Channel 2 has no name");
  fireEvent.click(screen.getByLabelText("Include Channel 2"));
  expect(button("Preview")).toBeEnabled();
});

it("keeps duplicate and reordered targets from silently overriding unchecked reference colours", () => {
  const { unmount } = editor([mockSource1, named(mockSource2, "GFP", "DAPI", "Cy5")]);
  fireEvent.click(screen.getByLabelText("Include Ch 2, GFP"));
  expect(screen.getByRole("alert")).toHaveTextContent("unchecked channel");
  expect(button("Preview")).toBeDisabled();
  change("Channel mapping", "name");
  expect(button("Preview")).toBeEnabled();
  unmount();
  editor([mockSource1, named(mockSource2, "GFP", "GFP", "Cy5")]);
  expect(screen.getByRole("alert")).toHaveTextContent("ambiguous channel names");
  expect(button("Preview")).toBeDisabled();
});

it("shows fallback and unmatched channels on the right image before committing, even for reordered responses", async () => {
  const altered = named(mockSource2, "Other", "GFP", "Cy5");
  const { execute } = editor([mockSource1, altered]);
  const response = displayPreview([altered, mockSource1]);
  execute.mockResolvedValueOnce(response);
  fireEvent.click(button("Apply colour to all 2 images"));
  await screen.findByText("Matched by index on target channel 1");
  expect(execute).toHaveBeenCalledTimes(1);
  fireEvent.click(button("Review 1"));
  expect(screen.getByText("treated_2.ims")).toBeVisible();
  expect(screen.queryByLabelText("Include control_5.ims")).toBeNull();
  change("Channel mapping", "name");
  fireEvent.click(button("Preview"));
  await screen.findByText("No match for reference channel 1");
  expect(execute).toHaveBeenCalledTimes(2);
  fireEvent.click(button("Hide preview"));
  expect(screen.queryByText("No match for reference channel 1")).toBeNull();
  fireEvent.click(button("Preview"));
  expect(execute).toHaveBeenCalledTimes(2);
});

it("blocks incomplete revision receipts and never sends an apply after the target fingerprint changes", async () => {
  const { props, rerender, execute } = editor();
  execute.mockResolvedValueOnce({ ...displayPreview(props.sources), new_revisions: { [mockSource1.id]: 4 } });
  fireEvent.click(button("Apply colour to all 2 images"));
  expect(await screen.findByRole("alert")).toHaveTextContent("saved display revisions");
  expect(execute).toHaveBeenCalledTimes(1);
  let accept!: (value: BatchChannelColorsResponse) => void;
  execute.mockImplementationOnce(() => new Promise(resolve => { accept = resolve; }));
  fireEvent.click(button("Apply colour to all 2 images"));
  await waitFor(() => expect(execute).toHaveBeenCalledTimes(2));
  expect(screen.getByLabelText("Palette preset")).toBeDisabled();
  rerender(<BatchChannelColorsDialog {...props} sources={[mockSource1, { ...mockSource2, sha256: "9".repeat(64) }]} />);
  await act(async () => { accept(displayPreview(props.sources)); });
  expect(screen.getByRole("alert")).toHaveTextContent("available images changed");
  expect(execute).toHaveBeenCalledTimes(2);
  expect(button("Preview")).toBeDisabled();
});

it("preserves image selection across pages and applies filtered actions only to matching images", async () => {
  const images = Array.from({ length: 28 }, (_, i) => ({ ...mockSource1, id: String(i).padStart(32, "0"), name: `Field ${i}.ims` }));
  const { execute } = editor(images);
  expect(screen.getAllByRole("row")).toHaveLength(26);
  fireEvent.click(button("Next images"));
  fireEvent.click(screen.getByLabelText("Include Field 27.ims"));
  change("Find images", "field 1.");
  fireEvent.click(button("Clear matches"));
  change("Find images", "");
  expect(screen.getByText("26 selected")).toBeVisible();
  const expected = images.filter((_, i) => i !== 1 && i !== 27);
  execute.mockResolvedValueOnce(displayPreview(expected));
  fireEvent.click(button("Preview"));
  await screen.findByRole("table", { name: "Colour changes" });
  expect(execute.mock.calls[0][1].source_ids).toEqual(expected.map(image => image.id));
  fireEvent.click(button("Next images"));
  expect(screen.getByLabelText("Include Field 27.ims")).not.toBeChecked();
});

it("keeps duplicate filenames distinguishable and binds each choice to its original source", async () => {
  const second = { ...mockSource2, name: mockSource1.name };
  const { execute } = editor([mockSource1, second]);
  expect(screen.getByLabelText("Include control_5.ims (2 of 2)")).toBeChecked();
  fireEvent.click(screen.getByLabelText("Include control_5.ims (1 of 2)"));
  execute.mockResolvedValueOnce(displayPreview([second]));
  fireEvent.click(button("Preview"));
  await screen.findByText("READY");
  expect(execute.mock.calls[0][1].source_ids).toEqual([second.id]);
});

it("does not write or replace Undo when a worker preview reports no changes", async () => {
  const { execute } = editor([mockSource1]);
  const preview = displayPreview([mockSource1]);
  preview.affected_sources[0] = { ...preview.affected_sources[0], status: "unchanged", changes: [] };
  preview.applicable_count = 0;
  execute.mockResolvedValueOnce(preview);
  fireEvent.click(button("Apply colour to 1 image"));
  await screen.findByText("UNCHANGED");
  expect(button("Apply colour to 1 image")).toBeDisabled();
  expect(execute).toHaveBeenCalledTimes(1);
  expect(execute.mock.calls[0][1].preview_only).toBe(true);
});
