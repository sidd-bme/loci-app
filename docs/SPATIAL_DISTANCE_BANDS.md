# Tissue distance bands

`spatial_distance_run` measures object distance and density against a declared
boundary on a calibrated two-dimensional plane. Choose **Analyze → Fluorescence
& field assay → Tissue distances**, or use the manual CLI or an explicitly
granted MCP action. The researcher supplies the boundary. The measurement
does not establish tissue thickness.

## Inputs and definitions

Use the mask filename and the displayed Z and T numbers to identify each
input. As in the viewer, these numbers start at one. The CLI uses zero-based
indices. When two choices have the same name, check the revision suffix.
The panel flags incompatible grids before measurement.

Every request binds exact object, analyzable-compartment and boundary result
revisions. They must share the source fingerprint, physical YX grid, plane and
extent. Channels may differ explicitly. Physical units and orthogonal spacing
are required; pixels without calibration, 3D and sheared grids are refused.
Masks must contain nonnegative integer labels. Objects preserve sparse uint32
identities and their original measurements and analysis provenance.

Distance is the Euclidean distance from an object's physical centroid to the
nearest declared boundary pixel center. It is unsigned and depends on the
supplied boundary coverage. The compartment determines eligible tissue and
sampled area. An object's containing pixel is `floor(centroid_index + 0.5)`, with
ties toward the higher index; this pixel determines compartment membership.
The request explicitly chooses whether crop-border objects are excluded.

Distance bands are half-open `[lower, upper)`, including the first lower bound
and excluding the final upper bound. Band area is the number of compartment
pixels whose pixel centers lie in that band, multiplied by physical pixel area.
Boundary pixels overlapping the compartment contribute to the first applicable
band. Tissue gaps and exclusions contribute no area. Density is eligible object
count divided by sampled area; zero area produces `null`, while zero objects in
a nonempty area produce zero. This is a single-field endpoint. Pooling across
fields or comparing donors requires an explicit higher-level analysis.

### Reading and reproducing the result

After measurement, **Results → Details & export** shows each band with its
count, sampled area and density. Open a value marked ≈ to see the exact stored
number. A zero count in a nonempty band is different from an undefined density.

New measurements apply the shortest round-trip decimal Y and X spacings to
grid offsets. They use the nearest distance rounded once to binary64 for both
the reported value and band membership. For example, a 25-pixel horizontal
offset and a 7-by-24 offset on a square 1.24 µm grid both fall at 31 µm.
A band ending at 31 µm excludes both. Adjacent representable band edges stay
distinct. The calculation does not imply greater precision in the calibration.

Earlier results can place equal distances on opposite sides of an edge because
they applied calibration before computing offsets or lengths. Loci retains
their original calculation when reopening or exporting. The recorded spatial
rules on new results include `distance_evaluation`. To pool fields across
versions, remeasure older fields from the same three mask revisions and
settings, then create a new [density report](SPATIAL_DONOR_DENSITY.md).

In **Statistics & objects**, the distance plot initially includes every
object with a measured distance. Some objects can have a distance but no
band, for example when they touch an excluded crop border. Choose **Show
counted objects** to add a nonnegative band-index filter to the current
ranges. Removing the filter restores the broader population. This changes
the plot and table only. The saved band areas, counts and densities stay fixed.

## Revisions, inspection and export

The derived result retains the image, object labels, compartment labels,
boundary labels and distance-band raster. Provenance retains all three parent
identities and mask hashes, calibration, band settings, exclusions, control
declaration and boundary-coverage statement. The ordinary Statistics & objects
view exposes the saved distance metric and links selected objects to the image.

Correct the underlying masks and rerun to obtain a new immutable spatial result.
Generic label correction of the spatial derivative is refused because it would
invalidate its other inputs and denominator. Permission checks traverse all
three parents, including later access to the derivative. Cancellation or revoked
publication authority prevents result publication.

Reviewed export includes `objects.csv`, retained arrays and TIFF masks,
`spatial-distance-bands.json`, methods and review history. Save, scientific export
and portable study interchange check the scientific record and dependencies;
export/interchange additionally verify retained arrays and recomputed endpoints.
Display changes do not change the saved measurements.

## Evidence boundary

Known-grid tests exercise independent distance calculations, anisotropic pixels,
fractional centroids, sparse IDs, tissue holes, exclusions, empty area, stale
inputs, altered units/measurements, publication cancellation and portability.
The generated packaged fixture has a separate brute-force oracle. Current run
status and exact candidate evidence belong in [release status](RELEASE_STATUS.md).
These checks establish software arithmetic and persistence, not anatomical
accuracy, adequate boundary annotation or biological/clinical validity.
