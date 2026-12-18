import { useEffect, useId, useRef, useState } from "react";
import type { LociDesktopApi, SystemUsage, UsageCapacity } from "../shared/contracts";
import "./SystemUsageIndicator.css";

type Reader = LociDesktopApi["readSystemUsage"];

function useUsage(read: Reader, expanded: boolean) {
  const [sample, setSample] = useState<SystemUsage>();
  useEffect(() => {
    if (!read) return;
    let generation = 0;
    let timer: ReturnType<typeof setTimeout>;
    const sampleNow = async (key: number) => {
      const next = await read().catch(() => undefined);
      if (key !== generation || document.hidden) return;
      setSample(next);
      // A fresh CPU reading needs two sets of counters.
      timer = setTimeout(() => void sampleNow(key), next?.cpu === null ? 1100 : expanded ? 2000 : 5000);
    };
    function visibility() {
      clearTimeout(timer);
      generation++;
      if (!document.hidden) void sampleNow(generation);
      else setSample(undefined);
    }
    visibility();
    document.addEventListener("visibilitychange", visibility);
    return () => {
      generation++;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [read, expanded]);
  return sample;
}

function usage(capacity: UsageCapacity | null | undefined) {
  if (!capacity) return { fraction: null, text: null };
  const { used, total } = capacity;
  const unit = total >= 1024 ** 3 ? "GiB" : "MiB";
  const bytes = unit === "GiB" ? 1024 ** 3 : 1024 ** 2;
  const format = (n: number) => (n / bytes).toLocaleString(undefined, {
    maximumFractionDigits: total >= 100 * bytes ? 0 : 2,
  });
  return { fraction: used / total, text: `${format(used)} / ${format(total)} ${unit}` };
}

function Bar({ fraction }: { fraction: number | null }) {
  return <span aria-hidden="true" className="usage-bar">
    {fraction !== null && <span style={{ width: `${fraction * 100}%` }} />}
  </span>;
}

export default function SystemUsageIndicator({ read = window.loci?.readSystemUsage }: { read?: Reader }) {
  const [panel, setPanel] = useState<"hover" | "pinned" | null>(null);
  const sample = useUsage(read, !!panel);
  const root = useRef<HTMLDivElement>(null);
  const id = useId();
  useEffect(() => {
    if (!panel) return;
    const dismiss = () => setPanel(null);
    const outside = (event: Event) => {
      if (!root.current?.contains(event.target as Node)) dismiss();
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (panel === "pinned") { event.preventDefault(); event.stopPropagation(); }
      dismiss();
    };
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("focusin", outside, true);
    document.addEventListener("keydown", escape, true);
    window.addEventListener("blur", dismiss);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      document.removeEventListener("focusin", outside, true);
      document.removeEventListener("keydown", escape, true);
      window.removeEventListener("blur", dismiss);
    };
  }, [panel]);

  if (!read) return null;
  const cpu = sample?.cpu ?? null;
  const rows = [
    { name: "CPU", fraction: cpu, text: cpu === null ? null : `${Math.round(cpu * 100)}%` },
    { name: "Memory", ...usage(sample?.memory) },
    { name: "Disk", ...usage(sample?.disk) },
  ];
  return <div className="system-usage" ref={root}
    onPointerEnter={event => {
      if (event.pointerType === "mouse" && !event.buttons) setPanel(value => value ?? "hover");
    }}
    onPointerLeave={() => setPanel(value => value === "hover" ? null : value)}
  >
    <button type="button" className="system-usage__button" aria-label="System usage"
      aria-expanded={!!panel} aria-controls={panel ? id : undefined}
      aria-describedby={panel ? id : undefined}
      onClick={() => setPanel(value => value === "pinned" ? null : "pinned")}>
      {rows.map(row => <Bar key={row.name} fraction={row.fraction} />)}
    </button>
    {panel && <div id={id} role="group" aria-label="This computer" className="system-usage__panel">
      {rows.map(({ name, text, fraction }) => <div key={name} className="system-usage__row">
        <span>{name}</span>
        <Bar fraction={fraction} />
        <span>{text ?? "—"}</span>
      </div>)}
      <span className="sr-only">Disk shows the drive with Loci’s local data.</span>
    </div>}
  </div>;
}
