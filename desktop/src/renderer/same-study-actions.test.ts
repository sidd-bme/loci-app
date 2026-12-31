import { describe, expect, it, vi } from "vitest";
import type { ResearchDesktopApi } from "../shared/research-contracts";
import { sameStudyActions } from "./same-study-actions";

describe("same-study actions", () => {
  it("saves the view before taking a portable snapshot, preserving the original options and cancellation", async () => {
    let finishSaving!: () => void;
    const viewSaved = new Promise<void>(resolve => { finishSaving = resolve; });
    const desktop = {
      exportStudy: vi.fn(async function (this: unknown) {
        expect(this).toBe(desktop);
        return null;
      }),
    };
    const guarded = sameStudyActions(desktop as unknown as ResearchDesktopApi, async action => {
      await viewSaved;
      return action();
    });
    const result = guarded.exportStudy!(false, true);
    expect(desktop.exportStudy).not.toHaveBeenCalled();
    finishSaving();
    expect(await result).toBeNull();
    expect(desktop.exportStudy).toHaveBeenCalledWith(false, true);
    await guarded.exportStudy!();
    expect(desktop.exportStudy).toHaveBeenLastCalledWith();
    expect(guarded.importLargeResult).toBeUndefined();
  });

  it("does not let a failed view save enter a picker or commit a volume change", async () => {
    const api = { execute: vi.fn(), upgradeStudyCopy: vi.fn(), importLargeResult: vi.fn() };
    const guarded = sameStudyActions(api as unknown as ResearchDesktopApi, async () => {
      throw new Error("Display save failed");
    });
    await expect(guarded.upgradeStudyCopy!()).rejects.toThrow("Display save failed");
    await expect(guarded.importLargeResult!("a")).rejects.toThrow("Display save failed");
    for (const operation of ["volume_relabel", "volume_contacts_export", "volume_region_export",
      "stack_spots_export", "stack_spots_counts_export", "radial_profile_export", "particle_motion_export", "training_package_choose"]) {
      await expect(guarded.execute(operation, {})).rejects.toThrow("Display save failed");
    }
    for (const method of Object.values(api)) expect(method).not.toHaveBeenCalled();
  });

  it("only pauses model setup for local pickers, preserving optional checkpoint arguments", async () => {
    const api = { setupMicrosam: vi.fn(), setupStarDist2D: vi.fn(), setupInstanSeg: vi.fn(), setupNativeZoo: vi.fn() };
    const paused = vi.fn();
    const guarded = sameStudyActions(api as unknown as ResearchDesktopApi, async action => {
      paused();
      return action();
    });
    await guarded.setupMicrosam!("download");
    await guarded.setupStarDist2D!("download");
    await guarded.setupInstanSeg!("download");
    await guarded.setupNativeZoo!("livecell", "download");
    expect(paused).not.toHaveBeenCalled();
    for (const method of Object.values(api)) expect(method).toHaveBeenCalledOnce();
    await guarded.setupMicrosam!("weights", "micro-sam-vit-t-lm");
    expect(api.setupMicrosam).toHaveBeenLastCalledWith("weights", "micro-sam-vit-t-lm");
    await guarded.setupStarDist2D!("runtime");
    expect(api.setupStarDist2D).toHaveBeenLastCalledWith("runtime");
    await guarded.setupInstanSeg!("weights");
    await guarded.setupNativeZoo!("livecell", "weights");
    expect(paused).toHaveBeenCalledTimes(4);
  });

  it("never waits on itself when flushing a pending view or viewing a preview", async () => {
    const execute = vi.fn().mockResolvedValue({ ok: true });
    const guarded = sameStudyActions({ execute } as unknown as ResearchDesktopApi, async () => {
      throw new Error("Unexpected pause");
    });
    for (const operation of ["save_source_view", "save_volume_view", "volume_relabel_preview"]) {
      const binding = { source_id: "s" };
      await expect(guarded.execute(operation, binding)).resolves.toEqual({ ok: true });
      expect(execute).toHaveBeenLastCalledWith(operation, binding);
    }
  });
});
