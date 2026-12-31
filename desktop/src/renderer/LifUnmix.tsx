import { useEffect, useState } from "react";
import type { LifRegion } from "../shared/lif-emission";
import type { LifFit, LifLayer } from "../shared/lif-unmix";
import type { ResearchDesktopApi } from "../shared/research-contracts";
import { format, intersect, type Regions } from "./lif-comparison";
import type { RunMeasurement } from "./LifSpectrumComparison";

type Layer = LifLayer | "raw";
const layers = { mix: "A + B", A: "A", B: "B", error: "RMS error", raw: "Raw band" } as const;

export function useUnmix(api: ResearchDesktopApi | undefined, id: string | undefined, run: RunMeasurement | undefined,
  regions: Regions) {
  const [fit, setFit] = useState<LifFit | null>(null);
  const [layer, setLayer] = useState<Layer>("mix");
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const { A, B, Background } = regions;
  function clear() {
    setError("");
    setNotice("");
  }
  useEffect(clear, [regions]);
  function measure(sample: LifRegion) {
    if (!A || !B || !Background || !id || !api?.unmixLif) return;
    const areas = { A: A.roi, B: B.roi, background: Background.roi, sample };
    clear();
    run?.(async (_, current) => {
      const result = await api.unmixLif!({ preview_id: id, areas });
      if (!current()) return;
      if ("unresolved" in result) setError(result.unresolved);
      else setFit(result);
    });
  }
  function save() {
    if (!fit || !id || !api?.exportLifMaps) return;
    clear();
    run?.(async (_, current) => {
      try {
        const receipt = await api.exportLifMaps!({
          preview_id: id, areas: fit.areas, result_sha256: fit.result_sha256,
        });
        if (current() && receipt) setNotice("Saved four TIFFs, spectra and fit details.");
      } catch {
        if (current()) setError("Couldn’t verify the export. Check the original scan and choose a new ZIP name.");
      }
    });
  }
  function reset() {
    clear();
    setFit(null);
    setLayer("mix");
  }
  const available = !!id && !!api?.unmixLif && !!api.exportLifMaps && A && B && !intersect(A.roi, B.roi);
  return { fit, layer, setLayer, error, notice, measure, reset, save, available };
}

type Maps = ReturnType<typeof useUnmix>;

export function MapTools({ maps, busy }: { maps: Maps; busy: boolean }) {
  return <div className="lif-options lif-layers" role="group" aria-label="Spectral image">
    {(Object.keys(layers) as Layer[]).map(key =>
      <button key={key} type="button" disabled={busy} aria-pressed={maps.layer === key}
        onClick={() => maps.setLayer(key)}>{layers[key]}</button>)}
  </div>;
}

export function mapPreview(fit: LifFit, layer: Layer) {
  if (layer === "raw") return;
  return { src: fit.maps[layer], alt: layers[layer] + " map",
    scale: "0–" + format(layer === "error" ? fit.rms_max : fit.peak_max) + " counts" };
}

export function FitReadout({ fit, index, label, inspect }: {
  fit: LifFit; index: number; label: string; inspect: (band: number) => void;
}) {
  const largest = fit.band_rms.indexOf(Math.max(...fit.band_rms));
  const [, , w, h] = fit.areas.sample;
  const skipped = w * h - fit.sample_pixels;
  return <div className="lif-spectrum-readout">
    <div className="lif-spectrum-row">
      <strong>Mean peak signal</strong>
      <span>{fit.sample_pixels.toLocaleString()} px{skipped > 0 && ", " + skipped.toLocaleString() + " excluded"}</span>
    </div>
    <div className="lif-spectrum-row">
      <span><span className="lif-swatch" aria-hidden="true" />A {format(fit.mean_peaks[0])}</span>
      <span><span className="lif-swatch lif-swatch-b" aria-hidden="true" />B {format(fit.mean_peaks[1])}</span>
      <span>RMS error {format(fit.rms)}</span>
    </div>
    <div className="lif-spectrum-row">
      <strong>{label}</strong>
      <span>Band RMS {format(fit.band_rms[index])}</span>
    </div>
    <div className="lif-spectrum-row">
      <span><span aria-hidden="true" className="lif-key" /> Net {format(fit.observed[index])}</span>
      <span><span aria-hidden="true" className="lif-key" data-role="B" /> Fit {format(fit.fitted[index])}</span>
    </div>
    {fit.band_rms[largest] > 0 && <div className="lif-spectrum-row">
      <button className="lif-inline" type="button" onClick={() => inspect(largest)}>Inspect largest error in raw band {largest + 1}</button>
    </div>}
    {fit.omitted > 0 && <span className="lif-caution">Red on maps marks {fit.omitted.toLocaleString()} excluded field pixels at the digital ceiling.</span>}
  </div>;
}
