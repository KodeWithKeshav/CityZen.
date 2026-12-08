/**
 * Incident consolidation -- generalizes the civic app's
 * services/duplicateComplaintService.js from "is this a duplicate
 * complaint" to "is this new observation evidence of an already-tracked
 * incident". Preserves the proposal's explicit observation/incident
 * distinction (section 4, "Important distinction: the system should
 * preserve the difference between an individual observation and the
 * consolidated incident"): a match links the new observation to the
 * existing incident row via observations.incident_id and appends an
 * incident_evidence_log row -- it never discards the new observation or
 * inflates an incident count by merely re-counting reports.
 *
 * Reuses perceptualHash.js unchanged (domain-agnostic). Replaces the civic
 * matcher's Kalman severity-consistency signal
 * (services/dynamicPriority/trendFilter.js, disconnected in this redesign)
 * with a lightweight token-overlap text-similarity score (textSimilarity.js)
 * -- no ML model, no forecasting, just "do these two descriptions plausibly
 * describe the same physical incident".
 */

const { hammingDistance, HASH_BIT_COUNT } = require('../perceptualHash');
const { textSimilarity } = require('./textSimilarity');

const EARTH_RADIUS_M = 6371000;
const METERS_PER_DEGREE_LAT = 111320;

// Disaster incidents (a flooded stretch of road, a collapsed building's
// debris field) are physically larger than a single pothole, so the
// default radius is widened well beyond the civic app's 40m ceiling.
// Per-hazard-type overrides let a tightly-localized hazard (a single fallen
// pole) use a tighter radius than a diffuse one (a flooded road segment).
// Engineering defaults, not fitted.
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

// Same weighting convention as the civic matcher's scoreCandidate: position
// is the most direct signal, visual similarity the next most direct
// real-world check, text similarity the weakest (a proxy, not a measured
// reading).
const MATCH_WEIGHT_DISTANCE = 0.45;
const MATCH_WEIGHT_HASH = 0.30;
const MATCH_WEIGHT_TEXT = 0.25;

// Below this combined score, treat even the best in-radius candidate as not
// a real match and create a new incident instead -- same "no-extra-evidence
// breakeven point" convention as the civic matcher.
const MATCH_SCORE_THRESHOLD = 0.5;

// Observations older than this are no longer considered for consolidation
// into -- a disaster incident's situation can change completely in days;
// an old incident shouldn't silently reopen under an unrelated new report.
const CONSOLIDATION_WINDOW_HOURS = 24 * 7;

function haversineMeters(lat1, lon1, lat2, lon2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.min(
    1,
    Math.max(0, Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2)
  );
  return EARTH_RADIUS_M * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function getConsolidationRadius(hazardTypeCode) {
  return HAZARD_TYPE_RADIUS_OVERRIDES_M[hazardTypeCode] || DEFAULT_CONSOLIDATION_RADIUS_M;
}

function scoreCandidate({ distance, radius, photoHash, candidateHash, newText, candidateText }) {
  const distanceScore = Math.max(0, Math.min(1, 1 - distance / radius));

  let hashScore = 0.5; // neutral: no hash evidence either way
  if (photoHash && candidateHash) {
    const d = hammingDistance(photoHash, candidateHash);
    hashScore = Number.isFinite(d) ? Math.max(0, Math.min(1, 1 - d / HASH_BIT_COUNT)) : 0.5;
  }

  const textScore = newText && candidateText ? textSimilarity(newText, candidateText) : 0.5;

  const matchScore = distanceScore * MATCH_WEIGHT_DISTANCE + hashScore * MATCH_WEIGHT_HASH + textScore * MATCH_WEIGHT_TEXT;
  return { matchScore, breakdown: { distanceScore, hashScore, textScore } };
}

/**
 * @param {object} params
 * @param {object} params.supabase
 * @param {string} params.hazardTypeCode
 * @param {number} params.latitude
 * @param {number} params.longitude
 * @param {string} [params.description]
 * @param {string} [params.photoHash] - the new observation's whole-photo
 *   perceptual hash (see services/perceptualHash.js).
 * @returns {Promise<object|null>} the matched incident row (with
 *   `_distanceMeters`, `_matchScore`, `_scoreBreakdown`), or null if none
 *   found/matched above threshold -- caller should create a new incident.
 */
async function findMatchingIncident({ supabase, hazardTypeCode, latitude, longitude, description, photoHash } = {}) {
  const lat = Number(latitude);
  const lon = Number(longitude);
  if (!supabase || !hazardTypeCode || !Number.isFinite(lat) || !Number.isFinite(lon)) return null;

  const radius = getConsolidationRadius(hazardTypeCode);
  const latDelta = radius / METERS_PER_DEGREE_LAT;
  const metersPerDegreeLon = METERS_PER_DEGREE_LAT * Math.cos((lat * Math.PI) / 180);
  const lonDelta = Math.abs(metersPerDegreeLon) < 1e-6 ? 180 : Math.min(180, radius / metersPerDegreeLon);
  const windowStart = new Date(Date.now() - CONSOLIDATION_WINDOW_HOURS * 60 * 60 * 1000).toISOString();

  const { data: candidates, error } = await supabase
    .from('incidents')
    .select('*')
    .eq('hazard_type_code', hazardTypeCode)
    .not('status', 'eq', 'resolved')
    .gte('last_observed_at', windowStart)
    .gte('centroid_latitude', lat - latDelta)
    .lte('centroid_latitude', lat + latDelta)
    .gte('centroid_longitude', lon - lonDelta)
    .lte('centroid_longitude', lon + lonDelta);

  if (error) {
    console.error('❌ Incident consolidation lookup failed (continuing as no-match -- a new incident will be created):', error.message);
    return null;
  }
  if (!candidates || candidates.length === 0) return null;

  const inRange = candidates
    .map((candidate) => ({
      candidate,
      distance: haversineMeters(lat, lon, Number(candidate.centroid_latitude), Number(candidate.centroid_longitude)),
    }))
    .filter((c) => c.distance <= radius);

  if (inRange.length === 0) return null;

  // Need each in-range candidate's most recent observation text + photo
  // hash for scoring -- batched queries, not one per candidate.
  const candidateIds = inRange.map((c) => c.candidate.id);

  const { data: latestObservations, error: obsError } = await supabase
    .from('observations')
    .select('incident_id, description, created_at')
    .in('incident_id', candidateIds)
    .order('created_at', { ascending: false });
  if (obsError) {
    console.error('⚠️ Could not load candidate observations for match scoring (scoring without text evidence):', obsError.message);
  }
  const latestTextByIncidentId = {};
  for (const row of latestObservations || []) {
    if (!(row.incident_id in latestTextByIncidentId)) latestTextByIncidentId[row.incident_id] = row.description || null;
  }

  const { data: latestEvidence, error: evidenceError } = await supabase
    .from('incident_evidence_log')
    .select('incident_id, crop_phash, measured_at')
    .in('incident_id', candidateIds)
    .order('measured_at', { ascending: false });
  if (evidenceError) {
    console.error('⚠️ Could not load candidate evidence hashes for match scoring (scoring without hash evidence):', evidenceError.message);
  }
  const latestHashByIncidentId = {};
  for (const row of latestEvidence || []) {
    if (!(row.incident_id in latestHashByIncidentId)) latestHashByIncidentId[row.incident_id] = row.crop_phash || null;
  }

  const scored = inRange.map(({ candidate, distance }) => {
    const { matchScore, breakdown } = scoreCandidate({
      distance,
      radius,
      photoHash,
      candidateHash: latestHashByIncidentId[candidate.id] || null,
      newText: description,
      candidateText: latestTextByIncidentId[candidate.id] || null,
    });
    return { candidate, distance, matchScore, breakdown };
  });

  const best = scored.reduce((a, b) => (b.matchScore > a.matchScore ? b : a));
  console.log(
    `🔎 Incident consolidation scoring for a new ${hazardTypeCode} observation: ` +
      scored.map((s) => `${s.candidate.id}=${s.matchScore.toFixed(2)}`).join(', ') +
      ` -> best=${best.candidate.id} (${best.matchScore.toFixed(2)}, threshold=${MATCH_SCORE_THRESHOLD})`
  );

  if (best.matchScore < MATCH_SCORE_THRESHOLD) return null;

  return {
    ...best.candidate,
    _distanceMeters: best.distance,
    _matchScore: best.matchScore,
    _scoreBreakdown: best.breakdown,
  };
}

module.exports = {
  findMatchingIncident,
  getConsolidationRadius,
  scoreCandidate,
  DEFAULT_CONSOLIDATION_RADIUS_M,
  MIN_CONSOLIDATION_RADIUS_M,
  MATCH_SCORE_THRESHOLD,
  HAZARD_TYPE_RADIUS_OVERRIDES_M,
  MATCH_WEIGHT_DISTANCE,
  MATCH_WEIGHT_HASH,
  MATCH_WEIGHT_TEXT,
  CONSOLIDATION_WINDOW_HOURS,
};
