# Using Loci

This guide covers [Windows build 116](INSTALLATION.md#windows-x64-beta-5-unsigned), the [Mac Preview (build 99)](INSTALLATION.md#mac-preview-build-99) and current source. The recommended Mac beta and the earlier Windows alpha (build 96) predate the expanded Model Zoo. Check the [release record](RELEASE_STATUS.md) for your build.

**Windows build 116 and current source** include update checks, detached histograms and levels, 3D contact tables, box corrections, paged result lists, 3D sampling estimates and saved-file comparison. These features postdate the Mac downloads.

Loci is a local-first workbench for inspecting scientific images and creating traceable derived results. Original image files stay untouched on disk; display settings, annotations, analysis results, reviews, and exports are stored as separate derived records. Loci does not identify stains or fluorophores from visual appearance, diagnose a sample, or establish biological or clinical validity.

> **Core boundaries:** Panning or zooming never crops an analysis. Adjusting display ranges, colour maps, or projections never alters raw pixels or completed measurements. Every derived result stays bound to its exact source fingerprint, geometry, settings, and review state.

### Three independent layers in Loci

| Layer | What it controls | Changes source pixels or saved results? |
| --- | --- | --- |
| **Camera** | Area and magnification currently on screen | No |
| **Display** | How source values map to colour on screen (Low/High, Gamma, Window/Level, LUTs, Z projections, sampling) | No |
| **Analysis scope & results** | Declared region, native channel/Z/T indices, method settings, labels, measurements, and reviews | Creates new immutable derived records; originals stay read-only |

### Where to go for common tasks

- **New to Loci?** Run the offline synthetic walkthrough in [First study with synthetic shapes](#first-study-with-synthetic-shapes), or orient yourself in [Read the workspace](#read-the-workspace).
- **Opening or converting images?** [Choose an input route](#choose-an-input-route) before importing. [Save and recover a study](#save-studies-and-recover-sessions) when you want to keep the derived work.
- **Inspecting 2D channels, histograms, or 3D volumes?** See [View images and set display](#view-images-and-set-display), [Use histograms deliberately](#use-histograms-deliberately), and [Inspect scalar volumes and MPR](#inspect-scalar-volumes-and-mpr).
- **Drawing ROIs, running segmentation, or quantifying assays?** See [Annotate and define analysis scope](#annotate-and-define-analysis-scope) and [Run practical analysis workflows](#run-practical-analysis-workflows).
- **Reviewing, batching, or exporting data and figures?** See [Review, batch, and export results](#review-batch-and-export-results) and [Export rendered figures](#export-rendered-figures).
- **Automating with workflows, assistants, or the CLI?** See [Compose and reuse workflows](#compose-and-reuse-workflows), [Work with external agents](#work-with-external-agents), and [Terminal workflows](#terminal-workflows).

This manual is bundled offline inside Loci. Open it anytime with `F1`, **Help → User guide**, or **Settings → User guide → Open user guide**. Use the search bar (`/` or `⌘F` / `Ctrl+F`) to find tools, shortcuts, or concepts; Back/Forward, Contents, and Previous/Next keep your place.

Use the [capability matrix](CAPABILITY_MATRIX.md#which-application-can-i-get) to check which workflows were verified on the downloadable beta and which were tested on later development builds.

## Contents

**Start here**

- [Start, save, and return](#start-save-and-return)
- [Choose an input route](#choose-an-input-route)
- [First study with synthetic shapes](#first-study-with-synthetic-shapes)
- [Read the workspace](#read-the-workspace)

**View & display**

- [View images and set display](#view-images-and-set-display)
- [Use histograms deliberately](#use-histograms-deliberately)
- [Inspect scalar volumes and MPR](#inspect-scalar-volumes-and-mpr)

**Annotate & analyze**

- [Annotate and define analysis scope](#annotate-and-define-analysis-scope)
- [Run practical analysis workflows](#run-practical-analysis-workflows)
- [Inspect spatial gene expression](#inspect-spatial-gene-expression)
- [Medical, temporal, and registration work](#medical-temporal-and-registration-work)

**Review & export**

- [Review, batch, and export results](#review-batch-and-export-results)
- [Export rendered figures](#export-rendered-figures)

**Settings & automation**

- [Settings, recovery, and help](#settings-recovery-and-help)
- [Check for updates](#check-for-updates)
- [Work with external agents](#work-with-external-agents)
- [Compose and reuse workflows](#compose-and-reuse-workflows)
- [Terminal workflows](#terminal-workflows)

## Start, save, and return

### Choose your setup

Modular setup is available in development builds that include it. Existing installations open normally. To change an installation later, open **Settings → Capabilities → Manage setup**.

1. In a fresh profile, choose **Guide me** to start from one or more research areas, **Choose features myself** for a manual selection or **Skip and install core** for the bundled workbench. The Mac setup app opens the same wizard after copying and verifying Loci. Full builds already include the local worker and can skip setup too.
2. Under **Features and models**, check the shortcuts you want near the top of command search. Recent tools come first. Other tools stay searchable. Readers, annotations, basic measurements and classical segmentation stay in core. Changing a shortcut changes no files or analysis settings.
3. Choose a compute preference. **Remote only** suggests remote tools and removes pending local installations. It preserves installed workers. Choose a server later in **Settings → Compute**. The first-launch wizard never contacts a server, sends a study or grants agent access.
4. For local Cellpose, select **Local Torch**. Choose **Install from file** if you have a matching offline pack. Network installation is shown only with a configured distribution. Select the original or v2 checkpoint separately, or both. Loci checks existing files before downloading an exact checkpoint. Other workflows have their own requirements in the Model Zoo. You can also [bring your own supported ONNX package](MODEL_PACKAGE_FORMAT.md#private-model-library).
5. Review the device, required space, source and licences. **Apply** starts the selected operations. For offline setup, choose the matching `.locipack` when prompted. Quit and reopen Loci to switch workers. Confirm the active worker in **Capabilities**. A model still needs its own compatible weights and scientific review.

**Recovery.** Cancel stops pending work. Completed imports and verified items remain. If a worker fails verification, Loci keeps the bundled worker available. Try **Recheck and repair from cache** or select a fresh matching pack. **Clear cached pack** recovers the archive space. To remove an optional worker, unpin it, disable it, reopen Loci, then select **Remove worker**. Review and apply each change. Installed weights, private models, studies and results stay in place. Unknown files and prior worker directories are preserved for manual review. Core stays on disk when Local Torch is active, so a computer using both needs more space than a full-only build.

### Choose an input route

- **Open images** for supported PNG/JPEG, TIFF/OME-TIFF/BigTIFF, modern HDF5 IMS, Aperio SVS, Hamamatsu NDPI and scalar NIfTI/NRRD. Use **Open OME-Zarr store** for a local OME-NGFF 0.4 / Zarr v2 store, or **Open DICOM series** for a supported conventional CT or MR series. Check the [reader matrix](CAPABILITY_MATRIX.md#source-and-pixel-contracts) for series, codecs, dimensionality and platform evidence.
- **Convert image format → Vendor file** for a standalone scalar CZI, ND2 or LIF with a supported Bio-Formats and Java setup. For linked VSI/ETS or a format variant outside the listed routes, use a reader that can open the complete acquisition and export OME-TIFF. Keep any original companion files with the acquisition. [Vendor conversion steps](#convert-vendor-files-bio-formats)
- **Convert image format → Study image** when another tool needs a copy of a linked scalar series as OME-TIFF or OME-Zarr. For labels and measurements, use **Results → Review & export**. For display colours, projections and scale bars, use **View → Image & channels → Export rendered image**. [Study image conversion](#convert-study-images-to-ome-tiff-or-ome-zarr) · [Reviewed results](#review-batch-and-export-results) · [Rendered figures](#export-rendered-figures)

After opening, check the intended series, T/C/Z selection and declared pixel or
voxel spacing in **Images** and **Image & channels** before defining an
analysis region. When sample spacing is unavailable, report results in pixel
or voxel units. If opening fails, check the reported variant, metadata or
decode limit. A multiscale overview can help you locate a smaller analysis
region in a supported large image. For a route that budgets the complete
decode, a smaller region does not lower that initial requirement.

### Open images, folders, and stores

1. Choose **Open images** (`⌘O` / `Ctrl+O`) or drag local items onto the opening window.
   - A **single dropped item** can be a supported image, an ordinary image folder, an OME-Zarr store, a `.loci-study` directory, or a legacy `.loci-project` file.
   - A **multi-item drop** accepts supported image files only.
   - Loci validates the entire selection before modifying the study, so an invalid or unsafe item never leaves a partial import.
2. For nested directories, use **Open folder** (`⌘⇧O` / `Ctrl+Shift+O`) from the opening screen, header **File** menu, or native **File** menu. Existing published `_loci` bundles are excluded automatically.
3. For specialized formats, expand **More sources** on the opening screen or open the header **File** menu:
   - **DICOM series** (**File → Open DICOM series**): choose one conventional CT or MR series explicitly. DICOM files inside an ordinary folder are not assembled silently across acquisitions.
   - **OME-Zarr store** (**File → Open OME-Zarr store**): open a local OME-NGFF 0.4 Zarr v2 directory store.
   - **Loci project** (**File → Open .loci-project**): import a legacy `.loci-project` file.

Use **Convert vendor images** on the opening screen to choose a new study for a vendor file. Cancelling the study picker returns you to the opening screen. With more than five recent studies, search by any words in the title. Press Escape in the search field to clear the filter.

Choose **New empty study** beside **Open study** to start with a blank workspace.
Select a new location in the save dialog. Cancelling returns to the opening screen.

After a successful image import, the next image picker opens in the same directory, including after restarting Loci or switching studies. **Open folder** remembers the folder you chose. Opening an OME-Zarr store remembers its parent, where you can select a sibling store. Cancelling preserves the last successful location.

### Save studies and recover sessions

Opening a valid source creates a managed local session that autosaves derived work as you go. The header reads **Records autosaved** in a managed session and **Records saved locally** in a named study. To recover an unfinished annotation after closing Loci, choose **Keep draft locally**.

- **Save a named study:** Choose **Save study…** in the header, **File → Save as study…** in the header menu, or native **File → Save study…** (`⌘S` / `Ctrl+S`). Loci writes a `.loci-study` snapshot without copying or altering original source files.
- **Keep originals accessible:** Reopening a study can require the original source files to remain reachable.
- **Reopen recent work:** Use **Recent work** on the opening screen or **File → Recent work** to return to saved studies and recoverable managed sessions. Its **Updated** timestamp reflects Loci session activity (open, save, or reopen), not image acquisition time.
- **Relink a moved source:** If a study or source file has moved, follow the recovery prompt or choose **Relink exact source** in the unavailable-source banner. Relinking checks the original source identity and rejects a different file at a familiar path.
- **Discard a managed session:** Discarding affects only Loci's derived session state and offers immediate **Undo**; it never deletes source images.

### Convert study images to OME-TIFF or OME-Zarr

Use the native format converter when you need a portable, pixel-verified copy of a supported study image in standard OME-TIFF or OME-Zarr format.

1. Open **View → Import & conversion → Convert image format → Study image**.
2. Select the source series in the image list. The converter reads finite scalar pixels from supported sources such as TIFF/OME-TIFF, Imaris IMS, and OME-NGFF 0.4/Zarr v2. All channels must share one numeric type.
3. Choose **OME-TIFF** or **OME-Zarr** under **Output format**. OME-TIFF supports 8-, 16-, and 32-bit integers and 32- or 64-bit floats. Choose OME-Zarr for other supported scalar types, including 64-bit integers.
4. Check **Channels and calibration** and **What the copy includes**. The plan uses the registered grid to show uncompressed size, estimated space needed for writing, tile or chunk count, and whether TIFF needs BigTIFF. Compressed size depends on the pixels. OME-Zarr stores each chunk in a separate file. Loci budgets in 4 KiB units and checks for larger allocation units on the selected drive. It rechecks the source and free space at export.
5. Leave **Lossless compression** on **Automatic**, choose **Fast** for level 1 or **Compact** for level 9. TIFF uses Deflate and Zarr uses zlib. All three preserve the same samples.
6. Select **Convert image…** and choose a new folder in the **Save converted image** dialog. Check **Conversion verified** and expand **Verification details**. Converting the same series again in this panel compares the two pixel hashes. File and store hashes can differ even for identical samples.

Conversion exports the full-resolution native T, C, and Z planes with no resampling. Loci creates a new folder containing:

- `image.ome.tif` (for OME-TIFF) or `image.ome.zarr` (OME-NGFF 0.4), and
- `conversion.json`, recording original and output fingerprints, array shape, dtype, and recognized coordinates, timing, and plane positions.

Loci reopens the output and checks every pixel before publishing both files together. Choose a new destination on a fixed local NTFS drive on Windows x64 or a local filesystem such as APFS on Mac. Loci needs to publish the completed folder in one step without overwriting existing files. Keep the original for vendor headers, other pyramid levels, and future analysis. Display edits and study results stay in the study.

RGB and indexed-colour images, whole slides, and medical series have separate export workflows. To export segmentation labels from a result, use **Results → Review & export**. The [capability matrix](CAPABILITY_MATRIX.md) lists the supported operations for each source type.

### Convert vendor files (Bio-Formats)

For standalone proprietary vendor microscopy files (`.czi`, `.lif`, or `.nd2`), Loci provides an optional local conversion boundary backed by an explicitly supplied Bio-Formats runtime.

1. Open **View → Import & conversion → Convert image format → Vendor file**. From the opening screen, choose **Convert vendor images** and create a destination study.
2. Select the source file, the official Bio-Formats `8.5.0` `bioformats_package.jar`, and your local Java executable. For whole series or C/Z/T ranges, choose the `java` executable from a **JDK 11 or later**. Loci checks the supplied JAR and executable before running the reader.
3. Inspect the series dimensions, channels, and spacing, then choose **Whole series**, **Selected C/Z/T range**, or **Single plane**. C/Z/T ranges in the UI are zero-based and **inclusive** on both endpoints. Optional **Crop XY** applies one source-pixel rectangle across all selected planes.
4. Review the output preview and **Resource limits** (Java heap, timeout, and output cap up to **1 GiB**; stacks are capped at **4,096 planes**, and each plane is capped at 512 MiB).
5. Choose a new destination folder outside the study. Loci writes `image.ome.tif` and `provenance.json`, verifies the decoded scalar pixels against the pinned Bio-Formats reader, and imports the converted result as a derived study image (retained under **Study conversions**).

For exact JAR hashes, JVM codec notes, and CLI/Python details, see [vendor conversion](VENDOR_CONVERSION.md) and the [capability matrix](CAPABILITY_MATRIX.md).

## First study with synthetic shapes

Use the built-in synthetic fixture to practice inspection, segmentation, label correction, review, and export completely offline before working on experimental data.

> **Practice fixture boundary:** **Try a synthetic example** creates a 256 × 256 scalar image with three authored rectangles and 0.5 µm X/Y spacing. It is geometric practice, not biological cells or validation evidence, and no analysis or human review is prefilled.

### Walkthrough steps

1. **Create the study:** Choose **Try a synthetic example** on the opening screen.
2. **Confirm the analysis region:** Open **View → Image & channels → Analysis region** and confirm `X = 0`, `Y = 0`, `Width = 256`, `Height = 256` on the first scalar channel and single Z/time plane at native level 0. Researcher-facing summaries display these as Channel 1, Z 1, and T 1; recorded API indices are zero-based (`0`).
3. **Run a classical recipe:** Open **Analyze → Segment & measure**, choose **Whole image**, then select **Classical methods**, **Components**, **Threshold** `50`, **Above threshold**, and **Minimum object area** `1`. Leave preprocessing empty and border exclusion off, then choose **Run recipe**.
4. **Check the expected objects:** Inspect the object table and label overlay. Expect 3 objects:

   | Object | Pixel count | Calibrated area | Mean scalar intensity |
   | --- | --- | --- | --- |
   | Object 1 | 320 px | 80 µm² | 100 |
   | Object 2 | 768 px | 192 µm² | 150 |
   | Object 3 | 512 px | 128 µm² | 200 |

5. **Practice label correction:** Open **Annotate → Edit labels & ROIs** and delete label 1 to create a two-object revision. Test **Undo revision** and **Redo revision** to see how parent and child revisions remain distinct.
6. **Review and export:** Open **Results → Review & export → Review**, inspect the exact revision yourself, choose **Mark reviewed**, and then choose **Export → Export result**.
7. **Save and reopen:** Choose **Save study…** in the header and reopen it through **Recent work** or **Open study**. Original pixels stay untouched, and every new correction requires its own review.

The synthetic source file stays in a separate app-owned directory if its managed session is discarded. Because **Save study…** preserves the source binding without copying source bytes, keep a copy of the source if you move the study or remove the app profile.

For independent fixture geometry, coordinate conventions, and provenance, see the [first-study reference](workflows/FIRST_STUDY.md). In current source, the optional **Practice: inspect, measure and export** panel in the inspector links directly to these steps and keeps expected values inside a disclosure; it never configures, runs, or reviews work automatically. See the [release record](https://github.com/sidd-bme/loci-app/blob/main/docs/RELEASE_STATUS.md) for downloadable availability.

## Read the workspace

### Layout and navigation

- **Left rail — Images, then Layers & results:** Switch between **Folder tree** for nested imports and **Flat list** for a plain list. **Find images or folders** filters by relative path; **Reveal current image** clears the search and expands ancestors. The header path breadcrumb shows relative location without exposing the host filesystem prefix. Use arrow keys to move through the tree, `Enter` to open an image, and `Space` to select images. In **Study & batch → Batch**, selecting a folder includes its descendant images—check the selected count before running.
- **Layers & results:** Select **Original image** to inspect the raw source display, or select a specific result row to inspect that exact derived revision. Rows display method names, object counts, and review states, adding creation-time or sequence labels when similar results need disambiguation. Open **Review & export → Review → Technical identity** for the full result ID and revision hash.
- **Centre stage:** Displays the 2D image, A/B comparison, or 3D/MPR volume viewport.
- The **right inspector** remembers the last tool you used in each group. Open the tool name in **Analyze** to see six groups of methods together. Move between sections with the left and right arrows, then press `Enter` to choose a tool. The browser closes as soon as you choose, leaving the image and the controls you need.
- **System usage** sits at the right end of the bottom bar on Mac and Windows. Hover over the three small bars to see CPU, memory and disk use, or click to keep the readings open. With the button focused, press `Enter` to open it and `Esc` to close it. CPU and memory cover the whole computer. Disk shows used and total space on the drive that holds Loci’s local app data. If you save a study on another drive, check free space there separately. A dash means a reading is pending or unavailable.

### Workspace tools at a glance

In **View → Image & channels**, the shortcut beside **Image info** follows what you have open. Use **Draw & measure** on a single plane, **Track over time** on a time series, or **Review & export** on a selected result. Each opens the tool and leaves the next step to you. Choosing **Open as** gives you the actions for that presentation instead. All four tool groups stay available.

| Group | Primary tools | Additional & advanced routes |
| --- | --- | --- |
| **View** (`⌘1`) | **Image & channels** | *Import & conversion:* **Convert image format** |
| **Annotate** (`⌘2`) | **Draw & measure**, **Epidermal thickness**, **Edit labels & ROIs** | — |
| **Analyze** (`⌘3`) | **Segment & measure** (including **Model Zoo**), **Preprocess**, **Workflow builder**, **Use a model**, **Epidermis model**, **Fluorescence & field assay**, **Nuclear & cell shape**, **Track over time**, **Wound closure**, **Register & resample** | *Connections:* **Connect an assistant**, **Remote compute** |
| **Results** (`⌘4`) | **Review & export**, **Spatial donor density**, **Statistics & objects**, **Study & batch** | *Portable results:* **Import & share results** |

### Find a method or return to a result

Press `⌘K` on Mac or `Ctrl+K` on Windows. Recent tools and workspace choices come first, followed by the shortcut for the current image or result. Type to search all tools. Try `count nuclei`, `CZI`, `MCP`, `theme` or `Cellpose`. The arrow keys move through matches. `Enter` opens a panel, model profile, guide or result from the active image. `Escape` returns to the image controls. Opening a model profile lets you inspect its requirements even if the current image is unsuitable. Installing weights and running a method require separate actions.

**Keep unfinished annotations.** For exact placement, open **Annotate → Draw & measure → Enter exact coordinates**. Enter level-zero pixel-edge X (column) and Y (row), then choose **Add point**. Select **Keep draft locally** before closing if you want to resume later. A kept copy stays in this app profile for up to 30 days, with a limit of 128 drafts. It is separate from a saved annotation and does not travel with the study. Restore requires matching study, image fingerprint, tool, plane and annotation revision. Saving the annotation removes the retained copy.

### Keyboard shortcuts and panel focus

| Action | macOS | Windows / Linux |
| --- | --- | --- |
| Search all tools | `⌘K` | `Ctrl+K` |
| Switch inspector group (View / Annotate / Analyze / Results) | `⌘1` – `⌘4` | `Ctrl+1` – `Ctrl+4` |
| Toggle image list | `⌘[` | `Ctrl+[` |
| Toggle tools panel | `⌘]` | `Ctrl+]` |
| Open images / Open folder | `⌘O` / `⌘⇧O` | `Ctrl+O` / `Ctrl+Shift+O` |
| Open study / Save study | `⌘⇧P` / `⌘S` | `Ctrl+Shift+P` / `Ctrl+S` |
| Open Settings | `⌘,` | `Ctrl+,` |
| Open offline User manual | `F1` | `F1` |

The two panel buttons in the header toggle the image list and tools panel while preserving active image and tool state.

When working in larger inspector tools, use the focus toggle in the inspector header (**Focus panel**, **Focus workflow**, or **Focus setup**) to expand the panel across the image stage, then choose **Show image** to return. Controls, drafts, and prepared export previews stay mounted across layout switches; changing tools restores the normal layout. **Study & batch** (**Focus study**) and **Statistics & objects** (**Focus statistics**) provide their own focus toggles.

Native **File** commands open images, folders, and studies in the active workspace (returning from detached image windows to the main workspace first). **Window → Focus control panel** and **Window → Return to workspace** expose the same window switches from the menu bar.

> **Remember the three independent choices:** **Camera** controls only what is on screen; **Display** maps source values to colour; **Analysis scope** declares the exact region, plane, channels, and settings for the next run. Treat the right inspector—not the camera frame—as the declaration of the next operation.

## View images and set display

### Direct 2D viewing and sampling

Open **View → Image & channels**. Expand **Image info** to inspect declared dimensions, axes, channel/sample count, depth/time count, and recorded physical calibration. **Open as** (**Automatic**, **Generic image**, **Histology**, **Fluorescence**, **Volume**, or **Medical research**) is a reversible presentation choice that surfaces relevant workflow shortcuts; it never modifies source values or recorded axes.

> **Calibration boundary:** Print density (DPI) in an ordinary TIFF, PNG, or JPEG does not establish physical specimen size. Loci reports pixels unless supported acquisition metadata (such as OME-TIFF `PhysicalSize` values) declares physical spacing. Older studies with unsupported saved calibration remain readable; import the unchanged source into a new study before making new measurements or exports.

Select a source and choose **Fit** to frame its full plane. Scroll or pinch to zoom around the pointer, and drag to pan.

| 2D viewer action | Shortcut |
| --- | --- |
| Fit selected plane | `F` |
| 1:1 native pixel scale | `1` |
| Zoom in / out | `+` / `-` |
| Reset camera | `0` |
| Pan | Arrow keys |

At **1:1**, one source X pixel spans one physical display pixel while respecting declared Y spacing. The **Display sampling** control applies independently to each 2D view (including each pane of an A/B comparison):

- **Auto:** Smooths below native scale and displays crisp individual pixels at or above 1:1.
- **Nearest pixel:** Shows exact pixel boundaries at every zoom level.
- **Smooth:** Keeps continuous interpolation at all zoom levels.

The status readout names the active sampling mode. Display sampling affects the image display only: categorical label overlays always use nearest-pixel sampling, and all measurements use raw source values.

The navigation toolbar docks above or below the image, and the scale bar keeps its own space outside source pixels. Large images display a bounded overview first and stream finer tiles progressively; the optional navigator shows the full extent and current viewport.

### Z stacks, time series, and loading controls

Use the **Z** and **Time** sliders whenever the source declares depth or time axes. Choose **Play** to step through a time series, and pause playback before opening a plane histogram.

For multi-Z scalar data, the **View** selector switches between **Single plane**, **Maximum projection**, and **Mean projection**. A projection is an explicit display summary over the shown Z range—it is not a raw plane and must not be treated as a 3D object count or measurement.

During rapid Z or Time scrubbing, Loci can show a smaller XY preview based on measured response time and refine once movement stops, without changing the selected native plane or analysis resolution. While a previous plane remains on screen, the status bar identifies both displayed and requested planes and pauses drawing until the requested plane paints. **Stop loading** cancels pending view work without interrupting other views (an active decode may finish); **Retry view** resumes after a stop or error.

The Z and Time sliders stay accessible inside **Annotate** for plane-by-plane drawing. Unfinished drafts are retained separately in memory by source identity, Z/T plane, and drawing tool (up to 128 unfinished drafts; Loci prompts you to save or clear an older draft rather than silently dropping it). Drafts are session-only, clear when opening another study, and are not saved until you explicitly save them; use **Clear draft** to discard the active draft.

### Scalar channels, RGB, and medical windows

Above a scalar image, expand **Display channels** to toggle channel visibility with the eye icon, or click a channel name to adjust its range, gamma, LUT colour, opacity, or **Solo** view. RGB sources show **Image tone** instead. Choose **Full display options** to open histograms inside **View → Image & channels**. Analysis channel selection remains independent inside each analysis tool. Exact native 2D result labels can overlay the source display; non-matching grids open in the result viewer.

Inside **View → Image & channels**, expand any scalar channel to adjust visibility, **Colour**, **Low**, **High**, **Gamma**, and **Opacity**:

- **Auto / Auto range:** Calculates stable channel limits from a full-plane sample of the selected source, T frame, and Z plane—never from a Z projection or the current camera crop.
- **Reset display:** Restores acquisition/default display settings.
- **Hold to show default display:** Temporarily compares your adjusted display against the baseline while held (pointer or Space key).
- **Window & Level:** Shown for declared medical sources or when **Open as → Medical research** is chosen. Window (width) and Level (midpoint) express the same display-range mapping in medical conventions without applying a diagnostic preset or modifying stored pixels.

An interleaved RGB or RGBA file is treated as a colour image: Loci applies a valid embedded ICC profile once to the display copy and exposes one shared **Image tone** curve (**Black point**, **White point**, **Gamma**). RGB components are display samples, not biological channels.

For scalar sources with at least three channels, **Image info → RGB plane mapping** lets you assign three distinct scalar planes to display Red, Green, and Blue. Choose **Apply RGB mapping** for an explicit visual composite and **Restore source composite** to revert. Analysis continues to read the original scalar channels.

### Move panels into their own windows

With Loci in a window, grab the dotted handle beside **Detach** or the empty part of its heading. Drag beyond the workbench edge and release to open a native window there. Bring the pointer back inside before releasing, or press `Escape`, to cancel. You can also click the control or focus it with `Tab` and press `Enter` or `Space`.

- **Images** opens a separate study navigator. Search, change images, select a range or reorder the list there. Widen it to see available metadata alongside the list. The main window keeps **Layers & results** and the commands for adding or removing images. **Focus Images** brings the navigator forward. **Dock Images** or its close button returns the list to the sidebar.
- **Display** and **Preprocess** can each open beside the original 2D image. The navigator and one of these inspectors can share the same study. Use the inspector’s **Dock** button to return its controls.
- **Detach image** on the image toolbar moves the viewer itself into a native window. In the Agent workspace, the **Pop out** control or the **Agent workspace** heading opens the session in its own window.

### Detach the Display inspector

Select an image in **Images**, choose **Layers & results → Original image**, then open **View → Image & channels**. Click the six-dot **Detach Display** handle next to tool search or drag it outside the window. The image stays in the main workspace. To move the image itself, see [Independent image windows](#independent-image-windows). Move the **Loci — Display** window by its title bar, or click **Focus Display** above the canvas to bring it forward. The name under **Display** identifies the one image it controls.

Use the detached inspector for scalar channel visibility, colour, display range, gamma and opacity, or for RGB tone. Z, time and scalar projections appear when the source supports them. Applied edits update the image immediately and save with its usual display settings. Press `Enter` or leave a numeric field to apply a valid edit. Widen the window to place colour and opacity beside the range fields. Select **Dock** or close the window to return to the workspace, where you can use histograms, copy colours across images or set the analysis region.

Selecting a different image or entering **Compare A/B** closes the Display window. In comparison, choose **Single image** in the inspector or toggle **Compare A/B** above the canvas. Then select the original image you want to adjust and choose **Detach Display** again.

### Batch channel colours and A/B comparison

- **Copy colours to images…** appears beside **Auto** in **View → Image & channels**. Check the reference image and select the channels that should supply colours. Choose a palette by colour or edit the swatches and hex values. Filter the targets and deselect images you want to keep unchanged. Select **Preview** to compare old and new colours. Use **Review** to inspect skipped images, unmatched channels or a fallback from names to indices. If channel order varies, check the names before applying. Index matching uses channel positions. Changing the selection invalidates the preview. Applying clears any RGB plane mapping on changed displays. Raw values and reviews stay intact. **Undo colors** restores prior colours.
- **Side-by-side comparison:** With two or more images loaded, select **Compare A/B** in the canvas toolbar. Assign independent sources, T/Z planes, and channels to **Pane A** and **Pane B**. **Match display (A → B)** copies compatible display ranges and colours from A to B for visual comparison only (it does not standardize physical intensity). **Link pan/zoom** activates only when both panes share the same source identity and coordinate grid; matching pixel dimensions alone do not establish correspondence.

### Independent image windows

Select a source and choose **Detach image** on the image toolbar to open an independent viewer window. When the image stage is hidden, the same action appears beside **Layers & results**. The main window becomes **Image controls**. You can open up to two viewers, including two views of the same source. To open a second viewer, pick an image under **Open source in a new view** and click **Open selected source**.

With an extended desktop, choose **Other display** (the monitor icon beside
**Detach image**) to fill the other screen with the source image. The controls
stay on this screen. This works with a Mac and an iPad in extended Sidecar
mode. With several eligible screens Loci uses the largest other work area.
You can still drag a viewer to a particular screen.

For a stack, focus the 3D viewer and choose **Pin this target** in
**Image controls**. Open the same source in a second viewer and choose
**Tile on other display**. The views sit side by
side or in two rows, depending on available space. With one viewer, use
**Fit on other display**. Exit full screen first. The controls appear when
the destination can fit the views. To swap screens, move **Image controls**
to the other screen and use Fit or Tile again. These commands reposition the
live viewers, preserving their pins and unsaved drawings. Detaching from the
workbench starts a new source view. Result overlays, 3D camera orientation
and focus crops stay in the workspace.

**Histogram & levels** follows the target shown in **Image controls**. Pin A to adjust
its contrast while looking at B. Choose a channel, move the black and white
points or type exact values and press Enter. **Fit sample** uses the sampled
extrema. **Trim 1–99%** uses binned percentiles. **Log counts** changes only
the vertical scale of the plot. Hide the panel with **Histogram** for more
drawing space.

The heading identifies the source Z plane and time point, counted from one.
In a projection or 3D view the histogram still samples a single source plane.
Its levels apply to the displayed view. RGB shares one tone range across red,
green and blue, excluding alpha. Changing these settings leaves raw values
and the other viewer’s display settings intact.

- **What carries over.** The first viewer opens in navigation mode with the current channel colours, ranges, gamma, visibility, opacity (0 transparent to 1 opaque), selected plane or projection, 2D camera and supported 3D mode, quality and transfer settings. Finish or discard an active label correction draft and resolve any display-save error before detaching.
- **Which viewer receives edits.** Check the view letter and image name next to **Following focus** or **Pinned target**. **Image controls** follows the last focused viewer. Use **Pin this target** to keep controlling A while inspecting B, and **Follow focused view** to resume switching with focus. Display and Z/T edits apply to that view, and supported 3D controls stay in sync with it. You can move each viewer across monitors by its title bar or use native full screen (`Escape` exits).
- **Return to editing.** Click **Return to workspace** in **Image controls** or use **Window → Return to workspace** to close both viewers. Closing the last viewer also returns you to the workspace. Loci refreshes saved annotations and results and reselects the last control target’s source if it is still available. To resume a workspace drawing draft on A after returning to B, select A and go back to its original Z/T plane and drawing tool. Returning with the same source selected also keeps unfinished numeric edits in **Analyze → Preprocess**. Use the workspace for segmentation, label correction and full analysis.
- **What saves.** Workspace drafts stay in the current session. Draw separately in each detached viewer and choose **Save annotation** to commit that drawing to the study. If a revision conflict occurs, Loci preserves the unsaved drawing and offers **Reload annotations**. Window positions, per-view display settings and the pinned target save in the local layout. After reopening the study, choose **Restore image windows** to load that layout. Saving a new study copy closes detached viewers. If an image renderer stops, **Reopen** starts a fresh view with the committed annotations.

## Use histograms deliberately

Open **Histogram & levels** inside **Image tone** or any expanded scalar channel in **View → Image & channels**.

- **Sampling basis:** A 2D scalar histogram is a deterministic full-plane sample of native scalar values at the selected T and Z plane. An RGB histogram samples stored RGB component values before ICC display conversion. Neither follows camera pan/zoom, and both remain bound to the selected plane even when a Maximum or Mean Z projection is displayed. The caption below the plot reports exact sample count, T, Z, and pyramid level.
- **Adjusting range:** Drag the black and white handles or edit the numeric **Low** and **High** fields.
- **Trim 1–99%:** Sets Low and High to the sampled 1st and 99th percentile bin edges. This is a binned display approximation: values outside the interval clip in screen rendering and rendered figures while source pixels and analysis measurements stay unchanged. The readout below the plot reports the clipped sample-bin percentage.
- **Log counts:** Changes only the vertical display scale of the histogram bars.

> **Not a quantitative assay:** Use the histogram to choose a documented display window and spot acquisition saturation—never as proof of sample comparability or a reason to alter raw pixels. When comparing images visually, set identical display bounds deliberately and retain figure display provenance.

## Inspect scalar volumes and MPR

Choose **Open image in 3D…** on the welcome screen or in the workbench’s **File**
menu. Select one image file, such as a scalar OME-TIFF Z-stack, or on macOS one
OME-Zarr store ending in `.zarr`. For a local multiscale store, a first-channel
maximum-intensity preview can appear during verification. Drag to rotate it or
choose **XY slice** to step through its sampled planes. **Hide preview** leaves
the file opening. The full workspace uses the verified source for measurements,
annotations and exports.

For a newly registered scalar microscopy stack without a saved view, Loci starts
in **MIP** (maximum intensity). This includes IMS, OME-TIFF and OME-Zarr.
Use **Mode** to change the rendering. For an image
already open, choose **3D volume** above the canvas. Choose **2D image** to return
to the source plane. The 3D workspace requires at least two Z planes, up to four
visible scalar channels and compatible orthogonal geometry. A source that supports
only 2D opens with a reason.

### Layout, rendering modes, and focus detail

**Rendering & detail** shows the active grid in X, Y, Z order, the pyramid
level and the estimated memory for that block against its display budget.
Loci first renders a verified overview, then requests more detail if a
finer grid fits. A sampled view can reach its limit before native resolution.
Use **Detail at crosshair** to inspect a smaller region. The estimate excludes
other windows and total process or GPU memory.

- **Four panes** (default) shows three linked orthogonal slice views beside the 3D pane. Patient-frame sources display **axial**, **coronal**, and **sagittal** views in radiological orientation (including reslicing oblique acquisitions); generic microscopy sources display **XY**, **XZ**, and **YZ**. Drag the crosshair to synchronize all panes, scroll or press `↑`/`↓` in a slice pane to step through slices, and use each pane's **Expand** / **Restore** button. Choose **3D view** for a single large 3D canvas.
- **Volume and MPR.** In **Volume**, choose **Blend** for opacity compositing or **Normal Shading** to light the volume. **MIP**, **Average** and **MinIP** project the brightest, mean and darkest sampled intensities along each ray, respectively. **MPR** shows intersecting source-grid planes. X, Y and Z follow the acquisition axes, including for oblique data.
- **Orient the 3D pane.** Click **XY**, **XZ** or **YZ** in its header to face that acquisition plane. XY places +X to the right and +Y down. XZ and YZ place +X and +Y to the right, respectively, with +Z up. These buttons follow the source affine, including oblique and reflected axes in a patient frame. Snapping keeps the camera pivot, zoom and linked source indices. **Reset camera** restores the fitted pose for the active **Whole** or **Focus** extent.
- **Navigate the 3D pane.** Drag with the primary mouse button or a pressed trackpad to orbit. Right-drag or `Shift`-drag to pan. Use a wheel, two-finger vertical scroll, pinch or `Ctrl`-drag to zoom. With the 3D canvas focused, arrow keys orbit in **Volume**. In **MPR**, arrows step the source X/Y indices and Page Up/Down steps Z. In either mode, `Shift` plus an arrow pans, `+`/`-` zooms, and `R` resets the active camera.
- **Rendering & detail** opens the settings panel. Use **Source crosshair** to set level-zero X, Y and Z and read the physical coordinates and unit. Adjust volume **Quality**, set a **Clip** axis and position, or use **Detail at crosshair** to request a 32-, 64- or 96-voxel cube or a 256 × 256 × 64 XYZ field. Once loaded, select **Whole** or **Focus** below the panes. The status line reports the focus sampling. Moving outside the focus region returns to **Whole**. The **Controls & sampling** guide describes raw linear resampling, nearest-native label overlays and bounded 3D label surfaces. Press Escape to close settings and return focus to the toolbar.

For a retained dense 3D label grid over 32 MiB, open the source in 3D, select its result, move the crosshair inside the result and choose **Detail at crosshair**. Loci reads exact level-zero labels where that detail field intersects the result at the selected time. On smaller grids, **Inspect labels in detail region** switches between the crop and the complete grid. The bounds are inclusive source X, Y and Z indices. Click an object in a slice to select its original ID. **Locate object** moves to its first matching voxel in crop ZYX order. Objects crossing a crop face retain their IDs. Background has ID zero.

Crop inspection supports C-order little-endian uint32 NPY 1.0 study arrays. Each read streams the complete retained file to verify its identity while copying only the requested voxels. Plane corrections and shared scene saves require the complete label grid. After reopening a study, use **Detail at crosshair** to inspect a fresh verified region.

### Inspect a contact and correct a 3D label

Open **Object contacts** in the **View** inspector. If you hide the inspector
or switch to a different tab, these controls move below the 3D panes. The
same draft follows you between the two locations. Measurements cover the entire
retained result at its saved time, even in a detail crop. **Objects** lists the
voxel count and volume for each label ID, including disconnected pieces.
**Contacts** lists IDs that share a voxel face. Click either ID to take the
crosshair to its side of the same boundary. An ID filter narrows the table.

For a scalar segmentation or imported volume, choose **Correct labels**. Enter
the old and new IDs. Use 0 for background and an existing ID for foreground.
Choose **Box** for a rectangular range. **Use crosshair** starts a one-voxel
box. Expand it with the six source coordinates, counted from zero. Starts
are included and stops are excluded.

For calibrated data, choose **Sphere** and set a physical radius. **Use crosshair**
sets its centre. **Go to center** brings all three slices to the specified
source voxel and requests native detail if needed. Check the outline and
the loaded bounds. A warning appears if some of the sphere is outside the
loaded labels. Preview and save cover the full retained result. Only centres
on or inside the sphere can change. A detail refresh retains the draft for
the same grid and clears its preview. Direct model results keep their own
editing restrictions.

For an irregular edge, choose **Brush**. Enter the old and new label IDs and
a radius in the displayed unit. Choose **Draw on slices**, drag once across
a section, then release. The line follows source voxel centres. The radius
also reaches through the stack, including slices above and below the line.
Gold shows matching samples in the three slice views. Change the slice to
inspect the depth. Small features can fall between displayed samples.

For precise points across slices, open **Rendering & detail** to move the
source crosshair with the arrow keys. **Add crosshair point** joins the
current position to the last point. Use **Undo point** to shorten the stroke.
**Redraw stroke** replaces it on release. Escape cancels a redraw and keeps
the previous stroke. Changes to the label IDs or radius end drawing. Preview
again after any edit. If the brush extends outside the loaded detail, check
the full change count before saving.

**Preview correction** checks the voxels that match the old ID. Review the
count before choosing **Save new result**. The new revision has its own
review state and freshly measured counts and volumes. Earlier measurements
and annotations stay on the parent. Select the parent to return to it.

**Export CSV…** writes the full table, including isolated IDs. On reopening,
choose the result with the matching revision, open **Object contacts**, and
filter by either ID. The CSV records the zero-based source coordinates on
both sides. Area counts shared grid faces, so image resolution and orientation
matter. Uncalibrated results show pixel units. See [measurement rules and
limits](VIEW08_REGIONS.md#shared-faces-and-volume-corrections).

### Volume channels, histograms, and PNG figures

The channel strip below the four panes has a visibility checkbox for each
component. Click a channel name to open one shared editor. Use Left and Right
on a channel heading to switch, Home and End to jump, or Escape to collapse.
**Grid details** reveals the context and focus bounds. Expand a volume channel to change colour, **Low**, **High**, **Gamma**, opacity, visibility, or **Reset channel**. Its histogram is a deterministic sample of the whole-volume context at the current T and display level—it stays stable when toggling **Whole** and **Focus**. **Trim 1–99%** remains binned display clipping only.

Choose **Rendering & detail → Export PNG…** to save a `.loci-figure` directory atomically (`image.png` and `manifest.json`).

> **3D figure export scope:** **Export PNG…** captures only the 3D pane at its current screen resolution (the three separate slice panes are excluded; hide labels to export a raw-volume figure). The manifest records source binding, payload fingerprints, representation, camera, transfer functions, shading, clipping, MPR indices/grids when applicable, Loci and VTK software identities, and PNG SHA-256. It intentionally omits scale bars under perspective and contains no original-value pixel arrays.

## Annotate and define analysis scope

### Draw source-bound annotations

Open **Annotate → Draw & measure** to draw points, lines, rectangles, polygons, or freehand regions. Select the intended **T** and **Z** plane first so the annotation binds to the exact source identity and T/Z location. Scale bars and physical lengths appear only when trustworthy calibration is declared.

- **Rectangle:** Drag across the region, or click opposite corners.
- **Polygon:** Click vertices; close by clicking the first point, double-clicking the last point, or pressing `Enter`.
- **Freehand region:** Drag around the boundary and release to close. Freehand regions save in the same source-bound polygon format with a visible vertex-limit notice on long traces.
- **Save or cancel:** Choose **Save annotation** to commit the draft, or press `Escape` to clear it.
- **Inspect stored geometry:** Expand **Measurements & coordinates** on any saved annotation to inspect stored length/perimeter, area, level-0 pixel-edge X/Y points, zero-based T/Z indices, geometry axes, and world coordinates (when supported). Long point lists are paged.

Annotation export/import follows the strict schema in [annotation interchange](ANNOTATION_INTERCHANGE.md). For comparing frozen drawn references or saved masks on identical grids, see [annotation agreement](ANNOTATION_EVALUATION.md).

### Declare analysis scope

Before running processing, segmentation, models, puncta tools, or measurements, confirm your input extent using **View → Image & channels → Analysis region** or the right-hand **Analysis scope** card:

- Set **X**, **Y**, **Width**, **Height**, **Analysis channel**, **Start Z**, **Depth** (**One plane** or **Z range** with exclusive **Stop Z**), and **Time** as needed.
- Use **Draw region** to sketch the yellow analysis rectangle directly on the canvas, or **Whole image** to cover the full plane.
- In **Analysis region**, `X`, `Y`, `C`, `Z`, and `T` are **zero-based** and `Stop Z` is **exclusive** (for example, `Start Z = 0` and `Stop Z = 10` covers 10 planes, displayed as Z 1–10 in summaries).

### Edit segmentation labels

With a segmentation result selected, open **Annotate → Edit labels & ROIs** to correct that exact revision using brush, polygon, merge, delete, or supported watershed-split tools. Every correction produces a new unreviewed child revision while preserving the parent; it never alters source pixels or establishes biological ground truth.

### Calibrated epidermal transects and rete ridge morphometry

Open **Annotate → Epidermal thickness** for guided manual histology transect measurement:

1. Declare the named measurement protocol (upper/lower tissue boundaries, orientation rule, and exclusions such as folds or appendages).
2. Choose the morphological class (**Suprapapillary**, **Ridge-base**, or another protocol-defined category) and draw two-endpoint transects across the viable epidermis.
3. Choose **Save transect** for an unverified record, or **Save reviewed transect** (requiring a reviewer name) to record approval of the current endpoints, boundaries, and orientation. Each save is an independent decision; restoring a draft or saving one transect never approves the next.

Distance is computed as calibrated Euclidean length (`sqrt((dx * pixel_size_x)^2 + (dy * pixel_size_y)^2)`), falling back to pixels without fabricating physical units when calibration is absent. Summary tables separate sampled suprapapillary and ridge-base transects on the current T/Z plane with compatible protocols—they do not search for global minima or maxima automatically. CSV export includes protocol text, source identity, endpoints, zero-based Z/T, coordinate basis, length, units, and reviewer (legacy label-only records stay explicitly unverified). Oblique sectioning and tissue processing distortion are not automatically corrected.

## Run practical analysis workflows

### Classical segmentation, memory budgets, and remote compute

1. Select the source, set display for comfortable viewing, and confirm **Analysis scope**.
2. Open **Analyze → Segment & measure → Classical methods**.
3. Choose **Segmentation input** by recorded channel name and numbered index (adjacent T/Z scope uses one-based labels; submitted API indices stay zero-based) and pick **Raw measurement channel** independently. **Display channel** and **Solo** remain presentation-only and never infer stains or fluorophores.
4. Set threshold, **Components** or **Watershed**, foreground polarity, minimum object area, optional watershed split height, and border exclusion, then choose **Run recipe**. Analysis reads declared raw source data rather than rendered tone curves.

- **Working memory.** The **Recipe memory allowance** defaults to 512 MiB. Recipe resources estimates the current selection without running it. Loci Adaptive Watershed and both Cellpose profiles share the normal 256 MiB to 8 GiB choices with recipes. Imported ONNX models have their own **Working memory** setting.
- **Larger local jobs.** On Macs and Windows PCs with more RAM, Cellpose and the [epidermis tissue model](TISSUE_MODELS.md) offer larger allowances. Open **About this limit** to refresh the free RAM reading. Options above 8 GiB leave at least 2 GiB or 10% of installed RAM for other work, whichever is larger. An allowance is a maximum, not an allocation. A higher value can allow a larger Cellpose field to run. It does not change the model, resolution, GPU memory or per-plane read limits. Remote jobs, agents, corrections and exports retain their own budgets. A saved result records the chosen allowance.
- **Explore before committing:** Choose **Try settings on regions** to compare bounded classical previews across representative ROIs without saving results; adopting a preview creates an unreviewed result. See [exploration and groups](EXPLORATION_AND_GROUPS.md).
- **Run locally or remotely.** In **Run on**, choose this computer or a saved target for supported classical and Cellpose runs. Check the transfer before submitting. Even a cropped region may send the whole source file. A run authorizes the displayed transfer, execution, retrieval and attachment. Job Center keeps progress across disconnects and reopens. Cancellation blocks attachment while Loci waits for the scheduler to confirm.

### Set up a Linux worker for HPC or a cloud VM

Choose **Compute setup** in Analyze or open **Settings → Compute**. Start with a working SSH alias for an existing server. Windows x64 needs a [direct OpenSSH alias](REMOTE_WORKFLOW.md#set-up-a-new-cpu-worker). Confirm the host key and approved queue with your site. Complete any VPN or institutional sign-in outside Loci.

- **Add target** connects to a prepared runtime. Enter its workspaces and select CPU or Single GPU resources. **Check runtime** records a dated check. Cellpose needs its own runtime and model files.
- **Set up a new worker** prepares image analysis or cell training on a compatible Linux machine. The [worker guide](TRAIN_AND_ADAPT.md#prepare-a-linux-worker) lists the Python and platform requirements. The compute node needs no internet connection for installation.

1. Choose **Import alias**, then **Inspect host**. Check the system details. Select a workspace shared with compute nodes. Free space can exceed your personal quota and scratch files can expire.
2. Choose the scheduler, queue or partition and resources your site allows. Check charges before continuing. Use **Standalone VM** only for an approved machine without a scheduler. Never run directly on a cluster login node.
3. Select the **Worker type**. On a supported Mac or Windows x64 build, choose **Download and verify** to prepare the software locally. You can pause, resume and check the contents before **Review setup**. For an offline installation, ask your lab for a matching bundle and an independently verified manifest SHA-256. Choose **Use a lab folder**, enter the checksum and **Choose bundle folder**. Check the destination, upload size, queue and resource request. Reviewing a plan sends no images or software to the server.
4. Choose **Approve and install** or grant a trusted assistant permission for this one setup via **Allow assistant setup…**. The assistant cannot choose another server or access studies through this grant.
5. Return to **Compute → Resume setup** and choose **Check setup status**. If the connection drops, check the same job before trying again. An uncertain job identity needs confirmation from your site. Cancelling setup can leave files or a running job on the server.

After the synthetic check passes, choose the saved target under **Run on** or in **Train**. The check covers the requested worker on one allocation. Other models and later allocations may have different requirements. See the [remote workflow guide](REMOTE_WORKFLOW.md#set-up-a-new-cpu-worker) for prerequisites, offline bundle preparation and cleanup.

### Train and adapt cell models

Choose **Analyze → Train & adapt…** in a study with saved 2D cell masks. This workspace is for experimental research. See the [training guide](TRAIN_AND_ADAPT.md) for coverage, permissions, resource planning, recovery and model exchange.

1. In **Examples**, check the labels against the whole field. Mark predicted masks as **Machine labels**. Keep related fields from one acquisition together and reserve separate groups for validation and testing.
2. Freeze the set and choose **Train**. Fit a compact or large Loci network, fine-tune a compatible parent or [adapt the original Cellpose-SAM readout](TRAIN_AND_ADAPT.md#adapt-the-cellpose-sam-readout) for private research. Local training requires the optional Torch worker. An installed model for inference may have no compatible training method.
3. In **Runs** inspect the loss curve. In **Compare**, inspect errors on the original grid before keeping a candidate. Agreement with a model’s predictions does not establish accuracy.
4. In **My models**, select a version, preview it on another field, and save the masks and measurements explicitly. A new fine-tuning run leaves its parent unchanged.

### Brightfield and phase contrast

**Windows build 116 and current source.** Choose **Analyze → Segment & measure → Transmitted light** for an experimental CPU method that needs no weights. Work on one level-zero 2D region. Use a field containing background and a few representative cells, then check harder fields with the same counting rule. The existing Loci Adaptive Watershed method is unchanged.

1. Choose the acquisition modality from your records and the cell interior polarity relative to the surrounding medium. Choose a scalar input channel. For RGB images Loci explicitly uses derived intensity for both detection and measurement.
2. Enter the expected diameter in native pixels (6–256), or use physical units when the in-plane spacing is calibrated and equal on both axes. Open **Preview → Measure diameter** and mark two opposite edges of a typical cell. You can also focus the image, move with the arrow keys and mark with Enter. Shift moves ten pixels.
3. Choose **Update preview**. Switch between **Raw**, **Outlines** and **Compare Otsu** without changing the view. Otsu counts connected components using the same polarity and border rule. Small speckles can produce very large count differences. A difference alone cannot tell you which method is correct.
4. Inspect at **1:1**, including dense clusters and edges. A seed is a proposed centre. Add a seed inside detected foreground to separate touching cells or remove an automatic seed to address a split. Check the updated preview. **Undo** reverses the last edit. If an added seed would produce a region that fails the size or border filter, move it or undo the edit before saving. A seed cannot recover missing foreground. Try changing sensitivity or polarity first. Changing the field, plane or detection settings clears the relevant edits.
5. Close the preview and choose **Save result**. Saving reruns at native resolution. Only a saved result has a persistent label grid, measurements and review history. Use [label editing](#edit-segmentation-labels) for boundary changes and review before exporting. Preview edits are local to this inspector until saved.

Automatic seeds divide the foreground before size and border filters run. More centres can appear than counted objects. Even a centre without an outline can influence a neighbouring boundary.

The method corrects local shading and suppresses isolated intensity spikes for detection. It measures the original selected channel or declared RGB-derived intensity. The diameter estimates the scale used for detection. Too small a diameter can split a single cell. Noise or debris can give false detections. Uneven focus, halos, saturation, dense texture or confluence can hide or merge cells. Inspect an empty field acquired with the same settings as a control. This method has no general accuracy claim.

For a large field, increase the processing allowance or choose a smaller crop. A native preview must also fit the shared display cache. Crop boundaries can change detections and the border rule. The method does not support batch templates, workflow graphs or remote execution. See [Agent setup](AGENT_ACCESS.md#review-a-transmitted-light-preview) for use with an assistant.

### Loci Adaptive Watershed, Model Zoo, and provisioned models

- **Built-in baseline** (**Loci Adaptive Watershed**): Runs on one 2D plane using the selected scalar channel or RGB-derived grayscale. Its editable, resettable default profile uses Auto image mode and polarity, expected diameter `34 px`, minimum area `80 px`, sensitivity `0`, smoothing `1.2 px`, touching-object splitting enabled, and border exclusion disabled. It normalizes the selected plane at the 1st and 99th percentiles while measuring original scalar intensities (independent of display range). Defaults are starting recommendations, not cell-type inference or assay validation. For supported 3D segmentation, use **Classical methods**.
- **Provisioned models** (**Analyze → Use a model**): Runs explicitly provisioned ONNX model packages with recorded runtime identity, working-memory bounds, and reference-tensor checks; see [model package format](MODEL_PACKAGE_FORMAT.md).
- **Standalone μSAM interchange:** Select a full native level-0 plane or Z range in one original scalar channel, then open **Analyze → Segment & measure → Import existing labels → μSAM (standalone)** to export the raw TIFF handoff. After running μSAM externally, preview the returned label TIFF on the exact same source and confirm import to measure the raw channel and create an unreviewed result. See [external labels](EXTERNAL_LABELS.md).
- **Additional specialist tools:** **Analyze → Preprocess** builds an ordered preprocessing preview (see [Preprocessing pipeline](#preprocessing-pipeline)); **Analyze → Epidermis model** supports explicit managed PUMA H&E tissue preview and adoption ([tissue models](TISSUE_MODELS.md)); **Analyze → Nuclear & cell shape** and **Analyze → Wound closure** compute shape and scratch-assay metrics on exact saved masks ([assay measurements](ASSAY_MEASUREMENTS.md)). Controlled reusable method packages follow [controlled methods](CONTROLLED_METHODS.md).

### Preprocessing pipeline

Open **Analyze → Preprocess** to assemble and preview an ordered scalar preprocessing sequence without altering source pixels or publishing a result:

1. **Analysis scope:** Switch between **Whole image** and **Region** (choosing **Region** enters rectangle drawing on the image with **Cancel drawing** to leave the current scope unchanged, and **Redraw** once a crop is active). The subdued summary reports actual crop dimensions, plane count, and Z/T position when the source has multiple planes or timepoints.
2. **Processing pipeline:** Choose **Add processing step** to pick from **Smoothing** (**Gaussian blur**, **Median filter**), **Background & intensity** (**Background subtraction**, **Subtract constant**), or **Morphology** (**Morphological opening**, **Morphological closing**). Steps run in their numbered order (`01`, `02`, …). Select a step to edit its parameter inline in verified units (`µm` only when calibrated, `px` for uncalibrated native levels, `unit unverified` when calibration is incomplete, or `source intensity` / `step N intensity` for constant subtraction), optionally toggle **Clip negative values to zero** on supported subtraction or flat-field steps, reorder steps with **Up** / **Down**, or remove individual steps. Unfinished or invalid numeric drafts remain visible and block preview/execution across collapse or reordering until corrected, reverted with `Escape`, removed, or restored.
3. **Preview and memory:** Choose **Preview selected crop** below the pipeline to inspect the ordered recipe on the declared scope, and expand **Memory** below it when you need to inspect the working-memory estimate or adjust the allowance.

To work beside the image or on a second monitor, choose **Detach Preprocess** in the 2D workbench. Select **Region** in the floating panel and draw the rectangle on the main image. **Preview selected crop** displays the result on that canvas. Changing the recipe or crop clears its preview. Choose **Show source** to inspect the original view. Select **Dock** to return the pipeline and any unfinished edits to the sidebar.

### Model Zoo

Choose **Model Zoo** on the welcome screen or **File → Model Zoo…** in a study. **Runs in Loci** lists 15 model families. **Import results** opens existing Mesmer tissue labels or an N2V2 restoration.

The [beta 3 Mac download](RELEASE_STATUS.md) has 11 in-app profiles and four external workflows. The [Windows x64 beta](INSTALLATION.md#windows-x64-beta-5-unsigned) has 15 in-app profiles and two import workflows.

Open an example and drag the divider to inspect the prediction. **Compare with** shows a second checkpoint on the same image and keeps your selected model on the right. Browsing and comparing work offline. Use **List view → File size** to sort by model file size. The image credit identifies the source, licence and processing.

Check the input, terms and **Memory & storage**. Choose **Download model** or **Set up model and runtime**. You can close the gallery and keep working. The progress button at the top returns you to the download. Open **On this computer** to check storage or [import your own model](MODEL_LIBRARY.md#bring-your-own-model).

| Profile | What you can use in Loci |
| --- | --- |
| **Cellpose-SAM** | Choose **Original (April 2025)** (`cpsam`) or **v2 (June 2026)** (`cpsam_v2`) under **Checkpoint**. Each needs its own verified file. In **Segment & measure**, check [Estimated workspace](MODEL_LIBRARY.md#cellpose-memory-preflight) and choose a **Memory allowance** for the selected region. [Cellpose compatibility](CELLPOSE_COMPATIBILITY.md) |
| **μSAM Light Microscopy Generalist** | Draw a box to preview and save a 2D mask, or export native pixels and return labels from standalone μSAM. Choose Tiny, Base or Large for the same box. The generalist defaults to `vit_b_lm` from the SAM1 registry in `micro-sam v2.0.1`. [Standalone handoff](EXTERNAL_LABELS.md) |
| **StarDist 2D** | Choose Versatile fluorescence or DSB 2018. Preview a crop in **Analyze → 2D nuclei**, then review labels on the full plane. You can also [import external labels](EXTERNAL_LABELS.md) from `2D_versatile_fluo`. |
| **Spotiflow** | Compare Live cells, General, HybISS and Synthetic on the bundled field. Choose **Detect spots** to inspect coordinates on your image. [Example and limits](MODEL_LIBRARY.md#spotiflow-checkpoints) |
| **BioImage.IO 2D Nuclei Boundary ONNX** | Choose **Install for this study** to download the weights and reference tensors (111.2 MiB). Loci checks the files and reproduces the reference output on your CPU. Open **Use a model** to preview a fluorescence image and inspect the nuclei before running. The installed package works offline. You can also import a compatible local package. [Model package format](MODEL_PACKAGE_FORMAT.md) |
| **PUMA tissue nnU-Net (fold 4)** | Download or import the publisher’s `checkpoints.zip`, or supply the verified fold-4 weights and conversion receipt. Confirm the H&E preparation and compare the predicted epidermis with the original tissue. [Tissue model](TISSUE_MODELS.md) |

See the [full directory](MODEL_LIBRARY.md#inspect-an-example) for all 17 profiles, their inputs, checkpoint identities and publications. Check predictions on your own specimen before recording a review.

After any segmentation run, select the new result under **Layers & results**, inspect objects and measurements, correct labels if needed, then open **Results → Review & export** to inspect the exact revision and choose **Mark reviewed** before **Export result**. Human review records an assessment of that immutable revision—not an automatic claim of accuracy.

### Compare µSAM masks on one object

1. Open **Model Zoo** and search for **µSAM**. The checkpoint selector changes the example, file, licence information and destination together. The three examples use the same image, intensity window and box. Switching examples does not download a checkpoint.
2. Choose **Segment with a box** for an original scalar plane. A local PyTorch worker is required. Install it from Settings if needed. Choose the original file or explicitly download just the size you want. Each has a separate verified store.

   | Size | Architecture | Checkpoint | Download |
   | --- | --- | --- | ---: |
   | Tiny | TinyViT | `vit_t.pt` | 40.7 MB |
   | Base | ViT-B | `vit_b.pt` | 375 MB |
   | Large | ViT-L | `vit_l.pt` | 1.25 GB |

   These are file sizes. Runtime memory is additional. A larger file does not guarantee a better boundary. One publisher test of Large differed by one boundary pixel from both local implementations. The DAPI comparison shown in Loci matched the local independent replay for all three sizes. Neither test establishes biological accuracy.
3. Draw one box on the full native plane or enter its inclusive XYXY coordinates in zero-based pixels. Preview the mask. Use the size buttons or arrow keys to try another checkpoint on the same box. Previous previews are cleared. Preview again before deciding which boundary to keep. If the object is missed, adjust the box or change method.
4. **Run box prompt** saves a new result with the model, box, native mask and raw measurements. **Open saved mask** to inspect or correct it. Repeat for another size to retain both revisions. The original result and measurements can be read without downloading the model again.

Repeated prompts can reuse one encoded image in the open study. Each request still verifies the source and checkpoint. Switching plane or model requires a new encoding. The assistant can look up these choices in the model guide. Box submission and installation are manual actions.

### Repeating a prepared workflow across images

- **Visual workflow graph:** Open **Analyze → Workflow builder** to chain preprocessing, segmentation, raw measurements, and population gates alongside the image canvas, then run saved definitions across compatible sources. See [visual workflows](WORKFLOWS.md).
- **Batch execution:** Open **Results → Study & batch**. For a classical recipe, name it and choose **Save validated recipe** after validation, select target images, and use **Preview** where available. For Adaptive Watershed or a Cellpose profile, configure the exact method in **Analyze** first so the batch freezes its profile, settings, measurement channels, and 2D scope.
- Choose **Run selected sources sequentially** (or on a selected remote target). Loci validates each source and creates durable jobs before execution. **Stop batch** cancels the current item and leaves remaining work queued; **Resume batch** continues queued or interrupted jobs; **Retry failed or cancelled** is a separate action. Completed jobs are never silently duplicated. Use **Open result** on each row to inspect and review before batch export.

### Histology RGB and scalar fluorescence

- **Histology RGB:** Choose **Open as → Histology** to surface **Annotate tissue** and **Choose analysis**. Under **Analyze → Declared stain separation**, declare either the **H&E** or **H-DAB** basis, select the derived stain coordinate, threshold, minimum object area, Components or Watershed, and optional split height. Use **Preview declared stain** before **Run declared stain**. An optional object rule requires an explicit rule name, coordinate, statistic, threshold, and control/evidence note; it records a measurement rule, never an automatic biological classification. For classical RGB analysis, select **Weighted RGB intensity** explicitly under **Intensity input** (a documented 0–1 derivation, not biological channel separation).
- **Scalar fluorescence:** Choose **Open as → Fluorescence**, adjust display channels in **View**, set your scalar analysis channel and scope, and open **Quantify channels** (**Analyze → Fluorescence & field assay**) or another scalar route. Keep measurement channels explicit rather than inferring fluorophores from display colours.

### Fluorescence field assay (signal per nucleus)

Open **Analyze → Fluorescence & field assay → Field assay** for two-channel field quantification on a single native plane:

1. Verify source identity and T/Z plane in the readiness summary.
2. Draw and review a **focus region** and a separate, **disjoint cell-free background region** on that exact plane (annotations from other planes are rejected).
3. Declare the nuclear segmentation channel and signal measurement channel explicitly (metadata or user declarations, never inferred from colour).
4. Preview provisional nuclei using a fixed threshold or Otsu/Yen thresholding and object-size limits (failed automatic thresholds error cleanly and never fall back silently to an arbitrary number).
5. Inspect the computed raw-pixel metrics: signed background-corrected signal sum (`sum(signal in focus) − focus_pixels × background_estimate` using the selected median or mean background estimator), accepted nucleus count, signal per nucleus, and saturation pixel fractions. If automatic nuclei are unsuitable, supply reviewed point marks on the same plane or an explicit reviewed manual count (measuring signal over the full reviewed focus region divided by the human count).
6. Choose **Save exploratory** to keep the unapproved preview, or **Approve & save** (requiring a reviewer name, fixed threshold or reviewed manual count, and valid focus/background regions) to record approval of channel identity, acquisition comparability, focus, nuclei, background, and saturation. Any edit to channels, regions, masks, or settings invalidates the preview.

> **Assay interpretation:** Signal per nucleus is a field-level proxy, not per-cell membrane intensity or absolute receptor abundance. Background subtraction does not establish a positivity cutoff or remove all nonspecific signal. Document controls, acquisition comparability, independent replicates, and normalization references in your study protocol.

### Inspect spatial gene expression

Open the section’s `tissue_hires_image.png` in the study. Under **Analyze → Spatial expression → Import section**, enter its Space Ranger version, library ID, section and sample. Choose the matching `spatial` folder and filtered feature-barcode H5 matrix. The current profile supports 10x Visium CytAssist FFPE Gene Expression with Space Ranger 2. The operator identifies files from the same acquisition. Loci checks their fingerprints, matrix identity, barcodes and image geometry. [Space Ranger outputs and QA fixtures](BUILDING.md#verify-cytassist-spatial-expression-and-saved-cells-access)

Search by gene symbol or load a feature ID. Click a spot or enter its barcode to read the original integer UMI count. A measured zero means the feature was present in the filtered assay and had zero counts at that spot. An excluded position has no filtered-assay measurement. A missing feature, unknown barcode or disconnected original is reported separately.

Import a second section and choose **Compare registered images** to view the same gene over both H&E images. Pan, zoom or inspect a spot in either pane. Each section has its own image coordinates and can reuse barcode strings at different tissue positions. Choose a shared colour maximum to put both overlays on the same scale. Each spot readout includes the original integer UMI count.

Choose **UMI per 10,000 spot GEX UMIs** for a descriptive linear overlay in the active image or split comparison. The value is 10,000 times the selected gene’s UMI count divided by the sum over all Gene Expression features in that spot’s original filtered matrix. Each section uses its own matrix. A measured zero gene count displays as zero when the denominator is positive. A magenta outline marks an undefined ratio at a spot with zero library size. Inspection shows the spot total alongside the original count and ratio. Section summaries retain raw UMI units.

The factor of 10,000 sets a reporting unit. The display uses the library-size scaling step without a logarithm, pseudocount or imputation. Spatial library size can reflect cell density and tissue region as well as technical variation. The two section views support descriptive inspection only. [Counting and normalization references](CYTASSIST_RESOURCES.md#coordinates-and-expression-units)

To measure a tissue region, use **Annotate regions** to draw and save a rectangle or polygon on the section's H&E image. Return to **Spatial expression**, reload the regions and select the annotation and gene. Loci includes spots whose centres lie inside or on the boundary. The summary gives the raw UMI sum, measured positive and zero spot counts, and excluded positions separately. **Export region counts…** saves the observations with their section, feature, coordinate mapping and annotation revision.

Choose **Save spatial view** to keep the selected section, comparison, feature, spot and display settings with the study. Reopen **Spatial expression** to return to that selection. Keep the original image, matrix, positions and scale factors available locally. **Save study as** makes a linked copy.

If one registered section’s acquisition folder moves, select the section under **Spatial expression** and choose **Preview moved acquisition folder**. Select the acquisition root containing the filtered H5 and a `spatial` subfolder containing the hires PNG, positions CSV and scale-factors JSON. A flat folder containing the four files also works. Matching uses the original SHA-256 for each role and accepts renamed files with the same extension. The preview shows each role as matched, changed, missing or unreadable. All four originals must match before **Apply spatial relink** is available. Apply verifies the files again and updates the private locations together. The saved view and spot counts stay tied to the same section and image identities. If a file changes after preview or another operation updates the registered locations, preview the folder again. The acquisition folder must be outside the study.

In **Annotate**, save a rectangle or simple polygon on the section's registered H&E image. Return to **Analyze → Spatial expression**, load a feature, and select the annotation under **Tissue region counts**. A spot is included when its centre in hires-image pixels lies inside the region or on its boundary. The card reports positive, measured-zero and excluded positions separately, plus the total raw UMI count and the number of positions outside the region. An empty region and a feature missing from the matrix have distinct states.

Use **Export region counts** to save JSON for the exact annotation revision, feature and section, including the spot rows and source hashes. Editing the annotations requires selecting the current region again before export. These counts describe the selected capture spots and supply no cell counts or physical-area calibration.

The profile supports up to 32,768 features, 6,000 capture positions and 32 million stored sparse entries, subject to the file, chunk and buffer limits. **Cancel CytAssist import** requests rollback while the import is pending. If publication has already committed, Loci reports the completed import. Switching features or sections cancels superseded reads. [Detailed limits and cancellation](CYTASSIST_RESOURCES.md)

## Medical, temporal, and registration work

### Medical research sources

Loci imports documented scalar subsets of NIfTI, NRRD, and explicitly selected conventional CT/MR DICOM series with declared geometry. Choose **Open as → Medical research**, inspect **Image info** (orientation/frame, units, and calibration), and use **Window** and **Level** for viewing. Confirm displayed geometry before opening **Explore in 3D** or MPR. Loci makes no de-identification, diagnostic, clinical-preset, or clinical-performance claim.

### Track over time

If there are no labeled results yet, **Segment & measure** opens the analysis tools for the current frame. Save results at two or more time points, then return here. If a movie does not meet an OrganoidTracker input requirement, expand **OrganoidTracker positions** or **OrganoidTracker lineage** for details. Saved positions and graphs stay visible.

To inspect a published or locally generated OrganoidTracker v1 graph, choose **Analyze → Track over time → OrganoidTracker lineage** with its calibrated 3D OME-TIFF movie. Select the matching `.aut` file, then choose **Review lineage tree**. Follow a family on its actual time axis, visit both ends of a link on the image, correct a division and export the full history. The [lineage guide](ORGANOIDTRACKER.md) explains supported clocks, gap handling and revision-bound assistant access.

To find nuclear centers in a calibrated 3D organoid movie, open **Model Zoo → OrganoidTracker 2.0 → Detect nuclear positions**. Select the nuclear channel, time point and region, then choose **Preview positions**. Inspect the marked section and choose **Save positions** to keep the coordinates and original fluorescence at each center. After reopening, choose **Open saved positions** and select a row to return to that nucleus. [Model setup and supported sampling](MODEL_LIBRARY.md#organoidtracker-20)

Select the target Time frame in **Image & channels** and create or select exact timed result revisions. Open **Analyze → Track over time** to link objects across timepoints and review ambiguous associations before publishing. Tracking records preserve selected timepoints and settings; repeated frames, planes, patches, or objects do not become independent biological samples simply by being numerous. See [assay measurements](ASSAY_MEASUREMENTS.md).

### Register and resample

Open **Analyze → Register & resample** when an explicit transform or resampling grid is required. Inspect source geometry and compatibility first. Registration and resampling create explicit derived state with recorded transforms and grids—they never silently replace an original source or establish biological correspondence. See [registration](REGISTRATION.md).

## Review, batch, and export results

### Find an earlier result

Choose the magnifying glass beside **Layers & results**, or press **⌘ Shift F** on Mac or **Ctrl Shift F** on Windows. Search across the study or restrict the list to the current image. For example, enter a filename fragment and `watershed`, then choose **Reviewed**. Every search word must match. Results are in reverse save order, up to 50 per page.

- Search by image name, method, result kind, saved date (`YYYY-MM-DD`), image ID, result ID or part of the revision hash. **Record** shows the complete identifiers and saved timestamp. Check the revision when two runs look alike.
- From the search field, press **Down** to move into the list. Use the arrow keys or **Home** and **End** to move between results. Press **Enter** on the result to inspect it. **Escape** closes search.
- For a result removed from the working list, choose **Cleared results**. Select the row, check **Record**, then choose **Restore result**. If its image is closed, Loci offers to reopen the image and restore the result together. **Undo** reverses that change. **Manage images & results** also lists closed images and cleared results in pages.
- If a saved revision, review or working list changes during paging, refresh the search. A result can still be found while the original image drive is disconnected. To inspect original pixels, reconnect the drive or relink the matching file.

Search reads saved metadata. It does not inspect the values in a measurement table, rerun a method, or change any review.

### Inspect provenance, review, and export one result

For sources with more than 50 results, use **Previous** and **Next** in **Layers & results** or **Review & export**. The newest page opens by default, and selecting an exact revision brings its page into view. Open the selected result to verify its object table or image data. Open a saved annotation agreement to retrieve metrics for that exact revision. If an artifact is missing or corrupt, the history entry can still be visible and the relevant detail read reports the failure. [Saved result history](RESULT_HISTORY.md)

Open **Results → Review & export** to inspect ordinary results in **Review**:

- **Quantitative summaries:** Pooled mean and range require homogeneous metric fields, declared measurement kinds, and compatible units across rows. Mixed units (such as µm and pixels), mixed kinds (area vs. volume), or declared-versus-unspecified metadata withhold pooled statistics with an explicit explanation while keeping individual rows, selection, and review/export controls usable. Non-finite or missing values are excluded rather than treated as zero (with exclusions disclosed), missing units are labelled unspecified, and partial preview coverage is stated clearly (use **Statistics & objects** for the full population).
- **Analysis details & CLI replay:** Expand **Analysis details** to inspect method, segmentation/measurement channels, measurement basis, region, recorded settings, parent steps, and **Technical record**. Use **Copy analysis request** to copy the verified request, or **Copy CLI recipe JSON** (available on eligible original native 2D CPU Components results) with the inline **Run from CLI** instructions to replay in a saved study via the `loci` CLI. Expand **Technical identity** for the full result ID and revision hash.
- **Review authority:** Choose **Mark reviewed** only after human assessment of that exact revision. Review history distinguishes researcher decisions from explicitly delegated agent reviews (with reason and coverage); a researcher can supersede an agent decision while retaining the prior event, and any label edit creates a new unreviewed revision. Review is an assessment record, not independent validation.
- **Exporting scientific data:** Under **Export**, choose **Export result** to write the scientific package (arrays, labels where applicable, measurements, method/provenance records, review state, and integrity hashes—distinct from a rendered picture). Use **Export scientific data** for interoperable tables and Python/R reader scripts; editable export choices persist across panel navigation, while reopening the panel requires a fresh preview. Large indexed results use their dedicated inspector and export workspace. See [scientific data packages](SCIENTIFIC_DATA_EXPORT.md).

### Explore object populations and spatial density

- **Statistics & objects** (**Results → Statistics & objects**): Explore the full object population with linked tables, charts, and canvas selection. **Go to object label** jumps to an exact label in the current filtered order; **Previous object**, **Next object**, and table arrow keys step across pages without moving the image camera until you choose **Locate selected object**. See [object populations](OBJECT_POPULATIONS.md).
- **External labels and correction effects:** Adopt verified external label masks onto a native source plane ([external labels](EXTERNAL_LABELS.md)), then from a corrected revision choose **Show experiment effect** to compare direct parent and child revisions using the existing object-size endpoint and assigned biological replicates ([correction effects](CORRECTION_EFFECTS.md)).
- **Spatial donor density** (**Results → Spatial donor density**): Pool exact tissue-distance band results within declared donors and compare conditions while retaining counts, sampled areas, and exclusions. See [tissue distance bands](SPATIAL_DISTANCE_BANDS.md) and [spatial donor density](SPATIAL_DONOR_DENSITY.md).

### Organize studies, compare intensity, and export batches

Open **Results → Study & batch** for **Samples**, **Cells**, **Intensity**, **Batch**, **Storage** and, when available, **Corrections**. **Focus study** expands the workspace. **Show image** brings the canvas back alongside it.

In **Cells**, select one reviewed segmentation per sample-assigned field. Choose
the stored raw channel mean and compartment, identify the shared channel and
acquisition conditions, and explain why the fields can be compared. A saved
table keeps these choices and the original result revisions. This version
accepts up to 100 fields and 50,000 objects from dense results. A recorded zero,
an explicit null and a measurement absent from an object have distinct entries.

Choose **Locate in image** to inspect a row on its source overlay. Selecting an
object in the image locates its row, even on a different page. Label numbers can
repeat between fields. Each row carries its own source, result revision and
label. After correcting a mask, review the new revision and create another
table to compare it with the saved observations.

- **Samples:** Search image or sample names in **Sources & samples**, filter by condition, replicate, or metadata/result state, expand a source's **Results** to **Inspect result** (with **Technical result identity**), or choose **Edit metadata**. Missing required metadata and an optional unassigned replicate are tracked separately; neither implies automatic readiness.
- **Intensity:** Compare saved raw mean intensities while preserving image and biological replicate grouping. Long decimals with an **≈** disclosure open via pointer or keyboard to show the exact stored spelling; calculations and exports always keep full precision. See [sample sheets and intensity](EXPERIMENT_INTENSITY.md).
- **Provisional review package** (**Batch**): Select exact revisions, name the package, and choose **Export review package**. Supported whole native `uint8` RGB planes up to 16 megapixels write `counts.csv`, a provenance manifest, and native-resolution boundary-outline PNGs preserving relative paths (source pixels outside recoloured boundaries stay untouched). Pending results may be included without marking them reviewed. Choose a filesystem supporting atomic no-replace publication (such as APFS; exFAT on macOS is unsupported).
- **Reviewed batch & portable exports** (**Batch**): After every intended result is reviewed, export reviewed bundles, reviewed bundles plus a summary CSV, or **Summary CSV only** (count CSV and manifest without image/label bundles). Loci validates exact revisions and destination names before writing. Portable study export (**Results → Import & share results**) retains derived records while omitting private source paths; source-dependent work after import requires exact local relinking.

In **Intensity** and **Export scientific data → Choose study results**, large
lists show 50 revisions per page. Selections persist across pages. Duplicate
names are numbered across the entire list. If an exact revision becomes
unavailable, restore it or choose **Clear unavailable revisions** and check
your selection before continuing.

### Inspect study storage

Open **Results → Study & batch → Storage** in a native study. **Study folder** shows the sum of the lengths of regular files under the active study. It includes portable CytAssist originals, derived arrays and tiles, separate result object indexes, the study database and its journals, model packages stored in the study, remote retrieval files, known staging namespaces, and other files. The database contains the CytAssist sparse index and job records. **Shared app models**, app-wide recovery storage, sibling files and exports outside the study folder are outside this inventory.

Use **Registered external inputs** to see the recorded sizes of linked inputs, including offline registrations. Each registration contributes its recorded size. An external image registered more than once may contribute more than once. Legacy linked CytAssist studies can lack recorded sizes for the count matrix, tissue positions and scale factors. An applied exact CytAssist relink records those sizes for future inventories. For a medical series split across locations inside and outside the study, the external share is unknown.

Expand the largest items to see source or section labels and exact IDs. **Largest saved result references** sums the declared encoded sizes of unique arrays, tiles and object indexes within each result. Multiple revisions can reference the same stored file, and these declared sizes can include unavailable artifacts. The observed study total counts each directory entry once. Separate hard-linked names each contribute their file length, so this number cannot tell you how much disk space a deletion would recover.

**Saved result files** counts each array, tile or object index once across
all saved results. It compares recorded filenames and byte lengths with the
folder. A match does not verify file contents. Missing files and size
differences appear separately. Leave files outside saved results in place,
as a job or another study record may still use them. If a scan is incomplete
or records conflict, Loci withholds the comparison. Finish any active writes
and refresh before investigating further.

Choose **Refresh storage** after a job or file operation. The report reflects a bounded live scan. It skips linked, inaccessible and off-device entries and labels partial scans. The inventory reads file metadata and the study's database. It leaves original images, arrays, remote retrieval, and recovery files intact.

The equivalent local command is `loci storage --project "/absolute/path/to/study.loci-study"`. Add `--json` for the report schema. The scan uses directory descriptors on macOS and Linux. The Windows implementation is restricted to fixed local NTFS drives with a direct drive letter. If a writer has the database open, finish the operation and refresh. For an optional packaged check on a rebuilt macOS candidate, add `LOCI_QA_CHECK_STORAGE=1` to the generated first-study journey. [First-study fixture and harness](workflows/FIRST_STUDY.md#source-provenance-and-reuse)

## Export rendered figures

Open **View → Image & channels → Export rendered image** to export the current visual display (selected plane or Z projection, channel appearance, and display provenance). Rendered figures never export original pixel values or annotation overlays.

| Format | Available extent | Output meaning |
| --- | --- | --- |
| **8-bit PNG** | **Whole image** (up to 1024 px) or **Analysis region** (source pixels, up to 2048 × 2048 px) | Rendered 8-bit RGB display image with rendering provenance |
| **16-bit TIFF** | **Whole selected plane** (full resolution) or **Analysis region** (source pixels) | Rendered 16-bit RGB display image with rendering provenance |

- **Resolution (DPI):** Enter a whole number from `72` to `1200` (initial default `300`, configurable in **Settings → Saving & export**). DPI sets output metadata and print layout—never source resolution or detail.
- **Grayscale channels and merge.** Show at least two scalar channels, then choose a row or column under **Layout**. Each grayscale panel shows the same field and uses its channel’s display window. Check the panel names before export. **Invert grayscale panels** gives dark signal on white and leaves the merge in its original colors. [Channel figure guide](CHANNEL_FIGURES.md)
- **Scale bar & channel legend:** Enable **Include calibrated scale bar** when trustworthy physical X/Y geometry is declared (unavailable for RGBA or uncalibrated sources). Enable **Include channel legend** for visible scalar channels and enter clear user labels. Both sit in a dedicated footer outside source pixels—they are not burned over image data or treated as vector annotations.

> **Choose the right artifact:** Use **Export result** or **Export scientific data** for downstream arrays, labels, measurements, and provenance; use annotation interchange for vector ROIs; use **Export rendered image** only for presentation figures. Never substitute a display figure for raw-value scientific data.

## Settings, recovery, and help

### Open Settings and configure preferences

Open **Settings** from the header or the application menu, or press `⌘,` on macOS (`Ctrl+,` on Windows). Settings opens as an overlay over the current workbench. Choose a category in the sidebar or use **Search settings** to jump directly to a control; **Back** and **Forward** revisit categories. Use **Done**, the close button, or `Escape` to return to the workspace (`Escape` clears an active search first).

- **Appearance:** Choose from eight themes—**Graphite** (default), **Black** (pure black application ground and 2D image surround with neutral gray controls), **Midnight**, **Paper**, **Aurora**, **Ember**, **Lagoon**, and **FIJI**—plus interface font, control density, text size, and motion preference. Appearance persists locally across workspaces without altering source intensities, channel colours, or figure exports.
- **Viewing & help:** Toggle the viewer scale bar (shown only when usable calibration exists), overview navigator, and contextual guidance tips (which also offer **Close tip** and `Escape` dismissal).
- **Saving & export:** Configure default rendered-figure DPI (`72–1200`) and review the boundaries between rendered figures, derived results, and recoverable sessions.
- **External agents** shows the current study, grants, recent activity and any recorded expiry. Choose **Check connection** to read the local session record. This check sends no images and does not verify a provider account. Use **Open study permissions** to set up or change access in the Agent panel. Check whether a grant lets the client share previews with its provider. Following the agent changes the view only.
- **Compute** shows this computer and saved targets. Expand a target to review its resources. **Check runtime** can create private working directories over SSH. It neither transfers an image nor submits a job. A successful check does not establish queue access or available GPU memory.
- **Capabilities** lists built-in tools, readers and optional model profiles. Filter by task or model name. Choose **Check local models** to inspect installed files and runtimes. Open a profile to review its requirements before installing anything. Saved remote checks only describe the recorded target and check time.
- **User guide** opens the offline manual. Press `F1` or choose **Help → User guide**. Search for a task, read its expected result and troubleshooting step, then open the corresponding tool when an image is active. Opening a tool does not run an analysis. The Back and Forward buttons return to your reading position.

### Check for updates

Open **Settings → Updates**. You can also choose **Loci → Check for Updates…**
on Mac or **Help → Check for Updates…** on Windows. Builds 96 and 99 predate
this feature and need a manual download to get it.

**Windows packages.** If Settings shows **Open Microsoft Store**, Windows
manages this installation. That button opens the Store’s downloads and
updates page. Store installations follow the Store’s automatic update settings
and your administrator’s policy. A test or organization package needs updates
from its provider. The Windows beta uses a separate per-user installer.

For direct downloads, choose one of these channels.

- **Stable** is the default for regular releases.
- **Preview** follows the latest published test package for your platform, including beta or alpha builds.
- **Nightly** follows experimental packages as they become available. Some days may have no new build.

Choose a channel and click **Check for updates**. Loci compares the numbered
builds for your platform. If the channel is empty, it says so. Choosing a
channel leaves the installed app unchanged. Use a copy of your study when
trying an experimental build.

Checks are manual by default. **Check automatically** checks when enabled,
when Loci opens and every 24 hours while it stays open. With this option on,
a change of channel also checks the new channel. A download icon appears in
the header when a newer build is available. Checks read one public file from
GitHub. They send no study data. Your computer needs a network connection
for the check. You can keep working offline.

1. Read **Release notes** for system requirements, signing and known issues.
2. Choose **Download in browser**. Keep the original ZIP or installer.
3. Select **Verify download…** and choose the downloaded file. Loci checks
   its size and SHA-256 locally. If it differs, discard it. A match confirms
   agreement with the published file and does not verify the publisher.
4. Save your work, quit Loci and follow the release instructions for manual
   installation. Loci never launches the installer or restarts a study for you.

### Numeric editing, layout resizing, and troubleshooting

- **Numeric fields:** Display and analysis-region numbers commit on `Enter` or blur; `Escape` restores the last applied value. Analysis settings accept valid edits immediately. Empty or invalid numbers remain visible with a specific reason (never silently turning into zero) and block running or saving until fixed; choose **Restore applied numbers** to discard unfinished edits.
- **Resizable tools panel:** Drag the left divider of the tools panel to resize it, or focus the divider and use Left/Right arrows, `Home`/`End` for bounds, or double-click to reset. Its width persists locally.
- **Unavailable controls:** Read the inline prerequisite beside any disabled control. Common causes are an unsupported format subset, missing or incompatible calibration/geometry, incomplete analysis scope, absent Z/T axis, source identity mismatch, unprovisioned model/runtime, or an unreviewed result. When reporting an issue, preserve the exact error wording without sharing protected data or private filesystem paths.

## Work with external agents

For [Cellpose with an assistant](AGENT_ACCESS.md#find-cells-in-one-channel-and-measure-another), grant one checkpoint, the region, plane and inference channel. Add raw measurement channels separately. Inspect the proposed mask in Loci before approving it for saving. Record scientific review separately on the resulting revision.

Open **Analyze → Connect an assistant**. To share just one saved snapshot, use [Saved Cells table only](AGENT_ACCESS.md#read-a-saved-cells-table-with-an-assistant). Other grants remain active until you revoke them. Your assistant provider may retain information already received.

For access to images, choose **Inspect**, **Analyze**, or **Full study**, then expand **Customize permissions** to narrow scope before choosing **Grant selected access** and selecting a destination folder. Configure and start the generated local connection in your external assistant host. A prepared bundle is not an active session; the bottom status indicator reports live connection state. Source access, image disclosure, corrections, compute, review, and export always remain explicit grants.

### Follow work and edit a plan

Open the agent indicator in the bottom status bar to inspect connection state, permission mode, **Task plan**, assessments, and recent activity. Pending approval requests remain accessible from every agent section; inspect the requested operation, source, and recorded identity before approving or denying.

- **Follow agent:** Brings agent-inspected views into your workspace; turning it off leaves your view independent. Defaults for new workspaces live in **Settings → External agents** (display preferences only; they grant no access).
- **Edit a task plan:** When an external agent records a goal and steps under **Task plan**, choose **Edit plan** to update the goal, add or remove steps, or reorder them, then **Save plan** (recording changes without running anything). Edited steps reset to **Planned**, and the agent must read the new revision before continuing. If the plan changes concurrently while you edit, your draft stays visible and saving is blocked until you cancel and reload the latest plan.
- **Plans vs. execution:** Plan states are agent-reported; durable jobs and **Recorded activity** provide separate execution evidence. **Cancel plan** cancels the plan record; use **Stop job** to cancel a confirmed running job. A retained plan after disconnect requires an explicit resume from the external agent.

### Inspect evidence and review results

Open any source, result, workflow, or job link to inspect the exact recorded target (changed or missing targets never silently substitute another record). Expand **Recorded activity**, **Step evidence**, or the task record for full identities and provenance.

An **Agent assessment** records the agent's observations, stated limitations, and evidence links; it never substitutes for scientific result review. Choose **Review result** to inspect and record your decision on that exact revision. If underlying evidence changes, the assessment stays in history with a warning.

**Full study** pins the sources present at grant time (excluding later imports) and can delegate approval of exact revisions and exports to new names in the chosen folder. Delegated approvals display **Reviewed by agent** with stated reason, coverage, and authority. Marking the result reviewed in Loci records your researcher decision while retaining the prior agent event; any label correction creates a new unreviewed revision. Inspect review history before exporting. See [agent access](AGENT_ACCESS.md) for supported operations, setup, and revocation.

## Compose and reuse workflows

Open **Analyze → Workflow builder**, then expand **Composed workflows** to inspect a saved multi-step definition (an authorized assistant connection can author the initial definition). Bind exact source, prepared-preview, or result inputs, then choose **Check inputs**. Resolve every missing or incompatible binding before choosing **Run composed workflow**. A saved definition declares intended steps; each durable run records actual node states and exact outputs.

### Inspect and save a run

Select any saved run to review its steps, input bindings, and result links. Choose **Refresh run** to read current state. For desktop-owned runs, **Advance workflow** starts the next ready step and **Cancel composed run** requests cancellation; agent-owned runs remain under their recorded owner. **Open result** requires the exact revision to remain present in study history.

After a successful run, choose **Save as workflow** to retain a reusable definition. Saving a definition never implies another source is compatible or scientifically valid—bind and check inputs again for each new run.

### Continue unfinished work

For a failed or cancelled run, select **Inspect continuation** to review remaining steps, completed evidence, and required replacement inputs. **Prepare fresh run** requires native confirmation and creates a new continuation with updated bindings—it never restarts the old run, carries over an earlier agent's permissions, or starts steps automatically. Select **Advance workflow** once ready, resolving any changed evidence, incompatible replacements, or stale records first.

## Terminal workflows

Use the [Loci CLI](CLI.md) to create studies, register immutable sources, validate explicit JSON requests, inspect measured objects and durable jobs, and export reviewed exact revisions from a shell.

- **Bundled launcher:** The local macOS app ships its own CLI at `Loci.app/Contents/Resources/bin/loci` (add that directory to `PATH` to invoke `loci` directly).
- **Discover and inspect:**
  - `loci discover QUERY` searches supported operations.
  - `loci operation NAME` prints the exact invocation schema.
  - `loci examples` lists authored example requests.
  - `loci doctor` reports lightweight runtime diagnostics (it does not validate models or establish analysis readiness).
- **Replay a desktop recipe:** For an eligible original native 2D CPU Components result, open **Results → Review & export → Review → Analysis details → Copy CLI recipe JSON**, save the copied request as `recipe.json`, save the study via **Save study…** if it is still a managed session, and run it against that `.loci-study` directory with a fresh retry key.
- **Output modes:** Interactive summaries preserve complete identities and numerical precision. Piped output defaults to JSON, `--json` explicitly emits full machine receipts, and `--plain` / `--no-motion` produce control-free output. The welcome animation and optional `loci logo --animate` are strictly bounded. See the [CLI guide](CLI.md) for study paths, object queries, validation, retry keys, review/export gates, and shell completions.
