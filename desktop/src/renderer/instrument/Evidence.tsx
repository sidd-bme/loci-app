import { useState } from "react";
import type { InstrumentRole, ReadingDetail, Reported, Ratio, SavedRun, InstrumentPage } from "../../shared/instrument";
import { exactPoint } from "./trace-view";
import { valueText } from "./TracePlot";
import { SelectedDifference } from "./TraceDifference";
import { readingText } from "./trace-difference";

const roles: InstrumentRole[] = ["summary", "spectra", "plate", "rdml", "amplification", "melting"];
const label = (role: InstrumentRole) => ({
  plate: "Plate", rdml: "RDML", summary: "Summary", spectra: "Spectrum", amplification: "Amplification", melting: "Melting",
})[role];

export function FileEvidence({ run }: { run: SavedRun | InstrumentPage }) {
  return <div className="file-evidence">
    {roles.map(role => {
      const member = run.members[role];
      if (!member) return null;
      return <section key={role}><h3>{run.members.rdml && role !== "rdml" && "RDES "}{label(role)}</h3>
        <p>{run.file_labels[role] ?? "Original required"}</p>
        <p>{member.bytes.toLocaleString("en")} bytes, {member.encoding === "zip-utf8" ? "ZIP, UTF-8" : member.encoding.toUpperCase()}</p>
        <details><summary>SHA-256</summary><code>{member.sha256}</code></details>
      </section>;
    })}
    <section><h3>Run identity</h3><p>{run.reader}</p><code>{run.sha256}</code></section>
  </div>;
}

const reasons: Record<Ratio["state"], string> = {
  "absent-wavelength": "Absent wavelength", "zero-denominator": "Zero denominator",
  "negative-denominator": "Negative denominator", "out-of-range": "Out of range",
  missing: "Missing value", calculated: "Calculated",
};

function fields(data: ReadingDetail) {
  const values = new Map<string, Reported>();
  for (const entry of data.reported) {
    if (!values.has(entry.name) || values.get(entry.name)!.value === null)
      values.set(entry.name, entry);
  }
  return values;
}

function metricName(name: string) {
  return name.replace(/^Nucleic Acid\(ng\/[uμµ]L\)$/, "Nucleic acid (ng/µL)")
    .replace("Nucleic Acid Factor", "Conversion factor").replace("Baseline Correction (nm)", "Baseline (nm)")
    .replace("Baseline Absorbance", "Baseline absorbance");
}

function location(r: Reported) {
  return label(r.role) + " line " + r.row + (r.column === null ? ", column omitted" : ", column " + r.column);
}

function Summary({ data, onJump }: { data: ReadingDetail; onJump(wavelength: number): void }) {
  const values = fields(data);
  const counts = [...values.values()].filter(r => r.value !== null && !r.name.includes("/A"));
  const comparable = data.calculated.length > 0;
  return <>
    {!!values.size && !counts.length && !comparable && <p>No reported values for this reading.</p>}
    {(comparable || values.has("A260/A280")) && <section>
      <h3>Absorbance ratios</h3>
      <table className="ratio-table"><thead><tr><th>Ratio</th><th>Reported</th>{comparable && <th>From trace</th>}</tr></thead>
        <tbody>{[280, 230].map(den => {
          const name = "A260/A" + den;
          const calc = data.calculated.find(r => r.label === name);
          const entry = values.get(name);
          return <tr key={name}><th scope="row">{name}</th>
            <td title={entry ? location(entry) : "Not reported"}>{entry?.value ?? "—"}</td>
            {calc && <td title={calc.value !== null ? String(calc.value) : undefined}>
              {calc.value === null ? <span className="ratio-issue">{reasons[calc.state]}</span>
                : Number(calc.value.toPrecision(5)).toString()}</td>}
          </tr>;
        })}</tbody>
      </table>
      {comparable && <details className="ratio-explain"><summary>How the ratios were calculated</summary>
        <p>Loci divides the exported 260 nm absorbance by the value at 280 or 230 nm. It applies no additional baseline correction. Export precision can affect the result.</p>
        {data.calculated.map(calc => <p key={calc.label}>{calc.label} {calc.value === null ? reasons[calc.state] : "= " + calc.value}
          <br/>Spectrum lines {calc.rows.map(row => row ?? "absent").join(" / ")}</p>)}
        <p>Ratios alone cannot identify a contaminant.</p>
      </details>}
    </section>}
    {comparable && <section><h3>Inspect wavelength</h3>
      <div className="trace-landmarks">{[230, 260, 280].map(x => <button type="button" key={x} disabled={!exactPoint(data.points, x)}
        title={exactPoint(data.points, x) ? "Select " + x + " nm" : "Wavelength absent"} onClick={() => onJump(x)}>{x} nm</button>)}</div>
    </section>}
    {counts.length > 0 && <section><h3>Reported values</h3><dl className="instrument-values">{counts.map(r =>
      <div key={r.name} title={location(r)}><dt>{metricName(r.name)}</dt><dd>{r.value}</dd></div>)}</dl></section>}
  </>;
}

function Provenance({ page }: { page: InstrumentPage }) {
  const row = page.current;
  const spectra = [row, page.comparison];
  return <>
    <FileEvidence run={page}/>
    {row.points.length > 0 && <section><h3>Instrument-processed trace</h3>
      <p>{row.basis}. The export does not establish the physical path length or blank.</p>
      {spectra.some(item => item?.calibration.length) && <details><summary>Wavelength calibration</summary>
        {spectra.map((item, i) => item && <div key={i}>
          {page.comparison && <p>Reading {(i ? page.view.compare! : page.view.reading) + 1}</p>}
          {item.calibration.length ? <dl className="instrument-values">{item.calibration.map(([name, value, line]) =>
            <div key={line}><dt>{name} (line {line})</dt><dd>{value}</dd></div>)}</dl> : <p>Not reported</p>}
        </div>)}
      </details>}
    </section>}
    {roles.map(role => {
      const rows = row.reported.filter(r => r.role === role);
      return rows.length ? <section key={role}>
        <h3>{label(role)} fields</h3>
        <dl className="instrument-values">{rows.map(r => <div key={r.name}>
          <dt>{r.name}<small>Line {r.row}{r.column === null ? ", omitted" : ", column " + r.column}</small></dt>
          <dd>{r.value ?? "Missing"}</dd>
        </div>)}</dl>
      </section> : null;
    })}
  </>;
}

export function Evidence({ page, onJump }: { page: InstrumentPage; onJump(x: number): void }) {
  const [source, setSource] = useState(false);
  const row = page.current;
  const selected = page.view.cursor === null ? null : row.points[page.view.cursor];
  const compared = page.comparison && selected ? exactPoint(page.comparison.points, selected[0]) : null;
  const otherIndex = page.view.cursor === null ? null : page.trace_difference?.[page.view.cursor][0];
  return <aside className="instrument-evidence" aria-label="Measurement details">
    <div className="instrument-segment" role="group" aria-label="Inspect">
      <button type="button" aria-pressed={!source} onClick={() => setSource(false)}>Reading</button>
      <button type="button" aria-pressed={source} onClick={() => setSource(true)}>Source</button>
    </div>
    <div className="evidence-body" key={String(source)}>
      <h2>{page.view.reading + 1}. {row.sample}</h2>
      <p>{row.timestamp}</p>
      {row.summary_row !== null && <p>Summary line {row.summary_row}</p>}
      {selected && <section className="trace-readout" aria-live="polite">
        <h3>{selected[0]} nm</h3><strong>{readingText(row, page.view.cursor!)}</strong>
        <p>Spectrum line {selected[2]}, column 2</p>
        {page.comparison && <p className="trace-compared"><span>{page.view.compare! + 1}. {page.comparison.sample}</span>{" "}<span>{compared
          ? (otherIndex == null ? valueText(compared[1]) : readingText(page.comparison, otherIndex))
            + " (line " + compared[2] + ")" : "absent wavelength"}</span></p>}
        <SelectedDifference page={page}/>
      </section>}
      {source ? <Provenance page={page}/> : <Summary data={row} onJump={onJump}/>}
    </div>
  </aside>;
}
