// @vitest-environment jsdom
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResearchDesktopApi, ResearchResult, ResearchSnapshot } from "../../shared/research-contracts";
import type { ComputeProfile } from "../ResearchCompute";
import type { Config, Library, Page, Plan, Run, Spec } from "./contracts";
import { ORIGINAL, originalProfile, sameSettings } from "./contracts";
import { TrainingWorkspace } from "./TrainingWorkspace";

afterEach(cleanup);

const k = (n: number) => n.toString(16).padStart(32,"0");
const hash = (n: number) => n.toString(16).padStart(64,"0");
const source = { id: k(1), name: "Untreated B01.tif", sha256: hash(1), metadata: {
  dimensions:{ x: 128, y: 96, z: 2, c: 2, t: 1 }, channel_names: ["Phase", "DNA"],
} };
const result = (id: number) => ({
  id: k(id), revision_hash: hash(id), source_id: source.id, source_sha256: source.sha256, object_count: 4,
  kind: "segmentation", created_at: "2026-01-10T21:00:00Z",
}) as ResearchResult;
const snapshot = { project: { project_id: k(100), title: "Culture" }, sources: [source],
  jobs: [], results: [result(2)] } as unknown as ResearchSnapshot;
const selection = { x: 12, y: 5, width: 96, height: 80, level: 0, t: 0, c: 0, z: 1 };
const png = "data:image/png;base64,AAAA";
const field = (id = 2) => ({ raw: png, image: png, human_reviewed: false, field: {
  id: k(id), revision_hash: hash(id), review_sha256: null, source_id: source.id, source_sha256: source.sha256,
  objects: 4, border_objects: 1, width: 96, height: 80, mapping: {mode:"channel", channel:0},
  selection, geometry: { unit:"µm" }, saturation: null, minutes: null,
} });
const config: Config = { architecture:"compact", device:"cpu", diameter_px:32, min_area_px:40, epochs:10, patience:3,
  learning_rate:0.001, patch_size:128, patches_per_field:2, batch_size:2, seed:450, augment:true, downsample:1, working_bytes:2**30 };
const rights = { private_training:true, remote_training:false, export_weights:false, basis:"Lab permit" };
const ds = { id:k(3), name:"Cells in wells", created_at:result(2).created_at, digest:hash(3),
  counts:{train:1,validation:1,test:0}, rights, exploratory:true, warnings:[] };
const runId = k(4);
const weights = hash(5);
const trial = { foreground_threshold:0.75, min_area_px:120 };
const model = { id:k(6), created_at:ds.created_at, run_id:runId, review_id:k(7), review_sha256:hash(7), origin:"study" as const,
  card: { name:"Field model", config:{ ...config, ...trial }, parent_sha256:null, split_sha256:hash(3), epoch:1,
    weights_sha256:weights, rights, plan_sha256:hash(4), runtime_sha256:hash(18), train_fields:1,
    validation_fields:1, teacher_fields:2, exploratory:true } };
const runRow = { id:runId, dataset_id:ds.id, created_at:ds.created_at, target:null, architecture:config.architecture };
const spec: Spec = { dataset_id:ds.id, dataset_sha256:ds.digest, config, target:null, base_model_id:null };
const plan: Plan = { spec, base_sha256:null, authorization_sha256:hash(4), split_sha256:hash(3), counts:ds.counts,
  rights, exploratory:true, target:null, warnings:[],
  estimate:{ peak_estimate_bytes:1024**2, disk_upper_bytes:1024**3, target_disk_upper_bytes:0,
    transfer_upper_bytes:0, parameters:164780, samples_per_epoch:2, steps_per_epoch:1, max_steps:10 } };
const curve = [{ epoch:1, train_loss:0.61, validation_loss:0.69 }];
const run: Run = { id:runId, plan, curve, checkpoint_epoch:1, progress:null, remote:null, error:null, job:null,
  receipt:{ result:{ curve, model:{bytes:5000,sha256:weights,epoch:1}, selection:"minimum_validation_loss",
    steps:1, stopped:"epoch_limit", runtime:{ accelerator:null,torch:"2.13.0",platform:"Mac",device:"cpu" } } } };
const score = { reference_count:4, prediction_count:5, count_delta:1, f1_50:8/9, f1_75:4/9,
  object_jaccard_50:0.8, object_jaccard_75:2/7, foreground_iou:0.654, splits:1,merges:0 };
const comparison = {
  id:k(7), digest:hash(7), run_id:runId, request:{ baseline:"dark",scope:"validation",weights_sha256:weights },
  priorities:{ suggested:[],random:[],eligible_count:0,seed:2026 },
  fields:[{id:k(2),group:"Plate A",split:"validation",reference:"teacher",minutes:null,metrics:score,baseline:score}],
};
const lib = (patch: Partial<Library> = {}): Library => ({
  datasets:[ds],models:[],runs:[runRow],defaults:config,local_training:true,local_inference:true,...patch,
});
type Handler = (data: Record<string, unknown>) => unknown;
function setup(page: Page, library: Library, handlers:Record<string, Handler> = {}, profiles: ComputeProfile[] = [],
  study = snapshot, rgb = false) {
  const actions: Record<string, Handler> = {
    library: () => library, field: () => field(), plan: () => plan, status: () => run,
    reviews: () => ({reviews:[]}), calibration: () => ({calibration:null}), holdout: () => ({state:"unavailable"}),
    ...handlers,
  };
  const execute = vi.fn(async (op: string, data: Record<string, unknown>, _options?: { request_key:string }) => {
    expect(op.startsWith("training_")).toBe(true);
    const action = actions[op.slice("training_".length)];
    if (!action) throw new Error("Unexpected command " + op);
    return action(data);
  });
  const onResult = vi.fn(async () => {});
  const props = { api:{execute,cancelJob:vi.fn()} as unknown as ResearchDesktopApi, entry:{page},
    snapshot:study, source, selection, rgb, profiles, onResult, onActivity:vi.fn(), onClose:vi.fn(),
    onSetup:vi.fn(), onOriginal:vi.fn(), onInspect:vi.fn(), onLabels:vi.fn(), onAnalyze:vi.fn() };
  const { rerender } = render(<TrainingWorkspace {...props} />);
  return {execute,props,rerender};
}
const button = (name: string | RegExp) => screen.getByRole("button",{name});
const click = (name: string | RegExp) => fireEvent.click(button(name));
const change = (name: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(name), {target:{value}});
const shown = (name: string | RegExp) => screen.findByRole("button",{name});

describe("Cell models in a study", () => {
  it("requires the local Windows GPU setup before training approval and keeps CPU selectable", async () => {
    vi.stubGlobal("loci", {platform:"win32"});
    try {
      const {execute} = setup("Train",lib());
      await shown("Review plan");
      change("Device", "cuda");
      await screen.findByText(/CUDA setup is unavailable/);
      expect(button("Review plan")).toBeDisabled();
      expect(execute.mock.calls.map(([op]) => op)).not.toContain("training_plan");
      change("Device", "cpu");
      expect(button("Review plan")).toBeEnabled();
    } finally { vi.unstubAllGlobals(); }
  });
  it("describes the study inventory and only budgets uploads for a remote target", async () => {
    setup("Runs",lib({models:[model]}),{status:()=>run});
    expect(await screen.findByText("1 frozen set, 1 run, 1 private model")).toBeVisible();
    await screen.findByText("Local disk budget");
    expect(screen.queryByText(/Maximum upload|Data sent/)).toBeNull();
    expect(button("Runs")).toHaveAttribute("aria-current","page");
  });

  it("checks native fields and explicitly records machine labels and missing correction time", async () => {
    const library = lib({datasets:[],runs:[]});
    const freeze = vi.fn(() => { library.datasets.push(ds); return {dataset:ds}; });
    setup("Examples",library,{freeze});
    await screen.findByText(/4 objects/);
    change("Acquisition group","Plate 1");
    click("Add complete field");
    expect(await screen.findByRole("alert")).toHaveTextContent(/needs human review/);
    change("Reference","teacher");
    expect(screen.queryByLabelText(/Labels cover/)).toBeNull();
    expect(button(/^Add complete fields?$/)).toBeEnabled();
    click("Add complete field");
    await shown("Review set (1)");
    click("Review set (1)");
    change("Set name",ds.name);
    expect(button("Freeze 1 field")).toBeDisabled();
    fireEvent.click(screen.getByLabelText(/I may train/));
    expect(screen.getByLabelText("Permission basis")).toHaveAttribute("rows","3");
    change("Permission basis","Lab\npermit");
    expect(screen.getByLabelText("Permission basis")).toHaveValue("Lab permit");
    click("Freeze 1 field");
    expect(await shown("Review plan")).toBeEnabled();
    expect(freeze).toHaveBeenCalledExactlyOnceWith({
      name:ds.name, rights, exploratory:true, fields:[{
        result_id:k(2),revision_hash:hash(2),review_sha256:null,group:"Plate 1",reference:"teacher",
        split:"train",coverage:"complete",minutes:null,
      }],
    });
  });

  it("names verified negatives explicitly and refuses a change in empty-mask status", async () => {
    const blank = { ...field(),field:{...field().field,objects:0,border_objects:0} };
    const {execute} = setup("Examples",lib(), { field:req => req.include_detail ? blank : field() },[],
      { ...snapshot, results:[{...result(2),object_count:0}] });
    await shown("Add verified negative");
    expect(screen.getByText(/empty mask will count as a verified negative/)).toBeVisible();
    change("Acquisition group","Plate A");
    change("Reference","teacher");
    click("Add verified negative");
    expect(await screen.findByRole("alert")).toHaveTextContent(/empty mask status changed/);
    expect(button("Review set (0)")).toBeDisabled();
    expect(execute.mock.calls.map(c => c[0])).not.toContain("training_freeze");
  });

  it("preserves the assignment across pages and discards an out-of-order preview", async () => {
    const study = { ...snapshot, results:Array.from({length:27}, (_,i) => result(i + 2)) };
    let deliver!: (value: ReturnType<typeof field>) => void;
    const delayed = new Promise<ReturnType<typeof field>>(resolve => { deliver = resolve; });
    const freeze = vi.fn(() => ({dataset:ds}));
    const selectedField = { ...field(28), field:{...field(28).field, objects:888} };
    const inspected = vi.fn((req: Record<string, unknown>) => {
      if (req.result_id === k(28)) return req.include_detail ? delayed : selectedField;
      return field(parseInt(String(req.result_id),16));
    });
    setup("Examples",lib(),{field:inspected,freeze},[],study);
    await shown("Next");
    fireEvent.click(screen.getAllByRole("checkbox",{name:/Select Untreated/})[0]);
    click("Next");
    await screen.findByText(/4 objects/);
    await act(async () => deliver(selectedField));
    expect(screen.queryByText(/888 objects/)).not.toBeInTheDocument();
    expect(screen.getByText("Assign 1 selected field")).toBeVisible();
    expect(screen.getByLabelText(/Correction time/)).toBeDisabled();
    expect(button(/^Add complete fields?$/)).toBeDisabled();
    click("Show selected");
    await screen.findByText(/888 objects/);
    expect(screen.getAllByRole("checkbox",{name:/Select Untreated/})).toHaveLength(1);
    expect(screen.getAllByRole("checkbox",{name:/Select Untreated/})[0]).toBeChecked();
    change("Acquisition group", "Plate A");
    change("Reference", "teacher");
    change("Correction time in minutes", "8.5");
    click("Add complete field");
    await shown("Review set (1)");
    expect(inspected).toHaveBeenCalledWith({result_id:k(28),revision_hash:hash(28)});
    click("Review set (1)");
    change("Set name",ds.name);
    fireEvent.click(screen.getByLabelText(/I may train/));
    change("Permission basis","Lab permit");
    click("Freeze 1 field");
    await waitFor(() => expect(freeze).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      fields:[expect.objectContaining({result_id:k(28), revision_hash:hash(28), minutes:8.5, group:"Plate A"})],
    })));
  });

  it.each([
    ["absent review key", undefined, false, null],
    ["spurious human review", null, true, null],
    ["lost review event", null, false, { actor:"human", disposition:"reviewed" }],
    ["stale review", hash(10), true, { actor:"human", disposition:"reviewed", revision_hash:hash(99) }],
    ["agent presented as human", hash(10), true, { actor:"agent", disposition:"reviewed" }],
  ] as const)("rejects %s before assigning training labels", async (_label, digest, human, review) => {
    setup("Examples",lib(),{field:() => ({
      ...field(),human_reviewed:human,field:{...field().field,review_sha256:digest},
    })},[],{...snapshot,results:[{...result(2),review}]});
    expect(await screen.findByRole("alert")).toHaveTextContent(/review changed/);
    expect(button(/^Add complete fields?$/)).toBeDisabled();
  });

  it("requires a fresh preview if the field's review changes during assignment", async () => {
    setup("Examples",lib(),{field:req => ({...field(),field:{
      ...field().field,review_sha256:req.include_detail ? hash(10) : hash(92),
    }})},[],{...snapshot,results:[{...result(2),review:{disposition:"pending", actor:"human"}}]});
    await screen.findByText(/4 objects/);
    change("Acquisition group","Plate A");
    change("Reference","teacher");
    click("Add complete field");
    expect(await screen.findByRole("alert")).toHaveTextContent(/review changed/);
    expect(button("Review set (0)")).toBeDisabled();
  });

  it("counts hidden checks and blocks changed revisions before a batch assignment", async () => {
    const study = { ...snapshot, results:Array.from({length:27}, (_,i) => result(i + 2)) };
    const {rerender,props} = setup("Examples",lib(),{field:req => field(parseInt(String(req.result_id),16))},[],study);
    await shown("Next");
    fireEvent.click(screen.getAllByRole("checkbox",{name:/Select Untreated/})[0]);
    click("Next");
    fireEvent.click(screen.getAllByRole("checkbox",{name:/Select Untreated/})[0]);
    expect(screen.getByText(/1 selected on another page/)).toBeVisible();
    await screen.findByText(/4 objects/);
    change("Acquisition group", "Plate A");
    change("Reference", "teacher");
    expect(button(/^Add complete fields?$/)).toBeEnabled();
    const updated = study.results.map(item => item.id === k(28) ? {...item, revision_hash:hash(97)} : item);
    rerender(<TrainingWorkspace {...props} snapshot={{...study, results:updated}}/>);
    expect(await screen.findByText(/selected revision changed/i)).toBeVisible();
    expect(button(/^Add complete fields?$/)).toBeDisabled();
  });

  it.each(["Train","My models"] as const)("carries parent scale and decoder from %s without copying another device", async page => {
    const tuned = { ...model, card:{ ...model.card, config:{ ...model.card.config, architecture:"large" as const,
      diameter_px:48, downsample:2, patch_size:256, epochs:80, device:"cuda" as const } } };
    const check = vi.fn((data: Spec) => ({ ...plan, spec:data, base_sha256:weights }));
    setup(page, lib({models:[tuned]}), {plan: data => check(data as Spec)});
    if (page === "My models") fireEvent.click(await screen.findByRole("button",{name:"Fine-tune a copy"}));
    else {
      await screen.findByLabelText("Starting weights");
      change("Starting weights",model.id);
    }
    expect(screen.getByLabelText("Typical diameter (px)")).toHaveValue(48);
    expect(screen.getByLabelText("Training resolution")).toHaveValue("2");
    expect(screen.getByLabelText("Learning rate")).toHaveValue(0.0001);
    change("Typical diameter (px)","92");
    click("Reset settings");
    click("Review plan");
    await waitFor(() => expect(check).toHaveBeenCalledTimes(1));
    expect(check.mock.calls[0][0]).toMatchObject({base_model_id:model.id,config:{...config,...trial,
      architecture:"large",diameter_px:48,downsample:2,patch_size:256,learning_rate:0.0001}});
    expect(await shown("Start fine-tuning")).toBeEnabled();
    change("Starting weights","");
    expect(screen.queryByRole("button",{name:"Start fine-tuning"})).toBeNull();
    expect(screen.getByLabelText("Learning rate")).toHaveValue(config.learning_rate);
    expect(screen.getByLabelText("Typical diameter (px)")).toHaveValue(config.diameter_px);
    click("Review plan");
    await waitFor(() => expect(check).toHaveBeenCalledTimes(2));
    expect(check.mock.calls[1][0]).toEqual(spec);
  });

  it("checks the original file on demand and leaves setup and inference to the user", async () => {
    const check = vi.fn()
      .mockResolvedValueOnce({ profile:{...originalProfile,profile:"cellpose-sam-v2"},state:"verified" })
      .mockResolvedValueOnce({ profile:{...originalProfile,sha256:hash(1)},state:"verified" })
      .mockResolvedValueOnce({ profile:{...originalProfile,bytes:1},state:"verified" })
      .mockResolvedValueOnce({ profile:originalProfile,state:"ready" })
      .mockResolvedValueOnce({ profile:originalProfile,state:"missing" })
      .mockResolvedValueOnce({ profile:originalProfile,state:"invalid" })
      .mockResolvedValueOnce({ profile:originalProfile,state:"verified" });
    const {props,execute} = setup("Train",lib({pretrained:originalProfile}),{original:check});
    await shown("Review plan");
    change("Starting weights", ORIGINAL);
    expect(check).not.toHaveBeenCalled();
    for (const answer of [/could not confirm/,/could not confirm/,/could not confirm/,/could not confirm/,
        /Original weights missing/,/copy failed verification/,/Original weights verified on this computer/]) {
      click("Check local weights");
      expect(await screen.findByText(answer)).toBeInTheDocument();
      await waitFor(() => expect(button("Check local weights")).toBeEnabled());
    }
    expect(check.mock.calls).toEqual(Array(7).fill([{}]));
    expect(execute.mock.calls.map(([name])=>name)).not.toContain("training_start");
    click("Open in Model Zoo");
    expect(props.onClose).toHaveBeenCalledOnce();
    expect(props.onOriginal).toHaveBeenCalledOnce();
  });

  it("adapts only the pinned original after a separate review, preserving the resource limit", async () => {
    const {execute} = setup("Train",lib({pretrained:originalProfile}),{
      plan:data => ({...plan,spec:JSON.parse(JSON.stringify(data))}),
      start:data => ({run_id:data.run_id}),
    });
    await shown("Review plan");
    change("Starting weights", ORIGINAL);
    expect(screen.getByLabelText("Patch side (px)")).toBeDisabled();
    expect(screen.getByLabelText("Patch side (px)")).toHaveValue("256");
    expect(screen.getByLabelText("Working memory limit (MiB)")).toHaveValue(1024);
    click("Set 4 GiB working limit");
    click("Review plan");
    await shown("Start adaptation");
    expect(button("Start adaptation")).toBeDisabled();
    expect(execute.mock.calls.map(([name]) => name)).not.toContain("training_start");
    fireEvent.click(screen.getByLabelText(/I approve training/));
    click("Start adaptation");
    await waitFor(() => expect(execute.mock.calls.map(([name]) => name)).toContain("training_start"));
    expect(execute.mock.calls.find(([name]) => name === "training_start")![1]).toMatchObject({
      spec:{base_model_id:null,config:{architecture:"cpsam_neck",patch_size:256,working_bytes:4*2**30,
        pretrained:originalProfile,learning_rate:0.00005}},
    });
  });

  it("refuses a worker that replaces the approved original, then clears the layer contract on switching", async () => {
    const {execute} = setup("Train",lib({pretrained:originalProfile}),{
      plan:data => ({...plan,spec:{...data,config:{...(data.config as Config),pretrained:{...originalProfile,sha256:hash(1)}}}}),
    });
    await shown("Review plan");
    change("Starting weights", ORIGINAL);
    click("Review plan");
    expect(await screen.findByRole("alert")).toHaveTextContent(/Training settings changed/);
    expect(screen.queryByRole("button",{name:"Start adaptation"})).not.toBeInTheDocument();
    change("Starting weights", "");
    expect(screen.getByLabelText("Residual U-Net")).toHaveValue("compact");
    expect(screen.getByLabelText("Patch side (px)")).toHaveValue("128");
    click("Review plan");
    await waitFor(() => expect(execute.mock.calls.filter(([name])=>name==="training_plan")).toHaveLength(2));
    expect(execute.mock.calls.filter(([name])=>name==="training_plan")[1][1]).toEqual(spec);
  });

  it("supports ordinary plans on older workers without offering an unverifiable adaptation",async () => {
    setup("Train",lib());
    await shown("Review plan");
    expect(screen.queryByRole("option",{name:/Cellpose-SAM/})).toBeNull();
    expect(screen.getByLabelText("Residual U-Net")).toHaveValue("compact");
  });

  it("checks every frozen layer property after transport even for adjustable advice", () => {
    const a = {...config, architecture:"cpsam_neck" as const, patch_size:256,pretrained:originalProfile};
    const flexible = {batch_size:true,patch_size:true};
    expect(sameSettings(a,{...a,pretrained:{...originalProfile},batch_size:3},flexible)).toBe(true);
    expect(sameSettings(a,{...a,patch_size:512},flexible)).toBe(false);
    for (const key of Object.keys(originalProfile)) {
      const next = JSON.parse(JSON.stringify(a));
      next.pretrained[key] = "changed";
      expect(sameSettings(a,next,flexible)).toBe(false);
    }
    expect(sameSettings(a,{...a,pretrained:Object.assign({extra:true},originalProfile)},flexible)).toBe(false);
  });

  it("starts correction rounds with the original and never reuses the adapted model ID",async () => {
    const cfg:Config={...config,architecture:"cpsam_neck",pretrained:originalProfile,patch_size:256};
    const {execute}=setup("My models",lib({pretrained:originalProfile,
      models:[{...model,card:{...model.card,config:cfg}}]}),{plan:data=>({...plan,spec:data})});
    await shown("New correction round");
    expect(screen.queryByRole("button",{name:/Export .locicells/})).toBeNull();
    click("New correction round");
    await shown("Review plan");
    expect(screen.getByLabelText("Starting weights")).toHaveValue(ORIGINAL);
    expect(screen.queryByRole("option",{name:/Fine-tune Field model/})).toBeNull();
    click("Review plan");
    await shown("Start adaptation");
    expect(execute.mock.calls.find(([name])=>name==="training_plan")![1]).toMatchObject({
      base_model_id:null,config:{pretrained:originalProfile},
    });
  });

  it("uses a paired original readout by default only with the compatible architecture",async () => {
    const cfg:Config={...config,architecture:"cpsam_neck",pretrained:originalProfile,patch_size:256};
    setup("Compare",lib({pretrained:originalProfile,runs:[{...runRow,architecture:"cpsam_neck"}]}),{
      status:()=>({...run,plan:{...plan,spec:{...spec,config:cfg}}}),
    });
    await shown("Run comparison");
    expect(screen.getByLabelText("Compare against")).toHaveValue("unadapted");
    expect(screen.getByText(/without Cellpose flow tracking/)).toBeVisible();
  });

  it("invalidates the local budget on edit and starts the exact plan only on explicit click", async () => {
    const library = lib({runs:[]});
    let launched: Run | undefined;
    const {execute} = setup("Train",library,{
      plan:data => ({...plan,spec:data}),
      start:data => {
        launched = {...run, id:String(data.run_id)};
        library.runs.push({...runRow,id:launched.id});
        return {run_id:launched.id};
      }, status:() => launched,
    });
    await shown("Review plan");
    click("Review plan");
    await shown("Start training");
    expect(button("Start training")).toBeEnabled();
    expect(screen.queryByText(/I approve training/)).toBeNull();
    change("Maximum epochs","8");
    expect(screen.queryByRole("button",{name:"Start training"})).not.toBeInTheDocument();
    expect(execute.mock.calls.filter(([name]) => name === "training_start")).toHaveLength(0);
    click("Review plan");
    await shown("Start training");
    expect(button("Start training")).toBeEnabled();
    click("Start training");
    await shown("Compare results");
    const starts = execute.mock.calls.filter(([op]) => op === "training_start");
    expect(starts).toHaveLength(1);
    expect(starts[0][1]).toEqual({ run_id:expect.stringMatching(/^[a-f0-9]{32}$/), spec:{ ...spec, config:{...config,epochs:8} },
      train:true,transfer:false,retrieve:false,authorization_sha256:hash(4) });
    expect(starts[0][2]?.request_key).toMatch(/^training-start:[a-f0-9-]{36}$/);
  });

  it("cannot start against a changed worker or use a target without transfer rights", async () => {
    const {execute} = setup("Train",lib(),{
      plan:() => ({...plan,spec:{...spec,config:{...config,batch_size:8}}}),
    },[{alias:"cluster",resources:{gpus:1},runtime_ready:true} as ComputeProfile]);
    await shown("Review plan");
    click("Review plan");
    expect(await screen.findByRole("alert")).toHaveTextContent(/settings changed/i);
    expect(screen.queryByRole("button",{name:"Start training"})).not.toBeInTheDocument();
    change("Compute target","cluster");
    expect(button("Review plan")).toBeDisabled();
    expect(screen.getByText(/only permits local/)).toBeVisible();
    expect(execute.mock.calls.filter(([op])=>op === "training_plan")).toHaveLength(1);
  });

  it.each([
    ["checking-worker", "Checking the training worker"],
    ["checking-original", "Verifying the original model on the target"],
    ["uploading", "Transferring images and masks"],
    ["submitting", "Waiting for the scheduler ID"],
  ])("distinguishes %s from the remote fit without contacting the target", async (launch_stage, stage) => {
    const remote = {state:"preparing",job_id:null,request_sha256:hash(9),attempt:1, checked_at:ds.created_at,
      progress:{epoch:3,stage:"training",total:20,examples:15,last:null},bytes:2048,error:null,
      has_checkpoint:false,checkpoint_epoch:null,cancel_requested:false};
    const job = { id:k(22), progress:0.32, state:"running", cancel_requested:false, launch_stage };
    const {execute} = setup("Runs",lib(),{
      status:() => ({...run,plan:{...plan,target:{alias:"Lab GPU",scheduler:"pbs",
        resources:{cpus:2,gpus:1,memory_mb:4096,wall_minutes:30},profile_sha256:hash(9)}},job,receipt:null,remote,curve:[],checkpoint_epoch:null}),
    });
    await screen.findByText(stage);
    expect(screen.getByText("Sending to Lab GPU")).toBeTruthy();
    expect(screen.getByRole("progressbar",{name:"Remote submission"}).hasAttribute("value")).toBe(false);
    expect(screen.queryByRole("progressbar",{name:"Current stage"})).toBeNull();
    expect(screen.queryByText("Check and retrieve")).toBeNull();
    expect(execute.mock.calls.some(([op]) => op === "training_remote")).toBe(false);
  });

  it("requires a local choice before giving up recovery of an unconfirmed launch", async () => {
    const remote = {state:"unknown",job_id:null,request_sha256:hash(9),attempt:1,checked_at:ds.created_at,
      progress:null,bytes:2048,error:null,has_checkpoint:false};
    const archive = vi.fn(() => { remote.state="archived"; return { run_id:runId }; });
    setup("Runs",lib(),{status:()=>({...run,job:null,receipt:null,remote,curve:[],checkpoint_epoch:null}),remote:archive});
    await shown("Check and retrieve");
    expect(screen.queryByText("Resume training…")).toBeNull();
    click("Keep as history…");
    expect(screen.getByText(/Any remote job or files will stay/)).toBeVisible();
    click("Go back");
    expect(archive).not.toHaveBeenCalled();
    click("Keep as history…");
    click("Keep as history");
    await screen.findByText("Archived");
    expect(archive).toHaveBeenCalledExactlyOnceWith({run_id:runId, request_sha256:hash(9), job_id:null, action:"archive"});
    expect(screen.queryByText("Check and retrieve")).toBeNull();
    expect(screen.queryByText("Keep as history…")).toBeNull();
  });

  it("shows the stopped scheduler checkpoint instead of stale running progress", async () => {
    const remote = {state:"failed",job_id:"234.pbs",request_sha256:hash(9),attempt:1, checked_at:ds.created_at,
      progress:{epoch:3,stage:"training",total:20,examples:15,last:null},bytes:2048,error:null,
      has_checkpoint:true,checkpoint_epoch:8,cancel_requested:true};
    setup("Runs",lib(),{status:()=>({...run,receipt:null,remote,curve:[],checkpoint_epoch:null})});
    await shown("Resume training…");
    expect(screen.getByText("Stopped after cancellation request")).toBeVisible();
    expect(screen.getByText("Epoch 8")).toBeVisible();
    expect(screen.queryByText(/Epoch 3 of/)).toBeNull();
  });

  it("does not contact a remote computer on reopen and requires confirmation to cancel the pinned job", async () => {
    const remote = {state:"running",job_id:"234.pbs",request_sha256:hash(9),attempt:1, checked_at:ds.created_at,
      progress:null,bytes:2048,error:null,has_checkpoint:false};
    const {execute} = setup("Runs",lib(),{
      status:() => ({...run,receipt:null,remote,curve:[],checkpoint_epoch:null}),
      remote:() => ({run_id:runId}),
    });
    await shown("Check and retrieve");
    expect(execute.mock.calls.some(([op]) => op === "training_remote")).toBe(false);
    expect(screen.queryByRole("button",{name:"Resume training…"})).toBeNull();
    click("Cancel job…");
    expect(execute.mock.calls.some(([op]) => op === "training_remote")).toBe(false);
    click("Cancel remote job");
    await waitFor(() => expect(execute).toHaveBeenCalledWith("training_remote",{
      run_id:runId,job_id:"234.pbs",request_sha256:hash(9),action:"cancel",
    },undefined));
  });

  it("keeps a compared model without opening a field or recording an inspection", async () => {
    const library = lib();
    const {execute} = setup("Compare",library,{
      compare:req => ({...comparison,request:req}),
      adopt:req => {
        const saved = {...model,card:{...model.card,name: String(req.name),config}};
        library.models.push(saved);
        return {model:saved};
      },
    });
    await shown("Run comparison");
    change("Compare against", "dark");
    click("Run comparison");
    await shown("Keep model in study");
    const name = "Compact — Cells in wells";
    expect(screen.getByLabelText("Private model name")).toHaveValue(name);
    expect(screen.queryByLabelText(/I inspected the masks/)).toBeNull();
    expect(execute.mock.calls.map(c => c[0])).not.toContain("training_adopt");
    click("Keep model in study");
    await shown("Segment & measure");
    expect(execute.mock.calls.map(c => c[0])).not.toContain("training_view");
    expect(execute).toHaveBeenCalledWith("training_adopt",{
      review_id:k(7), review_sha256:hash(7), name, adopt:true,
    },undefined);
  });

  it("checks the selected decoder, exact field and candidate when saving after inspection", async () => {
    const library = lib();
    const calibration = {groups:1,reference:"teacher",field_ids:[k(2),k(3)],objective:"Training objective",
      trials:[
        {...trial, f1_50:0.65,f1_75:0.5,mean_absolute_count_error:10,mean_count_delta:-2,defined_fields:1},
        {...trial, foreground_threshold:0.65,f1_50:0.6,f1_75:0.4,mean_absolute_count_error:9,mean_count_delta:5,defined_fields:2},
      ]};
    let recorded = false;
    const {execute} = setup("Compare",library,{
      calibration:() => ({calibration:recorded ? calibration : null}),
      calibrate:() => { recorded = true; return {calibration}; },
      compare:req => ({...comparison,request:req, fields:[{...comparison.fields[0],
        baseline:{...score,prediction_count:4,f1_50:1,f1_75:0.75}}]}),
      view:() => ({id:k(2),image:png,reference:png,candidate:png,baseline:png,inspection_sha256:hash(9)}),
      adopt:() => { library.models.push(model); return {model}; },
    });
    await shown("Suggest settings");
    click("Suggest settings");
    await shown("Use these settings");
    const suggestions = within(screen.getByRole("table", { name: "Training suggestions" }));
    expect(suggestions.getByText("-2.0")).toBeVisible();
    expect(suggestions.getByText("1/2")).toBeVisible();
    const [first, second] = suggestions.getAllByRole("radio");
    expect(first).toBeChecked();
    fireEvent.click(second);
    expect(second).toBeChecked();
    expect(screen.getByLabelText("Cutoff")).toHaveValue(0.5);
    fireEvent.click(first);
    click("Use these settings");
    expect(button("Use these settings")).toBeDisabled();
    expect(screen.getByLabelText("Cutoff")).toHaveValue(0.75);
    expect(screen.getByLabelText("Compare against")).toHaveValue("");
    expect(button("Run comparison")).toBeDisabled();
    change("Compare against", "dark");
    click("Run comparison");
    await shown(/Untreated B01/);
    expect(execute).toHaveBeenCalledWith("training_compare",{scope:"validation",baseline:"dark",run_id:runId,
      weights_sha256:weights,decoder:trial},expect.objectContaining({request_key:expect.stringMatching(/^training-compare:/)}));
    expect(button("Keep model in study")).toBeEnabled();
    click(/Untreated B01/);
    await screen.findByRole("table",{name:"Selected field agreement"});
    expect(screen.getByRole("heading", {name: /Compact compared with/}).parentElement).toHaveFocus();
    expect(screen.getByRole("heading", {name: "Validation (Machine labels)"})).toBeVisible();
    for (const name of ["Reference set", "Acquisition group", "Order fields"])
      expect(screen.queryByRole("combobox", {name})).toBeNull();
    expect(execute).toHaveBeenCalledWith("training_view",{review_id:k(7),review_sha256:hash(7),field_id:k(2),include_detail:true},undefined);
    const table = within(screen.getByRole("table", { name: "Selected field agreement" }));
    expect(table.getByRole("row", { name: /Candidate 5 0.889 0.444/ })).toBeVisible();
    expect(table.getByRole("row", { name: /Otsu .* 4 1.000 0.750/ })).toBeVisible();
    click("Show training suggestions");
    expect(screen.queryByRole("table", { name: "Selected field agreement" })).toBeNull();
    expect(screen.getByRole("table", { name: "Training suggestions" })).toBeVisible();
    click("Show saved comparison");
    expect(screen.getByRole("table", { name: "Selected field agreement" })).toBeVisible();
    change("Private model name"," ");
    expect(button("Keep model in study")).toBeDisabled();
    change("Private model name","Field model");
    expect(button("Keep model in study")).toBeEnabled();
    click("Keep model in study");
    await shown("Preview cells");
    expect(execute).toHaveBeenCalledWith("training_adopt",{review_id:k(7),review_sha256:hash(7),field_id:k(2),
      name:"Field model",inspection_sha256:hash(9),adopt:true},undefined);
    expect(screen.getByText(/Export was withheld/)).toBeVisible();
  });

  it("keeps meaningful group, reference and ordering choices and resets the group with the reference", async () => {
    setup("Compare", lib(), {
      compare:req => ({...comparison,request:req,fields:[comparison.fields[0],
        {...comparison.fields[0],id:k(8),group:"Plate B"},
        {...comparison.fields[0],id:k(9),group:"Plate C",split:"train",reference:"reviewed"}]}),
    });
    await shown("Run comparison");
    change("Fields", "development");
    change("Compare against", "bright");
    click("Run comparison");
    await screen.findByRole("combobox",{name:"Order fields"});
    fireEvent.change(screen.getByRole("combobox", {name:"Acquisition group"}), {target:{value:"Plate B"}});
    expect(screen.queryByRole("combobox",{name:"Order fields"})).toBeNull();
    expect(screen.getByText("Plate B",{selector:"small"})).toBeVisible();
    change("Reference set", "trainreviewed");
    expect(screen.queryByRole("combobox",{name:"Acquisition group"})).toBeNull();
    expect(screen.getByText("Plate C",{selector:"small"})).toBeVisible();
    expect(screen.getByText("These images contributed to fitting the model.")).toBeVisible();
  });

  it("keeps a failed library read recoverable while changing pages", async () => {
    const library = vi.fn().mockRejectedValueOnce(new Error("Library unavailable")).mockResolvedValue(lib());
    setup("Examples",lib(),{library});
    await screen.findByRole("alert");
    click("Runs");
    expect(screen.queryByRole("button",{name:"Dismiss message"})).toBeNull();
    expect(screen.queryByText("Reading saved models…")).toBeNull();
    click("Retry");
    await screen.findByText("Local disk budget");
    expect(library).toHaveBeenCalledTimes(2);
  });

  it("shows indeterminate progress until the matching worker job can be stopped", async () => {
    let finish!: (data: unknown) => void;
    const comparing = new Promise(resolve => { finish = resolve; });
    const {props,execute,rerender} = setup("Compare", lib(), {compare:() => comparing});
    await shown("Run comparison");
    change("Compare against", "dark");
    click("Run comparison");
    await waitFor(() => expect(execute.mock.calls.some(([name]) => name === "training_compare")).toBe(true));
    const key = execute.mock.calls.find(([name]) => name === "training_compare")![2]!.request_key;
    const progress = () => screen.getByRole("progressbar", {name:"Task progress"});
    expect(progress()).not.toHaveAttribute("value");
    expect(screen.queryByRole("button", {name:"Stop task"})).toBeNull();
    const job = {id:k(701),request_key:key,state:"running",progress:0.25};
    rerender(<TrainingWorkspace {...props} snapshot={{...props.snapshot,jobs:[
      {...job,id:k(702),owner:"agent"}, {...job,id:k(703),request_key:"other"}, job,
    ]} as ResearchSnapshot} />);
    expect(progress()).toHaveAttribute("value","0.25");
    vi.mocked(props.api.cancelJob).mockResolvedValue(undefined);
    click("Stop task");
    expect(props.api.cancelJob).toHaveBeenCalledWith(job.id);
    expect(button("Stop task")).toBeDisabled();
    await act(async () => { finish(comparison); });
    expect(screen.queryByRole("progressbar",{name:"Task progress"})).toBeNull();
  });

  it("refuses a comparison from a different run", async () => {
    setup("Compare",lib(),{compare:() => ({...comparison,run_id:k(30)})});
    await shown("Run comparison");
    change("Compare against", "dark");
    click("Run comparison");
    expect(await screen.findByRole("alert")).toHaveTextContent(/does not match/);
    expect(screen.queryByRole("button",{name:/Untreated B01/})).toBeNull();
  });

  it("segments and measures in one action without a preview or review", async () => {
    const {execute,props} = setup("My models",lib({models:[model]}),{
      save:() => ({result:result(15)}),
    });
    await shown("Segment & measure");
    fireEvent.click(screen.getByLabelText("2 DNA"));
    click("Segment & measure");
    await waitFor(() => expect(props.onResult).toHaveBeenCalledWith(result(15)));
    expect(execute.mock.calls.map(c => c[0])).not.toContain("training_predict");
    expect(execute).toHaveBeenCalledWith("training_save",{
      source_id:source.id, source_sha256:source.sha256, selection, working_bytes:2**31, measurement_channels:[0,1],
      weights_sha256:weights,model_id:model.id,measure_now:true,
    },expect.objectContaining({request_key:expect.stringMatching(/^training-save:/)}));
    expect(await shown("Saved in study")).toBeDisabled();
  });

  it("discards a prediction when measurements change and saves only the exact second preview", async () => {
    let index = 10;
    const {execute,props} = setup("My models",lib({models:[model]}),{
      predict:() => ({image:png,overlay:png,objects:8,basis:"raw-selected-channel-values-on-result-grid",
        estimated_bytes:2**20,labels_sha256:hash(45),preview_sha256:hash(++index)}),
      save:() => ({result:result(15)}),
    });
    await shown("Preview cells");
    click("Preview cells");
    await shown("Save masks and measurements");
    fireEvent.click(screen.getByLabelText("2 DNA"));
    expect(screen.queryByRole("button",{name:"Save masks and measurements"})).toBeNull();
    click("Preview cells");
    await shown("Save masks and measurements");
    click("Save masks and measurements");
    await waitFor(() => expect(props.onResult).toHaveBeenCalledWith(result(15)));
    expect(execute).toHaveBeenCalledWith("training_save",{
      source_id:source.id, source_sha256:source.sha256, selection, working_bytes:2**31, measurement_channels:[0,1],
      weights_sha256:weights,model_id:model.id,preview_sha256:hash(12),
    },expect.objectContaining({request_key:expect.stringMatching(/^training-save:/)}));
  });

  it("keeps RGB intensity distinct and drops a stale preview after a plane change", async () => {
    const {execute,props,rerender} = setup("My models",lib({models:[model]}), {
      predict:() => ({image:png,overlay:png,objects:8,basis:"derived-rgb-intensity",
        estimated_bytes:2**20,labels_sha256:hash(45),preview_sha256:hash(111)}),
    },[],snapshot,true);
    await shown("Preview cells");
    click("Preview cells");
    await shown("Save masks and measurements");
    expect(execute).toHaveBeenCalledWith("training_predict",expect.objectContaining({measurement_channels:[]}),undefined);
    rerender(<TrainingWorkspace {...props} selection={{ ...selection,z:0 }} />);
    expect(screen.queryByRole("button",{name:"Save masks and measurements"})).toBeNull();
    rerender(<TrainingWorkspace {...props} selection={{ ...selection,level:1 }} />);
    expect(screen.queryByRole("button",{name:"Preview cells"})).toBeNull();
  });

  it("passes only an inspected grant and narrowed permission basis to the native importer", async () => {
    const token = "native-grant";
    const imported = {...model,origin:"import" as const,package_sha256:hash(8)};
    const library = lib();
    const {execute} = setup("My models",library,{
      package_choose:() => ({bytes:1728,token,card:model.card,sha256:hash(8)}),
      package_import:() => { library.models.push(imported); return {model:imported}; },
    });
    await shown("Import .locicells…");
    click("Import .locicells…");
    await shown("Verify and import");
    expect(screen.getByLabelText(/Allow export/)).toBeDisabled();
    expect(screen.getByLabelText(/Allow training on/)).toBeDisabled();
    expect(button("Verify and import")).toBeDisabled();
    change("Permission basis","Lab permit");
    fireEvent.click(screen.getByLabelText(/I trust/));
    click("Verify and import");
    await shown("Preview cells");
    expect(execute).toHaveBeenCalledWith("training_package_import",{token,sha256:hash(8),confirm:true,rights},undefined);
  });

  it("locks one held-out selection only after explicit final approval", async () => {
    const {execute} = setup("My models",lib({models:[model]}),{
      holdout:() => ({state:"ready",choice_sha256:hash(40),fields:1,groups:1,baseline:"dark"}),
      evaluate:() => ({}),
    });
    fireEvent.click(await screen.findByText(/Held-out test/));
    expect(screen.queryByLabelText(/finished selecting/)).toBeNull();
    expect(screen.getByText(/locks the model and settings/)).toBeVisible();
    expect(button("Freeze choice and evaluate")).toBeEnabled();
    expect(execute.mock.calls.map(c => c[0])).not.toContain("training_evaluate");
    click("Freeze choice and evaluate");
    await waitFor(() => expect(execute).toHaveBeenCalledWith("training_evaluate",{
      model_id:model.id,weights_sha256:weights,choice_sha256:hash(40),freeze:true,
    },expect.objectContaining({request_key:expect.stringMatching(/^training-evaluate:/)})));
  });
});

describe("Session-bound training suggestions", () => {
  const client = { session_id:k(900), policy_sha256:hash(900), client_id:"Codex" };
  const candidate = { ...config, epochs:6, augment:false };
  const proposal = { authorization_sha256:hash(9), config:candidate, estimate:{...plan.estimate,max_steps:6},
    created_at:ds.created_at };
  const offer = { session_id:client.session_id, expires_at:new Date(Date.now()+1_800_000).toISOString(), digest:hash(8),
    authorization_sha256:plan.authorization_sha256, active:true, proposal };
  const current = {clients:[client],offer};
  const copyLabel = "Copy settings and stop sharing";
  async function open() {
    await shown("Review plan"); click("Review plan");
    await shown("Start training");
    fireEvent.click(screen.getByText("Ask a connected assistant"));
    click("Find sessions");
  }
  it("shares only the checked plan and copies a reverified suggestion without carrying over approval", async () => {
    let calls = 0;
    const share = vi.fn(() => ({clients:[client],offer:{...offer,proposal:null}}));
    const unshare = vi.fn(() => ({active:false}));
    const {execute} = setup("Train",lib(),{
      advisors:()=>calls++ ? current : {clients:[client],offer:null}, share, unshare,
      plan:data => ({...plan,spec:data,authorization_sha256:(data.config as Config).epochs === 6 ? hash(9) : hash(4)}),
    });
    await shown("Review plan");
    expect(execute.mock.calls.map(c => c[0])).not.toContain("training_advisors");
    await open();
    await shown("Share plan summary");
    expect(button("Share plan summary")).toBeDisabled();
    change("Assistant session",client.session_id);
    click("Share plan summary");
    await shown("Check suggestion");
    expect(share).toHaveBeenCalledExactlyOnceWith({session_id:client.session_id,policy_sha256:client.policy_sha256,
      spec,authorization_sha256:hash(4),confirm:true});
    expect(execute.mock.calls.map(c => c[0])).not.toContain("training_start");
    click("Check suggestion");
    await shown(copyLabel);
    expect(screen.getByText("10 → 6")).toBeVisible();
    expect(screen.getByText("On → Off")).toBeVisible();
    click(copyLabel);
    await shown("Review plan");
    expect(unshare).toHaveBeenCalledExactlyOnceWith({offer_sha256:offer.digest});
    expect(screen.getByLabelText("Maximum epochs")).toHaveValue(6);
    click("Review plan");
    expect(await shown("Start training")).toBeEnabled();
    expect(execute.mock.calls.map(c => c[0])).not.toContain("training_start");
  });

  it.each(["replaced","paused","drift"] as const)("refuses a %s proposal on final read",async change => {
    let seen = false;
    const unshare = vi.fn();
    setup("Train",lib(),{
      advisors:()=>{
        if (!seen) { seen = true; return current; }
        return { clients:[client], offer:{ ...offer, active:change !== "paused",
          digest:change === "replaced" ? hash(85) : offer.digest } };
      },
      plan:data => ({...plan,spec:data,authorization_sha256:hash(4)}),unshare,
    });
    await open();
    await shown(copyLabel); click(copyLabel);
    expect(await screen.findByRole("alert")).toHaveTextContent("invitation or plan changed");
    expect(unshare).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Maximum epochs")).toHaveValue(10);
  });
  it("can revoke a stale offer when the form has no matching plan",async () => {
    const unshare = vi.fn(() => ({active:false}));
    setup("Train",lib(),{advisors:()=>({clients:[],offer:{...offer,stale:true}}),unshare});
    await shown("Review plan");
    fireEvent.click(screen.getByText("Ask a connected assistant"));
    click("Find sessions"); await shown("Stop sharing");
    expect(screen.queryByRole("button",{name:copyLabel})).not.toBeInTheDocument();
    click("Stop sharing");
    await screen.findByText("Invitation withdrawn.");
    expect(unshare).toHaveBeenCalledExactlyOnceWith({offer_sha256:offer.digest});
  });
});

describe("Registered native cell inspection", () => {
  const details = { token:k(55), width:900, height:800, side:512 };
  const predict = () => ({image:png,overlay:png,objects:4,basis:"raw-selected-channel-values-on-result-grid",
    estimated_bytes:2**20,labels_sha256:hash(45),preview_sha256:hash(49),detail:details });
  const tile = { token:k(55),width:512,height:512,x:194,y:144,layers:[png,png] };
  it("shows a static overview when the entire field fits in native detail", async () => {
    const full = { ...details, width: 512, height: 384 };
    setup("My models", lib({ models: [model] }), {
      predict: () => ({ ...predict(), detail: full }),
      detail: () => ({ ...tile, x: 0, y: 0, height: 384 }),
      release: () => ({ released: true }),
    });
    await shown("Preview cells"); click("Preview cells");
    await shown("Inspect native detail"); click("Inspect native detail");
    expect(await screen.findByAltText("Prediction at native resolution")).toBeVisible();
    expect(screen.getByAltText("Source image overview")).toBeVisible();
    expect(screen.getByText(/whole field fits at native resolution/)).toBeVisible();
    expect(screen.queryByRole("button", { name: "Position inspection area" })).toBeNull();
    expect(screen.queryByText(/use arrow keys/i)).toBeNull();
  });
  it("checks explicit whole-plane selection and invalidates the old save",async () => {
    const {execute} = setup("My models",lib({models:[model]}),{predict,release:() => ({released:true})});
    await shown("Preview cells"); click("Preview cells");
    await shown("Save masks and measurements");
    click("Whole plane");
    expect(screen.queryByRole("button",{name:"Save masks and measurements"})).toBeNull();
    click("Preview cells");
    await shown("Inspect native detail");
    expect(execute).toHaveBeenCalledWith("training_predict",expect.objectContaining({
      selection:{...selection,x:0,y:0,width:128,height:96},include_detail:true,
    }),undefined);
  });
  it("links the same crop across layers and discards out-of-order crops on keyboard pan",async () => {
    let delayed!: (v:typeof tile) => void;
    const first = new Promise<typeof tile>(resolve => { delayed = resolve; });
    const detail = vi.fn((data:Record<string,unknown>) => data.x === 450 ? first :
      { ...tile,x:388,layers:[png,png.replace("AAAA","BBBB")] });
    const release = vi.fn(() => ({released:true}));
    setup("My models",lib({models:[model]}),{predict,detail,release});
    await shown("Preview cells"); click("Preview cells");
    await shown("Inspect native detail"); click("Inspect native detail");
    await waitFor(() => expect(detail).toHaveBeenCalledWith({token:k(55),x:450,y:400}));
    fireEvent.keyDown(button("Position inspection area"),{key:"ArrowRight"});
    const prediction = await screen.findByAltText("Prediction at native resolution");
    expect(detail).toHaveBeenLastCalledWith({token:k(55),x:644,y:400});
    expect(prediction.getAttribute("src")).toContain("BBBB");
    await act(async () => { delayed(tile); await first; });
    expect(prediction.getAttribute("src")).toContain("BBBB");
    fireEvent.click(screen.getByLabelText("Compare with a second layer"));
    const slider = screen.getByRole("slider",{name:"Layer divider"});
    fireEvent.change(slider,{target:{value:"37"}});
    expect(screen.getByAltText("Image at native resolution")).toHaveStyle({clipPath:"inset(0 0 0 37%)"});
    expect(detail).toHaveBeenCalledTimes(2);
    fireEvent.keyDown(button("Position inspection area"),{key:"1"});
    expect(slider).toHaveAttribute("aria-valuetext","Image 37 percent, Prediction 63 percent");
    click("Done"); click("Whole plane");
    await waitFor(() => expect(release).toHaveBeenCalledExactlyOnceWith({token:k(55)}));
  });
  it("does not display another region under the current coordinates",async () => {
    setup("My models",lib({models:[model]}),{predict,detail:()=>({...tile,y:0}),release:()=>({released:true})});
    await shown("Preview cells"); click("Preview cells");
    await shown("Inspect native detail"); click("Inspect native detail");
    expect(await screen.findByRole("alert")).toHaveTextContent("different region");
    expect(screen.queryByAltText(/at native resolution/)).toBeNull();
  });
});
