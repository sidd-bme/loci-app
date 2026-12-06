import { useEffect, useRef, useState, type ReactNode } from "react";
import { checkedPlantSegStatus } from "../shared/plantseg";
import type { ResearchDesktopApi } from "../shared/research-contracts";
import { checkedTapenadeStatus } from "../shared/tapenade";
import type { ManagedRuntimeInstallPlan, ManagedRuntimeInstallProgress } from "../shared/managed-runtime-install";

export interface ManagedModelSetupStatus {
  platform_supported: boolean;
  runtime_ready: boolean;
  model_ready: boolean;
  ready: boolean;
  runtime_shared?: boolean;
}

const installPhaseLabel: Record<ManagedRuntimeInstallProgress["phase"], string> = {
  pending: "Preparing",
  download: "Downloading",
  unpack: "Unpacking",
  install: "Installing",
  verify: "Verifying",
  ready: "Finishing",
};

function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000_000) {
    return `${(bytes / 1_000_000_000).toLocaleString(undefined, { maximumFractionDigits: 2 })} GB`;
  }
  return `${(bytes / 1_000_000).toLocaleString(undefined, { maximumFractionDigits: 1 })} MB`;
}

function shortError(error: unknown): string {
  return error instanceof Error ? error.message : "Model setup could not finish.";
}

export interface ManagedModelSetupControlProps<TStatus extends ManagedModelSetupStatus> {
  profile: "2d" | "3d" | "plantseg";
  api: ResearchDesktopApi;
  status: TStatus | null;
  statusError: string;
  busy: boolean;
  offlinePending: "" | "runtime" | "weights" | "download";
  offlineCancelling?: boolean;
  canOfflineSetup: boolean;
  onRetryStatus: () => void;
  onStatus: (status: TStatus) => void;
  refreshStatus: () => Promise<TStatus>;
  installModel?: () => Promise<TStatus>;
  onOfflineSetup: (part: "runtime" | "weights" | "download") => Promise<void>;
  onCancelOfflineDownload?: () => Promise<void>;
  onBusyChange: (busy: boolean) => void;
  archiveName: string;
  archiveBytes: number;
  archiveSha256: string;
  archiveSource: string;
  termsSummary: string;
  unsupportedMessage: string;
  readyMessage: (status: TStatus) => string;
  runtimeReadyBadge: (status: TStatus) => string;
  setupDescription: ReactNode;
}

export function ManagedModelSetupControl<TStatus extends ManagedModelSetupStatus>({
  profile,
  api,
  status,
  statusError,
  busy,
  offlinePending,
  offlineCancelling,
  canOfflineSetup,
  onRetryStatus,
  onStatus,
  refreshStatus,
  installModel,
  onOfflineSetup,
  onCancelOfflineDownload,
  onBusyChange,
  archiveName,
  archiveBytes,
  archiveSha256,
  archiveSource,
  termsSummary,
  unsupportedMessage,
  readyMessage,
  runtimeReadyBadge,
  setupDescription,
}: ManagedModelSetupControlProps<TStatus>) {
  const plantseg = profile === "plantseg";
  const family = plantseg ? "PlantSeg" : "StarDist";
  const runtimeLabel = plantseg ? "PlantSeg CPU decoder" : "shared StarDist CPU environment";
  const installPlan = plantseg ? api.plantsegInstallPlan : api.stardistInstallPlan;
  const installRuntime = plantseg ? api.installPlantSegRuntime : api.installStarDistRuntime;
  const cancelSetup = plantseg ? api.cancelPlantSegInstall : api.cancelStarDistInstall;
  const [action, setAction] = useState<"" | "plan" | "install">("");
  const [reviewing, setReviewing] = useState(false);
  const [plan, setPlan] = useState<ManagedRuntimeInstallPlan | null>(null);
  const [installPart, setInstallPart] = useState<"runtime" | "weights" | null>(null);
  const [installProgress, setInstallProgress] = useState<ManagedRuntimeInstallProgress | null>(null);
  const [attached, setAttached] = useState(false);
  const [installNotice, setInstallNotice] = useState("");
  const [installError, setInstallError] = useState("");
  const [cancelling, setCancelling] = useState(false);

  const alive = useRef(false);
  const activeOperation = useRef(false);
  const installControl = useRef<{ stopAfterPart: boolean; cancelPending: boolean } | null>(null);
  const attachedCancelled = useRef(false);
  const refreshStatusRef = useRef(refreshStatus);
  const onStatusRef = useRef(onStatus);
  refreshStatusRef.current = refreshStatus;
  onStatusRef.current = onStatus;

  const canInstallRuntime = Boolean(installPlan && installRuntime);
  const canInstallModel = Boolean(installModel);
  const canPlanManaged = Boolean(
    status &&
      ((!status.runtime_ready && canInstallRuntime) || (!status.model_ready && canInstallModel)),
  );

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    onBusyChange(Boolean(action || attached));
  }, [action, attached, onBusyChange]);

  // Reattach when the user reopens this model family during an active installation.
  const readProgress = plantseg ? api.plantsegInstallProgress : api.stardistInstallProgress;
  useEffect(() => {
    if (!readProgress) return;
    let current = true;
    readProgress()
      .then((value) => {
        if (current && !activeOperation.current && value) {
          setAttached(true);
          setInstallProgress(value);
        }
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [readProgress]);

  useEffect(() => {
    if (!readProgress || (!installPart && !attached)) return;
    let current = true;
    let timer: number | undefined;
    const poll = async () => {
      try {
        const next = await readProgress();
        if (!current) return;
        if (attached && !installPart && !next) {
          setInstallProgress(null);
          setCancelling(false);
          const wasCancelled = attachedCancelled.current;
          attachedCancelled.current = false;
          try {
            const refreshed = await refreshStatusRef.current();
            if (!current) return;
            onStatusRef.current(refreshed);
            if (wasCancelled && !refreshed.ready) {
              setInstallNotice("Installation stopped. You can resume setup at any time.");
            }
          } catch (error) {
            if (current) setInstallError(shortError(error));
          } finally {
            if (current) setAttached(false);
          }
          return;
        }
        setInstallProgress(next);
      } catch {
        if (current) setInstallProgress(null);
      }
      if (current) timer = window.setTimeout(() => void poll(), 500);
    };
    void poll();
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [readProgress, installPart, attached]);

  useEffect(() => {
    if (status?.ready) {
      setReviewing(false);
      setPlan(null);
    }
  }, [status?.ready]);

  const controlsLocked = busy || Boolean(action) || attached;
  const needsRuntime = Boolean(status && !status.runtime_ready);
  const needsModel = Boolean(status && !status.model_ready && canInstallModel);
  const runtimeFits =
    !needsRuntime ||
    Boolean(plan?.platform_supported && plan.available_bytes >= plan.required_free_bytes);
  const downloadTotal =
    (needsRuntime ? (plan?.download_bytes ?? 0) : 0) + (needsModel ? archiveBytes : 0);
  const canConfirmInstall = Boolean(
    reviewing && (!needsRuntime || (plan && runtimeFits)) && (needsRuntime || needsModel),
  );

  const beginReview = async () => {
    if (!status || !canPlanManaged || controlsLocked || activeOperation.current) return;
    setInstallError("");
    setInstallNotice("");
    if (!needsRuntime) {
      setPlan(null);
      setReviewing(true);
      return;
    }
    if (!installPlan) return;
    activeOperation.current = true;
    setAction("plan");
    try {
      const next = await installPlan();
      if (alive.current) {
        setPlan(next);
        setReviewing(true);
      }
    } catch (error) {
      if (alive.current) setInstallError(shortError(error));
    } finally {
      activeOperation.current = false;
      if (alive.current) setAction("");
    }
  };

  const confirmInstall = async () => {
    if (!status || !canConfirmInstall || controlsLocked || activeOperation.current) return;
    activeOperation.current = true;
    const control = { stopAfterPart: false, cancelPending: false };
    installControl.current = control;
    setAction("install");
    setReviewing(false);
    setPlan(null);
    setInstallError("");
    setInstallNotice("");
    let installed = status;
    let attachedAfterError = false;
    try {
      if (!installed.runtime_ready && installRuntime) {
        setInstallPart("runtime");
        setInstallProgress(null);
        const reply = await installRuntime();
        const runtimeStatus = plantseg ? checkedPlantSegStatus(reply) : checkedTapenadeStatus(reply);
        if (!alive.current) return;
        if (!runtimeStatus.runtime_ready && !control.stopAfterPart) {
          throw new Error(`The ${family} CPU environment was not registered.`);
        }
        if (profile === "2d") {
          installed = await refreshStatus();
          if (!alive.current) return;
        } else {
          installed = runtimeStatus as unknown as TStatus;
        }
        onStatus(installed);
        if (!installed.runtime_ready && !control.stopAfterPart) {
          throw new Error(`The ${family} CPU environment was not registered.`);
        }
      }
      if (!control.stopAfterPart && !installed.model_ready && installModel) {
        setInstallPart("weights");
        setInstallProgress(null);
        installed = await installModel();
        if (!alive.current) return;
        onStatus(installed);
      }
      if (
        !control.stopAfterPart &&
        ((needsRuntime && !installed.runtime_ready) || (needsModel && !installed.model_ready))
      ) {
        throw new Error(`${family} setup is incomplete. Check setup and try again.`);
      }
    } catch (error) {
      if (alive.current) {
        if (!control.stopAfterPart) {
          setInstallError(shortError(error));
          if (readProgress) {
            try {
              const running = await readProgress();
              if (alive.current && running) {
                attachedAfterError = true;
                setAttached(true);
                setInstallProgress(running);
              }
            } catch {
              /* Ignore secondary progress read error. */
            }
          }
        }
        try {
          const refreshed = await refreshStatus();
          if (alive.current) {
            installed = refreshed;
            onStatus(refreshed);
          }
        } catch {
          /* Keep the last verified status if refresh fails. */
        }
      }
    } finally {
      installControl.current = null;
      activeOperation.current = false;
      if (alive.current) {
        if (control.stopAfterPart && !installed.ready) {
          setInstallNotice("Installation stopped. You can resume setup at any time.");
        }
        setInstallPart(null);
        if (!attachedAfterError) setInstallProgress(null);
        setCancelling(false);
        setAction("");
      }
    }
  };

  const cancelInstall = async () => {
    if (!cancelSetup) return;
    const control = installControl.current;
    if (control) {
      if (control.cancelPending) return;
      control.stopAfterPart = true;
      control.cancelPending = true;
      setCancelling(true);
      try {
        if (await cancelSetup()) return;
        if (alive.current && installControl.current === control) {
          setInstallNotice("Waiting for the current step to finish.");
        }
      } catch (error) {
        if (alive.current && installControl.current === control) {
          setInstallError(shortError(error));
        }
      }
      if (alive.current && installControl.current === control) {
        control.cancelPending = false;
        setCancelling(false);
      }
      return;
    }
    if (!attached || cancelling) return;
    attachedCancelled.current = true;
    setCancelling(true);
    try {
      if (await cancelSetup()) return;
      attachedCancelled.current = false;
      if (alive.current) {
        setInstallNotice("Waiting for the current step to finish.");
        setCancelling(false);
      }
    } catch (error) {
      attachedCancelled.current = false;
      if (alive.current) {
        setInstallError(shortError(error));
        setCancelling(false);
      }
    }
  };

  const handleOffline = async (part: "runtime" | "weights" | "download") => {
    setInstallError("");
    setInstallNotice("");
    setReviewing(false);
    setPlan(null);
    await onOfflineSetup(part);
  };

  const downloadProgress =
    installProgress?.phase === "download" && installProgress.total_bytes > 0
      ? installProgress
      : null;

  const activeTargetLabel =
    installPart === "runtime"
      ? `the ${runtimeLabel}`
      : installPart === "weights"
        ? profile === "2d"
          ? "the StarDist 2D checkpoint"
          : plantseg ? "the PlantSeg checkpoint" : "the Tapenade 3D checkpoint"
        : plantseg ? "the PlantSeg setup" : "the shared StarDist setup";

  const primaryButtonLabel =
    action === "plan"
      ? "Checking installation…"
      : !status?.runtime_ready && !status?.model_ready
        ? `Install ${family} setup`
        : !status?.runtime_ready
          ? "Install CPU environment"
          : "Download checkpoint";

  const shortSha = `${archiveSha256.slice(0, 12)}…${archiveSha256.slice(-4)}`;

  const progressControls = (
    <>
      <p role="status">
        {cancelling
          ? "Stopping installation…"
          : `${installProgress ? installPhaseLabel[installProgress.phase] : "Preparing"} ${activeTargetLabel}…`}
      </p>
      <div className="research-actions">
        <progress
          aria-label={`${family} installation`}
          max={downloadProgress?.total_bytes ?? 1}
          value={downloadProgress?.completed_bytes}
        />
        {downloadProgress && (
          <span>
            {formatBytes(downloadProgress.completed_bytes)} of{" "}
            {formatBytes(downloadProgress.total_bytes)}
          </span>
        )}
        {cancelSetup && (
          <button
            type="button"
            disabled={cancelling}
            onClick={() => void cancelInstall()}
          >
            Cancel installation
          </button>
        )}
      </div>
    </>
  );

  return (
    <>
      <h3>Local setup</h3>
      {!status ? (
        statusError ? (
          <div className="research-actions">
            <button type="button" disabled={controlsLocked} onClick={onRetryStatus}>
              Check setup again
            </button>
          </div>
        ) : (
          <p role="status">Checking local {family} setup…</p>
        )
      ) : !status.platform_supported ? (
        <p>{unsupportedMessage}</p>
      ) : status.ready ? (
        <>
          <p role="status">{readyMessage(status)}</p>
          {attached && progressControls}
        </>
      ) : (
        <>
          {!reviewing && <p>{setupDescription}</p>}
          <div className="research-actions">
            {status.runtime_ready ? (
              <span>{runtimeReadyBadge(status)}</span>
            ) : (
              <span>CPU environment: not installed{plantseg ? "" : " (shared by 2D and 3D nuclei)"}</span>
            )}
            {status.model_ready ? (
              <span>Checkpoint verified</span>
            ) : (
              <span>
                Checkpoint: <code>{archiveName}</code> not installed
              </span>
            )}
          </div>

          {(canPlanManaged || action === "install" || attached) && (
            <>
              {action === "install" || attached ? (
                progressControls
              ) : reviewing ? (
                <>
                  <p>
                    {needsRuntime && plan
                      ? plan.download_bytes > 0
                        ? needsModel
                          ? `${formatBytes(downloadTotal)} download (${formatBytes(plan.download_bytes)} ${plantseg ? "CPU decoder" : "shared CPU environment"} + ${formatBytes(archiveBytes)} checkpoint).`
                          : `${formatBytes(plan.download_bytes)} download for the ${runtimeLabel}.`
                        : needsModel
                          ? `Uses the ${family} CPU environment files already cached on this Mac, plus a ${formatBytes(archiveBytes)} download for ${archiveName}.`
                          : `Uses the ${family} CPU environment files already cached on this Mac.`
                      : `${formatBytes(archiveBytes)} download for ${archiveName}.`}
                  </p>
                  {needsRuntime && plan && (
                    <p>
                      CPU runtime needs {formatBytes(plan.required_free_bytes)} free.{" "}
                      {formatBytes(plan.available_bytes)} available. {plantseg ? "Setup uses 47 CPU wheels and two bootstrap archives." : "One shared install serves both 2D and 3D nuclei with no terminal or preinstalled Python."}
                    </p>
                  )}
                  {needsModel && (
                    <p>
                      Source: {archiveSource} · <code>{archiveName}</code> · SHA-256{" "}
                      <code>{shortSha}</code>.
                    </p>
                  )}
                  <p>{termsSummary}</p>
                  {needsRuntime && plan && !plan.platform_supported && (
                    <p role="status">This Mac does not support the managed {family} installer.</p>
                  )}
                  {needsRuntime && plan && plan.platform_supported && !runtimeFits && (
                    <p role="status">Free up space for the CPU runtime and check again.</p>
                  )}
                  <div className="research-actions">
                    <button
                      type="button"
                      className="research-primary"
                      disabled={controlsLocked || !canConfirmInstall}
                      onClick={() => void confirmInstall()}
                    >
                      {downloadTotal > 0 ? "Download and install" : "Install from cache"}
                    </button>
                    <button
                      type="button"
                      disabled={controlsLocked}
                      onClick={() => {
                        if (needsRuntime && !runtimeFits) void beginReview();
                        else {
                          setReviewing(false);
                          setPlan(null);
                        }
                      }}
                    >
                      {action === "plan"
                        ? "Checking installation…"
                        : needsRuntime && !runtimeFits
                          ? "Check again"
                          : "Back"}
                    </button>
                  </div>
                </>
              ) : (
                <div className="research-actions">
                  <button
                    type="button"
                    className="research-primary"
                    disabled={controlsLocked}
                    onClick={() => void beginReview()}
                  >
                    {primaryButtonLabel}
                  </button>
                </div>
              )}
              {installNotice && <p role="status">{installNotice}</p>}
            </>
          )}

          <div className="research-actions">
            {!status.runtime_ready && (
              <button
                type="button"
                disabled={controlsLocked || !canOfflineSetup}
                onClick={() => void handleOffline("runtime")}
              >
                Choose CPU environment…
              </button>
            )}
            {!status.model_ready && (
              <>
                {profile === "2d" && !canInstallModel && (
                  <button
                    type="button"
                    disabled={controlsLocked || !canOfflineSetup}
                    onClick={() => void handleOffline("download")}
                  >
                    {offlinePending === "download"
                      ? "Downloading checkpoint…"
                      : "Download checkpoint (5.1 MiB)"}
                  </button>
                )}
                <button
                  type="button"
                  disabled={controlsLocked || !canOfflineSetup}
                  onClick={() => void handleOffline("weights")}
                >
                  {plantseg ? "Choose checkpoint file…" : "Choose checkpoint ZIP…"}
                </button>
              </>
            )}
            {offlinePending === "download" && onCancelOfflineDownload && (
              <button
                type="button"
                disabled={Boolean(offlineCancelling)}
                onClick={() => void onCancelOfflineDownload()}
              >
                {offlineCancelling ? "Cancelling…" : "Cancel download"}
              </button>
            )}
          </div>
        </>
      )}

      {status?.runtime_ready && status.platform_supported && (
        <details>
          <summary>Runtime settings</summary>
          <button
            type="button"
            disabled={controlsLocked || !canOfflineSetup}
            onClick={() => void handleOffline("runtime")}
          >
            Change CPU environment…
          </button>
        </details>
      )}
      {installError && <p role="alert">{installError}</p>}
    </>
  );
}
