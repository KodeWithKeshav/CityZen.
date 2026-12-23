# E14 Pre-specification: locality-scale terrain features vs. waterlogging duration

Written and committed before any feature value is computed, and before this
analysis script reads `hours_if_stated` or `observed_class` from
`E9_outcomes.csv` for any purpose other than knowing which 31 localities and
which `as_of` context to use. Nothing below was adjusted after looking at an
outcome. This is exploratory: no feature is tuned, refit, or dropped after
seeing a result.

## Data sources confirmed available before this spec was written

Checking tool/data *availability* is not the same as looking at outcomes, so
these checks were done first and are reported here as fixed facts this spec
then commits to:

- **DEM**: `OPENTOPOGRAPHY_API_KEY` is confirmed not set in this environment
  (checked the same way E13's script did). So the DEM used is **Copernicus
  GLO-30** (30m), fetched from the public AWS Open Data bucket
  `copernicus-dem-30m` (tiles `Copernicus_DSM_COG_10_N{lat}_00_E{lon}_00_DEM`),
  not SRTM 30m via OpenTopography.
- **Hydrology library**: `richdem` has no installable wheel for this
  environment (macOS arm64, Python 3.13.5) and pip refused to build it from
  source (`--only-binary=:all:` found no distribution). **pysheds** installs
  and imports cleanly and is used for depression filling, flow direction,
  flow accumulation, and HAND.
- **F6 OSM extract**: Geofabrik's old per-state India files
  (`tamil-nadu-latest.osm.pbf`, `kerala-latest.osm.pbf`,
  `telangana-latest.osm.pbf`) now 404 — Geofabrik currently publishes India
  only as six zone files. **`asia/india/southern-zone/southern-zone-latest.osm.pbf`**
  (~562MB, covers Tamil Nadu, Kerala, Telangana, Andhra Pradesh, Karnataka,
  confirmed reachable, one download covers all three events) is used instead
  of a Geofabrik *or* BBBike per-state/city file, with `pyosmium` (streaming
  reader; `pyrosm`/`rasterio`-style in-memory parsing of a 562MB file was
  judged too memory-risky for this environment) to pull `waterway=*` ways.
  This single zone file is downloaded once and is not committed (too large
  for git, same discipline as E9/E13's never-committed scene/cache files).

## Features (all five of F1-F5 computed on the 30m Copernicus DEM)

For every locality: 5 sample points are the centre (lat, lon) from
`E9_outcomes.csv` plus 4 cardinal offsets at 300m, using the exact same
offset formula `backend/services/disaster/floodEnvironment/elevationService.js`
already uses (`latOffsetDeg = 300 / 111320`,
`lonOffsetDeg = 300 / (111320 * cos(lat))`) — this project already treats
rounded locality coordinates this way for the same reason stated in that
file's module doc.

Each raster-derived feature (F1-F5) is computed as a full raster over a local
analysis window per locality (a 6km x 6km square centred on the locality,
reprojected from geographic WGS84 to the correct local UTM zone at 30m pixel
size, so slope/area/distance units are real metres, not degrees — UTM 43N for
the Kerala event, UTM 44N for the Chennai and Hyderabad events). At each of
the 5 sample points, the feature's per-pixel raster value is averaged over a
500m-radius disk centred on that point; the 5 point-level averages are then
averaged again to give the locality's single feature value. This two-stage
averaging (500m buffer, then 5 points) is applied to F1-F5 because they are
all pixel rasters. F6 is a vector nearest-distance measurement, not a raster,
so only the 5-point averaging is applied to it (there is no raster to buffer
over) — stated here, before any value is computed, not as a post-hoc excuse.

- **F1 relative elevation** = DEM − mean DEM within 1km (a circular,
  not square, 1km-radius focal mean). Direction: **low = more retention**
  (locally low ground pools water).
- **F2 local relief within 1km** = focal max − focal min within a
  1km-radius circular window. Direction: **low = more retention** (flatter
  surroundings hold water rather than letting it run off downhill).
- **F3 depression depth** = filled DEM (pysheds priority-flood fill:
  `grid.fill_pits` for single-cell pits, then `grid.fill_depressions` for
  multi-cell basins — together the full fill a priority-flood algorithm
  does in one pass; pysheds splits it into these two calls) − raw DEM,
  before flat resolution. Direction:
  **high = more retention** (a deeper closed depression here holds more
  water before it can spill out).
- **F4 topographic wetness index** = ln(a / tan(beta)), with `a` the
  specific catchment area in metres (`(flow_accumulation_cells + 1) *
  cell_size_m`, the standard area-per-unit-contour-width simplification) and
  `tan(beta)` the local slope gradient magnitude from a centred-difference
  DEM gradient (`tan(beta) = sqrt(dz/dx^2 + dz/dy^2)`, i.e. tan of the slope
  angle directly, without going through `atan` and back). `tan(beta)` is
  floored at 1e-3 before the division/log to avoid a divide-by-zero on
  perfectly flat pixels — a standard numerical floor in the TWI literature,
  fixed here, not tuned afterward. Flow direction/accumulation use pysheds'
  D8 method on the filled-and-flat-resolved DEM. Direction: **high = more
  retention**.
- **F5 HAND** (Height Above Nearest Drainage) from the same D8
  flow-direction raster: a pixel is a "stream" once its accumulated
  contributing area reaches **0.5 km² (500,000 m²)**; HAND is each pixel's
  elevation minus the elevation of the stream pixel it drains to along the
  flow network (pysheds `grid.compute_hand`). Direction: **low = more
  retention** (close to the local drainage network in height = flatter,
  already-wet ground that will pool rather than shed water quickly).
  Caveat, stated now: contributing area is computed only within each
  locality's own 6km x 6km window, not the true, full upstream watershed —
  a locality near the edge of a real larger watershed may have its
  contributing area, and therefore its stream mask and HAND, underestimated.
  This is a known limitation of the windowed approach, not a result to be
  explained away later.

- **F6 distance to nearest OSM waterway** (`waterway=*` ways: river, stream,
  canal, drain, ditch), from the southern-zone extract above, reprojected to
  the locality's local UTM zone, nearest-distance computed per sample point
  then averaged over the 5 points (no 500m raster buffer — see above).
  Direction, stated now because the task's feature list did not give F6 an
  explicit direction and none should be invented after the fact: **high
  (farther from a mapped waterway) = more retention**, the same convention
  already used by this app's own `drainageDistance` factor in
  `floodRetentionConfig.js`. Included only if the southern-zone download and
  the pyosmium extraction both succeed; otherwise every locality's F6 is
  reported as "not computed", not estimated or dropped from the table.

## Composite

For each event separately: take whichever of F1-F6 were actually computed
for every locality in that event (a feature missing for even one locality in
an event is excluded from that event's composite, not imputed). Multiply
each feature's raw value by −1 if its stated direction above is "low = more
retention" (F1, F2, F5), leaving it unchanged otherwise (F3, F4, F6), then
rank-normalise the signed values within the event using fractional
(average-tie) ranks scaled to [0, 1], so that **1 = most predicted retention
within that event**. The composite is the plain, unweighted arithmetic mean
of those rank-normalised, signed features — "no weights fitted" per the
task, so this is a simple mean, not an AHP or any other fitted combination.

## Tests (section STEP 2 of the task), all descriptive, all pre-specified here

**a. Within-event Spearman, per event and pooled.** For each feature and the
composite: Spearman correlation against `hours_if_stated`, computed
separately within each event (n = that event's count of localities with
`hours_if_stated` stated: A=9, B=8, C=11, total 28 — Madipakkam, Adyar,
Thiruvanmiyur have no stated hours). Also a **pooled** version: within each
event, rank both the feature and `hours_if_stated` (fractional ranks, ties
averaged) among that event's localities with hours stated; pool the 28
(rank-of-feature, rank-of-hours) pairs across all three events and compute
one Spearman correlation over the pooled set — this removes the between-event
level differences a plain pooled correlation on raw values would carry (the
exact confound E13's report flagged for soilSaturation/rainfallLoading).
95% CI by percentile bootstrap, 10,000 resamples, fixed seed 20261223, on the
already-observed pairs (event-level resamples for the per-event tests,
resampling the 28 pooled-rank pairs directly for the pooled test — ranks are
not recomputed inside the bootstrap loop).

**b. AUC, prolonged vs. slow.** `E9_outcomes.csv`'s `outcome_class` has 26
"prolonged" and 5 "slow" rows (no "quick"/"moderate" rows exist in this
dataset) — stated here as a fact about the file's structure, not a result.
For each feature and the composite: ROC AUC treating "prolonged" as the
positive class and the feature/composite value as the score, computed once
pooled across all three events (n=31, 5 of them "slow") — reported with the
explicit caveat that n=5 for the minority class, so this AUC is a rough,
low-power description, not a validated classifier.

**c. Leave-one-event-out.** Because the composite is rank-normalised
*within* each event and no weight is fitted anywhere in its construction
(stated above), excluding any other event cannot change a given event's own
composite values or its own within-event Spearman from test (a) — there is
no cross-event parameter to leak. This test reports exactly that: for each
of the three events held out in turn, the composite's performance (its own
per-event Spearman rho from test (a), reported again here under this
heading) is shown next to an explicit statement that it is unchanged by
which other event is "held out", because nothing was ever fit across events
to begin with.

**d. Sensitivity, dropping the 9 Current-Science-only Hyderabad rows.**
Repeat (a), (b) and (c) after removing Begumpet, Ameerpet, Madhapur, Tulasi
Nagar, Rajiv Gandhi Nagar, Adarsha Nagar, Pragathi Nagar, Laxmi Nagar, and
Chandra Nagar (31 → 22 localities; Event C drops from 12 to 3: Al Jubail
Colony, Nadeem Colony (Tolichowki), Osman Nagar). All within-event ranks
(including the composite's) are recomputed on this reduced set — ranking is
set-dependent, so Event C's composite values differ from (a)-(c) once those
9 rows are gone, by construction, not by anything being refit.

**e. Comparison against the 250m DEM from E13.** `E13_factor_breakdown.csv`
only ever computed one DEM-derived quantity, `slope_deg` (via the 5-point,
250m Open-Elevation DEM) — it has no relative-elevation, relief, depression,
TWI, or HAND raster at 250m, and those cannot be reconstructed from 5 point
elevations alone (they need a full raster for focal windows and flow
routing). So test (e) is explicitly **not** a repeat of the full F1-F5 set at
250m; it is the one feature that *can* be compared at both resolutions:
`E13`'s `slope_deg`, sign-flipped (low slope = more retention, matching F2's
convention) and rank-normalised within event the same way as every other
feature, run through test (a) alongside the 30m features, labelled plainly
as "250m DEM comparison (slope only)" in the output. This limitation is
stated here, before computing anything, so it is not an excuse invented
after a result.

## Outputs

`supplementary/results/E14_terrain_features.csv` (one row per locality: raw
and rank-normalised value of every feature that was computed, "not computed"
where one was not, and the composite), `supplementary/results/
E14_summary.csv` (tests a-e), `supplementary/e14_terrain_features.py` (the
script), and `~/Desktop/CityZen_Code_Report_4.pdf`. No feature is dropped
from the table even if it correlates with nothing or could not be computed.
