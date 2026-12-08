/**
 * V1 -- Retention-index validation export.
 *
 * Reads every row ever logged to `retention_validation_log` (one row per
 * resolved incident that had a predicted flood-retention tier --
 * see routes/disaster/incidents.js's resolve handler, which inserts a row,
 * and services/disaster/floodEnvironment/floodRetentionConfig.js, which
 * owns the documented EXPECTED_DRAIN_HOURS band each tier is checked
 * against) and exports:
 *
 *   1. retention_validation_v1_<date>.csv -- one row per logged incident:
 *      predicted_tier, the tier's documented expected band (min/max hours),
 *      the observed drain hours, and whether it fell inside the band.
 *   2. retention_validation_v1_accuracy_<date>.csv -- one row per tier:
 *      how many logged incidents fell inside vs. outside that tier's
 *      documented band, and the resulting accuracy percentage.
 *
 * Reads existing data only -- never writes to the database, and does not
 * touch EXPECTED_DRAIN_HOURS or any other constant.
 *
 * Usage: node backend/scripts/validation/v1_retention_validation.js
 */

const { getSupabaseClient, writeCsvFile, todayStamp } = require('./_lib');
const { EXPECTED_DRAIN_HOURS } = require('../../services/disaster/floodEnvironment/floodRetentionConfig');

/**
 * Pure row-builder -- exported so its logic is unit-testable without a live
 * database (see backend/__tests__/unit/validationScripts.test.js).
 * @param {Array<object>} logRows - raw retention_validation_log rows
 */
function buildValidationRows(logRows) {
  return (logRows || []).map((row) => {
    const band = EXPECTED_DRAIN_HOURS[row.predicted_tier] || {};
    return {
      incident_id: row.incident_id,
      predicted_tier: row.predicted_tier,
      predicted_index: row.predicted_index,
      expected_band_min_hours: band.min ?? '',
      expected_band_max_hours: Number.isFinite(band.max) ? band.max : (band.max === Infinity ? 'inf' : ''),
      observed_drain_hours: row.actual_drain_hours,
      within_expected_band: row.within_expected_band,
      logged_at: row.logged_at,
    };
  });
}

/**
 * Pure per-tier accuracy aggregator -- exported for the same reason.
 */
function buildAccuracySummary(logRows) {
  const tiers = Object.keys(EXPECTED_DRAIN_HOURS);
  return tiers.map((tier) => {
    const rowsForTier = (logRows || []).filter((r) => r.predicted_tier === tier);
    const n = rowsForTier.length;
    const nWithin = rowsForTier.filter((r) => r.within_expected_band === true).length;
    const band = EXPECTED_DRAIN_HOURS[tier] || {};
    return {
      predicted_tier: tier,
      expected_band_min_hours: band.min ?? '',
      expected_band_max_hours: Number.isFinite(band.max) ? band.max : (band.max === Infinity ? 'inf' : ''),
      n_logged_incidents: n,
      n_within_expected_band: nWithin,
      accuracy_pct: n > 0 ? Number(((nWithin / n) * 100).toFixed(1)) : '',
    };
  });
}

async function main() {
  const supabase = getSupabaseClient();
  let logRows = [];
  if (supabase) {
    const { data, error } = await supabase.from('retention_validation_log').select('*').order('logged_at', { ascending: false });
    if (error) {
      console.error('⚠️  Failed to read retention_validation_log (continuing with 0 rows):', error.message);
    } else {
      logRows = data || [];
    }
  }

  const detailRows = buildValidationRows(logRows);
  const summaryRows = buildAccuracySummary(logRows);
  const date = todayStamp();

  const detailPath = writeCsvFile(
    `retention_validation_v1_${date}.csv`,
    ['incident_id', 'predicted_tier', 'predicted_index', 'expected_band_min_hours', 'expected_band_max_hours', 'observed_drain_hours', 'within_expected_band', 'logged_at'],
    detailRows
  );
  const summaryPath = writeCsvFile(
    `retention_validation_v1_accuracy_${date}.csv`,
    ['predicted_tier', 'expected_band_min_hours', 'expected_band_max_hours', 'n_logged_incidents', 'n_within_expected_band', 'accuracy_pct'],
    summaryRows
  );

  console.log(`V1: wrote ${detailRows.length} row(s) to ${detailPath}`);
  console.log(`V1: wrote per-tier accuracy summary to ${summaryPath}`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('V1 export failed unexpectedly:', err);
    process.exitCode = 1;
  });
}

module.exports = { buildValidationRows, buildAccuracySummary };
