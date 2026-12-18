// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import SystemUsageIndicator from "./SystemUsageIndicator";

const gib = 1024 ** 3;
const sample = { cpu: 0.16, memory: { used: 6.125 * gib, total: 8 * gib }, disk: { used: 186 * gib, total: 228 * gib } };
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

it("discloses system readings on click and dismisses without taking keyboard focus", async () => {
  const read = vi.fn(async () => sample);
  render(<><SystemUsageIndicator read={read} /><button>Other</button></>);
  const button = screen.getByRole("button", { name: "System usage" });
  expect(button).toHaveAttribute("aria-expanded", "false");
  button.focus();
  fireEvent.click(button);
  expect(await screen.findByText("16%")).toBeVisible();
  expect(screen.getByText("6.13 / 8 GiB")).toBeVisible();
  expect(screen.getByText("186 / 228 GiB")).toBeVisible();
  expect(button).toHaveAccessibleDescription(/drive with Loci/);
  expect(button.querySelector(".usage-bar > span")).toHaveStyle({ width: "16%" });
  fireEvent.pointerLeave(button);
  expect(button).toHaveAttribute("aria-expanded", "true");
  fireEvent.keyDown(button, { key: "Escape" });
  expect(button).toHaveFocus();
  expect(screen.queryByRole("group")).toBeNull();
  fireEvent.click(button);
  fireEvent.pointerDown(document.body);
  expect(button).toHaveAttribute("aria-expanded", "false");
  fireEvent.click(button);
  act(() => screen.getByText("Other").focus());
  expect(screen.queryByRole("group")).toBeNull();
});

it("shows missing values honestly, pauses when hidden and drops a late reading on resume", async () => {
  vi.useFakeTimers();
  const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  let finish!: (x: typeof sample) => void;
  const read = vi.fn().mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce({ cpu: null, memory: null, disk: null })
    .mockResolvedValue({ ...sample, cpu: 0 });
  render(<SystemUsageIndicator read={read} />);
  hidden.mockReturnValue(true);
  fireEvent(document, new Event("visibilitychange"));
  await act(() => vi.advanceTimersByTimeAsync(60000));
  expect(read).toHaveBeenCalledTimes(1);
  hidden.mockReturnValue(false);
  await act(async () => { fireEvent(document, new Event("visibilitychange")); finish(sample); });
  expect(document.querySelectorAll(".usage-bar > span")).toHaveLength(0);
  await act(() => vi.advanceTimersByTimeAsync(1100));
  expect(read).toHaveBeenCalledTimes(3);
  await act(async () => { fireEvent.click(screen.getByRole("button")); });
  expect(screen.getByText("0%")).toBeVisible();
  await act(() => vi.advanceTimersByTimeAsync(2000));
  expect(read).toHaveBeenCalledTimes(5);
  cleanup();
  await vi.advanceTimersByTimeAsync(60000);
  expect(read).toHaveBeenCalledTimes(5);
});
