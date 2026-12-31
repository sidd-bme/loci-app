import { useLayoutEffect, useMemo, useState } from "react";
import type { MicrosamId } from "../shared/microsam";
import { MICROSAM_FAMILY } from "../shared/microsam-zoo-family";
import { compareBoxMasks, maskColors, type BoxMask, type BoxMaskLayer } from "./microsam-comparison";

type View = "both" | "reference" | "current" | "image";
const count = (n: number) => n.toLocaleString();

export function MicrosamMasks({ mask, selected, locked, onLayer }: {
  mask: BoxMask | null;
  selected: MicrosamId;
  locked: boolean;
  onLayer: (layer: BoxMaskLayer | null) => void;
}) {
  const [pinned, setPinned] = useState<BoxMask | null>(null);
  const [view, setView] = useState<View>("both");
  const pair = pinned && pinned.model !== selected ? pinned : null;
  const counts = useMemo(() => mask && pair ? compareBoxMasks(pair, mask) : null, [mask, pair]);
  const selectedName = MICROSAM_FAMILY[selected].label;
  const referenceName = pinned && MICROSAM_FAMILY[pinned.model].label;
  const showing = counts ? view : view === "image" ? "image" : "current";
  useLayoutEffect(() => {
    if (mask && pinned?.model === mask.model && (pinned.digest !== mask.digest || pinned.raw !== mask.raw)) {
      setPinned(null);
    }
    setView("both");
  }, [mask, pinned]);
  useLayoutEffect(() => {
    if (!mask || showing === "image") onLayer(null);
    else if (showing === "reference" && pair) onLayer({ current: pair, reference: null, solo: "reference" });
    else onLayer({ current: mask, reference: showing === "both" ? pair : null });
    return () => onLayer(null);
  }, [mask, pair, showing, onLayer]);

  if (!mask && !pinned) return null;
  const unpin = <button type="button" disabled={locked} onClick={() => setPinned(null)}>Unpin {referenceName}</button>;
  if (!mask) return <div className="microsam-hold">
    <span>{referenceName} pinned. {pair ? `Preview ${selectedName} to compare.` : "Preview another size to compare."}</span>
    {unpin}
  </div>;
  if (pair && !counts) return <div className="microsam-hold">
    <span role="alert">The pinned mask uses different image data. Pin a new reference.</span>
    {unpin}
  </div>;
  if (!counts) return <div className="microsam-hold">
    <span>{selectedName}{pinned ? " pinned" : ""}, {count(mask.count)} {mask.count === 1 ? "pixel" : "pixels"}</span>
    <div className="research-actions">
      {pinned ? unpin : <button type="button" aria-label={`Pin ${selectedName} for comparison`}
        disabled={locked} onClick={() => setPinned(mask)}>Pin for comparison</button>}
      <button type="button" onClick={() => setView(showing === "image" ? "current" : "image")}>
        {showing === "image" ? "Show mask" : "Hide mask"}
      </button>
    </div>
  </div>;

  const different = counts.current + counts.reference;
  const choices = [["both", "Both"], ["reference", referenceName], ["current", selectedName], ["image", "Image"]] as const;
  return <section className="microsam-compare" aria-label="Mask comparison">
    <div className="microsam-hold">
      <strong role="status">{different === 1 ? "1 pixel differs" : `${count(different)} pixels differ`}</strong>
      {unpin}
    </div>
    <div className="microsam-model-segmented" role="group" aria-label="Show on source">
      {choices.map(([id, label]) => <button key={id} type="button" className="microsam-model-option"
        aria-pressed={id === showing} onClick={() => setView(id)}>{label}</button>)}
    </div>
    <dl aria-label="Native pixels by mask">
      {(["reference", "shared", "current"] as const).map(side => <div key={side}>
        <dt><span className="mask-key" style={{ backgroundColor: `rgb(${maskColors[side].slice(0, 3).join(" ")})` }} />
          {side === "shared" ? "In both" : (side === "current" ? selectedName : referenceName) + " only"}
        </dt>
        <dd>{count(counts[side])}</dd>
      </div>)}
    </dl>
  </section>;
}
