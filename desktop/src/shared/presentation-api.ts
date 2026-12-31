export const PRESENTATION_IPC = "loci-presentation:";

export type PresentationState = { open: boolean; generation: number };
export type PresentationPane = { label: string; width: number; height: number; rgba: Uint8Array };
export type PresentationFrame = { title: string; detail: string; panes: PresentationPane[] };

export interface PresentationOwnerApi {
  /** Resolves when the renderer subscribes and signals ready, or when opening fails. */
  open(): Promise<PresentationState>;
  close(generation: number): Promise<void>;
  state(): Promise<PresentationState>;
  onState(listener: (state: PresentationState) => void): () => void;
  /** Increase seq for each publication, including clears. True means the child acknowledged it. */
  publish(generation: number, seq: number, frame: PresentationFrame | null): Promise<boolean>;
}

export interface PresentationApi {
  onFrame(listener: (seq: number, frame: PresentationFrame | null) => void): () => void;
  ready(): Promise<void>;
  ack(seq: number): void;
  close(): Promise<void>;
}

declare global {
  interface Window {
    lociPresentationOwner?: PresentationOwnerApi;
    lociPresentation?: PresentationApi;
  }
}

export function presentationIndex(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function record(value: unknown, keys: string[]): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || ArrayBuffer.isView(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return (prototype === Object.prototype || prototype === null) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function plainText(value: unknown): value is string {
  // Allow plane counters, common display units and separators without accepting paths.
  return typeof value === "string" && value.length <= 256 &&
    !/[\p{Cc}\p{Zl}\p{Zp}\u202a-\u202e\u2066-\u2069\\]|\bfile:\S/iu.test(value) &&
    !value.replace(/\d+\/\d+|\s\/\s|\bA\/B\b|[µμnm]?m\/px\b/gu, "").includes("/");
}

/** Whitelist the small envelope on both IPC boundaries. Never walk, stringify or copy pixel bytes. */
export function checkedPresentationFrame(value: unknown): PresentationFrame | undefined {
  if (!record(value, ["title", "detail", "panes"])) return;
  const { title, detail, panes } = value;
  if (!plainText(title) || !plainText(detail) || !Array.isArray(panes) ||
      (panes.length !== 1 && panes.length !== 2)) return;
  const checked: PresentationPane[] = [];
  for (let i = 0; i < panes.length; i++) {
    const pane: unknown = panes[i];
    if (!record(pane, ["label", "width", "height", "rgba"])) return;
    const { label, width, height, rgba } = pane;
    if (!plainText(label) || !presentationIndex(width) || !presentationIndex(height) ||
        width < 1 || height < 1 || width > 4096 || height > 4096 ||
        width * height * panes.length > 4_194_304 ||
        (i > 0 && (width !== checked[0].width || height !== checked[0].height))) return;
    // Structured clone includes the entire backing store, even for a tiny subarray.
    if (!(rgba instanceof Uint8Array) || !(rgba.buffer instanceof ArrayBuffer) ||
        rgba.byteOffset !== 0 || rgba.byteLength !== width * height * 4 ||
        rgba.buffer.byteLength !== rgba.byteLength ||
        ("resizable" in rgba.buffer && rgba.buffer.resizable)) return;
    checked.push({ label, width, height, rgba: new Uint8Array(rgba.buffer) });
  }
  return { title, detail, panes: checked };
}
