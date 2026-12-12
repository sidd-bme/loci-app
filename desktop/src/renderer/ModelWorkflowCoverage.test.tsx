// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { modelGuideProfiles } from "../shared/model-guide";
import { MODEL_LIBRARY_ENTRIES } from "../shared/model-library";
import { MODEL_WORKFLOW_COVERAGE } from "../shared/model-workflow-coverage";
import ModelLibraryDialog from "./ModelLibraryDialog";

afterEach(cleanup);

it("exports the same platform and specimen evidence for every offline catalog profile", () => {
  expect(Object.keys(MODEL_WORKFLOW_COVERAGE).sort()).toEqual(MODEL_LIBRARY_ENTRIES.map(p => p.id).sort());
  for (const profile of modelGuideProfiles()) {
    const coverage = MODEL_WORKFLOW_COVERAGE[profile.id];
    expect(profile.workflowCoverage).toEqual(coverage);
    for (const text of [coverage.macosArm64, coverage.windowsX64, coverage.linux, coverage.testedUse])
      expect(text.trim().length).toBeGreaterThan(15);
  }
  expect(MODEL_WORKFLOW_COVERAGE["bioimageio-nuclei-boundary-onnx"].windowsX64).toContain("Build 76");
  expect(MODEL_WORKFLOW_COVERAGE["organoidtracker-2"].testedUse).toContain("6,665 links");
  expect(MODEL_WORKFLOW_COVERAGE["plantseg-ovules-ds1x"].macosArm64).toContain("HTTP 403");
});

it("exposes the platform disclosure from the selected profile with its own acquisition evidence", () => {
  render(<ModelLibraryDialog initialModelId="mouse-embryo-live-3d" onClose={vi.fn()} examples={{}} reducedMotion />);
  fireEvent.click(screen.getByRole("button", { name: "Mouse Embryo Live 3D boundaries" }));
  const summary = screen.getByText("Platform support and tested use").closest("summary");
  expect(summary).toBeInTheDocument();
  fireEvent.click(summary!);
  const coverage = MODEL_WORKFLOW_COVERAGE["mouse-embryo-live-3d"];
  for (const item of [coverage.macosArm64,coverage.windowsX64,coverage.linux,coverage.testedUse])
    expect(screen.getByText(item)).toBeVisible();
  expect(screen.getByText(coverage.currentQualification!)).toBeVisible();
});
