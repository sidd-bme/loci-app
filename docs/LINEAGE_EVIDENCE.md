# Lineage review evidence

## What was compared

[Ker et al., Scientific Data, 2018](https://doi.org/10.1038/sdata.2018.237) provide both partial expert annotations and historical computer tracks. The comparison below is between those two published files. It measures how a point-based association rule behaves with partial references. It does not score a Loci model, OrganoidTracker, or user corrections.

The [OSF deposit](https://doi.org/10.17605/OSF.IO/YSAQ2) is credited to Ker et al. under CC BY 4.0. The inputs are Dataset 01, control sequence `exp1_F0001`. Three expert-traced families have 81 tracks, 39 divisions and 14,231 position records. Of these, 10,948 positions carry the interpolation flag. The paper’s Methods and Tables 1–3 explain the acquisition interval, partial annotation, position flags and cell states. Neither interpolated positions nor daughter cells are independent replicate experiments.

The historical computer file has 2,370 tracks and 224,715 records. It contains 1,206 paired missing X and Y coordinates, 418 in state 11 and 788 in state 18. Loci excludes these positions and their incident edges. No replacement coordinate or connection is inferred. The human file ends at frame 1,012 and the computer file at 1,002. Only common frame indices 0 through 1,002 enter the link comparison.

## How to reproduce

Place the two original XML files, `CellTrackingAnnotationSchema.xsd` and ten original TIFFs numbered 00111–00120 in a separate input directory. The XML filenames are `Human exp1_F0001 Data.xml` and `Computer exp1_F0001 Data.xml`. The [offline driver](../scripts/qa/ker_lineage.py) pins every SHA-256 before parsing. The schema file is fingerprinted as a reference. The driver checks the required structure directly. It does not download files or perform full XSD validation.

Run from the repository root with the engine development dependencies. Use an unused output filename outside the fixture directory.

```sh
PYTHONPATH=engine/src engine/.venv/bin/python -m scripts.qa.ker_lineage \
  --fixtures "$KER_INPUT" --output "$RESULT_DIR/ker-control.json"
```

The ten 1,392 × 1,040 images span the first annotated parent’s division from frame 116 to 117. Treating file 00001 as XML frame zero is an indexing assumption consistent with the file sequence. Loci’s native reads agreed with direct TIFF reads for all 14,476,800 samples and 33 native 65 × 65 regions around the recorded positions. The readers share a TIFF dependency. This tests data access and XY indexing. It cannot establish a ground-truth frame offset.

## Association rules and results

At each common frame require reciprocal, uniquely nearest centroids within an inclusive pixel radius. A tied minimum abstains. The radii below are exploratory sensitivity settings. A reference link is assessable only if both endpoints have matches. A spurious link likewise requires two associated endpoints in the trace. Other computer tracks are outside the question. This differs from dense segmentation overlap and graph editing in [Cell Tracking Challenge evaluation](https://celltrackingchallenge.net/evaluation-methodology/) and [Maška et al., Nature Methods](https://doi.org/10.1038/s41592-023-01879-y). These values cannot be compared directly with leaderboard scores.

| Radius in pixels | Matched placed points of 3,165 | Matched interpolated points of 10,734 | Assessable links of 13,896 | Retained | Missed | Spurious | Switch candidates | Bounded unmatched runs |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 5 | 1,406 | 5,077 | 5,920 | 5,918 | 2 | 16 | 2 | 496 |
| 10 | 2,369 | 8,496 | 10,523 | 10,517 | 6 | 34 | 6 | 287 |
| 15 | 2,663 | 9,517 | 11,978 | 11,947 | 31 | 42 | 31 | 154 |

At 10 px, 3,373 reference links remain unassessable. Only 418 reference links have two explicitly placed endpoints. Among these, 210 have both endpoints matched and all 210 are retained. Four spurious links connect placed points. The high fraction retained among matched pairs cannot be read as overall accuracy.

A switch candidate is an ordinary reference continuation whose two matched positions have different computer track IDs and lack a computer link. The missed links here all meet this rule. Switch candidates are a subset, never a second penalty. Counts can change with centroid association. A bounded run counts consecutive unmatched reference positions between two matches on the same trace. It measures association gaps, not dropped movie frames.

For a division within two frames, require an associated mother at the earlier parent endpoint and the same unordered pair of associated daughters one frame after the later endpoint. Two reference divisions are outside common coverage. Of the other 37, one satisfies this strict test at each radius. Its computer parent ends two frames later, a nominal 600 s. The other 36 remain unsupported. Incomplete associations and timing discrepancies prevent a false-negative conclusion.

A separate diagnostic compares nearest computer positions over offsets of −12 to +12 frames. For the same 3,068 placed points, the median one-way distance was 5.63 px at equal indices and 5.03 px two frames later. Motion, algorithmic lag and tracking errors can all affect this result. The analysis leaves both clocks unchanged. Use additional sequences, a confirmed time alignment and independent review before comparing biological performance.
