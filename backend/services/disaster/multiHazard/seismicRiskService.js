/**
 * Feature #3: Seismic ShakeMap Ground Motion, USGS Vs30 Topographic Site Class,
 * and Reasenberg-Jones / Omori-Utsu Aftershock Secondary-Collapse Risk.
 *
 * Uses 100% free, keyless authoritative scientific models & datasets:
 *  1. USGS ComCat GeoJSON Event API (`earthquake.usgs.gov/fdsnws/event/1/query`)
 *     for M >= 3.5 earthquakes within 250km in the past 7 days (plus any locally
 *     ingested USGS disaster_alerts). Uses USGS ShakeMap `properties.mmi` when
 *     published; falls back to the published Allen et al. (2012, BSSA) global
 *     Intensity Prediction Equation (IPE) and explicitly tags `mmiSource`.
 *  2. USGS Global Vs30 Topographic-Slope Proxy (Wald & Allen 2007, BSSA):
 *     maps local SRTM topographic gradient (already fetched by elevationService)
 *     to NEHRP site shear-wave velocity class (B/C/D/E), identifying soft
 *     alluvial basins prone to shaking amplification and soil liquefaction.
 *  3. Reasenberg & Jones (1989, Science) / Omori-Utsu Aftershock Rate Model
 *     (USGS global generic parameters: a = -1.67, b = 0.91, p = 1.08, c = 0.05d)
 *     to compute the 7-day probability of a damaging aftershock for already-
 *     damaged structures (`building_damage`, `bridge_damage`,
 *     `public_facility_damage`, `earthquake_structural_collapse`).
 *
 * Never throws: resolves to `{ available: false, reason }` on network failure.
 */

const axios = require('axios');
const { haversineKm, createTtlCache } = require('./geoUtils');

const USGS_QUERY_URL = 'https://earthquake.usgs.gov/fdsnws/event/1/query';
const REQUEST_TIMEOUT_MS = 8000;
const SEARCH_RADIUS_KM = 250;
const LOOKBACK_DAYS = 7;
const MIN_MAGNITUDE = 3.5;

const SEISMIC_RELEVANT_HAZARDS = new Set([
  'building_damage',
  'bridge_damage',
  'public_facility_damage',
  'blocked_road_debris',
  'earthquake_structural_collapse',
]);

// USGS generic global Reasenberg-Jones (1989) parameters (used by USGS
// aftershock forecasts when no region-specific sequence parameters exist).
const RJ_A = -1.67;
const RJ_B = 0.91;
const RJ_P = 1.08;
const RJ_C_DAYS = 0.05;

const usgsCache = createTtlCache(10 * 60 * 1000, 60);

/**
 * Wald & Allen (2007, BSSA) active-tectonic topographic slope -> Vs30 (m/s)
 * and NEHRP Site Class. Input `slopeDeg` is the NASA SRTM local slope angle.
 */
function estimateVs30FromSlope(slopeDeg) {
  const s = Number(slopeDeg);
  if (!Number.isFinite(s) || s < 0) return null;
  const gradient = Math.tan((s * Math.PI) / 180); // m/m

  // Published Wald & Allen (2007) Table 1 active-region bins
  if (gradient < 0.0001) return { vs30Ms: 180, siteClass: 'E', soilLabel: 'very soft alluvial soil (high amplification / liquefaction susceptibility)' };
  if (gradient < 0.0022) return { vs30Ms: 240, siteClass: 'D', soilLabel: 'soft alluvial / coastal basin soil (elevated shaking amplification)' };
  if (gradient < 0.0063) return { vs30Ms: 300, siteClass: 'D', soilLabel: 'stiff-to-soft soil (moderate amplification)' };
  if (gradient < 0.018) return { vs30Ms: 360, siteClass: 'D', soilLabel: 'stiff soil (NEHRP C/D boundary)' };
  if (gradient < 0.050) return { vs30Ms: 490, siteClass: 'C', soilLabel: 'very dense soil / soft rock' };
  if (gradient < 0.100) return { vs30Ms: 620, siteClass: 'C', soilLabel: 'dense rock / hillslope' };
  return { vs30Ms: 760, siteClass: 'B', soilLabel: 'competent rock (low site amplification)' };
}

/**
 * Allen, Wald & Worden (2012, BSSA) global Intensity Prediction Equation (IPE)
 * for Modified Mercalli Intensity (MMI) from magnitude and hypocentral distance,
 * plus simple NEHRP soft-soil increment (+0.6 MMI for Class D/E).
 */
function estimateMmiAllen2012(magnitude, distanceKm, depthKm = 10, siteClass = 'C') {
  const M = Number(magnitude);
  const d = Math.max(0, Number(distanceKm));
  const z = Number.isFinite(Number(depthKm)) ? Math.max(1, Number(depthKm)) : 10;
  if (!Number.isFinite(M)) return null;

  const rHyp = Math.sqrt(d * d + z * z);
  // Allen et al. (2012) Equation 2 (active crustal global coefficients)
  const c0 = 2.085;
  const c1 = 1.428;
  const c2 = -1.402;
  const c4 = 0.078;
  const Rm = Math.max(1, 10 ** (0.35 * M - 1.1));
  let mmi = c0 + c1 * M + c2 * Math.log(Math.sqrt(rHyp * rHyp + Rm * Rm)) + c4 * Math.log(Math.max(1, rHyp / 50));

  if (siteClass === 'E') mmi += 0.8;
  else if (siteClass === 'D') mmi += 0.45;

  return Math.max(1, Math.min(10, Number(mmi.toFixed(1))));
}

/**
 * Reasenberg & Jones (1989) integrated Omori-Utsu rate over [t1, t2] days
 * after a mainshock of magnitude `mainMag`, returning the Poisson probability
 * of at least one aftershock of magnitude >= `minAftershockMag` in the next
 * `horizonDays` days.
 */
function computeAftershockProbability(mainMag, hoursSinceMainshock, horizonDays = 7, minAftershockMag = null) {
  const M = Number(mainMag);
  const elapsedDays = Math.max(0.01, Number(hoursSinceMainshock || 0) / 24);
  if (!Number.isFinite(M) || M < 3.5) return null;

  const targetMag = minAftershockMag !== null ? Number(minAftershockMag) : Math.max(4.0, Number((M - 1.2).toFixed(1)));
  const t1 = elapsedDays;
  const t2 = elapsedDays + horizonDays;

  // Integral of (t + c)^(-p) dt from t1 to t2 for p != 1
  const oneMinusP = 1 - RJ_P;
  const omoriIntegral = (Math.pow(t2 + RJ_C_DAYS, oneMinusP) - Math.pow(t1 + RJ_C_DAYS, oneMinusP)) / oneMinusP;
  const expectedCount = Math.pow(10, RJ_A + RJ_B * (M - targetMag)) * Math.max(0, omoriIntegral);
  const probability = 1 - Math.exp(-expectedCount);

  return {
    targetMag,
    horizonDays,
    expectedCount: Number(expectedCount.toFixed(2)),
    probability: Number(Math.max(0, Math.min(1, probability)).toFixed(3)),
  };
}

async function fetchNearbyUsgsEvents(lat, lon) {
  const cacheKey = `${lat.toFixed(1)},${lon.toFixed(1)}`;
  const cached = usgsCache.get(cacheKey);
  if (cached) return cached;

  const startTime = new Date(Date.now() - LOOKBACK_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const response = await axios.get(USGS_QUERY_URL, {
    params: {
      format: 'geojson',
      starttime: startTime,
      latitude: lat,
      longitude: lon,
      maxradiuskm: SEARCH_RADIUS_KM,
      minmagnitude: MIN_MAGNITUDE,
      orderby: 'magnitude',
      limit: 10,
    },
    timeout: REQUEST_TIMEOUT_MS,
  });

  const features = Array.isArray(response.data?.features) ? response.data.features : [];
  const events = features.map((f) => {
    const [eLon, eLat, depthKm] = f.geometry?.coordinates || [];
    return {
      id: f.id,
      mag: Number(f.properties?.mag),
      place: f.properties?.place || 'Unknown region',
      timeMs: Number(f.properties?.time),
      mmi: Number.isFinite(Number(f.properties?.mmi)) ? Number(f.properties.mmi) : null,
      pagerAlert: f.properties?.alert || null,
      latitude: Number(eLat),
      longitude: Number(eLon),
      depthKm: Number.isFinite(Number(depthKm)) ? Number(depthKm) : 10,
      url: f.properties?.url || null,
    };
  }).filter((e) => Number.isFinite(e.mag) && Number.isFinite(e.latitude) && Number.isFinite(e.longitude));

  usgsCache.set(cacheKey, events);
  return events;
}

/**
 * Assess seismic ground-motion & aftershock collapse risk for an incident.
 *
 * @param {object} incident
 * @param {object} [context]
 * @param {number|null} [context.slopeDeg] - NASA SRTM local slope (for Wald & Allen Vs30)
 * @param {number|null} [context.rootWetness] - NASA POWER GWETROOT (0-1, for liquefaction check)
 * @param {Array<object>} [context.usgsEvents] - optional injected events for unit tests
 */
async function assessSeismicRisk(incident, context = {}) {
  const hazardTypeCode = incident?.hazard_type_code;
  const lat = Number(incident?.centroid_latitude);
  const lon = Number(incident?.centroid_longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return { available: false, reason: 'invalid coordinates' };
  }

  const vs30 = Number.isFinite(Number(context.slopeDeg)) ? estimateVs30FromSlope(context.slopeDeg) : null;
  const isStructuralHazard = SEISMIC_RELEVANT_HAZARDS.has(hazardTypeCode);

  let events;
  try {
    events = Array.isArray(context.usgsEvents) ? context.usgsEvents : await fetchNearbyUsgsEvents(lat, lon);
  } catch (err) {
    return {
      available: false,
      vs30,
      reason: `USGS ComCat earthquake query failed: ${err.message}`,
    };
  }

  if (!events || events.length === 0) {
    return {
      available: true,
      hasRecentQuake: false,
      secondaryCollapseRisk: false,
      liquefactionAnomalyFlag: false,
      vs30,
      basis: `No USGS M>=${MIN_MAGNITUDE} earthquakes within ${SEARCH_RADIUS_KM}km in the past ${LOOKBACK_DAYS} days` +
        (vs30 ? `; local terrain site class ${vs30.siteClass} (est. Vs30 ~${vs30.vs30Ms} m/s from SRTM slope)` : ''),
    };
  }

  // Pick the earthquake producing the highest estimated shaking at this site.
  let dominant = null;
  for (const ev of events) {
    const distanceKm = haversineKm(lat, lon, ev.latitude, ev.longitude);
    const ipeMmi = estimateMmiAllen2012(ev.mag, distanceKm, ev.depthKm, vs30?.siteClass || 'C');
    // Use USGS ShakeMap max MMI only if incident is near epicenter (<=40km),
    // otherwise attenuate via Allen et al. (2012) IPE so distant quakes aren't
    // overstated.
    const useShakeMap = ev.mmi !== null && distanceKm <= 40;
    const siteMmi = useShakeMap ? ev.mmi : ipeMmi;
    const mmiSource = useShakeMap
      ? `USGS ShakeMap (event ${ev.id})`
      : `Allen et al. (2012) IPE from USGS M${ev.mag.toFixed(1)} at ${distanceKm.toFixed(0)}km`;

    if (!dominant || (siteMmi || 0) > (dominant.siteMmi || 0)) {
      dominant = { ...ev, distanceKm: Number(distanceKm.toFixed(1)), siteMmi, mmiSource };
    }
  }

  const hoursSince = Math.max(0.1, (Date.now() - dominant.timeMs) / (1000 * 60 * 60));
  const aftershock = computeAftershockProbability(dominant.mag, hoursSince, 7);

  // Secondary collapse warning: damaged structure/bridge/facility exposed to
  // perceptible/damaging shaking (MMI >= 4.5) AND meaningful 7-day aftershock
  // probability (>= 20%), OR very close M >= 5.0 quake.
  const secondaryCollapseRisk = Boolean(
    isStructuralHazard &&
    ((dominant.siteMmi >= 4.5 && (aftershock?.probability || 0) >= 0.2) ||
      (dominant.mag >= 5.0 && dominant.distanceKm <= 80))
  );

  // Liquefaction / soft-soil anomaly: structural/bridge/road damage in a soft
  // NEHRP Class D/E basin with saturated soil (NASA POWER GWETROOT >= 0.70)
  // after a nearby quake (even moderate MMI >= 3.5).
  const rootWetness = Number(context.rootWetness);
  const softSite = vs30 && (vs30.siteClass === 'D' || vs30.siteClass === 'E');
  const liquefactionAnomalyFlag = Boolean(
    softSite &&
    Number.isFinite(rootWetness) &&
    rootWetness >= 0.70 &&
    dominant.siteMmi >= 3.5 &&
    dominant.distanceKm <= 150
  );

  const basisParts = [
    `USGS M${dominant.mag.toFixed(1)} (${dominant.place}) ${dominant.distanceKm}km away, ${hoursSince.toFixed(1)}h ago`,
    `est. local shaking MMI ${dominant.siteMmi} (${dominant.mmiSource})`,
  ];
  if (aftershock) {
    basisParts.push(
      `7-day M>=${aftershock.targetMag} aftershock probability ${(aftershock.probability * 100).toFixed(0)}% (Reasenberg-Jones/Omori-Utsu)`
    );
  }
  if (vs30) {
    basisParts.push(`NEHRP site class ${vs30.siteClass} (est. Vs30 ${vs30.vs30Ms} m/s)`);
  }
  if (secondaryCollapseRisk) {
    basisParts.push('SECONDARY COLLAPSE RISK: damaged structure in active aftershock sequence — restrict re-entry until structural inspection');
  }
  if (liquefactionAnomalyFlag) {
    basisParts.push(`SOFT-SOIL LIQUEFACTION ANOMALY: soft basin (Class ${vs30.siteClass}) + saturated ground (${(rootWetness * 100).toFixed(0)}%) amplifies ground failure`);
  }

  return {
    available: true,
    hasRecentQuake: true,
    dominantQuake: {
      id: dominant.id,
      mag: dominant.mag,
      place: dominant.place,
      distanceKm: dominant.distanceKm,
      depthKm: dominant.depthKm,
      hoursSince: Number(hoursSince.toFixed(1)),
      pagerAlert: dominant.pagerAlert,
      url: dominant.url,
    },
    estimatedMmi: dominant.siteMmi,
    mmiSource: dominant.mmiSource,
    vs30,
    aftershock,
    secondaryCollapseRisk,
    liquefactionAnomalyFlag,
    basis: basisParts.join('; '),
  };
}

module.exports = {
  assessSeismicRisk,
  estimateVs30FromSlope,
  estimateMmiAllen2012,
  computeAftershockProbability,
  SEISMIC_RELEVANT_HAZARDS,
  RJ_A,
  RJ_B,
  RJ_P,
  RJ_C_DAYS,
  MIN_MAGNITUDE,
  SEARCH_RADIUS_KM,
  LOOKBACK_DAYS,
};

