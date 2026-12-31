import { useLayoutEffect, useRef, useState } from "react";
import { Pin, PinOff } from "lucide-react";
import type { PresentationApi, PresentationFrame } from "../shared/presentation-api";
import "./PresentationWindow.css";

type Caption = { title: string; detail: string; labels: string[]; aspect: number };

export function PresentationWindow({ api }: { api: PresentationApi }) {
  const canvases = useRef<(HTMLCanvasElement | null)[]>([]);
  const pinned = useRef(false);
  const [holding, setHolding] = useState(false);
  const [caption, setCaption] = useState<Caption>();
  const latest = useRef<PresentationFrame | null>(null);
  const draw = (frame: PresentationFrame | null) => {
    for (const [index, canvas] of canvases.current.entries()) {
      if (!canvas) continue;
      const pane = frame?.panes[index];
      if (!pane) {
        canvas.width = canvas.height = 1;
        continue;
      }
      if (canvas.width !== pane.width) canvas.width = pane.width;
      if (canvas.height !== pane.height) canvas.height = pane.height;
      const context = canvas.getContext("2d", { alpha: false });
      if (!context) throw new Error("Presentation unavailable");
      context.putImageData(new ImageData(new Uint8ClampedArray(pane.rgba.buffer as ArrayBuffer), pane.width, pane.height), 0, 0);
    }
    if (frame) {
      const [first] = frame.panes;
      setCaption({ title: frame.title, detail: frame.detail, labels: frame.panes.map(pane => pane.label),
        aspect: first.width / first.height });
    } else {
      pinned.current = false;
      setHolding(false);
      setCaption(undefined);
    }
  };
  useLayoutEffect(() => {
    const unsubscribe = api.onFrame((seq, frame) => {
      latest.current = frame;
      try {
        if (!frame || !pinned.current) draw(frame);
        api.ack(seq);
      } catch {
        draw(null);
        void api.close();
      }
    });
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") void api.close();
    };
    window.addEventListener("keydown", escape);
    void api.ready().catch(() => api.close());
    return () => {
      unsubscribe();
      latest.current = null;
      window.removeEventListener("keydown", escape);
    };
  }, [api]);
  const [aspect, setAspect] = useState(window.innerWidth / window.innerHeight);
  useLayoutEffect(() => {
    const measure = () => setAspect(window.innerWidth / Math.max(1, window.innerHeight - 68));
    measure();
    window.addEventListener("resize", measure);
    return () => window.removeEventListener("resize", measure);
  }, []);
  const paired = caption?.labels.length === 2;
  return <main className="presentation" aria-label="Read-only presentation">
    <header>
      <strong title={caption?.title}>{caption?.title ?? "Presentation"}</strong>
      <span>{caption?.detail}</span>
      <button type="button" disabled={!caption} aria-pressed={holding}
        title={holding ? "Follow the workspace again" : "Hold this view while adjusting the image"}
        onClick={() => {
          pinned.current = !pinned.current;
          setHolding(pinned.current);
          if (!pinned.current) draw(latest.current);
        }}>
        {holding ? <PinOff /> : <Pin />}{holding ? "Pinned" : "Pin view"}
      </button>
    </header>
    <section data-stack={paired && caption.aspect > aspect || undefined}>
      {!caption && <p role="status">Waiting for a 2D image or comparison in Loci…</p>}
      {[0, 1].map(i => <figure key={i} hidden={!caption?.labels[i] && (i === 1 || !caption)}>
        {caption?.labels[i] && <figcaption title={caption.labels[i]}>{caption.labels[i]}</figcaption>}
        <canvas role="img" aria-label={caption?.labels[i] || caption?.title}
          ref={element => { canvases.current[i] = element; }} />
      </figure>)}
    </section>
  </main>;
}
