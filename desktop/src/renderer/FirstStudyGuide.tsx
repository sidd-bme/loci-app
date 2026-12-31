import { useRef } from "react";

export type FirstStudyTab = "Display" | "Analyze" | "Population" | "Info";
interface Props {
  tab: FirstStudyTab;
  onNavigate: (tab: FirstStudyTab) => void;
  hasResult: boolean;
}

/** Only for the authored source. These links never configure or run an analysis. */
export function FirstStudyGuide({ tab, onNavigate, hasResult }: Props) {
  const guide = useRef<HTMLDetailsElement>(null);
  const navigate = (next: FirstStudyTab) => {
    const panel = guide.current;
    if (panel) {
      if (hasResult) panel.open = false;
      panel.querySelector("summary")?.focus({ preventScroll: true });
    }
    onNavigate(next);
  };
  return <details className="research-panel first-study-guide" open={!hasResult} ref={guide}>
    <summary>{hasResult ? "Expected example results" : "Measure three rectangles"}</summary>
    {hasResult ? <>
      <p>Reference values for the original three shapes, before any edits.</p>
      <table aria-label="Expected values for the three synthetic rectangles">
        <thead><tr><th scope="col">Label</th><th scope="col">Pixels</th><th scope="col">Area (µm²)</th><th scope="col">Mean</th></tr></thead>
        <tbody>
          <tr><th scope="row">1</th><td>320</td><td>80</td><td>100</td></tr>
          <tr><th scope="row">2</th><td>768</td><td>192</td><td>150</td></tr>
          <tr><th scope="row">3</th><td>512</td><td>128</td><td>200</td></tr>
        </tbody>
      </table>
      <p>Choose an object to see its outline. You can export provisional measurements before review.</p>
      <div className="research-actions">
        {tab !== "Population" && <button type="button" onClick={() => navigate("Population")}>Inspect objects</button>}
        {tab !== "Info" && <button type="button" onClick={() => navigate("Info")}>Export table</button>}
      </div>
    </> : tab === "Analyze" ? <>
      <p>Use <strong>Whole image</strong> and Channel 1 with no filters. Choose <strong>Classical methods → Components</strong>.</p>
      <dl>
        <dt>Above threshold</dt><dd>50</dd>
        <dt>Minimum object area (µm²)</dt><dd>1</dd>
      </dl>
      <div className="research-actions">
        <span>Then choose <strong>Run recipe</strong>.</span>
        <button type="button" onClick={() => navigate("Display")}>Inspect image</button>
      </div>
    </> : <>
      <p>This synthetic image is 256 × 256 pixels at 0.5 µm per pixel. Measure the shapes to compare their areas and mean intensities.</p>
      <button type="button" className="research-primary" onClick={() => navigate("Analyze")}>Segment &amp; measure</button>
    </>}
  </details>;
}
