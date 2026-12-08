/**
 * Feature #7: Compound Multi-Hazard & Utility-Environment Cascades
 *
 * Detects dangerous real-world interactions across different complaint types
 * and authoritative live environmental feeds (zero paid keys required):
 *
 *  1. Open-Meteo Extended Weather API (wind_gusts_10m, apparent_temperature,
 *     temperature_2m, relative_humidity_2m, precipitation) -- free, keyless.
 *  2. Copernicus GloFAS Global Flood Awareness System via Open-Meteo Flood API
 *     (`flood-api.open-meteo.com/v1/flood`) -- free, keyless live river
 *     discharge (m^3/s) vs seasonal mean for upstream fluvial surge detection.
 *  3. NASA POWER root/surface soil wetness (already fetched upstream).
 *  4. Active spatial co-occurrence across open `incidents` within 250m.
 *
 * Five explicit, plain-language cascade advisories (no opaque blended score):
 *  - electrocution_cascade (CRITICAL): downed power pole near standing flood/
 *    waterlogging or active wet ground -> lethal electrocution hazard.
 *  - wet_ground_windthrow (HIGH): fallen tree / pole / road debris with
 *    saturated root-zone soil + forecast wind gusts >= 50 km/h.
 *  - post_outage_heat_stress (HIGH): downed power pole / damaged facility
 *    during apparent temperature >= 38 C (NOAA Heat Index Danger).
 *  - stagnant_water_health (MODERATE): slow/prolonged flood retention + warm
 *    temperature >= 26 C -> vector-borne / sanitation follow-up advisory.
 *  - river_discharge_surge (HIGH/CRITICAL): Copernicus GloFAS river discharge
 *    >= 2x seasonal mean near flooded_road / waterlogged_area / bridge_damage.
 */

const axios = require('axios');
const { haversineMeters, createTtlCache } = require('./geoUtils');

const OPEN_METEO_FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';
const OPEN_METEO_GLOFAS_URL = 'https://flood-api.open-meteo.com/v1/flood';
const REQUEST_TIMEOUT_MS = 8000;

const ELECTROCUTION_PROXIMITY_M = 250;
const WINDTHROW_GUST_THRESHOLD_KMH = 50;
const WINDTHROW_WETNESS_THRESHOLD = 0.65;
const HEAT_STRESS_APPARENT_C = 38;
const STAGNANT_HEALTH_TEMP_C = 26;
const GLOFAS_SURGE_RATIO = 2.0;
const GLOFAS_MIN_DISCHARGE_M3S = 25;

const WATER_HAZARDS = new Set(['flooded_road', 'waterlogged_area']);
const WINDTHROW_HAZARDS = new Set(['fallen_tree', 'fallen_electric_pole', 'blocked_road_debris']);
const HEAT_OUTAGE_HAZARDS = new Set(['fallen_electric_pole', 'public_facility_damage', 'building_damage']);
const FLUVIAL_HAZARDS = new Set(['flooded_road', 'waterlogged_area', 'bridge_damage']);

const weatherExtCache = createTtlCache(15 * 60 * 1000, 100);
const glofasCache = createTtlCache(30 * 60 * 1000, 100);

async function fetchExtendedWeather(lat, lon) {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  const cached = weatherExtCache.get(key);
  if (cached) return cached;

  try {
    const response = await axios.get(OPEN_METEO_FORECAST_URL, {
      params: {
        latitude: lat,
        longitude: lon,
        current: 'temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,wind_speed_10m,wind_gusts_10m',
        daily: 'wind_gusts_10m_max,apparent_temperature_max,temperature_2m_max,precipitation_probability_max',
        forecast_days: 3,
        timezone: 'auto',
      },
      timeout: REQUEST_TIMEOUT_MS,
    });

    const cur = response.data?.current || {};
    const daily = response.data?.daily || {};
    const maxGust48h = Math.max(
      Number(cur.wind_gusts_10m || 0),
      Number(daily.wind_gusts_10m_max?.[0] || 0),
      Number(daily.wind_gusts_10m_max?.[1] || 0)
    );
    const maxApparent48h = Math.max(
      Number(cur.apparent_temperature ?? -99),
      Number(daily.apparent_temperature_max?.[0] ?? -99),
      Number(daily.apparent_temperature_max?.[1] ?? -99)
    );
    const maxTemp48h = Math.max(
      Number(cur.temperature_2m ?? -99),
      Number(daily.temperature_2m_max?.[0] ?? -99)
    );

    const result = {
      available: true,
      currentTempC: Number.isFinite(Number(cur.temperature_2m)) ? Number(cur.temperature_2m) : null,
      apparentTempC: Number.isFinite(Number(cur.apparent_temperature)) ? Number(cur.apparent_temperature) : null,
      humidityPct: Number.isFinite(Number(cur.relative_humidity_2m)) ? Number(cur.relative_humidity_2m) : null,
      precipitationMm: Number.isFinite(Number(cur.precipitation)) ? Number(cur.precipitation) : 0,
      currentGustKmh: Number.isFinite(Number(cur.wind_gusts_10m)) ? Number(cur.wind_gusts_10m) : null,
      maxGust48hKmh: Number.isFinite(maxGust48h) ? Number(maxGust48h.toFixed(1)) : null,
      maxApparent48hC: maxApparent48h > -90 ? Number(maxApparent48h.toFixed(1)) : null,
      maxTemp48hC: maxTemp48h > -90 ? Number(maxTemp48h.toFixed(1)) : null,
      source: 'Open-Meteo Forecast API',
    };
    weatherExtCache.set(key, result);
    return result;
  } catch (err) {
    return { available: false, reason: `Open-Meteo extended weather failed: ${err.message}` };
  }
}

async function fetchGloFasDischarge(lat, lon) {
  const key = `${lat.toFixed(2)},${lon.toFixed(2)}`;
  const cached = glofasCache.get(key);
  if (cached) return cached;

  try {
    const response = await axios.get(OPEN_METEO_GLOFAS_URL, {
      params: {
        latitude: lat,
        longitude: lon,
        daily: 'river_discharge,river_discharge_mean,river_discharge_max',
        forecast_days: 3,
      },
      timeout: REQUEST_TIMEOUT_MS,
    });

    const daily = response.data?.daily || {};
    const discharges = (daily.river_discharge || []).map(Number).filter(Number.isFinite);
    const means = (daily.river_discharge_mean || []).map(Number).filter(Number.isFinite);
    if (discharges.length === 0) {
      return { available: false, reason: 'no Copernicus GloFAS river grid cell data at these coordinates' };
    }

    const peakDischarge = Math.max(...discharges);
    const meanDischarge = means.length > 0 ? means.reduce((a, b) => a + b, 0) / means.length : null;
    const surgeRatio = meanDischarge && meanDischarge > 0.5 ? peakDischarge / meanDischarge : null;

    const result = {
      available: true,
      peakDischargeM3s: Number(peakDischarge.toFixed(2)),
      meanDischargeM3s: meanDischarge !== null ? Number(meanDischarge.toFixed(2)) : null,
      surgeRatio: surgeRatio !== null ? Number(surgeRatio.toFixed(2)) : null,
      source: 'Copernicus GloFAS via Open-Meteo Flood API',
    };
    glofasCache.set(key, result);
    return result;
  } catch (err) {
    return { available: false, reason: `Copernicus GloFAS query failed: ${err.message}` };
  }
}

/**
 * Pure cascade evaluator -- exported separately so unit tests can verify every
 * rule deterministically without network I/O.
 */
function evaluateCompoundCascades({
  incident,
  nearbyOpenIncidents = [],
  weather = null,
  glofas = null,
  rootWetness = null,
  surfaceWetness = null,
  retentionTier = null,
}) {
  const cascades = [];
  const hazard = incident?.hazard_type_code;
  const lat = Number(incident?.centroid_latitude);
  const lon = Number(incident?.centroid_longitude);

  const openPeers = (nearbyOpenIncidents || []).filter((other) => {
    if (!other || other.status === 'resolved') return false;
    if (incident?.id && other.id === incident.id) return false;
    const oLat = Number(other.centroid_latitude);
    const oLon = Number(other.centroid_longitude);
    return Number.isFinite(oLat) && Number.isFinite(oLon) && Number.isFinite(lat) && Number.isFinite(lon);
  });

  // 1. Electrocution Hazard Cascade (downed power pole <-> standing flood/water)
  if (hazard === 'fallen_electric_pole') {
    const nearbyWater = openPeers.find(
      (p) => WATER_HAZARDS.has(p.hazard_type_code) &&
        haversineMeters(lat, lon, Number(p.centroid_latitude), Number(p.centroid_longitude)) <= ELECTROCUTION_PROXIMITY_M
    );
    const activeWetGround = (Number(weather?.precipitationMm || 0) >= 1.5) || (Number(surfaceWetness || 0) >= 0.78);
    if (nearbyWater) {
      const dist = Math.round(haversineMeters(lat, lon, Number(nearbyWater.centroid_latitude), Number(nearbyWater.centroid_longitude)));
      cascades.push({
        type: 'electrocution_cascade',
        severity: 'critical',
        title: 'Lethal Electrocution Cascade',
        recommendedAgency: 'Electricity Board + Fire & Rescue',
        relatedIncidentId: nearbyWater.id || null,
        basis: `Downed electric pole/line within ${dist}m of active ${nearbyWater.hazard_type_code.replace(/_/g, ' ')} — isolate feeder immediately and keep public out of standing water.`,
      });
    } else if (activeWetGround) {
      cascades.push({
        type: 'electrocution_cascade',
        severity: 'critical',
        title: 'Wet-Ground Electrocution Hazard',
        recommendedAgency: 'Electricity Board',
        relatedIncidentId: null,
        basis: `Downed electric pole/line during active rain / saturated surface (${Number(surfaceWetness || 0) >= 0.78 ? `surface wetness ${(surfaceWetness * 100).toFixed(0)}%` : `${weather.precipitationMm}mm/h rain`}) — elevated conductive ground shock risk.`,
      });
    }
  } else if (WATER_HAZARDS.has(hazard)) {
    const nearbyPole = openPeers.find(
      (p) => p.hazard_type_code === 'fallen_electric_pole' &&
        haversineMeters(lat, lon, Number(p.centroid_latitude), Number(p.centroid_longitude)) <= ELECTROCUTION_PROXIMITY_M
    );
    if (nearbyPole) {
      const dist = Math.round(haversineMeters(lat, lon, Number(nearbyPole.centroid_latitude), Number(nearbyPole.centroid_longitude)));
      cascades.push({
        type: 'electrocution_cascade',
        severity: 'critical',
        title: 'Electrified Floodwater Warning',
        recommendedAgency: 'Electricity Board + NDRF',
        relatedIncidentId: nearbyPole.id || null,
        basis: `Active downed electric pole reported ${dist}m away from this standing water — do not wade or deploy rescue boats until power isolation is confirmed.`,
      });
    }
  }

  // 2. Wet-Ground Windthrow Cascade (saturated roots + high wind gusts)
  const wRoot = Number(rootWetness);
  const gust = Number(weather?.maxGust48hKmh);
  if (
    WINDTHROW_HAZARDS.has(hazard) &&
    Number.isFinite(wRoot) && wRoot >= WINDTHROW_WETNESS_THRESHOLD &&
    Number.isFinite(gust) && gust >= WINDTHROW_GUST_THRESHOLD_KMH
  ) {
    cascades.push({
      type: 'wet_ground_windthrow',
      severity: gust >= 70 ? 'critical' : 'high',
      title: 'Wet-Ground Windthrow Cascade',
      recommendedAgency: 'Public Works / Electricity Board',
      relatedIncidentId: null,
      basis: `Saturated root-zone soil (${(wRoot * 100).toFixed(0)}%, NASA POWER) weakens tree/pole anchoring while Open-Meteo forecasts ${gust.toFixed(0)} km/h gusts in the next 48h — high risk of secondary tree/pole falls during clearance.`,
    });
  }

  // 3. Post-Outage Heat-Stress Cascade (downed grid / damaged shelter + extreme heat)
  const apparentMax = Number(weather?.maxApparent48hC);
  if (HEAT_OUTAGE_HAZARDS.has(hazard) && Number.isFinite(apparentMax) && apparentMax >= HEAT_STRESS_APPARENT_C) {
    cascades.push({
      type: 'post_outage_heat_stress',
      severity: apparentMax >= 42 ? 'critical' : 'high',
      title: 'Post-Outage Heat-Stress Risk',
      recommendedAgency: 'Emergency Medical Services + Electricity Board',
      relatedIncidentId: null,
      basis: `Open-Meteo apparent temperature reaches ${apparentMax.toFixed(1)}°C (NOAA Heat Danger >= ${HEAT_STRESS_APPARENT_C}°C) alongside ${hazard.replace(/_/g, ' ')} — power/shelter loss exposes elderly and patients to acute heat stress.`,
    });
  }

  // 4. Stagnant-Water Post-Flood Vector / Sanitation Advisory
  const tempMax = Number(weather?.maxTemp48hC ?? weather?.currentTempC);
  if (
    WATER_HAZARDS.has(hazard) &&
    (retentionTier === 'prolonged' || retentionTier === 'slow') &&
    Number.isFinite(tempMax) && tempMax >= STAGNANT_HEALTH_TEMP_C
  ) {
    cascades.push({
      type: 'stagnant_water_health',
      severity: retentionTier === 'prolonged' ? 'high' : 'moderate',
      title: 'Stagnant-Water Public Health Advisory',
      recommendedAgency: 'Public Health / Municipal Sanitation',
      relatedIncidentId: null,
      basis: `"${retentionTier}" drainage retention combined with warm temperatures (${tempMax.toFixed(1)}°C) elevates post-flood waterborne sanitation and mosquito-breeding risk; schedule dewatering & larvicide follow-up.`,
    });
  }

  // 5. Copernicus GloFAS Upstream River-Discharge Surge
  if (
    FLUVIAL_HAZARDS.has(hazard) &&
    glofas?.available &&
    Number.isFinite(glofas.peakDischargeM3s) &&
    glofas.peakDischargeM3s >= GLOFAS_MIN_DISCHARGE_M3S &&
    Number.isFinite(glofas.surgeRatio) &&
    glofas.surgeRatio >= GLOFAS_SURGE_RATIO
  ) {
    cascades.push({
      type: 'river_discharge_surge',
      severity: glofas.surgeRatio >= 3.5 ? 'critical' : 'high',
      title: 'Upstream River Surge (Copernicus GloFAS)',
      recommendedAgency: hazard === 'bridge_damage' ? 'Public Works + NDRF (Bridge Scour)' : 'NDRF + Flood Control',
      relatedIncidentId: null,
      basis: `Copernicus GloFAS forecasts ${glofas.peakDischargeM3s} m³/s river discharge (${glofas.surgeRatio}x seasonal mean of ${glofas.meanDischargeM3s} m³/s) — upstream fluvial surge may worsen ${hazard === 'bridge_damage' ? 'bridge pier scour' : 'local inundation'} even if local rain stops.`,
    });
  }

  return {
    available: true,
    activeCount: cascades.length,
    highestSeverity: cascades.some((c) => c.severity === 'critical')
      ? 'critical'
      : cascades.some((c) => c.severity === 'high')
        ? 'high'
        : cascades.length > 0
          ? 'moderate'
          : 'none',
    cascades,
    telemetry: {
      weather: weather?.available
        ? {
            maxGust48hKmh: weather.maxGust48hKmh,
            maxApparent48hC: weather.maxApparent48hC,
            currentTempC: weather.currentTempC,
            source: weather.source,
          }
        : { available: false, reason: weather?.reason || 'not fetched' },
      glofas: glofas?.available
        ? {
            peakDischargeM3s: glofas.peakDischargeM3s,
            meanDischargeM3s: glofas.meanDischargeM3s,
            surgeRatio: glofas.surgeRatio,
            source: glofas.source,
          }
        : { available: false, reason: glofas?.reason || 'not applicable/unavailable' },
    },
  };
}

async function assessCompoundCascades(incident, options = {}) {
  const lat = Number(incident?.centroid_latitude);
  const lon = Number(incident?.centroid_longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return { available: false, activeCount: 0, cascades: [], reason: 'invalid coordinates' };
  }

  const needsGlofas = FLUVIAL_HAZARDS.has(incident?.hazard_type_code);
  const [weather, glofas] = await Promise.all([
    options.weather || fetchExtendedWeather(lat, lon),
    options.glofas || (needsGlofas ? fetchGloFasDischarge(lat, lon) : Promise.resolve({ available: false, reason: 'non-fluvial hazard type' })),
  ]);

  return evaluateCompoundCascades({
    incident,
    nearbyOpenIncidents: options.nearbyOpenIncidents || [],
    weather,
    glofas,
    rootWetness: options.rootWetness ?? null,
    surfaceWetness: options.surfaceWetness ?? null,
    retentionTier: options.retentionTier ?? incident?.retention_tier ?? null,
  });
}

module.exports = {
  assessCompoundCascades,
  evaluateCompoundCascades,
  fetchExtendedWeather,
  fetchGloFasDischarge,
  ELECTROCUTION_PROXIMITY_M,
  WINDTHROW_GUST_THRESHOLD_KMH,
  HEAT_STRESS_APPARENT_C,
  WINDTHROW_WETNESS_THRESHOLD,
  STAGNANT_HEALTH_TEMP_C,
  GLOFAS_SURGE_RATIO,
  GLOFAS_MIN_DISCHARGE_M3S,
};

