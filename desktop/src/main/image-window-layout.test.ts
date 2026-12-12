// @vitest-environment node
import { describe, expect, it } from "vitest";
import { mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { IMAGE_MINIMUM, ImageWindowLayoutStore, imageLayoutKey, otherDisplayArrangement, recoverDisplayBounds, visibleImageBounds, validateImageLayout, type ImageLayout } from "./image-window-layout";
const layout: ImageLayout = { schema: "loci.image-layout/v1", pinnedIndex: 0, views: [{
  sourceId: "a".repeat(32), sourceSha256: "b".repeat(64), bounds: { x: 2300, y: 100, width: 1080, height: 780 }, display: null }] };
describe("local image layout", () => {
  const home = { id: 1, workArea: { x: 0, y: 25, width: 1280, height: 775 } };
  const left = { id: 2, workArea: { x: -1366, y: -200, width: 1366, height: 999 } };
  const wide = { id: 3, workArea: { x: 1280, y: -90, width: 1921, height: 1050 } };
  it("keeps a fully covered span but rescues a partial window after disconnect or a change of height", () => {
    const span = { x: -800, y: 40, width: 995, height: 720 };
    expect(recoverDisplayBounds(span, [home.workArea, left.workArea], IMAGE_MINIMUM)).toBe(span);
    expect(recoverDisplayBounds(span, [home.workArea], IMAGE_MINIMUM)).toEqual({ ...span, x: 0 });
    expect(recoverDisplayBounds(span, [home.workArea, { ...left.workArea, y: 41 }, home.workArea], IMAGE_MINIMUM))
      .toEqual({ ...span, x: -995, y: 41 });
    expect(recoverDisplayBounds(span, [{ ...home.workArea, x: 1 }, left.workArea], IMAGE_MINIMUM))
      .toEqual({ ...span, x: -995 });
  });
  it("uses the display containing most of a straddling viewer, irrespective of display order", () => {
    expect(visibleImageBounds({ x: -800, y: 40, width: 995, height: 720 }, [home.workArea, left.workArea]))
      .toEqual({ x: -995, y: 40, width: 995, height: 720 });
  });
  it("fits one viewer and tiles two in DIP, including negative origins and odd extents", () => {
    expect(otherDisplayArrangement(home, [home, left], 1)?.bounds).toEqual([left.workArea]);
    expect(otherDisplayArrangement(home, [home, left], 2)).toEqual({ layout: "rows", bounds: [
      { ...left.workArea, height: 495 }, { ...left.workArea, height: 496, y: 303 },
    ] });
    expect(otherDisplayArrangement(home, [left, home, wide], 2)).toEqual({ layout: "columns", bounds: [
      { ...wide.workArea, width: 956 }, { ...wide.workArea, width: 957, x: 2244 },
    ] });
    expect(otherDisplayArrangement(left, [home, left], 1)?.bounds).toEqual([home.workArea]);
    expect(otherDisplayArrangement(left, [home, left], 2)).toBeNull();
    expect(otherDisplayArrangement(home, [home, { ...home, id: 4 }], 1)).toBeNull();
    expect(otherDisplayArrangement(home, [home, { ...left, workArea: { ...left.workArea, width: 719 } }], 1)).toBeNull();
  });
  it("moves a disconnected monitor's window fully onto the remaining display", () => {
    const restored = visibleImageBounds(layout.views[0].bounds, [{ x: 0, y: 25, width: 1440, height: 875 }]);
    expect(restored).toEqual({ x: 360, y: 100, width: 1080, height: 780 });
    expect(visibleImageBounds({ x: -1600, y: 0, width: 2400, height: 2000 }, [{ x: -1440, y: 0, width: 1440, height: 900 }]))
      .toEqual({ x: -1440, y: 0, width: 1440, height: 900 });
  });
  it("rejects malformed identities, oversized windows and impossible pins", () => {
    expect(() => validateImageLayout({ ...layout, pinnedIndex: 2 })).toThrow();
    expect(() => validateImageLayout({ ...layout, views: [{ ...layout.views[0], sourceId: "../../source" }] })).toThrow();
    expect(() => validateImageLayout({ ...layout, views: [{ ...layout.views[0], bounds: { x: 0, y: 0, width: Infinity, height: 1 } }] })).toThrow();
  });
  it("persists separate document layouts atomically without canonical paths in records", async () => {
    const directory = await mkdtemp(path.join(os.tmpdir(), "loci-view-layout-"));
    try {
      const store = new ImageWindowLayoutStore(directory);
      const identity = "/local/private/research.loci-study";
      expect(await store.read(identity)).toBeNull();
      await store.write(identity, layout);
      await store.write("another-study", { ...layout, pinnedIndex: null });
      expect(await store.read(identity)).toEqual(layout);
      expect((await readdir(directory)).length).toBe(2);
      expect(await readFile(path.join(directory, `${imageLayoutKey(identity)}.json`), "utf8")).not.toContain(identity);
      await writeFile(path.join(directory, `${imageLayoutKey(identity)}.json`), "invalid json");
      await expect(store.read(identity)).rejects.toThrow();
    } finally { await rm(directory, { recursive: true }); }
  });
});
