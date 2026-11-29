// @vitest-environment jsdom
import { act, renderHook } from "@testing-library/react";
import { useLayoutEffect } from "react";
import { expect, it, vi } from "vitest";
import { useVolumeLabelRead } from "./useVolumeLabelRead";

it("exposes only the chosen whole grid or crop from the first render of each selection", async () => {
  type Request = NonNullable<Parameters<typeof useVolumeLabelRead>[1]>;
  const whole: Request = { source_id: "A", result_id: "labels", revision_hash: "revision", t: 0 };
  const crop = { ...whole, source_extent_xyzxyz: [4, 8, 5, 10, 1, 1] };
  const reads: { resolve: (data: unknown) => void; reject: (e: Error) => void }[] = [];
  const api = { execute: vi.fn(() => new Promise((resolve, reject) => reads.push({ resolve, reject }))) };
  const frames: ReturnType<typeof useVolumeLabelRead>[] = [];
  const { rerender, result } = renderHook(({ request }: { request: Request }) => {
    const state = useVolumeLabelRead(api, request);
    useLayoutEffect(() => { frames.push(state); });
    return state;
  }, { initialProps: { request: whole } });
  const entireGrid = { schema: "loci.volume-labels/v1" };
  await act(async () => reads[0].resolve(entireGrid));
  expect(result.current.payload).toBe(entireGrid);
  const loading = { payload: null, error: null, loading: true };
  let firstFrame = frames.length;
  rerender({ request: crop });
  expect(frames[firstFrame]).toEqual(loading);
  await act(async () => reads[1].reject(new Error("The retained label bytes changed")));
  expect(result.current.error).toBe("The retained label bytes changed");
  firstFrame = frames.length;
  rerender({ request: whole });
  expect(frames[firstFrame]).toEqual(loading);
  rerender({ request: crop });
  const regionGrid = { schema: "loci.volume-label-region/v1" };
  await act(async () => reads[3].resolve(regionGrid));
  await act(async () => reads[2].resolve(entireGrid));
  expect(result.current).toEqual({ payload: regionGrid, error: null, loading: false });
  expect(api.execute.mock.calls).toEqual([whole, crop, whole, crop].map(request => ["volume_labels", request]));
});
