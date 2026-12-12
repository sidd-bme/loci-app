import { useEffect, useState } from "react";
import type { ManagedRuntimeInstallPlan } from "../shared/managed-runtime-install";

type ReadPlan = () => Promise<ManagedRuntimeInstallPlan>;

export function useRuntimeInstallPlan(read?: ReadPlan) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ read: ReadPlan; attempt: number; plan?: ManagedRuntimeInstallPlan; error?: string }>();
  useEffect(() => {
    if (!read) { setResult(undefined); return; }
    let current = true;
    // The plan reads local disk capacity and package sizes. Only the Install action downloads files.
    void read().then(plan => {
      if (![plan.download_bytes, plan.required_free_bytes, plan.available_bytes].every(n => Number.isSafeInteger(n) && n >= 0) ||
          typeof plan.platform_supported !== "boolean") throw new Error("Invalid runtime installation estimate.");
      if (current) setResult({ read, attempt, plan });
    }).catch(err => {
      if (current) setResult({ read, attempt, error: err instanceof Error ? err.message : "Could not check local disk space." });
    });
    return () => { current = false; };
  }, [read, attempt]);
  const active = read && result?.read === read && result.attempt === attempt ? result : undefined;
  return { plan: active?.plan, error: active?.error, retry: () => setAttempt(n => n + 1) };
}
