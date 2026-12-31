import { useImperativeHandle, useRef, useState, type Ref } from "react";
import type { ResearchDesktopApi, ResearchSnapshot, ResearchSource, ResearchWorkspaceChange } from "../shared/research-contracts";

import { RecordPage } from "./ResultHistoryPage";
import { ResultSearchDialog, type SearchNavigation } from "./ResultSearchDialog";
import { resultSummary } from "./result-presentation";
import { resultTitle } from "./result-title";

export type WorkspaceActions = { closeImages(ids: readonly string[]): Promise<boolean> };

/** Closing/clearing changes the working list; original files and history remain. */
export function WorkspaceRecordActions({ api, snapshot, source, busy, onBusy, onChange, onError, finder, actionsRef, comparison }: {
  comparison?: React.ReactNode;
  actionsRef?: Ref<WorkspaceActions>;
  finder?: SearchNavigation;
  api: Pick<ResearchDesktopApi, "updateWorkspace" | "searchResults" | "cancelResultSearch">; snapshot: ResearchSnapshot; source: ResearchSource | null; busy: boolean;
  onBusy: (value: string | null) => void; onChange: (snapshot: ResearchSnapshot) => void;
  onError: (message: string) => void;
}) {
  const [undo, setUndo] = useState<{ request: ResearchWorkspaceChange; message: string } | null>(null);
  const updating = useRef(false);
  const [working, setWorking] = useState(false);
  const workspace = snapshot.workspace ?? { revision: 0, closed_sources: [], hidden_results: [] };
  const results = snapshot.results.filter((item) => item.source_id === source?.id);
  const hidden = workspace.hidden_results.filter((item) => item.source_id === source?.id);
  const disabled = busy || working || !api.updateWorkspace;
  const change = async (request: ResearchWorkspaceChange, message: string, isUndo = false) => {
    if (updating.current || disabled || !api.updateWorkspace || request.expected_revision !== workspace.revision) return false;
    updating.current = true;
    setWorking(true); onBusy("Updating working list");
    try {
      const next = await api.updateWorkspace(request);
      if (!next.workspace || next.workspace.revision !== request.expected_revision + 1)
        throw new Error("The saved working list did not match this change. Reopen the study to verify it.");
      onChange(next);
      setUndo(isUndo ? null : { message, request: { expected_revision: next.workspace.revision,
        sources: request.sources.map((item) => ({ ...item, visible: !item.visible })),
        results: request.results.map((item) => ({ ...item, visible: !item.visible })) } });
      return true;
    } catch (error) { onError(error instanceof Error ? error.message : "Could not update the working list."); return false; }
    finally { updating.current = false; setWorking(false); onBusy(null); }
  };
  const closeImages = (ids: readonly string[]) => {
    const selected = new Set(ids);
    const targets = snapshot.sources.filter(item => selected.has(item.id));
    if (!targets.length || targets.length !== selected.size) return Promise.resolve(false);
    return change({
      expected_revision: workspace.revision, results: [],
      sources: targets.map(item => ({ id: item.id, sha256: item.sha256, visible: false })),
    }, targets.length === 1 ? `Closed "${targets[0].name}".` : `Closed ${targets.length} images.`);
  };
  // The rail and Manage have different targets, but one revision-bound inverse.
  useImperativeHandle(actionsRef, () => ({ closeImages }));
  return <div className="workspace-record-actions">
    {finder && <ResultSearchDialog {...finder} api={api} sourceId={source?.id ?? null}
      snapshot={snapshot} disabled={busy || working}
      restore={api.updateWorkspace && (request => change(request, request.sources.length ? "Image reopened and result restored." : "Result restored."))} />}
    <details><summary>Manage images & results</summary><div>
      {comparison}
      {source && <>
        <button disabled={disabled} title={`Close ${source.name}`} onClick={() => void closeImages([source.id])}>Close image</button>
        <button disabled={disabled || !results.length} onClick={() => void change({ expected_revision: workspace.revision,
          sources: [], results: results.map((item) => ({ id: item.id, revision_hash: item.revision_hash, visible: false })) }, "Results cleared from list.")}>Clear image results</button>
      </>}
      <small>Original files and history are preserved. Restore items here.</small>
      {workspace.closed_sources.length > 0 && <div className="workspace-restorable"><span>Closed images</span>
        <RecordPage records={workspace.closed_sources} key={snapshot.project.project_id} label="Closed image pages" noun="Images">
          {items => items.map(item => <button key={item.id} disabled={disabled} title={item.name}
            aria-label={`Reopen ${item.name}`} onClick={() => void change({ expected_revision: workspace.revision,
              sources: [{ id: item.id, sha256: item.sha256, visible: true }], results: [] }, "Image reopened.")}>
            {item.name}
          </button>)}
        </RecordPage>
      </div>}
      {hidden.length > 0 && <div className="workspace-restorable"><span>Cleared results</span>
        <RecordPage records={hidden} key={source?.id} label="Cleared result pages" noun="Results">
          {(items, start) => <>
            {items.map((item, index) => <button key={item.id} disabled={disabled}
              aria-label={`Restore ${source?.name ?? "image"}, ${resultTitle(item)}, ${resultSummary(item, false)}, Run ${start + index + 1}`}
              onClick={() => void change({
                expected_revision: workspace.revision, sources: [],
                results: [{ id: item.id, revision_hash: item.revision_hash, visible: true }],
              }, "Result restored.")}>
              {resultTitle(item)}<small>{resultSummary(item)}, Run {start + index + 1}</small>
            </button>)}
            <details><summary>Technical record</summary><div>
              {items.map((item, index) => <p key={item.id}>
                Run {start + index + 1}, {resultTitle(item)}
                <br />Result <code style={{ overflowWrap: "anywhere" }}>{item.id}</code>
                <br />Revision <code style={{ overflowWrap: "anywhere" }}>{item.revision_hash}</code>
              </p>)}
            </div></details>
          </>}
        </RecordPage>
      </div>}
    </div></details>
    {undo && workspace.revision === undo.request.expected_revision && <div className="workspace-change-receipt" role="status"><span>{undo.message}</span>
      <button disabled={disabled} onClick={() => void change(undo.request, "", true)}>Undo</button></div>}
  </div>;
}
