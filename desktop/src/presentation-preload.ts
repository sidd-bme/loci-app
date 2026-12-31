import { contextBridge, ipcRenderer } from "electron";
import { createPresentationApi } from "./presentation-bridge";

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld("lociPresentation", createPresentationApi(ipcRenderer));
}
