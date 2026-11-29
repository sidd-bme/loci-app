import { useEffect, useState } from "react";
import { checkedObservationListResponse, type ObservationListResponse } from "../shared/observation-contracts";
import type { ResearchDesktopApi } from "../shared/research-contracts";

export function AgentSavedTableGrant({ api, digest, onSelect }: {
  api: ResearchDesktopApi;
  digest: string;
  onSelect: (digest: string) => void;
}) {
  const [offset, setOffset] = useState<number | null>(null);
  const [page, setPage] = useState<ObservationListResponse | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (offset === null) return;
    let active = true;
    setPage(null);
    setError("");
    void api.execute("experiment_observations_list", { offset, limit: 50 }).then(raw => {
      const data = checkedObservationListResponse(raw);
      if (data.offset !== offset || data.tables.some(item => !item.report_hash))
        throw new Error("Missing exact saved table identity.");
      if (active) setPage(data);
    }).catch(() => { if (active) setError("Could not load saved Cells tables."); });
    return () => { active = false; };
  }, [api, offset]);
  const changePage = (next: number | null) => { onSelect(""); setPage(null); setOffset(next); };
  if (offset === null) return <button onClick={() => changePage(0)}>Choose saved Cells table</button>;
  return <div>
    <label>Saved Cells table<select aria-label="Saved Cells table" value={digest.slice(0, 32)}
      onChange={event => onSelect(page?.tables.find(item => item.table_id === event.target.value)?.report_hash ?? "")}>
      <option value="">None</option>
      {page?.tables.map(item => <option key={item.table_id} value={item.table_id}>
        {item.created_at} · {item.total} objects · {item.table_id}
      </option>)}
    </select></label>
    {digest && <p>Share object labels, raw mean values and missing-value status for all fields in this table.
      The assistant receives the table ID and hash, source, result and feature IDs, revision hashes,
      channel indices, compartments, statistic, units, row counts and positions.</p>}
    {page?.total === 0 && <p>No saved Cells tables.</p>}
    {error && <p role="alert">{error}</p>}
    {offset > 0 && <button onClick={() => changePage(offset - 50)}>Previous tables</button>}
    {page && offset + page.limit < page.total && <button onClick={() => changePage(offset + 50)}>Next tables</button>}
    <button onClick={() => changePage(null)}>Close table selection</button>
  </div>;
}
