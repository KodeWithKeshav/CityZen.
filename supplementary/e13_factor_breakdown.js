/**
 * Paper Supplementary E13 -- per-locality factor breakdown of the Flood
 * Retention Index for the 31 pre-registered historical localities in
 * E9_outcomes.csv (same dataset E10_replay_live.csv already replayed).
 *
 * This does NOT redefine any scoring constant, weight, threshold or
 * formula -- it calls the same unmodified services computeFloodRetentionIndex
 * calls (getLocalSlope, getSoilMoistureAndRainfall, getDrainageProximity)
 * and imports RETENTION_FACTOR_WEIGHTS/getRetentionTier from the real
 * config module, exactly like supplementary/replay_live.js. It only adds
 * bookkeeping around those real calls: per-factor raw inputs, which bound
 * (if any) a factor value was clamped at, and the rescaled weight each
 * factor actually contributed for that locality.
 *
 * historicalPattern is omitted for every locality for the same reason
 * replay_live.js omits it: no supabase client, no real incident history
 * exists in this app's database for these historical events, and
 * inventing one would be dishonest. It is still reported as one of the
 * five factors below -- always "available: no" -- rather than left out of
 * the table, since the task asked for all five factors per locality.
 *
 * Grid-cell bookkeeping for the rainfall/wetness call: NASA POWER's JSON
 * response is read directly here (by temporarily wrapping the shared
 * axios module's .get, not by editing soilMoistureService.js) purely to
 * expose its `geometry.coordinates` field, which soilMoistureService.js
 * does not itself return. A live check this session (see the report) found
 * that field simply echoes the queried longitude/latitude rounded to 3
 * decimal places plus a POWER-internal site elevation -- it is NOT a
 * distinct grid-box center, and the response contains no grid-size field
 * anywhere. That is reported as a real finding, not papered over: this
 * script does not invent a grid size the API does not state.
 *
 * DEM resolution comes straight from elevationService's own returned
 * resolutionM (250m via Open-Elevation's srtm-250m dataset, since
 * OPENTOPOGRAPHY_API_KEY is not set in this environment -- confirmed
 * before this script was written).
 *
 * Drainage-feed status per locality is one of: ok (Overpass responded and
 * found at least one feature within 300m), empty (Overpass responded but
 * found nothing), failed (Overpass did not respond -- confirmed, before
 * this script was run, that both overpass-api.de and the kumi.systems
 * mirror are currently unreachable from this environment, same as when
 * replay_live.js produced E10_replay_live.csv).
 *
 * Never throws: any single locality's feed failures are recorded, not
 * fatal, same discipline as replay_live.js.
 *
 * Usage: node supplementary/e13_factor_breakdown.js
 */

const fs = require('fs');
const path = require('path');
const axios = require('axios');

const { getLocalSlope } = require('../backend/services/disaster/floodEnvironment/elevationService');
const { getSoilMoistureAndRainfall, CUMULATIVE_RAINFALL_SATURATION_MM } = require('../backend/services/disaster/floodEnvironment/soilMoistureService');
const { getDrainageProximity, DRAINAGE_FACTOR_SATURATION_M } = require('../backend/services/disaster/floodEnvironment/drainageProximityService');
const { STEEP_SLOPE_SATURATION_DEG } = require('../backend/services/disaster/floodEnvironment/elevationService');
const { RETENTION_FACTOR_WEIGHTS, getRetentionTier } = require('../backend/services/disaster/floodEnvironment/floodRetentionConfig');

const OUTCOMES_CSV = path.join(__dirname, 'results', 'E9_outcomes.csv');
const OUTPUT_CSV = path.join(__dirname, 'results', 'E13_factor_breakdown.csv');
const OUTPUT_JSON = path.join(__dirname, 'results', 'E13_factor_breakdown_meta.json');

// Same fixed, pre-registered as-of dates replay_live.js uses (from
// PREREGISTRATION_NOTES.md / S4_replay_preregistration_notes.md), not
// chosen after looking at any result.
const AS_OF_DATE_BY_EVENT = {
  'Event A: Cyclone Michaung (Chennai, 3-8 Dec 2023)': '2023-12-07',
  'Event B: Kerala floods (Aug 2018)': '2018-08-23',
  'Event C: Hyderabad urban floods (Oct 2020)': '2020-10-20',
};

const DELAY_BETWEEN_LOCALITIES_MS = 1200;

function sleep(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }

/** Minimal RFC4180 CSV parser (quoted fields, "" escape, commas in quotes). No external deps. */
function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQuotes = false; i += 1; continue;
      }
      field += c; i += 1; continue;
    }
    if (c === '"') { inQuotes = true; i += 1; continue; }
    if (c === ',') { row.push(field); field = ''; i += 1; continue; }
    if (c === '\r') { i += 1; continue; }
    if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; i += 1; continue; }
    field += c; i += 1;
  }
  if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.length > 1 || (r.length === 1 && r[0] !== ''));
}

function loadOutcomes() {
  const text = fs.readFileSync(OUTCOMES_CSV, 'utf8');
  const rows = parseCsv(text);
  const header = rows[0];
  return rows.slice(1).map((r) => {
    const obj = {};
    header.forEach((h, idx) => { obj[h] = r[idx] !== undefined ? r[idx] : ''; });
    return obj;
  });
}

function csvEscape(value) {
  const s = value === null || value === undefined ? '' : String(value);
  if (/[",\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}
function toCsvRow(values) { return values.map(csvEscape).join(','); }

// --- Capture the real NASA POWER response's geometry field, without
// editing soilMoistureService.js, by wrapping the shared axios module's
// .get for the duration of this script. soilMoistureService.js does
// `require('axios')` too, which Node resolves to this exact same cached
// module object, so this wrap intercepts the real call it makes.
let lastPowerCapture = null;
const originalAxiosGet = axios.get.bind(axios);
axios.get = async function wrappedGet(url, config) {
  const response = await originalAxiosGet(url, config);
  if (typeof url === 'string' && url.includes('power.larc.nasa.gov')) {
    lastPowerCapture = {
      geometry: response.data && response.data.geometry ? response.data.geometry : null,
      header: response.data && response.data.header ? response.data.header : null,
    };
  }
  return response;
};

function clampInfo(raw, lower, upper) {
  // Returns { clamped, boundHit } describing whether Math.max(lower,
  // Math.min(upper, raw)) actually changed raw.
  if (!Number.isFinite(raw)) return { clamped: null, boundHit: 'n/a (raw not numeric)' };
  if (raw < lower) return { clamped: lower, boundHit: `low (raw ${raw} < ${lower})` };
  if (raw > upper) return { clamped: upper, boundHit: `high (raw ${raw} > ${upper})` };
  return { clamped: raw, boundHit: 'none' };
}

async function buildFactors(lat, lon, asOfDate) {
  lastPowerCapture = null;
  const [slope, soil, drainage] = await Promise.all([
    getLocalSlope(lat, lon),
    getSoilMoistureAndRainfall(lat, lon, asOfDate),
    getDrainageProximity(lat, lon),
  ]);
  const powerCapture = lastPowerCapture;

  const factors = {};

  // slope: factor = clamp(1 - slopeDeg/STEEP_SLOPE_SATURATION_DEG, 0, 1)
  if (slope.available) {
    const rawRatio = 1 - slope.slopeDeg / STEEP_SLOPE_SATURATION_DEG;
    const { boundHit } = clampInfo(rawRatio, 0, 1);
    factors.slope = {
      available: true,
      rawInput: slope.slopeDeg,
      value: slope.slopeFactor,
      clipped: boundHit,
      detail: { resolutionM: slope.resolutionM, source: slope.source, elevationM: slope.elevationM },
    };
  } else {
    factors.slope = { available: false, rawInput: null, value: null, clipped: 'n/a', reason: slope.reason };
  }

  // soilSaturation: factor = clamp(rootWetness, 0, 1)
  if (soil.available && soil.rootWetness !== null) {
    const { boundHit } = clampInfo(soil.rootWetness, 0, 1);
    factors.soilSaturation = {
      available: true,
      rawInput: soil.rootWetness,
      value: Math.max(0, Math.min(1, soil.rootWetness)),
      clipped: boundHit,
      detail: { source: soil.source, windowStart: soil.windowStart, windowEnd: soil.windowEnd },
    };
  } else {
    factors.soilSaturation = {
      available: false, rawInput: soil.available ? soil.rootWetness : null, value: null, clipped: 'n/a',
      reason: soil.available ? 'soil.rootWetness is null (no valid GWETROOT in window)' : soil.reason,
    };
  }

  // rainfallLoading: factor = clamp(cumulativeRainfallMm / SATURATION, 0, 1)
  if (soil.available) {
    const rawRatio = soil.cumulativeRainfallMm / CUMULATIVE_RAINFALL_SATURATION_MM;
    const { boundHit } = clampInfo(rawRatio, 0, 1);
    factors.rainfallLoading = {
      available: true,
      rawInput: soil.cumulativeRainfallMm,
      value: Math.max(0, Math.min(1, rawRatio)),
      clipped: boundHit,
      detail: { saturationReferenceMm: CUMULATIVE_RAINFALL_SATURATION_MM, daysSampled: soil.rainfallDaysSampled },
    };
  } else {
    factors.rainfallLoading = { available: false, rawInput: null, value: null, clipped: 'n/a', reason: soil.reason };
  }

  // drainageDistance: factor = clamp(nearestDistanceM / SATURATION, 0, 1),
  // or literally 1 (no clamp formula applied) when no feature is found at all.
  if (drainage.available) {
    if (drainage.nearestDistanceM === null) {
      factors.drainageDistance = {
        available: true,
        rawInput: null,
        value: 1,
        clipped: 'capped at 1 (no nearby mapped drainage feature found -- not produced by the clamp formula, a default)',
        detail: { note: drainage.note, featureCount: drainage.featureCount || 0 },
      };
    } else {
      const rawRatio = drainage.nearestDistanceM / DRAINAGE_FACTOR_SATURATION_M;
      const { boundHit } = clampInfo(rawRatio, 0, 1);
      factors.drainageDistance = {
        available: true,
        rawInput: drainage.nearestDistanceM,
        value: drainage.drainageFactor,
        clipped: boundHit,
        detail: { saturationReferenceM: DRAINAGE_FACTOR_SATURATION_M, featureCount: drainage.featureCount },
      };
    }
  } else {
    factors.drainageDistance = { available: false, rawInput: null, value: null, clipped: 'n/a', reason: drainage.reason };
  }

  // historicalPattern: never attempted here (no supabase client) -- same
  // discipline as replay_live.js and computeFloodRetentionIndex with no
  // supabase passed.
  factors.historicalPattern = {
    available: false, rawInput: null, value: null, clipped: 'n/a',
    reason: 'no supabase client in this replay; no real incident history exists in this app\'s database for these historical events',
  };

  const availableKeys = Object.keys(factors).filter((k) => factors[k].available);
  let weightSum = 0;
  for (const k of availableKeys) weightSum += (RETENTION_FACTOR_WEIGHTS[k] || 0);
  for (const k of Object.keys(factors)) {
    factors[k].weightUsed = factors[k].available && weightSum > 0 ? (RETENTION_FACTOR_WEIGHTS[k] || 0) / weightSum : 0;
  }

  let index = null;
  let tier = null;
  if (availableKeys.length > 0 && weightSum > 0) {
    let scoreSum = 0;
    for (const k of availableKeys) scoreSum += factors[k].weightUsed * factors[k].value;
    index = Math.max(0, Math.min(1, scoreSum));
    tier = getRetentionTier(index);
  }

  // Drainage-feed status, independent of whether the factor ended up
  // available (it always is, available:true even for "empty" -- status
  // distinguishes ok/empty from a real network/server failure).
  let drainageFeedStatus;
  if (!drainage.available) drainageFeedStatus = `failed (${drainage.reason})`;
  else if (drainage.nearestDistanceM === null) drainageFeedStatus = 'empty';
  else drainageFeedStatus = 'ok';

  return {
    factors,
    index,
    tier,
    weightSum,
    availableKeys,
    demResolutionM: slope.available ? slope.resolutionM : null,
    slopeDeg: slope.available ? slope.slopeDeg : null,
    powerGeometry: powerCapture && powerCapture.geometry ? powerCapture.geometry.coordinates : null,
    powerSources: powerCapture && powerCapture.header ? powerCapture.header.sources : null,
    drainageFeedStatus,
    feedsMissing: [
      !slope.available ? `slope: ${slope.reason}` : null,
      !soil.available ? `soil: ${soil.reason}` : null,
      soil.available && soil.rootWetness === null ? 'soil.rootWetness: null' : null,
      !drainage.available ? `drainage: ${drainage.reason}` : null,
    ].filter(Boolean).join(' | '),
  };
}

async function main() {
  const outcomes = loadOutcomes();
  const factorKeys = ['slope', 'soilSaturation', 'rainfallLoading', 'drainageDistance', 'historicalPattern'];

  const header = ['event', 'locality', 'lat', 'lon', 'observed_class', 'hours_if_stated'];
  for (const k of factorKeys) {
    header.push(`${k}_available`, `${k}_raw_input`, `${k}_value`, `${k}_clipped`, `${k}_weight_used`);
  }
  header.push(
    'final_index', 'final_tier',
    'power_grid_lon', 'power_grid_lat', 'power_grid_elev_m', 'power_grid_size', 'power_sources',
    'dem_resolution_m', 'slope_deg', 'drainage_feed_status', 'feeds_missing'
  );
  const lines = [toCsvRow(header)];
  const perLocalityMeta = [];

  console.log(`E13 factor breakdown: ${outcomes.length} pre-registered localities from E9_outcomes.csv`);

  for (let i = 0; i < outcomes.length; i++) {
    const locality = outcomes[i];
    const asOfDate = AS_OF_DATE_BY_EVENT[locality.event];
    if (!asOfDate) {
      console.error(`No as-of date configured for event "${locality.event}" -- skipping ${locality.locality}`);
      continue;
    }
    const lat = Number(locality.lat);
    const lon = Number(locality.lon);

    process.stdout.write(`[${i + 1}/${outcomes.length}] ${locality.locality} ... `);
    let result;
    try {
      result = await buildFactors(lat, lon, asOfDate);
    } catch (err) {
      console.log(`UNHANDLED ERROR: ${err.message}`);
      result = {
        factors: Object.fromEntries(factorKeys.map((k) => [k, { available: false, rawInput: null, value: null, clipped: 'n/a', weightUsed: 0, reason: `unhandled error: ${err.message}` }])),
        index: null, tier: null, weightSum: 0, availableKeys: [],
        demResolutionM: null, slopeDeg: null, powerGeometry: null, powerSources: null,
        drainageFeedStatus: `failed (unhandled error: ${err.message})`,
        feedsMissing: `unhandled error: ${err.message}`,
      };
    }
    console.log(result.index !== null ? `index=${result.index.toFixed(3)} tier=${result.tier}` : `UNAVAILABLE (${result.feedsMissing})`);

    const row = [locality.event, locality.locality, locality.lat, locality.lon, locality.outcome_class, locality.hours_if_stated];
    for (const k of factorKeys) {
      const f = result.factors[k];
      row.push(f.available ? 'yes' : 'no', f.rawInput, f.value, f.clipped, f.weightUsed);
    }
    row.push(
      result.index, result.tier,
      result.powerGeometry ? result.powerGeometry[0] : null,
      result.powerGeometry ? result.powerGeometry[1] : null,
      result.powerGeometry ? result.powerGeometry[2] : null,
      'not returned by API (geometry.coordinates echoes the query point, not a distinct grid-box center or size)',
      result.powerSources ? result.powerSources.join(';') : null,
      result.demResolutionM, result.slopeDeg, result.drainageFeedStatus, result.feedsMissing
    );
    lines.push(toCsvRow(row));

    perLocalityMeta.push({
      event: locality.event, locality: locality.locality,
      rootWetness: result.factors.soilSaturation.rawInput,
      cumulativeRainfallMm: result.factors.rainfallLoading.rawInput,
      slopeDeg: result.slopeDeg,
      drainageFeedStatus: result.drainageFeedStatus,
      drainageAvailable: result.factors.drainageDistance.available,
    });

    if (i < outcomes.length - 1) await sleep(DELAY_BETWEEN_LOCALITIES_MS);
  }

  fs.writeFileSync(OUTPUT_CSV, lines.join('\n') + '\n');
  fs.writeFileSync(OUTPUT_JSON, JSON.stringify(perLocalityMeta, null, 2) + '\n');
  console.log(`\nWrote ${OUTPUT_CSV}`);
  console.log(`Wrote ${OUTPUT_JSON}`);
}

main().catch((err) => {
  console.error('E13 factor breakdown failed unexpectedly:', err);
  process.exitCode = 1;
});
