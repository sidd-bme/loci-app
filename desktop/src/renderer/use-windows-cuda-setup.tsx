import { useEffect, useRef, useState } from "react";
import type { ManagedRuntimeInstallProgress as Progress } from "../shared/managed-runtime-install";
import type { WindowsCudaApi } from "../shared/research-contracts";
import { checkedWindowsCudaStatus, type WindowsCudaStatus } from "../shared/windows-cuda";
import { useRuntimeInstallPlan } from "./use-runtime-install-plan";

const phases: Record<Progress["phase"], string> = {
  pending: "Preparing", download: "Downloading", unpack: "Unpacking",
  install: "Installing", verify: "Verifying", ready: "Finishing",
};
const gib = (bytes: number) => (bytes / 2 ** 30).toLocaleString(undefined, { maximumFractionDigits: 1 }) + " GiB";
const pending: Progress = { state: "pending", phase: "pending", completed_bytes: 0, total_bytes: 0 };

/** The main process owns a single installer across both panels. Opening a panel
 * can observe or cancel it. Installation and repair require explicit confirmation. */
export function useWindowsCudaSetup(api: Partial<WindowsCudaApi>, localCuda: boolean, busy: boolean) {
  const enabled = localCuda && window.loci?.platform === "win32";
  const { windowsCudaStatus: status, windowsCudaProgress: progress, windowsCudaPlan: plan,
    installWindowsCuda: install, cancelWindowsCuda: cancel } = api;
  const [attempt, setAttempt] = useState(0);
  const [info, setInfo] = useState<WindowsCudaStatus>();
  const [current, setCurrent] = useState<Progress>();
  const [notice, setNotice] = useState("");
  const [repair, setRepair] = useState(false);
  const [verified, setVerified] = useState(false);
  const [stopping, setStopping] = useState(false);
  const generation = useRef(0);
  const owned = useRef(false);
  const capable = !!(status && progress && plan && install && cancel);
  const checkAgain = () => setAttempt(a => a + 1);

  useEffect(() => {
    const key = ++generation.current;
    owned.current = false;
    setInfo(undefined);
    setRepair(false);
    setVerified(false);
    setNotice("");
    setStopping(false);
    setCurrent(undefined);
    if (!enabled || !capable) return;
    void Promise.all([status(), progress()]).then(([result, active]) => {
      if (generation.current !== key) return;
      setInfo(checkedWindowsCudaStatus(result));
      if (active) setCurrent(active);
    }).catch(() => {
      if (generation.current === key) setNotice("Could not check NVIDIA setup.");
    });
    return () => { generation.current++; };
  }, [enabled, capable, status, progress, attempt]);

  const running = !!current;
  useEffect(() => {
    if (!running || !enabled || !progress) return;
    let live = true;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const next = await progress();
        if (!live) return;
        if (next) setCurrent(next);
        else if (!owned.current) { checkAgain(); return; }
      } catch { /* The install promise is authoritative during progress interruptions. */ }
      if (live) timer = setTimeout(poll, 1000);
    };
    timer = setTimeout(poll, 500);
    return () => { live = false; clearTimeout(timer); };
  }, [enabled, running, progress]);

  const needsInstall = enabled && info?.driver_supported && (!info.runtime_ready || repair) && !running;
  const estimate = useRuntimeInstallPlan(needsInstall ? plan : undefined);
  const disk = estimate.plan;
  const fits = disk?.platform_supported && disk.available_bytes >= disk.required_free_bytes;

  async function start() {
    if (!install || !needsInstall || busy || !fits || owned.current) return;
    const key = generation.current;
    owned.current = true;
    setCurrent(pending);
    setNotice("");
    try {
      const result = checkedWindowsCudaStatus(await install());
      if (!result.runtime_ready) throw new Error();
      if (key === generation.current) {
        setInfo(result);
        setRepair(false);
        setVerified(true);
      }
    } catch {
      if (key === generation.current) setNotice("NVIDIA setup did not finish. Check available space and your connection, then retry or choose CPU.");
    } finally {
      if (key === generation.current) {
        owned.current = false;
        setCurrent(undefined);
        setStopping(false);
      }
    }
  }
  async function stop() {
    if (!cancel || stopping || !running) return;
    const key = generation.current;
    setStopping(true);
    try {
      if (await cancel()) return;
    } catch { /* Keep the control usable if the worker could not receive cancellation. */ }
    if (generation.current === key) setStopping(false);
  }

  if (!enabled) return { blocked: false, setup: null };
  const ready = capable && !!info?.runtime_ready && !running && !repair;
  const retry = <button type="button" onClick={checkAgain} disabled={busy}>Check again</button>;
  const checking = <p role="status">Checking NVIDIA setup…</p>;
  const setup = <div className="windows-cuda-setup" role="group" aria-label="NVIDIA CUDA setup">
    {notice && <p role="alert">{notice}</p>}
    {!capable ? <p>CUDA setup is unavailable in this build. Choose CPU.</p> :
      current ? <>
        <p role="status">{stopping ? "Stopping NVIDIA setup…" : phases[current.phase] + " NVIDIA runtime…"}</p>
        <progress aria-label="NVIDIA setup progress" max={current.total_bytes || 1}
          value={current.phase === "download" && current.total_bytes ? current.completed_bytes : undefined} />
        <button type="button" disabled={stopping} onClick={() => void stop()}>Cancel NVIDIA setup</button>
      </> : !info ? notice ? retry : checking :
      !info.platform_supported || !info.driver_supported ? <>
        <p>Choose CPU or use an NVIDIA GPU with compute capability 7.5 or newer and a CUDA 13 driver on Windows x64.</p>
        {retry}
      </> : ready ? <>
        <p role="status">{verified ? "NVIDIA CUDA ready." : "NVIDIA CUDA installed."} Loci checks the runtime before each job.</p>
        <button type="button" disabled={busy} onClick={() => setRepair(true)}>Check or repair setup…</button>
      </> :
      estimate.error || (disk && !disk.platform_supported) ? <>
        <p role="alert">Could not confirm NVIDIA support and free space.</p>{retry}
      </> : !disk ? checking : <>
        {repair ?
          <p>Check the installed files. If repair is needed, Loci reuses verified downloads and may fetch up to {(disk.download_bytes / 1e9).toFixed(2)} GB from the software publishers.</p> :
          <p>Download {(disk.download_bytes / 1e9).toFixed(2)} GB from the software publishers for local Cellpose and training. Images stay on this computer.</p>}
        <p>{gib(disk.required_free_bytes)} free space needed · {gib(disk.available_bytes)} available.</p>
        {fits ? <button type="button" disabled={busy} onClick={() => void start()}>{repair ? "Verify and repair NVIDIA runtime" : "Install NVIDIA runtime"}</button> :
          <><p>Free up space or choose CPU.</p>{retry}</>}
      </>}
    {repair && !running && <button type="button" disabled={busy} onClick={() => {
      setRepair(false); setNotice("");
    }}>Back</button>}
  </div>;
  return { blocked: !ready, setup };
}
