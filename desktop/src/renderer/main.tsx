import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { rendererRole } from "./renderer-role";
import "./styles.css";

const root = document.getElementById("root");

if (!root) throw new Error("Loci renderer root was not found.");

const reactRoot = createRoot(root);
async function startRenderer(): Promise<void> {
  // The main process chooses the role from the native sender; URL parameters cannot grant it.
  const presentation = window.lociPresentation;
  if (presentation) {
    const { PresentationWindow } = await import("./PresentationWindow");
    reactRoot.render(<StrictMode><PresentationWindow api={presentation} /></StrictMode>);
    return;
  }
  const instrument = window.lociInstrument;
  if (instrument) {
    const { InstrumentWorkspace } = await import("./instrument/InstrumentWorkspace");
    reactRoot.render(<StrictMode><InstrumentWorkspace api={instrument} /></StrictMode>);
    return;
  }
  const cytometry = window.lociCytometry;
  if (cytometry) {
    const { CytometryWorkspace } = await import("./CytometryWorkspace");
    reactRoot.render(<StrictMode><CytometryWorkspace api={cytometry} /></StrictMode>);
    return;
  }
  const molecular = window.lociMolecular;
  if (molecular) {
    const { MolecularWorkspace } = await import("./MolecularWorkspace");
    reactRoot.render(<StrictMode><MolecularWorkspace api={molecular} /></StrictMode>);
    return;
  }
  const display = window.lociDisplayInspector;
  if (display) {
    const { DetachedDisplayInspector } = await import("./DetachedDisplayInspector");
    reactRoot.render(<StrictMode><DetachedDisplayInspector api={display} /></StrictMode>);
    return;
  }
  const studyNavigator = window.lociStudyNavigator;
  if (studyNavigator) {
    const { DetachedStudyNavigator } = await import("./DetachedStudyNavigator");
    reactRoot.render(<StrictMode><DetachedStudyNavigator api={studyNavigator} /></StrictMode>);
    return;
  }
  const windows = window.lociImageWindows;
  const agent = window.lociAgentWorkspace;
  const role = await rendererRole(agent, windows);
  if (role === "workspace" && agent) {
    const { DetachedAgentWorkspace } = await import("./DetachedAgentWorkspace");
    reactRoot.render(<StrictMode><DetachedAgentWorkspace api={agent} /></StrictMode>);
    return;
  }
  if (role === "image" && windows) {
    const { DetachedImageWindow } = await import("./DetachedImageWindow");
    reactRoot.render(<StrictMode><DetachedImageWindow api={windows} /></StrictMode>);
    return;
  }
  const { default: App } = await import("./App");
  reactRoot.render(<StrictMode><App /></StrictMode>);
}
void startRenderer().catch(() => {
  reactRoot.render(<main role="alert"><h1>Loci could not open this window</h1>
    <p>Close this window and reopen it from the workspace.</p></main>);
});
