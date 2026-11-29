import { useEffect, useState } from "react";
import { observationRowKey, type ObservationPlotResponse, type ObservationPlotRepresentative } from "../shared/observation-contracts";
import type { ResearchDesktopApi, ResearchSnapshot } from "../shared/research-contracts";
import { readGalleryCrop } from "./cell-gallery-crop";
import { ScientificNumber } from "./ScientificNumber";
import "./StudyCellGallery.css";

type Props = {
  api: ResearchDesktopApi;
  snapshot: ResearchSnapshot;
  plot: ObservationPlotResponse;
  disabled: boolean;
  selected: string | null;
  onLocate: (point: ObservationPlotRepresentative) => void;
};
type Tile = { crop: Awaited<ReturnType<typeof readGalleryCrop>> } | { error: string };

function GalleryTiles({ api, snapshot, plot, disabled, selected, onLocate }: Props) {
  const [loaded, setLoaded] = useState<{ snapshot: ResearchSnapshot; plot: ObservationPlotResponse; tiles: Tile[] }>();
  const points = plot.distribution.representatives.slice(0, 5);
  useEffect(() => {
    let current = true;
    async function read() {
      const tiles: Tile[] = [];
      for (const point of plot.distribution.representatives.slice(0, 5)) {
        try {
          tiles.push({ crop: await readGalleryCrop(api, snapshot, plot, point, () => current) });
        } catch (error) {
          tiles.push({ error: error instanceof Error && !error.message.includes("/") &&
            !error.message.includes("\\") ? error.message.slice(0, 200) : "Source read failed." });
        }
        if (!current) return;
        setLoaded({ snapshot, plot, tiles: [...tiles] });
      }
    }
    void read();
    return () => { current = false; };
  }, [api, snapshot, plot]);
  const tiles = loaded?.snapshot === snapshot && loaded.plot === plot ? loaded.tiles : [];
  return <>
    <p>{points.length} distinct objects from {new Set(points.map(p => p.source_id)).size} fields · {plot.denominators.valid_objects} numeric
      observations of {plot.denominators.total_objects} total. Five observed ranks use saved row order to break ties.
      {points.length < 5 && " The saved table provides fewer than five distinct rank selections."}</p>
    {points.length > 0 && <p>Ring marks a label-owned pixel. Each 64 × 64 crop shifts inside the measured region at edges
      and shrinks for smaller fields. Grayscale contrast uses each crop’s own raw range.</p>}
    <div className="cell-gallery-grid">{points.map((point, index) => {
      const key = observationRowKey(point), tile = tiles[index];
      const binding = plot.bindings.find(item => item.result_id === point.result_id)!;
      const feature = plot.features.find(item => item.id === point.feature_id)!;
      const crop = tile && "crop" in tile ? tile.crop : null;
      return <article className="cell-gallery-card" key={key} data-selected={key === selected}
        data-gallery-result={point.result_id} data-gallery-label={point.label}>
        <strong>{point.roles.join(" / ")} · #{point.label}</strong>
        <span>{binding.source_name}</span>
        {crop ? <>
          <div className="cell-gallery-image" style={{ width: crop.selection.width * 2 }}>
            <img src={crop.image} alt={`Source crop for object ${point.label} in ${binding.source_name}`}
              width={crop.selection.width * 2} height={crop.selection.height * 2} />
            <i aria-hidden="true" data-u={crop.u} data-v={crop.v} style={{
              left: (crop.u + 0.5) / crop.selection.width * 100 + "%",
              top: (crop.v + 0.5) / crop.selection.height * 100 + "%",
            }} />
          </div>
          <small>C{crop.selection.c + 1} · Z{crop.selection.z + 1} · T{crop.selection.t + 1} · L{crop.selection.level}</small>
          <small>Display range {crop.low}–{crop.high}</small>
        </> : <small role="status">{tile && "error" in tile ? `Crop unavailable. ${tile.error}` : "Reading source crop…"}</small>}
        <div>{feature.channel_name} {feature.statistic} <ScientificNumber value={point.value} /></div>
        <button type="button" disabled={disabled} aria-pressed={key === selected}
          onClick={() => onLocate(point)}>Locate object #{point.label}</button>
      </article>;
    })}</div>
  </>;
}

export function StudyCellGallery(props: Props) {
  const [open, setOpen] = useState(false);
  return <section className="cell-gallery" aria-label="Quantile object gallery">
    <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}>Object gallery</button>
    {open && <GalleryTiles {...props} />}
  </section>;
}
