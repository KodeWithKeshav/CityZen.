# Field-validation data exports (V1-V7)

These scripts export CSVs for the paper's field-validation plan. Every
script reads existing data only (never writes to the database) and never
changes a scoring constant, threshold, weight or formula -- they call the
real, unmodified services this repo already has and record what those
services return.

## Setup (once)

All scripts except V1/V2/V5 (which only read already-stored rows) and the
`node`-only parts of each script need:

```bash
cd backend
# .env must have SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_ANON_KEY)
```

If no Supabase credentials are configured, every script still runs and
writes a header-only CSV (0 rows) instead of crashing -- useful for
confirming the pipeline works before pointing it at the real project.

## Running each script

```bash
node scripts/validation/v1_retention_validation.js
node scripts/validation/v2_pair_labelling.js
node scripts/validation/v3_responder_ranking.js        # optional: [sampleSize], default 30
node scripts/validation/v5_pothole_measurement_log.js
node scripts/validation/v7_ambulance_router_comparison.js   # optional: [sampleSize], default 15
```

Output lands in `backend/scripts/validation/out/*.csv`, named
`<export>_<date>.csv`. **`out/` is gitignored and must stay that way**: these
exports can contain real citizen-submitted descriptions, GPS coordinates
and photo URLs pulled live from the project's Supabase database. Do not
commit them, attach them to a public repo, or share them outside the
research team without a privacy review.

## What each script does, and why

- **V1 -- `retention_validation_v1_<date>.csv` / `retention_validation_v1_accuracy_<date>.csv`**
  Reads every row ever logged to `retention_validation_log` (written
  automatically when an incident with a predicted retention tier is marked
  resolved -- see `routes/disaster/incidents.js`) and reports, per row, the
  predicted tier's documented expected drain-time band
  (`floodRetentionConfig.EXPECTED_DRAIN_HOURS`), the actually observed
  drain time, and whether it fell inside the band. The second file
  aggregates this into a per-tier accuracy percentage -- this is the data
  that would let a future pass replace the current engineering-default
  bands with fitted ones (see `floodRetentionConfig.js`'s own module doc).

- **V2 -- `pair_labelling_v2_<date>.csv`**
  For every pair of open, same-hazard-type incidents inside the real
  consolidation radius (`incidentConsolidation.getConsolidationRadius`),
  computes the real match-score breakdown
  (`incidentConsolidation.scoreCandidate`) from each incident's latest
  observation text and latest evidence-log photo hash, and adds two empty
  columns, `reviewer1_same_site` / `reviewer2_same_site`, for two humans to
  independently label "do these describe the same real-world site?"
  (yes/no). Comparing those labels to `match_score` /
  `MATCH_SCORE_THRESHOLD` is the actual validation step.

- **V3 -- `responder_ranking_v3_blind_<date>.csv` + `..._confidential_key_<date>.csv`**
  Samples 30 incidents (reproducible seeded shuffle, not DB insertion
  order) and writes a **blind** sheet with only field-visible information
  (hazard type, location, description, photo, time) plus an empty
  `responder_rank` column -- the platform's own `priority_score`/
  `priority_tier` is deliberately left off this sheet. A **separate**
  confidential key file maps the sheet's `ref_01..ref_30` numbers back to
  the real incident and its platform score. Hand only the blind sheet to
  responders; only join the confidential key back in afterwards, to
  compute rank agreement (e.g. Spearman's rho) against the platform score.

- **V5 -- `pothole_measurement_log_v5_<date>.csv`**
  Reads every `incident_evidence_log` row for a pothole incident where the
  homography+depth geometry pipeline
  (`services/disaster/potholeGeometry.js`) completed, exporting the
  camera-pose assumptions it used (height, tilt, tilt source) and its
  estimated depth/area/width/length, with empty
  `tape_measured_*`/`field_visit_notes` columns for ground-truth
  measurements taken on an actual field visit.

- **V7 -- `ambulance_router_comparison_v7_<date>.csv`**
  Samples open, route-blocking incidents and calls the real
  `computeRoadNetworkIsolation()` OSRM leg (the same function the live
  platform uses) to record the live baseline driving minutes to the
  nearest hospital/fire station, with empty `second_router_name` /
  `second_router_minutes` columns for an independently-run router (e.g.
  Google Maps or OpenRouteService) to fill in for comparison. A
  facility-lookup or routing failure for one sampled location is recorded
  in `osrm_unavailable_reason` and never stops the rest of the run.

## Unit coverage

Each script's row-shaping logic (everything except the live Supabase/OSRM
I/O) is a separately exported, pure function, unit-tested in
`backend/__tests__/unit/validationScripts.test.js` with fixture data and no
live database or network connection.

## Scope

Only V1, V2, V3, V5 and V7 were requested for this task; there are no V4 or
V6 scripts in this folder.
