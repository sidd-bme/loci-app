import type { WorkbenchTab } from "./workbench-discovery";

// IDs are shared with guide.html fragments. Keep installation and release-specific
// advice on the site. The bundled text describes the tools in this installation.
export interface GuideTask {
  id: string;
  title: string;
  keywords: string;
  start: string;
  result: string;
  problem: string;
  recovery: string;
  details: string[];
  tool?: WorkbenchTab;
}

interface SiteTask {
  id: string;
  title: string;
  websiteOnly: true;
}

export interface TaskChapter {
  id: "start" | "view" | "analyze" | "share";
  title: string;
  tasks: (GuideTask | SiteTask)[];
}

export const taskIndex: { schema: "loci.user-guide-tasks/v1"; chapters: TaskChapter[] } = {
  schema: "loci.user-guide-tasks/v1",
  chapters: [
    {
      id: "start",
      title: "Start a study",
      tasks: [
        { id: "install", title: "Install on Mac or Windows", websiteOnly: true },
        { id: "windows-notes", title: "Windows x64 notes", websiteOnly: true },
        {
          id: "first-study",
          title: "First measurement",
          keywords: "tutorial practice offline synthetic example rectangles count objects",
          start: "Choose **Try a synthetic example** on the opening screen. In **Analyze → Segment & measure**, choose **Whole image → Classical methods → Components**. Set **Threshold** to 50, select **Above threshold** and set **Minimum object area** to 1. Choose **Run recipe**.",
          result: "The overlay outlines three rectangles. In label order, their pixel counts are 320, 768 and 512. Their mean intensities are 100, 150 and 200.",
          problem: "If the counts differ",
          recovery: "Check that the region covers all 256 × 256 pixels. Turn off border exclusion, remove preprocessing and run the recipe again.",
          details: ["walkthrough-steps"],
        },
        {
          id: "open-images",
          title: "Open images & stores",
          keywords: "import files folders TIFF OME-Zarr DICOM CZI ND2 LIF Bio-Formats",
          start: "Choose **Open images** for files or **Open folder** for a collection. For a local OME-Zarr directory, choose **More sources → OME-Zarr store** on the opening screen.",
          result: "Select the source in **Images**. Check its series, channels, Z planes and time points in **View → Image & channels**.",
          problem: "If a file will not open",
          recovery: "Check the reported format or size limit. For a supported standalone CZI, ND2 or LIF file, use **Convert vendor images** on the opening screen. This route needs Java and Bio-Formats.",
          details: ["open-images-folders-and-stores", "convert-vendor-files-bio-formats", "choose-an-input-route"],
        },
        {
          id: "save-study",
          title: "Save & relink a study",
          keywords: "move recover reopen missing files reconnect recent work autosave",
          start: "Choose **File → Save as study…** and select a location for the `.loci-study` folder. Keep the original image files accessible when moving the folder.",
          result: "The header reads **Records saved locally**. Reopen the study from **Recent work** to find its annotations, results and reviews.",
          problem: "If an image is unavailable",
          recovery: "Choose **Relink exact source** and select the original acquisition. A different file with the same name will fail the identity check. Restore the original before continuing.",
          details: ["save-studies-and-recover-sessions", "inspect-study-storage"],
        },
        {
          id: "workspace",
          title: "Workspace & shortcuts",
          keywords: "search find tools keyboard command ctrl K inspector panel windows",
          start: "Select the image and press **⌘K** on Mac or **Ctrl+K** on Windows. Type a tool name, select a match with the arrow keys and press **Enter**.",
          result: "The selected tool opens in the inspector. Use **Focus panel** to expand it or **Show image** to return to the canvas.",
          problem: "If the tool is unavailable",
          recovery: "Read its requirement in the search results. Select a compatible source or result in **Layers & results**, then search again.",
          details: ["keyboard-shortcuts-and-panel-focus", "find-a-method-or-return-to-a-result", "independent-image-windows"],
        },
      ],
    },
    {
      id: "view",
      title: "Inspect the image",
      tasks: [
        {
          id: "channels",
          title: "Channels & histograms",
          keywords: "brightness contrast black white levels gamma clipping LUT RGB colour color",
          tool: "Display",
          start: "In **View → Image & channels**, open **Histogram & levels** for a channel. Try **Auto range** or set **Low** and **High**. Use **Hold for default levels** to compare the same channels.",
          result: "Raw measurements stay fixed. **Undo Auto** restores the previous limits. The histogram names the sampled plane even during a Z projection.",
          problem: "If you only see Image tone",
          recovery: "Check **Channels / samples** in **Image info**. RGB components share a tone control. Use the original scalar acquisition for separate measurement channels.",
          details: ["use-histograms-deliberately", "scalar-channels-rgb-and-medical-windows"],
        },
        {
          id: "calibration",
          title: "Scale & physical units",
          keywords: "pixel size voxel spacing microns micrometers µm calibration scale bar DPI",
          tool: "Display",
          start: "Open **View → Image & channels → Image info**. Check the spacing and unit for each axis before measuring. For a volume, include Z spacing.",
          result: "With suitable X and Y calibration, **Export rendered image** offers **Include calibrated scale bar** for supported images.",
          problem: "If the scale bar is unavailable",
          recovery: "Check the source format and acquisition calibration. Report pixels or voxels when spacing is unknown. Changing figure DPI only sets print size.",
          details: ["export-rendered-figures", "draw-source-bound-annotations"],
        },
        {
          id: "volumes",
          title: "Optical sections & 3D",
          keywords: "Z stack slices MPR MIP projection crosshair volume depth",
          tool: "Display",
          start: "Open a scalar Z stack, choose **3D volume** above the canvas and use **Four panes**. Drag the crosshair in a slice.",
          result: "The three orthogonal views follow the same location. Use **Rendering & detail** to check the sampling level before interpreting fine boundaries.",
          problem: "If the overview looks coarse",
          recovery: "Choose **Detail at crosshair** to inspect a smaller field. If only 2D is available, check for at least two Z planes and compatible source geometry.",
          details: ["layout-rendering-modes-and-focus-detail", "inspect-a-contact-and-correct-a-3d-label"],
        },
        {
          id: "regions",
          title: "ROIs & analysis scope",
          keywords: "ROI region of interest rectangle draw crop selection annotation",
          tool: "Analyze",
          start: "Open **Analyze → Segment & measure**. In **Analysis scope**, choose **Region** and drag a rectangle across the area to analyze.",
          result: "Check the region size and position. In **Analyze → Preprocess**, confirm the recipe input and choose **Preview recipe** before running the analysis.",
          problem: "If the tool still covers the whole image",
          recovery: "Set the exact X, Y, width and height in **View → Image & channels → Analysis region**. Zoom only moves the camera. Saving a drawn annotation does not set the analysis rectangle.",
          details: ["declare-analysis-scope", "draw-source-bound-annotations"],
        },
      ],
    },
    {
      id: "analyze",
      title: "Analyze and measure",
      tasks: [
        {
          id: "segmentation",
          title: "Segmentation methods",
          keywords: "count cells nuclei segmentation threshold split touching objects Cellpose models CPU transmitted light brightfield phase contrast seeds diameter train adapt fine-tuning",
          tool: "Analyze",
          start: "In **Analyze → Segment & measure**, choose a representative region. For separate bright objects on a dark background, try **Classical methods → Components** with **Above threshold**. Set the threshold and choose **Run recipe**. For brightfield or phase contrast, choose **Transmitted light**, declare the modality and cell interior, then **Preview**. Use **Measure diameter** across a typical cell. Choose **Update preview** after changing the diameter or seeds. Check the outlines and close the preview before **Save result**.",
          result: "Select an object and compare its outline with the source at native scale. Check for missed objects and merged neighbors.",
          problem: "If touching objects merge",
          recovery: "Try **Watershed** on the same region and compare the boundaries. If you need a model, check its inputs, runtime and weights in **Model Zoo** first.",
          details: ["classical-segmentation-memory-budgets-and-remote-compute", "model-zoo", "train-and-adapt-cell-models"],
        },
        {
          id: "measure-channels",
          title: "Cross-channel intensity",
          keywords: "raw intensity reporter signal separate measurement channels fluorescence mean",
          tool: "Analyze",
          start: "In **Analyze → Segment & measure → Classical methods**, choose the **Segmentation input**. Under **Raw measurement channels**, check each channel to measure. Verify the names against the acquisition record and run the recipe.",
          result: "In **Results → Statistics & objects**, choose the measurements for X and Y. Select a point, then **Locate** to find the object on the image at the recorded Z and time.",
          problem: "If the reported channel is wrong",
          recovery: "Check **Analysis details** on that result. Changing a display colour or using **Solo** leaves the measurement unchanged. Correct the input choices and run a new result.",
          details: ["classical-segmentation-memory-budgets-and-remote-compute", "inspect-provenance-review-and-export-one-result"],
        },
        {
          id: "cell-tables",
          title: "Compare cells across fields",
          keywords: "study summary summarize sample replicates population cell table compare fields provisional export",
          tool: "Study",
          start: "Open **Results → Study & batch → Summary**. Select one measured result per image and choose **Summarize**. Select the image name to see the exact result behind a count or mean.",
          result: "Pending measurements stay provisional. **Export tables…** uses the same selection. For a saved cell table, assign samples under **Samples**, then choose one reviewed segmentation per field in **Cells**. Select an object number to see its outline.",
          problem: "If a condition mean is missing",
          recovery: "Check the sample and biological replicate assignments. Keep unknown replicates unassigned. An empty field has zero objects and no mean.",
          details: ["organize-studies-compare-intensity-and-export-batches", "explore-object-populations-and-spatial-density"],
        },
        {
          id: "spatial",
          title: "Visium CytAssist spatial",
          keywords: "10x FFPE Space Ranger gene expression UMI spot barcode matrix",
          tool: "Spatial expression",
          start: "Open the section’s `tissue_hires_image.png`. In **Analyze → Spatial expression → Import section**, enter the section, sample, library ID and Space Ranger version. Select the matching `spatial` folder and filtered feature-barcode H5 matrix.",
          result: "Search by gene symbol or feature ID and select a spot to read its original UMI count. An excluded position has no filtered measurement. A measured zero is valid.",
          problem: "If the section fails to import",
          recovery: "Check that all inputs belong to one acquisition and that the profile is Visium CytAssist FFPE Gene Expression with Space Ranger 2.",
          details: ["inspect-spatial-gene-expression"],
        },
        {
          id: "time-registration",
          title: "Tracking & registration",
          keywords: "time series trajectory frames align register resample transform",
          tool: "Temporal",
          start: "Select timed result revisions and open **Analyze → Track over time**. To align two grids, use **Analyze → Register & resample** and identify the fixed and moving images.",
          result: "Inspect candidate links on adjacent frames. For registration, check landmarks across the field and keep the derived grid and transform with both source references.",
          problem: "If objects do not line up",
          recovery: "Recheck the time points, spacing and coordinate frames. Inspect ambiguous links individually before accepting a trajectory.",
          details: ["track-over-time", "register-and-resample"],
        },
      ],
    },
    {
      id: "share",
      title: "Use your results",
      tasks: [
        {
          id: "correct-labels",
          title: "Correct a mask",
          keywords: "edit segmentation labels ROIs brush merge split undo revision review masks",
          tool: "Correction",
          start: "In **Layers & results**, select the exact segmentation and check the overlay against the source. Open **Annotate → Edit labels & ROIs** and apply a correction.",
          result: "The correction creates a new revision. Select either version in **Layers & results** to compare the outlines and measurements.",
          problem: "If the original version was reviewed",
          recovery: "The assessment stays with that version. Use the new measurements provisionally, or inspect them and choose **Mark reviewed** in **Results → Details & export**.",
          details: ["edit-segmentation-labels", "inspect-provenance-review-and-export-one-result"],
        },
        {
          id: "exports",
          title: "Export data & figures",
          keywords: "save CSV table PNG TIFF raw measurements publication figure scale bar",
          tool: "Info",
          start: "Select a measured result. In **Results → Statistics & objects**, choose **Export data** for tables or **Export figure** for the chart. For an image, use **View → Image & channels → Export rendered image**.",
          result: "For one complete table, **Export data package…** checks and saves the data. For groups or multiple results, choose **Preview data** first. Relationship figures retain the scales chosen under **Axes, gates & groups**.",
          problem: "If a result is pending",
          recovery: "Pending results can be exported as provisional data. Export preserves the recorded review status.",
          details: ["inspect-provenance-review-and-export-one-result", "export-rendered-figures"],
        },
        {
          id: "assistant",
          title: "Connect an assistant",
          keywords: "external agent MCP grant permissions revoke privacy session",
          tool: "Agent",
          start: "Open **Analyze → Connect an assistant** and choose **Customize permissions**. Check sources, operations and disclosures, including thumbnails that may reach an external provider. If authorized, choose **Grant selected access** and configure the connection in your assistant host.",
          result: "The status indicator shows a live session once the host connects. Open it to inspect activity and approval requests.",
          problem: "If setup is complete but no session appears",
          recovery: "Check that the host started the generated connection and that the grant is still valid. Preparing a bundle alone does not connect the host. Revoke unused access.",
          details: ["work-with-external-agents", "follow-work-and-edit-a-plan"],
        },
      ],
    },
  ],
};
