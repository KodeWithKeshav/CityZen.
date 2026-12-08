/**
 * Feature #1: Information Dark-Zone Detector (Counteracting Crowdsourcing Bias)
 *
 * Crowdsourced disaster-reporting platforms systematically under-prioritize
 * the hardest-hit neighborhoods because residents lose power/cellular service
 * or are busy evacuating ("digital silence").
 *
 * This service compares:
 *  - Physical hazard exposure: active moderate/severe `disaster_alerts`
 *    (USGS earthquakes, GDACS floods/cyclones, Open-Meteo heavy rain) from the
 *    last 48h, PLUS admin-curated `flood_watch_points` in slow/prolonged
 *    retention tiers.
 *  - Population / urbanization signal: existing LocationPriorityService
 *    area-type probe (`dense_urban` / `urban` / `suburban` / `rural`) with
 *    graceful fallback when unavailable.
 *  - Observed citizen reporting density: actual `observations` submitted
 *    within the zone's evaluation radius in the last 48h.
 *  - Live regional internet connectivity anomaly (best-effort): Georgia Tech /
 *    CAIDA IODA public outage alerts API (`api.ioda.inetintel.cc.gatech.edu`),
 *    explicitly surfaced as unavailable if unreachable or TLS-blocked, never
 *    blocking the scan.
 *
 * High physical hazard + populated area + ZERO citizen observations =>
 * flagged as an "Information Dark Zone" recommending field/drone/NDRF recon.
 */

const axios = require('axios');
const LocationPriorityService = require('../../LocationPriorityService');
const { haversineKm, createTtlCache } = require('./geoUtils');

const IODA_ALERTS_URL = 'https://api.ioda.inetintel.cc.gatech.edu/v2/outages/alerts';
const REQUEST_TIMEOUT_MS = 5000;
const OBSERVATION_WINDOW_HOURS = 48;
const MAX_ZONE_EVAL_RADIUS_KM = 35;

const SEVERITY_WEIGHT = {
  severe: 1.0,
  critical: 1.0,
  moderate: 0.65,
  minor: 0.35,
};

const AREA_EXPOSURE_WEIGHT = {
  dense_urban: 1.0,
  urban: 0.85,
  suburban: 0.6,
  rural: 0.4,
};

const locationService = new LocationPriorityService();
const iodaCache = createTtlCache(15 * 60 * 1000, 10);

async function fetchIodaRegionalOutages() {
  const cached = iodaCache.get('global');
  if (cached) return cached;

  try {
    const until = Math.floor(Date.now() / 1000);
    const from = until - 24 * 60 * 60;
    const response = await axios.get(IODA_ALERTS_URL, {
      params: { from, until, limit: 50 },
      timeout: REQUEST_TIMEOUT_MS,
    });
    const rows = Array.isArray(response.data?.data) ? response.data.data : [];
    const criticalAlerts = rows.filter((a) => a.level === 'critical' || a.level === 'warning');
    const result = {
      available: true,
      outageCount: criticalAlerts.length,
      entities: criticalAlerts.map((a) => ({
        code: a.entity?.code || null,
        name: a.entity?.name || null,
        type: a.entity?.type || null,
        level: a.level,
      })),
      source: 'CAIDA / Georgia Tech IODA v2',
    };
    iodaCache.set('global', result);
    return result;
  } catch (err) {
    return {
      available: false,
      outageCount: 0,
      entities: [],
      reason: `IODA public outage feed unreachable (${err.message})`,
    };
  }
}

function classifyDarkZoneTier(score, observationCount) {
  if (observationCount >= 3) return 'covered';
  if (score >= 0.72) return 'critical';
  if (score >= 0.50) return 'high';
  if (score >= 0.32) return 'moderate';
  return 'monitored';
}

/**
 * Pure zone evaluator -- deterministic and unit-testable.
 */
function scoreDarkZone({
  id,
  name,
  zoneType,
  alertType,
  severity,
  latitude,
  longitude,
  radiusKm,
  observations = [],
  areaType = null,
  iodaOutageMatch = null,
  sourceDetail = null,
}) {
  const evalRadiusKm = Math.max(5, Math.min(MAX_ZONE_EVAL_RADIUS_KM, Number(radiusKm) || 20));
  const nearbyObs = (observations || []).filter((obs) => {
    const oLat = Number(obs.location_latitude ?? obs.centroid_latitude);
    const oLon = Number(obs.location_longitude ?? obs.centroid_longitude);
    if (!Number.isFinite(oLat) || !Number.isFinite(oLon)) return false;
    return haversineKm(latitude, longitude, oLat, oLon) <= evalRadiusKm;
  });

  const observationCount = nearbyObs.length;
  const severityScore = SEVERITY_WEIGHT[severity] ?? 0.5;
  const exposureScore = areaType && AREA_EXPOSURE_WEIGHT[areaType] ? AREA_EXPOSURE_WEIGHT[areaType] : 0.65;

  // Silence factor: 1.0 when zero citizen reports exist, decaying quickly as
  // independent reports arrive (1 report -> 0.45, 2 reports -> 0.18, 3+ -> 0).
  const silenceFactor = observationCount === 0
    ? 1.0
    : observationCount === 1
      ? 0.45
      : observationCount === 2
        ? 0.18
        : 0.0;

  const iodaBoost = iodaOutageMatch ? 0.15 : 0;
  const rawScore = (0.55 * severityScore + 0.45 * exposureScore) * silenceFactor + iodaBoost;
  const darkZoneScore = Number(Math.max(0, Math.min(1, rawScore)).toFixed(3));
  const darkZoneTier = classifyDarkZoneTier(darkZoneScore, observationCount);

  const basisParts = [
    `${zoneType === 'watch_point' ? 'Known-vulnerable watch point' : `Active ${severity} ${alertType} alert`} (${name})`,
    `${observationCount} citizen observation(s) within ${evalRadiusKm}km in the last ${OBSERVATION_WINDOW_HOURS}h`,
  ];
  if (areaType) basisParts.push(`area profile: ${areaType.replace(/_/g, ' ')}`);
  if (iodaOutageMatch) basisParts.push(`IODA connectivity alert active for ${iodaOutageMatch.name || iodaOutageMatch.code}`);

  let recommendation = 'Reporting coverage adequate; monitor incoming observations.';
  if (darkZoneTier === 'critical') {
    recommendation = 'CRITICAL REPORTING SILENCE: severe hazard over populated zone with zero citizen reports — possible power/telecom blackout; dispatch NDRF / drone reconnaissance.';
  } else if (darkZoneTier === 'high') {
    recommendation = 'HIGH INFORMATION DARK ZONE: active hazard with minimal/no citizen ground truth — verify communications and send patrol check.';
  } else if (darkZoneTier === 'moderate') {
    recommendation = 'Sparse reporting under active hazard — request field verification if conditions worsen.';
  }

  return {
    id,
    name,
    zoneType,
    alertType,
    severity,
    latitude: Number(latitude),
    longitude: Number(longitude),
    evalRadiusKm,
    observationCount,
    areaType: areaType || 'unknown',
    iodaOutageDetected: Boolean(iodaOutageMatch),
    darkZoneScore,
    darkZoneTier,
    isDarkZone: darkZoneTier === 'critical' || darkZoneTier === 'high',
    recommendation,
    sourceDetail,
    basis: `${basisParts.join('; ')} — ${recommendation}`,
  };
}

/**
 * Scan active physical hazard alerts + vulnerable watch points against recent
 * citizen observations to detect unreported high-exposure Information Dark Zones.
 */
async function detectInformationDarkZones(supabase, options = {}) {
  if (!supabase) {
    return { available: false, zones: [], reason: 'no database client available' };
  }

  const windowStart = new Date(Date.now() - OBSERVATION_WINDOW_HOURS * 60 * 60 * 1000).toISOString();

  const [
    { data: alerts, error: alertsErr },
    { data: watchPoints, error: wpErr },
    { data: observations, error: obsErr },
    ioda,
  ] = await Promise.all([
    supabase
      .from('disaster_alerts')
      .select('id, source, alert_type, severity, title, description, latitude, longitude, radius_km, event_time, fetched_at')
      .gte('fetched_at', windowStart)
      .in('severity', ['severe', 'moderate'])
      .order('fetched_at', { ascending: false })
      .limit(25),
    supabase
      .from('flood_watch_points')
      .select('id, name, latitude, longitude, retention_index, retention_tier, notes')
      .in('retention_tier', ['prolonged', 'slow'])
      .limit(25),
    supabase
      .from('observations')
      .select('id, location_latitude, location_longitude, hazard_type_code, created_at')
      .gte('created_at', windowStart)
      .limit(500),
    options.skipIoda ? Promise.resolve({ available: false, reason: 'skipped' }) : fetchIodaRegionalOutages(),
  ]);

  if (alertsErr) throw alertsErr;
  if (obsErr) throw obsErr;

  // Build candidate zones from active moderate/severe alerts + high-retention watch points
  const candidates = [];
  const seenKeys = new Set();

  for (const alert of alerts || []) {
    const lat = Number(alert.latitude);
    const lon = Number(alert.longitude);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const dedupeKey = `${alert.alert_type}:${lat.toFixed(1)},${lon.toFixed(1)}`;
    if (seenKeys.has(dedupeKey)) continue;
    seenKeys.add(dedupeKey);
    candidates.push({
      id: `alert:${alert.id}`,
      name: alert.title || `${alert.alert_type} alert`,
      zoneType: 'hazard_alert',
      alertType: alert.alert_type,
      severity: alert.severity,
      latitude: lat,
      longitude: lon,
      radiusKm: Number(alert.radius_km || 25),
      sourceDetail: `${alert.source} · ${alert.event_time || alert.fetched_at}`,
    });
  }

  if (!wpErr) {
    for (const wp of watchPoints || []) {
      const lat = Number(wp.latitude);
      const lon = Number(wp.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
      candidates.push({
        id: `watchpoint:${wp.id}`,
        name: wp.name,
        zoneType: 'watch_point',
        alertType: 'flood_retention',
        severity: wp.retention_tier === 'prolonged' ? 'severe' : 'moderate',
        latitude: lat,
        longitude: lon,
        radiusKm: 10,
        sourceDetail: `watch point (retention: ${wp.retention_tier})`,
      });
    }
  }

  // Probe area type for up to 8 top candidates (best-effort, never throws)
  const zones = [];
  for (let i = 0; i < candidates.length; i++) {
    const cand = candidates[i];
    let areaType = null;
    if (!options.skipAreaProbe && i < 8) {
      try {
        const probe = await locationService.detectAreaType(cand.latitude, cand.longitude);
        areaType = probe?.type && probe.type !== 'unknown' ? probe.type : null;
      } catch {
        areaType = null;
      }
    }

    // Match IODA outage by rough entity name presence in alert title (honest heuristic)
    const lowerName = (cand.name || '').toLowerCase();
    const iodaMatch = ioda.available
      ? ioda.entities.find((e) => e.name && lowerName.includes(e.name.toLowerCase())) || null
      : null;

    zones.push(
      scoreDarkZone({
        ...cand,
        observations: observations || [],
        areaType,
        iodaOutageMatch: iodaMatch,
      })
    );
  }

  zones.sort((a, b) => b.darkZoneScore - a.darkZoneScore);

  return {
    available: true,
    scannedAt: new Date().toISOString(),
    windowHours: OBSERVATION_WINDOW_HOURS,
    totalZonesEvaluated: zones.length,
    darkZoneCount: zones.filter((z) => z.isDarkZone).length,
    iodaStatus: ioda.available
      ? { available: true, activeGlobalAlerts: ioda.outageCount, source: ioda.source }
      : { available: false, reason: ioda.reason },
    zones,
  };
}

module.exports = {
  detectInformationDarkZones,
  scoreDarkZone,
  fetchIodaRegionalOutages,
  OBSERVATION_WINDOW_HOURS,
  SEVERITY_WEIGHT,
  AREA_EXPOSURE_WEIGHT,
  MAX_ZONE_EVAL_RADIUS_KM,
};

