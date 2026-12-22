/**
 * Soil-saturation & recent-rainfall service -- NASA POWER
 * (https://power.larc.nasa.gov), a free, keyless REST JSON API. Verified
 * live this session with a real request:
 *   GET https://power.larc.nasa.gov/api/temporal/daily/point
 *     ?parameters=GWETROOT,GWETTOP,PRECTOTCORR&community=AG
 *     &longitude=80.27&latitude=13.08&start=20261125&end=20261205&format=JSON
 * which returned real daily values plus a documented -999 fill value for
 * the most recent 2-3 days (NASA POWER's own near-real-time processing
 * lag) -- so this service always ends its window 3 days before "now" and
 * still filters any stray fill value defensively.
 *
 * GWETROOT/GWETTOP ("Root Zone Soil Wetness" / "Surface Soil Wetness") are
 * already a 0-1 wetness fraction straight from NASA's own units field
 * ("units":"1") -- this is the live, satellite/land-surface-model
 * equivalent of the USDA SCS Curve Number method's "Antecedent Moisture
 * Condition" (AMC): how saturated the ground already is before more rain
 * falls, which directly governs how much more water it can absorb.
 *
 * No global live API for soil TYPE/hydrologic-soil-group exists right now
 * -- ISRIC SoilGrids' REST API is paused indefinitely (confirmed from
 * isric.org's own notice as of this research). This service does not
 * attempt to substitute a fabricated texture dataset; GWETROOT above is
 * used as the operative saturation signal instead, and that substitution
 * is surfaced in floodRetentionIndex.js's basis text, not hidden.
 *
 * Never throws: resolves to `{ available: false, reason }` on any failure.
 */

const axios = require('axios');

const POWER_DAILY_URL = 'https://power.larc.nasa.gov/api/temporal/daily/point';
const REQUEST_TIMEOUT_MS = 10000;
const FILL_VALUE = -999;

// NASA POWER's own documented near-real-time processing lag for
// meteorological parameters is "2-3 days" (power.larc.nasa.gov FAQ) --
// ending the window this far back avoids requesting days that are
// guaranteed to still be fill-valued.
const NRT_LAG_DAYS = 3;
// Trailing window length for the rainfall/soil-moisture read -- long
// enough to capture a monsoon rain event's build-up, short enough to stay
// "recent conditions" rather than seasonal climatology.
const WINDOW_DAYS = 16;

// Cumulative-rainfall normalization reference, in mm, over WINDOW_DAYS.
// IMD does publish an official daily rainfall-intensity classification,
// but its exact mm/day boundaries could not be confirmed from a reachable
// primary source this session (mausam.imd.gov.in's text pages don't state
// it; its PDF/image-embedded FAQ couldn't be read), so this is a plain,
// documented engineering round number representing "sustained heavy
// monsoon rainfall over two weeks" -- NOT presented as a cited IMD/WMO
// threshold.
const CUMULATIVE_RAINFALL_SATURATION_MM = 150;

function formatYyyymmdd(date) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

function latestValid(series) {
  if (!series) return null;
  const dates = Object.keys(series).sort();
  for (let i = dates.length - 1; i >= 0; i--) {
    const value = series[dates[i]];
    if (Number.isFinite(value) && value !== FILL_VALUE) return value;
  }
  return null;
}

function validValues(series) {
  if (!series) return [];
  return Object.values(series).filter((v) => Number.isFinite(v) && v !== FILL_VALUE);
}

async function getSoilMoistureAndRainfall(lat, lon, asOfDate) {
  const latitude = Number(lat);
  const longitude = Number(lon);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return { available: false, reason: 'invalid coordinates' };
  }

  // asOfDate lets a caller (e.g. a historical replay) anchor the trailing
  // window to a past date instead of today; every existing call site omits
  // it and keeps today's behavior unchanged.
  const end = asOfDate ? new Date(asOfDate) : new Date();
  end.setUTCDate(end.getUTCDate() - NRT_LAG_DAYS);
  const start = new Date(end);
  start.setUTCDate(start.getUTCDate() - WINDOW_DAYS);

  try {
    const response = await axios.get(POWER_DAILY_URL, {
      params: {
        parameters: 'GWETROOT,GWETTOP,PRECTOTCORR',
        community: 'AG',
        longitude,
        latitude,
        start: formatYyyymmdd(start),
        end: formatYyyymmdd(end),
        format: 'JSON',
      },
      timeout: REQUEST_TIMEOUT_MS,
    });

    const params = response.data?.properties?.parameter;
    if (!params) throw new Error('NASA POWER returned no parameter data');

    const rootWetness = latestValid(params.GWETROOT);
    const surfaceWetness = latestValid(params.GWETTOP);
    const rainfallSeries = validValues(params.PRECTOTCORR);
    const cumulativeRainfallMm = rainfallSeries.reduce((sum, v) => sum + v, 0);

    if (rootWetness === null && surfaceWetness === null && rainfallSeries.length === 0) {
      return { available: false, reason: 'NASA POWER had no valid (non-fill-value) data for this window/location' };
    }

    return {
      available: true,
      rootWetness,
      surfaceWetness,
      cumulativeRainfallMm,
      rainfallDaysSampled: rainfallSeries.length,
      windowStart: formatYyyymmdd(start),
      windowEnd: formatYyyymmdd(end),
      source: 'NASA POWER (power.larc.nasa.gov), community=AG',
    };
  } catch (err) {
    return { available: false, reason: err.message };
  }
}

module.exports = {
  getSoilMoistureAndRainfall,
  CUMULATIVE_RAINFALL_SATURATION_MM,
  NRT_LAG_DAYS,
  WINDOW_DAYS,
};
