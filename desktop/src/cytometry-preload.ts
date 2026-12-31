import { contextBridge, ipcRenderer } from "electron";
import type { CytometryApi } from "./shared/cytometry";

const api: CytometryApi = {
  open: () => ipcRenderer.invoke("loci-cytometry:choose"),
  analyze: (token, request) => ipcRenderer.invoke("loci-cytometry:analyze", token, request),
  loadStrategy: token => ipcRenderer.invoke("loci-cytometry:strategy", token),
  export: (tokens, request, format) => ipcRenderer.invoke("loci-cytometry:export", tokens, request, format),
  cancel: () => ipcRenderer.invoke("loci-cytometry:cancel"),
  setDirty: dirty => ipcRenderer.invoke("loci-cytometry:dirty", dirty),
};
contextBridge.exposeInMainWorld("lociCytometry", api);
