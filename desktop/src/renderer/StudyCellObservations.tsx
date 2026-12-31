import { LocateFixed } from "lucide-react";
import { useEffect, useMemo, useRef } from "react";
import {
  observationRowKey,
  type ObservationBinding,
  type ObservationCompartment,
  type ObservationFeature,
  type ObservationRow,
  type ObservationTablePage,
} from "../shared/observation-contracts";
import { ScientificNumber } from "./ScientificNumber";
import "./StudyTable.css";

export const COMPARTMENT_LABELS: Record<ObservationCompartment, string> = {
  object: "Object",
  cell: "Whole cell",
  nuclear: "Nuclear intersection",
  cytoplasm: "Remaining cytoplasm",
};

export function formatScope(binding: ObservationBinding, channel: number | undefined): string {
  const parts: string[] = [];
  if (channel !== undefined) parts.push(`C${channel + 1}`);
  if (binding.selection?.z !== undefined) {
    parts.push(
      binding.selection.z_stop !== undefined && binding.selection.z_stop > binding.selection.z + 1
        ? `Z ${binding.selection.z + 1}–${binding.selection.z_stop}`
        : `Z ${binding.selection.z + 1}`,
    );
  }
  if (binding.selection?.t !== undefined) parts.push(`T ${binding.selection.t + 1}`);
  if (binding.selection?.level !== undefined && binding.selection.level > 0) {
    parts.push(`L${binding.selection.level}`);
  }
  return parts.length > 0 ? parts.join(", ") : binding.shape.join(" × ");
}

interface Props {
  page: ObservationTablePage;
  features: ReadonlyMap<string, ObservationFeature>;
  selectedRowKey: string | null;
  active: boolean;
  disabled: boolean;
  onLocate: (row: ObservationRow) => void;
}

function commonMeasurement(features: ObservationFeature[]) {
  const first = features[0];
  return features.every(feature =>
    feature.compartment === first.compartment &&
    feature.unit === first.unit &&
    feature.statistic === first.statistic
  ) ? first : undefined;
}

export function StudyCellObservations({ page, features, selectedRowKey, active, disabled, onLocate }: Props) {
  const selected = useRef<HTMLTableRowElement>(null);
  useEffect(() => {
    if (active) selected.current?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }, [selectedRowKey, page, active]);

  // Checked tables bind every feature to a single source and exact revision.
  const byFeature = useMemo(() => new Map(page.bindings.map(b => [b.feature_id, b])), [page.bindings]);
  const shared = commonMeasurement(page.features);
  const labelDigits = Math.max(3, ...page.rows.map(row => String(row.label).length));
  return (
    <div className="study-object-table" role="region" aria-label="Cell observations" tabIndex={0}>
      <table className="cells-observations">
        <caption>Stored measurements, snapshot {page.table_id.slice(0, 8)}</caption>
        <thead>
          <tr>
            <th scope="col" style={{ width: `calc(${labelDigits}ch + 3.5rem)` }}>Object</th>
            <th scope="col">{shared ? <>
              {COMPARTMENT_LABELS[shared.compartment]} {shared.statistic}{" "}
              <span className="cells-cell-secondary">{shared.unit === "source-intensity" ? "Source intensity" : shared.unit}</span>
            </> : "Measurement"}</th>
            <th scope="col">Field</th>
            <th scope="col">Sample &amp; condition</th>
          </tr>
        </thead>
        <tbody>
          {page.rows.map(row => {
            const key = observationRowKey(row);
            const binding = byFeature.get(row.feature_id)!;
            const feature = features.get(row.feature_id)!;
            const highlighted = selectedRowKey === key;
            const source = binding.source_name;
            const data = binding.sample_document.data;
            const sample = [data.sample, data.condition].join(", ");
            const location = [data.biological_replicate ?? "Unassigned replicate", data.plate, data.well].filter(Boolean).join(", ");
            const channel = (feature.channel_index === null ? "" : `C${feature.channel_index + 1}: `) +
              (feature.channel_name || "Unnamed channel");
            const locate = `Locate object ${row.label} in ${source}`;
            return (
              <tr key={key} ref={highlighted ? selected : undefined}
                data-cell-row-key={key} data-source-id={row.source_id} data-result-id={row.result_id}
                data-revision-hash={row.revision_hash} data-label={row.label}
                data-observation-status={row.status} data-selected={highlighted} aria-selected={highlighted}>
                <th scope="row">
                  <button type="button" className="cells-object-locate" title={locate} aria-label={locate} disabled={disabled} onClick={() => onLocate(row)}>
                    <LocateFixed size={14} aria-hidden />#{row.label}
                  </button>
                </th>
                <td>
                  {row.status === "value" ? (
                    <div className="cells-measurement">
                      <ScientificNumber value={row.value} />
                      {!shared && <span className="cells-value-unit">{feature.unit}</span>}
                    </div>
                  ) : row.status === "null" ? (
                    <span className="cells-status-badge cells-status-null">Null (recorded)</span>
                  ) : (
                    <span className="cells-status-badge cells-status-missing">Missing (absent)</span>
                  )}
                  <span className="cells-cell-secondary">{channel}</span>
                  {!shared && <span className="cells-cell-secondary">{COMPARTMENT_LABELS[feature.compartment]}, {feature.statistic}</span>}
                </td>
                <td>
                  <span className="cells-cell-primary cells-field-name" title={source}>{source}</span>
                  <span className="cells-cell-secondary cells-field-scope">
                    {formatScope(binding, feature.channel_index === null ? binding.selection?.c : undefined)}
                    <span title={row.revision_hash}>rev {row.revision_hash.slice(0, 8)}</span>
                  </span>
                </td>
                <td>
                  <span className="cells-cell-primary cells-field-name" title={sample}>{sample}</span>
                  <span className="cells-cell-secondary">{location}</span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
