import { BookOpen, ChevronDown, ChevronRight, Search, X } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { LociDesktopApi } from "../shared/contracts";
import { MODEL_LIBRARY_NATIVE_BASELINES, type ModelLibrarySelectionId } from "../shared/model-library";
import {
  checkFailed, modelCheck, profiles, savedWorkers, type Availability, type CapabilityApi,
} from "./CapabilityOverview.inventory";
import { subscribeComputeTargetsChanged } from "./compute-target-events";
import { TOOLS } from "./workbench-discovery";
import "./CapabilityOverview.css";

interface CapabilityOverviewProps {
  api?: CapabilityApi;
  getCellposeStatus?: LociDesktopApi["getCellposeStatus"];
  onStudyChanged?: LociDesktopApi["onComputeStudyChanged"];
  onOpenGuide?: (sectionId: string) => void;
  onOpenCompute?: () => void;
  onOpenModel?: (id: ModelLibrarySelectionId) => void;
}

const noApi: CapabilityApi = {};
const remote = TOOLS.find(tool => tool.tab === "Remote")!;
const segment = TOOLS.find(tool => tool.tab === "Analyze")!;
const vendor = TOOLS.find(tool => tool.tab === "Vendor import")!;
const setupGuide = "classical-segmentation-memory-budgets-and-remote-compute";
const unchecked = { label: "Not checked" };
const included = { label: "Included" };
const unavailable = { label: "Disabled", note: "This tool is unavailable in this window." };

function Row({ name, detail, status, children, expanded }: {
  name: string; detail: string; status: Availability; children?: ReactNode; expanded?: ReactNode;
}) {
  const tone = ["Included", "Installed here", "Ready remotely"].includes(status.label) ? "available"
    : ["Check failed", "Repair needed"].includes(status.label) ? "error"
    : ["Missing weights", "Weights needed", "Package needed", "Runtime needed", "Incompatible"].includes(status.label)
      ? "attention" : "neutral";
  return <li className="settings-row">
    <span className="settings-row-copy">
      <strong>{name}</strong>
      <small>{detail}</small>
      {status.note && <small>{status.note}</small>}
    </span>
    <span className="capability-actions">
      <span className="capability-state" data-tone={tone}>{status.label}</span>
      {children}
    </span>
    {expanded}
  </li>;
}

function RemoteWorker({ service, onOpenCompute, onOpenGuide, onStudyChanged }: {
  service: CapabilityApi["computeTargets"];
} & Pick<CapabilityOverviewProps, "onOpenCompute" | "onOpenGuide" | "onStudyChanged">) {
  const [status, setStatus] = useState<Availability>();
  const revision = useRef(0);
  useEffect(() => {
    const reset = () => { revision.current++; setStatus(undefined); };
    reset();
    const stopStudy = onStudyChanged?.(reset);
    const stopTargets = subscribeComputeTargetsChanged(reset);
    return () => { revision.current++; stopStudy?.(); stopTargets(); };
  }, [service, onStudyChanged]);

  const read = async () => {
    if (!service) return;
    const current = ++revision.current;
    setStatus({ label: "Reading…" });
    // "list" can initialize the private store. Never call it on mount or refresh events.
    try {
      const result = savedWorkers(await service("list", {}));
      if (current === revision.current) setStatus(result);
    } catch {
      if (current === revision.current) setStatus({ label: "Check failed", note: "Review saved targets in Compute." });
    }
  };

  return <section className="settings-group" aria-label={remote.label}>
    <div className="capability-heading">
      <h3>{remote.label}</h3>
      {onOpenCompute ? <button type="button" className="button button-link" onClick={onOpenCompute}>
        Open Compute <ChevronRight size={15} aria-hidden="true" />
      </button> : onOpenGuide && <button type="button" className="button button-link"
        onClick={() => onOpenGuide(setupGuide)}>Compute guide</button>}
    </div>
    <ul className="settings-list" aria-live="polite">
      <Row name="Remote worker" status={status ?? { label: "Configured as needed" }}
        detail={service ? "Read saved checks without contacting a host. First use creates a private settings store."
          : "Saved targets require the desktop compute service."}>
        {service && <button type="button" className="button" disabled={status?.label === "Reading…"}
          onClick={read}>Read saved checks</button>}
      </Row>
    </ul>
  </section>;
}

function ModelInventory({ api = noApi, getCellposeStatus, onStudyChanged, onOpenGuide, onOpenModel }: CapabilityOverviewProps) {
  const [query, setQuery] = useState("");
  const filter = useRef<HTMLInputElement>(null);
  const [expanded, setExpanded] = useState<ModelLibrarySelectionId>();
  const setupId = useId();
  const [results, setResults] = useState<Partial<Record<ModelLibrarySelectionId, Availability>>>({});
  const [checking, setChecking] = useState<ModelLibrarySelectionId>();
  const revision = useRef(0);
  useEffect(() => {
    const reset = () => { revision.current++; setChecking(undefined); setResults({}); };
    reset();
    const stop = onStudyChanged?.(reset);
    return () => { revision.current++; stop?.(); };
  }, [api, getCellposeStatus, onStudyChanged]);

  const models = profiles.map(profile => ({ ...profile, check: modelCheck(profile, api, getCellposeStatus) }));
  const checks = models.filter(model => typeof model.check === "function");
  const checkLocal = async () => {
    const current = ++revision.current;
    if (checking) { setChecking(undefined); return; }
    setResults({});
    // Checks can hash large files or inspect a runtime. Keep only one in flight.
    for (const { id, check } of checks) {
      if (typeof check !== "function") continue;
      setChecking(id);
      let result: Availability;
      try { result = await check(); }
      catch (error) {
        result = error instanceof Error && error.message.endsWith("Create or open a study first.")
          ? { label: "Open a study" } : checkFailed;
      }
      if (revision.current !== current) return;
      setResults(previous => ({ ...previous, [id]: result }));
    }
    setChecking(undefined);
  };

  const terms = query.toLowerCase().trim().split(/\s+/);
  const visible = models.flatMap(({ id, entry, check }) => {
    const status = typeof check === "function"
      ? (checking === id ? { label: "Checking…" } : results[id] ?? unchecked) : check;
    const route = entry.workbenchRoute.inspectorLocation;
    const text = [id, entry.title, entry.target, entry.taskCategory, route, status.label].join(" ").toLowerCase();
    return terms.every(term => text.includes(term)) ? [{ id, entry, status, route }] : [];
  });
  const completed = Object.keys(results).length;
  return <section className="settings-group" aria-label="Model Zoo">
    <div className="capability-heading">
      <h3>Model Zoo</h3>
      {!!checks.length && <button type="button" className="button" onClick={checkLocal}>
        {checking ? "Stop checking" : "Check local models"}
      </button>}
    </div>
    <p>{checks.length ? "Checks inspect local files and runtimes without downloading models. Most require an open study."
      : "Open the desktop workbench to check local setup."}</p>
    <div className="capability-filter">
      <div className="settings-search">
        <Search size={15} aria-hidden="true" />
        <input ref={filter} type="search" aria-label="Filter models" placeholder="Filter by model, task or status" value={query}
          onChange={event => setQuery(event.currentTarget.value)}
          onKeyDown={event => {
            if (event.key === "Escape" && query) { event.preventDefault(); setQuery(""); }
          }} />
        {query && <button type="button" className="settings-icon-button" aria-label="Clear model filter"
          onClick={() => { setQuery(""); filter.current?.focus(); }}><X size={14} aria-hidden="true" /></button>}
      </div>
      <span role="status">
        {checking ? `Checking ${completed + 1} of ${checks.length}`
          : query.trim() ? `${visible.length} of ${models.length} shown`
          : completed ? `${completed} of ${checks.length} checked` : `${models.length} entries`}
      </span>
    </div>
    {!visible.length ? <p>No matching models. Try a different name or clear the filter.</p> :
      <ul className="settings-list">
        {visible.map(({ id, entry, status, route }) => {
          const open = !onOpenModel && expanded === id;
          const action = entry.filterGroup === "external" ? "Import steps" : "Setup";
          return <Row key={id} name={entry.title} detail={route} status={status}
            expanded={open && <div className="capability-setup" id={setupId}>
              <p>{entry.lociPathway}</p>
              <p>{entry.artifact.runtimeRequirement}</p>
            </div>}>
            {onOpenModel ? <button type="button" className="button button-link" aria-label={`Open ${entry.title} in Model Zoo`}
              onClick={() => onOpenModel(id)}>Profile <ChevronRight size={15} aria-hidden="true" /></button>
              : <button type="button" className="button button-link" aria-label={`${action} for ${entry.title}`}
                aria-expanded={open} aria-controls={open ? setupId : undefined} onClick={() => setExpanded(open ? undefined : id)}>
                {action}{open ? <ChevronDown size={15} aria-hidden="true" /> : <ChevronRight size={15} aria-hidden="true" />}
              </button>}
          </Row>;
        })}
      </ul>}
    {onOpenGuide && <button type="button" className="button button-link" onClick={() => onOpenGuide("model-zoo")}>
      <BookOpen size={14} aria-hidden="true" />Model Zoo guide
    </button>}
  </section>;
}

function GuideLink({ name, onClick }: { name: string; onClick: () => void }) {
  return <button type="button" className="button button-link" aria-label={`Guide for ${name}`} onClick={onClick}>
    <BookOpen size={14} aria-hidden="true" />Guide
  </button>;
}

export default function CapabilityOverview({
  api = window.lociResearch ?? noApi, getCellposeStatus = window.loci?.getCellposeStatus,
  onStudyChanged = window.loci?.onComputeStudyChanged, onOpenCompute, onOpenGuide, onOpenModel,
}: CapabilityOverviewProps = {}): React.JSX.Element {
  const features = [
    { name: "Native 2D imaging", detail: "Inspect source pixels, regions and channels.", enabled: api.openImages,
      guide: "direct-2d-viewing-and-sampling" },
    { name: "Large microscopy & pathology", detail: "Browse supported tiled TIFF, OME-TIFF, IMS, SVS and NDPI images.",
      enabled: api.openImages, guide: "open-images-folders-and-stores" },
    { name: "Volumes, time & medical imaging", detail: "Inspect linked slices and supported NIfTI, NRRD and DICOM series.",
      enabled: api.openVolumeImage, guide: "inspect-scalar-volumes-and-mpr" },
    { name: vendor.label, detail: "For CZI, LIF and ND2, select Java and Bio-Formats when opening the vendor file.",
      enabled: api.inspectVendor && api.convertVendor, guide: "convert-vendor-files-bio-formats",
      status: { label: "External runtime" } },
    { name: segment.label, detail: MODEL_LIBRARY_NATIVE_BASELINES.map(method => method.name).join(" · "),
      enabled: api.execute, guide: setupGuide },
  ];
  return <div className="capability-overview">
    <section className="settings-group" aria-label="Local tools">
      <h3>Local tools</h3>
      <ul className="settings-list">
        {features.map(({ name, detail, enabled, guide, status }) =>
          <Row key={name} name={name} detail={detail} status={enabled ? status ?? included : unavailable}>
            {onOpenGuide && <GuideLink name={name} onClick={() => onOpenGuide(guide)} />}
          </Row>)}
      </ul>
    </section>
    <RemoteWorker service={api.computeTargets} onOpenCompute={onOpenCompute} onOpenGuide={onOpenGuide} onStudyChanged={onStudyChanged} />
    <ModelInventory api={api} getCellposeStatus={getCellposeStatus} onStudyChanged={onStudyChanged}
      onOpenGuide={onOpenGuide} onOpenModel={onOpenModel} />
  </div>;
}
