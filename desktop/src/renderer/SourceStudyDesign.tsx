import { useEffect, useState } from "react";
import type { StudyDesign } from "../shared/intensity-contracts";
import type { ResearchDesktopApi, ResearchSource } from "../shared/research-contracts";
import { isStudyDesign, StudyDesignValues } from "./StudyDesignValues";

interface Props {
  api: Pick<ResearchDesktopApi, "execute">;
  studyId: string;
  source: Pick<ResearchSource, "id" | "sha256">;
  refreshVersion: number;
}

interface SavedDesign {
  revision: number;
  design: StudyDesign | null;
}

function checkedDesign(value: unknown, studyId: string, sourceId: string, sha256: string): SavedDesign {
  const item = value as Record<string, unknown> | null;
  if (!item || Object.keys(item).sort().join(",") !== "design,revision,source_id,source_sha256,study_id" ||
    item.study_id !== studyId || item.source_id !== sourceId || item.source_sha256 !== sha256 ||
    typeof item.revision !== "number" || !Number.isSafeInteger(item.revision) || item.revision < 0 ||
    (item.revision === 0 ? item.design !== null : !isStudyDesign(item.design))) {
    throw new Error("The saved design does not match this image.");
  }
  return { revision: item.revision, design: item.design as StudyDesign | null };
}

function DesignReadout({ api, studyId, source }: Omit<Props, "refreshVersion">) {
  const [saved, setSaved] = useState<SavedDesign | null>(null);
  const [error, setError] = useState("");
  const { id: sourceId, sha256 } = source;
  useEffect(() => {
    let current = true;
    api.execute("sample_sheet_source_design", { study_id: studyId, source_id: sourceId, source_sha256: sha256 })
      .then(value => { if (current) setSaved(checkedDesign(value, studyId, sourceId, sha256)); })
      .catch(reason => { if (current) setError(reason instanceof Error ? reason.message : "Could not read this image's study design."); });
    return () => { current = false; };
  }, [api, studyId, sourceId, sha256]);

  if (error) return <p role="alert">{error}</p>;
  if (!saved) return <p role="status">Reading saved design…</p>;
  if (!saved.design) return <p>No extended study design has been saved for this image.</p>;
  return <div data-study-design-revision={saved.revision}>
    <p>Saved design · revision {saved.revision}</p>
    <StudyDesignValues value={saved.design} />
  </div>;
}

export function SourceStudyDesign(props: Props) {
  const [open, setOpen] = useState(false);
  const [reload, setReload] = useState(0);
  const key = JSON.stringify([props.studyId, props.source.id, props.source.sha256, props.refreshVersion, reload]);
  return <details className="study-sample-technical" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>Study design</summary>
    {open && <>
      <DesignReadout key={key} api={props.api} studyId={props.studyId} source={props.source} />
      <button type="button" onClick={() => setReload(value => value + 1)}>Refresh design</button>
    </>}
  </details>;
}
