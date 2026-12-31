import { useLayoutEffect, useRef } from "react";

export type Match = {
  reference_label: number;
  prediction_label: number;
  intersection_pixels: number;
  union_pixels: number;
  iou: number;
};
export type MaskPair = Match & {
  iou_threshold: number;
  bbox_start: [number, number];
  shape: [number, number];
  membership: string | null;
};

const yx = (v: unknown): v is [number, number] => Array.isArray(v) && v.length === 2 &&
  v.every(n => Number.isSafeInteger(n) && n >= 0);

// The map uses fixed prediction/reference bits, independent of the selected overlay.
export function validMaskPair(
  pair: MaskPair | undefined, match: Match, threshold: number, plane: number[],
  role: "prediction" | "reference", point: [number, number], area: number,
): boolean {
  if (!pair || pair.prediction_label !== match.prediction_label || pair.reference_label !== match.reference_label ||
      pair.iou_threshold !== threshold || pair.iou !== match.iou || pair.intersection_pixels !== match.intersection_pixels ||
      pair.union_pixels !== match.union_pixels || !yx(pair.shape) || !yx(pair.bbox_start) ||
      !yx(plane) || area < match.intersection_pixels || area > match.union_pixels) return false;
  const [y, x] = pair.bbox_start, [h, w] = pair.shape;
  if (!h || !w || y + h > plane[0] || x + w > plane[1] || h * w < match.union_pixels ||
      point[0] < y || point[0] >= y + h || point[1] < x || point[1] >= x + w) return false;
  if (Math.max(h, w) > 256) return pair.membership === null;
  const bits = pair.membership, flag = role === "prediction" ? 1 : 2;
  if (typeof bits !== "string" || bits.length !== h * w || /[^0-3]/u.test(bits) ||
      !(Number(bits[(point[0] - y) * w + point[1] - x]) & flag)) return false;
  const counts = [0, 0, 0, 0];
  for (const pixel of bits) counts[Number(pixel)]++;
  return h * w - counts[0] === match.union_pixels && counts[3] === match.intersection_pixels &&
    counts[flag] + counts[3] === area;
}

// Keep these data colors fixed on the same dark field in every workspace theme.
const colors = ["#171d21", "#6fc9ee", "#f5b65d", "#61727d"];
function PairMap({ shape, bits }: { shape: MaskPair["shape"]; bits: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [h, w] = shape;
  useLayoutEffect(() => {
    const context = ref.current?.getContext("2d");
    if (!context) return;
    for (let i = 0; i < bits.length; i++) {
      context.fillStyle = colors[Number(bits[i])];
      context.fillRect(i % w, Math.floor(i / w), 1, 1);
    }
  }, [bits, w, h]);
  return <canvas ref={ref} width={w} height={h} role="img" aria-label="Matched masks on the original pixel grid" />;
}

export function AgreementMaskPair({ pair, area, role, predictionLabel, referenceLabel }: {
  pair: MaskPair; area: number; role: "prediction" | "reference"; predictionLabel: string; referenceLabel: string;
}) {
  const shared = pair.intersection_pixels;
  const changed = pair.union_pixels - shared;
  const predictionArea = role === "prediction" ? area : pair.union_pixels + shared - area;
  const key = (color: number, label: string, value: number) => <div>
    <dt><i aria-hidden="true" style={{ backgroundColor: colors[color] }} />{label}</dt>
    <dd>{value.toLocaleString()} px</dd>
  </div>;
  return <figure className="annotation-mask-pair" aria-label="Pixel differences in this pair">
    {pair.membership && <PairMap shape={pair.shape} bits={pair.membership} />}
    <figcaption>
      <strong>{changed.toLocaleString()} {changed === 1 ? "pixel differs" : "pixels differ"}</strong>
      <dl>
        {key(1, predictionLabel + " only", predictionArea - shared)}
        {key(2, referenceLabel + " only", pair.union_pixels - predictionArea)}
        {key(3, "Shared", shared)}
      </dl>
      {!pair.membership && <span>Pair too large for a native preview. Switch overlays on the image.</span>}
    </figcaption>
  </figure>;
}
