import { useId, useRef, useState, type ReactNode } from "react";
import { Columns2, Image } from "lucide-react";

export type StudySection = "samples" | "summary" | "cells" | "intensity" | "batch" | "corrections" | "storage";
const help: Record<StudySection, string> = {
  samples: "Assign samples, conditions and replicate identities to images.",
  summary: "Summarize measurements by image or condition and export tables.",
  cells: "Explore linked cells and saved populations across fields.",
  intensity: "Compare fluorescence measurements across study images.",
  batch: "Apply a recipe across selected images and review batch progress.",
  corrections: "Review correction records across study results.",
  storage: "Inspect study files, linked inputs and their recorded sizes.",
};
const labels: Record<StudySection, string> = {
  samples: "Samples", summary: "Summary", cells: "Cells", intensity: "Intensity", batch: "Batch", corrections: "Corrections", storage: "Storage",
};

/** Keep the draft after first use. Removing the keyed section resets its lifetime. */
function StudyContent({ active, children }: { active: boolean; children: ReactNode }) {
  const [visited, setVisited] = useState(active);
  if (active && !visited) setVisited(true);
  return active || visited ? children : null;
}

export function StudyWorkspace({ active, section, onSection, focused, onToggleFocus, sourceName,
  samples, summary, cells, intensity, batch, corrections, storage }: {
  active: boolean;
  section: StudySection;
  onSection: (section: StudySection) => void;
  focused: boolean;
  onToggleFocus: () => void;
  sourceName?: string;
  samples: ReactNode;
  summary?: ReactNode;
  cells: ReactNode;
  intensity: ReactNode;
  batch: ReactNode;
  corrections?: ReactNode;
  storage?: ReactNode;
}) {
  const id = useId();
  const buttons = useRef<Partial<Record<StudySection, HTMLButtonElement | null>>>({});
  const sections: StudySection[] = ["samples"];
  if (summary) sections.push("summary");
  sections.push("cells", "intensity", "batch");
  if (corrections) sections.push("corrections");
  if (storage) sections.push("storage");
  const selected = sections.includes(section) ? section : "samples";
  const panels = { samples, summary, cells, intensity, batch, corrections, storage };
  return <section className="study-workspace-host" hidden={!active} aria-label="Study workspace">
    <div className="study-workspace-toolbar">
      <span className="study-linked-source">
        <Image aria-hidden="true" /><span>Linked image: <strong tabIndex={sourceName ? 0 : undefined}
          title={sourceName}>{sourceName ?? "No image selected"}</strong></span>
      </span>
      <button type="button" aria-pressed={focused} onClick={onToggleFocus}>
        <Columns2 aria-hidden="true" />{focused ? "Show image" : "Focus study"}
      </button>
    </div>
    <div className="study-section-tabs" data-help-group="below" role="tablist" aria-label="Study sections">
      {sections.map((name, index) => <button key={name} ref={(node) => { buttons.current[name] = node; }}
        type="button" role="tab" title={help[name]} id={`${id}-tab-${name}`} aria-controls={`${id}-panel-${name}`}
        aria-selected={selected === name} tabIndex={selected === name ? 0 : -1}
        onClick={() => onSection(name)} onKeyDown={(event) => {
          const next = event.key === "ArrowRight" ? sections[(index + 1) % sections.length] :
            event.key === "ArrowLeft" ? sections[(index + sections.length - 1) % sections.length] :
            event.key === "Home" ? sections[0] : event.key === "End" ? sections.at(-1) : null;
          if (!next) return;
          event.preventDefault(); onSection(next); buttons.current[next]?.focus();
        }}>{labels[name]}</button>)}
    </div>
    <div className="study-workspace-body">
      {sections.map((name) => <div key={name} id={`${id}-panel-${name}`} role="tabpanel"
        aria-labelledby={`${id}-tab-${name}`} tabIndex={0} hidden={selected !== name}>
        <StudyContent active={active && selected === name}>{panels[name]}</StudyContent>
      </div>)}
    </div>
  </section>;
}
