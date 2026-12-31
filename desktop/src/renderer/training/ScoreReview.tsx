import { useMemo, useState } from "react";
import { type Desk, type ScoredField, type Score, fieldName } from "./contracts";
import { Pager } from "./Common";

export const decimal = (v: number | null | undefined, digits = 3) => v == null ? "—" : v.toLocaleString(undefined, {
  minimumFractionDigits: digits, maximumFractionDigits: digits,
});
const names = { train: "Training", validation: "Validation", test: "Held-out test" };
export const referenceName = (reference: string) => reference === "teacher" ? "Machine labels" : "Reviewed labels";
const mean = (values: (number | null)[]) => {
  const present = values.filter((v): v is number => v != null);
  return present.length ? present.reduce((a, b) => a + b, 0) / present.length : null;
};
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

function Overview({ rows, baseline }: { rows: ScoredField[]; baseline: string }) {
  const groups = useMemo(() => {
    const byGroup = new Map<string, ScoredField[]>();
    for (const row of rows) {
      if (!byGroup.has(row.group)) byGroup.set(row.group, []);
      byGroup.get(row.group)!.push(row);
    }
    return [...byGroup.values()];
  }, [rows]);
  const reviewed = rows.filter(r => r.minutes != null);
  const metric = (title: string, value: (s: Score) => number | null, digits = 3) => {
    function stats(key: "metrics" | "baseline") {
      const fieldValues = rows.map(row => value(row[key]));
      const groupValues = groups.map(group => mean(group.map(row => value(row[key]))));
      const count = fieldValues.filter(v => v !== null).length;
      return <td>{decimal(mean(fieldValues), digits)}
        {count < rows.length && <small> ({count}/{rows.length})</small>}
        {groups.length > 1 && <small> (group mean {decimal(mean(groupValues), digits)})</small>}</td>;
    }
    return <tr><th scope="row">{title}</th>{stats("metrics")}{stats("baseline")}</tr>;
  };
  return <>
    <p>{rows.length} {rows.length === 1 ? "field" : "fields"} in {groups.length} acquisition {groups.length === 1 ? "group" : "groups"}.{" "}
      {reviewed.length ? decimal(sum(reviewed.map(r => r.minutes!)),1) + " min of corrections recorded for " + reviewed.length + "." :
        "Correction time not recorded."}</p>
    <table className="cs-table cs-scores">
      <caption>Field means{groups.length > 1 && " followed by equally weighted group means"}</caption>
      <thead><tr><th>Metric</th><th>Candidate</th><th>{baseline}</th></tr></thead>
      <tbody>
        {metric("F1 at IoU ≥ 0.50", s => s.f1_50)}
        {metric("F1 at IoU ≥ 0.75", s => s.f1_75)}
        {metric("Count difference", s => s.count_delta, 1)}
        {metric("Absolute difference", s => Math.abs(s.count_delta), 1)}
        {metric("Foreground IoU", s => s.foreground_iou)}
        {metric("Object Jaccard at 0.50", s => s.object_jaccard_50)}
        {metric("Splits", s => s.splits, 1)}
        {metric("Merges", s => s.merges, 1)}
      </tbody>
    </table>
    <p>Count difference is predicted minus reference. Undefined scores are omitted and marked with the number of contributing fields. Check that groups represent separate acquisitions.</p>
  </>;
}

export function ScoreReview({ rows, baseline, desk, selected, inspect }: {
  rows: ScoredField[]; baseline: string; desk: Desk; selected?: string; inspect?: (id: string) => void;
}) {
  const [cohort, setCohort] = useState("");
  const [group, setGroup] = useState("");
  const [page, setPage] = useState(0);
  const [order, setOrder] = useState("f1");
  const pools = useMemo(() => {
    const list = [];
    for (const split of ["validation","train","test"] as const)
      for (const reference of ["reviewed","teacher"] as const) {
        const items = rows.filter(r => r.split === split && r.reference === reference);
        if (items.length) list.push({ id: split + reference, title: names[split] + " (" + referenceName(reference) + ")", items });
      }
    return list;
  }, [rows]);
  const pool = pools.find(entry => entry.id === cohort) ?? pools[0];
  const sorted = useMemo(() => {
    const filtered = (pool?.items ?? []).filter(row => !group || row.group === group);
    return filtered.sort((a,b) => {
      const score = (r: ScoredField) => order === "f1" ? (r.metrics.f1_50 ?? 2) :
        order === "count" ? -Math.abs(r.metrics.count_delta) : 0;
      return score(a) - score(b) || a.id.localeCompare(b.id);
    });
  }, [pool, group, order]);
  if (!pool) return null;
  const groupNames = [...new Set(pool.items.map(row => row.group))].sort();
  return <>
    <div className="cs-pair">
      {pools.length > 1 ? <label>Reference set<select value={pool.id} onChange={e => { setCohort(e.target.value); setGroup(""); setPage(0); }}>
        {pools.map(item => <option key={item.id} value={item.id}>{item.title} ({item.items.length})</option>)}
      </select></label> : <h4>{pool.title}</h4>}
      {groupNames.length > 1 && <label>Acquisition group<select value={group} onChange={e => { setGroup(e.target.value); setPage(0); }}>
        <option value="">All groups</option>
        {groupNames.map(name => <option key={name}>{name}</option>)}
      </select></label>}
    </div>
    {pool.items[0].reference === "teacher" && <p className="cs-advisory">Agreement with machine labels cannot establish biological accuracy.</p>}
    {pool.items[0].split === "train" && <p>These images contributed to fitting the model.</p>}
    <Overview rows={sorted} baseline={baseline} />
    <div className="cs-title"><h4>Fields</h4>
      {sorted.length > 1 && <select value={order} aria-label="Order fields" onChange={e => { setOrder(e.target.value); setPage(0); }}>
        <option value="f1">Lowest F1 first</option><option value="count">Largest count difference</option>
        <option value="id">Field ID</option>
      </select>}
    </div>
    <div className="cs-overflow">
      <table className="cs-table cs-scores">
        <thead><tr><th>Field</th><th>Reference</th><th>Predicted</th><th>F1 at 0.50</th><th>F1 at 0.75</th><th>Splits</th><th>Merges</th></tr></thead>
        <tbody>{sorted.slice(page * 25, (page + 1) * 25).map(row => {
          const m = row.metrics;
          const name = fieldName(desk, row.id) + " (" + row.id.slice(0, 6) + ")";
          return <tr key={row.id} data-active={selected === row.id}>
            <th scope="row">{inspect ? <button type="button" className="cs-inline" disabled={!!desk.pending}
              onClick={() => inspect(row.id)}>{name}</button> : name}<small>{row.group}</small></th>
            <td>{m.reference_count}</td><td>{m.prediction_count}</td><td>{decimal(m.f1_50)}</td><td>{decimal(m.f1_75)}</td>
            <td>{m.splits}</td><td>{m.merges}</td>
          </tr>;
        })}</tbody>
      </table>
    </div>
    <Pager count={sorted.length} index={page} setIndex={setPage} />
  </>;
}
