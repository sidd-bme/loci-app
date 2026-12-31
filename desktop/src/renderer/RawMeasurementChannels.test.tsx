// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { MeasurementChannelPicker } from "./RawMeasurementChannels";

afterEach(cleanup);
const all = { name: "Select all raw channels" };
it("includes every raw channel in one change while keeping required channels locked", () => {
  const onAll = vi.fn();
  const renderList = (selected: number[], disabled = false) => <MeasurementChannelPicker
    names={["Nuclei", "Marker", "Control"]} selected={selected} locked={["2: Marker"]}
    onToggle={vi.fn()} disabled={disabled} onAll={onAll} />;
  const view = render(renderList([1]));
  const group = screen.getByRole("group", { name: "Raw measurement channels" });
  expect(group.querySelector("legend")).toContainElement(screen.getByRole("button", all));
  fireEvent.click(screen.getByRole("button", all));
  expect(onAll).toHaveBeenCalledExactlyOnceWith([0, 1, 2]);
  view.rerender(renderList([0, 1, 2]));
  expect(screen.getByRole("checkbox", { name: "2: Marker" })).toBeDisabled();
  expect(screen.getByRole("button", all)).toBeDisabled();
  view.rerender(renderList([1], true));
  // Native fieldset disabling exempts controls in the first legend.
  const disabled = screen.getByRole("button", all);
  expect(disabled).toHaveAttribute("disabled");
  disabled.click();
  expect(onAll).toHaveBeenCalledTimes(1);
});

it.each([[1, [0]], [2, [1]], [33, [1]], [3, [1, 5]]] as const)(
  "never silently drops unavailable selections or truncates a %i-channel acquisition",
  (count, selected) => {
    render(<MeasurementChannelPicker names={Array.from({ length: count }, (_, i) => String(i))}
      selected={[...selected]} onToggle={vi.fn()} disabled={false} onAll={vi.fn()} />);
    expect(screen.queryByRole("button", all)).toBeNull();
  },
);
