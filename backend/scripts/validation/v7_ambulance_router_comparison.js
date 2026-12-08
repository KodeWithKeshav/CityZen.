/**
 * V7 -- OSRM ambulance-minutes export for a second-router comparison.
 *
 * Samples open, route-blocking incidents (the same hazard types
 * services/disaster/multiHazard/roadNetworkIsolation.js's
 * ROUTE_BLOCKING_HAZARDS already applies this analysis to: flooded_road,
 * bridge_damage, blocked_road_debris, fallen_electric_pole, fallen_tree)
 * and, for each, calls the real, unmodified
 * computeRoadNetworkIsolation()/OSRM leg to get the live baseline driving
 * time to the nearest hospital/fire station -- exactly what the platform
 * itself used -- then exports one row per sampled location with an empty
 * `second_router_minutes` column for a human to fill in from an independent
 * router (e.g. Google Maps/ORS) for comparison.
 *
 * This calls the real OSRM public routing server over the network for each
 * sampled location; a facility-lookup or routing failure for one location
 * is recorded as an empty osrm_baseline_minutes cell with a reason, and
 * never stops the rest of the run.
 *
 * Reads existing data only; never writes to the database; does not touch
 * DETOUR_SATURATION_MIN or any other roadNetworkIsolation.js constant.
 *
 * Usage: node backend/scripts/validation/v7_ambulance_router_comparison.js [sampleSize]
 */

const { getSupabaseClient, writeCsvFile, seededShuffle, todayStamp } = require('./_lib');
const { computeRoadNetworkIsolation, ROUTE_BLOCKING_HAZARDS } = require('../../services/disaster/multiHazard/roadNetworkIsolation');

const DEFAULT_SAMPLE_SIZE = 15;

/**
 * Runs the real OSRM-backed baseline lookup for each sampled incident.
 * Exported so the per-row shaping logic is unit-testable by injecting a
 * fake `computeIsolation` (see backend/__tests__/unit/validationScripts.test.js),
 * without making live network calls in CI.
 */
async function buildAmbulanceRows(incidents, computeIsolation = computeRoadNetworkIsolation) {
  const rows = [];
  for (const incident of incidents || []) {
    const result = await computeIsolation(incident, { openBlockingIncidents: [] });
    rows.push({
      incident_id: incident.id,
      hazard_type_code: incident.hazard_type_code,
      latitude: incident.centroid_latitude,
      longitude: incident.centroid_longitude,
      facility_name: result?.facility?.name ?? '',
      facility_type: result?.facility?.type ?? '',
      osrm_baseline_minutes: result?.available ? result.baselineMinutes : '',
      osrm_unavailable_reason: result?.available ? '' : (result?.reason || 'unknown'),
      second_router_name: '',
      second_router_minutes: '',
    });
  }
  return rows;
}

async function main() {
  const sampleSize = Number(process.argv[2]) || DEFAULT_SAMPLE_SIZE;
  const supabase = getSupabaseClient();
  let incidents = [];

  if (supabase) {
    const { data, error } = await supabase
      .from('incidents')
      .select('id, hazard_type_code, centroid_latitude, centroid_longitude')
      .neq('status', 'resolved')
      .in('hazard_type_code', Array.from(ROUTE_BLOCKING_HAZARDS))
      .limit(500);
    if (error) {
      console.error('⚠️  Failed to read route-blocking incidents (continuing with 0 rows):', error.message);
    } else {
      incidents = seededShuffle(data || [], 7).slice(0, sampleSize);
    }
  }

  const rows = await buildAmbulanceRows(incidents);
  const path = writeCsvFile(
    `ambulance_router_comparison_v7_${todayStamp()}.csv`,
    ['incident_id', 'hazard_type_code', 'latitude', 'longitude', 'facility_name', 'facility_type',
     'osrm_baseline_minutes', 'osrm_unavailable_reason', 'second_router_name', 'second_router_minutes'],
    rows
  );
  console.log(`V7: wrote ${rows.length} sampled location(s) to ${path}`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('V7 export failed unexpectedly:', err);
    process.exitCode = 1;
  });
}

module.exports = { buildAmbulanceRows };
