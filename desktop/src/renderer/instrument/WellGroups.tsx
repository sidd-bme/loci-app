import { useMemo, useState } from "react";
import { differenceLabel, groupIds, type GroupId, type InstrumentPlate, type InstrumentView, type Reading,
  type WellGroup, type WellSummary } from "../../shared/instrument";
import { NumericCell } from "./Measurements";
import { measured, wellLabel } from "./plate";
import type { TracePoint } from "./trace-samples";

const none: WellGroup = { wells: [], omit: [] };
const toggled = (indices: number[], i: number) => indices.includes(i)
  ? indices.filter(w => w !== i) : [...indices, i].sort((a, b) => a - b);

export function useWellGroups(view: InstrumentView, plate: InstrumentPlate, rows: Reading[],
  busy: boolean, onRead: (next: InstrumentView) => void) {
  const [active, setActive] = useState<GroupId>(view.groups?.["2"] && !view.groups["1"] ? "2" : "1");
  const [problem, setProblem] = useState("");
  const [anchor, setAnchor] = useState<number | null>(null);
  const group = view.groups?.[active] ?? none;
  const other = active === "1" ? "2" : "1";
  const taken = view.groups?.[other]?.wells ?? [];

  function choose(id: GroupId) {
    setActive(id); setAnchor(null); setProblem("");
  }

  function replace(next: WellGroup) {
    if (busy) return;
    const conflict = next.wells.find(i => taken.includes(i));
    if (conflict !== undefined) {
      setProblem(`Remove ${rows[conflict].sample} from Group ${other} first.`);
      return;
    }
    if (next.wells.length && next.wells.length === next.omit.length) {
      setProblem("Keep at least one well or clear this group."); return;
    }
    const { groups, ...base } = view;
    const updated = { ...groups };
    if (next.wells.length) updated[active] = next;
    else {
      delete updated[active];
      delete base.reference_group;
    }
    setProblem("");
    onRead(Object.keys(updated).length ? { ...base, groups: updated } : base);
    return true;
  }

  function add(wells: number[]) {
    return replace({ ...group, wells: [...new Set([...group.wells, ...wells])].sort((a,b) => a - b) });
  }

  function pick(index: number, extend: boolean) {
    if (extend && anchor !== null && group.wells.includes(anchor)) {
      const cols = plate.columns;
      const [r0, r1] = [anchor, index].map(i => Math.floor(i / cols)).sort((a,b) => a-b);
      const [c0, c1] = [anchor % cols, index % cols].sort((a,b) => a-b);
      const block = [];
      for (let r = r0; r <= r1; r++) for (let c = c0; c <= c1; c++) block.push(r * cols + c);
      add(block);
    } else if (replace({ wells: toggled(group.wells, index), omit: group.omit.filter(i => i !== index) })) {
      setAnchor(group.wells.includes(index) ? null : index);
    }
  }

  const traces = useMemo(() => {
    if (plate.difference && view.reference_group) {
      const { all, kept } = plate.difference;
      const points = (values: (number | null)[]): TracePoint[] => values.map((v, i) => [plate.times[i], v, null]);
      const label = differenceLabel(view.reference_group);
      const primary = { points: points(all), label: label + ", all wells", shortLabel: "All" };
      return kept ? [primary, { points: points(kept), label: "Kept wells", shortLabel: "Kept" }] : [primary];
    }
    return groupIds.flatMap(id => {
      const series = plate.groups?.[id], members = view.groups?.[id];
      if (!series || !members) return [];
      const points: TracePoint[] = (series.kept ?? series.all).map((s, i) => [plate.times[i], s.mean, null]);
      const count = members.wells.length - members.omit.length;
      const label = `Group ${id} mean (${count}${members.omit.length ? "/" + members.wells.length : ""})`;
      return [{ id, points, label, shortLabel: "Group " + id }];
    });
  }, [plate, view.groups, view.reference_group]);

  return { active, group, choose, problem, pick, traces, add,
    compare(reference: string) {
      const next = { ...view };
      if (reference === "1" || reference === "2") next.reference_group = reference;
      else delete next.reference_group;
      setProblem("");
      onRead(next);
    },
    clear() { if (replace(none)) setAnchor(null); },
    use(i: number) { replace({ ...group, omit: toggled(group.omit, i) }); },
  };
}

function MeanDifference({ plate, reference, frame }: { plate: InstrumentPlate; reference: GroupId; frame: number }) {
  const id = reference === "2" ? "1" : "2";
  const { all, kept } = plate.difference!;
  const order = [id, reference] as const;
  return <>
    <table className="group-stats" aria-label="Difference between group means">
      <thead><tr><th scope="col">Mean</th><th scope="col">All</th>{kept && <th scope="col">Kept</th>}</tr></thead>
      <tbody>
        {order.map(key => {
          const series = plate.groups![key]!;
          return <tr key={key}>
            <th scope="row">Group {key}</th>
            <NumericCell value={series.all[frame].mean}/>
            {kept && <NumericCell value={(series.kept ?? series.all)[frame].mean}/>}
          </tr>;
        })}
        <tr className="group-result">
          <th scope="row" title={`Group ${id} mean minus Group ${reference} mean`}>Difference</th>
          <NumericCell value={all[frame]}/>
          {kept && <NumericCell value={kept[frame]}/>}
        </tr>
      </tbody>
    </table>
    {order.map(key => {
      const row = plate.groups![key]!.all[frame];
      return row.mean === null && <p key={key} className="group-gap">Group {key} has {gaps(row)}.</p>;
    })}
  </>;
}

function gaps(row: WellSummary) {
  return [row.missing && row.missing + " missing", row.overflow && row.overflow + (row.overflow === 1 ? " overflow" : " overflows")].filter(Boolean).join(", ");
}

function StatRow({ label, values }: { label: string; values: WellSummary }) {
  return <tr>
    <th scope="row">{label}</th>
    <td>{values.numeric}</td>
    <NumericCell value={values.mean}/>
    <NumericCell value={values.sample_sd}/>
  </tr>;
}

type Editor = ReturnType<typeof useWellGroups>;
export function WellGroupsPanel({ editor, view, plate, rows, frame, busy, inspect }: {
  editor: Editor; view: InstrumentView; plate: InstrumentPlate; rows: Reading[]; frame: number;
  busy: boolean; inspect(i: number): void;
}) {
  const { group, active } = editor;
  const series = plate.groups?.[active];
  const all = series?.all[frame], kept = series?.kept?.[frame];
  const pair = [view.reading, ...(view.compare === null ? [] : [view.compare])];
  const selected = pair.map(i => rows[i].sample).join(" and ");
  const size = group.wells.length - group.omit.length;
  const before = plate.difference?.all[frame], after = plate.difference?.kept?.[frame];
  const reversed = before != null && after != null && (before < 0 && after > 0 || before > 0 && after < 0);
  const omitted = reversed ? groupIds.flatMap(id => view.groups![id]!.omit) : [];
  return <div className="plate-groups">
    <div className="group-switch">
      {groupIds.map(id => {
        const members = view.groups?.[id];
        const total = members?.wells.length ?? 0;
        const kept = total - (members?.omit.length ?? 0);
        const description = total ? `${kept} of ${total} wells kept` : "No wells selected";
        return <button key={id} type="button" disabled={busy} aria-label={"Group " + id}
          title={description} aria-pressed={active === id} onClick={() => editor.choose(id)}>
          Group {id} <span>({kept < total ? kept + "/" + total : total})</span>
        </button>;
      })}
    </div>
    <p>Select wells on the map. Shift-click for a block.</p>
    {editor.problem && <p role="alert">{editor.problem}</p>}
    {!all ? <button type="button" disabled={busy} onClick={() => editor.add(pair)}>Use {selected}</button> : <>
      {view.groups?.["1"] && view.groups["2"] && <select className="group-compare"
        aria-label="Group comparison" disabled={busy} value={view.reference_group ?? ""}
        onChange={e => editor.compare(e.target.value)}>
        <option value="">Group means</option>
        <option value="2">{differenceLabel("2")}</option>
        <option value="1">{differenceLabel("1")}</option>
      </select>}
      {view.reference_group ? <MeanDifference plate={plate} reference={view.reference_group} frame={frame}/> : <>
        <table className="group-stats" aria-label={"Group " + active + " statistics"}>
          <thead><tr><th scope="col">Wells</th><th scope="col" title="Numeric readings">Read</th>
            <th scope="col">Mean</th><th scope="col" title="Sample standard deviation">SD</th></tr></thead>
          <tbody><StatRow label="All" values={all}/>{kept && <StatRow label="Kept" values={kept}/>}</tbody>
        </table>
        {all.mean === null && <p className="group-gap">{gaps(all)}. Only complete sets have a mean.</p>}
        {size === 1 && <p>Sample SD needs two or more readings.</p>}
      </>}
      {reversed && <p className="group-change">Leaving out {omitted.length === 1
        ? <button type="button" disabled={busy} onClick={() => inspect(omitted[0])}
          aria-label={"Show reading for " + rows[omitted[0]].sample}>{rows[omitted[0]].sample}</button>
        : omitted.length + " wells"} changes the sign{plate.times.length ? " at " + plate.times[frame] + " s" : ""}.</p>}
      <div className="group-controls">
        <span>Keep {size} of {group.wells.length}</span>
        <button type="button" disabled={busy} onClick={editor.clear}>Clear group</button>
      </div>
      <div className="group-members">
        {group.wells.map(i => {
          const { sample: name, well_id: identifier } = rows[i], omitted = group.omit.includes(i);
          return <div key={i} data-omitted={omitted || undefined}>
            <input type="checkbox" aria-label={"Keep " + name} checked={!omitted}
              disabled={busy || (size === 1 && !omitted)} onChange={() => editor.use(i)}/>
            <button type="button" aria-label={"Inspect " + name} disabled={busy}
              aria-description={identifier ? "Well ID " + identifier : undefined}
              title={wellLabel(rows[i]) + " — show original reading"} onClick={() => inspect(i)}>
              <span>{name}</span>
              {identifier && <span className="group-well-id">{identifier}</span>}
              <span>{measured(plate.grid![frame][i])}</span>
            </button>
          </div>;
        })}
      </div>
      <p>Uncheck to leave out{plate.times.length ? " across all rounds" : ""}. Select an address to inspect the reading.</p>
      <p>{view.reference_group ? "Check the well IDs and plate layout before treating wells as replicates."
        : "Sample SD describes variation across wells. Check which wells are independent."}</p>
    </>}
  </div>;
}
