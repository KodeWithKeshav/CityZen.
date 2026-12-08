/**
 * Feature #5: Cascading Landslide / Slope-Instability Trigger (NASA LHASA
 * methodology) + Pavement Subgrade Washout Acceleration (for potholes &
 * flooded roads).
 *
 * Reuses the exact authoritative datasets already wired in floodEnvironment/*
 * (NASA SRTM local slope + NASA POWER root-zone soil wetness & 14d rainfall +
 * Open-Meteo 48h heavy rain + USGS nearby earthquake), requiring ZERO paid keys:
 *
 *  - Mode A (Landslide / Slope-Failure Trigger -- physical dual of Flood
 *    Retention): flat wet ground retains floodwater; STEEP wet ground fails!
 *    Applies NASA LHASA (Kirschbaum & Stanley 2018) decision-tree logic:
 *    antecedent moisture/rain loading x slope gradient + seismic shaking boost
 *    for `blocked_road_debris`, `bridge_damage`, `fallen_tree`,
 *    `building_damage`, `flooded_road`. Warns field crews not to work blindly
 *    at the toe of an unstable saturated slope.
 *
 *  - Mode B (Pavement Subgrade Washout / Rapid Pothole Progression): tailored
 *    for `pothole` and `flooded_road` complaints. Combines physical geometry
 *    (depth/area when available from potholeGeometry.js) + NASA POWER subgrade
 *    wetness (GWETROOT) + Open-Meteo incoming heavy rain + local retention
 *    tier to flag rapid pavement undermining / sinkhole washout risk.
 *
 * Never throws; always returns explicit `{ available, mode, riskTier, basis }`.
 */

const LANDSLIDE_HAZARDS = new Set([
  'blocked_road_debris',
  'bridge_damage',
  'fallen_tree',
  'building_damage',
  'flooded_road',
  'waterlogged_area',
  'public_facility_damage',
]);

const WASHOUT_HAZARDS = new Set(['pothole', 'flooded_road']);

// Documented physical/engineering thresholds inspired by NASA LHASA global
// slope susceptibility bands (moderate >= 10 deg, high >= 18 deg, very steep >= 28 deg).
const SLOPE_MODERATE_DEG = 10;
const SLOPE_HIGH_DEG = 18;
const SLOPE_VERY_STEEP_DEG = 28;

function scoreToTier(score) {
  if (!Number.isFinite(score)) return null;
  if (score >= 0.75) return 'critical';
  if (score >= 0.52) return 'high';
  if (score >= 0.30) return 'moderate';
  return 'low';
}

/**
 * Assess cascading landslide / slope-failure susceptibility from already-
 * fetched NASA SRTM, NASA POWER, Open-Meteo, and USGS signals.
 */
function assessLandslideTrigger({ hazardTypeCode, slopeDeg, rootWetness, cumulativeRainfallMm, isHeavyRainExpected, nearbyQuakeMmi }) {
  const s = Number(slopeDeg);
  const w = Number(rootWetness);
  const r = Number(cumulativeRainfallMm);
  const hasSlope = Number.isFinite(s);
  const hasWetness = Number.isFinite(w);
  const hasRain = Number.isFinite(r);

  if (!hasSlope && !hasWetness && !hasRain) {
    return { available: false, reason: 'NASA SRTM slope and NASA POWER soil/rainfall inputs both unavailable' };
  }

  // Slope susceptibility factor [0, 1]
  let slopeFactor = 0;
  if (hasSlope) {
    if (s >= SLOPE_VERY_STEEP_DEG) slopeFactor = 1.0;
    else if (s >= SLOPE_HIGH_DEG) slopeFactor = 0.7 + ((s - SLOPE_HIGH_DEG) / (SLOPE_VERY_STEEP_DEG - SLOPE_HIGH_DEG)) * 0.3;
    else if (s >= SLOPE_MODERATE_DEG) slopeFactor = 0.35 + ((s - SLOPE_MODERATE_DEG) / (SLOPE_HIGH_DEG - SLOPE_MODERATE_DEG)) * 0.35;
    else slopeFactor = (s / SLOPE_MODERATE_DEG) * 0.25;
  }

  // Antecedent hydrological loading factor [0, 1]
  const wetnessComponent = hasWetness ? Math.max(0, Math.min(1, w)) : null;
  const rainComponent = hasRain ? Math.max(0, Math.min(1, r / 150)) : null;
  const forecastBoost = isHeavyRainExpected ? 0.15 : 0;

  let hydroFactor = 0;
  if (wetnessComponent !== null && rainComponent !== null) {
    hydroFactor = Math.min(1, 0.6 * wetnessComponent + 0.4 * rainComponent + forecastBoost);
  } else if (wetnessComponent !== null) {
    hydroFactor = Math.min(1, wetnessComponent + forecastBoost);
  } else if (rainComponent !== null) {
    hydroFactor = Math.min(1, rainComponent + forecastBoost);
  }

  // Seismic destabilization boost: recent shaking >= MMI 4.5 on a slope
  const seismicMmi = Number(nearbyQuakeMmi);
  const seismicBoost = Number.isFinite(seismicMmi) && seismicMmi >= 4.5 && (!hasSlope || s >= 8)
    ? Math.min(0.28, (seismicMmi - 4.0) * 0.08)
    : 0;

  // Multiplicative-additive LHASA logic: flat ground (slope < 5 deg) cannot
  // produce a hillslope landslide even when saturated (it floods instead).
  let riskScore;
  if (hasSlope && s < 5) {
    riskScore = Math.min(0.18, slopeFactor * 0.5 + seismicBoost * 0.3);
  } else if (hasSlope) {
    riskScore = Math.min(1, slopeFactor * (0.45 + 0.55 * hydroFactor) + seismicBoost);
  } else {
    // Slope missing -- cap score conservatively and note uncertainty.
    riskScore = Math.min(0.55, hydroFactor * 0.5 + seismicBoost);
  }

  const riskTier = scoreToTier(riskScore);
  const responderSafetyWarning = riskTier === 'high' || riskTier === 'critical';

  const parts = [];
  if (hasSlope) parts.push(`SRTM slope ${s.toFixed(1)}°`);
  else parts.push('SRTM slope unavailable');
  if (hasWetness) parts.push(`NASA POWER soil saturation ${(w * 100).toFixed(0)}%`);
  if (hasRain) parts.push(`14d rainfall ${r.toFixed(1)}mm`);
  if (isHeavyRainExpected) parts.push('heavy rain forecast in 48h');
  if (seismicBoost > 0) parts.push(`recent seismic shaking MMI ${seismicMmi.toFixed(1)}`);

  let advisory = 'Low hillslope failure susceptibility on current terrain.';
  if (riskTier === 'critical') {
    advisory = 'CRITICAL SLOPE-FAILURE RISK: steep saturated terrain — do NOT deploy debris-clearing crews at slope toe without geotechnical clearance.';
  } else if (riskTier === 'high') {
    advisory = 'HIGH LANDSLIDE TRIGGER RISK: elevated slope + wet soil/rain — monitor uphill embankment for secondary slide or road washout.';
  } else if (riskTier === 'moderate') {
    advisory = 'Moderate hillslope instability — watch for embankment slumping or culvert washout if rainfall persists.';
  }

  return {
    available: true,
    mode: 'landslide',
    hazardTypeCode,
    riskScore: Number(riskScore.toFixed(3)),
    riskTier,
    responderSafetyWarning,
    advisory,
    inputs: {
      slopeDeg: hasSlope ? Number(s.toFixed(2)) : null,
      rootWetness: hasWetness ? Number(w.toFixed(3)) : null,
      cumulativeRainfallMm: hasRain ? Number(r.toFixed(1)) : null,
      isHeavyRainExpected: Boolean(isHeavyRainExpected),
      seismicMmi: Number.isFinite(seismicMmi) ? Number(seismicMmi.toFixed(1)) : null,
    },
    basis: `NASA LHASA slope-wetness trigger (${parts.join(', ')}) — ${advisory}`,
  };
}

/**
 * Assess pavement-subgrade washout / rapid pothole expansion risk for potholes
 * and flooded roads, combining pothole geometry (if measured) + NASA POWER
 * soil saturation + Open-Meteo 48h heavy rain + local retention tier.
 */
function assessPavementWashout({ hazardTypeCode, rootWetness, cumulativeRainfallMm, isHeavyRainExpected, retentionTier, geometry }) {
  const w = Number(rootWetness);
  const r = Number(cumulativeRainfallMm);
  const hasWetness = Number.isFinite(w);
  const hasRain = Number.isFinite(r);

  if (!hasWetness && !hasRain && !isHeavyRainExpected) {
    return { available: false, reason: 'no hydrological/weather inputs available to evaluate pavement washout risk' };
  }

  const wetnessScore = hasWetness ? Math.max(0, Math.min(1, w)) : 0.4;
  const rainScore = hasRain ? Math.max(0, Math.min(1, r / 120)) : 0.3;
  const forecastBoost = isHeavyRainExpected ? 0.22 : 0;
  const retentionBoost = retentionTier === 'prolonged' ? 0.16 : retentionTier === 'slow' ? 0.10 : 0;

  // If geometry was measured on a pothole, deeper potholes infiltrate base
  // course water far faster (>8cm depth = exposed base layer).
  const depthCm = Number(geometry?.result?.depthCm ?? geometry?.depthCm);
  const areaCm2 = Number(geometry?.result?.areaCm2 ?? geometry?.areaCm2);
  const geometryBoost = Number.isFinite(depthCm)
    ? Math.min(0.22, (depthCm / 12) * 0.22)
    : 0;

  const washoutScore = Math.max(
    0,
    Math.min(1, 0.42 * wetnessScore + 0.28 * rainScore + forecastBoost + retentionBoost + geometryBoost)
  );
  const riskTier = scoreToTier(washoutScore);

  const details = [];
  if (hasWetness) details.push(`subgrade wetness ${(w * 100).toFixed(0)}% (NASA POWER)`);
  if (hasRain) details.push(`14d rainfall ${r.toFixed(1)}mm`);
  if (isHeavyRainExpected) details.push('heavy rain forecast in next 48h (Open-Meteo)');
  if (retentionTier) details.push(`drainage retention "${retentionTier}"`);
  if (Number.isFinite(depthCm)) details.push(`measured pothole depth ${depthCm.toFixed(1)}cm`);

  let advisory = 'Low near-term pavement washout acceleration.';
  if (riskTier === 'critical') {
    advisory = 'CRITICAL PAVEMENT WASHOUT RISK: saturated subgrade + incoming rain — high probability of rapid crater expansion, concealed water-filled hazard, or base-layer collapse.';
  } else if (riskTier === 'high') {
    advisory = 'HIGH WASHOUT ACCELERATION: water infiltration under pavement likely to rapidly widen pothole / undermine roadbed; prioritize temporary patching or barricade.';
  } else if (riskTier === 'moderate') {
    advisory = 'Moderate water-infiltration pavement degradation expected under wet conditions.';
  }

  return {
    available: true,
    mode: 'pavement_washout',
    hazardTypeCode,
    riskScore: Number(washoutScore.toFixed(3)),
    riskTier,
    responderSafetyWarning: riskTier === 'high' || riskTier === 'critical',
    advisory,
    inputs: {
      rootWetness: hasWetness ? Number(w.toFixed(3)) : null,
      cumulativeRainfallMm: hasRain ? Number(r.toFixed(1)) : null,
      isHeavyRainExpected: Boolean(isHeavyRainExpected),
      retentionTier: retentionTier || null,
      potholeDepthCm: Number.isFinite(depthCm) ? Number(depthCm.toFixed(1)) : null,
      potholeAreaCm2: Number.isFinite(areaCm2) ? Number(areaCm2.toFixed(0)) : null,
    },
    basis: `Subgrade washout assessment (${details.join(', ')}) — ${advisory}`,
  };
}

/**
 * Unified Feature #5 entry point: selects Pavement Washout for potholes,
 * Landslide Trigger for slope-sensitive hazards, and evaluates BOTH for
 * `flooded_road` (picking the higher-risk active threat while keeping both
 * raw signals transparent!).
 */
function assessLandslideOrWashout(params) {
  const { hazardTypeCode } = params || {};
  if (hazardTypeCode === 'pothole') {
    return assessPavementWashout(params);
  }
  if (hazardTypeCode === 'flooded_road') {
    const landslide = assessLandslideTrigger(params);
    const washout = assessPavementWashout(params);
    if (!landslide.available && !washout.available) {
      return { available: false, reason: landslide.reason || washout.reason };
    }
    const primary = landslide.available && (!washout.available || landslide.riskScore >= washout.riskScore)
      ? landslide
      : washout;
    return {
      ...primary,
      secondaryAssessment: primary === landslide ? (washout.available ? washout : null) : (landslide.available ? landslide : null),
    };
  }
  if (LANDSLIDE_HAZARDS.has(hazardTypeCode)) {
    return assessLandslideTrigger(params);
  }
  return {
    available: false,
    applicable: false,
    reason: `slope/washout assessment not applicable to "${hazardTypeCode}"`,
  };
}

module.exports = {
  assessLandslideOrWashout,
  assessLandslideTrigger,
  assessPavementWashout,
  LANDSLIDE_HAZARDS,
  WASHOUT_HAZARDS,
  SLOPE_MODERATE_DEG,
  SLOPE_HIGH_DEG,
  SLOPE_VERY_STEEP_DEG,
};

