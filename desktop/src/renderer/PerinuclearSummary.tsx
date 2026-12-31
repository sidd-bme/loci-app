import {
  PERINUCLEAR_ADJUSTED_EXCLUSIONS,
  PERINUCLEAR_EXCLUSIONS,
  type ResearchPerinuclearSummary,
} from "../shared/perinuclear-contracts";

export const perinuclearReason = {
  "boundary-touching-nucleus": "Nucleus touches the image border",
  "empty-ring": "Empty ring",
  "zero-mean-ring": "Zero mean ring signal",
} as const;

export const perinuclearAdjustedReason = {
  "boundary-touching-nucleus": "Nucleus touches the image border",
  "empty-ring": "Empty ring",
  "nonpositive-adjusted-ring": "Adjusted ring mean ≤ 0 (invalid denominator)",
  "near-zero-adjusted-ring": "Adjusted ring mean near zero",
  "negative-adjusted-nucleus": "Adjusted nuclear mean < 0",
} as const;

export function checkedPerinuclearSummary(value: unknown, objectCount: number): ResearchPerinuclearSummary {
  const summary = value as ResearchPerinuclearSummary;
  if (!summary || summary.object_count !== objectCount || !Number.isSafeInteger(objectCount) || objectCount < 0 ||
      [summary.eligible_count, summary.excluded_count].some((count) => !Number.isSafeInteger(count) || count < 0) ||
      summary.eligible_count + summary.excluded_count !== objectCount ||
      summary.endpoint_defined !== (summary.eligible_count > 0) ||
      !summary.excluded_by_reason ||
      Object.keys(summary.excluded_by_reason).length !== PERINUCLEAR_EXCLUSIONS.length ||
      PERINUCLEAR_EXCLUSIONS.some((reason) => !Number.isSafeInteger(summary.excluded_by_reason[reason]) ||
        summary.excluded_by_reason[reason] < 0 || summary.excluded_by_reason[reason] > summary.excluded_count) ||
      [summary.median_ratio, summary.mean_ratio].some((ratio) => summary.endpoint_defined
        ? typeof ratio !== "number" || !Number.isFinite(ratio) || ratio < 0 : ratio !== null))
    throw new Error("The perinuclear summary has inconsistent eligibility or ratio records.");
  if (summary.background_adjusted !== undefined) {
    const adj = summary.background_adjusted;
    if (!adj || typeof adj.offset !== "number" || !Number.isFinite(adj.offset) || adj.offset < 0 ||
        typeof adj.near_zero_threshold !== "number" || !Number.isFinite(adj.near_zero_threshold) || adj.near_zero_threshold <= 0 ||
        [adj.eligible_count, adj.excluded_count, adj.difference_eligible_count].some((c) => !Number.isSafeInteger(c) || c < 0) ||
        adj.eligible_count + adj.excluded_count !== objectCount ||
        adj.endpoint_defined !== (adj.eligible_count > 0) ||
        adj.difference_defined !== (adj.difference_eligible_count > 0) ||
        !adj.excluded_by_reason ||
        Object.keys(adj.excluded_by_reason).length !== PERINUCLEAR_ADJUSTED_EXCLUSIONS.length ||
        PERINUCLEAR_ADJUSTED_EXCLUSIONS.some((reason) => !Number.isSafeInteger(adj.excluded_by_reason[reason]) ||
          adj.excluded_by_reason[reason] < 0 || adj.excluded_by_reason[reason] > adj.excluded_count) ||
        [adj.median_ratio, adj.mean_ratio].some((r) => adj.endpoint_defined ? typeof r !== "number" || !Number.isFinite(r) : r !== null) ||
        [adj.median_difference, adj.mean_difference].some((d) => adj.difference_defined ? typeof d !== "number" || !Number.isFinite(d) : d !== null))
      throw new Error("The background-adjusted perinuclear summary has inconsistent records.");
  }
  return summary;
}

export function PerinuclearValue({ value }: { value: number | null }) {
  return <span title={value === null ? "Not defined" : (Object.is(value, -0) ? "-0" : String(value))} data-exact-value={value === null ? "null" : (Object.is(value, -0) ? "-0" : String(value))}>
    {value === null ? "Not defined" : Object.is(value, -0) ? "-0" : Number(value.toPrecision(6)).toString()}
  </span>;
}

export function PerinuclearSummary({ summary }: { summary: ResearchPerinuclearSummary }) {
  const adj = summary.background_adjusted;
  return <section aria-label="Perinuclear enrichment summary">
    <dl className="research-kv">
      <div><dt>Field median nuclear / ring ratio</dt><dd><PerinuclearValue value={summary.median_ratio} /></dd></div>
      <div><dt>Field mean nuclear / ring ratio</dt><dd><PerinuclearValue value={summary.mean_ratio} /></dd></div>
      <div><dt>Defined ratios</dt><dd>{summary.eligible_count.toLocaleString()} of {summary.object_count.toLocaleString()} nuclei</dd></div>
      <div><dt>Excluded nuclei</dt><dd>{summary.excluded_count.toLocaleString()}</dd></div>
    </dl>
    {!summary.endpoint_defined && <p role="status">No nuclei have a defined ratio in this field.</p>}
    {adj && <div className="perinuclear-adjusted-summary">
      <p><strong>Offset-adjusted (declared offset <PerinuclearValue value={adj.offset} />, raw values unchanged)</strong></p>
      <dl className="research-kv">
        <div><dt>Adjusted median ratio</dt><dd><PerinuclearValue value={adj.median_ratio} /></dd></div>
        <div><dt>Adjusted mean ratio</dt><dd><PerinuclearValue value={adj.mean_ratio} /></dd></div>
        <div><dt>Median nuclear − ring difference</dt><dd><PerinuclearValue value={adj.median_difference} /></dd></div>
        <div><dt>Adjusted defined ratios</dt><dd>{adj.eligible_count.toLocaleString()} of {summary.object_count.toLocaleString()} nuclei</dd></div>
      </dl>
      {!adj.endpoint_defined && <p role="status">No nuclei have a valid background-adjusted ratio (denominators invalid or near zero).</p>}
      {adj.excluded_count > 0 && <details><summary>Adjusted exclusion reasons</summary>
        <dl className="research-kv">{PERINUCLEAR_ADJUSTED_EXCLUSIONS.map((reason) => <div key={reason}>
          <dt>{perinuclearAdjustedReason[reason]}</dt><dd>{adj.excluded_by_reason[reason].toLocaleString()}</dd>
        </div>)}</dl>
      </details>}
    </div>}
    {summary.excluded_count > 0 && <details><summary>Exclusion reasons</summary>
      <dl className="research-kv">{PERINUCLEAR_EXCLUSIONS.map((reason) => <div key={reason}>
        <dt>{perinuclearReason[reason]}</dt><dd>{summary.excluded_by_reason[reason].toLocaleString()}</dd>
      </div>)}</dl>
      <p>A nucleus can have more than one exclusion reason.</p>
    </details>}
  </section>;
}
