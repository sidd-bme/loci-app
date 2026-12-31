import type { PresentationFrame, PresentationPane } from "../shared/presentation-api";
import type { DisplayChannel, DisplayProjection } from "../shared/display-inspector-api";
import type { ResearchSelection, ResearchSource } from "../shared/research-contracts";
import type { MaskPair } from "./AgreementMaskPair";
import type { ResolvedResultPlaneOverlay } from "./result-plane-overlay";
import { sourceToScreen, type Camera, type ImageExtent, type ViewportSize } from "./viewer-camera";

export type PresentationLane = "image" | "A" | "B";
/** Renderer-only identity of one completed A → B display copy. */
export type DisplayMatch = { a: readonly DisplayChannel[]; b: readonly DisplayChannel[] };
export type PresentedMasks = { pair: MaskPair; roles: [string, string] };
type MaskPlacement = PresentedMasks & { x: number; y: number; w: number; h: number };
type Paint = {
  surface: HTMLCanvasElement; title: string; detail: string;
  linked?: Camera; camera?: Camera; masks?: MaskPlacement;
  channels?: readonly DisplayChannel[];
  displayMatch?: DisplayMatch;
  rgb?: boolean;
};

export function presentationCaption(source: ResearchSource, selection: ResearchSelection,
  channels: DisplayChannel[], projection: DisplayProjection, badge: string, name = source.name) {
  const title = name.split(/[/\\]/u).pop()?.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, "").trim();
  const visible = channels.filter(c => c.visible && (c.opacity ?? 1) > 0).map(c => c.channel + 1);
  const channel = ["RGB", "RGBA"].includes(source.metadata.sample_semantics ?? "")
    ? (source.metadata.dimensions?.c ?? 1) > 1 ? "RGB Ch " + (selection.c + 1) : "RGB" : visible.length ? "Ch " + (visible.length <= 6 ? visible.join(", ") : visible.length + " visible") : "Channels off";
  const z = projection === "plane" ? "Z " + (selection.z + 1)
    : (projection === "max" ? "Max" : "Mean") + " Z " + (selection.z + 1) + "–" + (selection.z_stop ?? selection.z + 1);
  return {
    title: title && !/file:/iu.test(title) ? title.slice(0, 160) : "Image",
    detail: [
      channel,
      source.metadata.dimensions?.z === 1 && projection === "plane" ? "" : z,
      source.metadata.dimensions?.t === 1 ? "" : "T " + (selection.t + 1),
      badge,
    ].filter(Boolean).join("   "),
  };
}

/** Put a differing display transform before a long filename. Channel data
 * stays in this renderer. Only the resulting human-readable caption travels. */
export function comparisonLabel(side: "A" | "B", pane: Paint, peer: Paint): string {
  const visible = (channel: DisplayChannel) => channel.visible && (channel.opacity ?? 1) > 0;
  const channels = pane.channels?.filter(visible) ?? [];
  const others = peer.channels?.filter(visible) ?? [];
  const settings: string[] = [];
  for (const channel of channels) {
    const other = channels.length === 1 && others.length === 1 ? others[0] :
      others.find((candidate) => candidate.channel === channel.channel);
    if (!other) continue;
    const differences = [];
    if (channel.gamma !== other.gamma) differences.push("Gamma " + channel.gamma);
    if (channel.low !== other.low || channel.high !== other.high) {
      differences.push(channel.low != null && channel.high != null
        ? "Range " + channel.low + "–" + channel.high : "Contrast differs");
    }
    if (!pane.rgb && !peer.rgb && channel.color.toLowerCase() !== other.color.toLowerCase()) {
      differences.push(/^#[0-9a-f]{6}$/i.test(channel.color) ? "LUT " + channel.color.toUpperCase() : "LUT differs");
    }
    if ((channel.opacity ?? 1) !== (other.opacity ?? 1))
      differences.push("Opacity " + Number(((channel.opacity ?? 1) * 100).toPrecision(4)) + "%");
    if (differences.length) {
      settings.push((channels.length === 1 ? "" : "Ch " + (channel.channel + 1) + " ") + differences.join(", "));
    }
  }
  const difference = settings.length > 1 ? "Multiple display adjustments" : settings[0];
  return [side, difference, pane.detail, pane.title].filter(Boolean).join("   ");
}

export function comparisonDetail(a: Paint, b: Paint) {
  const clamped = a.linked && (a.camera?.scale !== b.camera?.scale || a.camera?.x !== b.camera?.x || a.camera?.y !== b.camera?.y);
  const navigation = clamped ? "Linked, different view limits" : a.linked ? "Linked pan and zoom" : "Independent views";
  const match = a.displayMatch;
  // Equal default ranges do not imply a deliberate match or equal signal.
  return match && match === b.displayMatch && a.channels === match.a && b.channels === match.b
    ? navigation + "   Display settings matched (A → B)" : navigation;
}

// Labels may use a cropped grid on a lower pyramid level. Transform pixel edges
// through the same registered overlay and camera that painted the source.
export function placeMasks(masks: PresentedMasks, overlay: ResolvedResultPlaneOverlay,
  camera: Camera, size: ViewportSize, extent: ImageExtent, scaleX: number, scaleY = scaleX): MaskPlacement {
  const [y, x] = masks.pair.bbox_start;
  const [h, w] = masks.pair.shape;
  const dx = overlay.width / overlay.pixelWidth, dy = overlay.height / overlay.pixelHeight;
  const origin = sourceToScreen(camera, size, extent, overlay.left + x * dx, overlay.top + y * dy);
  return { ...masks, x: origin.x * scaleX, y: origin.y * scaleY,
    w: w * dx * camera.scale * scaleX, h: h * dy * camera.scale * extent.aspectY * scaleY };
}

export function presentationSize(width: number, height: number, count: 1 | 2) {
  const scale = Math.min(1, 4096 / Math.max(width, height), Math.sqrt(4_194_304 / (width * height * count)));
  return { width: Math.max(1, Math.floor(width * scale)), height: Math.max(1, Math.floor(height * scale)) };
}

function contextFor(canvas: HTMLCanvasElement, width: number, height: number, read = false) {
  if (canvas.width !== width) canvas.width = width;
  if (canvas.height !== height) canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: read });
  if (!ctx) throw new Error("Display canvas unavailable");
  return ctx;
}

// Reuse bounded scratch storage. The workspace canvas is never read back or
// touched by presentation labels. Only the two verified masks are coloured.
export function frameComposer() {
  const stage = document.createElement("canvas");
  const stencil = document.createElement("canvas");
  return (a: Paint, b?: Paint): PresentationFrame => {
    const { masks } = a;
    const { width, height } = presentationSize(a.surface.width, a.surface.height, masks || b ? 2 : 1);
    const ctx = contextFor(stage, width, height, true);
    const pane = (label: string, { surface }: Paint, flag?: 1 | 2): PresentationPane => {
      const scale = Math.min(width / surface.width, height / surface.height);
      const x = (width - surface.width * scale) / 2, y = (height - surface.height * scale) / 2;
      ctx.fillStyle = "#151515";
      ctx.fillRect(0, 0, width, height);
      ctx.imageSmoothingEnabled = scale < 1;
      ctx.drawImage(surface, x, y, surface.width * scale, surface.height * scale);
      if (masks && flag) {
        const { shape: [h, w], membership } = masks.pair;
        const mask = contextFor(stencil, w, h);
        const pixels = mask.createImageData(w, h);
        const color = flag === 1 ? [111, 201, 238, 150] : [245, 182, 93, 150];
        for (let i = 0; i < w * h; i++) {
          if (Number(membership![i]) & flag) pixels.data.set(color, 4 * i);
        }
        mask.putImageData(pixels, 0, 0);
        ctx.imageSmoothingEnabled = false;
        ctx.drawImage(stencil, x + masks.x * scale, y + masks.y * scale, masks.w * scale, masks.h * scale);
      }
      return { label: label.slice(0, 256), width, height,
        rgba: new Uint8Array(ctx.getImageData(0, 0, width, height).data.buffer) };
    };
    if (masks) {
      const { pair, roles } = masks;
      return { title: a.title, detail: a.detail + "   " + (pair.union_pixels - pair.intersection_pixels) + " differing px",
        panes: [pane(roles[0] + "   #" + pair.prediction_label, a, 1),
          pane(roles[1] + "   #" + pair.reference_label, a, 2)] };
    }
    if (b) return {
      title: "Compare images", detail: comparisonDetail(a, b),
      panes: [pane(comparisonLabel("A", a, b), a), pane(comparisonLabel("B", b, a), b)],
    };
    return { title: a.title, detail: a.detail, panes: [pane("", a)] };
  };
}

type Send = (frame: PresentationFrame | null) => Promise<boolean>;
export type PresentationStream = ReturnType<typeof presentationStream>;

/** Collect paints before allocating pixels. A slow display can hold up one
 * upload, never a queue. A clear revokes the last frame immediately. */
export function presentationStream(send: Send, failed: () => void, compose = frameComposer()) {
  const views = new Map<PresentationLane, Paint>();
  const backdrop = document.createElement("canvas");
  let timing = 0, sequence = 0, next = 0;
  let sending = false, dirty = false, showing = false, closed = false;

  function schedule() {
    if (closed || sending || timing || !dirty) return;
    timing = window.setTimeout(flush, Math.max(0, next - performance.now()));
  }
  function fail() {
    if (closed) return;
    closed = true;
    failed();
  }
  function transmit(frame: PresentationFrame | null) {
    const id = ++sequence;
    showing = frame !== null;
    sending = true;
    void send(frame).then(ok => {
      if (id !== sequence || closed) return;
      sending = false;
      if (!ok) fail();
      else schedule();
    }, () => { if (id === sequence) fail(); });
  }
  function flush() {
    timing = 0;
    if (closed || sending || !dirty) return;
    dirty = false;
    const solo = views.get("image");
    const a = solo ?? views.get("A"), b = solo ? undefined : views.get("B");
    if (!a || (!solo && !b)) return;
    // Wait for both repaints when the user copies settings or edits a matched display.
    if (b && a.displayMatch !== b.displayMatch) return;
    // Never mix one newly navigated linked pane with the other pane's old camera.
    if (b && (a.linked?.x !== b.linked?.x || a.linked?.y !== b.linked?.y || a.linked?.scale !== b.linked?.scale)) return;
    next = performance.now() + 50;
    try { transmit(compose(a, b)); } catch { fail(); }
  }
  return {
    // Only used in verified mask comparison, immediately before rendering
    // the workspace's own overlay. Coordinates stay in backing pixels.
    copySource(surface: HTMLCanvasElement) {
      const { width, height } = presentationSize(surface.width, surface.height, 2);
      try {
        contextFor(backdrop, width, height).drawImage(surface, 0, 0, width, height);
        return backdrop;
      } catch {
        fail();
        return null;
      }
    },
    paint(lane: PresentationLane, view: Paint | null) {
      if (closed) return;
      if (view) {
        views.set(lane, view);
        dirty = true;
        schedule();
      } else {
        views.delete(lane);
        dirty = false;
        if (showing) transmit(null);
      }
    },
    dispose() {
      closed = true;
      window.clearTimeout(timing);
      views.clear();
    },
  };
}
