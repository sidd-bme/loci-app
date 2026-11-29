import { useEffect, useRef, useState } from "react";
import {
  observationRowKey,
  type ObservationFindTarget,
  type ObservationTablePage,
} from "../shared/observation-contracts";
import {
  checkedPolygonPage,
  checkedPolygonList,
  verticesFromText,
  type Pair,
  type Choice,
} from "../shared/observation-polygon-contracts";
import type { ResearchDesktopApi } from "../shared/research-contracts";

interface Props {
  api: ResearchDesktopApi;
  page: ObservationTablePage;
  y: string;
  pair: Pair;
  disabled: boolean;
  text: string;
  onText: (v: string) => void;
  drawing: boolean;
  onDrawing: (v: boolean) => void;
  onLocate: (target: ObservationFindTarget) => void;
}
export function StudyCellPolygon({
  api,
  page,
  y,
  pair,
  disabled,
  text,
  onText,
  drawing,
  onDrawing,
  onLocate,
}: Props) {
  const [choices, setChoices] = useState<Choice[]>([]);
  const [name, setName] = useState("");
  const [result, setResult] = useState<ReturnType<typeof checkedPolygonPage> | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const serial = useRef(0);
  const boundText = useRef("");
  const x = page.table_id;
  const { xHash, yHash } = pair;
  const prefix = "experiment_observations_polygon_";
  useEffect(() => {
    let live = true;
    api
      .execute(prefix + "list", {
        x_table_id: x,
        y_table_id: y,
        x_report_hash: xHash,
        y_report_hash: yHash,
      })
      .then((raw) => {
        if (!live) return;
        const groups = checkedPolygonList(raw, x, y);
        setChoices((old) =>
          [...old, ...groups].filter(
            (g, i, a) => a.findIndex((t) => t.population_id === g.population_id) === i,
          ),
        );
      })
      .catch((e) => {
        if (live) setError(e.message);
      });
    return () => {
      live = false;
      serial.current++;
    };
  }, [api, x, y, xHash, yHash]);
  // Drawing or typing invalidates a preview, including any outstanding reply.
  useEffect(() => {
    if (text !== boundText.current) {
      serial.current++;
      setResult(null);
      setPending(false);
      setNotice("");
      setError("");
    }
  }, [text]);
  async function run(action: "preview" | "save" | "get", groupId?: string, offset = 0) {
    const token = ++serial.current;
    setPending(true);
    setError("");
    setNotice("");
    onDrawing(false);
    const axes = { x_table_id: x, y_table_id: y, x_report_hash: xHash, y_report_hash: yHash };
    try {
      const vertices = action === "get" ? undefined : verticesFromText(text);
      if (vertices && vertices.length < 3) throw new Error("Enter at least three vertices.");
      const request =
        action === "get"
          ? { ...axes, population_id: groupId, offset }
          : action === "save"
            ? { ...axes, vertices, name, membership_sha256: result?.digest }
            : { ...axes, vertices, offset };
      const raw = await api.execute(prefix + action, request);
      if (token !== serial.current) return;
      const next = checkedPolygonPage(raw, page, y, pair, offset, groupId, vertices);
      if (action === "save" && (!next.saved || next.digest !== result?.digest))
        throw new Error("Saved polygon differs from preview.");
      const nextText = next.vertices.map((v) => v.join(", ")).join("\n");
      boundText.current = nextText;
      onText(nextText);
      setResult(next);
      if (next.saved) {
        const population_id = next.saved.slice(0, 32);
        setName(next.name);
        setChoices((old) => [
          { population_id, name: next.name },
          ...old.filter((g) => g.population_id !== population_id),
        ]);
      }
    } catch (e) {
      if (token === serial.current) {
        setResult(null);
        setError(e instanceof Error ? e.message : "Polygon operation failed.");
      }
    } finally {
      if (token === serial.current) setPending(false);
    }
  }
  async function exportMembers() {
    if (!result?.saved || !api.exportCellPopulation) return;
    const token = ++serial.current;
    setPending(true);
    setError("");
    setNotice("");
    try {
      const receipt = await api.exportCellPopulation({
        table_id: x,
        y_table_id: y,
        report_hash: result.xHash,
        population_id: result.saved.slice(0, 32),
        population_sha256: result.saved,
      });
      if (receipt && token === serial.current) setNotice("Exported " + receipt.basename);
    } catch (e) {
      if (token === serial.current) setError(e instanceof Error ? e.message : "Export failed.");
    } finally {
      if (token === serial.current) setPending(false);
    }
  }
  const locked = disabled || pending;
  return (
    <section aria-label="Polygon gate" className="cells-populations">
      <h4>Polygon gate</h4>
      <label>
        Saved polygon
        <select
          value={result?.saved?.slice(0, 32) ?? ""}
          disabled={locked}
          onChange={(e) => e.target.value && void run("get", e.target.value)}
        >
          <option value="">Select a saved polygon</option>
          {choices.map((g) => (
            <option key={g.population_id} value={g.population_id}>
              {g.name} · {g.population_id.slice(0, 8)}
            </option>
          ))}
        </select>
      </label>
      <label>
        Raw X, Y vertices
        <textarea
          value={text}
          maxLength={8192}
          disabled={locked}
          onChange={(e) => onText(e.target.value)}
          placeholder={"0, 0\n10, 0\n5, 8"}
        />
      </label>
      <p>
        Enter one vertex per line or add vertices on the plot. The polygon closes automatically. Objects
        on its edges are included.
      </p>
      <button
        type="button"
        disabled={locked || !pair.axes.every((a) => a.domain && a.domain[0] !== a.domain[1])}
        aria-pressed={drawing}
        onClick={() => onDrawing(!drawing)}
      >
        {drawing ? "Finish drawing" : "Draw on plot"}
      </button>
      <button type="button" disabled={locked || !text} onClick={() => onText("")}>
        Clear vertices
      </button>
      <button type="button" disabled={locked || !text} onClick={() => void run("preview")}>
        Preview polygon
      </button>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {result && text === boundText.current && (
        <>
          <p>
            {result.members} members of {pair.valid} finite pairs · {pair.valid - result.members} outside
            · {pair.total - pair.valid} incomplete. {result.tied} objects share coordinates, including{" "}
            {result.tiedMembers} members.
          </p>
          <p>
            X: {pair.axes[0].missing} missing, {pair.axes[0].undefinedCount} null. Y:{" "}
            {pair.axes[1].missing} missing, {pair.axes[1].undefinedCount} null.
          </p>
          {!result.saved && (
            <>
              <label>
                Polygon name
                <input
                  value={name}
                  maxLength={128}
                  disabled={locked}
                  onChange={(e) => setName(e.target.value)}
                />
              </label>
              <button type="button" disabled={locked || !name.trim()} onClick={() => void run("save")}>
                Save polygon
              </button>
            </>
          )}
          {result.saved && api.exportCellPopulation && (
            <button disabled={locked} onClick={() => void exportMembers()}>
              Export polygon members
            </button>
          )}
          <div className="cells-table-scroll">
            <table
              aria-label="Polygon members"
              data-population-id={result.saved?.slice(0, 32)}
              data-offset={result.offset}
            >
              <thead>
                <tr>
                  <th>Field</th>
                  <th>Object</th>
                  <th>X</th>
                  <th>Y</th>
                </tr>
              </thead>
              <tbody>
                {result.rows.map((r) => (
                  <tr
                    key={observationRowKey(r.target)}
                    data-source-id={r.target.source_id}
                    data-label={r.target.label}
                  >
                    <td>
                      {r.field}
                      <br />
                      <small>{r.target.source_id}</small>
                    </td>
                    <td>
                      <button disabled={locked} onClick={() => onLocate(r.target)}>
                        Locate #{r.target.label}
                      </button>
                    </td>
                    <td>{r.x}</td>
                    <td>{r.y}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {result.members > 25 && (
            <p>
              Members {result.offset + 1}–{result.offset + result.rows.length} of {result.members}.
              <button
                disabled={locked || result.offset === 0}
                onClick={() =>
                  void run(
                    result.saved ? "get" : "preview",
                    result.saved?.slice(0, 32),
                    result.offset - 25,
                  )
                }
              >
                Previous members
              </button>
              <button
                disabled={locked || result.offset + 25 >= result.members}
                onClick={() =>
                  void run(
                    result.saved ? "get" : "preview",
                    result.saved?.slice(0, 32),
                    result.offset + 25,
                  )
                }
              >
                Next members
              </button>
            </p>
          )}
        </>
      )}
    </section>
  );
}
