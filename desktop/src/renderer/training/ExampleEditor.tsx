import { useEffect, useMemo, useState } from "react";
import { Check, Search } from "lucide-react";
import type { ResearchResult } from "../../shared/research-contracts";
import { type Chosen, type Dataset, type Desk, type FieldCheck, type Frozen, type Partition,
  type Reference, inspect, prettyError, request, when } from "./contracts";
import { Empty, ImageSwitch, Info, noRights, Pager, Permissions } from "./Common";

const candidates = new Set(["segmentation", "cell-segmentation", "adaptive-segmentation", "cellpose-segmentation",
  "model-segmentation", "external-labels", "corrected-labels", "controlled-method", "annotation-reference"]);
const selectionVersion = (item: ResearchResult) => item.revision_hash + "/" + (item.review?.event_id ?? "");
const partitions: Record<Partition, string> = { train: "Training", validation: "Validation", test: "Sealed test" };

export function ExampleEditor({ desk, active, initialResult, chosen, setChosen, onLabels, onAnalyze }: {
  desk: Desk; active: boolean; initialResult?: string; chosen: Chosen[]; setChosen: (items: Chosen[]) => void;
  onLabels: () => void; onAnalyze: () => void;
}) {
  const [focus, setFocus] = useState(initialResult ?? "");
  const [selected, setSelected] = useState(() => new Map<string, string>());
  const [onlySelected, setOnlySelected] = useState(false);
  const [preview, setPreview] = useState<FieldCheck>();
  const [failure, setFailure] = useState("");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [onlyIncluded, setOnlyIncluded] = useState(false);
  const [group, setGroup] = useState("");
  const [split, setSplit] = useState<Partition>("train");
  const [reference, setReference] = useState<Reference>("reviewed");
  const [minutes, setMinutes] = useState("");
  const [finishing, setFinishing] = useState(false);
  const [name, setName] = useState("");
  const [rights, setRights] = useState(noRights);
  const [exploratory, setExploratory] = useState(true);
  const [draftId, setDraftId] = useState("");
  const [checkedCount, setCheckedCount] = useState<number>();
  const byId = useMemo(() => new Map(chosen.map(item => [item.field.result_id, item])), [chosen]);
  const fields = useMemo(() => desk.results.filter(item => candidates.has(item.kind) &&
    item.review?.disposition !== "excluded" && desk.sources.has(item.source_id)).reverse(), [desk.results, desk.sources]);
  const revisions = useMemo(() => new Map(fields.map(row => [row.id, row.revision_hash])), [fields]);
  const nameOf = (row: ResearchResult) => desk.sources.get(row.source_id)?.name ?? row.id.slice(0, 8);
  const matches = fields.filter(row => (!onlySelected || selected.has(row.id)) && (!onlyIncluded || byId.has(row.id)) &&
    [nameOf(row), row.id, row.method_label, byId.get(row.id)?.field.group].join(" ").toLowerCase().includes(query.toLowerCase().trim()));
  const index = Math.max(0, Math.min(page, Math.ceil(matches.length / 25) - 1));
  const visible = matches.slice(index * 25, index * 25 + 25);
  const row = visible.find(item => item.id === focus) ?? visible.find(item => selected.has(item.id)) ?? visible[0];
  const batch = selected.size ? fields.filter(item => selected.has(item.id)) : row ? [row] : [];
  const emptyCount = batch.filter(item => item.object_count === 0).length;
  const staleSelection = selected.size > 0 && (selected.size !== batch.length ||
    batch.some(item => selected.get(item.id) !== selectionVersion(item)));
  const outsideSelection = selected.size > 0 && (!row || !selected.has(row.id));
  const offPage = selected.size - visible.filter(item => selected.has(item.id)).length;
  function clearChecks() { setSelected(new Map()); setOnlySelected(false); }
  function checkFields(rows: ResearchResult[], include: boolean) {
    const updated = new Map(selected);
    for (const item of rows) {
      if (!include) updated.delete(item.id);
      else if (!updated.has(item.id)) updated.set(item.id, selectionVersion(item));
    }
    if (!updated.size) clearChecks(); else setSelected(updated);
    setFocus(include ? rows[0]?.id ?? "" : "");
  }
  function showSelection() {
    setQuery(""); setOnlyIncluded(false); setPage(0); setFocus(""); setOnlySelected(true);
  }
  const groupCounts = new Map<string, Record<Partition, number>>();
  for (const { field } of chosen) {
    const count = groupCounts.get(field.group) ?? { train: 0, validation: 0, test: 0 };
    count[field.split]++;
    groupCounts.set(field.group, count);
  }
  const api = desk.api;
  useEffect(() => {
    if (!initialResult || finishing) return;
    const i = matches.findIndex(item => item.id === initialResult);
    if (i >= 0) { setFocus(initialResult); setPage(Math.floor(i / 25)); }
  }, [initialResult]);
  useEffect(() => {
    if (!active || finishing || !row) return;
    let live = true;
    setFailure(""); setPreview(undefined);
    void inspect(api, row, true).then(value => { if (live) setPreview(value); })
      .catch(e => { if (live) setFailure(prettyError(e)); });
    return () => { live = false; };
  }, [api, row?.id, row?.revision_hash, row?.review?.event_id, active, finishing]);
  useEffect(() => {
    if (!row || selected.size > 1 || (selected.size && !selected.has(row.id))) {
      setMinutes("");
      return;
    }
    const chosen = byId.get(row.id)?.field;
    if (chosen) { setGroup(chosen.group); setSplit(chosen.split); setReference(chosen.reference); }
    setMinutes(chosen?.minutes == null ? "" : String(chosen.minutes));
  }, [row?.id, selected, byId]);
  const inspected = preview?.field.id === row?.id && preview?.field.revision_hash === row?.revision_hash ? preview : undefined;
  const info = inspected?.field;
  const teacher = chosen.filter(item => item.field.reference === "teacher").length;
  const disabled = !!desk.pending;
  const stale = chosen.filter(item => revisions.get(item.field.result_id) !== item.field.revision_hash);
  function assign() {
    if (disabled || !info || outsideSelection || staleSelection || !batch.length ||
      !group.trim() || batch.length > 4096) return;
    desk.run("Checking native fields…", async () => {
      const next = new Map(byId);
      try {
        for (const [i, result] of batch.entries()) {
          setCheckedCount(i + 1);
          const verified = await inspect(api, result);
          const binding = verified.field;
          if ((binding.objects === 0) !== (result.object_count === 0))
            throw new Error("The empty mask status changed. Check the assignment again.");
          if (binding.id === info.id && (binding.review_sha256 !== info.review_sha256 || binding.objects !== info.objects))
            throw new Error("This mask or its review changed. Inspect the current revision before assigning it.");
          if (reference === "reviewed" && !verified.human_reviewed)
            throw new Error(nameOf(result) + " needs human review. Inspect it in the study or mark machine labels explicitly.");
          const time = batch.length === 1 ? (minutes === "" ? null : Number(minutes)) : byId.get(result.id)?.field.minutes ?? null;
          if (time !== null && (!Number.isFinite(time) || time < 0)) throw new Error("Enter observed minutes or leave the time blank.");
          next.set(binding.id, { binding, reviewed: verified.human_reviewed, field: {
            result_id: binding.id, revision_hash: binding.revision_hash, review_sha256: binding.review_sha256,
            split, group: group.trim(), reference, minutes: time, coverage: binding.objects ? "complete" : "negative",
          } });
        }
      } finally { setCheckedCount(undefined); }
      return Array.from(next.values());
    }, updated => { setChosen(updated); clearChecks(); });
  }
  function loadDraft() {
    const dataset = desk.library.datasets.find(item => item.id === draftId);
    if (!dataset) return;
    desk.run("Opening frozen examples…", async () => {
      const record = await request<Frozen>(api,"dataset",{ dataset_id: draftId, dataset_sha256: dataset.digest });
      if (record.digest !== dataset.digest) throw new Error("The example set changed.");
      return record.split.rows.map(({ id, group, split, reference, coverage }) => {
        const binding = record.bindings[id];
        return { binding, reviewed: reference === "reviewed", field: { group, split, reference, coverage,
          result_id: id, revision_hash: binding.revision_hash, review_sha256: binding.review_sha256, minutes: binding.minutes } };
      });
    }, updated => { setChosen(updated); setRights(noRights()); setExploratory(dataset.exploratory);
      clearChecks(); setName(dataset.name.slice(0, 87) + " revision"); setOnlyIncluded(true); setPage(0); setQuery(""); });
  }
  function freeze() {
    desk.run("Verifying every source and label revision…", () => request<{ dataset: Dataset }>(api,"freeze",{
      name, rights, exploratory, fields: chosen.map(item => item.field),
    }), reply => {
      setChosen([]); clearChecks(); setGroup(""); setMinutes(""); setRights(noRights()); setName(""); setFinishing(false); setOnlyIncluded(false);
      desk.refresh(); desk.openDataset(reply.dataset.id);
    });
  }
  if (!fields.length && !chosen.length) return <Empty title="Start with an image and its masks">
    <p>Save a cell segmentation or import labels on the same image grid. Review the entire field, including background, before using it as a reference.</p>
    <div className="cs-actions"><button className="cs-primary" onClick={onAnalyze}>Segment cells</button>
      <button onClick={onLabels}>Import labels</button></div>
    {!!desk.library.datasets.length && <button onClick={() => desk.navigate("Train")}>Use a frozen set</button>}
  </Empty>;
  if (finishing) return <section className="cs-split">
    <div className="cs-scroll cs-pad">
      <div className="cs-between"><h3>Check the split</h3><button onClick={() => setFinishing(false)}>Edit fields</button></div>
      <p>Keep related crops, time points and technical repeats together. Only training and validation data go to the worker. The final test is reserved for one frozen model.</p>
      <table className="cs-table"><thead><tr><th>Acquisition group</th><th>Training</th><th>Validation</th><th>Sealed test</th></tr></thead>
        <tbody>{Array.from(groupCounts.entries()).map(([key, counts]) => <tr key={key}>
          <th>{key}</th><td>{counts.train}</td><td>{counts.validation}</td><td>{counts.test}</td></tr>)}</tbody></table>
      <Info values={[["Reviewed fields", chosen.length - teacher], ["Machine-labelled fields", teacher],
        ["Complete negatives", chosen.filter(x => x.field.coverage === "negative").length],
        ["Instances", chosen.reduce((sum,x) => sum + x.binding.objects, 0).toLocaleString()]]} />
      {teacher > 0 && <p className="cs-advisory">Machine labels are examples of another method’s output. They cannot establish biological accuracy.</p>}
      {stale.length > 0 && <p role="alert">{stale.length} revisions are closed or unavailable. Reopen them or remove them before freezing.</p>}
      <details><summary>Included revisions</summary>
        {chosen.map(({ field }) => <p key={field.result_id}>{field.group} <code>{field.revision_hash}</code></p>)}</details>
    </div>
    <aside className="cs-aside cs-scroll cs-pad">
      <h3>Freeze this set</h3>
      <label>Set name<input value={name} maxLength={96} onChange={e => setName(e.target.value)} placeholder="e.g. Passage 2, first review" /></label>
      <label className="cs-check"><input type="checkbox" checked={exploratory} onChange={e => setExploratory(e.target.checked)} />
        <span>Exploratory training</span></label>
      <p>{exploratory ? "For early work or a single acquisition. Validation and test groups are optional." :
        "Use separate training, reviewed validation and reviewed test groups, each with foreground."}</p>
      <Permissions value={rights} onChange={setRights} />
      <button className="cs-primary" disabled={disabled || !rights.private_training || !rights.basis.trim() || !name.trim() || !!stale.length}
        onClick={freeze}>Freeze {chosen.length} {chosen.length === 1 ? "field" : "fields"}</button>
    </aside>
  </section>;
  return <section className="cs-split">
    <div className="cs-field-list cs-pad">
      <div className="cs-between"><h3>Saved masks</h3>
        <div className="cs-actions"><button onClick={onLabels} disabled={disabled}>Import labels</button>
          <button className="cs-primary" disabled={!chosen.length || disabled} onClick={() => setFinishing(true)}>Review set ({chosen.length})</button></div>
      </div>
      <div className="cs-actions">
        <label className="cs-search"><Search size={14} aria-hidden="true" />
          <input aria-label="Find a field or group" placeholder="Find an image, method or group" value={query}
            onChange={e => { setPage(0); setQuery(e.target.value); }} /></label>
        <label className="cs-check"><input type="checkbox" checked={onlyIncluded}
          onChange={e => { setPage(0); setOnlyIncluded(e.target.checked); }} />Included only</label>
      </div>
      <div className="cs-scroll cs-table-scroll">
        <table className="cs-table cs-fields"><thead><tr>
          <th><input type="checkbox" aria-label="Select visible fields" checked={visible.length > 0 && visible.every(item => selected.has(item.id))}
            disabled={disabled || !visible.length} onChange={e => checkFields(visible, e.target.checked)} /></th><th>Image and revision</th><th>Instances</th><th>Use</th>
        </tr></thead><tbody>
          {visible.map(item => {
            const assigned = byId.get(item.id)?.field;
            const reviewed = item.review?.actor === "human" && item.review.disposition === "reviewed";
            const name = nameOf(item);
            return <tr key={item.id} data-current={item.id === row?.id}>
              <td><input type="checkbox" aria-label={"Select " + name + " " + item.revision_hash.slice(0, 7)} checked={selected.has(item.id)}
                disabled={disabled} onChange={e => checkFields([item], e.target.checked)} /></td>
              <td><button className="cs-row" onClick={() => setFocus(item.id)} aria-pressed={item.id === row?.id}>
                <strong title={name}>{name}</strong>
                <small>{item.method_label ?? item.kind}, {when(item.created_at)} ({item.revision_hash.slice(0, 7)})</small>
              </button></td>
              <td>{item.object_count.toLocaleString()}<small>{reviewed ? "Reviewed" : "Unreviewed"}</small></td>
              <td>{assigned ? <><span className="cs-included"><Check size={12} />{partitions[assigned.split]}</span>
                <small title={assigned.group}>{assigned.group}</small></> : "—"}</td></tr>;
          })}</tbody></table>
        {!visible.length && <p>No matching revisions. Clear the filter or include more fields.</p>}
      </div>
      <Pager count={matches.length} index={index} setIndex={i => { setPage(i); setFocus(""); }} />
      <div className="cs-actions">
        {selected.size > 0 && <>
          <button disabled={disabled} onClick={clearChecks}>Clear selection ({selected.size})</button>
          {onlySelected ? <button disabled={disabled} onClick={() => {
            setPage(0); setQuery(""); setOnlyIncluded(false); setOnlySelected(false);
          }}>Show all fields</button>
            : <button disabled={disabled || staleSelection} onClick={showSelection}>Show selected</button>}
          {!!offPage && <small>{offPage} selected {query || onlyIncluded ? "outside this view" : "on another page"}</small>}
        </>}
        {!!chosen.length && <button disabled={disabled || staleSelection || outsideSelection || !batch.some(item => byId.has(item.id))} onClick={() => {
          const ids = new Set(batch.map(b => b.id)); setChosen(chosen.filter(item => !ids.has(item.field.result_id)));
          clearChecks();
        }}>Remove from set</button>}
        {stale.length > 0 && <button disabled={disabled} onClick={() => setChosen(chosen.filter(x => !stale.includes(x)))}>Remove {stale.length} unavailable</button>}
        {!chosen.length && !!desk.library.datasets.length && <>
          <select aria-label="Copy a frozen set" value={draftId} onChange={e => setDraftId(e.target.value)}>
            <option value="">Revise a frozen set…</option>{desk.library.datasets.map(d => <option key={d.id} value={d.id}>{d.name} ({when(d.created_at)})</option>)}
          </select><button disabled={disabled || !draftId} onClick={loadDraft}>Copy to draft</button></>}
      </div>
    </div>
    <aside className="cs-aside cs-scroll cs-pad">
      {row && <><div className="cs-between">
        <h3 className="cs-truncate" title={nameOf(row)}>{nameOf(row)}</h3>
        {fields.some(other => other.source_id === row.source_id && other.id !== row.id) &&
          <small title={row.revision_hash}>Revision {row.revision_hash.slice(0, 7)}</small>}
      </div>
        {failure ? <p role="alert">{failure}</p> : inspected && info ? <>
          <ImageSwitch key={info.id} api={api} detail={active ? inspected.detail : undefined} title={nameOf(row)} layers={[["Image", inspected.raw],["Outline", inspected.image]]} />
          <p>{info.width} × {info.height} px, {info.mapping.mode === "channel" ? "Channel " + (info.selection.c + 1) : "RGB intensity"}. {info.border_objects} of {info.objects} objects touch the edge.</p>
          <details><summary>Grid and pixel checks</summary>
            <Info values={[["Origin (x, y)", info.selection.x + ", " + info.selection.y],["Plane (Z, T)", (info.selection.z+1) + ", " + (info.selection.t+1)],
              ["Grid unit", info.geometry.unit],["At dtype minimum", info.saturation?.minimum.toLocaleString() ?? "Floating point"],
              ["At dtype maximum", info.saturation?.maximum.toLocaleString() ?? "Floating point"],["Revision",info.revision_hash]]} />
          </details>
        </> : <p role="status">Checking source and labels…</p>}
        <button className="cs-inline" onClick={() => desk.onInspect(row.id)}>Inspect or correct in study</button></>}
      {staleSelection ? <p role="alert">A selected revision changed or is unavailable. Clear the selection and check the fields again.</p> :
        outsideSelection && <p role="status">This preview is outside the selection. Show the selected fields to assign them.</p>}
      {!!batch.length && <fieldset disabled={disabled || outsideSelection || staleSelection || !info} className="cs-form">
        <legend>{selected.size ? "Assign " + selected.size + (selected.size === 1 ? " selected field" : " selected fields") : "Assign this field"}</legend>
        <label>Acquisition group<input value={group} list="cs-existing-groups" maxLength={80}
          placeholder="Use one name for related images" onChange={e => setGroup(e.target.value)} /></label>
        <datalist id="cs-existing-groups">{Array.from(groupCounts.keys(), k => <option key={k} value={k} />)}</datalist>
        <div className="cs-pair">
          <label>Use for<select value={split} onChange={e => {
            setSplit(e.target.value as Partition); if (e.target.value === "test") setReference("reviewed");
          }}>{Object.entries(partitions).map(([value,text]) => <option key={value} value={value}>{text}</option>)}</select></label>
          <label>Reference<select value={reference} onChange={e => setReference(e.target.value as Reference)}>
            <option value="reviewed">Human reviewed</option><option value="teacher" disabled={split === "test"}>Machine labels</option>
          </select></label>
        </div>
        {batch.length === 1 && <label>Correction time in minutes <input type="number" min={0} max={1e6} step="any" placeholder="Unknown"
          value={minutes} onChange={e => setMinutes(e.currentTarget.value)} /></label>}
        {emptyCount > 0 && <p className="cs-advisory">{emptyCount === 1
          ? "The empty mask will count as a verified negative."
          : `All ${emptyCount} empty masks will count as verified negatives.`}</p>}
        <button className="cs-primary" disabled={!group.trim() || !info || batch.length > 4096} onClick={assign}>
          {checkedCount ? `Checking ${checkedCount} of ${batch.length}` :
            `${batch.every(b => byId.has(b.id)) ? "Update" : "Add"} ${emptyCount === batch.length ? "verified negative" : "complete field"}${batch.length === 1 ? "" : "s"}`}
        </button>
      </fieldset>}
    </aside>
  </section>;
}
