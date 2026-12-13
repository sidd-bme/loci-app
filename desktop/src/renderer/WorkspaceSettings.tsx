import { useCallback, useEffect, useImperativeHandle, useState, type Ref } from "react";
import type { LociDesktopApi } from "../shared/contracts";
import type { ComputeSettingsApi } from "./ComputeSettingsLocal";
import type { ModelLibrarySelectionId } from "../shared/model-library";
import SettingsDialog, { type SettingsPage } from "./SettingsDialog";
import SetupDialog from "./SetupDialog";
import type { SetupSnapshot } from "../shared/setup";
import UserGuideDialog from "./UserGuideDialog";
import type { AgentSettingsProps } from "./AgentSettings";
import type { WorkbenchTab } from "./workbench-discovery";
import type { UserPreferences } from "./preferences";

/** Only the active workbench publishes destinations. No grants are created here. */
export interface SettingsWorkbench {
  study?: AgentSettingsProps["study"];
  openTool?: (tab: WorkbenchTab) => boolean;
  openModels: (id: ModelLibrarySelectionId) => boolean;
}

export type WorkspaceSettingsHandle = {
  updateWorkbench(context: SettingsWorkbench | null): void;
  open(page?: SettingsPage): void;
  openGuide(sectionId?: string): void;
  isOpen(): boolean;
};

/** Keep opening and closing Settings out of the image workbench's render path. */
export default function WorkspaceSettings({ ref, api, computeApi, agentApi, preferences, onChange, preferenceError }: {
  ref: Ref<WorkspaceSettingsHandle>;
  api?: LociDesktopApi;
  agentApi?: AgentSettingsProps["api"];
  computeApi?: ComputeSettingsApi;
  preferences: UserPreferences;
  onChange: (next: UserPreferences) => void;
  preferenceError: string;
}) {
  const [workbench, updateWorkbench] = useState<SettingsWorkbench | null>(null);
  const [route, setRoute] = useState<{ page: SettingsPage; revision: number } | null>(null);
  const [guide, setGuide] = useState<{ sectionId?: string } | null>(null);

  const [setup, setSetup] = useState<{ snapshot: SetupSnapshot | null; manage: boolean } | null>(null);
  useEffect(() => {
    let current = true;
    void window.lociSetup?.read().then(snapshot => {
      if (current && ["first", "installer"].includes(snapshot.entry))
        setSetup(previous => previous ?? { snapshot, manage: false });
    }).catch(() => { /* Setup remains accessible in Settings if the first read fails. */ });
    return () => { current = false; };
  }, []);

  const open = useCallback((page?: SettingsPage) => {
    setGuide(null);
    setRoute(current => current && !page ? current : {
      page: page ?? "appearance", revision: (current?.revision ?? 0) + 1,
    });
  }, []);
  const openGuide = useCallback((sectionId?: string) => setGuide({ sectionId }), []);
  useImperativeHandle(ref, () => ({ open, openGuide, updateWorkbench, isOpen: () => route !== null || guide !== null || setup !== null }), [open, openGuide, route, guide, setup]);

  useEffect(() => api?.onSettingsRequested(open), [api, open]);
  useEffect(() => window.lociUpdates?.onRequested(() => open("updates")), [open]);
  useEffect(() => api?.onGuideRequested?.(() => openGuide()), [api, openGuide]);
  useEffect(() => {
    const handleShortcut = (event: KeyboardEvent) => {
      if (setup || event.defaultPrevented || event.repeat || event.isComposing) return;
      if ((event.metaKey || event.ctrlKey) && event.key === ",") {
        event.preventDefault();
        open();
      } else if (event.key === "F1") {
        event.preventDefault();
        openGuide();
      }
    };
    window.addEventListener("keydown", handleShortcut);
    return () => window.removeEventListener("keydown", handleShortcut);
  }, [open, openGuide, setup]);

  const openTool = workbench?.openTool;
  const visitTool = openTool && ((tab: WorkbenchTab) => {
    if (openTool(tab)) setRoute(null);
  });

  return <>
    {route && <SettingsDialog active={!guide && !setup} preferences={preferences} computeApi={computeApi}
      agents={{ study: workbench?.study, api: agentApi, onOpenPermissions: visitTool && (projectId => {
        if (projectId === workbench?.study?.project.project_id) visitTool("Agent");
      }) }}
      onManageSetup={window.lociSetup ? () => setSetup({ snapshot: null, manage: true }) : undefined}
      onOpenModel={workbench ? id => { if (workbench.openModels(id)) setRoute(null); } : undefined}
      onComputeStudyChanged={api?.onComputeStudyChanged}
      initialPage={route.page} navigationRevision={route.revision} preferenceError={preferenceError}
      onChange={onChange} onClose={() => setRoute(null)} onOpenGuide={openGuide}
      onQuit={() => api?.requestQuit()} />}
    {setup && window.lociSetup && <SetupDialog api={window.lociSetup} desktop={api} initial={setup.snapshot}
      manage={setup.manage} inStudy={!!workbench?.study} onClose={() => setSetup(null)} />}
    {guide && !setup && <UserGuideDialog initialSection={guide.sectionId} onOpenTool={visitTool} onClose={() => setGuide(null)} />}
  </>;
}
