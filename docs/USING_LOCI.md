# Using Loci

Loci brings microscopy, tissue sections, 3D volumes and experimental data into one desktop workbench. Explore images, measure cells, track changes over time and compare fields across a study. Your original images stay in place.

> **Core boundaries:** Panning or zooming never crops an analysis. Adjusting display ranges, colour maps, or projections never alters raw pixels or completed measurements. Every derived result stays bound to its exact source fingerprint, geometry, settings, and review state.

### Three independent layers in Loci

| Layer | What it controls | Changes source pixels or saved results? |
| --- | --- | --- |
| **Camera** | Area and magnification currently on screen | No |
| **Display** | How source values map to colour on screen (Low/High, Gamma, Window/Level, LUTs, Z projections, sampling) | No |
| **Analysis scope & results** | Declared region, native channel/Z/T indices, method settings, labels, measurements, and reviews | Creates new immutable derived records; originals stay read-only |

### Where to go for common tasks

- **New to Loci?** Run the offline synthetic walkthrough in [First study with synthetic shapes](#first-study-with-synthetic-shapes), or orient yourself in [Read the workspace](#read-the-workspace).
- **Opening instrument data?** [Compare instrument readings](#compare-instrument-readings) and reopen a saved comparison.
- **Opening or converting images?** [Choose an input route](#choose-an-input-route) before importing. [Save and recover a study](#save-studies-and-recover-sessions) when you want to keep the derived work.
- **Inspecting 2D channels, histograms, or 3D volumes?** See [View images and set display](#view-images-and-set-display), [Use histograms deliberately](#use-histograms-deliberately), and [Inspect scalar volumes and MPR](#inspect-scalar-volumes-and-mpr).
- **Drawing ROIs, running segmentation, or quantifying assays?** See [Annotate and define analysis scope](#annotate-and-define-analysis-scope) and [Run practical analysis workflows](#run-practical-analysis-workflows).
- **Comparing fields or sharing results?** [Run a batch](#run-a-batch-across-images), [compare fields](#organize-studies-compare-intensity-and-export-batches), [export measurements](#find-and-export-results) or [save a figure](#export-rendered-figures).
- **Automating with workflows, assistants, or the CLI?** See [Compose and reuse workflows](#compose-and-reuse-workflows), [Work with external agents](#work-with-external-agents), and [Terminal workflows](#terminal-workflows).

This manual is bundled offline inside Loci. Open it anytime with `F1`, **Help → User guide**, or **Settings → User guide → Open user guide**. Use the search bar (`/` or `⌘F` / `Ctrl+F`) to find tools, shortcuts, or concepts; Back/Forward, Contents, and Previous/Next keep your place.

Use the [capability matrix](CAPABILITY_MATRIX.md#which-application-can-i-get) to check which workflows were verified on the downloadable beta and which were tested on later development builds.

## Contents

**Start here**

- [Start, save, and return](#start-save-and-return)
- [Choose an input route](#choose-an-input-route)
- [First study with synthetic shapes](#first-study-with-synthetic-shapes)
- [Compare instrument readings](#compare-instrument-readings)
- [Inspect amplification and melting traces](#inspect-amplification-and-melting-traces)
- [Inspect a plate and compare wells](#inspect-a-plate-and-compare-wells)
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

**Results & export**

- [Find and export results](#find-and-export-results)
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

- **Open instrument data** for a [summary, spectrum or matching pair](#compare-instrument-readings) or a [plate export](#inspect-a-plate-and-compare-wells).
- **Open images** for supported PNG/JPEG, TIFF/OME-TIFF/BigTIFF, modern HDF5 IMS, Aperio SVS, Hamamatsu NDPI and scalar NIfTI/NRRD. Use **Open OME-Zarr store** for a local OME-NGFF 0.4 / Zarr v2 store, or **Open DICOM series** for a supported conventional CT or MR series. Check the [reader matrix](CAPABILITY_MATRIX.md#source-and-pixel-contracts) for series, codecs, dimensionality and platform evidence.
- **Open images** for one [Leica LIF or Zeiss CZI acquisition](#browse-a-microscope-acquisition) or a supported [Leica emission scan](#inspect-a-leica-emission-scan).
- **Convert image format → Vendor file** for a standalone scalar CZI, ND2 or LIF with a supported Bio-Formats and Java setup. For linked VSI/ETS or a format variant outside the listed routes, use a reader that can open the complete acquisition and export OME-TIFF. Keep any original companion files with the acquisition. [Vendor conversion steps](#convert-vendor-files-bio-formats)
- Choose **Convert image format → Study image** to [copy a linked scalar series](#convert-study-images-to-ome-tiff-or-ome-zarr) as OME-TIFF or OME-Zarr. Use **Results → Details & export** for [labels and measurements](#find-and-export-results). To keep display colours, projections and scale bars, [export a rendered image](#export-rendered-figures) in **View → Image & channels**.

After opening, check the intended series, T/C/Z selection and declared pixel or
voxel spacing in **Images** and **Image & channels** before defining an
analysis region. When sample spacing is unavailable, report results in pixel
or voxel units. If opening fails, check the reported variant, metadata or
decode limit. A multiscale overview can help you locate a smaller analysis
region in a supported large image. For a route that budgets the complete
decode, a smaller region does not lower that initial requirement.

### Open images, folders, and stores

1. Under **Open data** on the opening screen, choose **Open images** (`⌘O` / `Ctrl+O`) or drag local items onto the window. Inside an open study, use **Add images…** in the header (`⌘O` / `Ctrl+O`) or drag items onto the workspace.
   - A **single dropped item** can be a supported image, an ordinary image folder, an OME-Zarr store, a `.loci-study` directory, or a legacy `.loci-project` file.
   - Drop instrument exports separately from images. Loci checks a single CSV, TSV or TXT file or a pair from one run.
   - A **multi-image drop** accepts supported image files only.
   - Loci validates the entire selection before modifying the study, so an invalid or unsafe item never leaves a partial import.
2. For nested directories, use **Open folder** (`⌘⇧O` / `Ctrl+Shift+O`) from the opening screen, header **File** menu, or native **File** menu. Existing published `_loci` bundles are excluded automatically. For a volume stack, choose **Open image in 3D…** directly from **Open data** or the header **File** menu.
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

- **Save a named study:** Choose the **Save study** button in the header, **File → Save as study…** in the header menu, or native **File → Save study…** (`⌘S` / `Ctrl+S`). Loci writes a `.loci-study` snapshot without copying or altering original source files, and resumes the exact selected object measurement in the saved copy when source bindings match.
- **Keep originals accessible:** Reopening a study can require the original source files to remain reachable.
- **Reopen recent work** from the opening screen or **File → Recent work**. The time shows the last session activity in Loci. If a drive is disconnected, use **Locate study** to find the saved folder. **Open earlier local copy** appears when Loci has a separate autosaved copy. It can lack changes made since the original save. Check the results and use **Save study** to keep the copy in a new location.
- **Relink a moved source:** If a study or source file has moved, follow the recovery prompt or choose **Relink exact source** in the unavailable-source banner. Relinking checks the original source identity and rejects a different file at a familiar path.
- **Discard a managed session:** Discarding affects only Loci's derived session state and offers immediate **Undo**; it never deletes source images.

If **Recent work** cannot be read, restore access to the application data folder and choose **Retry Recent work**. If a recent study has moved or its database is unavailable, you can reopen it after restoring the folder. Loci keeps the previous study selected until the requested study opens successfully.

If **Save as study…** runs out of disk space, free space or choose another drive and retry. If the worker stops before confirming the save, the original stays open. Check the destination first. Use **Open study** to inspect an existing copy, or retry the save if there is no copy.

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

RGB and indexed-colour images, whole slides, and medical series have separate export workflows. To export segmentation labels from a result, use **Results → Details & export**. The [capability matrix](CAPABILITY_MATRIX.md) lists the supported operations for each source type.

### Browse a microscope acquisition

Choose **Open images** or drop one supported LIF or CZI onto Loci. You can
inspect the fields before starting a study. Select a thumbnail or enter a
series number. Change channel, Z or frame to inspect an individual plane.
The cursor shows the zero-based coordinates and value of the sampled pixel.
A preview can skip fine structures. Click a feature or choose **Pixel detail**
to inspect up to 160 × 160 original pixels. Click the small overview to move
the crop, or focus it and use the arrow keys. Hold Shift for single-pixel steps
and press Enter to centre it. If the detail is faint, select **Local contrast**
to set white from the brightest pixel in the visible crop or comparable pair.
The display range updates as you move. Pixel readings stay unchanged.
Open the series for quantitative measurements.

**Compare series** holds the first field beside a second. Select other fields
on the left to change the second view. The previews share channel, Z and frame
indices where available. Fields of the same pixel type share a displayed
range from zero to the larger sampled maximum. This helps spot changes in
signal but cannot account for different labels, gain, exposure or pixel size.
Thumbnails always use their own range. When both fields have XY calibration,
**Match physical scale** shows the same distance at the same size. Move each
detail independently to compare features in different parts of the fields.
This does not register the images.

**Open series** adds just the chosen field. The first open uses the selected
plane. An existing study view keeps its saved settings. Open the same file
again to add another field. Keep the original file available for both.

The native reader handles packed 8- and 16-bit Leica LIF v2 planes and
single-file Zeiss CZI scenes with unsigned 8- or
16-bit values. A CZI can contain raw, Zstd0, Zstd1 or supported LZW data.
Adjacent CZI tiles must cover the field exactly once. Leica tiles remain
individual fields. For other layouts, including overlapping mosaics, try
[Vendor file](#convert-vendor-files-bio-formats).

From the local CLI, list the series first. Use the one-based series number
to import a selected field into an existing study.

```sh
loci acquisition field.lif --json
loci import --project "$PWD/survey.loci-study" --series 3 field.lif --json
```

### Inspect a Leica emission scan

From the start screen, choose **Open images** and select one
[compatible Leica LIF scan](VENDOR_CONVERSION.md#leica-emission-scans).
You can also search for **Leica** in a study and choose **Open vendor file**.
The first view shows the band with the highest mean across the field.

Move across the trace to see each band. Click to keep one selected or use
the arrow keys. Drag a box on the image to measure that area across the
scan. **Area coordinates** lets you enter an exact rectangle from the top
left, starting at zero. The band stays selected when you change the area.

Choose **Compare regions** to see A and B together. Select the strongest
detector interval in either row to inspect the corresponding image. If a
separate area represents background in both regions, choose **Background**,
draw it outside A and B, then switch between **Raw** and **Minus background**.
Loci subtracts the background mean for each band and keeps negative values.
If several bands share the maximum, choose **Next** to inspect each one.

**Copy table** copies every band as tab-separated values with its detector
interval, raw mean, sum, minimum, maximum and count at the digital ceiling.
Each row includes the file fingerprint, rectangle and pixel count. Copy
before closing if you need the readings later. Preview measurements are
temporary. Overlapping bands share wavelengths, so adding their readings
can count the same wavelength range twice.

### Separate two reference signals

In **Compare regions**, choose two separate areas A and B that represent
the spectra you want to compare. Choose a third area for the shared
**Background**. On a supported scan with at least three bands, choose
**Unmix field**. The fit always subtracts background, even when you were
viewing the raw traces.

- **A + B** shows the fitted contributions in cyan and amber. Select **A**
  or **B** to compare the maps in greyscale on the same scale.
- Drag a rectangle to compare its measured and fitted spectra. **RMS error**
  shows where the two references explain the signal poorly. Select
  **Inspect largest error** to see the original band with the largest
  root mean square error in that area. Red pixels on maps were excluded
  because at least one band reached the digital ceiling.
- **Export maps** saves full-field TIFFs and the selected area's spectra
  together. Choose an unused ZIP filename. Use **Edit references** to
  return to the original regions or save the comparison TSV.

A and B show relative contributions in detector counts.
Two mixed regions can fit a field well without identifying the dyes.
For that question use independently verified controls with matching settings.

### Convert vendor files (Bio-Formats)

For standalone proprietary vendor microscopy files (`.czi`, `.lif`, or `.nd2`), Loci provides an optional local conversion boundary backed by an explicitly supplied Bio-Formats runtime.

1. Open **View → Import & conversion → Convert image format → Vendor file**. From the opening screen, choose **Convert vendor images** and create a destination study.
2. Select the source file, the official Bio-Formats `8.5.0` `bioformats_package.jar`, and your local Java executable. For whole series or C/Z/T ranges, choose the `java` executable from a **JDK 11 or later**. Loci checks the supplied JAR and executable before running the reader.
3. Inspect the series dimensions, channels, and spacing, then choose **Whole series**, **Selected C/Z/T range**, or **Single plane**. C/Z/T ranges in the UI are zero-based and **inclusive** on both endpoints. Optional **Crop XY** applies one source-pixel rectangle across all selected planes.
4. Review the output preview and **Resource limits** (Java heap, timeout, and output cap up to **1 GiB**; stacks are capped at **4,096 planes**, and each plane is capped at 512 MiB).
5. Choose a new destination folder outside the study. Loci writes `image.ome.tif` and `provenance.json`, verifies the decoded scalar pixels against the pinned Bio-Formats reader, and imports the converted result as a derived study image (retained under **Study conversions**).

If a CZI opens on Mac but conversion reports **JPEG-XR**, the decoder in this Bio-Formats package needs x86-64 Java. Choose the image again and select a compatible x86-64 JDK. On Apple silicon this requires Rosetta. You can also convert the required series to OME-TIFF with a trusted reader and check the axes and calibration after opening it.

For exact JAR hashes, JVM codec notes, and CLI/Python details, see [vendor conversion](VENDOR_CONVERSION.md) and the [capability matrix](CAPABILITY_MATRIX.md).

## First study with synthetic shapes

Use the built-in synthetic fixture to practice inspection, segmentation, label correction, review, and export completely offline before working on experimental data.

> **Practice fixture boundary:** **Try a synthetic example** creates a 256 × 256 scalar image with three authored rectangles and 0.5 µm X/Y spacing. It is geometric practice, not biological cells or validation evidence, and no analysis or human review is prefilled.

### Walkthrough steps

1. **Create the study:** Choose **Try a synthetic example** on the opening screen.
2. **Run a classical recipe:** Open **Analyze → Segment & measure**, confirm **Whole image** (256 × 256 px, Channel 1, Z 1, T 1 at native level 0; exact zero-based bounds are also in **View → Image & channels → Analysis region**), then choose **Segment with → Classical methods**, **Components**, **Threshold** `50`, **Above threshold**, and **Minimum object area** `1`. Confirm **Raw measurement channels** includes `1: Synthetic scalar intensity`, leave preprocessing empty and **Exclude border objects** unchecked, then choose **Run recipe**.
3. **Check the expected objects:** Open **Results → Statistics & objects** (the default **Results** view for object results, or use the **Statistics & objects** button below the recipe) to inspect the linked table, plots, and label overlay. Expect 3 objects:

   | Object | Pixel count | Calibrated area | Mean scalar intensity |
   | --- | --- | --- | --- |
   | Object 1 | 320 px | 80 µm² | 100 |
   | Object 2 | 768 px | 192 µm² | 150 |
   | Object 3 | 512 px | 128 µm² | 200 |

4. **Export a table.** Expand **Expected example results** to compare the reference values with your measurements. Choose **Export table**, keep **Provisional data** and choose **Export data package…**. The original result keeps its status.
5. **Try a correction.** In **Annotate → Edit labels & ROIs**, delete label 1. Toggle **Undo revision** and **Redo revision** to compare the three-object parent with the two-object revision. The table you exported still describes the three objects.
6. **Save and reopen.** Choose **Save study** in the header or **File → Save as study…**. Reopen through **Recent work** or **Open study**. To include corrected labels in a reviewed bundle, inspect the new revision and follow [Save the full result bundle](#inspect-provenance-review-and-export-one-result).

The synthetic source file stays in a separate app-owned directory if its managed session is discarded. Because **Save as study…** preserves the source binding without copying source bytes, keep a copy of the source if you move the study or remove the app profile.

For independent fixture geometry, coordinate conventions, and provenance, see the [first-study reference](workflows/FIRST_STUDY.md). The **Measure three rectangles** guide shows the example settings beside the analysis controls. It leaves input choices, execution and review to you.

## Read the workspace

### Layout and navigation

- **Left rail — Images, then Layers & results:** Switch between **Folder tree** for nested imports and **Flat list** for a plain list. **Find images or folders** filters by relative path; **Reveal current image** clears the search and expands ancestors. The header path breadcrumb shows relative location without exposing the host filesystem prefix. Use arrow keys to move through the tree, `Enter` to open an image, and `Space` to select images. In **Study & batch → Batch**, selecting a folder includes its descendant images—check the selected count before running.
- **Layers & results:** Select **Original image** to inspect the raw source display, or select a specific result row to inspect that exact derived revision. Rows display method names, object counts, and review states, adding creation-time or sequence labels when similar results need disambiguation. Open **Results → Details & export → Details → Technical identity** for the full result ID and revision hash.
- **Centre stage:** Displays the 2D image, A/B comparison, or 3D/MPR volume viewport.
- The **right inspector** remembers the last tool you used in each group. Open the tool name in **Analyze** to see six groups of methods together. Move between sections with the left and right arrows, then press `Enter` to choose a tool. The browser closes as soon as you choose, leaving the image and the controls you need.
- **System usage** sits at the right end of the bottom bar on Mac and Windows. Hover over the three small bars to see CPU, memory and disk use, or click to keep the readings open. With the button focused, press `Enter` to open it and `Esc` to close it. CPU and memory cover the whole computer. Disk shows used and total space on the drive that holds Loci’s local app data. If you save a study on another drive, check free space there separately. A dash means a reading is pending or unavailable.

### Workspace tools at a glance

In **View → Image & channels**, the shortcut beside **Image info** follows what you have open: **Draw & measure** on a single plane, **Track over time** on a time series, **Statistics & objects** on a selected object result, or **Details & export** on other selected results. Each opens the tool and leaves the next step to you. Choosing **Open as** gives you the actions for that presentation instead. Opening **Results** (`⌘4` / `Ctrl+4`) leads with **Statistics & objects** when an object result is selected, and otherwise opens **Details & export**. All four tool groups stay available.

| Group | Primary tools | Additional & advanced routes |
| --- | --- | --- |
| **View** (`⌘1`) | **Image & channels** | *Import & conversion:* **Convert image format** |
| **Annotate** (`⌘2`) | **Draw & measure**, **Epidermal thickness**, **Edit labels & ROIs** | — |
| **Analyze** (`⌘3`) | **Segment & measure** (with **Model Zoo…** and **Reusable methods → Train & adapt…**), **Preprocess**, **Workflow builder**, **Use a model**, **Epidermis model**, **Fluorescence & field assay**, **Nuclear & cell shape**, **Track over time**, **Wound closure**, **Register & resample** | *Connections:* **Connect an assistant**, **Remote compute** |
| **Results** (`⌘4`) | **Statistics & objects**, **Details & export**, **Spatial donor density**, **Study & batch** | *Portable results:* **Import & share results** |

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

The navigation strip docks above or below the image (combining dimensions, sampling readout, and scale bar on one bottom strip in single-image view, while keeping the scale bar outside source pixels). Large images display a bounded overview first and stream finer tiles progressively; the optional navigator shows the full extent and current viewport.

### Z stacks, time series, and loading controls

Use the **Z** and **Time** sliders whenever the source declares depth or time axes. Choose **Play** to step through a time series, and pause playback before opening a plane histogram.

For multi-Z scalar data, the **View** selector switches between **Single plane**, **Maximum projection**, and **Mean projection**. A projection is an explicit display summary over the shown Z range—it is not a raw plane and must not be treated as a 3D object count or measurement.

During rapid Z or Time scrubbing, Loci can show a smaller XY preview based on measured response time and refine once movement stops, without changing the selected native plane or analysis resolution. While a previous plane remains on screen, the status bar identifies both displayed and requested planes and pauses drawing until the requested plane paints. **Stop loading** cancels pending view work without interrupting other views (an active decode may finish); **Retry view** resumes after a stop or error.

The Z and Time sliders stay accessible inside **Annotate** for plane-by-plane drawing. Unfinished drafts are retained separately in memory by source identity, Z/T plane, and drawing tool (up to 128 unfinished drafts; Loci prompts you to save or clear an older draft rather than silently dropping it). Drafts are session-only, clear when opening another study, and are not saved until you explicitly save them; use **Clear draft** to discard the active draft.

### Scalar channels, RGB, and medical windows

Use the eye beside each scalar channel above the image to change visibility.
Choose the channel name to adjust its range, gamma, colour, opacity or **Solo**
state. When space is limited, open **Display channels**. **Full display
options** takes you to **View → Image & channels**.

- **Auto** fits the channel limits to a sample across the selected T and Z
  plane. **Auto range** acts on one scalar channel. Panning, zooming and
  selecting an analysis region leave this sample unchanged.
- **Undo Auto** restores the previous limits. Manual edits to the limits
  replace the automatic setting.
- Press and hold **Hold for default levels** with the pointer, Space or Enter
  to compare the default range and gamma. The same channels, colours and
  opacity stay in place. Release to restore the working view.
- **Reset display** restores the full source defaults.
- **Window & Level** expresses a scalar range as width and midpoint. It is
  available for declared medical sources or **Open as → Medical research**.
  It changes the display only.

Interleaved RGB and RGBA images share one **Image tone** curve. Adjust
**Black point**, **White point** and **Gamma**. A valid embedded ICC profile
is applied once to the display copy. R, G and B are stored colour components.
Use the original scalar acquisition for separate biological channels.

RGB **Auto** uses one shared range and caps the linear contrast increase at
2×. It ignores fully transparent pixels. If the sample has no visible pixels
or all three trimmed ranges are flat, it keeps the full input range. The
clipping count reports sampled visible pixels outside the proposed range in
at least one component. Check the image and histogram before exporting.
Saved views preserve the resolved settings.

For scalar sources with at least three channels, **Image info → RGB plane mapping** lets you assign three distinct scalar planes to display Red, Green, and Blue. Choose **Apply RGB mapping** for an explicit visual composite and **Restore source composite** to revert. Analysis continues to read the original scalar channels.

### Move panels into their own windows

With Loci in a window, grab the dotted handle beside **Detach** or the empty part of its heading. Drag beyond the workbench edge and release to open a native window there. Bring the pointer back inside before releasing, or press `Escape`, to cancel. You can also click the control or focus it with `Tab` and press `Enter` or `Space`.

- **Images** opens a separate study navigator. Search, change images, select a range or reorder the list there. Widen it to see available metadata alongside the list. The main window keeps **Layers & results** and the commands for adding or removing images. **Focus Images** brings the navigator forward. **Dock Images** or its close button returns the list to the sidebar.
- **Display** and **Preprocess** can each open beside the original 2D image. The navigator and one of these inspectors can share the same study. Use the inspector’s **Dock** button to return its controls.
- **Detach image** on the image toolbar moves the viewer itself into a native window. In the Agent workspace, the **Pop out** control or the **Agent workspace** heading opens the session in its own window.

### Detach the Display inspector

Select an image in **Images**, choose **Layers & results → Original image**, then open **View → Image & channels**. Click the six-dot **Detach Display** handle next to tool search or drag it outside the window. The image stays in the main workspace. To move the image itself, see [Independent image windows](#independent-image-windows). Move the **Loci — Display** window by its title bar, or click **Focus Display** above the canvas to bring it forward. The name under **Display** identifies the one image it controls.

Use the detached inspector for scalar channel visibility, colour, display range, gamma and opacity, or for RGB tone. Z, time and scalar projections appear when the source supports them. Applied edits update the image immediately and save with its usual display settings. Press `Enter` or leave a numeric field to apply a valid edit. Widen the window to place colour and opacity beside the range fields. Select **Dock** or close the window to return to the workspace, where you can use histograms, copy colours across images or set the analysis region.

Selecting a different image or entering **Compare A/B** closes the Display window. In comparison, choose **Exit A/B** above the canvas, then select the original image you want to adjust and choose **Detach Display** again.

### Batch channel colours and A/B comparison

- **Copy colours to images…** appears beside **Auto** in **View → Image & channels**. Check the reference image and select the channels that should supply colours. Choose a palette by colour or edit the swatches and hex values. Filter the targets and deselect images you want to keep unchanged. Select **Preview** to compare old and new colours. Use **Review** to inspect skipped images, unmatched channels or a fallback from names to indices. If channel order varies, check the names before applying. Index matching uses channel positions. Changing the selection invalidates the preview. Applying clears any RGB plane mapping on changed displays. Raw values and reviews stay intact. **Undo colors** restores prior colours.
- **Side-by-side comparison:** With two or more images loaded (or two views of one image), select **Compare A/B** in the canvas toolbar (**Exit A/B** returns to single-image view). Assign independent sources, T/Z planes, and channels to **Pane A** and **Pane B**; choose **Adjust display** (or open **View → Image & channels**) to make temporary per-pane display adjustments. **Match display (A → B)** copies compatible display ranges and colours from A to B for visual comparison only (it does not standardize physical intensity). **Link pan and zoom** activates only when both panes share the same source identity and coordinate grid. Matching pixel dimensions alone do not establish correspondence.
- In **Present view**, the header reports pan and zoom linking separately from a display match. The match label appears after copying settings and clears when either display changes. Look under A and B for differences in gamma, range, lookup table (LUT) colour or opacity.

### Independent image windows

Choose between a **read-only live presentation** and **editable detached image windows**, depending on whether you want a mirror for viewing or separate interactive canvases:

- **Read-only live presentation (`Present` / `End presentation`):** Click **Present** on the 2D image toolbar (or beside **Layers & results** when the image stage is hidden) to mirror the current 2D image, A/B comparison, or verified mask-pair difference view in a bounded read-only companion window. When a second display is connected, the presentation opens there; on a single display it opens in a separate resizable window. In A/B comparisons, pane captions note when contrast, gamma, or opacity differs between A and B. Choose **Pin view** (**Pinned**) in the presentation window to hold a frame while adjusting the workspace, then unpin to resume following. Press `Escape` or choose **End presentation** to close it. Presentation windows are display-only and never alter source pixels or study state.
- **Editable detached views (`Detach image` / `Other display`):** Select a source and choose **Detach image** on the image toolbar (or beside **Layers & results** when the image stage is hidden) to open an independent interactive viewer window while the main window becomes **Image controls**. You can open up to two editable viewers, including two views of the same source. To open a second viewer, pick an image under **Open source in a new view** and click **Open selected source**.

With an extended desktop, choose **Other display** (the monitor icon beside
**Detach image**) to fill the other screen with an editable source view. The controls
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

**Image controls** places display settings, **Histogram & levels**, and **Annotations**
together for the active target shown next to **Following focus** or **Pinned target**. Pin A to adjust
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
- **What saves.** Workspace drafts stay in the current session. Draw separately in each detached viewer and choose **Save annotation** to commit that drawing to the study. If a revision conflict occurs, Loci preserves the unsaved drawing and offers **Reload annotations**. Window positions, per-view display settings and the pinned target save in the local layout. After reopening the study, choose **Restore image windows** to load that layout. Saving a new study copy closes detached viewers. If an image renderer stops, detached views stay offline during crash recovery until you choose **Reopen** to start a fresh view with the committed annotations.

## Use histograms deliberately

Open **Histogram & levels** in **Image tone** or an expanded scalar channel.
From **Results → Statistics & objects** with an image and no result selected,
the histogram shortcut opens this section for the active channel.
Closing unused histograms pauses their sampling.

Read the sample count, T, Z and pyramid level below the plot. A maximum or
mean projection still uses the selected Z plane for this histogram and for
Auto. The histogram samples across the plane independently of the camera.
Scalar values use native units. RGB histograms show the stored components
before ICC conversion, including fully transparent samples.

- Drag the range handles or edit the limits by number.
- **Fit sample** uses the lowest and highest sampled RGB values.
- **Trim 1–99%** uses approximate percentile bin edges. The readout estimates
  clipping from the histogram bins. **Log counts** changes the height scale
  of the bars.
- For comparisons between images, deliberately match the display limits and
  retain the exported settings. Independently fitted ranges can make weak
  background look as bright as signal. Display clipping affects rendered
  figures. Raw measurements stay unchanged.

## Inspect scalar volumes and MPR

Choose **Open image in 3D…** on the welcome screen or in the workbench’s **File**
menu. Select one image file, such as a scalar OME-TIFF Z-stack, or on macOS one
OME-Zarr store ending in `.zarr`. For a local multiscale store, a first-channel
maximum-intensity preview can appear during verification. Drag to rotate it or
choose **XY slice** to step through its sampled planes. **Hide preview** leaves
the file opening. The full workspace uses the verified source for measurements,
annotations and exports.

New NIfTI volumes start in **MIP** (maximum intensity projection). The same
applies when you use **Open image in 3D…** with a new scalar microscopy stack
such as IMS, OME-TIFF or OME-Zarr. MIP shows the brightest sample along each
viewing ray. Use the linked slices to see depth or choose **Mode** to change
the rendering. Saved scenes retain their display settings. For an image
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
- **Volume** (docked in the **View** inspector beside the 3D specimen, or **Rendering & detail** in the viewport toolbar when the inspector is hidden or on another tab) opens the settings panel. Use **Source crosshair** to set level-zero X, Y and Z and read the physical coordinates and unit. Adjust volume **Quality**, set a **Clip** axis and position, or use **Detail at crosshair** to request a 32-, 64- or 96-voxel cube or a 256 × 256 × 64 XYZ field. Once loaded, select **Whole** or **Focus** below the panes. The status line reports the focus sampling. Moving outside the focus region returns to **Whole**. The **Controls & sampling** guide describes raw linear resampling, nearest-native label overlays and bounded 3D label surfaces. Press Escape to close settings and return focus to the toolbar.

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

Choose **Volume → Export PNG…** (or **Rendering & detail → Export PNG…** when the inspector is hidden) to save a `.loci-figure` directory atomically (`image.png` and `manifest.json`).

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

### Compare saved masks

Choose **Compare masks** under **Layers & results** when two saved masks share
the same image grid. You can also open **Annotate → Draw & measure** and
scroll to **Annotation agreement**. Choose the two saved revisions and
describe the reference and its coverage. For two imported masks, A is the
first selection and B is the comparison reference. Neither is automatically
a human annotation.

Choose **Object instances** to compare individual objects. Choose
**Foreground region** for overlap alone. After **Compare saved annotations**,
open **Show me the differences**. Unmatched objects come first when present.
**Changed masks** lists matched pairs with different pixels, largest difference
first. **Matched** includes identical footprints even when their IDs differ.
A different IoU threshold can change the pairing.

To find a change in a measurement, choose **Matched** and set **Rank by**
to **|Δ| Raw mean**, **|Δ| Integrated sum** or **|Δ| Area**. Expand **Compare
measurements and labels** for the table. The table and the image share one
threshold, order and channel. Paging through the table leaves the current
object in view. You can also open the table on its own and choose **Matched
pairs**. Choose a shared raw channel for the intensity measures. With no
compatible channel, compare pixels or area.
The largest absolute differences come first. The signed difference for two
imported masks is A minus B. Ties use differing pixel count, then the original
IDs in B and A. Undefined differences come last. Select either label to see
the pair on the image. A large change identifies a measurement to inspect.

Switch overlays to see the original labels on the image. In the pair preview,
blue belongs only to the first mask, amber only to the second and grey to
both. The counts are in native pixels. The preview covers the full pair or
is omitted if it exceeds 256 pixels on either axis. For whole-image changes
use **Foreground overlap**. A pixel reassigned between objects can contribute
to two pair differences without changing the foreground.

### Declare analysis scope

Before running processing, segmentation, models, puncta tools, or measurements, confirm your input extent using the shared **Analysis scope** control (shown in **Analyze → Segment & measure**, **Analyze → Preprocess**, and **Analyze → Fluorescence & field assay**) or **View → Image & channels → Analysis region**:

- Switch between **Whole image** and **Region**. Choosing **Region** starts rectangle drawing on the canvas (drag to define the yellow analysis rectangle; right-drag still pans; **Cancel drawing** or `Escape` keeps the previous scope; **Redraw** adjusts an active region).
- When a saved result on the source has a different crop or plane, choose **Use result region** to copy its native bounds, Z and time. Your analysis channel and recipe stay unchanged.
- In **View → Image & channels → Analysis region**, enter exact numeric **X**, **Y**, **Width**, **Height**, **Analysis channel**, **Start Z**, **Depth** (**One plane** or **Z range** with exclusive **Stop Z**), and **Time** as needed.
- In **Analysis region**, `X`, `Y`, `C`, `Z`, and `T` are **zero-based** and `Stop Z` is **exclusive** (for example, `Start Z = 0` and `Stop Z = 10` covers 10 planes, displayed as Z 1–10 in summaries).

### Inspect bright spots through a stack

Choose **Analyze → Detected points → Z stack** for a native, scalar image.
Choose the time, channel, XY region and range of planes. Check the calibration
before setting the Gaussian width (sigma). The smallest supported sigma spans
half a voxel on every axis. Pixel units treat each plane step as one pixel.
For an anisotropic stack, use a file with verified Z and XY spacing.

1. Choose **Preview spots**. Move the cutoff on the graph to see how the
   count changes. A peak must exceed both the raw intensity cutoff and the
   filter response cutoff. The plot shows log count against response.
   A dense field shows only the strongest peaks. Reduce the region or
   number of planes to inspect weaker ones.
2. Choose a row to center the original plane or select a ring in the image.
   With a row focused, use ↑ and ↓ to step between peaks. Open **Intensity
   through Z** to inspect the original pixels. If several peaks share one
   XY coordinate, their count appears in place of that label. Check whether
   the column stays bright across planes before interpreting those peaks.
3. Enter a control or assumption and save. Choose **Review and export**
   to record a decision on that revision. In a reopened study, select
   **Inspect spots on source** from the result to revisit the same points.

The count describes local maxima in a filtered image. It cannot establish
molecular identity or abundance. The result bundle includes
`puncta-peaks.csv` with zero-based source indices. The plane picker and
table display Z starting at 1. Raw values come from the original voxel.

### Compare two spot detections

To check how a setting affects the result, open a saved Z stack detection.
Choose **New detection**, change one setting and save the second result.
Keep the source, time, channel and XYZ region fixed. Choose your baseline in
**Saved detections**, then **Compare detections…** and select detection B.

- Start with a radius of zero for the same voxel. A larger radius uses the
  recorded XYZ spacing. Two peaks pair only if each has exactly one candidate
  within or on that radius. A crowded peak stays separate even if one
  candidate is closer. Widening the radius can make an exact pair crowded.
- Choose a number under A or B to see the original plane. Use ← and → to
  switch sides and ↑ and ↓ to move between rows. The ring follows the active
  side on the displayed plane. Spot numbers belong to one detection.
- Open the settings above the counts to check both methods. Check unmatched
  peaks and **Intensity through Z** before interpreting differences. A nearby
  pair does not establish a shared molecular identity.
- Review each detection. **Return to comparison** restores both choices and
  the radius. Choose **Compare** again to check the new review state. With
  both reviewed, **Export comparison…** saves every row, including rows
  outside the current filter, both sets of settings and the review histories.
  [Replay the comparison](CLI.md#compare-saved-spot-detections) from the study.

### Count spots by object

Choose **Analyze → Detected points → Z stack** and open the saved detection
you want to count. Choose **Count by object…**. Loci offers saved labels
on that source, channel, time and XY region. On a whole field, choose
**Add XY labels…** or **Add 3D labels…** to check a label TIFF. If labels
are already available, look under **Add different labels**.

- **Count by footprint** uses the label at X and Y on one reference plane
  for every depth. A spot above a cell can overlap its footprint.
- **Count in 3D** uses the label at the peak's exact X, Y and Z. The volume
  must span the same Z range. Check that the boundary fits the original
  image before interpreting a count.

Select an object to see its boundary and step through the peaks with ↑ and ↓.
**All counts** or Esc returns to the list. Check **No spots** for objects
with zero peaks and **outside** for peaks on background. These cover different
questions. Type an exact object ID to find it across groups. The Z control
starts at 1. The exported indices start at 0.

Review both the spots and the labels. **Return to counts** restores the pair.
**Export counts…** includes all objects and all retained peaks, even when
a filter is active. Background has object ID 0 in the peak table. Counts
describe detected maxima, and neither the spot identity nor the correctness of
a segmentation follows from the number. [Repeat a count from the study](CLI.md#count-spots-by-object).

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

1. Select the source, set display for comfortable viewing, and confirm **Analysis scope** (**Whole image** or **Region**).
2. Open **Analyze → Segment & measure** and choose **Segment with → Classical methods**.
3. Choose the numbered **Segmentation input**. In **Raw measurement channels**, select 1–32 channels to measure. **Select all** includes every channel when the acquisition has 3–32 available channels and the recipe is compatible. A **Gate** tag marks a channel used by a marker rule. The viewer shows channels, Z planes and time points starting at 1. API indices start at 0. Display colours, visibility and **Solo** leave analysis inputs unchanged.
4. Choose **Components** or **Watershed**. Enter a fixed threshold or select **Otsu** to calculate one from the processed intensities in each analysis region. This setting affects segmentation. **Auto** in Display changes only the view. Set foreground polarity, minimum object size and border exclusion. For Watershed, set the split height. Select **Run recipe**.
5. Check the table for per-channel means. Use **Left** and **Right** to read across a focused row, **Enter** to compare channel statistics and **Space** to select the object. If only part of the table is shown, open **Statistics & objects** for the full population. Use **Details & export** to save the data.

To try a crop first, expand **Compare settings on regions**. Draw a region up to 512 × 512 pixels, or open **Region & plane** to enter its size and upper-left X and Y starting at 0. This comparison uses bright connected components on the raw channel. **Preview setting 1** only previews. Compare three settings on the current region, or add up to three regions on one plane. Select a count to see its labels. **Measure region** adds a result. **Use settings** replaces the current recipe and region. See [exploration and groups](EXPLORATION_AND_GROUPS.md).

- **Working memory.** The **Recipe memory allowance** defaults to 512 MiB. Recipe resources estimates the current selection without running it. Loci Adaptive Watershed and both Cellpose profiles share the normal 256 MiB to 8 GiB choices with recipes. Imported ONNX models have their own **Working memory** setting.
- **Larger local jobs.** On Macs and Windows PCs with more RAM, Cellpose and the [epidermis tissue model](TISSUE_MODELS.md) offer larger allowances. Open **About this limit** to refresh the free RAM reading. Options above 8 GiB leave at least 2 GiB or 10% of installed RAM for other work, whichever is larger. An allowance is a maximum, not an allocation. A higher value can allow a larger Cellpose field to run. It does not change the model, resolution, GPU memory or per-plane read limits. Remote jobs, agents, corrections and exports retain their own budgets. A saved result records the chosen allowance.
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

Choose **Analyze → Segment & measure → Reusable methods → Train & adapt…** (or search `Train & adapt` with `⌘K` / `Ctrl+K`) in a study with saved 2D cell masks. This workspace is for experimental research. See the [training guide](TRAIN_AND_ADAPT.md) for coverage, permissions, resource planning, recovery and model exchange.

1. In **Examples**, check the labels against the whole field. Mark predicted masks as **Machine labels**. Keep related fields from one acquisition together and reserve separate groups for validation and testing.
2. Freeze the set and choose **Train**. Fit a compact or large Loci network, fine-tune a compatible parent or [adapt the original Cellpose-SAM readout](TRAIN_AND_ADAPT.md#adapt-the-cellpose-sam-readout) for private research. Local training requires the optional Torch worker. An installed model for inference may have no compatible training method.
3. In **Runs** inspect the loss curve. In **Compare**, inspect errors on the original grid before keeping a candidate. Agreement with a model’s predictions does not establish accuracy.
4. In **My models**, select a version, preview it on another field, and save the masks and measurements explicitly. A new fine-tuning run leaves its parent unchanged.

### Brightfield and phase contrast

Choose **Analyze → Segment & measure → Transmitted light** for an experimental CPU method that needs no weights. Work on one level-zero 2D region. Use a field containing background and a few representative cells, then check harder fields with the same counting rule. The existing Loci Adaptive Watershed method is unchanged.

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
- **Provisioned models** (**Analyze → Use a model**): Runs explicitly provisioned ONNX model packages with recorded runtime identity, **Local import memory** / **Working memory** bounds, **Package requirements**, and reference-tensor checks. When no package is installed in the study yet, choose **Browse Model Zoo…**, **Import model package…**, the inline BioImage.IO **Install for this study** control, or **Open Segment & measure** for built-in methods. Once selected, map each **Model input**, verify **Scale**, select 1–32 **Raw measurement channels**, and choose **Preview model overlay** before **Save preview as result**; see [model package format](MODEL_PACKAGE_FORMAT.md).
- **Standalone μSAM interchange:** Select a full native level-0 plane or Z range in one original scalar channel, then open **Analyze → Segment & measure → Import existing labels → μSAM (standalone)** to export the raw TIFF handoff. After running μSAM externally, preview the returned label TIFF on the exact same source and confirm import to measure the raw channel and create an unreviewed result. See [external labels](EXTERNAL_LABELS.md).
- **Additional specialist tools:** **Analyze → Preprocess** lets you [preview filters and save a processed image](#preprocessing-pipeline); **Analyze → Epidermis model** supports explicit managed PUMA H&E tissue preview and adoption ([tissue models](TISSUE_MODELS.md)); **Analyze → Nuclear & cell shape** and **Analyze → Wound closure** compute shape and scratch-assay metrics on exact saved masks ([assay measurements](ASSAY_MEASUREMENTS.md)). Controlled reusable method packages follow [controlled methods](CONTROLLED_METHODS.md).

### Preprocessing pipeline

Open **Analyze → Preprocess**. The original image stays unchanged.

1. Choose **Whole image** or draw a **Region**. Check the dimensions, channel, Z and time. **Redraw** replaces a region. **Cancel drawing** keeps the previous one.
2. Check **Recipe input**. It sets the channel for preprocessing and classical segmentation. **Raw measurement channels** stay separate.
3. Choose **Add processing step**. Try **Gaussian blur**, enter a width and choose **Preview recipe**. A stack preview shows the middle plane. **Show source** returns to the original. Expand **Memory** to check the estimate.
4. Choose **Keep processed image** in the docked panel to save the selected region or stack locally. This saves a separate image without counting objects. Your segmentation settings stay in place.

Select **Image processing** in **Layers & results** to see the filtered image. **Results → Details & export** shows its dimensions, data type and filters. Choose **Original image** to return.

**Adjust the filters**

- Steps run in order. Choose **Up** or **Down** to reorder them. Smoothing includes Gaussian and median filters. You can also subtract background or a constant, or apply morphological opening or closing.
- Check the units beside each value. Calibrated lengths use µm. Uncalibrated native levels use px. Incomplete calibration shows **unit unverified**. A constant uses the source intensity or the intensity after the preceding step.
- **Clip negative values to zero** is optional for supported subtraction and flat-field steps. Correct an unfinished value or press **Escape** to restore it before previewing or running.
- For a single RGB plane, choose **Weighted RGB intensity** to derive a 0–1 intensity from opaque stored colour components. The display profile has no effect on this value.

**Use another display**

Choose **Original image** in 2D and then **Detach Preprocess**. Choose **Region** in the detached window and draw on the image. Changing the input, pipeline or region clears the preview. **Dock** brings the steps and unfinished edits back to the sidebar.

### Model Zoo

Choose **Model Zoo** on the welcome screen, **File → Model Zoo…** in a study, or **Model Zoo…** in **Analyze → Segment & measure**. **Runs in Loci** groups related checkpoints. Search by specimen or switch to **List view** to compare individual profiles. **Import results** opens existing Mesmer tissue labels or an N2V2 restoration.

Open an example and drag the divider to inspect the prediction. **Compare with** shows a second checkpoint on the same image and keeps your selected model on the right. Browsing and comparing work offline. Use **List view → File size** to sort by model file size.

Check the input, terms and **Memory & storage**. Choose **Download model**, **Set up model and runtime**, or **Set up runtime** (when weights are already installed). You can close the gallery and keep working. The progress button at the top returns you to the download. Open **On this computer** to check storage or [import your own model](MODEL_LIBRARY.md#bring-your-own-model).

| Profile | What you can use in Loci |
| --- | --- |
| **Cellpose-SAM** | Choose **Original (April 2025)** (`cpsam`) or **v2 (June 2026)** (`cpsam_v2`) under **Checkpoint**. Each needs its own verified file. In **Segment & measure**, check [Estimated workspace](MODEL_LIBRARY.md#cellpose-memory-preflight) and choose a **Memory allowance** for the selected region. [Cellpose compatibility](CELLPOSE_COMPATIBILITY.md) |
| **μSAM Light Microscopy Generalist** | Draw a box to preview and save a 2D mask, or export native pixels and return labels from standalone μSAM. Choose Tiny, Base or Large for the same box. The generalist defaults to `vit_b_lm` from the SAM1 registry in `micro-sam v2.0.1`. [Standalone handoff](EXTERNAL_LABELS.md) |
| **StarDist 2D** | Choose Versatile fluorescence or DSB 2018. Preview a crop in **Analyze → 2D nuclei**, then review labels on the full plane. You can also [import external labels](EXTERNAL_LABELS.md) from `2D_versatile_fluo`. |
| **Spotiflow** | Compare Live cells, General, HybISS and Synthetic on the bundled field. Choose **Detect spots** to inspect coordinates on your image. [Example and limits](MODEL_LIBRARY.md#spotiflow-checkpoints) |
| **BioImage.IO 2D Nuclei Boundary ONNX** | Choose **Install for this study** to download the weights and reference tensors (111.2 MiB). Loci checks the files and reproduces the reference output on your CPU. Open **Use a model** to preview a fluorescence image and inspect the nuclei before running. The installed package works offline. You can also import a compatible local package. [Model package format](MODEL_PACKAGE_FORMAT.md) |
| **PUMA tissue nnU-Net (fold 4)** | Download or import the publisher’s `checkpoints.zip`, or supply the verified fold-4 weights and conversion receipt. Confirm the H&E preparation and compare the predicted epidermis with the original tissue. [Tissue model](TISSUE_MODELS.md) |

For more options, see [choosing a model](MODEL_LIBRARY.md#choose-a-model) and the [workflow table](MODEL_LIBRARY.md#workflow-and-platform-coverage). Open **Analyze → Image models** to compare cell profiles or score a marker using a saved mask. Select a cell in the table to locate it on the image.

After any segmentation run, open **Results → Statistics & objects** to inspect linked objects, charts, and measurements, correct labels if needed, then open **Results → Details & export → Details** to inspect the exact revision and choose **Mark reviewed** before **Export → Export result** (or **Export scientific data** for CSV tables). Human review records an assessment of that immutable revision—not an automatic claim of accuracy.

### Compare µSAM masks on one object

1. Open **Model Zoo** and search for **µSAM**. The checkpoint selector changes the example, file, licence information and destination together. The three examples use the same image, intensity window and box. Switching examples does not download a checkpoint.
2. Choose **Segment with a box** for an original scalar plane. A local PyTorch worker is required. Install it from Settings if needed. Choose the original file or explicitly download just the size you want. Each has a separate verified store.

   | Size | Architecture | Checkpoint | Download |
   | --- | --- | --- | ---: |
   | Tiny | TinyViT | `vit_t.pt` | 40.7 MB |
   | Base | ViT-B | `vit_b.pt` | 375 MB |
   | Large | ViT-L | `vit_l.pt` | 1.25 GB |

   These are file sizes. Runtime memory is additional. A larger file does not guarantee a better boundary. One publisher test of Large differed by one boundary pixel from both local implementations. The DAPI comparison shown in Loci matched the local independent replay for all three sizes. Neither test establishes biological accuracy.
3. Draw around one object on the original plane or enter its inclusive XYXY bounds in zero-based pixels. Choose **Focus box**, then **Preview segmentation**. If the viewer shows a projection, return to the indicated Z plane first.
4. Choose **Pin for comparison**. Select another size and preview it on the same box. **Both** marks pixels unique to the pinned mask in orange, pixels unique to the selected size in teal and shared pixels in pale grey. Switch between either size and **Image** to see the original without changing the zoom. The counts cover the entire plane, including any mask pixels outside the box.
5. **Save Base mask**, for example, saves Base even if you are viewing the pinned mask. Loci runs the selected model again and checks the result against the preview before saving. **Run box prompt** skips preview and saves directly. **Open saved mask** to inspect or correct the result. To keep both masks, save each separately. A pin lasts only while comparing the same box in this panel.

Each saved result retains its model, box, native mask and raw measurements. You can revisit the result offline without installing the model again.

Repeated prompts can reuse one encoded image in the open study. Each request still verifies the source and checkpoint. Switching plane or model requires a new encoding. The assistant can look up these choices in the model guide. Box submission and installation are manual actions.

### Run a batch across images

1. Open **Results → Study & batch → Batch**. Check the method, channel, plane, time and region. Choose **Edit in Analyze** to make changes.
2. Select images or folders with matching channel assignments. Run RGB and scalar images separately.
3. For classical segmentation, choose **Preview** to see a temporary count beside one image. Zero means the method found no objects. A missing count means the count is unavailable. Previewing leaves both the selection and saved results unchanged.
4. Choose **Run batch**. A remote run names its destination. Loci checks the inputs and saves the jobs before processing the list. Choose **Open result** to see the exact image and revision.

**Save the method**

- Name a classical recipe and choose **Save recipe**. A processing-only recipe saves an image without counting objects. To measure objects next time, choose **Add segmentation**.
- For Adaptive Watershed and Cellpose, set the profile, measurement channels and 2D region in **Analyze** first.
- Combine filters, segmentation, raw measurements and gates in [Workflow builder](WORKFLOWS.md).

**Continue a local batch**

**Stop batch** cancels the current item. **Resume batch** continues queued or interrupted jobs. **Retry failed or cancelled** skips completed jobs. Use **Batch history** to return to an earlier queue.

If local jobs are queued or running, **File → Save as study…** opens **Job Center** at a pending job. Finish or cancel those jobs before saving a copy.

### Histology RGB and scalar fluorescence

- **Histology RGB:** Choose **Open as → Histology** to surface **Annotate tissue** and **Choose analysis**. Under **Analyze → Declared stain separation**, declare either the **H&E** or **H-DAB** basis, select the derived stain coordinate, threshold, minimum object area, Components or Watershed, and optional split height. Use **Preview declared stain** before **Run declared stain**. An optional object rule requires an explicit rule name, coordinate, statistic, threshold, and control/evidence note; it records a measurement rule, never an automatic biological classification. For classical RGB analysis, select **Weighted RGB intensity** explicitly under **Intensity input** (a documented 0–1 derivation, not biological channel separation).
- **Scalar fluorescence:** Choose **Open as → Fluorescence**, adjust display channels in **View**, set your scalar analysis channel and scope, and open **Quantify channels** (**Analyze → Fluorescence & field assay**) or another scalar route. Keep measurement channels explicit rather than inferring fluorophores from display colours.

### Fluorescence measurements

Open **Analyze → Fluorescence & field assay**. Select an image measurement (puncta, colocalisation or a field assay) or an object measurement (cell compartments, perinuclear enrichment or tissue distances). Choose **All measurements** in the method menu to return to the list.

The channel list shows saved names and any different original names. **Edit channel identities** records a name, marker, fluorophore and the basis for a declaration. Measurements use saved identities. Unfinished edits stay with this image while you switch methods. Save them before switching images.

### Fluorescence field assay (signal per nucleus)

Open **Analyze → Fluorescence & field assay → Field assay** for two-channel field quantification on a single native plane:

1. Verify source identity and T/Z plane in the readiness summary.
2. Draw and review a **focus region** and a separate, **disjoint cell-free background region** on that exact plane (annotations from other planes are rejected).
3. Declare the nuclear segmentation channel and signal measurement channel explicitly (metadata or user declarations, never inferred from colour).
4. Preview provisional nuclei using a fixed threshold or Otsu/Yen thresholding and object-size limits (failed automatic thresholds error cleanly and never fall back silently to an arbitrary number).
5. Inspect the computed raw-pixel metrics: signed background-corrected signal sum (`sum(signal in focus) − focus_pixels × background_estimate` using the selected median or mean background estimator), accepted nucleus count, signal per nucleus, and saturation pixel fractions. If automatic nuclei are unsuitable, supply reviewed point marks on the same plane or an explicit reviewed manual count (measuring signal over the full reviewed focus region divided by the human count).
6. Choose **Save exploratory** to keep the unapproved preview, or **Approve & save** (requiring a reviewer name, fixed threshold or reviewed manual count, and valid focus/background regions) to record approval of channel identity, acquisition comparability, focus, nuclei, background, and saturation. Any edit to channels, regions, masks, or settings invalidates the preview.

> **Assay interpretation:** Signal per nucleus is a field-level proxy, not per-cell membrane intensity or absolute receptor abundance. Background subtraction does not establish a positivity cutoff or remove all nonspecific signal. Document controls, acquisition comparability, independent replicates, and normalization references in your study protocol.

### Compare instrument readings

Choose **Open instrument data** on the welcome screen or **File → Open
data…** inside a study. A full Data Analysis window opens beside the
workbench. You can also drop files onto the welcome screen. An image is
optional.

1. Select a NanoDrop One nucleic-acid summary (CSV or TSV), a 10 mm
   absorbance spectrum (TSV) or both exports from one run. The summary
   shows reported results. A spectrum adds a chart and individual samples
   in the wavelength table. A wide matrix or a renamed spreadsheet needs a
   supported export from the instrument.
2. Search by sample name, time or reading number. Choose **Compare with…**
   to overlay a second trace. The reading numbers distinguish repeated
   names. Drag over a range to zoom, double-click to fit, or use **Fit**.
   Select a point and step with the arrow keys. Hold Shift for ten points.
   The lower strip shows the selected reading minus the comparison at
   wavelengths where both recorded a value. Use the range summary to find
   the largest shifts. Gaps stay blank.
3. Open **Table** to see values at the selected reading’s wavelengths.
   A missing value means the instrument left the cell empty. An absent
   wavelength has no row on the comparison grid. The comparison can have
   additional wavelengths in its own table. **Source** shows original file
   identities, reported cells and any exported wavelength calibration.
4. Choose **Keep in study** to link the original files, then **Save study
   as…** to choose a location. **Save view** updates the saved reading,
   comparison, cursor and zoom. **Restore saved view** discards temporary
   changes to that selection. In an image study choose **Data Analysis**
   in the header to return to your runs. Adding an image to the same study
   makes no claim about which sample it came from.
5. Choose **Export…** for a ZIP of the saved selection. It includes the full
   selected readings, source lines, interpretation notes and checksums.
   A plottable spectrum includes an editable SVG and a 300 dpi PNG of the
   saved range. CSV flags identify the visible range and exact cursor.
   Sample names, times, paths, free-text results and raw files stay out.
   Check the remaining data and source hashes before sharing.
6. Choose **Reopen export…** from the saved run to reproduce an earlier
   view using the linked originals. **Restore saved view** returns to your
   current selection. Exact replay requires a compatible reader and figure
   renderer. Keep the original ZIP unchanged if you edit a figure.

**Why do the ratios differ?** Loci uses the exact 260 nm point and a positive
280 or 230 nm denominator. The instrument can report a ratio using more
precision than the exported trace. Open **How the ratios were calculated**
to see the values and source lines. No second baseline adjustment is
applied. The 10 mm basis describes the reported absorbance. It cannot
establish the physical path length or blank used. A ratio alone cannot
identify contamination or decide which samples to exclude.

**If files move**, use **Relink…** or **Relink files…** and choose the
unchanged original or both files of the pair. Portable studies omit private
locations. Loci pairs exports only when names and timestamps including
seconds match uniquely, and overlapping reported numbers agree. Open
files separately if those checks fail. A changed export belongs in a new
run.

See [instrument commands](CLI.md#replay-an-instrument-comparison) for an
independent checksum check.

### Compare two flow cytometry samples

Choose **File → Open FCS…** and select the event files together. Check the
detectors, compensation and axis scales before drawing a gate. Select a
population, switch to **Histogram**, then **Apply to matching samples**.
With two matching samples, both plots share one horizontal scale.

Point at a plot or focus it and use the arrow keys. Loci shows each sample's
own bin edges and event count at the same position. Bar area represents the
percentage of that population. A gap outside a sample's range differs from
a measured bin with zero events. **Home** and **End** go to the first and
last bins of the focused sample. **Escape** clears the readout.

Check the gate on each acquisition and its controls. Use **Export CSV…** for
the numbers or **Export JSON…** to reopen the gates. The reader accepts one event list per file, up to 128 MiB,
64 channels, two million events and 16 million values.

### Inspect a plate and compare wells

Use **Open instrument data** to open a single export. Loci currently
recognizes these specific layouts in private Mac development.

| File | What to look for |
| --- | --- |
| Gen5 3.x tab-delimited kinetic absorbance | 96 wells with Layout, a time-by-well table and Results |
| Kaleido 2.0 CSV_PLATE | One ABS mono endpoint |
| EnSight with Kaleido 3.0 CSV_PLATE | One fluorescence intensity endpoint |
| SparkControl V2.3 CSV | Full 96-well absorbance or top fluorescence endpoints with manual gain, in file order |

Kaleido requires a complete labelled 96- or 384-well grid and a matching
empty Platemap grid. If the header reverses the dimensions, check **Source**.
Loci uses the two matching labelled grids and flags the discrepancy.
Conflicting labels stop the import.

1. Select a well or use the arrow keys and press Return. Read its printed
   value, source line and column under **Well**. A dashed empty well means
   missing, stripes mean overflow and zero is a measured value.
2. Shift-click a second well or choose it under **Compare**. A matching
   well ID is a shortcut. Check the layout before treating wells as
   replicates. **Table** shows the selected time series or the endpoint
   measurements for the plate.
3. For kinetics, step through recorded rounds or play them in sequence.
   The colour scale stays fixed across the run. The trace uses elapsed
   seconds. Select a point or drag over a time range, then use **Show all
   times** to return. Check any timing warning before interpreting a trend.
4. Choose **Keep in study**, then **Save study as…** to choose a folder.
   **Save view** updates the selected wells, time and zoom. The link depends
   on the unchanged original. **Reopen export…** checks a ZIP against it.

**Export plate…** includes every recorded well and round in
`measurements.csv`. It draws `plate.svg` for the selected round and, where
possible, exports the selected kinetic traces as SVG and PNG. Zoom limits
the trace figure only. Check the ZIP before sharing it. Well addresses,
signals, times, source positions and fingerprints remain. The original
file, well IDs, acquisition dates and vendor fit results stay out.

Reported concentrations, slopes and layout values are shown as supplied.
Loci neither fits the curve nor subtracts a blank. Verify any blank,
instrument processing and units against the original run.

### Analyse an endpoint assay

Choose **Assay** for a supported endpoint signal. Enter roles and levels
from your plate layout. Check the blanks, then compare a linear fit with
one vote per retained standard well against one vote per concentration
level. An uneven number of wells can move the fit. Inspect the control
wells and any out-of-range values before interpreting a specimen.
Shift-click the opposite corner to assign a block of wells. For standards,
enter one level for the block or a space-separated list across each row.

To see an image from the same well, save the assay, select the specimen
and choose **Find images in study**. Confirm the study, physical plate
and specimen code before choosing **Show field**. Several fields from one
well still represent one well.

### Measure a plate interval

Which well changed the most, and which had the highest average signal?
Open the [Gen5 example](BUILDING.md#check-a-public-plate-study).
In **Interval**, select **From** 150 s and **To** 900 s. The shaded part of
the trace covers six recorded rounds. Drag to zoom independently. To
change the measured interval to the visible times, choose **Measure**
with the displayed bounds.

- In **All wells**, sort by **Change**. Select H3, then sort by
  **Time mean** and Shift-click H2. H3 rose slightly more (0.449 vs
  0.448). H2 had the higher time mean (0.3712 vs 0.3709).
- Return to **Plate** to see both traces. Select an underlined start
  or end reading to find the original line and column. A link beside
  a gap leads to the first affected round. **Clear** removes the
  interval while retaining the rest of the view.
- Save the view to keep those bounds. **Export plate…** adds
  `interval.csv` for every well, including any left out of groups.
  The map still shows the cursor time. Reopen the ZIP against the
  original file to reproduce the results.

Change is last minus first. Area sums the average of each pair of
adjacent readings multiplied by its duration in seconds. The time
mean divides that area by total duration. This straight-line estimate
uses the recorded times even when cadence varies. Check the timing
warning. Loci cannot detect a missing row solely from an uneven gap
and adds no readings at programmed times. A missing or overflow cell
withholds area and time mean. Change requires two numeric ends.
There is no blank correction or fit in this calculation.

```sh
loci instrument inspect kinetic.txt --well H3 --compare-well H2 --interval 150 900
```

Both bounds must match recorded seconds. Use the same option with
`add`, `read` or `pin`. Use `--clear-interval` with `read` to preview
without the interval or with `pin` to remove it. A CLI read reports
interval results only for the selected wells. In the saved view
`interval` holds the inclusive round indices starting at zero.

### Follow a well across signals

In a SparkControl plate, select a well and Shift-click a second one.
Under **Well**, choose a row in the signal list to see the plate for that
reading. The selector above the map does the same thing. The addresses,
groups and omissions stay in place. The colours rescale for each signal.
Check **Signal range** and the settings under **Source** before comparing
numbers.

A well can read zero at one gain and overflow at another. For example,
in the [public calibration plate](BUILDING.md#check-a-multi-signal-plate),
A1 reads 36911 at gain 60 and overflows at gain 70. At gain 70, A12
reads 20 at 7456 ms. These times belong to each signal separately.
The signals are endpoints. Loci does not combine gains or infer a time
course or concentration.

Choose **Save view** to keep the selected signal. **Export plate…** includes
all 96 wells of that signal, with the original per-well times, settings
and source locations. Switch signals and save again for a second export.
Use **Reopen export…** to inspect the earlier one.

### Compare well groups

Open **Groups** on a plate. Select wells on the map or use the button
to start with the selected well and its comparison. To add a rectangle,
select one corner and Shift-click the opposite corner. With the keyboard,
move with the arrows, press Return and use Shift-Return at the far corner.
A well can belong to only one group. Check the plate layout before
combining readings.

To see how much a single well changes the result, uncheck it in the list.
**All** keeps the original membership. **Kept** shows the remaining wells
at every recorded round. Check the box again to include the well. Clicking
a well on the map removes it from the group entirely. Select its address
in the list to see the printed value and the exact line and column.

**Read** counts numeric values. The mean requires a complete set.
An empty or over-range well leaves a gap. Sample SD also needs at least
two values. These summaries describe wells. Determine the independent
experimental units from your study design before drawing conclusions.

With both groups selected, open **Group means** to choose the subtraction order.
**Group 1 − Group 2** subtracts the Group 2 mean from the Group 1 mean.
The map keeps the original values. Check the **Difference** row at the
same time point for **All** and **Kept**. A group button showing **2/3**
means two of three wells are kept. If either mean is missing, the difference
has a gap. Hover over a number for the full value. Loci subtracts before
rounding the displayed numbers.

When the sign changes, select the well in the notice to see its reading.
On the example plate at 150 s, leaving out C3 changes the difference
from +0.000667 to −0.0005. The reading was 0.143 on line 50, column 29.
The well IDs in the list also differ. A3 and B3 show STD10 and C3 shows
SPL7. Check the plate layout and study design before combining wells.
Neither the sign change nor the IDs establish a reason to exclude C3.

Choose **Save view** before exporting. The ZIP adds `groups.csv` with
addresses, counts, means and sample SD. The group traces use the kept
wells when there are omissions. A signed comparison also adds
`difference.csv` and, for a time course, a separate plot of the differences.
The original readings stay in `measurements.csv`. **Reopen export…**
lets you check an earlier comparison. **Restore saved view** returns to
the current one.

### Inspect amplification and melting traces

Choose **Open instrument data**. Open an RDML 1.3 run, a single RDES
v1 TSV, or two RDES tables from the same run. Loci matches the well, sample, target, dye and
type fields, even when the rows are in a different order. Check **Source**
before relying on a pair. Two plates can share the same labels. RDES has
no shared acquisition ID.

1. Find a well, sample, target or control code. **Wells** shows recorded
   positions. A gap has no record. A cross marks a failed Cq calculation
   and a dash marks an empty result. An exclamation mark flags an RDML
   exclusion. For a multiplex well choose the target.
2. Shift-click a second well or use **Compare with…**. Switch between
   **Amplification** and **Melting** to follow both reactions. The new axis
   starts without a cursor or zoom. Fluorescence stays on the exported scale.
3. Pick a point or enter an exact cycle or temperature. Use **Table** to see
   the original numbers. A reported Cq or Tm can fall between recorded
   points. For example, the consortium’s RDES F5 reports 81.800 °C.
   The closest recorded temperatures on either side are 81.6 and 82 °C.
   The plotted points are measurements. Loci does not fit a curve or
   calculate a new call.
4. **Keep in study** links the originals. **Save view** records the active
   trace, selection, cursor and zoom. Export includes the selected cycle
   or temperature series in full, the corresponding calls and available
   figures. Other traces, sample names, targets, dyes and paths stay out
   of the ZIP. Keep the receipt to verify it with **Reopen export…**.

RDES accepts UTF-8 tables with positions A1 through P24, increasing
axes, nonnegative plain decimal values and up to one record per target in
each well. Distinct targets in a well require distinct dyes. A blank reading
leaves a gap. Zero is measured. A failed Cq is distinct from an empty call.
Multiple reported Tm values retain their order. For a missing or conflicting
reaction in a pair, inspect each file separately.

For two compatible RDES curves, inspect the difference at a measured
cycle or temperature. Only matching target and dye traces support the
difference strip. Loci leaves missing values blank and preserves reported
calls. A trace difference alone cannot establish a change in expression.

### Compare reported calls with the original run

Select an **RDML** file with one **RDES** trace. Loci checks the reaction
labels and every recorded position and value on that trace. If any differ,
open each file separately. Matching measurements alone cannot establish
that two files came from the same acquisition.

Choose **calls differ** to visit the next discrepancy. Choose
**excluded in RDML** to inspect a flagged reaction. **Reaction** shows
what each file reports. For example, both public files show 561.83 at
cycle 12 in F5. The reported Cq is 24.4 in RDML and 27.136 in RDES.
The files alone do not establish which result to use.

- A Cq of −1 means unavailable in RDML and failed in RDES. A missing
  reaction Tm stays empty even if the target definition lists a temperature.
- **Excluded in RDML** stays visible even with a numerical result.
  The marker applies to that target in that well. Keep the original for
  the reason. The ZIP records the flag and leaves out free text.
- **Source** identifies the linked originals. Compare the RDML reaction
  ID, target record and point with the RDES line and column for the call.
  Positions start at one. Switching trace keeps the reactions selected.
  The RDES comparison appears only on its matching trace.

Use one zipped RDML 1.3 experiment and run with a 96 or 384 well layout,
one sample type per sample and the same recorded positions for each
reaction. Each reported call needs its corresponding trace. Digital
partitions and target-specific sample type overrides are unsupported.

### Ask about a saved reading or well

Save your study and the current view. Choose **Assistant access…** in
**Data Analysis**. Check the reading numbers or well addresses. Access
lasts one hour. Each bundle grants one choice.

- **Selected wells…** shares the chosen readings, even outside the zoom.
  It keeps the groups and omissions private.
- **Group comparison…** appears after you save a difference between groups.
  It shares both groups, including readings you left out, their source
  positions and the results at just the displayed time or endpoint.
  Ask which wells changed the sign and check the answer against the original.
- **Assay results…** appears after you save an endpoint assay. It shares all
  assigned wells, including omitted readings, roles, levels, source positions,
  the fit and per-well results. Codes and specimen summaries stay private.
  The other choices exclude assay results.

Keep the access folder private. See [connect and revoke](AGENT_ACCESS.md#share-selected-instrument-readings).

### Explore molecular data

Choose **Open molecular data** from the welcome screen, **File → Open molecular data** in a study, or **Molecular data** in Spatial expression. Move or resize the window beside the study. Both windows remain usable. **Study** or **Workbench** brings the main window forward. **Open file** changes the molecular file and cancelling keeps the current selection. Opening a file leaves the originals untouched. Save a boundary comparison or [Visium HD region](#compare-visium-hd-bin-sizes) before closing to keep it. Switching studies clears linked data. A field opened from disk can still be exported separately. **Source and interpretation** shows the original file’s SHA-256 fingerprint.

To go from the image to the table, inspect a measured spot under **Spatial expression** and choose **Find in molecular data**. Choose an H5AD file if prompted. Loci locates that section, gene ID and observation, keeping the matrix you selected. If the marker is missing from that matrix, choose another matrix and try again. Reused barcodes require a unique library and section match. A barcode alone cannot link the rows.

**AnnData**. Open a sparse `.h5ad`. Choose a feature by name or ID and select the matrix. Check the feature ID below the search box when names repeat. If the current ID is missing in another matrix, choose a feature there or switch back. Loci pauses the comparison until the ID is resolved. Values retain the file’s units. Confirm preprocessing with the file creator before interpreting `X`, a layer or `raw/X` as counts.

- Filter by sample. When supplied, the plot shows components one and two of PCA, UMAP, t-SNE or diffusion coordinates. Drag a rectangle to restrict the summary and the list. Click an observation to find its point. Search narrows the list only. Each row contributes one observation to the median, including zeros. Multiple observations in a sample do not establish independent replication.
- To compare with tissue, first [register the section](#inspect-spatial-gene-expression) in the same study. Choose **Link tissue**. In a narrow window, use **Tissue** and **Plot & summary** to switch the view beside the table. The selection carries over. The embedding’s **File range** covers every observation for the selected feature and matrix, even when filtering by sample. The tissue legend shows the range of registered raw UMIs for this section. Compare the numbers in the selected row. The two colour scales can differ. Click a tissue spot or a row to compare the two. Clear **Raw UMI spots** to inspect the underlying image. Switch to **No image** to return to all samples.
- Use **Show in study** on a linked observation to open its section, feature and barcode in Spatial expression. The main image shows the original assay count. You can return to the open embedding without losing the selection. After registering another section, use **Refresh tissue links**. Finish any pending image edits before changing sources. Save the spatial view separately if you want to keep it.
- The join uses the exact feature ID, `obs.library_id` and `obs.barcode` (otherwise the unique observation index). Supply `obs.section_id` if one library occurs in multiple registered sections. Sample IDs (`obs.sample_id` or `obs.sample`) and section IDs must agree when present. Each linked barcode must identify one measured spot. Keep repeated names distinct with unique `var.gene_ids` or a unique feature index. Confirm the acquisition identity yourself.
- This profile reads up to 12,000 observations, 32,768 features, 16 sparse CSR/CSC matrices with up to 32 million entries each, and 512 MiB per file. Choose a smaller self-contained AnnData file for larger studies.

**Xenium**. Open an intact small Xenium Onboard Analysis 3.0 output ZIP with its original cell masks, transcript Zarr, feature matrix and DAPI focus image. Choose a gene, then a cell. The header totals cover the selected gene across the file. Dots show the displayed crop. Choose **This cell only** to isolate the assignments or **Hide dots** to inspect the boundary. Select a dot or step through detections to inspect the transcript ID, coordinates in micrometres, quality and assignment.

Choose **Compare counts** and search for a second gene. Click either gene heading to rank cells by its assigned counts. Choose **View** beside the second count to see its dots on the same original cell. Sorting leaves the displayed gene unchanged. The header totals and dots always refer to the first feature.

In a narrow window, choose **Cells** or **Detections** beside the image. Selecting a dot opens **Detections**. Switch back to **Cells** to compare counts without losing the selected transcript.

Select a dot assigned to a neighbouring cell and choose **Show cell**. Loci keeps the same transcript selected, highlights its original cell and clears a cell search only if it hides that cell. Unassigned detections have no cell to open.

The count includes assigned detections at Q ≥ 20. **Show below Q20** adds context without altering counts. The cyan boundary follows the original mask. Loci checks the assignments against the matrix. The image is contrast-stretched per crop and cells may be partial.

This read-only profile handles up to 256 cells, 50,000 detections and a 128 MiB ZIP. The image and mask must share a grid of at most 24 million pixels, with neither dimension exceeding 12,000 pixels. Use the full-section workflow below to propose a boundary change. See the [example data and format checks](CYTASSIST_RESOURCES.md#molecular-cross-check) or [read the same values from the terminal](CLI.md#inspect-molecular-data).

### Compare Visium HD bin sizes

Open **Molecular data** and select a Space Ranger 3.0 Visium HD
`feature_slice.h5` with a microscope image. Loci shows the registered
grayscale image on the capture grid. The original file stays untouched.

1. Enter a gene symbol or ID and select a match. The whole-section
   overlay shows 16 µm bins. Use the eye to check the image underneath.
2. Click to center the rectangle, drag a new one or choose **Edit bounds**.
   The bounds use 2 µm squares from the upper left, starting at zero.
   X increases to the right and Y down. Select up to 512 squares per side.
3. To compare a second region, choose **Pin region** and move the
   rectangle. Check the tissue bin counts beside the raw totals. **Swap**
   exchanges the two locations. Saving and exporting apply to the current
   region B. The pin lasts until you unpin, change genes or close the file.
4. Choose **Inspect region**. Select 2, 8 or 16 µm and click a bin.
   Switch rows to inspect the same location at another size. Arrow keys move
   by a bin. The legend rescales for the view. Use the displayed numbers
   for comparisons.
5. If a total changes, choose a line under **Changes from 2 µm**.
   Step through the contributing squares, largest counts first.
   **Back to bins** returns to the same location. **Whole section**
   lets you reposition the region.
6. **Save in study** keeps this gene, image crop, tissue mask and counts.
   Reopen from **Review saved fields**. **Counts CSV** writes a row per size.
   **SpatialData** writes the underlying images and measurements to a new
   `.zarr` folder. Open that folder or its top-level `zarr.json` file to
   inspect it offline. **Check original** verifies the original H5 even
   after a move.

A tissue bin includes any square on tissue and contributes all its counts
if the center of its captured area lies in the rectangle. Larger bins can
straddle tissue and region edges. A zero records a measured absence of UMIs
for that target. A dash indicates no eligible tissue bins. The scales are
three views of one section. Bins do not identify cells.

See the [worked example](RESEARCHER_WALKTHROUGH.md#why-do-the-totals-change-with-bin-size),
[CLI commands](CLI.md#compare-a-visium-hd-region) and
[exchange limits](CYTASSIST_RESOURCES.md#visium-hd-regions-and-spatialdata).

### Review a cell boundary

Use a supported full [Xenium Prime section](CYTASSIST_RESOURCES.md#full-section-and-boundary-comparison). To keep the comparison with a study, create or open the study first. You can also start from **Molecular data** on the welcome screen and save a separate JSON file.

1. Open the intact output ZIP. In the DAPI overview, click near the cell or search for its ID. Check the crosshair and choose **Open field**. Select a focus channel and search for a marker. The field is 208 × 208 native pixels. The scale bar uses the recorded calibration.
2. Choose a complete cell. A partial cell may extend outside the crop. **Centre field on cell** can bring it into view. Turn off **Outlines** to inspect the image. The displayed intensity range changes with the crop and channel.
3. Choose **Add** or **Erase** and paint along the edge. **Restore** puts pixels back with their original owner. A neighbour stays protected unless you select **Allow transfers from complete cells**. Use **Undo stroke** or **Redo stroke** to step through edits. With the image focused, arrows move one pixel, Shift and an arrow move ten, and Space applies the active tool. If you scroll the brush out of view, the first press of Space brings it back. Press again to paint.
4. Choose **Compare counts**. Loci remembers the feature and focus channel used at this step. Switch between **Original** and **Proposed**. Open **Detections** to trace a move by marker or transcript ID. Open **Counts** and select each affected cell to see its outline and marker count. Return to the edited cell to paint. Inspect **Field totals and exclusions**. At Q ≥ 20, assigned plus outside must stay constant. A transfer may change both cells without changing the field total. Detections below Q20 remain visible in the movement history and contribute to neither count.
5. Add a brief reason and choose **Save in study** or **Save JSON**. Loci rechecks the original file before saving. Each saved proposal starts from the vendor labels. A higher count alone cannot establish that the new edge is more accurate.

Use **Review saved fields** in a study with no open image or **File → Open molecular data** to reopen a comparison. A self-contained comparison contains all four focus crops, both masks, detected molecules, coordinates, IDs and the note. Treat it as research data. Reopening recalculates assignments from the saved pixels. **Verify with original ZIP** also checks the full section and reconstructs the field.

A portable study includes the saved fields only after confirmation. It leaves out the whole Xenium ZIP and private assistant grants. A recipient can use **Export JSON** to produce the same comparison for the [CLI](CLI.md#inspect-molecular-data). Optional [assistant access](AGENT_ACCESS.md#share-one-fields-counts) is limited to counts.

### Inspect spatial gene expression

Open the section’s `tissue_hires_image.png` in the study. Under **Analyze → Spatial expression → Import section**, enter its Space Ranger version, library ID, section and sample. Choose the matching `spatial` folder and filtered feature-barcode H5 matrix. The current profile supports 10x Visium CytAssist FFPE Gene Expression with Space Ranger 2. The operator identifies files from the same acquisition. Loci checks their fingerprints, matrix identity, barcodes and image geometry. [Coordinate reference](CYTASSIST_RESOURCES.md#coordinates-and-expression-units)

Search by gene symbol or load a feature ID. Click a spot or enter its barcode to read the original integer UMI count. A measured zero means the feature was present in the filtered assay and had zero counts at that spot. An excluded position has no filtered-assay measurement. A missing feature, unknown barcode or disconnected original is reported separately.

Import a second section and choose **Compare registered images** to view the same gene over both H&E images. Pan, zoom or inspect a spot in either pane. Each section has its own image coordinates and can reuse barcode strings at different tissue positions. Choose a shared colour maximum to put both overlays on the same scale. Each spot readout includes the original integer UMI count.

Choose **UMI per 10,000 spot GEX UMIs** for a descriptive linear overlay in the active image or split comparison. The value is 10,000 times the selected gene’s UMI count divided by the sum over all Gene Expression features in that spot’s original filtered matrix. Each section uses its own matrix. A measured zero gene count displays as zero when the denominator is positive. A magenta outline marks an undefined ratio at a spot with zero library size. Inspection shows the spot total alongside the original count and ratio. Section summaries retain raw UMI units.

The factor of 10,000 sets a reporting unit. The display uses the library-size scaling step without a logarithm, pseudocount or imputation. Spatial library size can reflect cell density and tissue region as well as technical variation. The two section views support descriptive inspection only. [Counting and normalization references](CYTASSIST_RESOURCES.md#coordinates-and-expression-units)

### Review a tissue count after redrawing its boundary

1. Choose a gene, then **Region counts → Draw region**. Save a rectangle or polygon on the H&E image. Use **Back to counts** and select the region. Spot centres inside or on the boundary contribute to the count. The totals separate positive measurements, measured zeros and excluded positions.
2. Choose **Save count & view**. Loci keeps the original boundary, feature ID, section, spot membership and raw values. Reopen **Spatial expression → Review saved count** or select an earlier entry under **Saved count**. Keep the four registered originals available for verification.
3. Choose **Draw comparison region**, draw and save the revised outline, then use **Back to counts → Compare with**. Pick the new region explicitly. The dashed line shows the saved boundary and the solid line shows the current one. Choose **Entered** or **Left** and click a barcode to locate a position on the tissue. The plus and minus marks indicate a change in membership. The same section and feature supply both raw sums, even when the colours use a normalized scale.
4. Open **Comparison summary** to select the aggregate text. **Export saved count** writes the original observation rows and provenance. To keep the revised count as well, choose **Save as new count**. Both remain available when the current drawing or bookmark changes.

**Save spatial view** keeps the selected section, comparison, feature, spot and display settings. A comparison against a live drawing is temporary. **Save study as** preserves external links and copies managed originals. [Moving a study with its originals](CYTASSIST_RESOURCES.md#taking-registered-sections-to-another-computer)

If one registered section’s acquisition folder moves, select the section under **Spatial expression** and choose **Preview moved acquisition folder**. Select the acquisition root containing the filtered H5 and a `spatial` subfolder containing the hires PNG, positions CSV and scale-factors JSON. A flat folder containing the four files also works. Matching uses the original SHA-256 for each role and accepts renamed files with the same extension. The preview shows each role as matched, changed, missing or unreadable. All four originals must match before **Apply spatial relink** is available. Apply verifies the files again and updates the private locations together. The saved view and spot counts stay tied to the same section and image identities.

## Medical, temporal, and registration work

### Medical research sources

Loci imports documented scalar subsets of NIfTI, NRRD, and explicitly selected conventional CT/MR DICOM series with declared geometry. Choose **Open as → Medical research**, inspect **Image info** (orientation/frame, units, and calibration), and use **Window** and **Level** for viewing. Confirm displayed geometry before opening **Explore in 3D** or MPR. Loci makes no de-identification, diagnostic, clinical-preset, or clinical-performance claim.

### Track over time

If there are no labeled results yet, **Segment & measure** opens the analysis tools for the current frame. Save results at two or more time points, then return here. If a movie does not meet an OrganoidTracker input requirement, expand **OrganoidTracker positions** or **OrganoidTracker lineage** for details. Saved positions and graphs stay visible.

To inspect a published or locally generated OrganoidTracker v1 graph, choose **Analyze → Track over time → OrganoidTracker lineage** with its calibrated 3D OME-TIFF movie. Select the matching `.aut` file, then choose **Review lineage tree**. Follow a family on its actual time axis, visit both ends of a link on the image, correct a division and export the full history. The [lineage guide](ORGANOIDTRACKER.md) explains supported clocks, gap handling and revision-bound assistant access.

To find nuclear centers in a calibrated 3D organoid movie, open **Model Zoo → OrganoidTracker 2.0 → Detect nuclear positions**. Select the nuclear channel, time point and region, then choose **Preview positions**. Inspect the marked section and choose **Save positions** to keep the coordinates and original fluorescence at each center. After reopening, choose **Open saved positions** and select a row to return to that nucleus. [Model setup and supported sampling](MODEL_LIBRARY.md#organoidtracker-20)

Select the target Time frame in **Image & channels** and create or select exact timed result revisions. Open **Analyze → Track over time** (or select a saved tracking result in **Layers & results** to open it directly) to inspect verified distance/speed units, link objects across timepoints (including **Speed over elapsed time** with an optional **Distance cap**), and review ambiguous associations before publishing. Tracking records preserve selected timepoints and settings; repeated frames, planes, patches, or objects do not become independent biological samples simply by being numerous. See [assay measurements](ASSAY_MEASUREMENTS.md).

In **Migration measurements**, select a track in a saved 2D series to see the matching object on the image. Step through observations with the arrow buttons, drag the slider or choose **Play observations**. Playback waits for each image to load. Use elapsed time in the table to judge how quickly a cell moved.

To compare area around an event, choose an observed frame under **Time zero for track**. The table shows seconds from that event alongside the original frame and elapsed time. Gaps stay missing. **Clear time zero** removes the comparison.

Expand **Radial intensity over time** to compare the centre of a tracked
object with a surrounding ring. Choose the signal channel, width and number
of rings. Click a frame in the table to see its mask and all ring means.
Distances use the saved calibration, or pixels if the movie has no physical
scale. The image marks the sampled centre in cream and the selected ring
in teal. Missing observations stay blank.

To measure movement of the same object, expand **Particle motion** and
choose **Measure motion**. **Steps by frame** takes you from a jump back
to the image. **MSD by lag** groups squared displacements by elapsed time.
When frame intervals vary, **Scheduled frames** also shows the duration
range. Check the number of pairs and any gaps before comparing lags.
Distances use the saved calibration or pixels. If tracking used registration,
motion includes those shifts. **Export motion** saves steps, lags and tracking
history for a reviewed track.

### Register and resample

Open **Analyze → Register & resample** when an explicit transform or resampling grid is required. Inspect source geometry and compatibility first. Registration and resampling create explicit derived state with recorded transforms and grids—they never silently replace an original source or establish biological correspondence. See [registration](REGISTRATION.md).

## Find and export results

### Find an earlier result

Choose the magnifying glass beside **Layers & results**, or press **⌘ Shift F** on Mac or **Ctrl Shift F** on Windows. Search across the study or restrict the list to the current image. For example, enter a filename fragment and `watershed`, then choose **Reviewed**. Every search word must match. Results are in reverse save order, up to 50 per page.

- Search by image name, method, result kind, saved date (`YYYY-MM-DD`), image ID, result ID or part of the revision hash. **Record** shows the complete identifiers and saved timestamp. Check the revision when two runs look alike.
- From the search field, press **Down** to move into the list. Use the arrow keys or **Home** and **End** to move between results. Press **Enter** on the result to inspect it. **Escape** closes search.
- For a result removed from the working list, choose **Cleared results**. Select the row, check **Record**, then choose **Restore result**. If its image is closed, Loci offers to reopen the image and restore the result together. **Undo** reverses that change. **Manage images & results** also lists closed images and cleared results in pages.
- If a saved revision, review or working list changes during paging, refresh the search. A result can still be found while the original image drive is disconnected. To inspect original pixels, reconnect the drive or relink the matching file.

Search reads saved metadata. It does not inspect the values in a measurement table, rerun a method, or change any review.

### Inspect provenance, review, and export one result

Open **Results → Details & export**. If needed, choose a saved revision under **Results on this image**. Large indexed results have a dedicated inspector and export workspace.

**Export a table for analysis**

1. In **Export**, open **Export scientific data**. Choose **Current result** or **Choose study results**, then **All objects** or **Named groups**. Plot filters and zoom leave the CSV scope unchanged.
2. For a new measurement, choose **Export data package…** and a new destination. Loci checks the entire current table before opening the picker. You can choose **Preview data** to see example rows first. Multiple revisions, saved groups, excluded results and agent-triaged results require a separate preview.
3. **Provisional data** preserves the recorded status. **Reviewed data** requires a researcher decision on every selected revision. The package includes `objects.csv`, `measurements.csv` and Python and R readers. Choices persist across tab switches.
4. After saving, check the destination and object count. **Saved files & verification** shows the manifest hash, exact revisions and example rows. **Export again…** uses the same prepared scope at a new destination. See [scientific data packages](SCIENTIFIC_DATA_EXPORT.md).

**Check a result or reproduce a run**

- In **Details → Preview rows**, expand a row with the arrow on the right to compare channel values side by side. The same table appears below **Segment & measure**. **Enter** toggles statistics without moving the image. **Space** selects the focused object. Use **↑** and **↓** to move between objects and **Esc** to close the statistics.
- Loci only pools complete tables with compatible measurement kinds and units. Missing or non-finite entries are excluded and reported. Missing units are labelled unspecified.
- **Analysis details** shows the method, channels, measurement basis, region, settings, parent steps and **Technical record**. **Technical identity** shows the source, result ID and full revision hash.
- Use **Copy analysis request** for the verified request. For eligible original native 2D CPU Components results, **Copy CLI recipe JSON** and follow **Run from CLI** to replay the recipe in a saved study.

**Save the full result bundle**

Open **Export → Result bundle**. After assessing this revision, choose **Mark reviewed** if needed. Object results also offer this action in **Details**. Choose **Export result** to save the arrays, applicable labels and measurements, methods, history and integrity hashes. A processed microscopy image includes the filtered pixels in `image.ome.tif` and `image.npy`.

**Review history** preserves human decisions and agent triage, including reasons and coverage. Agent triage alone cannot authorize reviewed export. Editing labels creates a new unreviewed revision. A review records an assessment and does not establish independent validation.

### Explore object populations and spatial density

- **Statistics & objects** opens first under **Results** for a selected
  object result. Choose X and Y measurements. Select a point to see its
  label and **Locate** to find it on the image. Use **Add range** and
  **Apply filter** to narrow the population. **Object table** jumps to the
  rows. **Go to object label** finds a label in the current filtered order.
  **Previous object**, **Next object** and arrow keys cross page boundaries.
- In **Relationship**, open **Axes, gates & groups** to switch either axis
  to log10 or draw a gate. A log axis omits nonpositive values and reports
  their count. Select a point to copy an exact boundary value. Applying or
  combining groups shows the new membership on the image.
  **Export figure** preserves the axis scales.
  Choose the full range or the current view. **Export data** saves tables
  for all objects or explicit groups. It does not use chart zoom or filters
  to choose rows. See [object populations](OBJECT_POPULATIONS.md).
- **External labels and correction effects:** Adopt verified external label masks onto a native source plane ([external labels](EXTERNAL_LABELS.md)), then from a corrected revision choose **Show experiment effect** to compare direct parent and child revisions using the existing object-size endpoint and assigned biological replicates ([correction effects](CORRECTION_EFFECTS.md)).
- **Spatial donor density** (**Results → Spatial donor density**): Pool exact tissue-distance band results within declared donors and compare conditions while retaining counts, sampled areas, and exclusions. See [tissue distance bands](SPATIAL_DISTANCE_BANDS.md) and [spatial donor density](SPATIAL_DONOR_DENSITY.md).

### Organize studies, compare intensity, and export batches

Open **Results → Study & batch → Summary** to compare counts and means across images. Select one measured result per image and choose **Summarize**. Click an image name to inspect its exact result. Pending measurements stay provisional. **Export tables…** carries the selection into the data export. **Focus study** expands the workspace. **Show image** brings the canvas back alongside it.

In **Cells**, select one reviewed segmentation per sample-assigned field. Choose
the stored raw channel mean and compartment, identify the shared channel and
acquisition conditions, and explain why the fields can be compared. A saved
table keeps these choices and the original result revisions. This version
accepts up to 100 fields and 50,000 objects from dense results. A recorded zero,
an explicit null and a measurement absent from an object have distinct entries.

Select the object number in a row to inspect its outline on the source image. Selecting an
object in the image locates its row, even on a different page. Label numbers can
repeat between fields. Each row carries its own source, result revision and
label. After correcting a mask, review the new revision and create another
table to compare it with the saved observations.

- **Samples:** Search image or sample names in **Sources & samples**, filter by condition, replicate, or **Status** (**Missing metadata**, **Unassigned replicate**, **Has unreviewed results**, **Agent-triaged (needs signoff)**, or **No results**), expand a source's **Results** to **Inspect result** (with **Technical result identity**), or choose **Edit metadata**. Missing required metadata and an optional unassigned replicate are tracked separately; neither implies automatic readiness.
- **Intensity:** Compare saved raw mean intensities while preserving image and biological replicate grouping (including optional **Grid scope policy → Per-field focal plane (Z) or ROI crop** when calibration, scale, time, channel, and method match, plus **Within-replicate sensitivity & field balance**). Long decimals with an **≈** disclosure open via pointer or keyboard to show the exact stored spelling; calculations and exports always keep full precision. See [sample sheets and intensity](EXPERIMENT_INTENSITY.md).
- In **Summary**, when several methods are available, **Select by method…** adds matching results across images. If the same method has several revisions for an image, choose one yourself. Existing choices stay selected. **Edit selection** keeps the results you chose. If an image has no sample record, Loci shows image-level results only. With sample records, Loci averages object measurements within images, then image means within declared biological replicates. Condition means and sample SD use these replicate means. A missing replicate assignment never contributes to a condition estimate. An empty field has zero objects and no mean. Excluded results stay out of the estimates.
- Under **Images with outlines**, select the exact revisions, enter a **Folder name** and choose **Export counts & outlines…**. Supported whole native `uint8` RGB planes up to 16 megapixels write `counts.csv`, a provenance manifest, and native-resolution boundary-outline PNGs preserving relative paths (source pixels outside recoloured boundaries stay untouched). Pending results may be included without marking them reviewed. Choose a filesystem supporting atomic no-replace publication (such as APFS; exFAT on macOS is unsupported).
- Under **Reviewed result bundles**, choose whether to save the bundles, summary CSV or both. Batch execution stays bound to the batch-eligible method configured in **Analyze** (choose **Back to Analyze** if a single-image method such as Transmitted light is active). After every intended result has researcher **Mark reviewed**, choose **Export selected reviewed results** with **Reviewed bundles and summary CSV**, **Reviewed bundles only**, or **Summary CSV only** (count CSV and manifest without image/label bundles). Loci validates exact revisions and destination names before writing. Portable study export (**Results → Import & share results**) retains derived records while omitting private source paths; source-dependent work after import requires exact local relinking.

In **Intensity** and **Export scientific data → Choose study results**, large
lists show 50 revisions per page. Selections persist across pages. Duplicate
names are numbered across the entire list. If an exact revision becomes
unavailable, restore it or choose **Clear unavailable revisions** and check
your selection before continuing.

### Inspect a column from Python or R

Under **Results → Statistics & objects**, choose **Python or R column**.
Download the template for a measured 2D result. Fill the final column,
leave missing scores blank and keep every object. Choose **Link CSV…** to
locate a value on the original image. A new mask revision requires a new
template. This view lasts until you unlink or leave it. Keep the CSV to
link it again after reopening.

Keep the first seven columns as text, including the object labels. Name
the final column after the measurement, such as **Mean signal**. In R,
use `colClasses = "character"` when reading the template and
`row.names = FALSE` when writing it. In pandas, read with `dtype=str` and
write with `index=False`. Row order can change.

### Compare paired replicates

Under **Study → Cells**, choose a saved cell table and **Paired conditions**.
Choose the reference and comparison conditions, then match replicates using
your experimental records. Describe the pairing and select **Preview
comparison**. Inspect any unmatched replicates. Save the comparison and
select a point to see both values and the difference for that pair. Use
**Export paired figure…** for an editable SVG. Each complete pair contributes
one difference to the mean, regardless of its cell count.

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

With a verified 2D result over the source, **Auto**, the histogram and rendered export use the visible plane. Choose **Result region at source resolution** for its exact crop on the native grid. Changing Z, time or projection returns to the working image. To adopt the result's bounds for a measurement, choose **Use result region** in Analyze.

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

Pause over an image row, tool list or Settings category for half a second to see its details. Move to another item in the same group to read its tip immediately. Keyboard focus also shows guidance. Move away, scroll, activate a control or press `Escape` to dismiss a tip.

Open **Settings** from the header or the application menu, or press `⌘,` on macOS (`Ctrl+,` on Windows). Settings opens as an overlay over the current workbench. Choose a category in the sidebar or use **Search settings** to jump directly to a control. The arrows revisit categories. Select a theme in its preview grid. Use **Close settings** or `Escape` to return to the workspace (`Escape` clears an active search first).

- **Appearance:** Choose from eight themes—**Graphite** (default), **Black** (pure black application ground and 2D image surround with neutral gray controls), **Midnight**, **Paper**, **Aurora**, **Ember**, **Lagoon**, and **FIJI**—plus interface font, control density, text size, and motion preference. Appearance persists locally across workspaces without altering source intensities, channel colours, or figure exports.
- **Viewing & help:** Toggle the viewer **Scale bar** (shown only when usable calibration exists), **Overview navigator**, and **Control hints** (under **On-screen help**).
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
from its provider. The current Windows alpha uses a separate installer.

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

Open **Analyze → Connect an assistant**. Choose **Assistant client** (**Codex**, **Antigravity**, **Claude Desktop**, or **Web chat (file handoff)** for saving the current image and display settings without a live MCP connection), then choose **Access level** (**Custom permissions**, **Saved Cells table only**, **Inspect**, **Analyze**, or **Full study**). Set **Session permissions** (**By access level**, **Confirm changes in Loci**, **Allow granted changes**, or **Read only**) and, when delegated or saved-table access is selected, **Access expires** (**When revoked**, **After 24 hours**, or **After 7 days**). Check the effective scope summary and **Source and scope** (**Technical record** lists API coordinates, hashes, and resulting tool scope), expand **Customize permissions** to narrow grants or disclosures, then choose **Grant selected access** and select a new destination folder.

Follow the connection card to connect your host (**Open in Codex** when available, **Copy workspace path**, **Copy prompt**, **View first prompt**, **Show setup folder**, or **Copy terminal command**) and choose **Check connection** after starting a session. A prepared bundle is not an active session; the bottom status indicator reports live connection state. Source access, image disclosure, corrections, compute, review, and export always remain explicit grants.

### Follow work and edit a plan

Open the agent indicator in the bottom status bar to inspect connection state, permission mode, **Task plan**, assessments, and recent activity. Pending approval requests remain accessible from every agent section; inspect the requested operation, source, and recorded identity before approving or denying.

- **Follow agent:** Brings agent-inspected views into your workspace; turning it off leaves your view independent. Defaults for new workspaces live in **Settings → External agents** (display preferences only; they grant no access).
- **Edit a task plan:** When an external agent records a goal and steps under **Task plan**, choose **Edit plan** to update the goal, add or remove steps, or reorder them, then **Save plan** (recording changes without running anything). Edited steps reset to **Planned**, and the agent must read the new revision before continuing. If the plan changes concurrently while you edit, your draft stays visible and saving is blocked until you cancel and reload the latest plan.
- **Plans vs. execution:** Plan states are agent-reported; durable jobs and **Recorded activity** provide separate execution evidence. **Cancel plan** cancels the plan record; use **Stop job** to cancel a confirmed running job. A retained plan after disconnect requires an explicit resume from the external agent.

### Inspect evidence and review results

Open any source, result, workflow, or job link to inspect the exact recorded target (changed or missing targets never silently substitute another record). Expand **Recorded activity**, **Step evidence**, or the task record for full identities and provenance.

An **Agent assessment** records the agent's observations, stated limitations, and evidence links; it never substitutes for scientific result review. Choose **Review result** to inspect and record your decision on that exact revision. If underlying evidence changes, the assessment stays in history with a warning.

**Full study** pins the sources present at grant time (excluding later imports) and can allow agent triage and exports to new names in the chosen folder. Delegated agent decisions display **Reviewed by agent** (**Triaged by agent**) with stated reason, coverage, and authority, and do not satisfy researcher-reviewed publication. Marking the result reviewed in **Results → Details & export → Details** records your **Reviewed by researcher** decision while retaining the prior agent event; any label correction creates a new unreviewed revision. Inspect **Review history** before exporting. See [agent access](AGENT_ACCESS.md) for supported operations, setup, and revocation.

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
- **Replay a desktop recipe:** For an eligible original native 2D CPU Components result, open **Results → Details & export → Details → Analysis details → Copy CLI recipe JSON**, save the copied request as `recipe.json`, save the study via **File → Save as study…** if it is still a managed session, and run it against that `.loci-study` directory with a fresh retry key.
- **Output modes:** Interactive summaries preserve complete identities and numerical precision. Piped output defaults to JSON, `--json` explicitly emits full machine receipts, and `--plain` / `--no-motion` produce control-free output. The welcome animation and optional `loci logo --animate` are strictly bounded. See the [CLI guide](CLI.md) for study paths, object queries, validation, retry keys, review/export gates, and shell completions.
