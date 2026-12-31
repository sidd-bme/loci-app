# Work through Loci as a researcher

Private Mac development checks, 23–28 December 2026. Use this guide to repeat
the workflows or to observe where someone needs help. Start from copies of
public examples in a disposable study. Keep raw images unchanged. Reserve
terms such as *reviewed* for real scientific review outside these tests.
The automated journeys used simulated reviewer decisions.

## Inspect an acquisition before measuring

**Is the feature dim, or is it absent?** Open the compressed
Zeiss cell-division movie
with 10 frames. Choose channel 2, Z 11 and frame 10. In **Pixel detail**,
inspect X 300, Y 250. Toggle **Local contrast**. The detail brightens and
the pixel still reads 478. Open that series, save the study and reopen it.
Confirm the field, channel, Z and time before comparing measurements.

**Where do my two reference spectra fail?** In the [Convallaria scan](VENDOR_CONVERSION.md#reference-scan),
choose **Compare regions**. To repeat the arithmetic test, use the following
values in X, Y, width, height order. Coordinates start at zero.

1. Set A to `137, 73, 91, 43`, B to `412, 359, 63, 85` and Background to
   `0, 0, 1, 1`. The corner pixel is a repeatable test input. Choose a
   representative background and verified references for an experiment.
2. Choose **Unmix field** and **Export maps**. Switch from **A + B** to
   **RMS error**. Use **Inspect largest error** to check band 24 in the
   original image. Look for structures missing from the fit.
3. Under **Sample coordinates**, measure `146, 155, 151, 99`. The greatest
   mismatch now occurs in band 23. Export again. Compare the 29 spectral
   rows between exports. The maps stay on the original 512 × 512 grid.
   Use the validity mask to distinguish excluded pixels from zero signal.
   Interpret the fit
   before assigning any biological meaning to A and B.

**Did the object move, or did the interval change?** In **Track over time**,
use the public bead and yeast examples.
Select a saved track, open **Particle motion** and **Measure motion** using
elapsed time. Compare the lag table with scheduled frames. The eight adjacent
bead steps span 29.875–30.087 seconds. In the yeast check, select step 5
under **Steps by frame**. Inspect the mask after the missing observation.
The 541.29-second interval bridges the gap. Export the measured track and
check the missing row and units in `displacements.csv`. The bead movie uses
pixels and the yeast acquisition uses micrometres.

## Start with a question about one measured value

**Which field did my notebook measure?** The first two series of
[Project007.lif](https://zenodo.org/records/6606445) have the same file
digest and the same 512 × 512 grid. Their pixel sizes differ.

1. [Browse the acquisition](USING_LOCI.md#browse-a-microscope-acquisition)
   and compare series 1 and 2 at the same physical scale. Add both to a
   disposable study. Their XY spacings are about 0.241 and 0.181 µm.
2. On the fourth Z plane of each series, select connected components brighter
   than 50 in raw channel 2, minimum area 0.24 µm². Include objects at the
   border and measure channels 1 and 2.
   The private check found 109 and 82 objects. These are thresholded regions.
   In an independent calculation from Bio-Formats pixels, all 191 masks,
   areas, centroids and per-channel summaries agreed.
3. For series 1, export the object template.
   In R, subtract the median pixel count from each count. Leave label 2
   blank, reverse the rows and link the CSV. Locate label 47 with the
   keyboard. Its count is four pixels below the median.
4. In Python, use the original masks to average the stored channel 1
   pixels per label. Link that column instead. Label 76 has a mean of 0.75.
   Save the linked CSV, reopen the study and link it again to series 1.
   Try the same CSV on series 2. Loci should refuse it and clear the map.

**Which tissue spot contributed this observation?** Use the
[two public mouse sections and molecular cross-check](CYTASSIST_RESOURCES.md#molecular-cross-check).

1. Register both sections in **Spatial expression**. Inspect a spot with a
   measured marker. Choose **Find in molecular data** and select the H5AD.
   Keep the tissue and molecular windows side by side or use **Study** to
   return on a single screen. In a narrow window, switch between **Tissue**
   and **Plot & summary**. Select points on the plot and clear the selection
   from the table. The original image and its zoom should stay in place.
2. Compare `X` with `layers/counts`. Switch sections for the same barcode.
   In the example, `GTAGACCTGTCAACCA-1` has **101** and **111** Slc17a7
   UMIs in different sections. A lookup by barcode alone could silently
   select the wrong tissue. Check library, section and feature ID.
3. Choose a different observation and **Show in study**. Check the selected
   spot and its numerical value. The file range and the current section
   range can differ. Return from the image, confirm the selected matrix and
   check that a cancelled file change preserves the selection.
4. Draw and save a region. Reopen it and compare its membership and counts.
   Relink a portable copy to the original inputs. The study owns the saved
   region. The separate molecular window has temporary selection state.
5. Use the [local CLI](CLI.md#inspect-molecular-data) to look up both
   sections by barcode. Then use an exact observation ID to isolate one.
   In a terminal with the example files, try the following reads.

```sh
loci molecular markers.h5ad --matrix layers/counts --feature ENSMUSG00000070570 --barcode GTAGACCTGTCAACCA-1
loci molecular markers.h5ad --matrix layers/counts --feature ENSMUSG00000070570 --id section-1:GTAGACCTGTCAACCA-1
loci molecular ileum.zip --feature ENSMUSG00000074439 --id jedneilm-1
```

**Is this transcript assigned to the cell I am inspecting?** In the
[small 10x example](https://www.10xgenomics.com/support/software/xenium-onboard-analysis/3.1/resources/xenium-example-data),
open the intact ZIP through **Molecular data**. Choose Defa5, then
**Compare counts** with Igha. Sort by each marker. Switch the overlaid
marker without changing the selected cell. Check `niehkpen-1` (65 and 0)
and `jedneilm-1` (9 and 26). Narrow the window and select a dot on the
image. Check its transcript and quality under **Detections**. Switch to
**Cells** and back without losing that transcript. Select a neighbouring
transcript and use **Show cell**. Check that the same transcript stays selected. Showing
detections below Q20 must leave the counted values unchanged.

These actions use the same [Loci navigation](USING_LOCI.md#explore-molecular-data)
and [local read commands](CLI.md#inspect-molecular-data). Only an exact
registered tissue link can move the study to a spot. The 10x example is
artificially subset for format evaluation. Its cell masks and assignments
are original inputs. Edge cells may be incomplete.

## Trace one measurement without a tutorial

**Research question.** Can I trace a regional Gad1 count on intact mouse-brain tissue to an individual spot after closing the study? Use [CytAssist section 1](CYTASSIST_RESOURCES.md#reproduce-the-evidence). Start in a new profile with no study. Find the tissue image and the spatial registration controls, choose Gad1 and draw a central rectangle. Follow one nonzero spot, save the count and export the observations. Quit, open the study in another profile, reopen that count and export again.

The simulated first pass used the visible controls and substituted native file pickers. The initial version gave a vague opening instruction, could hide the drawing tool and sometimes returned to the whole section. In private Mac 129, search names the required image, the rectangle control opens in view and **Back to counts** selects the single new drawing. The spot list keeps its page as the count saves. A researcher can export immediately after reopening while the tissue image finishes drawing.

The same rectangle gave 325 measured positions, including 142 positives and 183 zeros. They summed to 747 UMIs. The whole-section value was 4,762. The spot `AAGAATTCTGGCTGCA-1` contributed four. After a fresh start, all 325 exported barcodes, positions and values agreed with the original positions CSV and H5. Different rectangles should give different results.

## Did the expression change or did the boundary move?

Use the [intact public Xenium Prime section](CYTASSIST_RESOURCES.md#full-section-and-boundary-comparison) and a new study. Follow the [boundary workflow](USING_LOCI.md#review-a-cell-boundary). These are software checks with a deliberately chosen edit. No person assessed whether this edit improves the segmentation.

1. Find `henhpofd-1`. Compare the focus channels and select Gria2. Of 16 visible cells, four have complete masks. Inspect the other 12 without assigning full-cell counts to them.
2. Use a nine-pixel **Add** brush near the shared edge. Check neighbour protection, undo, enable transfer and apply one dab at section pixel X 24,587 and Y 11,690 (field pixel 92, 74). Compare the proposed mask with the original.
3. Inspect transcript `281646776182932`. It moves from outside to the selected cell. In this example Gria2 stays at 18. All gene detections at Q ≥ 20 in the target rise from 1,205 to 1,234, while the neighbour falls from 2,353 to 2,328. Check the four newly assigned detections, 25 transfers and eight excluded movements.
4. Record the reason, save in the study, open the saved comparison and export JSON. Reopen a portable copy offline. Reconcile the counts, masks, moved transcript IDs and the exported file hash. Test an unrelated ZIP before matching the original. Use the [CLI](CLI.md#inspect-molecular-data) and optional [local assistant grant](AGENT_ACCESS.md#share-one-fields-counts) for the same field totals. Revoke the grant and confirm further reads fail.

## Why do the totals change with bin size?

One simulated researcher opened the [10x mouse intestine section](CYTASSIST_RESOURCES.md#visium-hd-regions-and-spatialdata),
selected **Muc2** by ID and drew a 370 × 276 µm test region. To reproduce
it, use [Edit bounds](USING_LOCI.md#compare-visium-hd-bin-sizes) with
X 1482, Y 1606, width 185 and height 138. This rectangle crosses a tissue
edge. It was selected to exercise the counting rules.

| Bin | Tissue bins | Positive bins | UMIs | Additional from adjacent tissue | Additional off mask | Omitted in region |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 2 µm | 19,743 | 4,359 | 6,609 | 0 | 0 | 0 |
| 8 µm | 1,311 | 1,063 | 6,890 | 217 | 64 | 0 |
| 16 µm | 329 | 308 | 6,622 | 64 | 140 | 191 |

At 8 µm, follow **From tissue beyond the region**. The first square at
X 1481, Y 1633 contributes nine UMIs. It is immediately left of the region.
Its parent bin is included because the center is on the left edge.
At 16 µm, follow **Omitted inside the region**. Six UMIs at X 1569, Y 1606
drop out because the bin center is above the region. No biological change
is implied by the difference.

Pin the original rectangle and change only X to 1732. None of the three
scales has tissue support. The comparison must show dashes. Set X to
1190. The new totals are 5,571, 5,739 and 5,622 UMIs. The two rectangles
have the same area but differ in tissue coverage. Use **Swap** to return
to the first one. Save that region and compare its CSV after
restoring a portable study with the H5 moved.

## Did training help on this field?

Use a copy of the study. Keep one untouched acquisition group for a
later test. If all available masks came from a threshold or another model,
select **Machine labels** and keep the exercise exploratory.

1. In **Cell models**, freeze a split by acquisition group. Check each
   example against the original field. A label count of zero and an
   unfinished annotation have different meanings.
2. Train a small model locally or use a verified target. Before sending
   anything, check the fields, destination, transfer estimate and permissions.
   If a connection drops, reopen **Runs** and check the existing run.
   Match its request and scheduler identity before taking any further action.
3. In **Compare results**, choose a method that could actually be used for these
   images. For Otsu, specify whether objects are bright or dark. For a
   fine-tuned model, inspect the parent comparison first. Keep thresholds
   fixed while inspecting the validation set.
4. Open one field. Focus the preview and press **1–4** to switch between
   the image, candidate, reference and baseline. Check the object count
   and F1 at each overlap threshold. A dash means the score is undefined.
   Look at native resolution for adjacent objects that merged or split
   and edges that shift. Save a model only if you can explain its use.
5. Reopen the study, check the model card and preview a different field.
   Keep the source, label revisions and comparison with the weights.
   A held-out test needs independent references and a fixed choice of model.

One [public BBBC039](https://bbbc.broadinstitute.org/BBBC039) example
shows why this matters. A CPU fit on a cluster used 18 training steps on
A20_s4, A21_s1 and A24_s9 from three plates. It returned 140 objects
in B12_s9 on a fourth plate. The machine reference had 87 objects
(connected components, threshold 350, minimum area 160 pixels, border
objects included). Otsu with bright foreground returned 84.
At an intersection-over-union threshold of 0.50, object F1 was 0.370 for
the fit and 0.889 for Otsu. A separate Mac fit returned 140 objects too,
with F1 of 0.379. The same count can hide different boundaries.

The reference and Otsu both used intensity thresholds. Their agreement
can reflect the shared method. This field cannot establish which
boundaries are biologically correct.

For a separate check, compare Compact and the fixed threshold with the
[published annotations](https://pmc.ncbi.nlm.nih.gov/articles/PMC6771982/)
on A18_s1. In the Mac walkthrough, Compact trained from scratch for 18
updates on the machine labels above. We also fine-tuned a copy for 18
more updates. We scored the original fit only. Its saved preview and
direct prediction agreed pixel for pixel. Of the 102 annotated nuclei,
Compact matched 32 with 129 predictions at IoU above
0.50. The fixed threshold matched 85 with 89 predictions. At IoU above 0.75,
the respective match counts were 1 and 81. A18_s1 was outside this fit
but had already been used in development. This example shows why to
keep a simple baseline and check object boundaries on separate images.

## Did the measurement change if every object still matched?

Start with two saved instance masks of the same image and crop. Use
[Compare masks](USING_LOCI.md#compare-saved-masks), record what each
mask represents and enter `0.5, 0.99` for the inclusive IoU thresholds.
Leave both predictions unreviewed. In this [private check on BBBC039
A20_s4](evidence/cellpose-family/README.md#private-tile-size-check-on-bbbc039)
the two **imported** ViT-B outputs used 384 and 256 pixel tiles.
You can repeat the workflow with your own labels. Cellpose-DINO
is not included in the app.

1. Choose **Show me the differences**. At 0.50 all 125 objects paired.
   All 125 pairs had different footprints. At 0.99 only 50 paired.
   The threshold changes the pairing without changing either mask.
2. Return to 0.50 and open **Changed masks**. Label 21 came first.
   Switch **Mask A** and **Mask B**. Look for the 28 pixels found only
   in B around the 881 shared pixels. Reopen the study and switch again.
   Both overlays should stay centered together. Loci keeps a closer zoom
   if you saved one.
3. Find the largest change in **mean intensity**. Choose **Matched** at
   0.50 and set **Rank by** to **|Δ| Raw mean**. Loci locates the first pair.
   Expand **Compare measurements and labels**. The first row in this
   example pairs label 90 with label 90. **Next** moves to label 124.
   Choose either label in the first row to return to it.
   Other comparisons can pair different IDs. For an independent calculation,
   ask a [read-only assistant](AGENT_ACCESS.md#shared-researcher-and-agent-workflows)
   to check every pair by original label and exact mask revision.
4. Select the first mask in **Layers & results**. Under **Results →
   Statistics & objects**, choose the channel mean for **X axis**.
   Enter the original ID in **Go to object label** and choose **Go**,
   then **Locate selected object**. Repeat with the other mask and its ID.
   **Results → Details & export → Details → Preview rows** shows per-channel
   means in the table. Use the arrow at the end of a row to compare its full
   channel statistics without moving the image. With a row focused, **Enter**
   toggles its statistics, **Space** selects the object and **Esc** closes
   the comparison. **Left** and **Right** show adjacent columns while the
   object ID stays in view. Read index coordinates in the order shown, such
   as Y, X. The separate x, y, z centroid uses the recorded distance unit.
   In expanded statistics, choose **Full precision** for unrounded channel
   values, the object measure and both coordinate sets. This also works
   with **Control hints** off. **Esc** returns to the object row.

Label 90 changed by 14 pixels. Its raw channel mean went from 964.380 to
992.260. Eight pairs had equal areas and different means. The source
pixels stayed fixed throughout. These differences describe how pixel
selection affected a measurement on one field. Neither prediction
establishes the true boundary.

## Check the rest of the workbench

These 35 tasks cover the workbench tools and the training flow. The last
column identifies the example or control exercised for each. The tasks
also include prompts for a future researcher walkthrough. See the evidence
below for the operations checked and the remaining gaps.
Use [the capability matrix](CAPABILITY_MATRIX.md) for supported scopes.

### Can I trust this image and measure it again?

| Tool | Research task | What to check | Example used in this pass |
| --- | --- | --- | --- |
| Image & channels | Compare a kidney stack at two depths. Detach Display and change a channel range. Inspect an orthogonal view and return to 2D. | Check the source coordinates, zoom, scale and raw value after returning and reopening. | Public kidney stack, MNI atlas and CT phantom |
| Convert image format | Convert a vendor field and reopen the output alongside an open microscopy image. | Check axes, native dimensions, calibration and a pixel crop. Keep decoder failures distinct from empty images. | Public CZI, LIF, ND2 and kidney conversions |
| Draw & measure | Draw a skin ROI and a line. Undo and redo an edit, then reopen the annotations. | Inspect vertices and units. The example JPEG has no verified physical pixel scale. | Public skin JPEG and authored annotations |
| Epidermal thickness | Place transects between explicitly named boundaries and export the table. | Preserve endpoints, reviewer state and pixel units. Print DPI cannot establish specimen scale. | Skin JPEG with scripted pixel transects |
| Register & resample | Apply a known transform to a duplicate plane and map a landmark back. | Verify displacement, grid, interpolation and which pixels fall outside the source. | Kidney pixels with known transforms |
| Preprocess | Preview two filter orders on the same kidney crop. Detach the editor and return. | Check the ordered settings, crop, channel and unchanged source values. | Public kidney planes and stack |
| Segment & measure | Preview bright objects on a Broad field. Save a result and inspect one object. | Confirm polarity, input plane, measurement channels, excluded edges and raw values. | BBBC039 and BBBC034 microscopy |
| Edit labels & ROIs | Split or remove a label and compare the revised result with its parent. | Preserve prior masks and review history. A downstream report must keep its original revision. | Returned labels and scripted corrections |
| Workflow builder | Reuse a recorded workflow on a second field, then change one input. Compare the full and filtered tables. | Review affected steps and settings. Check the intensity source, output bindings and cancellation. | Two BBBC039 fields, a public RGB skin image and controlled workflow graphs |

### Which model output can I use?

| Tool | Research task | What to check | Example used in this pass |
| --- | --- | --- | --- |
| Use a model | Compare a provisioned Cellpose run with a manual repeat and inspect an external return. | Check checkpoint, runtime, licence, input bounds and whether the output is a label, point or prediction. | BBBC034, a BioImage.IO model and external returns |
| Train & adapt | Under **Segment & measure → Reusable methods → Train & adapt…**, mark generated examples as machine labels, freeze a split, train and apply to another field. | Inspect full fields, parent checkpoint and excluded examples. Reused development data cannot qualify accuracy. | BBBC039 with machine labels |
| 2D nuclei | Preview StarDist, cancel and retry on one fluorescence plane. | Reopen the saved mask and verify the checkpoint and object count. | StarDist fluorescence example |
| Nuclei and cells | Segment registered compartments with InstanSeg and inspect a nucleus and its cell. | Check the two label grids and pairing. Keep unpaired objects visible. | InstanSeg two-compartment example |
| µSAM box prompt | Prompt one target and save the resulting mask. | Match box, image plane and returned pixels at native resolution. | µSAM image and box reference |
| Phase-contrast cells | Use LIVECell on a phase field. | Keep the source visible while checking crowded borders and the cold reopen. | LIVECell phase image |
| Virtual nuclear stain | Compare the DynaCell prediction with the phase stack. | Keep predicted values distinct from measured fluorescence. | DynaCell phase stack, 40 planes |
| Epidermis model | Inspect the PUMA output on a public H&E field and edit a compartment. | Retain original predictions and show the correction separately. | Corner of PUMA TRAINING004 |
| Brain extraction | Run MindGrab on the MNI atlas and overlay the output in several planes. | Verify mask geometry and intensity preservation on the original grid. | MNI population template |
| 3D plant cells | Cancel and repeat PlantSeg on the ovule example. | Check wall signal, calibrated spacing and saved labels at adjacent depths. | PlantSeg ovule stack |
| Embryo boundaries | Follow a predicted boundary through a light-sheet volume. | Compare probabilities with the acquired pixels before interpreting a boundary. | Mouse embryo example volume |
| 3D restoration | Compare CARE with the low-light planarian stack. | Check the numerical result and retain the acquired signal for measurement. | CARE planarian stack |
| 3D nuclei | Inspect Tapenade labels in a nuclear volume. | Check Z sampling and contacts through orthogonal slices. | Tapenade example stack |
| Detected points | Locate a Spotiflow detection on the registered channel, then count inside objects. | Preserve subpixel coordinates, the mask revision and points outside labels. | Spotiflow fluorescence with authored regions |

### What contributes to a reported number?

| Tool | Research task | What to check | Example used in this pass |
| --- | --- | --- | --- |
| Spatial expression | Follow a repeated barcode between tissue and the molecular table, then count a region. | Use the two-way walkthrough above. Inspect matrix units and the range of each legend. | Two CytAssist sections, H5AD and separate 10x ileum example |
| Fluorescence & field assay | Count objects in tissue distance bands on a calibrated section. | Show counted objects, inspect exclusions and check area units and missing metadata. | Public kidney and authored compartments |
| Nuclear & cell shape | Compare perimeter in one plane with surface and contact area in the stack. | Check anisotropic spacing and the contribution of each exposed face. | Kidney plane, stack and known contact |
| Track over time | Inspect a movie, flag an uncertain association, then reopen the graph. | Keep frame identity, time units, gaps and the reviewed link. | Position79 movie and OrganoidTracker example |
| Wound closure | Map three source masks to acquisition times of 0, 24 and 48 hours. | Check empty final mask, initial area, interval units and exported pixels. | One SKOV field at three time points |
| Statistics & objects | Select a tail of the distribution, find a cell and clear the filter. | Inspect denominator, units, missing values and the restored image selection. | Known numerical controls and saved measurements |
| Spatial donor density | Compare fields with and without sample metadata. | Check areas, exclusions and donor grouping. Verify the zero-donor case before plotting. | Controlled donors and missing donor metadata |
| Study & batch | Apply the sample sheet, restart an interrupted plate run, compare and save raw intensities. | Match field revisions. Use the [CLI comparison](CLI.md#compare-raw-intensity-across-images) to export the same snapshot. | BBBC013 fields A01 and A12 |
| Details & export | Reopen a correction, inspect exact revision details, and export provisional CSV data or a human-reviewed result bundle. | Check source fingerprint, settings, human **Mark reviewed** vs provisional status, units and independent readback. Never overwrite an existing export. | Public measurement exports and scripted reviews |
| Import & share results | Return labels from another tool and restore a portable study in a fresh profile. | Test wrong grid, stale input and missing originals before relinking a matching source. | Returned masks and portable CytAssist study |
| Connect an assistant | Start in inspection mode. Authorize one job while zoomed in, decline another, then revoke. | Confirm exact scope, human selection and zoom, result identity and access after revocation. | BBBC039 with local clients and BBBC034 with Codex |
| Remote compute | Stage a public field, approve transfer, reconnect after submission and retrieve the result. | Recover the same scheduler run, compare locally, attach once and retire only its owned files. | PBS CPU run on BBBC039 A18_s1 |

## What changed during the walkthrough

| Where the task stalled | Change in private build 128 | What remains |
| --- | --- | --- |
| A modal molecular file hid the study and a repeated barcode could be hard to locate. | A separate, resizable window can move between screens. Image and file selections work in both directions. Narrow windows keep the row and measurements beside the tissue or plot. Each legend names its range. | File selection is temporary. A simulated display change preserved the live view. A physical unplug during a session still needs observation. |
| A stale search result or a different matrix could silently change the selected gene. | Editing a query or following a study link clears old results. An absent feature ID pauses the comparison. Keyboard search gives an exact ID priority. | File authors still need to identify the matrix units. |
| At laptop widths the loading message moved the tissue. A selected transcript could appear below the visible area. | Progress shares the image dimensions readout. A dot opens its detection beside the same image. Selections use an even tint and keyboard focus surrounds the control. | Long IDs can still shorten in a column. Read the full ID in the selected record. |
| The same method label appeared for a saved workflow and a direct run. A filtered export could look like two contradictory counts. | Show the workflow revision in the layer list. Keep the review and export states distinct. Explain which table contains all objects and which pixels supply intensity values. | A selected population never removes labels from the image. See [workflow exports](WORKFLOWS.md#execute-review-and-export). |
| A terminal preview hid a target beyond the first 12 rows. | Look up an exact ID or all rows with one barcode. Whole-file gene totals stay separate from individual cell counts. | Inspect the sample and section before comparing the values. |
| Comparing two markers meant finding the cell again. | Sort paired counts, swap the overlay or follow a transcript to its assigned cell. | The small example stays read-only. Use a [supported intact section](#did-the-expression-change-or-did-the-boundary-move) to compare cell boundaries in build 129. |
| Similar filenames, a wrong mask grid and silent edge exclusions made counts hard to audit. | Show mask names in tools and layers, catch grid mismatches earlier and offer **Show counted objects**. | Physical measurements still require an explicit scale. A technical control cannot establish a donor. |
| A volume change could lose the previous image view. Large previews gave little feedback. | Retain the 2D view, report the cost of refinement and explain cancellation. | Check very large slides and stacks on the target hardware. |
| An hours-long assay required mental conversion to seconds. | Enter time in hours, minutes or seconds. Keep the original entry and show the closure table before the plot. | Check acquisition times against the source record. Missing frames and empty masks are different. |
| A fresh model launch or large label file could look stuck. | Name the required model file, explain first-run delays and show the memory needed. A changed allowance invalidates the earlier preview. If a StarDist job is slow to register or cancellation fails, Cancel becomes available again. | A cold StarDist setup still exceeded the scripted wait on this drive. Warm runs and reopening passed. |
| The assistant approval could interrupt a view save. Remote authorization lacked enough context. | Save pending navigation first. Show the requested channels, direction, target and resources as applicable. Separate submission, retrieval and attachment. Reuse an existing attachment on recovery. | A real model session was exercised with Codex. Testing generated Antigravity configuration via the local SDK covers that protocol path only. |
| The terminal offered a desktop job for exporting saved comparisons. | The local CLI now accepts an exact report ID and fresh destination. See [the command sequence](CLI.md#compare-raw-intensity-across-images). | The desktop still requires a native picker. MCP permissions stay scoped. |
| The reader could inspect a CZI yet fail on an image tile. | Mac users see the JPEG-XR decoder's Java architecture requirement and the alternative OME-TIFF route. | The user supplies the compatible reader. Loci never switches runtimes automatically. |

## Evidence and boundaries

This pass used a private branch from `638f85f5` (127) through local Mac
development iterations of 128. Automated desktop work used the packaged
application, isolated profiles and substituted file pickers. No person
reviewed these masks for the study. Treat an export or restart test as
evidence of behaviour. Model accuracy, clinical performance and research
usability with independent participants remain open questions.

**Images and measurements**

- On a 512 × 512 crop of BBBC039 A06_s6, a Gaussian filter (σ = 1 px),
  Otsu threshold and four-neighbour labelling gave 49 objects. The saved
  filter selected 38. A separate calculation matched every label pixel and
  588 measurements to within 3 × 10⁻¹⁴ in their recorded units. The
  exported label grid still contained the 11 excluded objects.
- On a public 1,280 × 960 skin JPEG, a second workflow measured dark regions
  using the weighted RGB intensity before smoothing. A separate calculation
  matched all 1,228,800 label pixels, including background, and all 408 means
  to within 2 × 10⁻¹⁴. The area filter retained 372 regions. These numbers
  check the colour conversion and the export. They have no cell or stain
  interpretation.
- On a public calibrated kidney image, 886 of 923 components remained
  after border exclusion. A technical distance check against the left
  column gave 99, 288 and 499 objects in the 0–100, 100–300 and 300–700 µm
  bands. The expected counts came from direct array calculations. The
  control supplied no donor identity. A separate 128 × 128 × 8 native
  crop gave 60 plane and 87 stack objects. The test checked perimeters,
  surface areas and an authored contact with 213 shared faces.
- Public microscopy controls covered native 2D and 3D compartment values,
  colocalisation, puncta, threshold edge cases, processing, resampling,
  authored transforms and original IDs after an external label edit.
  Registration used controlled transforms. The synthetic donor and
  statistics tests exercise arithmetic and disclosure.
- A public skin JPEG supported pointer geometry, transect recording,
  undo, interchange and export in pixels. The Position79 movie exercised
  dependent timepoints, track correction and reopening. The 600-second
  interval came from experiment context. There was no independent lineage
  ground truth. A separate four-tile test used a single one-megapixel plane.
- The [Mariotto et al. dataset](https://doi.org/10.5281/zenodo.21779854)
  (CC BY 4.0, P2 CT F9) supplied three images with deposited COCO masks.
  Independent decoding gave 2,020,788, 272,520 and 0 open pixels. At
  24 hours the observed area decrease from baseline was 86.51%.
  All three exported grids matched the independently decoded masks.
  Both interval rates and all 11 files matched after reopening. This describes the submitted
  masks only. See the [scratch assay method](https://journals.plos.org/plosone/article?id=10.1371/journal.pone.0232565)
  for the role of the initial area. These observations cannot isolate cell
  migration from other processes.
- Stack tests included orthogonal views, linked physical coordinates,
  rendered figures, derived masks and return to 2D on public kidney,
  a CT calibration phantom and the [MNI atlas](https://www.bic.mni.mcgill.ca/ServicesAtlases/ICBM152NLin2009).
  Additional fixtures exercised SVS and NDPI navigation, IMS, OME-Zarr,
  BigTIFF, raster formats, NIfTI, DICOM and NRRD. The phantom and atlas
  provide geometry checks.
- The [pinned vendor inputs](VENDOR_CONVERSION.md#jpeg-xr-czi-on-apple-silicon)
  produced variable 32 × 24 crops from ND2, LIF, processed PALM CZI
  and the JPEG-XR CZI using the x86-64 JDK. The arm64 JDK refused the
  same JPEG-XR crop at (16,360, 10,330) without adopting any output.
  The TIFF checks share the Bio-Formats decoder. A separate two-channel,
  three-depth LIF selection retained its acquisition metadata on reopening.

**Models and reuse**

- Local exercises included Cellpose-SAM v2, µSAM, StarDist, a BioImage.IO
  ONNX model, PUMA, LIVECell, InstanSeg, PlantSeg, embryo boundaries,
  DynaCell, CARE, OrganoidTracker, MindGrab, Tapenade and Spotiflow.
  A separate return path exercised externally generated results including
  Noise2Void 2 for SEM. Mesmer remains an external, rights-dependent
  path. No licensed Mesmer inference was performed.
- A public planarian CARE check matched the upstream implementation over
  119,808 voxels. A registered spot test used authored regions and a
  deliberate channel mapping. The tests preserve the distinction between
  detections, model estimates and acquired values.
- [BBBC039](https://bbbc.broadinstitute.org/BBBC039) supplied crops for
  experimental training and adaptation with machine-generated labels.
  Three fields were used to train, one for development validation and
  one for a prediction exercise. Development exposure and correlated
  fields preclude an independent benchmark. Workflow checks also exercised
  cancellation, explicit restart and reuse of completed work.

**Image-linked tables, CLI and compute**

- [Vitessce](https://pmc.ncbi.nlm.nih.gov/articles/PMC11725496/) describes
  coordinated views. [SpatialData](https://pmc.ncbi.nlm.nih.gov/articles/PMC11725494/)
  explains why spatial selections need an explicit coordinate relationship.
  The choice of a movable Loci window with a verified study link is a
  design inference. The AnnData reader matched 27,270 stored values and
  4,545 PCA pairs. The Xenium check matched 1,985 original transcript
  records and 32 nonzero matrix entries across 36 cells with independent
  AnnData and Parquet readers. A separate controlled copy kept only the
  original Mbp counts in `raw/X`. Switching from Slc17a7 stopped the
  comparison. Explicitly choosing Mbp gave 19 and 9 raw UMIs at the same
  two locations. Returning to Slc17a7 restored 101 and 111.
- On the laptop display with the app already open, the 4,545-row example
  showed a first row after 418 ms and after 317 ms on reopening. These
  timings include a scripted picker and a check for a visible row. For
  three cycles of Mbp, Gad1 and Slc17a7 in build `36560931`, median time
  from marker click to matching rows was 19.7 ms without a link and
  117 ms with a section linked. The corresponding times after two animation
  frames were 46 and 130 ms. Nine observations per mode describe this
  session. Larger acquisitions need separate timing. Native image
  refinement can continue after the table is ready.
- On [BBBC013](https://bbbc.broadinstitute.org/BBBC013), fields A01 and A12
  contributed 297 and 164 objects. The batch resumed after interruption.
  All 461 saved FKHR-GFP raw means matched pixel sums divided by area.
  Both readers verified the exported package. Biological replicate IDs
  were unknown, so the two condition means and standard deviations stayed
  null. Keep the mean of object means distinct from a pixel-weighted mean.
- Codex and Antigravity configurations were exercised with a local MCP
  client on BBBC039 A06_s6. At a bright threshold above 520 and a minimum
  size of 20 pixels, an independent four-neighbour count reproduced all
  67 objects. Both tables matched. The CLI checked 536 numerical entries
  per result and returned a point inside label 67 at Y=517, X=170.
  The interactive session left every study file and the input unchanged.
  An earlier live Codex run on public BBBC034 matched the six manual-run
  Cellpose objects with the same checkpoint and settings.
- On an approved PBS CPU queue, a 256 × 256 public BBBC039 A18_s1 crop
  used C0/Z0/T0 and a bright threshold above 1,000. The attached result
  contained 13 objects. Across 208 numbers, only floating-point differences
  in principal radii remained versus local execution, at most
  1.60 × 10⁻¹⁴ px. The exercise checked denial, limited tool visibility,
  separate transfer approvals, restart, exact attachment and cleanup.
  No GPU, paid queue, multi-node scaling or protected data was involved.

For exact revisions and the current qualification boundary, see
[release status](RELEASE_STATUS.md). The catalog contains many operations
under each destination. This walkthrough does not claim a separate manual
session for every operation, operating system, file subtype or model variant.
