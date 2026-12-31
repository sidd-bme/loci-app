import type { IpcRenderer } from "electron";
import {
  checkedPresentationFrame, presentationIndex, PRESENTATION_IPC as prefix,
  type PresentationApi, type PresentationOwnerApi, type PresentationState,
} from "./shared/presentation-api";

type PresentationIpc = Pick<IpcRenderer, "invoke" | "on" | "removeListener">;

export function createPresentationOwnerApi(ipc: PresentationIpc): PresentationOwnerApi {
  // Apply backpressure before a second large IPC clone. Main independently owns delivery.
  let pending: { generation: number; seq: number } | undefined;
  return {
    open: () => ipc.invoke(prefix + "open"),
    close: async generation => {
      if (presentationIndex(generation)) await ipc.invoke(prefix + "close", generation);
    },
    state: () => ipc.invoke(prefix + "state"),
    onState: listener => {
      const receive = (_event: unknown, state: PresentationState) => {
        if (typeof state?.open === "boolean" && presentationIndex(state.generation)) {
          listener({ open: state.open, generation: state.generation });
        }
      };
      ipc.on(prefix + "state-changed", receive);
      return () => { ipc.removeListener(prefix + "state-changed", receive); };
    },
    publish: async (generation, seq, frame) => {
      if (!presentationIndex(generation) || !presentationIndex(seq) ||
          (pending?.generation === generation && (frame !== null || seq <= pending.seq))) return false;
      const checked = frame === null ? null : checkedPresentationFrame(frame);
      if (checked === undefined) return false;
      const request = { generation, seq };
      pending = request;
      try {
        return await ipc.invoke(prefix + "publish", generation, seq, checked);
      } finally {
        if (pending === request) pending = undefined;
      }
    },
  };
}

export function createPresentationApi(ipc: PresentationIpc & Pick<IpcRenderer, "send">): PresentationApi {
  return {
    ready: () => ipc.invoke(prefix + "ready"),
    close: () => ipc.invoke(prefix + "dismiss"),
    ack: seq => {
      if (presentationIndex(seq)) ipc.send(prefix + "ack", seq);
    },
    onFrame: listener => {
      const receive = (_event: unknown, seq: number, frame: unknown) => {
        const checked = frame === null ? null : checkedPresentationFrame(frame);
        if (presentationIndex(seq) && checked !== undefined) listener(seq, checked);
      };
      ipc.on(prefix + "frame", receive);
      return () => { ipc.removeListener(prefix + "frame", receive); };
    },
  };
}
