/**
 * Paper Supplementary E10 -- live replay of the Flood Retention Index against
 * real, pre-registered historical localities (see E9_outcomes.csv, committed
 * before this script was ever run).
 *
 * For each locality this calls the same, unmodified services
 * computeFloodRetentionIndex.js calls -- getLocalSlope (elevationService),
 * getSoilMoistureAndRainfall (soilMoistureService), getDrainageProximity
 * (drainageProximityService) -- and then applies the exact same
 * RETENTION_FACTOR_WEIGHTS and getRetentionTier from floodRetentionConfig.js.
 * No scoring constant, weight, threshold or formula is redefined here; they
 * are imported from the real config module.
 *
 * Deviation from the literal task brief, stated honestly: the brief asked
 * for an optional asOfDate parameter on "the two services that use dates".
 * Of the three services this script calls, only soilMoistureService.js
 * actually uses a date (its trailing rainfall/soil-wetness window anchors to
 * "now" by default) -- elevationService.js (static SRTM terrain) and
 * drainageProximityService.js (OpenStreetMap-mapped features) have no date
 * logic at all, so only soilMoistureService.getSoilMoistureAndRainfall
 * gained the optional asOfDate parameter (every existing call site, which
 * omits it, is unaffected). That is the one service for which "as of the
 * event date" is a meaningful, honest thing to ask for.
 *
 * historicalPattern (this app's own incident-history factor) is omitted
 * entirely for every locality, exactly like computeFloodRetentionIndex does
 * when no supabase client is passed: "Local history is unavailable offline:
 * leave it out and let the weights rescale" -- there is no real incident
 * history for these historical events in this app's database, so inventing
 * one would be dishonest; the weights over the remaining factors renormalize
 * the same way the real scoring function already does.
 *
 * Never throws: any single locality's feed failures are recorded in
 * feeds_missing and do not stop the run, same discipline as every service
 * module here already follows.
 *
 * Usage: node supplementary/replay_live.js
 */

const fs = require('fs');
const path = require('path');

const { getLocalSlope } = require('../backend/services/disaster/floodEnvironment/elevationService');
const { getSoilMoistureAndRainfall, CUMULATIVE_RAINFALL_SATURATION_MM } = require('../backend/services/disaster/floodEnvironment/soilMoistureService');
const { getDrainageProximity } = require('../backend/services/disaster/floodEnvironment/drainageProximityService');
const { RETENTION_FACTOR_WEIGHTS, getRetentionTier } = require('../backend/services/disaster/floodEnvironment/floodRetentionConfig');

const OUTCOMES_CSV = path.join(__dirname, 'results', 'E9_outcomes.csv');
const OUTPUT_CSV = path.join(__dirname, 'results', 'E10_replay_live.csv');

// As-of dates are fixed in STEP 1/2 of the task and in PREREGISTRATION_NOTES.md,
// not chosen after looking at any result.
const AS_OF_DATE_BY_EVENT = {
  'Event A: Cyclone Michaung (Chennai, 3-8 Dec 2023)': '2023-12-07',
  'Event B: Kerala floods (Aug 2018)': '2018-08-23',
  'Event C: Hyderabad urban floods (Oct 2020)': '2020-10-20',
};

// Delay between localities so the free, keyless, rate-limited public APIs
// this relies on (Open-Elevation, NASA POWER, Overpass) are not hammered --
// same "be a polite keyless client" discipline the services' own doc
// comments describe.
const DELAY_BETWEEN_LOCALITIES_MS = 1200;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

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
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i += 1;
        continue;
      }
      field += c;
      i += 1;
      continue;
    }
    if (c === '"') {
      inQuotes = true;
      i += 1;
      continue;
    }
    if (c === ',') {
      row.push(field);
      field = '';
      i += 1;
      continue;
    }
    if (c === '\r') {
      i += 1;
      continue;
    }
    if (c === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      i += 1;
      continue;
    }
    field += c;
    i += 1;
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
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

function toCsvRow(values) {
  return values.map(csvEscape).join(',');
}

async function replayOneLocality(locality, asOfDate) {
  const lat = Number(locality.lat);
  const lon = Number(locality.lon);

  const [slope, soil, drainage] = await Promise.all([
    getLocalSlope(lat, lon),
    getSoilMoistureAndRainfall(lat, lon, asOfDate),
    getDrainageProximity(lat, lon),
  ]);

  // Mirrors floodRetentionIndex.js's factor construction exactly (same
  // field names, same clamping, same inversion conventions) -- the only
  // difference is historicalPattern is never attempted (no supabase here).
  const factors = {};

  if (slope.available) {
    factors.slope = { value: slope.slopeFactor };
  }
  if (soil.available && soil.rootWetness !== null) {
    factors.soilSaturation = { value: Math.max(0, Math.min(1, soil.rootWetness)) };
  }
  if (soil.available) {
    const rainfallFactor = Math.max(0, Math.min(1, soil.cumulativeRainfallMm / CUMULATIVE_RAINFALL_SATURATION_MM));
    factors.rainfallLoading = { value: rainfallFactor };
  }
  if (drainage.available) {
    factors.drainageDistance = { value: drainage.drainageFactor };
  }

  const availableKeys = Object.keys(factors);
  const feedsMissing = [];
  if (!slope.available) feedsMissing.push(`slope: ${slope.reason}`);
  if (!soil.available) feedsMissing.push(`soil: ${soil.reason}`);
  else if (soil.rootWetness === null) feedsMissing.push('soil.rootWetness: null (soilSaturation factor excluded)');
  if (!drainage.available) feedsMissing.push(`drainage: ${drainage.reason}`);

  let index = null;
  let tier = null;
  if (availableKeys.length > 0) {
    let weightSum = 0;
    let scoreSum = 0;
    for (const key of availableKeys) {
      const w = RETENTION_FACTOR_WEIGHTS[key] || 0;
      weightSum += w;
      scoreSum += w * factors[key].value;
    }
    index = weightSum > 0 ? Math.max(0, Math.min(1, scoreSum / weightSum)) : 0;
    tier = getRetentionTier(index);
  }

  return {
    slopeDeg: slope.available ? slope.slopeDeg : null,
    slopeFactor: slope.available ? slope.slopeFactor : null,
    rootWetness: soil.available ? soil.rootWetness : null,
    rainMm16d: soil.available ? soil.cumulativeRainfallMm : null,
    drainDistM: drainage.available ? drainage.nearestDistanceM : null,
    factorsUsed: availableKeys.join(';'),
    index,
    tier,
    feedsMissing: feedsMissing.join(' | '),
  };
}

async function main() {
  const outcomes = loadOutcomes();
  const header = ['event', 'locality', 'lat', 'lon', 'slope_deg', 'slope_factor', 'root_wetness', 'rain_mm_16d', 'drain_dist_m', 'factors_used', 'index', 'tier', 'feeds_missing', 'observed_outcome'];
  const lines = [toCsvRow(header)];

  console.log(`E10 live replay: ${outcomes.length} pre-registered localities from E9_outcomes.csv`);

  for (let i = 0; i < outcomes.length; i++) {
    const locality = outcomes[i];
    const asOfDate = AS_OF_DATE_BY_EVENT[locality.event];
    if (!asOfDate) {
      console.error(`No as-of date configured for event "${locality.event}" -- skipping ${locality.locality}`);
      continue;
    }

    process.stdout.write(`[${i + 1}/${outcomes.length}] ${locality.locality} (${locality.event.slice(0, 20)}...) as of ${asOfDate} ... `);
    let result;
    try {
      result = await replayOneLocality(locality, asOfDate);
    } catch (err) {
      result = {
        slopeDeg: null, slopeFactor: null, rootWetness: null, rainMm16d: null, drainDistM: null,
        factorsUsed: '', index: null, tier: null, feedsMissing: `unhandled error: ${err.message}`,
      };
    }
    console.log(result.tier ? `tier=${result.tier} index=${result.index !== null ? result.index.toFixed(3) : 'n/a'}` : `UNAVAILABLE (${result.feedsMissing})`);

    lines.push(toCsvRow([
      locality.event,
      locality.locality,
      locality.lat,
      locality.lon,
      result.slopeDeg,
      result.slopeFactor,
      result.rootWetness,
      result.rainMm16d,
      result.drainDistM,
      result.factorsUsed,
      result.index,
      result.tier,
      result.feedsMissing,
      locality.outcome_class,
    ]));

    if (i < outcomes.length - 1) await sleep(DELAY_BETWEEN_LOCALITIES_MS);
  }

  fs.writeFileSync(OUTPUT_CSV, lines.join('\n') + '\n');
  console.log(`\nWrote ${OUTPUT_CSV}`);
}

main().catch((err) => {
  console.error('E10 replay failed unexpectedly:', err);
  process.exitCode = 1;
});
