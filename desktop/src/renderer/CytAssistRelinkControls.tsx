import { useState } from "react";
import type { CytAssistRelinkPreview, CytAssistRelinkReceipt } from "../shared/cytassist-relink";
import type { ResearchDesktopApi } from "../shared/research-contracts";
import { sanitizeRendererError } from "./ContextHelp";

const ROLE_LABELS = [
  ["histology", "Hires H&E PNG"],
  ["positions", "Tissue positions CSV"],
  ["scalefactors", "Scale factors JSON"],
  ["matrix", "Filtered matrix H5"],
] as const;

export function CytAssistRelinkControls({ api, id, disabled, onApplied }: {
  api: ResearchDesktopApi;
  id: string;
  disabled: boolean;
  onApplied: (receipt: CytAssistRelinkReceipt) => void;
}) {
  const [preview, setPreview] = useState<CytAssistRelinkPreview | null>(null);
  const [pending, setPending] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const choose = async () => {
    if (pending || !api.previewCytAssistRelink) return;
    setPending(true);
    setPreview(null);
    setNotice("");
    setError("");
    try {
      setPreview(await api.previewCytAssistRelink(id));
    } catch (cause) {
      setError(sanitizeRendererError(cause instanceof Error ? cause.message : "Could not verify the acquisition folder."));
    } finally {
      setPending(false);
    }
  };

  const apply = async () => {
    if (pending || !preview?.token || !api.applyCytAssistRelink) return;
    setPending(true);
    setError("");
    try {
      const receipt = await api.applyCytAssistRelink(preview.token);
      setNotice("Spatial originals relinked.");
      onApplied(receipt);
    } catch (cause) {
      setError(sanitizeRendererError(cause instanceof Error ? cause.message : "Relink failed. Preview the acquisition folder again."));
    } finally {
      setPreview(null);
      setPending(false);
    }
  };

  if (!api.previewCytAssistRelink || !api.applyCytAssistRelink) return null;
  return (
    <div aria-label="Relink spatial originals">
      <button type="button" disabled={disabled || pending} onClick={() => void choose()}>
        Preview moved acquisition folder
      </button>
      {pending && <p role="status">Verifying spatial originals…</p>}
      {preview && (
        <>
          <dl className="cytassist-meta-grid" aria-label="Spatial relink preview">
            {ROLE_LABELS.map(([role, label]) => (
              <div key={role} data-cytassist-relink-role={role}>
                <dt>{label}</dt>
                <dd>{preview.roles[role]}</dd>
              </div>
            ))}
          </dl>
          <button type="button" disabled={disabled || pending || !preview.token} onClick={() => void apply()}>
            Apply spatial relink
          </button>
          {!preview.token && <p role="status">{Object.values(preview.roles).every((state) => state === "matched")
            ? "These originals are already linked."
            : "Choose a folder containing all four byte-identical originals."}</p>}
        </>
      )}
      {notice && <p role="status">{notice}</p>}
      {error && <p className="cytassist-alert" role="alert">{error}</p>}
    </div>
  );
}
