/**
 * Feature #2: Compound Road-Network Cut-Set & Ambulance Detour Penalty
 *
 * Upgrades accessibilityIndex.js's straight-line redundancy heuristic with
 * real OpenStreetMap road-network routing:
 *
 * 1. Primary path (when OPENROUTESERVICE_API_KEY is set):
 *    OpenRouteService v2 Directions API with native `options.avoid_polygons`.
 *    Computes baseline driving time from a neighborhood origin on the far side
 *    of the incident to the nearest hospital/fire station, then re-routes with:
 *      (a) this incident blocked (single-incident detour penalty), and
 *      (b) ALL nearby open route-blocking incidents blocked simultaneously
 *          (compound multi-incident cut-set / detour penalty).
 *    If no route exists when blocked, flags a true topological cut-set.
 *
 * 2. Default keyless path (zero API keys needed):
 *    OSRM Public Routing Server (`router.project-osrm.org`, OSM road graph)
 *    with `alternatives=true&overview=simplified&geometries=geojson`.
 *    Compares the shortest road path against alternative corridors that stay
 *    clear of this incident AND all nearby open blocking incidents. If all
 *    returned corridors intersect open blocking incidents, flags a potential
 *    compound corridor cut-set.
 *
 * Never throws: resolves to `{ available: false, reason }` on any failure so
 * accessibilityIndex.js can fall back cleanly to its proxy heuristic.
 */

const axios = require('axios');
const LocationPriorityService = require('../../LocationPriorityService');
const {
  haversineMeters,
  haversineKm,
  minDistanceToPolylineMeters,
  buildBlockingPolygonRing,
  offsetOpposite,
  createTtlCache,
} = require('./geoUtils');

const ORS_DIRECTIONS_URL = 'https://api.openrouteservice.org/v2/directions/driving-car/geojson';
const OSRM_ROUTE_URL = 'https://router.project-osrm.org/route/v1/driving';
const NOMINATIM_SEARCH_URL = 'https://nominatim.openstreetmap.org/search';
const REQUEST_TIMEOUT_MS = 8000;

const ROUTE_BLOCKING_HAZARDS = new Set([
  'flooded_road',
  'bridge_damage',
  'blocked_road_debris',
  'fallen_electric_pole',
  'fallen_tree',
]);

const FACILITY_TYPES = ['hospital', 'fire_station'];
const FACILITY_SEARCH_RADIUS_M = 12000;
const COMPOUND_SEARCH_RADIUS_KM = 10;
const BLOCK_HIT_RADIUS_M = 140;
const MAX_COMPOUND_POLYGONS = 12;

// Detour saturation reference (minutes): +20 min emergency detour saturates
// the network isolation score near 0.90; a full topological cut-set scores 0.98.
const DETOUR_SATURATION_MIN = 20;

const locationService = new LocationPriorityService();
const routeCache = createTtlCache(10 * 60 * 1000, 120);

async function findNearestFacilityViaNominatim(lat, lon) {
  const deltaDeg = 0.08; // ~9km bounding box around the incident
  const viewbox = `${(lon - deltaDeg).toFixed(4)},${(lat + deltaDeg).toFixed(4)},${(lon + deltaDeg).toFixed(4)},${(lat - deltaDeg).toFixed(4)}`;
  let best = null;
  for (const [type, query] of [['hospital', 'hospital'], ['fire_station', 'fire station']]) {
    try {
      const response = await axios.get(NOMINATIM_SEARCH_URL, {
        params: { q: query, format: 'json', limit: 5, viewbox, bounded: 1 },
        headers: { 'User-Agent': 'CityZen-Disaster/2.0 (disaster-intelligence)' },
        timeout: REQUEST_TIMEOUT_MS,
      });
      const rows = Array.isArray(response.data) ? response.data : [];
      for (const r of rows) {
        const fLat = Number(r.lat);
        const fLon = Number(r.lon);
        if (!Number.isFinite(fLat) || !Number.isFinite(fLon)) continue;
        const dist = haversineMeters(lat, lon, fLat, fLon);
        if (dist <= FACILITY_SEARCH_RADIUS_M && (!best || dist < best.distanceM)) {
          best = {
            name: (r.display_name || type).split(',')[0].trim(),
            type,
            latitude: fLat,
            longitude: fLon,
            distanceM: dist,
          };
        }
      }
      if (best) break;
    } catch {
      // Try next query
    }
  }
  return best;
}

async function findNearestCriticalFacility(lat, lon) {
  let best = null;
  for (const type of FACILITY_TYPES) {
    try {
      const places = await locationService.queryGooglePlaces(lat, lon, type, FACILITY_SEARCH_RADIUS_M);
      if (!Array.isArray(places)) continue;
      for (const p of places) {
        const fLat = Number(p.latitude ?? p.lat ?? p.geometry?.location?.lat);
        const fLon = Number(p.longitude ?? p.lng ?? p.lon ?? p.geometry?.location?.lng);
        const dist = Number.isFinite(Number(p.distance))
          ? Number(p.distance)
          : (Number.isFinite(fLat) && Number.isFinite(fLon) ? haversineMeters(lat, lon, fLat, fLon) : Infinity);
        if (!Number.isFinite(fLat) || !Number.isFinite(fLon)) continue;
        if (!best || dist < best.distanceM) {
          best = {
            name: p.name || type.replace(/_/g, ' '),
            type,
            latitude: fLat,
            longitude: fLon,
            distanceM: dist,
          };
        }
      }
    } catch {
      // Try next facility type
    }
  }
  if (best) return best;
  // Keyless OpenStreetMap Nominatim fallback when Google Places is unconfigured or rate-limited
  return findNearestFacilityViaNominatim(lat, lon);
}

async function queryOrsRoute(origin, dest, avoidPolygons, apiKey) {
  const body = {
    coordinates: [
      [origin.lon, origin.lat],
      [dest.longitude, dest.latitude],
    ],
  };
  if (avoidPolygons && avoidPolygons.length > 0) {
    body.options = {
      avoid_polygons: {
        type: 'MultiPolygon',
        coordinates: avoidPolygons.map((ring) => [ring]),
      },
    };
  }
  try {
    const response = await axios.post(ORS_DIRECTIONS_URL, body, {
      headers: { Authorization: apiKey, 'Content-Type': 'application/json' },
      timeout: REQUEST_TIMEOUT_MS,
    });
    const summary = response.data?.features?.[0]?.properties?.summary;
    if (!summary || !Number.isFinite(Number(summary.duration))) {
      return { routable: false, reason: 'no route returned by ORS' };
    }
    return {
      routable: true,
      durationMin: Number(summary.duration) / 60,
      distanceKm: Number(summary.distance || 0) / 1000,
    };
  } catch (err) {
    // ORS returns HTTP 404/400 with code 2009 ("Route could not be found") when
    // avoid_polygons completely sever every available path -- that's a true
    // topological cut-set, not a network failure.
    const orsCode = err.response?.data?.error?.code;
    if (orsCode === 2009 || err.response?.status === 404) {
      return { routable: false, isCutSet: true, reason: 'no alternate road route exists around blocked polygon(s)' };
    }
    throw err;
  }
}

async function computeViaOrs(origin, facility, incident, nearbyBlockers, apiKey) {
  const baseline = await queryOrsRoute(origin, facility, null, apiKey);
  if (!baseline.routable) {
    return { available: false, reason: `baseline route to ${facility.name} unavailable` };
  }

  const selfPoly = buildBlockingPolygonRing(Number(incident.centroid_latitude), Number(incident.centroid_longitude), 75);
  const singleBlocked = await queryOrsRoute(origin, facility, [selfPoly], apiKey);

  const allPolys = [
    selfPoly,
    ...nearbyBlockers.slice(0, MAX_COMPOUND_POLYGONS - 1).map((b) =>
      buildBlockingPolygonRing(Number(b.centroid_latitude), Number(b.centroid_longitude), 75)
    ),
  ];
  const compoundBlocked = nearbyBlockers.length > 0
    ? await queryOrsRoute(origin, facility, allPolys, apiKey)
    : singleBlocked;

  const isSingleCutSet = !singleBlocked.routable && Boolean(singleBlocked.isCutSet);
  const isCompoundCutSet = !compoundBlocked.routable && Boolean(compoundBlocked.isCutSet);
  const singleExtraMin = singleBlocked.routable ? Math.max(0, singleBlocked.durationMin - baseline.durationMin) : null;
  const compoundExtraMin = compoundBlocked.routable ? Math.max(0, compoundBlocked.durationMin - baseline.durationMin) : null;

  const effectiveExtraMin = compoundExtraMin ?? singleExtraMin ?? 0;
  const networkIsolationScore = isSingleCutSet || isCompoundCutSet
    ? 0.98
    : Math.max(0.15, Math.min(0.92, 0.2 + (effectiveExtraMin / DETOUR_SATURATION_MIN) * 0.72));

  const basisParts = [
    `OSM road routing (OpenRouteService) to nearest ${facility.type.replace(/_/g, ' ')} (${facility.name}, baseline ${baseline.durationMin.toFixed(1)} min)`,
  ];
  if (isSingleCutSet) {
    basisParts.push('TOPOLOGICAL CUT-SET: blocking this incident severs every drivable path to the facility');
  } else if (isCompoundCutSet) {
    basisParts.push(`COMPOUND CUT-SET: combined with ${nearbyBlockers.length} nearby open blocking incident(s), no drivable path remains`);
  } else if (compoundExtraMin !== null && nearbyBlockers.length > 0 && compoundExtraMin > (singleExtraMin || 0) + 1) {
    basisParts.push(`+${singleExtraMin.toFixed(1)} min single detour, escalating to +${compoundExtraMin.toFixed(1)} min combined with ${nearbyBlockers.length} nearby open blocking incident(s)`);
  } else {
    basisParts.push(`+${(singleExtraMin || 0).toFixed(1)} min emergency detour penalty`);
  }

  return {
    available: true,
    source: 'OpenRouteService (OpenStreetMap road graph, avoid_polygons)',
    facility,
    baselineMinutes: Number(baseline.durationMin.toFixed(1)),
    singleDetourExtraMinutes: singleExtraMin !== null ? Number(singleExtraMin.toFixed(1)) : null,
    compoundDetourExtraMinutes: compoundExtraMin !== null ? Number(compoundExtraMin.toFixed(1)) : null,
    isTopologicalCutSet: isSingleCutSet,
    isCompoundCutSet: !isSingleCutSet && isCompoundCutSet,
    compoundingIncidentIds: nearbyBlockers.map((b) => b.id).filter(Boolean),
    compoundingIncidentCount: nearbyBlockers.length,
    networkIsolationScore: Number(networkIsolationScore.toFixed(3)),
    basis: basisParts.join(' — '),
  };
}

/**
 * Pure route-corridor analyzer for OSRM alternative routes -- exported for
 * deterministic unit testing without live network calls.
 */
function analyzeOsrmCorridors(routes, incidentLat, incidentLon, nearbyBlockers, facility) {
  if (!Array.isArray(routes) || routes.length === 0) {
    return { available: false, reason: 'OSRM returned no routes' };
  }

  const baselineMin = Number(routes[0].duration) / 60;
  const selfHits = [];
  const blockerHitsByRoute = [];

  for (const route of routes) {
    const coords = route.geometry?.coordinates || [];
    const hitsSelf = minDistanceToPolylineMeters(incidentLat, incidentLon, coords) <= BLOCK_HIT_RADIUS_M;
    const hitBlockers = (nearbyBlockers || []).filter((b) => {
      const bLat = Number(b.centroid_latitude);
      const bLon = Number(b.centroid_longitude);
      return Number.isFinite(bLat) && Number.isFinite(bLon) &&
        minDistanceToPolylineMeters(bLat, bLon, coords) <= BLOCK_HIT_RADIUS_M;
    });
    selfHits.push(hitsSelf);
    blockerHitsByRoute.push(hitBlockers);
  }

  const primaryAffected = selfHits[0];
  // Find fastest alternative that avoids THIS incident
  const singleClearIdx = routes.findIndex((_, idx) => !selfHits[idx]);
  // Find fastest alternative that avoids THIS incident AND all nearby open blockers
  const compoundClearIdx = routes.findIndex((_, idx) => !selfHits[idx] && blockerHitsByRoute[idx].length === 0);

  const singleExtraMin = singleClearIdx >= 0
    ? Math.max(0, Number(routes[singleClearIdx].duration) / 60 - baselineMin)
    : null;
  const compoundExtraMin = compoundClearIdx >= 0
    ? Math.max(0, Number(routes[compoundClearIdx].duration) / 60 - baselineMin)
    : null;

  const isTopologicalCutSet = primaryAffected && singleClearIdx === -1;
  const isCompoundCutSet = !isTopologicalCutSet && compoundClearIdx === -1 && (nearbyBlockers || []).length > 0;

  // Collect IDs of other open incidents that actually intersect the returned
  // alternate corridors (making them genuine compounding blockers).
  const involvedIds = new Set();
  blockerHitsByRoute.forEach((hits) => hits.forEach((b) => { if (b.id) involvedIds.add(b.id); }));

  let networkIsolationScore;
  if (isTopologicalCutSet) {
    networkIsolationScore = 0.92;
  } else if (isCompoundCutSet) {
    networkIsolationScore = 0.95;
  } else if (!primaryAffected && involvedIds.size === 0) {
    networkIsolationScore = 0.22;
  } else {
    const delay = compoundExtraMin ?? singleExtraMin ?? 0;
    networkIsolationScore = Math.max(0.25, Math.min(0.88, 0.28 + (delay / DETOUR_SATURATION_MIN) * 0.6));
  }

  const facilityLabel = facility ? `${facility.type.replace(/_/g, ' ')} (${facility.name})` : 'nearest emergency facility';
  const basisParts = [
    `OSM road routing (OSRM, ${routes.length} corridor(s)) to ${facilityLabel}, baseline ${baselineMin.toFixed(1)} min`,
  ];
  if (isTopologicalCutSet) {
    basisParts.push('CORRIDOR CUT-SET: all OSRM routes pass through this blocked segment (no clear alternate corridor found)');
  } else if (isCompoundCutSet) {
    basisParts.push(`COMPOUND CUT-SET: single detour exists, but ${involvedIds.size} nearby open blocking incident(s) obstruct every alternate corridor`);
  } else if (compoundExtraMin !== null && involvedIds.size > 0 && compoundExtraMin > (singleExtraMin || 0) + 0.5) {
    basisParts.push(`+${(singleExtraMin || 0).toFixed(1)} min detour, rising to +${compoundExtraMin.toFixed(1)} min when avoiding ${involvedIds.size} nearby open blocker(s)`);
  } else if (primaryAffected) {
    basisParts.push(`+${(singleExtraMin || 0).toFixed(1)} min detour around blocked primary corridor`);
  } else {
    basisParts.push('primary emergency corridor remains clear (alternate local access available)');
  }

  return {
    available: true,
    source: 'OSRM (OpenStreetMap road network, alternative-corridor analysis)',
    facility,
    routesEvaluated: routes.length,
    baselineMinutes: Number(baselineMin.toFixed(1)),
    singleDetourExtraMinutes: singleExtraMin !== null ? Number(singleExtraMin.toFixed(1)) : null,
    compoundDetourExtraMinutes: compoundExtraMin !== null ? Number(compoundExtraMin.toFixed(1)) : null,
    isTopologicalCutSet,
    isCompoundCutSet,
    compoundingIncidentIds: Array.from(involvedIds),
    compoundingIncidentCount: involvedIds.size,
    networkIsolationScore: Number(networkIsolationScore.toFixed(3)),
    basis: basisParts.join(' — '),
  };
}

async function computeViaOsrm(origin, facility, incident, nearbyBlockers) {
  const url = `${OSRM_ROUTE_URL}/${origin.lon},${origin.lat};${facility.longitude},${facility.latitude}`;
  const response = await axios.get(url, {
    params: { alternatives: '3', overview: 'simplified', geometries: 'geojson' },
    timeout: REQUEST_TIMEOUT_MS,
  });
  if (response.data?.code !== 'Ok' || !Array.isArray(response.data?.routes)) {
    return { available: false, reason: `OSRM returned status ${response.data?.code || 'unknown'}` };
  }
  return analyzeOsrmCorridors(
    response.data.routes,
    Number(incident.centroid_latitude),
    Number(incident.centroid_longitude),
    nearbyBlockers,
    facility
  );
}

/**
 * Assess real road-network detour and compound cut-set isolation for an incident.
 *
 * @param {object} incident
 * @param {object} [options]
 * @param {Array<object>} [options.openBlockingIncidents] - other currently open
 *   route-blocking incidents (excluding this one) to evaluate compound isolation.
 * @param {object} [options.facility] - optional pre-resolved facility for tests.
 */
async function computeRoadNetworkIsolation(incident, options = {}) {
  const hazardTypeCode = incident?.hazard_type_code;
  if (!ROUTE_BLOCKING_HAZARDS.has(hazardTypeCode)) {
    return {
      available: false,
      applicable: false,
      reason: `road-network cut-set analysis applies to route-blocking hazards only, not "${hazardTypeCode}"`,
    };
  }

  const lat = Number(incident?.centroid_latitude);
  const lon = Number(incident?.centroid_longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) {
    return { available: false, applicable: true, reason: 'incident has no valid coordinates' };
  }

  const nearbyBlockers = (options.openBlockingIncidents || []).filter((other) => {
    if (!other || (incident.id && other.id === incident.id)) return false;
    if (!ROUTE_BLOCKING_HAZARDS.has(other.hazard_type_code)) return false;
    if (other.status === 'resolved') return false;
    const oLat = Number(other.centroid_latitude);
    const oLon = Number(other.centroid_longitude);
    if (!Number.isFinite(oLat) || !Number.isFinite(oLon)) return false;
    return haversineKm(lat, lon, oLat, oLon) <= COMPOUND_SEARCH_RADIUS_KM;
  });

  const cacheKey = `${lat.toFixed(4)},${lon.toFixed(4)},${nearbyBlockers.map((b) => b.id).sort().join('|')}`;
  const cached = routeCache.get(cacheKey);
  if (cached && !options.facility) return cached;

  try {
    const facility = options.facility || (await findNearestCriticalFacility(lat, lon));
    if (!facility) {
      return {
        available: false,
        applicable: true,
        reason: 'no hospital or fire station found within 12km to compute routed emergency detour against',
      };
    }

    // Place a representative local neighborhood origin 450m on the opposite
    // side of the blocked segment from the hospital so the route naturally
    // attempts to traverse the damaged corridor.
    const origin = offsetOpposite(lat, lon, facility.latitude, facility.longitude, 450);
    const orsKey = (process.env.OPENROUTESERVICE_API_KEY || '').trim();

    let result;
    if (orsKey) {
      try {
        result = await computeViaOrs(origin, facility, incident, nearbyBlockers, orsKey);
      } catch {
        result = await computeViaOsrm(origin, facility, incident, nearbyBlockers);
      }
    } else {
      result = await computeViaOsrm(origin, facility, incident, nearbyBlockers);
    }

    if (result?.available && !options.facility) {
      routeCache.set(cacheKey, result);
    }
    return { applicable: true, ...result };
  } catch (err) {
    return {
      available: false,
      applicable: true,
      reason: `road-network routing unavailable: ${err.message}`,
    };
  }
}

module.exports = {
  computeRoadNetworkIsolation,
  analyzeOsrmCorridors,
  ROUTE_BLOCKING_HAZARDS,
  BLOCK_HIT_RADIUS_M,
  DETOUR_SATURATION_MIN,
  FACILITY_SEARCH_RADIUS_M,
  COMPOUND_SEARCH_RADIUS_KM,
};
