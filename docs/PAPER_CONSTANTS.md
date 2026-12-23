# Paper constants -- single source of truth

Every constant the paper cites (AHP criticality scores, tier/threshold
boundaries, radii, half-life/decay constants, saturation references, and
the Reasenberg-Jones/Omori-Utsu aftershock parameters) is listed below with
the exact file and line it is defined at, in `backend/`.

**This file is the single source of truth, not the code comments or the
paper's own prose.** `backend/__tests__/unit/paperConstants.test.js` reads
this file, re-imports the real constant from the file/line given, and fails
the build if the live value ever differs from what is written here -- so
the paper and the implementation cannot silently drift apart. Run it with:

```bash
cd backend && npx jest __tests__/unit/paperConstants.test.js
```

## Scope

Scoped to `backend/services/disaster/**` and `backend/services/ahp.js` --
the disaster-intelligence subsystem this paper describes. The original
civic-complaint engine (`backend/services/priorityConfig.js`,
`LocationPriorityService.js`) is a separate, pre-existing system this
redesign deliberately left untouched and is out of scope here.

AHP **weights** (`*_WEIGHTS`) are not independently-authored constants --
they are derived from the criticality **scores** below via Saaty's method
(`services/ahp.js`, unchanged, re-run every time the module loads). Rows
marked `derived` check that the export exists, is a non-empty object, and
its values sum to 1 (not an exact decimal, since that's a property of the
AHP computation already covered by `services/ahp.js`'s own doc and
`backend/__tests__/unit/ahp.test.js`'s consistency tests, not a second
authored constant to pin here).

Rows marked `inline` are not a named, exported constant -- they are a
literal number written directly inside a formula. The verification test
reads the literal at the given line of the given file with a regular
expression instead of importing an export.

---

## AHP criticality scores (1-9 Saaty judgments)

| Constant | Value | File | Export path | Line |
|---|---|---|---|---|
| Priority dimension: severity | 9 | services/disaster/priorityConfig.js | DIMENSION_CRITICALITY_SCORES.severity | 34 |
| Priority dimension: accessibilityIsolation | 8 | services/disaster/priorityConfig.js | DIMENSION_CRITICALITY_SCORES.accessibilityIsolation | 37 |
| Priority dimension: evidenceConfidence | 7 | services/disaster/priorityConfig.js | DIMENSION_CRITICALITY_SCORES.evidenceConfidence | 41 |
| Priority dimension: criticalInfrastructure | 6 | services/disaster/priorityConfig.js | DIMENSION_CRITICALITY_SCORES.criticalInfrastructure | 45 |
| Priority dimension: populationImpact | 5 | services/disaster/priorityConfig.js | DIMENSION_CRITICALITY_SCORES.populationImpact | 49 |
| Priority dimension: timeAndChange | 3 | services/disaster/priorityConfig.js | DIMENSION_CRITICALITY_SCORES.timeAndChange | 54 |
| Hazard severity tier: lifeSafetyCritical | 9 | services/disaster/priorityConfig.js | HAZARD_SEVERITY_TIER_SCORES.lifeSafetyCritical | 99 |
| Hazard severity tier: highImpact | 7 | services/disaster/priorityConfig.js | HAZARD_SEVERITY_TIER_SCORES.highImpact | 100 |
| Hazard severity tier: moderateImpact | 4 | services/disaster/priorityConfig.js | HAZARD_SEVERITY_TIER_SCORES.moderateImpact | 101 |
| Hazard severity tier: lowImpact | 2 | services/disaster/priorityConfig.js | HAZARD_SEVERITY_TIER_SCORES.lowImpact | 102 |
| Text-authenticity blend: categoryMatch | 7 | services/disaster/priorityConfig.js | AUTHENTICITY_CRITICALITY_SCORES.categoryMatch | 142 |
| Text-authenticity blend: textQuality | 4 | services/disaster/priorityConfig.js | AUTHENTICITY_CRITICALITY_SCORES.textQuality | 143 |
| Model-vs-rule blend: model | 7 | services/disaster/priorityConfig.js | MODEL_VS_RULE_CRITICALITY_SCORES.model | 149 |
| Model-vs-rule blend: rule | 3 | services/disaster/priorityConfig.js | MODEL_VS_RULE_CRITICALITY_SCORES.rule | 150 |
| Retention factor: soilSaturation | 8 | services/disaster/floodEnvironment/floodRetentionConfig.js | RETENTION_FACTOR_CRITICALITY_SCORES.soilSaturation | 13 |
| Retention factor: slope | 7 | services/disaster/floodEnvironment/floodRetentionConfig.js | RETENTION_FACTOR_CRITICALITY_SCORES.slope | 17 |
| Retention factor: drainageDistance | 6 | services/disaster/floodEnvironment/floodRetentionConfig.js | RETENTION_FACTOR_CRITICALITY_SCORES.drainageDistance | 26 |
| Retention factor: rainfallLoading | 5 | services/disaster/floodEnvironment/floodRetentionConfig.js | RETENTION_FACTOR_CRITICALITY_SCORES.rainfallLoading | 21 |
| Retention factor: historicalPattern | 3 | services/disaster/floodEnvironment/floodRetentionConfig.js | RETENTION_FACTOR_CRITICALITY_SCORES.historicalPattern | 31 |

## AHP-derived weights (checked as "derived, sums to 1", not a literal)

| Constant | File | Export path |
|---|---|---|
| Priority dimension weights | services/disaster/priorityConfig.js | DIMENSION_WEIGHTS |
| Text-authenticity blend weights | services/disaster/priorityConfig.js | AUTHENTICITY_WEIGHTS |
| Model-vs-rule blend weights | services/disaster/priorityConfig.js | MODEL_VS_RULE_WEIGHTS |
| Retention factor weights | services/disaster/floodEnvironment/floodRetentionConfig.js | RETENTION_FACTOR_WEIGHTS |

---

## Tier / threshold boundaries

| Constant | Value | File | Export path | Line |
|---|---|---|---|---|
| Priority tier: CRITICAL min | 0.8 | services/disaster/priorityConfig.js | PRIORITY_LEVELS[0].min | 71 |
| Priority tier: HIGH min | 0.6 | services/disaster/priorityConfig.js | PRIORITY_LEVELS[1].min | 72 |
| Priority tier: MEDIUM min | 0.4 | services/disaster/priorityConfig.js | PRIORITY_LEVELS[2].min | 73 |
| Priority tier: LOW min | 0.2 | services/disaster/priorityConfig.js | PRIORITY_LEVELS[3].min | 74 |
| Priority tier: MINIMAL min | 0 | services/disaster/priorityConfig.js | PRIORITY_LEVELS[4].min | 75 |
| Text-authenticity: hardBlock | 0.25 | services/disaster/priorityConfig.js | AUTHENTICITY_THRESHOLDS.hardBlock | 156 |
| Text-authenticity: flag | 0.45 | services/disaster/priorityConfig.js | AUTHENTICITY_THRESHOLDS.flag | 157 |
| Retention tier: prolonged min | 0.75 | services/disaster/floodEnvironment/floodRetentionConfig.js | RETENTION_TIERS[0].min | 46 |
| Retention tier: slow min | 0.5 | services/disaster/floodEnvironment/floodRetentionConfig.js | RETENTION_TIERS[1].min | 47 |
| Retention tier: moderate min | 0.25 | services/disaster/floodEnvironment/floodRetentionConfig.js | RETENTION_TIERS[2].min | 48 |
| Retention tier: quick min | 0 | services/disaster/floodEnvironment/floodRetentionConfig.js | RETENTION_TIERS[3].min | 49 |
| Expected drain band: quick | 0 / 6 | services/disaster/floodEnvironment/floodRetentionConfig.js | EXPECTED_DRAIN_HOURS.quick.min / EXPECTED_DRAIN_HOURS.quick.max | 68 |
| Expected drain band: moderate | 6 / 24 | services/disaster/floodEnvironment/floodRetentionConfig.js | EXPECTED_DRAIN_HOURS.moderate.min / EXPECTED_DRAIN_HOURS.moderate.max | 69 |
| Expected drain band: slow | 24 / 72 | services/disaster/floodEnvironment/floodRetentionConfig.js | EXPECTED_DRAIN_HOURS.slow.min / EXPECTED_DRAIN_HOURS.slow.max | 70 |
| Expected drain band: prolonged | 72 / Infinity | services/disaster/floodEnvironment/floodRetentionConfig.js | EXPECTED_DRAIN_HOURS.prolonged.min / EXPECTED_DRAIN_HOURS.prolonged.max | 71 |
| Min prior incidents for history factor | 2 | services/disaster/floodEnvironment/floodRetentionConfig.js | MIN_PRIOR_INCIDENTS_FOR_HISTORY | 85 |
| Impact tier: critical min | 0.75 | services/disaster/floodEnvironment/floodImpactSeverity.js | IMPACT_TIERS[0].min | 39 |
| Impact tier: severe min | 0.55 | services/disaster/floodEnvironment/floodImpactSeverity.js | IMPACT_TIERS[1].min | 44 |
| Impact tier: moderate min | 0.3 | services/disaster/floodEnvironment/floodImpactSeverity.js | IMPACT_TIERS[2].min | 49 |
| Impact tier: low min | 0 | services/disaster/floodEnvironment/floodImpactSeverity.js | IMPACT_TIERS[3].min | 52 |
| Retention-tier midpoint: quick | 0.125 | services/disaster/floodEnvironment/floodImpactSeverity.js | RETENTION_TIER_MIDPOINT.quick | 24 |
| Retention-tier midpoint: moderate | 0.375 | services/disaster/floodEnvironment/floodImpactSeverity.js | RETENTION_TIER_MIDPOINT.moderate | 25 |
| Retention-tier midpoint: slow | 0.625 | services/disaster/floodEnvironment/floodImpactSeverity.js | RETENTION_TIER_MIDPOINT.slow | 26 |
| Retention-tier midpoint: prolonged | 0.875 | services/disaster/floodEnvironment/floodImpactSeverity.js | RETENTION_TIER_MIDPOINT.prolonged | 27 |
| Dark-zone tier: critical | 0.72 | services/disaster/multiHazard/darkZoneDetector.js | inline | 91 |
| Dark-zone tier: high | 0.50 | services/disaster/multiHazard/darkZoneDetector.js | inline | 92 |
| Dark-zone tier: moderate | 0.32 | services/disaster/multiHazard/darkZoneDetector.js | inline | 93 |
| Dark-zone "covered" rule: min reports | 3 | services/disaster/multiHazard/darkZoneDetector.js | inline | 90 |
| Landslide/washout tier: critical | 0.75 | services/disaster/multiHazard/landslideWashoutService.js | inline | 47 |
| Landslide/washout tier: high | 0.52 | services/disaster/multiHazard/landslideWashoutService.js | inline | 48 |
| Landslide/washout tier: moderate | 0.30 | services/disaster/multiHazard/landslideWashoutService.js | inline | 49 |
| Consolidation match threshold (default) | 0.65 | config/consolidationConfig.js | DEFAULT_CONSOLIDATION_THRESHOLD | 14 |
| Consolidation match threshold (min allowed) | 0.3 | config/consolidationConfig.js | MIN_CONSOLIDATION_THRESHOLD | 15 |
| Consolidation match threshold (max allowed) | 0.9 | config/consolidationConfig.js | MAX_CONSOLIDATION_THRESHOLD | 16 |

---

## Radii / distances

| Constant | Value | File | Export path | Line |
|---|---|---|---|---|
| Default consolidation radius | 150 m | config/consolidationConfig.js | DEFAULT_CONSOLIDATION_RADIUS_M | 39 |
| Min consolidation radius | 20 m | config/consolidationConfig.js | MIN_CONSOLIDATION_RADIUS_M | 40 |
| Consolidation radius override: flooded_road | 250 m | config/consolidationConfig.js | HAZARD_TYPE_RADIUS_OVERRIDES_M.flooded_road | 42 |
| Consolidation radius override: waterlogged_area | 250 m | config/consolidationConfig.js | HAZARD_TYPE_RADIUS_OVERRIDES_M.waterlogged_area | 43 |
| Consolidation radius override: blocked_road_debris | 100 m | config/consolidationConfig.js | HAZARD_TYPE_RADIUS_OVERRIDES_M.blocked_road_debris | 44 |
| Consolidation radius override: fallen_tree | 60 m | config/consolidationConfig.js | HAZARD_TYPE_RADIUS_OVERRIDES_M.fallen_tree | 45 |
| Consolidation radius override: fallen_electric_pole | 60 m | config/consolidationConfig.js | HAZARD_TYPE_RADIUS_OVERRIDES_M.fallen_electric_pole | 46 |
| Consolidation radius override: building_damage | 100 m | config/consolidationConfig.js | HAZARD_TYPE_RADIUS_OVERRIDES_M.building_damage | 47 |
| Consolidation radius override: bridge_damage | 150 m | config/consolidationConfig.js | HAZARD_TYPE_RADIUS_OVERRIDES_M.bridge_damage | 48 |
| Consolidation radius override: public_facility_damage | 80 m | config/consolidationConfig.js | HAZARD_TYPE_RADIUS_OVERRIDES_M.public_facility_damage | 49 |
| Access-loss primary radius | 5000 m | services/disaster/accessibilityIndex.js | PRIMARY_RADIUS_M | 31 |
| Access-loss secondary radius | 15000 m | services/disaster/accessibilityIndex.js | SECONDARY_RADIUS_M | 32 |
| Emergency facility search radius (OSRM) | 12000 m | services/disaster/multiHazard/roadNetworkIsolation.js | FACILITY_SEARCH_RADIUS_M | 53 |
| Compound cut-set search radius | 10 km | services/disaster/multiHazard/roadNetworkIsolation.js | COMPOUND_SEARCH_RADIUS_KM | 54 |
| Route-corridor block-hit radius | 140 m | services/disaster/multiHazard/roadNetworkIsolation.js | BLOCK_HIT_RADIUS_M | 55 |
| Elevation sample offset | 300 m | services/disaster/floodEnvironment/elevationService.js | SAMPLE_OFFSET_M | 40 |
| Drainage search / saturation radius | 300 m | services/disaster/floodEnvironment/drainageProximityService.js | SEARCH_RADIUS_M / DRAINAGE_FACTOR_SATURATION_M | 25 / 31 |
| Dark-zone max evaluation radius | 35 km | services/disaster/multiHazard/darkZoneDetector.js | MAX_ZONE_EVAL_RADIUS_KM | 34 |
| Electrocution cascade proximity | 250 m | services/disaster/multiHazard/compoundCascadesService.js | ELECTROCUTION_PROXIMITY_M | 35 |
| Seismic USGS search radius | 250 km | services/disaster/multiHazard/seismicRiskService.js | SEARCH_RADIUS_KM | 29 |
| Local flood-history radius | 1 km | services/disaster/floodEnvironment/localFloodHistoryService.js | HISTORY_RADIUS_KM | 25 |

---

## Half-life / decay / time-window constants

| Constant | Value | File | Export path | Line |
|---|---|---|---|---|
| Time-and-change recency half-life | 48 h | services/disaster/priorityEngine.js | RECENCY_HALF_LIFE_HOURS | 27 |
| Max single-reading trend adjustment | 0.15 | services/disaster/priorityEngine.js | MAX_TREND_ADJUSTMENT | 32 |
| Trend "stable" noise floor | 0.02 | services/disaster/priorityEngine.js | TREND_NOISE_FLOOR | 33 |
| Consolidation lookup window | 168 h (24*7) | services/disaster/incidentConsolidation.js | CONSOLIDATION_WINDOW_HOURS | 62 |
| Dark-zone observation window | 48 h | services/disaster/multiHazard/darkZoneDetector.js | OBSERVATION_WINDOW_HOURS | 33 |
| Seismic lookback window | 7 days | services/disaster/multiHazard/seismicRiskService.js | LOOKBACK_DAYS | 30 |
| NASA POWER near-real-time processing lag | 3 days | services/disaster/floodEnvironment/soilMoistureService.js | NRT_LAG_DAYS | 40 |
| NASA POWER trailing rainfall/soil window | 16 days | services/disaster/floodEnvironment/soilMoistureService.js | WINDOW_DAYS | 44 |

---

## Saturation / normalization references

| Constant | Value | File | Export path | Line |
|---|---|---|---|---|
| Slope saturation (retention slope factor) | 15 deg | services/disaster/floodEnvironment/elevationService.js | STEEP_SLOPE_SATURATION_DEG | 46 |
| Cumulative rainfall saturation | 150 mm | services/disaster/floodEnvironment/soilMoistureService.js | CUMULATIVE_RAINFALL_SATURATION_MM | 54 |
| Drainage distance saturation | 300 m | services/disaster/floodEnvironment/drainageProximityService.js | DRAINAGE_FACTOR_SATURATION_M | 31 |
| Population-impact manual-estimate saturation | 5000 people | services/disaster/populationImpact.js | MANUAL_ESTIMATE_SATURATION_PEOPLE | 40 |
| Retention amplification cap | 0.4 (max +40%) | services/disaster/floodEnvironment/floodImpactSeverity.js | MAX_RETENTION_AMPLIFICATION | 34 |
| Emergency-detour saturation | 20 min | services/disaster/multiHazard/roadNetworkIsolation.js | DETOUR_SATURATION_MIN | 60 |
| Access-loss score, no redundancy | 0.85 | services/disaster/accessibilityIndex.js | ISOLATION_SCORE_NO_REDUNDANCY | 40 |
| Access-loss score, has redundancy | 0.30 | services/disaster/accessibilityIndex.js | ISOLATION_SCORE_HAS_REDUNDANCY | 41 |
| Population proxy: dense_urban | 0.9 | services/disaster/populationImpact.js | AREA_TYPE_IMPACT_VALUE.dense_urban | 31 |
| Population proxy: urban | 0.7 | services/disaster/populationImpact.js | AREA_TYPE_IMPACT_VALUE.urban | 32 |
| Population proxy: suburban | 0.45 | services/disaster/populationImpact.js | AREA_TYPE_IMPACT_VALUE.suburban | 33 |
| Population proxy: rural | 0.25 | services/disaster/populationImpact.js | AREA_TYPE_IMPACT_VALUE.rural | 34 |
| Landslide slope band: moderate | 10 deg | services/disaster/multiHazard/landslideWashoutService.js | SLOPE_MODERATE_DEG | 41 |
| Landslide slope band: high | 18 deg | services/disaster/multiHazard/landslideWashoutService.js | SLOPE_HIGH_DEG | 42 |
| Landslide slope band: very steep | 28 deg | services/disaster/multiHazard/landslideWashoutService.js | SLOPE_VERY_STEEP_DEG | 43 |
| Dark-zone severity weight: severe | 1.0 | services/disaster/multiHazard/darkZoneDetector.js | SEVERITY_WEIGHT.severe | 37 |
| Dark-zone severity weight: critical | 1.0 | services/disaster/multiHazard/darkZoneDetector.js | SEVERITY_WEIGHT.critical | 38 |
| Dark-zone severity weight: moderate | 0.65 | services/disaster/multiHazard/darkZoneDetector.js | SEVERITY_WEIGHT.moderate | 39 |
| Dark-zone severity weight: minor | 0.35 | services/disaster/multiHazard/darkZoneDetector.js | SEVERITY_WEIGHT.minor | 40 |
| Dark-zone exposure weight: dense_urban | 1.0 | services/disaster/multiHazard/darkZoneDetector.js | AREA_EXPOSURE_WEIGHT.dense_urban | 44 |
| Dark-zone exposure weight: urban | 0.85 | services/disaster/multiHazard/darkZoneDetector.js | AREA_EXPOSURE_WEIGHT.urban | 45 |
| Dark-zone exposure weight: suburban | 0.6 | services/disaster/multiHazard/darkZoneDetector.js | AREA_EXPOSURE_WEIGHT.suburban | 46 |
| Dark-zone exposure weight: rural | 0.4 | services/disaster/multiHazard/darkZoneDetector.js | AREA_EXPOSURE_WEIGHT.rural | 47 |
| Dark-zone weighted-sum coefficient: severity (0.55) | 0.55 | services/disaster/multiHazard/darkZoneDetector.js | inline | 137 |
| Dark-zone weighted-sum coefficient: exposure (0.45) | 0.45 | services/disaster/multiHazard/darkZoneDetector.js | inline | 137 |
| Dark-zone IODA outage boost | 0.15 | services/disaster/multiHazard/darkZoneDetector.js | inline | 136 |
| Consolidation weight: distance | 0.45 | services/disaster/incidentConsolidation.js | MATCH_WEIGHT_DISTANCE | 50 |
| Consolidation weight: perceptual hash | 0.30 | services/disaster/incidentConsolidation.js | MATCH_WEIGHT_HASH | 51 |
| Consolidation weight: text similarity | 0.25 | services/disaster/incidentConsolidation.js | MATCH_WEIGHT_TEXT | 52 |
| Compound cascade: windthrow wetness threshold | 0.65 | services/disaster/multiHazard/compoundCascadesService.js | WINDTHROW_WETNESS_THRESHOLD | 37 |
| Compound cascade: windthrow gust threshold | 50 km/h | services/disaster/multiHazard/compoundCascadesService.js | WINDTHROW_GUST_THRESHOLD_KMH | 36 |
| Compound cascade: heat-stress apparent temp | 38 C | services/disaster/multiHazard/compoundCascadesService.js | HEAT_STRESS_APPARENT_C | 38 |
| Compound cascade: stagnant-water health temp | 26 C | services/disaster/multiHazard/compoundCascadesService.js | STAGNANT_HEALTH_TEMP_C | 39 |
| Compound cascade: GloFAS surge ratio | 2.0x | services/disaster/multiHazard/compoundCascadesService.js | GLOFAS_SURGE_RATIO | 40 |
| Compound cascade: GloFAS min discharge | 25 m3/s | services/disaster/multiHazard/compoundCascadesService.js | GLOFAS_MIN_DISCHARGE_M3S | 41 |
| Seismic min magnitude considered | 3.5 | services/disaster/multiHazard/seismicRiskService.js | MIN_MAGNITUDE | 31 |

---

## Reasenberg & Jones (1989) / Omori-Utsu aftershock parameters

USGS generic global parameters (no region-specific sequence available),
used by `computeAftershockProbability()`.

| Constant | Value | File | Export path | Line |
|---|---|---|---|---|
| Reasenberg-Jones productivity, a | -1.67 | services/disaster/multiHazard/seismicRiskService.js | RJ_A | 43 |
| Reasenberg-Jones magnitude scaling, b | 0.91 | services/disaster/multiHazard/seismicRiskService.js | RJ_B | 44 |
| Omori-Utsu decay exponent, p | 1.08 | services/disaster/multiHazard/seismicRiskService.js | RJ_P | 45 |
| Omori-Utsu time offset, c | 0.05 days | services/disaster/multiHazard/seismicRiskService.js | RJ_C_DAYS | 46 |

---

## Perceptual-hash / text-similarity (referenced by the consolidation weights above)

| Constant | File | Export path |
|---|---|---|
| Perceptual hash bit count | services/perceptualHash.js | HASH_BIT_COUNT |

This one is listed without a literal value here because `HASH_BIT_COUNT` is
itself derived from the hash algorithm's own bit layout, not an
independently chosen threshold -- `backend/__tests__/unit/paperConstants.test.js`
only checks that it is a positive integer, same treatment as the AHP
weights above.
