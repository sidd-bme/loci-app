import { useEffect, useRef, useState } from "react";
import type { ResearchDesktopApi } from "../shared/research-contracts";

export function CellTableExport({ api, tableId, disabled }: {
  api: ResearchDesktopApi; tableId: string; disabled: boolean;
}) {
  const request = useRef<string | null>(null);
  const [running, setRunning] = useState(false);
  const [notice, setNotice] = useState("");
  const cancel = api.cancelDataExport;
  useEffect(() => () => {
    const key = request.current;
    request.current = null;
    if (key) void cancel?.(key).catch(() => {});
  }, [cancel]);

  async function publish() {
    if (request.current || !api.planCellTableExport || !api.exportCellTable || !cancel) return;
    const key = `scientific-export:${crypto.randomUUID()}`;
    request.current = key;
    setRunning(true);
    setNotice("Preparing cell table…");
    try {
      const plan = await api.planCellTableExport(tableId, key);
      if (request.current !== key) return;
      if (plan.input_kind !== "observation_table" || plan.report_id !== tableId ||
          !/^[a-f0-9]{64}$/u.test(plan.report_hash) || plan.report_hash.slice(0, 32) !== tableId)
        throw new Error("Export preview differs from the selected cell table.");
      const receipt = await api.exportCellTable(tableId, plan.plan_hash, key);
      if (request.current !== key) return;
      if (receipt && receipt.report_hash !== plan.report_hash)
        throw new Error("Export receipt differs from the saved table. Check Jobs before retrying.");
      setNotice(receipt ? `Saved ${receipt.basename}.${plan.status.current ? "" : " Exported the saved assignments and revisions. Current inputs have changed."}` : "Destination selection cancelled.");
    } catch (error) {
      if (request.current === key) setNotice(error instanceof Error ? error.message : "Cell table export failed.");
    } finally {
      if (request.current === key) { request.current = null; setRunning(false); }
    }
  }

  async function stop() {
    const key = request.current;
    if (!key || !cancel) return;
    try {
      const result = await cancel(key);
      if (request.current === key && result.cancelled) setNotice("Cancellation requested.");
    } catch {
      if (request.current === key) setNotice("Could not confirm cancellation. Check Jobs.");
    }
  }

  return <div>
    <button type="button" disabled={disabled || running || !api.planCellTableExport || !api.exportCellTable || !cancel}
      onClick={() => void publish()}>Export cell table…</button>
    {running && <button type="button" onClick={() => void stop()}>Cancel cell table export</button>}
    {notice && <p role="status">{notice}</p>}
  </div>;
}
