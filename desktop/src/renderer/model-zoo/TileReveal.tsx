import React, { useRef, useState } from "react";
import type { ModelZooPredictionExample } from "./examples";

/** Mount on intent only. The small cover may have a separate crop, so reveal
 * the original only over its own registered prediction, never over the cover. */
export function TileReveal({ example }: { example: ModelZooPredictionExample }) {
  const input = useRef<HTMLImageElement>(null);
  const prediction = useRef<HTMLImageElement>(null);
  const [ready, setReady] = useState(false);

  function checkPair() {
    const a = input.current, b = prediction.current;
    setReady(!!a && !!b && a.naturalWidth > 0 && a.naturalHeight > 0 &&
      a.naturalWidth === b.naturalWidth && a.naturalHeight === b.naturalHeight);
  }

  return <div className="model-zoo-reveal" aria-hidden="true" data-ready={ready}>
    <img ref={prediction} src={example.overlayUrl} alt="" decoding="async"
      draggable={false} onLoad={checkPair} onError={() => setReady(false)} />
    <div className="model-zoo-reveal__source">
      <img ref={input} src={example.originalUrl} alt="" decoding="async"
        draggable={false} onLoad={checkPair} onError={() => setReady(false)} />
      <span className="model-zoo-frame-label model-zoo-frame-label--original">Original</span>
    </div>
  </div>;
}
