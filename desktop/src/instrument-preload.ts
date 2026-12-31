import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { DataIntent, InstrumentApi } from "./shared/instrument";

const api: InstrumentApi = {
  session: () => ipcRenderer.invoke("loci-instrument:session"),
  choose: binding => ipcRenderer.invoke("loci-instrument:choose", binding),
  drop: (binding, files) => ipcRenderer.invoke("loci-instrument:drop", binding, files.map(file => webUtils.getPathForFile(file))),
  read: (binding, key, view) => ipcRenderer.invoke("loci-instrument:read", binding, key, view),
  keep: (binding, key, view) => ipcRenderer.invoke("loci-instrument:keep", binding, key, view),
  exportView: (binding, key, savedView) => ipcRenderer.invoke("loci-instrument:export", binding, key, savedView),
  grant: (binding, key, savedView) => ipcRenderer.invoke("loci-instrument:grant", binding, key, savedView),
  verifyView: (binding, key) => ipcRenderer.invoke("loci-instrument:verify", binding, key),
  relink: (binding, key) => ipcRenderer.invoke("loci-instrument:relink", binding, key),
  saveStudyAs: binding => ipcRenderer.invoke("loci-instrument:save-as", binding),
  findAssayImages: (binding, key, hash, index) => ipcRenderer.invoke("loci-instrument:find-images", binding, key, hash, index),
  showStudy: () => ipcRenderer.invoke("loci-instrument:show-study"),
  onCommand: listener => {
    const handler = (_: Electron.IpcRendererEvent, command: DataIntent) => listener(command);
    ipcRenderer.on("loci-instrument:command", handler);
    return () => { ipcRenderer.removeListener("loci-instrument:command", handler); };
  },
  onCopy: listener => {
    const handler = () => listener();
    ipcRenderer.on("loci-instrument:copy", handler);
    return () => { ipcRenderer.removeListener("loci-instrument:copy", handler); };
  },
};
contextBridge.exposeInMainWorld("lociInstrument", api);
