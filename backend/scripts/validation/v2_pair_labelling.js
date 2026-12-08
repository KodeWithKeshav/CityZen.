/**
 * V2 -- Consolidation pair-labelling export.
 *
 * For every pair of open, same-hazard-type incidents that fall within the
 * real consolidation radius (services/disaster/incidentConsolidation.js's
 * getConsolidationRadius -- unchanged, reused directly), this script
 * computes the exact match-score breakdown the live matcher would compute
 * (incidentConsolidation.scoreCandidate -- also reused directly, not
 * reimplemented) using each incident's latest observation description and
 * latest incident_evidence_log perceptual hash, and exports one row per
 * pair with two empty columns (reviewer1, reviewer2) for a human to later
 * label "same real-world site?" (yes/no) -- the ground truth this export
 * exists to collect, to compare against matchScore/MATCH_SCORE_THRESHOLD.
 *
 * "Observation" here means each incident's representative evidence (its
 * latest observation's text + latest evidence-log photo hash), since the
 * live matcher (incidentConsolidation.findMatchingIncident) scores a new
 * observation against existing INCIDENTS, not raw observation-to-observation
 * -- this export reproduces that exact comparison, not a different one.
 *
 * Reads existing data only; never writes to the database; does not touch
 * MATCH_WEIGHT_DISTANCE/HASH/TEXT or MATCH_SCORE_THRESHOLD.
 *
 * Usage: node backend/scripts/validation/v2_pair_labelling.js
 */

const { getSupabaseClient, writeCsvFile, todayStamp } = require('./_lib');
const { getConsolidationRadius, scoreCandidate } = require('../../services/disaster/incidentConsolidation');

function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

/**
 * Pure pair-builder -- exported for unit testing without a live database.
 * @param {Array<object>} incidents - rows with id, hazard_type_code, centroid_latitude, centroid_longitude
 * @param {Map<string,string|null>} latestTextByIncidentId
 * @param {Map<string,string|null>} latestHashByIncidentId
 */
function buildCandidatePairRows(incidents, latestTextByIncidentId, latestHashByIncidentId) {
  const rows = [];
  const byHazard = new Map();
  for (const inc of incidents || []) {
    if (!byHazard.has(inc.hazard_type_code)) byHazard.set(inc.hazard_type_code, []);
    byHazard.get(inc.hazard_type_code).push(inc);
  }

  for (const [hazardTypeCode, group] of byHazard.entries()) {
    const radius = getConsolidationRadius(hazardTypeCode);
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) {
        const a = group[i];
        const b = group[j];
        const latA = Number(a.centroid_latitude);
        const lonA = Number(a.centroid_longitude);
        const latB = Number(b.centroid_latitude);
        const lonB = Number(b.centroid_longitude);
        if (![latA, lonA, latB, lonB].every(Number.isFinite)) continue;

        const distance = haversineMeters(latA, lonA, latB, lonB);
        if (distance > radius) continue;

        const { matchScore, breakdown } = scoreCandidate({
          distance,
          radius,
          photoHash: latestHashByIncidentId.get(a.id) || null,
          candidateHash: latestHashByIncidentId.get(b.id) || null,
          newText: latestTextByIncidentId.get(a.id) || null,
          candidateText: latestTextByIncidentId.get(b.id) || null,
        });

        rows.push({
          incident_a_id: a.id,
          incident_a_latitude: latA,
          incident_a_longitude: lonA,
          incident_b_id: b.id,
          incident_b_latitude: latB,
          incident_b_longitude: lonB,
          hazard_type_code: hazardTypeCode,
          consolidation_radius_m: radius,
          distance_m: Number(distance.toFixed(1)),
          hash_score: Number(breakdown.hashScore.toFixed(3)),
          text_score: Number(breakdown.textScore.toFixed(3)),
          match_score: Number(matchScore.toFixed(3)),
          reviewer1_same_site: '',
          reviewer2_same_site: '',
        });
      }
    }
  }
  return rows;
}

async function main() {
  const supabase = getSupabaseClient();
  let rows = [];

  if (supabase) {
    const { data: incidents, error: incErr } = await supabase
      .from('incidents')
      .select('id, hazard_type_code, centroid_latitude, centroid_longitude')
      .neq('status', 'resolved');
    if (incErr) {
      console.error('⚠️  Failed to read incidents (continuing with 0 rows):', incErr.message);
    } else if (incidents && incidents.length > 0) {
      const ids = incidents.map((i) => i.id);

      const { data: observations } = await supabase
        .from('observations')
        .select('incident_id, description, created_at')
        .in('incident_id', ids)
        .order('created_at', { ascending: false });
      const latestTextByIncidentId = new Map();
      for (const row of observations || []) {
        if (!latestTextByIncidentId.has(row.incident_id)) latestTextByIncidentId.set(row.incident_id, row.description || null);
      }

      const { data: evidence } = await supabase
        .from('incident_evidence_log')
        .select('incident_id, crop_phash, measured_at')
        .in('incident_id', ids)
        .order('measured_at', { ascending: false });
      const latestHashByIncidentId = new Map();
      for (const row of evidence || []) {
        if (!latestHashByIncidentId.has(row.incident_id)) latestHashByIncidentId.set(row.incident_id, row.crop_phash || null);
      }

      rows = buildCandidatePairRows(incidents, latestTextByIncidentId, latestHashByIncidentId);
    }
  }

  const path = writeCsvFile(
    `pair_labelling_v2_${todayStamp()}.csv`,
    ['incident_a_id', 'incident_a_latitude', 'incident_a_longitude', 'incident_b_id', 'incident_b_latitude', 'incident_b_longitude',
     'hazard_type_code', 'consolidation_radius_m', 'distance_m', 'hash_score', 'text_score', 'match_score', 'reviewer1_same_site', 'reviewer2_same_site'],
    rows
  );
  console.log(`V2: wrote ${rows.length} candidate pair(s) to ${path}`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('V2 export failed unexpectedly:', err);
    process.exitCode = 1;
  });
}

module.exports = { buildCandidatePairRows, haversineMeters };
