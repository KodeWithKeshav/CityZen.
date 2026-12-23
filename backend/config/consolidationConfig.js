/**
 * Incident-consolidation config -- services/disaster/incidentConsolidation.js's
 * match-score acceptance threshold and per-hazard-type consolidation radii,
 * pulled out to one place so both are easy to find and (for the threshold)
 * easy to retune without a code change.
 *
 * The threshold is read from CONSOLIDATION_THRESHOLD on every call (not
 * cached at module load), validated to the range [0.30, 0.90], default 0.65.
 * An out-of-range or unparseable value is REJECTED -- it is logged and the
 * default is used instead, it never silently falls through to some other
 * number and it never throws and takes the request down.
 */

const DEFAULT_CONSOLIDATION_THRESHOLD = 0.65;
const MIN_CONSOLIDATION_THRESHOLD = 0.3;
const MAX_CONSOLIDATION_THRESHOLD = 0.9;

function getConsolidationThreshold() {
  const raw = process.env.CONSOLIDATION_THRESHOLD;
  if (raw === undefined || raw === null || String(raw).trim() === '') return DEFAULT_CONSOLIDATION_THRESHOLD;

  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < MIN_CONSOLIDATION_THRESHOLD || parsed > MAX_CONSOLIDATION_THRESHOLD) {
    console.error(
      `⚠️ CONSOLIDATION_THRESHOLD=${raw} is outside the valid range [${MIN_CONSOLIDATION_THRESHOLD}, ${MAX_CONSOLIDATION_THRESHOLD}] -- using the default ${DEFAULT_CONSOLIDATION_THRESHOLD} instead.`
    );
    return DEFAULT_CONSOLIDATION_THRESHOLD;
  }
  return parsed;
}

// Disaster incidents (a flooded stretch of road, a collapsed building's
// debris field) are physically larger than a single pothole, so the
// default radius is widened well beyond the civic app's 40m ceiling.
// Per-hazard-type overrides let a tightly-localized hazard (a single fallen
// pole) use a tighter radius than a diffuse one (a flooded road segment).
// Engineering defaults, not fitted -- unlike the threshold above, not
// currently read from the environment.
const DEFAULT_CONSOLIDATION_RADIUS_M = 150;
const MIN_CONSOLIDATION_RADIUS_M = 20;
const HAZARD_TYPE_RADIUS_OVERRIDES_M = {
  flooded_road: 250,
  waterlogged_area: 250,
  blocked_road_debris: 100,
  fallen_tree: 60,
  fallen_electric_pole: 60,
  building_damage: 100,
  bridge_damage: 150,
  public_facility_damage: 80,
};

function getConsolidationRadius(hazardTypeCode) {
  return HAZARD_TYPE_RADIUS_OVERRIDES_M[hazardTypeCode] || DEFAULT_CONSOLIDATION_RADIUS_M;
}

module.exports = {
  DEFAULT_CONSOLIDATION_THRESHOLD,
  MIN_CONSOLIDATION_THRESHOLD,
  MAX_CONSOLIDATION_THRESHOLD,
  getConsolidationThreshold,
  DEFAULT_CONSOLIDATION_RADIUS_M,
  MIN_CONSOLIDATION_RADIUS_M,
  HAZARD_TYPE_RADIUS_OVERRIDES_M,
  getConsolidationRadius,
};
