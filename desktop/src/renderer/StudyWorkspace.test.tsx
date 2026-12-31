// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode, useEffect, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { StudyWorkspace, type StudySection } from "./StudyWorkspace";

afterEach(cleanup);
function Harness({ corrections = true, storage = false }: { corrections?: boolean; storage?: boolean }) {
  const [section, onSection] = useState<StudySection>("samples");
  return <StudyWorkspace active section={section} onSection={onSection} focused={false} onToggleFocus={vi.fn()}
    sourceName="A long source name.ome.tiff" samples={<input aria-label="Sample draft" defaultValue="Initial draft" />}
    cells={<p>Cells table</p>}
    intensity={<p>Intensity evidence</p>} batch={<p>Batch recipe</p>}
    corrections={corrections ? <p>Correction effect</p> : undefined}
    storage={storage ? <p>Storage inventory</p> : undefined} />;
}
describe("StudyWorkspace", () => {
  it("uses conventional roving keyboard tabs with labelled panels and retains hidden draft nodes", () => {
    render(<Harness />);
    const samples = screen.getByRole("tab", { name: "Samples" });
    const cells = screen.getByRole("tab", { name: "Cells" });
    const intensity = screen.getByRole("tab", { name: "Intensity" });
    const draft = screen.getByRole("textbox", { name: "Sample draft" });
    const source = screen.getByText("A long source name.ome.tiff");
    expect(source).toHaveAttribute("title", source.textContent);
    source.focus();
    expect(source).toHaveFocus();
    fireEvent.change(draft, { target: { value: "Unapplied CSV" } });
    samples.focus();
    fireEvent.keyDown(samples, { key: "ArrowRight" });
    expect(cells).toHaveFocus();
    expect(cells).toHaveAttribute("aria-selected", "true");
    expect(samples).toHaveAttribute("tabindex", "-1");
    expect(screen.getByRole("tabpanel", { name: "Cells" })).toHaveAttribute("id", cells.getAttribute("aria-controls"));
    expect(draft).not.toBeVisible();
    fireEvent.keyDown(cells, { key: "ArrowRight" });
    expect(intensity).toHaveFocus();
    expect(intensity).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: "Intensity" })).toHaveAttribute("id", intensity.getAttribute("aria-controls"));
    fireEvent.keyDown(intensity, { key: "End" });
    const corrections = screen.getByRole("tab", { name: "Corrections" });
    expect(corrections).toHaveFocus();
    expect(screen.getByRole("tabpanel", { name: "Corrections" })).toBeVisible();
    fireEvent.keyDown(corrections, { key: "ArrowRight" });
    expect(samples).toHaveFocus();
    expect(screen.getByRole("textbox", { name: "Sample draft" })).toBe(draft);
    expect(draft).toHaveValue("Unapplied CSV");
    fireEvent.keyDown(samples, { key: "ArrowLeft" });
    expect(corrections).toHaveFocus();
    fireEvent.keyDown(corrections, { key: "Home" });
    expect(samples).toHaveFocus();
  });
  it("omits unavailable Corrections and keeps the active panel valid if availability changes", () => {
    const view = render(<Harness />);
    fireEvent.click(screen.getByRole("tab", { name: "Corrections" }));
    view.rerender(<Harness corrections={false} />);
    expect(screen.queryByRole("tab", { name: "Corrections" })).not.toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Samples" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByRole("tabpanel", { name: "Samples" })).toBeVisible();
  });
  it("includes storage in the normal study keyboard navigation", () => {
    render(<Harness storage />);
    fireEvent.keyDown(screen.getByRole("tab", { name: "Samples" }), { key: "End" });
    expect(screen.getByRole("tab", { name: "Storage" })).toHaveFocus();
    expect(screen.getByRole("tabpanel", { name: "Storage" })).toHaveTextContent("Storage inventory");
  });
  it("defers mounting every section while inactive, mounts only activated sections, and preserves drafts across visits", () => {
    const mounts: Record<StudySection, number> = { samples: 0, summary: 0, cells: 0, intensity: 0, batch: 0, corrections: 0, storage: 0 };
    const renders: Record<StudySection, number> = { samples: 0, summary: 0, cells: 0, intensity: 0, batch: 0, corrections: 0, storage: 0 };
    function Tracked({ name, tick }: { name: StudySection; tick: number }) {
      renders[name]++;
      useEffect(() => { mounts[name]++; }, [name]);
      return <input aria-label={`${name} draft`} defaultValue={`${name}-${tick}`} />;
    }
    const buildProps = (active: boolean, section: StudySection, tick: number, onSection = vi.fn()) => ({
      active,
      section,
      onSection,
      focused: false,
      onToggleFocus: vi.fn(),
      sourceName: `Field-${tick}.tif`,
      samples: <Tracked name="samples" tick={tick} />,
      summary: <Tracked name="summary" tick={tick} />,
      cells: <Tracked name="cells" tick={tick} />,
      intensity: <Tracked name="intensity" tick={tick} />,
      batch: <Tracked name="batch" tick={tick} />,
      corrections: <Tracked name="corrections" tick={tick} />,
      storage: <Tracked name="storage" tick={tick} />,
    });

    const view = render(<StudyWorkspace {...buildProps(false, "samples", 0)} />);
    for (let tick = 1; tick <= 5; tick++) {
      view.rerender(<StudyWorkspace {...buildProps(false, tick % 2 ? "cells" : "samples", tick)} />);
    }
    expect(mounts).toEqual({ samples: 0, summary: 0, cells: 0, intensity: 0, batch: 0, corrections: 0, storage: 0 });
    expect(renders).toEqual({ samples: 0, summary: 0, cells: 0, intensity: 0, batch: 0, corrections: 0, storage: 0 });

    // Programmatic jump directly to Intensity mounts only Intensity (not Samples or siblings).
    view.rerender(<StudyWorkspace {...buildProps(true, "intensity", 6)} />);
    expect(mounts).toEqual({ samples: 0, summary: 0, cells: 0, intensity: 1, batch: 0, corrections: 0, storage: 0 });
    const intensityInput = screen.getByRole("textbox", { name: "intensity draft" });
    fireEvent.change(intensityInput, { target: { value: "Intensity draft" } });

    // Switch to Samples: Samples mounts once, Intensity stays mounted with its draft intact.
    view.rerender(<StudyWorkspace {...buildProps(true, "samples", 7)} />);
    expect(mounts).toEqual({ samples: 1, summary: 0, cells: 0, intensity: 1, batch: 0, corrections: 0, storage: 0 });
    const samplesInput = screen.getByRole("textbox", { name: "samples draft" });
    fireEvent.change(samplesInput, { target: { value: "Sample CSV draft" } });
    expect(intensityInput).not.toBeVisible();

    // Leave Study workspace and rerender several times: unvisited sections still never mount or render.
    view.rerender(<StudyWorkspace {...buildProps(false, "samples", 8)} />);
    view.rerender(<StudyWorkspace {...buildProps(false, "samples", 9)} />);
    expect(mounts).toEqual({ samples: 1, summary: 0, cells: 0, intensity: 1, batch: 0, corrections: 0, storage: 0 });
    expect(renders.cells).toBe(0);
    expect(renders.batch).toBe(0);
    expect(renders.corrections).toBe(0);
    expect(renders.storage).toBe(0);

    // Return to Intensity: same DOM node and draft value, no remount.
    view.rerender(<StudyWorkspace {...buildProps(true, "intensity", 10)} />);
    expect(mounts).toEqual({ samples: 1, summary: 0, cells: 0, intensity: 1, batch: 0, corrections: 0, storage: 0 });
    expect(screen.getByRole("textbox", { name: "intensity draft" })).toBe(intensityInput);
    expect(intensityInput).toHaveValue("Intensity draft");
    view.rerender(<StudyWorkspace {...buildProps(true, "samples", 11)} />);
    expect(screen.getByRole("textbox", { name: "samples draft" })).toBe(samplesInput);
    expect(samplesInput).toHaveValue("Sample CSV draft");
  });
  it("prunes unavailable optional sections from visited state and avoids hidden remounts when they return", () => {
    let correctionsMounts = 0;
    let samplesMounts = 0;
    function CorrectionsPanel() {
      useEffect(() => { correctionsMounts++; }, []);
      return <p>Correction effect</p>;
    }
    function SamplesPanel() {
      useEffect(() => { samplesMounts++; }, []);
      return <p>Sample sheet</p>;
    }
    function DynamicHarness({ active, section, showCorrections }: { active: boolean; section: StudySection; showCorrections: boolean }) {
      return <StrictMode><StudyWorkspace active={active} section={section} onSection={vi.fn()} focused={false} onToggleFocus={vi.fn()}
        samples={<SamplesPanel />} cells={<p>Cells</p>} intensity={<p>Intensity</p>} batch={<p>Batch</p>}
        corrections={showCorrections ? <CorrectionsPanel /> : undefined} /></StrictMode>;
    }
    const view = render(<DynamicHarness active section="corrections" showCorrections />);
    const initialCorrectionsMounts = correctionsMounts;
    expect(initialCorrectionsMounts).toBeGreaterThan(0);
    expect(samplesMounts).toBe(0);

    // Corrections becomes unavailable -> falls back to Samples and prunes Corrections.
    view.rerender(<DynamicHarness active section="corrections" showCorrections={false} />);
    expect(samplesMounts).toBeGreaterThan(0);
    expect(screen.getByRole("tabpanel", { name: "Samples" })).toBeVisible();

    // Corrections returns while Samples is selected -> stays unmounted until explicitly selected again.
    view.rerender(<DynamicHarness active section="samples" showCorrections />);
    expect(correctionsMounts).toBe(initialCorrectionsMounts);
    view.rerender(<DynamicHarness active section="corrections" showCorrections />);
    expect(correctionsMounts).toBeGreaterThan(initialCorrectionsMounts);
  });
});
