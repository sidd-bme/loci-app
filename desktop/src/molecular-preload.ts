import { contextBridge, ipcRenderer } from "electron";
import type { MolecularWindowApi } from "./shared/molecular";

const api: MolecularWindowApi = {
  choose: () => ipcRenderer.invoke("loci-molecular:choose"),
  comparisons: () => ipcRenderer.invoke("loci-molecular:comparisons"),
  fromStudy: sha => ipcRenderer.invoke("loci-molecular:from-study", sha),
  retain: request => ipcRenderer.invoke("loci-molecular:retain", request),
  exportComparison: token => ipcRenderer.invoke("loci-molecular:export-comparison", token),
  grantCounts: token => ipcRenderer.invoke("loci-molecular:grant-counts", token),
  measureRegion: query => ipcRenderer.invoke("loci-molecular:measure-region", query),
  regionAction: (token, action, sha) => ipcRenderer.invoke("loci-molecular:region-action", token, action, sha),
  cancelRead: () => ipcRenderer.invoke("loci-molecular:cancel-read"),
  openField: (token, center) => ipcRenderer.invoke("loci-molecular:field", token, center),
  compareBoundary: request => ipcRenderer.invoke("loci-molecular:compare", request),
  saveComparison: request => ipcRenderer.invoke("loci-molecular:save", request),
  verifyOriginal: token => ipcRenderer.invoke("loci-molecular:verify", token),
  setDraft: (token, dirty) => ipcRenderer.invoke("loci-molecular:draft", token, dirty),
  confirmLeave: () => ipcRenderer.invoke("loci-molecular:leave"),
  study: () => ipcRenderer.invoke("loci-molecular:study"),
  readMarker: request => ipcRenderer.invoke("loci-molecular:marker", request),
  getCytAssistGene: request => ipcRenderer.invoke("loci-molecular:gene", request),
  execute: (operation, request) => ipcRenderer.invoke("loci-molecular:image", operation, request),
  reveal: request => ipcRenderer.invoke("loci-molecular:reveal", request),
  focusStudy: () => ipcRenderer.invoke("loci-molecular:focus"),
  onDetached: listener => {
    const notify = () => listener();
    ipcRenderer.on("loci-molecular:detached", notify);
    return () => ipcRenderer.removeListener("loci-molecular:detached", notify);
  },
  onSectionRead: listener => {
    const notify = () => listener();
    ipcRenderer.on("loci-molecular:section-read", notify);
    return () => ipcRenderer.removeListener("loci-molecular:section-read", notify);
  },
  onFind: listener => {
    const notify = () => listener();
    ipcRenderer.on("loci-molecular:find", notify);
    return () => ipcRenderer.removeListener("loci-molecular:find", notify);
  },
};
contextBridge.exposeInMainWorld("lociMolecular", api);
