import type { ModelLibraryCitation, ModelLibraryEntry, ModelLibraryLinkId } from "./model-library";
import { gridDescription, specialist, specialistIds, type SpecialistId } from "./specialists";

const journal = "Peer-reviewed journal article";
const conference = "Peer-reviewed conference paper";
const publications = {
  painting: ["cell-painting-paper", "10.1038/s41467-024-45999-1", "Moshkov, N. et al.", 2024,
    "Learning representations for image-based profiling of perturbations", "Nature Communications", journal],
  nimbus: ["nimbus-paper", "10.1038/s41592-025-02826-9", "Rumberger, J. L. et al.", 2025,
    "Automated classification of cellular expression in multiplexed imaging data with Nimbus", "Nature Methods", journal],
  roots: ["root-foundation-paper", "10.64898/2026.05.14.725129", "Smith, A. et al.", 2026,
    "A Root Foundation Model for Zero-Shot Segmentation", "bioRxiv", "bioRxiv preprint (not peer-reviewed)"],
  collagen: ["cocomasld-paper", "10.1097/HEP.0000000000001811", "Wojciechowska, M., Thing et al.", 2026,
    "Decoding fibrosis: Transcriptomic and clinical insights via AI-derived collagen deposition phenotypes in MASLD", "Hepatology", journal],
  enteric: ["enteric-paper", "10.1242/jcs.261950", "Sorensen, L. et al.", 2024,
    "Gut Analysis Toolbox – automating quantitative analysis of enteric neurons", "Journal of Cell Science", journal],
  subcell: ["subcell-paper", "10.64898/2026.11.10.765799", "Mishra et al.", 2026,
    "SubCellSeg: A generalist model for subcellular structure segmentation in 3D fluorescence microscopy", "bioRxiv", "bioRxiv preprint (not peer-reviewed)"],
  trailmap: ["trailmap-paper", "10.1073/pnas.1918465117", "Friedmann, D., Pun, A. et al.", 2020,
    "Mapping mesoscale axonal projections in the mouse brain using a 3D convolutional network", "PNAS", journal],
  vnc: ["vnc-model", "10.5281/zenodo.6406804", "Pape, C.", 2022,
    "MitchondriaEMSegmentation2D", "Zenodo", "Zenodo model package record"],
  mitoem: ["mitoem-paper", "10.1007/978-3-030-59722-1_7", "Wei, D. et al.", 2020,
    "MitoEM Dataset: Large-Scale 3D Mitochondria Instance Segmentation from EM Images", "MICCAI", conference],
  nereid: ["platynereis-paper", "10.1016/j.cell.2021.07.017", "Vergara, H. M. et al.", 2021,
    "Whole-body integration of gene expression and single-cell morphology", "Cell", journal],
  myelin: ["axon-bf-paper", "10.1038/s41598-022-10066-6", "Daeschler, S. C., Bourget, M.-H. et al.", 2022,
    "Rapid, automated nerve histomorphometry through open-source artificial intelligence", "Scientific Reports", journal],
  scsplit: ["scsplit-paper", "10.52202/085713-2160", "Ashesh and Jug, F.", 2025,
    "scSplit: Bringing Severity Cognizance to Image Decomposition in Fluorescence Microscopy", "NeurIPS", conference],
  cochlea: ["cochleanet-paper", "10.1016/j.ymthe.2026.10.025", "Roos, L., Diniz, A. M. et al.", 2026,
    "CochleaNet: Deep learning-based image analysis for cochlear connectomics and gene therapy", "Molecular Therapy", journal],
  dncnn: ["dncnn-paper", "10.1109/TIP.2017.2662206", "Zhang, K. et al.", 2017,
    "Beyond a Gaussian Denoiser: Residual Learning of Deep CNN for Image Denoising", "IEEE Transactions on Image Processing", journal],
  mgx: ["morphographx-paper", "10.7554/eLife.72601", "Strauss, S. et al.", 2022,
    "Using positional information to provide context for biological image analysis with MorphoGraphX 2.0", "eLife", journal],
  phase: ["phase-pancreatic-model", "10.5281/zenodo.8186255", "Arganda Carreras, I. and DeepImageJ", 2023,
    "Pancreatic Phase Contrast Cell Segmentation (U-Net)", "Zenodo", "Zenodo model package record"],
  nafnet: ["nafnet-paper", "10.1109/ISBI61048.2026.11515733", "Rey-Paniagua, G. et al.", 2026,
    "NAFNet-GAN: An Adversarial Framework for Supervised Fluorescence Microscopy Denoising", "ISBI", conference],
  scratch: ["scratch-model", "10.5281/zenodo.23453791", "Mariotto, N. et al.", 2026,
    "Deep Learning Instance Segmentation for Wound Healing Assays — Annotated Image Dataset, Trained Models, and Analysis Pipeline",
    "Zenodo", "Zenodo model package record"],
  stardist: ["stardist-paper", "10.1007/978-3-030-00934-2_30", "Schmidt, U. et al.", 2018,
    "Cell Detection with Star-Convex Polygons", "MICCAI", conference],
  instanseg: ["instanseg-brightfield-paper", "10.48550/arXiv.2408.15954", "Goldsborough, T. et al.", 2024,
    "InstanSeg: an embedding-based instance segmentation algorithm optimized for accurate, efficient and portable cell segmentation",
    "arXiv", "arXiv preprint"],
  deepd3: ["deepd3-paper", "10.1371/journal.pcbi.1011774", "Fernholz, M. et al.", 2024,
    "DeepD3, an open framework for automated quantification of dendritic spines", "PLOS Computational Biology", journal],
  mitosegnet: ["mitosegnet-paper", "10.1016/j.isci.2020.101601", "Fischer, C. et al.", 2020,
    "MitoSegNet: Easy-to-use Deep Learning Segmentation for Analyzing Mitochondrial Morphology", "iScience", journal],
  plantseg: ["plantseg-paper", "10.7554/eLife.57613", "Wolny, A., Cerrone, L. et al.", 2020,
    "Accurate and versatile 3D segmentation of plant tissues at cellular resolution", "eLife", journal],
  embryo: ["embryo-live-paper", "10.15252/embj.2022113280", "Bondarenko, V. et al.", 2023,
    "Embryo‐uterine interaction coordinates mouse embryogenesis during implantation", "The EMBO Journal", journal],
  go: ["gonuclear-paper", "10.1242/dev.202800", "Vijayan, A. et al.", 2024,
    "A deep learning-based toolkit for 3D nuclei segmentation and quantitative analysis in cellular and tissue context", "Development", journal],
  biapy: ["biapy-paper", "10.1038/s41592-025-02699-y", "Franco-Barranco, D. et al.", 2025,
    "BiaPy: accessible deep learning on bioimages", "Nature Methods", journal],
  gel: ["gelgenie-paper", "10.1038/s41467-025-59189-0", "Aquilina, M. et al.", 2025,
    "GelGenie: an AI-powered framework for gel electrophoresis image analysis", "Nature Communications", journal],
  track: ["trackastra-paper", "10.1007/978-3-031-73116-7_27", "Gallusser, B. and Weigert, M.", 2024,
    "Trackastra: Transformer-Based Cell Tracking for Live-Cell Microscopy", "ECCV", conference],
  n2v2: ["n2v2-proceedings", "10.1007/978-3-031-25069-9_33", "Höck, E. et al.", 2023,
    "N2V2 - Fixing Noise2Void Checkerboard Artifacts with Modified Sampling Strategies and a Tweaked Network Architecture", "ECCV Workshops", conference],
  n2v: ["n2v-paper", "10.1109/CVPR.2019.00223", "Krull, A. et al.", 2019,
    "Noise2Void - Learning Denoising From Single Noisy Images", "CVPR", conference],
  structured: ["structn2v-paper", "10.1109/ISBI45749.2020.9098336", "Broaddus, C. et al.", 2020,
    "Removing Structured Noise with Self-Supervised Blind-Spot Networks", "ISBI", conference],
} as const;

const images = {
  "jump-pilot-gallery": "https://doi.org/10.1038/s41592-024-02399-z",
  "jump-pilot-study": "https://doi.org/10.1038/s41592-024-02241-6",
  "cellbindb-fields": "https://doi.org/10.5281/zenodo.15370205",
  "cellbindb-paper": "https://doi.org/10.1093/gigascience/giaf069",
  "rat-nerve-fields": "https://doi.org/10.48324/dandi.001440/0.250509.1913",
  "scsplit-fields": "https://doi.org/10.5281/zenodo.17752782",
  "microsplit-paper": "https://doi.org/10.1038/s41592-026-03082-1",
  "prmi-example": "https://doi.org/10.5061/dryad.2v6wwpzp4",
  "cocomasld-example": "https://doi.org/10.5281/zenodo.20929332",
  "enteric-example": "https://doi.org/10.5281/zenodo.10989097",
  "subcell-example-publication": "https://doi.org/10.7554/eLife.91429",
  "subcell-example": "https://doi.org/10.5281/zenodo.10937434",
  "trailmap-volume": "https://doi.org/10.25584/2308772",
  "trailmap-evaluation": "https://doi.org/10.1371/journal.pone.0293856",
  "trailmap-notice": "https://github.com/pnnl/brain_ohsu/blob/11f32f59ff161e6e57628fbc453eb99e8b82ade3/LICENSE",
  "deepd3-example": "https://doi.org/10.5281/zenodo.7590773",
  "mitolandscape-example": "https://doi.org/10.5281/zenodo.16037033",
  "mitolandscape-paper": "https://doi.org/10.3389/fcell.2025.1668779",
  "surfcut-example": "https://doi.org/10.5281/zenodo.2577053",
  "surfcut-paper": "https://doi.org/10.1186/s12915-019-0657-1",
  "fly-vnc-adult": "https://doi.org/10.25378/janelia.24944739.v1",
  "fly-vnc-paper": "https://doi.org/10.1038/s41586-021-03992-4",
  "mitoem-example": "https://doi.org/10.5281/zenodo.6630266",
  "platynereis-cells": "https://doi.org/10.5281/zenodo.6647695",
  "platynereis-nuclei": "https://doi.org/10.5281/zenodo.6028098",
  "hagen-example": "https://doi.org/10.5281/zenodo.10925855",
  "pancreatic-example": "https://doi.org/10.1371/journal.pone.0027315.s014",
  "pancreatic-example-paper": "https://doi.org/10.1371/journal.pone.0027315",
  "nafnet-nuclei-example": "https://doi.org/10.5281/zenodo.15624741",
  "nafnet-tribolium-example": "https://doi.org/10.5281/zenodo.15615943",
  "nafnet-fmd-example": "https://doi.org/10.5281/zenodo.15761900",
  "nafnet-fmd-paper": "https://doi.org/10.1109/CVPR.2019.01198",
  "mouse-nuclei-example": "https://doi.org/10.5281/zenodo.11456029",
  "convallaria-example": "https://doi.org/10.5281/zenodo.5156913",
  "mouse-nuclei-example-paper": "https://doi.org/10.1016/j.cell.2018.09.031",
  "hagen-example-paper": "https://doi.org/10.1093/gigascience/giab032",
  "convallaria-example-paper": "https://doi.org/10.3389/fcomp.2020.00005",
  "stem-field-2d": "https://doi.org/10.5281/zenodo.7805026",
  "ovules-field-2d": "https://doi.org/10.5281/zenodo.7805067",
  "ovules-nuclei-3d": "https://doi.org/10.5281/zenodo.7781091",
  "ovules-walls-3d": "https://doi.org/10.5281/zenodo.7805434",
  "stem-field-3d": "https://doi.org/10.5281/zenodo.7768142",
  "lateral-root-3d": "https://doi.org/10.5281/zenodo.7765026",
  "gonuclear-field-3d": "https://doi.org/10.5281/zenodo.8429203",
  "fixed-embryo-field": "https://doi.org/10.5281/zenodo.7774505",
  "yeast-frames": "https://doi.org/10.5281/zenodo.6795124",
  "cell-acdc-paper": "https://doi.org/10.1186/s12915-022-01372-6",
  "gelgenie-fields": "https://doi.org/10.5281/zenodo.14641949",
  "deepbacs-fields": "https://doi.org/10.5281/zenodo.5639253",
  "janelia-mito-fields": "https://doi.org/10.25378/janelia.24085176.v1",
} as const;

type PaperId = (typeof publications)[keyof typeof publications][0];
type ReleaseId = `specialist-${SpecialistId}`;
export type SpecialistLinkId = PaperId | ReleaseId | keyof typeof images;

function modelLink(id: SpecialistId) {
  const m = specialist(id);
  if (m.family === "myelin") return m.reference.replace(
    "https://raw.githubusercontent.com/axondeepseg/default-BF-model/",
    "https://github.com/axondeepseg/default-BF-model/blob/");
  if (m.family === "collagen") return m.reference.replace("/tree/", "/blob/") + "/models/" + m.filename;
  if (["painting", "marker", "roots", "tracking", "mitofluo", "histology", "trailmap", "scratch", "enteric", "subcell"].includes(m.family)) return m.reference;
  if (m.family === "dendrites") return m.reference + "#" + m.filename;
  const version = new URL(m.reference).searchParams.get("version");
  if (!version || !/^v\d+$/.test(version)) throw new Error("Missing model record version for " + id);
  return "https://bioimage.io/#/artifacts/" + m.artifact_id + "/" + version;
}
export const specialistLinks: Record<SpecialistLinkId, string> = {
  ...images,
  ...Object.fromEntries(Object.values(publications)
    .map(([key, doi]) => [key, "https://doi.org/" + doi])) as Record<PaperId, string>,
  ...Object.fromEntries(specialistIds
    .map(id => ["specialist-" + id, modelLink(id)])) as Record<ReleaseId, string>,
};

function citationFor(key: keyof typeof publications): ModelLibraryCitation {
  const [linkId, doi, authors, year, title, venue, publicationStatus] = publications[key];
  return { linkId, doi, authors, year, title, venue, publicationStatus };
}

type Notes = {
  title: string;
  paper: keyof typeof publications;
  tags: readonly string[];
  action: string;
  card: string;
  output: string;
  limitation: string;
  training: string;
};

const denoising = {
  "n2v2-sem-torch": ["N2V2 for SEM", "n2v2", "Reduce grain in a scanning electron micrograph with the revised blind-spot network."],
  "n2v-sem-torch": ["Noise2Void for SEM", "n2v", "Compare the original Noise2Void estimate with a noisy electron micrograph."],
  "n2v-hagen-torch": ["Noise2Void for actin", "n2v", "Estimate a cleaner actin signal in laser-scanning confocal images."],
  "n2v-mouse-nuclei-torch": ["Noise2Void for mouse nuclei", "n2v", "Explore denoising on the mouse skull nuclei benchmark with added noise."],
  "structn2v-convallaria-torch": ["StructN2V for Convallaria", "structured", "Reduce horizontal noise in Convallaria fluorescence images."],
} as const;

function notes(id: SpecialistId): Notes {
  const m = specialist(id);
  switch (m.family) {
    case "roots":
      return {
        title: "Root Foundation Model", paper: "roots", tags: ["Plant roots", "Rhizotron", "RGB"],
        action: "Map roots", card: "Locate fine roots against soil in a rhizotron image.",
        output: "A root foreground score for each pixel in the full field.",
        training: "The MobileSAM all-in checkpoint used nine datasets, including the PRMI crops shown here.",
        limitation: "Soil can resemble roots. Thin roots may disappear or merge. The score does not measure length or growth.",
      };
    case "collagen": {
      const collagen = m.outputs.includes("collagen");
      return {
        title: collagen ? "CoCoMASLD collagen" : "CoCoMASLD tissue", paper: "collagen",
        tags: ["Liver", "Picrosirius red", "Histology", "PSR"], action: collagen ? "Map collagen" : "Map tissue",
        card: collagen ? "Locate collagen staining in a Picrosirius red liver section." :
          "See which parts of a Picrosirius red field score as liver tissue.",
        output: (collagen ? "Collagen" : "Tissue") + " score for each pixel before slide masking and blending.",
        training: "CoCoMASLD liver histology. Overlap with the public example slide is unknown.",
        limitation: (collagen ? "Stain differences can inflate scores." : "Gaps can receive high tissue scores.") +
          " Tile scores cannot establish a collagen area fraction or fibrosis stage.",
      };
    }
    case "enteric":
      return {
        title: m.name, paper: "enteric", tags: ["Gut", "Enteric neurons", "Hu", "Fluorescence", "2D"],
        action: "Outline Hu-positive somata",
        card: "Outline candidate neuronal cell bodies in Hu-labelled gut wholemounts.",
        output: "Candidate masks, area, position and intensity from the original Hu channel.",
        limitation: "Crowded cells can merge. Cropping changes normalization and may change counts. The model does not assign subtypes.",
        training: "Hu wholemount fields from several labs. Training scales were 0.568 µm/px for mouse and rat, 0.9 µm/px for human.",
      };
    case "subcell":
      return {
        title: m.name, paper: "subcell", tags: ["Fluorescence", "Protein", "Organelles", "Confocal", "3D"],
        action: "Map tagged structure",
        card: "Trace one fluorescently tagged structure through a confocal stack.",
        output: "A 3D foreground score on the native grid. It does not identify the protein or count objects.",
        limitation: "Check faint and hollow structures across adjacent sections. The zebrafish example is outside the training domain.",
        training: "Thirteen structures in Allen Cell human iPS cell images, with computational reference masks.",
      };
    case "histology": {
      const star = id === "stardist-2d-versatile-he";
      return {
        title: m.name, paper: star ? "stardist" : "instanseg",
        tags: ["H&E", "Brightfield", "Histology", "Nuclei"], action: "Find nuclei",
        card: star ? "Outline candidate nuclei at the original resolution in H&E tissue." :
          "Find candidate nuclei in H&E tissue at 0.5 µm/px and return the outlines to the original field.",
        output: "Nuclear masks, areas and centroids on the original RGB field. No cell types or diagnoses.",
        limitation: star ? "Irregular nuclei may be missed. Loci approximates polygon overlap on the pixel grid." :
          "Closely spaced nuclei can merge. Field edges and resampling can change the outlines.",
        training: star ? "MoNuSeg and TNBC. Commercial use of this training lineage is unresolved." :
          "The model lists TNBC extension, LyNSeC, NuInsSeg, IHC TMA and CoNSeP.",
      };
    }
    case "gel": {
      const fine = id === "gelgenie-finetuned-v1";
      return {
        title: fine ? "GelGenie Fine-tuned" : "GelGenie Universal", paper: "gel",
        tags: ["Electrophoresis", "Gel", "Bands"], action: "Find bands",
        card: fine ? "Separate sharp gel bands with a model tuned for defined edges." :
          "Locate bands and measure their area and original pixel values.",
        output: "Band candidates, a band score map and measurements on the original pixels.",
        limitation: fine ? "Wells and gel edges can appear as extra bands." :
          "Faint or overlapping bands may be missed or joined. Raw sums include background.",
        training: fine ? "GelGenie collection with additional gels from Siyuan Stella Wang." : "GelGenie training collection.",
      };
    }
    case "biapy": {
      const net = id.includes("resunetpp") ? "ResUNet++" : "MultiResUNet";
      const em = id.endsWith("-mitochondria"), cell = id.endsWith("-cells");
      const target = em ? "mitochondria" : cell ? "bacterial cells" : "nuclei";
      return {
        title: net + " for " + target, paper: "biapy", action: em ? "Map mitochondria" : "Find " + target,
        tags: em ? ["EM", "Mitochondria", "Lucchi++"] : ["Fluorescence", cell ? "DeepBacs" : "Nuclei"],
        card: em ? "Map likely mitochondrial pixels in an electron micrograph." :
          "Separate adjacent " + target + " in a fluorescence image and measure the original signal.",
        output: em ? "A pixel score map without object counts." :
          "Foreground and boundary scores, watershed candidates and original intensities per object.",
        limitation: em ? "Scores can change with preparation and pixel size. They do not define individual organelles." :
          "A weak boundary can join adjacent objects. The published reference patch overlaps the training collection.",
        training: cell ? "DeepBacs. The supplied test patch matches a B. subtilis training field. Upstream species descriptions differ." : m.domain,
      };
    }
    case "tissue": {
      const embryo = id === "mouse-embryo-fixed-3d";
      const go = id === "gonuclear-plant-3d";
      const wall = m.outputs.includes("wall");
      const dual = m.outputs.includes("boundary");
      return {
        title: m.name, paper: embryo ? "embryo" : go ? "go" : "plantseg",
        tags: [embryo ? "Mouse" : "Arabidopsis", id.includes("lateral-root") ? "Light sheet" : "Confocal", m.fixed_shape.length + "D"],
        action: wall ? "Map cell walls" : "Map nuclei",
        card: embryo ? "Map nuclear interiors and edges in a fixed mouse embryo." :
          go ? "Separate nuclear interiors and boundaries in TO-PRO-3-labelled ovules." :
          !wall ? "Locate fluorescent nuclei throughout an Arabidopsis ovule." :
          id.includes("stem") ? "Trace cell walls in a confocal view of the shoot apex." :
          id.includes("root") ? "Trace cell walls in a light-sheet volume of a lateral root." :
          "Map cell walls in a confocal view of an Arabidopsis ovule.",
        output: wall ? "Cell wall scores on the source grid." : dual ?
          "Separate nuclear foreground and boundary scores on the source grid." : "Nuclear foreground scores on the source grid.",
        limitation: "Scores describe pixels or voxels. They do not give a cell count. Check spacing and edge effects.",
        training: m.domain,
      };
    }
    case "em": {
      const fly = id === "em-mito-2d", mito = m.outputs.includes("mitochondria"), cells = m.outputs.length === 1;
      const target = mito ? "mitochondria" : cells ? "cell boundaries" : "nuclei";
      return {
        title: m.name, paper: fly ? "vnc" : mito ? "mitoem" : "nereid",
        tags: ["Electron microscopy", target, fly ? "Drosophila" : mito ? "Cortex" : "Platynereis", fly ? "2D" : "3D"],
        action: "Map " + target,
        card: fly ? "Find mitochondria in a single fly nerve cord section." :
          mito ? "Trace mitochondrial interiors and edges through a cortical EM stack." :
          "Locate " + target + " in a Platynereis larval volume.",
        output: cells ? "A boundary score at each voxel." :
          (mito ? "Mitochondrial" : "Nuclear") + " foreground and boundary scores on the original grid.",
        training: fly ? "Larval fly ventral nerve cord (ssTEM, CC BY-NC-SA 3.0). The example uses adult FIB-SEM." :
          mito ? "MitoEM human and rat cortex. The specimen and training overlap of the example are unknown." :
          "Platynereis dumerilii larva. " + (cells ? "The example matches a training block." : "Training overlap is unknown."),
        limitation: fly ? "The example differs in age, imaging method and spacing. Transfer is unverified." :
          mito ? "Dark structures can mimic mitochondria. Thin connections can disappear." :
          "Cell and nuclear models use different sampling. Check boundaries against the original sections.",
      };
    }
    case "myelin":
      return {
        title: "AxonDeepSeg rat nerve", paper: "myelin", tags: ["Peripheral nerve", "Brightfield", "Myelin", "2D"],
        action: "Map axons and myelin", card: "See likely axon interiors and myelin sheaths in a rat nerve cross-section.",
        output: "Two independent scores from 0 to 1. Axon and sheath scores can overlap.",
        training: "Osmium-stained rat peripheral nerves. The example comes from a training animal during early regeneration.",
        limitation: "Splits in myelin can mimic axons. Healthy nerves used a different zoom in the paper. These maps cannot give fibre counts or sheath thickness.",
      };
    case "scsplit": {
      const hela = id === "scsplit-htlif24";
      const targets = hela ? "microtubules and centromeres" : "Golgi and SOX2";
      return {
        title: "scSplit " + targets, paper: "scsplit", action: "Estimate components",
        tags: ["Fluorescence", "Signal separation", hela ? "HeLa" : "Ferret", targets, "2D"],
        card: "Estimate " + targets + " from one exposure of " + (hela ? "fixed HeLa cells." : "fixed E37 ferret brain."),
        output: "Two signed estimates on separate training scales. Negative values are retained.",
        training: (hela ? "HT-LIF24" : "HT-T24") + ". " + m.domain + ".",
        limitation: "Signal can leak between estimates or disappear. Check single-label controls. Measure intensity and colocalization on acquired channels.",
      };
    }
    case "cochlea": {
      const ribbon = id === "cochlea-ribbon", hair = id.startsWith("cochlea-ihc");
      const marker = ribbon ? "CtBP2" : !hair ? "parvalbumin" :
        id.endsWith("lowres") ? "Myosin VIIa, calretinin or VGlut3" : "VGlut3";
      const target = ribbon ? "ribbon response" : hair ? "inner hair cells" : "spiral ganglion somata";
      return {
        title: ribbon ? "CochleaNet ribbon response" : m.name, paper: "cochlea",
        tags: ["Cochlea", "Light sheet", marker, "3D"], action: "Map " + target,
        card: ribbon ? "Locate candidate ribbon signal in a CtBP2 channel." :
          "Map " + target + " in a " + marker + " channel.",
        output: ribbon ? "A signed response map. Values can be negative or exceed one." :
          "Foreground score and normalized distances to the cell center and boundary.",
        training: m.domain + ". The example is the model package’s reference block.",
        limitation: ribbon ? "CtBP2 also labels nuclei. Peaks can merge and do not establish synapse pairs or counts." :
          "Interpret distances only inside cells. They have no physical units. The model does not separate or count cells.",
      };
    }
    case "dncnn":
      return {
        title: "DnCNN for Gaussian noise", paper: "dncnn", tags: ["Fluorescence", "Gaussian noise", "2D"],
        action: "Estimate signal", card: "Reduce additive Gaussian noise in a grayscale field.",
        output: "An intensity estimate for the selected patch. Keep the source for measurements.",
        training: "Natural images with synthetic Gaussian noise. The publisher demonstrated this checkpoint on fluorescence.",
        limitation: "Shot noise and structured artifacts can remain. Check small or dim features against the original.",
      };
    case "mgx": {
      const plane = id === "mgx-boundaries-2d", light = id === "mgx-boundaries-light-3d";
      return {
        title: m.name, paper: "mgx", tags: ["MorphoGraphX", "Cell walls", "Plants", plane ? "2D" : "3D"],
        action: "Map walls", card: plane ? "Trace plant cell walls in a single section or epidermal imprint." :
          "Locate cell walls in a confocal stack sampled near " + (id === "mgx-boundaries-fine-3d" ? "0.25" : "0.5") + " µm per voxel.",
        output: "A continuous boundary score. It does not define individual cells.",
        training: plane ? "Plant cell boundaries under multiple imaging conditions, with contrast inversion." :
          "Plant cell walls in confocal stacks. The exact correspondence between training images and publications is uncertain.",
        limitation: plane ? "Dark background can score as highly as a cell wall. Check curves and faint edges." :
          (light ? "The original licence was unrecorded. " : "") + "Check sampling in all three axes. Block edges and thick walls can distort boundaries.",
      };
    }
    case "phase":
      return {
        title: "Pancreatic phase contrast U-Net", paper: "phase", tags: ["Pancreatic stem cells", "Phase contrast"],
        action: "Map cell foreground", card: "Find cell-covered regions in pancreatic stem cell cultures.",
        output: "A foreground score map and the fraction of pixels above 0.50 in the full field.",
        training: "PhC-C2DL-PSC sequence 01 from the Cell Tracking Challenge.",
        limitation: "Faint processes and touching cells can merge. This model cannot separate or count individual cells.",
      };
    case "nafnet": {
      const [sample, subject] = ({
        "nafnet-nuclei": ["nuclei", "nuclear fluorescence in widefield and confocal images"],
        "nafnet-planaria": ["Planaria", "a spinning-disk plane of a planarian"],
        "nafnet-poisson-gaussian": ["Poisson–Gaussian noise", "fluorescence with mixed shot and read noise"],
        "nafnet-tribolium": ["Tribolium", "a multiphoton plane of a flour beetle"],
      } as Record<string, [string, string]>)[id];
      return {
        title: "NAFNet for " + sample, paper: "nafnet", tags: ["Fluorescence", "Denoising", sample],
        action: "Denoise", card: "Reduce noise in " + subject + ".",
        output: "A single-plane estimate clipped to the input range, alongside the original intensities.",
        training: "AI4Life microscopy denoising challenge. " + m.domain + ".",
        limitation: "Denoising can invent or erase detail. Compare with the original and measure only the original signal.",
      };
    }
    case "restore": {
      const [title, paper, card] = denoising[id as keyof typeof denoising];
      return {
        title, paper, card, action: "Denoise",
        tags: id.includes("-sem-") ? ["SEM", "Electron microscopy"] : ["Fluorescence", "Microscopy"],
        output: "An unclipped intensity estimate and the original image on the same grid.",
        training: m.domain,
        limitation: "A different noise pattern can erase fine structures or leave artefacts. Measure the original channel.",
      };
    }
    case "dendrites": {
      const scale = m.spacing_um.length > 0 ? "94 nm" : "mixed";
      return {
        title: "DeepD3 " + id.split("-")[1].toUpperCase() + " (" + scale + ")", paper: "deepd3",
        tags: ["Neurons", "Two-photon", "Confocal"], action: "Map dendrites",
        card: "Locate fine spines and dendritic shafts in neuronal fluorescence.",
        output: "Separate dendrite and spine score maps on one optical section.",
        training: "Hippocampal pyramidal neurons, " + (m.spacing_um.length ? "resized to 94 nm per pixel for training." : "mixed pixel sizes."),
        limitation: "These maps describe a single section. A spine may span multiple planes.",
      };
    }
    case "scratch":
      return {
        title: "Scratch U-Net", paper: "scratch", tags: ["Brightfield", "Scratch assay", "Gap"],
        action: "Map the gap", card: "Find open areas in a scratched cell monolayer.",
        output: "A gap score map and the fraction of pixels above 0.50 and 0.65. Compare fields at the same magnification.",
        training: "EA.hy926 and SKOV-3 monolayers. The v3 archive includes five runs. Loci uses seed 42.",
        limitation: "Use a full brightfield field. A low score cannot establish closure or cell migration.",
      };
    case "trailmap":
      return {
        title: "TRAILMAP", paper: "trailmap", tags: ["Axons", "Light-sheet", "Mouse brain", "3D"],
        action: "Map axons", card: "Follow fluorescent projections through a cleared mouse brain.",
        output: "An axon score at each voxel. Inspect crossings and faint fibres alongside the source.",
        training: "The study used sparse annotations of serotonergic projections. The later AXON checkpoint has a separate identity.",
        limitation: "Other bright structures can score highly. A crossing does not establish a connection.",
      };
    case "mitofluo":
      return {
        title: "MitoSegNet", paper: "mitosegnet", tags: ["Fluorescence", "Mitochondria", "C. elegans"],
        action: "Map mitochondria", card: "Trace mitochondrial signal in a fluorescence projection.",
        output: "A foreground score at each pixel. Check branch points against the source.",
        training: "12 maximum-intensity projections of mitoGFP in adult C. elegans muscle.",
        limitation: "A projection can superimpose separate branches. Treat connectivity and transfer to other samples with care.",
      };
    case "painting":
      return {
        title: "DeepProfiler Cell Painting", paper: "painting", tags: ["Cell Painting", "Morphology", "Fluorescence", "2D"],
        action: "Compare cells", card: "Pick a nucleus and find cells with similar features in the same field.",
        output: "Cells ranked by cosine similarity, with centres, crop padding and overlap. The desktop also provides 672 features per cell. Agents receive the ranked matches only.",
        training: "Cell Painting CNN V1 was trained on five-channel Cell Painting images to distinguish perturbations.",
        limitation: "Profiles include nearby cells and edge padding. Similarity does not establish a shared treatment or cell type.",
      };
    case "marker":
      return {
        title: "Nimbus V1", paper: "nimbus", tags: ["Multiplex imaging", "Marker expression", "Whole cells", "2D"],
        action: "Score a marker", card: "Compare a marker across cells using the masks you already have.",
        output: "A score from 0 to 1 beside each cell’s original ID, mean detector value and area in pixels.",
        training: "Pan-M uses labels derived from cell clusters in multiplexed images across four tissue types.",
        limitation: "Scores depend on cell boundaries and the chosen field. They do not establish expression or cell type.",
      };
    case "tracking":
      return {
        title: "Trackastra", paper: "track", tags: ["Time lapse", "Cell tracking", "2D"],
        action: "Compare links", card: "Find where a second tracker links the same cells differently.",
        output: "Consecutive link differences and competing matches. The saved tracks stay unchanged.",
        training: "The general_2d training configuration includes the yeast example field.",
        limitation: "This comparison uses consecutive 2D frames without divisions. Disagreement does not identify the correct track.",
      };
    default: throw new Error("Missing description for " + id);
  }
}

export function specialistEntries(): ModelLibraryEntry[] {
  return specialistIds.map((id): ModelLibraryEntry => {
    const m = specialist(id), n = notes(id), citation = citationFor(n.paper);
    const tracking = m.family === "tracking", restore = m.kind === "specialist-restoration-2d", histology = m.family === "histology";
    const primary: ModelLibraryLinkId = `specialist-${id}`;
    const spacing = m.spacing_um.length ? " Reference spacing " + m.spacing_um.map(v => Number(v.toPrecision(4))).join(" × ") + " µm in " +
      (m.spacing_um.length === 3 ? "ZYX" : "YX") + " order." : "";
    const marker = m.family === "marker";
    const painting = m.family === "painting";
    const input = painting ? "Use one complete 128–2048 px field with five aligned uint8 or uint16 channels (DNA, RNA, ER, AGP, Mito) and 2–256 saved nuclei on DNA." :
      marker ? "Use one complete 2D field, 64–1024 px per side in multiples of 32. Select a nonnegative uint8, uint16 or float32 marker channel and a saved whole-cell mask with up to 1,024 IDs." :
      histology ? "Declare H&E from acquisition records. Use one native uint8 RGB or opaque RGBA plane, " +
      gridDescription(m) + ", with 0.2–0.5 µm/px on each axis and a spacing ratio up to 1.05." +
      (n.paper === "instanseg" ? " The working grid needs at least 64 pixels per side." : "") :
      m.family === "myelin" ? "Choose a 512 × 512 px uint8 grayscale field at 0.1 µm/px on both axes. Use osmium tetroxide-stained rat peripheral nerve in brightfield." :
      m.family === "scsplit" ? m.domain + ". Choose one native 512 × 512 px uint16 or float32 mixture. Use unscaled detector values from 0 to 65535 with a peak above 255 and a nonconstant signal." :
      m.family === "roots" ? "Use a full native uint8 RGB rhizotron or minirhizotron image of roots in soil, " + gridDescription(m) + ". Do not crop or resize." :
      m.family === "collagen" ? "Choose a calibrated native 512 × 512 px uint8 RGB tile. Confirm a Picrosirius red liver section scanned at 40× from the acquisition records." + spacing :
      m.family === "enteric" ? "Choose the Hu fluorescence channel of a gut wholemount (" + m.dtypes.join(", ") + "), " + gridDescription(m) + ". Preserve the original sampling." :
      m.family === "subcell" ? "Choose one tagged fluorescence channel (" + m.dtypes.join(", ") + ") with calibrated, regular ZYX spacing. Use a native " + gridDescription(m) + " block." + spacing :
      m.family === "phase" ? "Use one full 720 × 576 px uint8 phase contrast image of pancreatic stem cells grown on polystyrene. Use the native field without cropping or resizing." + spacing :
      m.family === "scratch" ? "Use a full 2452 × 2056 px brightfield field with one grayscale uint8 channel. Do not crop, resize or invert it." :
      tracking ? "Select a saved 2D tracking result linked to measured frame masks." :
      "Select one original " + m.dtypes.join(", ") + " channel, " + gridDescription(m) + "." + spacing +
      (m.family === "gel" ? " Choose dark bands for a light background." : "");
    const publisher = ({ painting: "Broad Institute", marker: "Angelo Lab", histology: n.paper === "stardist" ? "StarDist" : "InstanSeg",
      roots: "Smith et al.", collagen: "Wojciechowska et al.",
      subcell: "Allen Institute", enteric: "Gut Analysis Toolbox",
      myelin: "AxonDeepSeg", scsplit: "Ashesh and Jug",
      cochlea: "Roos and Diniz", em: "Constantin Pape", dncnn: "Zhang et al.", mgx: "MorphoGraphX",
      phase: "DeepImageJ", nafnet: "Rey-Paniagua et al.", scratch: "Mariotto et al.", trailmap: "Friedmann and Pun",
      dendrites: "DeepD3", mitofluo: "Fischer et al.", tissue: n.paper === "go" ? "GoNuclear" : "PlantSeg", restore: "CAREamics",
      gel: "GelGenie", biapy: "BiaPy", tracking: "Weigert Lab" } as Record<string, string>)[m.family];
    const route = tracking ? "Analyze → Tracking" : "Analyze → Image models";
    const independent = m.family === "mitofluo" || m.family === "dendrites";
    const checked = painting ?
      "Replayed 45 nuclear centres on a public JUMP field against an independent numerical implementation. Single-cell rankings are exploratory." :
      marker ?
      "Compared 101 cell scores on two public mouse liver fields with an independent calculation of release 0.0.5. Each field was normalized separately." :
      m.family === "myelin" ?
      "Checked both scores against the publisher network on a rat nerve field from the training collection." :
      m.family === "scsplit" ?
      "Compared both estimates with the authors’ code and acquired reference channels. Some signal appeared in the wrong component." :
      m.family === "dncnn" ?
      "Matched the publisher’s example. Gaussian smoothing was closer to the averaged reference on all three fluorescence crops tested in Loci." :
      m.family === "enteric" ?
      "Compared with the published network output and replayed on a mouse gut field. Training overlap is unknown." :
      m.family === "roots" ?
      "Compared with the publisher network on a PRMI papaya field. The model trained on PRMI." :
      m.family === "collagen" ?
      "Compared with a separate CPU implementation on a public slide. Direct TensorFlow parity is unverified." :
      m.family === "subcell" ?
      "Compared with a separate CPU implementation on three blocks. This checks the scores, not the biology." :
      m.family === "phase" ?
      "Thresholding above 0.5 matched every pixel of the publisher’s example mask. Accuracy on new images is unknown." :
      m.family === "nafnet" ?
      "The estimate matched the publisher’s example within numerical tolerance. This does not establish recovery of faint structures." :
      m.family === "scratch" ?
      "Checked against an independent CPU implementation on four fields. Two fields differed from published totals by 12–88 pixels." :
      m.family === "trailmap" ?
      "Checked against a separate numerical implementation on two public volumes. Direct TensorFlow parity remains unverified." :
      histology ? "Experimental. Compared CPU predictions with the publisher implementation on 12 PUMA training fields. Check missed and merged nuclei on your own images." :
      independent ? "Compared on public fluorescence images against a separate numerical implementation. Biological accuracy is unverified." : tracking ? "Compared with Trackastra on 16 yeast frames. This field occurs in the training configuration." :
      "Replayed the published example on CPU. Agreement on the example does not establish accuracy on new data.";
    return {
      id, title: n.title, subtitle: m.family === "gel" ? "Gel electrophoresis" : m.domain,
      taskCategory: marker || painting ? "score" : tracking ? "track" : restore ? "restore" : "segment",
      filterGroup: "local", executionMode: "optional-local-profile", executionBadge: "Local CPU inference",
      executionShortLabel: "Run in Loci",
      verificationKind: "reference-tensor-verified-unvalidated",
      verificationBadge: histology ? "Experimental · Reference checked" : tracking ? "Reference links checked" : "Reference example checked",
      verificationDetail: checked,
      target: n.tags.join(", "), outputSummary: n.output, modalitySummary: m.domain, taskLabel: n.action,
      modalityTags: n.tags, summary: n.card + " " + n.output, cardSummary: n.card, publisherBadge: publisher,
      searchTerms: [publisher, m.name, m.artifact_id, m.domain, ...n.tags],
      taskSummary: n.output, inputContract: input,
      lociPathway: painting ? "In Image models, choose the saved nuclei and map each channel. Select a cell to compare profiles or copy the features." :
        marker ? "Choose saved cell masks and a marker channel in Image models. Score this field alone and inspect the table." :
        histology ? "In Image models, choose the preparation and field. Find nuclei, then compare the mask with Original RGB in Details." :
        m.family === "roots" || m.family === "collagen" ?
          "In Image models, choose the preparation and " + (m.family === "roots" ? "use the full field" : "fit a tile") + ". Run the model, then compare its score with Original RGB in Details." :
        tracking ? "Open a saved track and choose Compare links. Select a difference to inspect the frame." :
        "Select the channel and native field in Image models. " + n.action + " to save a result alongside the source.",
      workbenchRoute: { kind: tracking ? "compare-tracks" : "specialist", actionLabel: n.action, inspectorLocation: route },
      artifact: {
        artifactId: m.artifact_id, fileName: m.filename, version: m.version, sha256: m.sha256, sizeBytes: m.size_bytes,
        digestBasis: "loci-verified", digestBasisLabel: "Loci verifies the original file size and SHA-256 before use.",
        companionNote: m.processing, runtimeRequirement: "Loci CPU runtime. Download the selected model once in the Model Zoo.",
      },
      rights: {
        codeLicense: tracking ? "BSD-3-Clause (Trackastra)" : "Apache-2.0 (Loci implementation)",
        weightsLicense: id === "mgx-boundaries-light-3d" ? "CC BY 4.0 on the current record. Original licence unrecorded." :
          m.family === "nafnet" ? m.license + " (provisional, private research only)" : m.license,
        trainingDataLineage: n.training,
        redistribution: "Weights remain with the publisher. Loci downloads the selected file directly.",
        commercialUse: id === "em-mito-2d" ? "Training data carry a noncommercial restriction. Check intended use separately." :
          m.family === "nafnet" ? "Private noncommercial evaluation only. The authors have not confirmed distribution rights." :
          marker || tracking || histology || id === "mgx-boundaries-light-3d" || m.family === "collagen" || m.family === "subcell" ? "Unresolved rights. For private evaluation only." : "Check the weight licence and training data terms for your use.",
      },
      limitations: [n.limitation, m.processing],
      citation, primaryLink: { id: primary, label: "Model record", kind: "catalog",
        hostLabel: new URL(specialistLinks[primary]).hostname, url: specialistLinks[primary] },
      secondaryLinks: [{ id: citation.linkId, label: "Methods", kind: "paper", hostLabel: "doi.org", url: "https://doi.org/" + citation.doi }],
    };
  });
}
