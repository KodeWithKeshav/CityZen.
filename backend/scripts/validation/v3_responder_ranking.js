/**
 * V3 -- Blind responder-ranking export.
 *
 * Samples 30 incidents and writes TWO files:
 *
 *   1. responder_ranking_v3_blind_<date>.csv -- the sheet actually handed to
 *      human responders: a stable, randomized reference number
 *      (ref_01..ref_30, NOT the database order) plus only the information
 *      a human assessor would have in the field (hazard type, location,
 *      description, photo, time reported). The platform's own priority
 *      score/tier is deliberately NOT included on this sheet, plus one
 *      empty `responder_rank` column for a human to fill in (1 = most
 *      urgent). Hand this sheet to each responder as a separate copy.
 *
 *   2. responder_ranking_v3_confidential_key_<date>.csv -- the SAME
 *      ref_01..ref_30 numbers mapped back to incident_id and the platform's
 *      own priority_score/priority_tier, kept separate so the blind sheet
 *      stays blind. Only join this back in after rankings are collected,
 *      to compute agreement (e.g. Spearman's rho) between the responders'
 *      ranks and the platform score -- see this folder's README.
 *
 * Reads existing data only; never writes to the database.
 *
 * Usage: node backend/scripts/validation/v3_responder_ranking.js [sampleSize]
 */

const { getSupabaseClient, writeCsvFile, seededShuffle, todayStamp } = require('./_lib');

const DEFAULT_SAMPLE_SIZE = 30;

/**
 * Pure builder -- exported for unit testing without a live database.
 * @param {Array<object>} incidents - rows with id, hazard_type_code, centroid_latitude,
 *   centroid_longitude, priority_score, priority_tier, created_at, description, image_url
 * @param {number} sampleSize
 * @param {number} [seed] - shuffle seed, fixed by default for reproducibility
 */
function buildRankingSheets(incidents, sampleSize = DEFAULT_SAMPLE_SIZE, seed = 42) {
  const shuffled = seededShuffle(incidents || [], seed).slice(0, sampleSize);
  const blindRows = [];
  const keyRows = [];

  shuffled.forEach((inc, idx) => {
    const ref = `ref_${String(idx + 1).padStart(2, '0')}`;
    blindRows.push({
      reference: ref,
      hazard_type_code: inc.hazard_type_code,
      latitude: inc.centroid_latitude,
      longitude: inc.centroid_longitude,
      description: inc.description || '',
      photo_url: inc.image_url || '',
      reported_at: inc.created_at || inc.first_observed_at || '',
      responder_name: '',
      responder_rank: '',
    });
    keyRows.push({
      reference: ref,
      incident_id: inc.id,
      platform_priority_score: inc.priority_score ?? '',
      platform_priority_tier: inc.priority_tier ?? '',
    });
  });

  return { blindRows, keyRows };
}

async function main() {
  const sampleSize = Number(process.argv[2]) || DEFAULT_SAMPLE_SIZE;
  const supabase = getSupabaseClient();
  let incidents = [];

  if (supabase) {
    const { data, error } = await supabase
      .from('incidents')
      .select('id, hazard_type_code, centroid_latitude, centroid_longitude, priority_score, priority_tier, created_at, first_observed_at')
      .neq('status', 'resolved')
      .limit(500);
    if (error) {
      console.error('⚠️  Failed to read incidents (continuing with 0 rows):', error.message);
    } else {
      incidents = data || [];
      // Pull each sampled incident's latest observation description/photo
      // separately -- incidents itself has no description column.
      if (incidents.length > 0) {
        const ids = incidents.map((i) => i.id);
        const { data: obs } = await supabase
          .from('observations')
          .select('incident_id, description, image_urls, created_at')
          .in('incident_id', ids)
          .order('created_at', { ascending: false });
        const latestByIncident = new Map();
        for (const row of obs || []) {
          if (!latestByIncident.has(row.incident_id)) latestByIncident.set(row.incident_id, row);
        }
        incidents = incidents.map((inc) => {
          const latest = latestByIncident.get(inc.id);
          return { ...inc, description: latest?.description, image_url: Array.isArray(latest?.image_urls) ? latest.image_urls[0] : null };
        });
      }
    }
  }

  const { blindRows, keyRows } = buildRankingSheets(incidents, sampleSize);
  const date = todayStamp();

  const blindPath = writeCsvFile(
    `responder_ranking_v3_blind_${date}.csv`,
    ['reference', 'hazard_type_code', 'latitude', 'longitude', 'description', 'photo_url', 'reported_at', 'responder_name', 'responder_rank'],
    blindRows
  );
  const keyPath = writeCsvFile(
    `responder_ranking_v3_confidential_key_${date}.csv`,
    ['reference', 'incident_id', 'platform_priority_score', 'platform_priority_tier'],
    keyRows
  );

  console.log(`V3: wrote ${blindRows.length} blind ranking row(s) to ${blindPath}`);
  console.log(`V3: wrote confidential score key to ${keyPath} -- do NOT hand this to responders before collecting their rankings.`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('V3 export failed unexpectedly:', err);
    process.exitCode = 1;
  });
}

module.exports = { buildRankingSheets };
