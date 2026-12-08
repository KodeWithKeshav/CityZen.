/**
 * Redesigned disaster response-prioritisation engine -- replaces the civic
 * app's LocationPriorityService.calculateComprehensivePriority() 4-signal
 * blend with the 6 dimensions from the research proposal (section 7):
 * damage severity, evidence confidence, population impact, critical
 * infrastructure, accessibility/isolation, time & change.
 *
 * Each dimension is computed as { value, available, basis }. An
 * `available: false` dimension is EXCLUDED from the weighted sum and the
 * remaining dimensions' weights are renormalized to sum back to 1 -- an
 * incident's priority is never silently computed as if a missing dimension
 * were zero risk (proposal section 7's explicit caution).
 *
 * Deliberately does NOT use services/dynamicPriority/* (the Kalman
 * trend-filter forecasting engine, disconnected from this redesign for
 * now). `timeAndChange` below is a literal recency/trend-so-far signal,
 * never an extrapolated forecast.
 */

const { DIMENSION_WEIGHTS, getPriorityLevel, getBaselineSeverity } = require('./priorityConfig');
const { computeAccessibilityIsolation } = require('./accessibilityIndex');
const { computePopulationImpact } = require('./populationImpact');
const { computeCriticalInfrastructure } = require('./criticalInfrastructure');

// ~2 days: an engineering default for how quickly "time since last
// evidence" decays this dimension's score, not a fitted value.
const RECENCY_HALF_LIFE_HOURS = 48;

// A literal severity delta between the last two evidence readings, clamped
// so one noisy reading can't swing this dimension by more than +/-0.15 --
// descriptive, not a forecast/extrapolation (see module doc).
const MAX_TREND_ADJUSTMENT = 0.15;
const TREND_NOISE_FLOOR = 0.02;

/**
 * @param {object} incident - the incidents row being scored (may be a
 *   not-yet-persisted object for a brand-new incident).
 * @param {object} latestObservation - the observation row that triggered
 *   this recompute (verification_result, evidence_state,
 *   text_authenticity_score, integrity_flags, hazard_type_code).
 * @param {Array<object>} [evidenceLog] - this incident's
 *   incident_evidence_log rows, ascending by measured_at (empty for a
 *   brand-new incident).
 */
async function computePriority(incident, latestObservation, evidenceLog = []) {
  const dimensions = {
    severity: computeSeverityDimension(incident, latestObservation, evidenceLog),
    evidenceConfidence: computeEvidenceConfidenceDimension(latestObservation, evidenceLog),
    populationImpact: await computePopulationImpact(incident),
    criticalInfrastructure: await computeCriticalInfrastructure(incident),
    accessibilityIsolation: await computeAccessibilityIsolation(incident),
    timeAndChange: computeTimeAndChangeDimension(incident, evidenceLog),
  };

  let weightSum = 0;
  let scoreSum = 0;
  for (const [key, dim] of Object.entries(dimensions)) {
    if (!dim.available) continue;
    const w = DIMENSION_WEIGHTS[key] || 0;
    weightSum += w;
    scoreSum += w * dim.value;
  }
  const priorityScore = weightSum > 0 ? Math.max(0, Math.min(1, scoreSum / weightSum)) : 0;
  const priorityTier = getPriorityLevel(priorityScore);

  return {
    priorityScore,
    priorityTier,
    breakdown: {
      dimensions,
      weights: DIMENSION_WEIGHTS,
      renormalizedWeightSum: weightSum,
      method:
        'AHP-weighted sum over available dimensions only; dimensions marked unavailable are excluded and the remaining weights renormalized, never treated as zero risk.',
    },
  };
}

function computeSeverityDimension(incident, latestObservation, evidenceLog) {
  // Prefer a real measurement (geometry-derived or officer-entered) from
  // the evidence log over the hazard-type baseline.
  const latestMeasurement = evidenceLog.length ? evidenceLog[evidenceLog.length - 1] : null;
  if (latestMeasurement && Number.isFinite(Number(latestMeasurement.severity_x))) {
    return {
      value: Math.max(0, Math.min(1, Number(latestMeasurement.severity_x))),
      available: true,
      basis: `measured (source: ${latestMeasurement.source}, trust ${latestMeasurement.trust_weight})`,
    };
  }

  const hazardTypeCode = incident?.hazard_type_code || latestObservation?.hazard_type_code;
  if (!hazardTypeCode) {
    return { value: 0, available: false, basis: 'no hazard type known yet' };
  }
  const baseline = getBaselineSeverity(hazardTypeCode);
  const classificationConfidence = Number(latestObservation?.verification_result?.confidence);
  const confidenceFactor = Number.isFinite(classificationConfidence)
    ? Math.max(0.5, Math.min(1, classificationConfidence)) // never discount below 50%
    : 0.75; // no classification yet -- moderate, documented discount
  return {
    value: Math.max(0, Math.min(1, baseline * confidenceFactor)),
    available: true,
    basis: 'hazard-type baseline tier, confidence-weighted (no direct measurement yet)',
  };
}

function computeEvidenceConfidenceDimension(latestObservation, evidenceLog) {
  if (!latestObservation) return { value: 0, available: false, basis: 'no observation yet' };

  const modelConfidence = Number(latestObservation.verification_result?.confidence);
  const textAuthenticity = Number(latestObservation.text_authenticity_score);
  const integrityOk = !latestObservation.integrity_flags || latestObservation.integrity_flags.blocked !== true;
  // -1: the first reading establishes the incident, it isn't "corroboration"
  // of itself.
  const independentObservationCount = Math.max(0, (evidenceLog?.length || 0) - 1);

  const parts = [];
  if (Number.isFinite(modelConfidence)) parts.push(Math.max(0, Math.min(1, modelConfidence)));
  if (Number.isFinite(textAuthenticity)) parts.push(Math.max(0, Math.min(1, textAuthenticity)));
  if (!integrityOk) parts.push(0.1); // integrity check failed -- strongly discount, don't exclude

  if (parts.length === 0) {
    return { value: 0.5, available: true, basis: 'no verification signals yet -- neutral default' };
  }
  const base = parts.reduce((a, b) => a + b, 0) / parts.length;
  // Corroboration bonus: saturating curve, same shape as the civic engine's
  // vote-count scoring (1 - e^-n/k), capped so it can add at most +0.2.
  const corroborationBonus = 0.2 * (1 - Math.exp(-independentObservationCount / 2));
  return {
    value: Math.max(0, Math.min(1, base + corroborationBonus)),
    available: true,
    basis: `blend of model confidence / text authenticity / integrity check, +${corroborationBonus.toFixed(2)} corroboration bonus from ${independentObservationCount} independent observation(s)`,
  };
}

function computeTimeAndChangeDimension(incident, evidenceLog) {
  const lastObservedAt = incident?.last_observed_at ? new Date(incident.last_observed_at) : null;
  if (!lastObservedAt || Number.isNaN(lastObservedAt.getTime())) {
    return { value: 0.5, available: true, basis: 'new incident -- no recency history yet' };
  }
  const hoursSince = Math.max(0, (Date.now() - lastObservedAt.getTime()) / (1000 * 60 * 60));
  const recencyScore = Math.exp(-hoursSince / RECENCY_HALF_LIFE_HOURS);

  let trendNote = 'no prior reading to compare';
  let trendAdjustment = 0;
  if (evidenceLog.length >= 2) {
    const prev = Number(evidenceLog[evidenceLog.length - 2].severity_x);
    const latest = Number(evidenceLog[evidenceLog.length - 1].severity_x);
    if (Number.isFinite(prev) && Number.isFinite(latest)) {
      const delta = latest - prev;
      trendAdjustment = Math.max(-MAX_TREND_ADJUSTMENT, Math.min(MAX_TREND_ADJUSTMENT, delta));
      trendNote =
        delta > TREND_NOISE_FLOOR ? 'worsening since last evidence'
        : delta < -TREND_NOISE_FLOOR ? 'improving since last evidence'
        : 'stable since last evidence';
    }
  }
  return {
    value: Math.max(0, Math.min(1, recencyScore + trendAdjustment)),
    available: true,
    basis: `recency decay (half-life ${RECENCY_HALF_LIFE_HOURS}h) + observed trend: ${trendNote} (descriptive only -- not a forecast)`,
  };
}

module.exports = { computePriority, RECENCY_HALF_LIFE_HOURS, MAX_TREND_ADJUSTMENT, TREND_NOISE_FLOOR };
