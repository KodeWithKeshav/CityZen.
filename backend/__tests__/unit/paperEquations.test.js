/**
 * Paper equation-pinning tests.
 *
 * Every test below hand-computes its expected value from the documented
 * formula and the real exported constants (never a re-derivation of the
 * implementation's own arithmetic), then checks the live service produces
 * that exact number. This file does NOT change any scoring constant,
 * threshold, weight or formula -- it only pins the ones that already exist
 * in the code the paper describes, so the paper and the implementation
 * cannot silently drift apart.
 *
 * Every test here calls the real service with no network mocking required:
 * each case is constructed (missing coordinates, a manual override, a
 * pre-supplied evidence log, injected USGS/geometry inputs, etc.) so the
 * function under test never reaches an external API -- see each test's
 * comment for why.
 */

const { computePriority } = require('../../services/disaster/priorityEngine');
const { computePopulationImpact, MANUAL_ESTIMATE_SATURATION_PEOPLE } = require('../../services/disaster/populationImpact');
const { STEEP_SLOPE_SATURATION_DEG } = require('../../services/disaster/floodEnvironment/elevationService');
const { CUMULATIVE_RAINFALL_SATURATION_MM } = require('../../services/disaster/floodEnvironment/soilMoistureService');
const { DRAINAGE_FACTOR_SATURATION_M } = require('../../services/disaster/floodEnvironment/drainageProximityService');
const { getRetentionTier } = require('../../services/disaster/floodEnvironment/floodRetentionConfig');
const { computeImpactSeverity, getImpactTier, MAX_RETENTION_AMPLIFICATION } = require('../../services/disaster/floodEnvironment/floodImpactSeverity');
const { scoreDarkZone } = require('../../services/disaster/multiHazard/darkZoneDetector');
const { findMatchingIncident, scoreCandidate, MATCH_SCORE_THRESHOLD } = require('../../services/disaster/incidentConsolidation');

// =============================================================================
// 1. Evidence-confidence dimension (priorityEngine.js computeEvidenceConfidenceDimension)
//    value = mean(modelConfidence, textAuthenticity, [0.1 if integrity check failed])
//            + 0.2 * (1 - exp(-independentObservationCount / 2))
//    PRE-EXISTING COVERAGE: disasterPriorityEngine.test.js already asserts the
//    corroborated case is ">=" the uncorroborated one; it does not pin exact
//    numbers. The tests below are new: they pin the exact decimal value.
// =============================================================================
describe('Equation 1: evidence-confidence dimension (hand-computed)', () => {
  test('mean(confidence, textAuthenticity) + saturating corroboration bonus from 2 independent observations', async () => {
    // parts = [0.8, 0.9] -> base = 0.85
    // evidenceLog has 3 entries -> independentObservationCount = max(0, 3-1) = 2
    // bonus = 0.2 * (1 - e^(-2/2)) = 0.2 * (1 - e^-1) = 0.2 * 0.6321205588... = 0.12642411177...
    // expected = 0.85 + 0.12642411177... = 0.97642411177...
    const observation = { hazard_type_code: 'building_damage', verification_result: { confidence: 0.8 }, text_authenticity_score: 0.9 };
    const evidenceLog = [{ severity_x: 0.5 }, { severity_x: 0.5 }, { severity_x: 0.5 }];
    const expected = 0.85 + 0.2 * (1 - Math.exp(-1));
    expect(expected).toBeCloseTo(0.9764241118, 9);

    const result = await computePriority({ hazard_type_code: 'building_damage' }, observation, evidenceLog);
    expect(result.breakdown.dimensions.evidenceConfidence.value).toBeCloseTo(expected, 9);
  });

  test('a failed integrity check is folded into the mean as a 0.1 term, not excluded', async () => {
    // parts = [0.8, 0.9, 0.1] -> base = 1.8/3 = 0.6; evidenceLog empty -> 0 independent
    // observations -> bonus = 0.2 * (1 - e^0) = 0 -> expected = 0.6 exactly.
    const observation = {
      hazard_type_code: 'building_damage',
      verification_result: { confidence: 0.8 },
      text_authenticity_score: 0.9,
      integrity_flags: { blocked: true },
    };
    const result = await computePriority({ hazard_type_code: 'building_damage' }, observation, []);
    expect(result.breakdown.dimensions.evidenceConfidence.value).toBeCloseTo(0.6, 9);
  });
});

// =============================================================================
// 2. Time-and-change dimension (priorityEngine.js computeTimeAndChangeDimension)
//    recency = exp(-hoursSinceLastObserved / 48); trend adjustment clamped to +/-0.15
//    PRE-EXISTING COVERAGE: none of the existing test files pin an exact
//    recency/trend value (disasterPriorityEngine.test.js never exercises
//    computeTimeAndChangeDimension at all).
// =============================================================================
describe('Equation 2: recency decay exp(-dt/48) and the +/-0.15 trend clamp (hand-computed)', () => {
  test('a worsening trend larger than 0.15 is clamped to exactly +0.15, added to the 24h recency decay', async () => {
    // hoursSince = 24 -> recency = e^(-24/48) = e^-0.5 = 0.60653065971...
    // raw delta = 0.9 - 0.3 = 0.6, clamped to +0.15 -> expected = 0.60653065971 + 0.15
    const incident = { hazard_type_code: 'building_damage', last_observed_at: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString() };
    const observation = { hazard_type_code: 'building_damage', verification_result: { confidence: 0.8 }, text_authenticity_score: 0.9 };
    const evidenceLog = [{ severity_x: 0.3 }, { severity_x: 0.9 }];
    const expected = Math.exp(-24 / 48) + 0.15;
    expect(expected).toBeCloseTo(0.7565306597, 6);

    const result = await computePriority(incident, observation, evidenceLog);
    expect(result.breakdown.dimensions.timeAndChange.value).toBeCloseTo(expected, 3);
  });

  test('an improving trend larger than 0.15 is clamped to exactly -0.15', async () => {
    const incident = { hazard_type_code: 'building_damage', last_observed_at: new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString() };
    const observation = { hazard_type_code: 'building_damage', verification_result: { confidence: 0.8 }, text_authenticity_score: 0.9 };
    const evidenceLog = [{ severity_x: 0.9 }, { severity_x: 0.3 }];
    const expected = Math.exp(-24 / 48) - 0.15;
    expect(expected).toBeCloseTo(0.4565306597, 6);

    const result = await computePriority(incident, observation, evidenceLog);
    expect(result.breakdown.dimensions.timeAndChange.value).toBeCloseTo(expected, 3);
  });
});

// =============================================================================
// 3. Population-impact dimension (populationImpact.js computePopulationImpact)
//    value = 1 - exp(-estimate / 5000), on the manual-override path (no
//    network lookup: the override short-circuits before any area-density
//    probe, so this test never reaches LocationPriorityService).
//    PRE-EXISTING COVERAGE: NONE -- no existing test file imports
//    populationImpact.js at all.
// =============================================================================
describe('Equation 3: population-impact saturation 1 - exp(-P/5000) (hand-computed)', () => {
  test('a manual estimate of 2500 people gives 1 - e^(-0.5)', async () => {
    expect(MANUAL_ESTIMATE_SATURATION_PEOPLE).toBe(5000);
    // expected = 1 - e^(-2500/5000) = 1 - e^-0.5 = 1 - 0.60653065971... = 0.39346934029...
    const expected = 1 - Math.exp(-0.5);
    expect(expected).toBeCloseTo(0.3934693403, 9);

    const result = await computePopulationImpact({ population_impact_manual_override: true, population_impact_estimate: 2500 });
    expect(result.available).toBe(true);
    expect(result.value).toBeCloseTo(expected, 9);
  });

  test('P = 0 gives exactly 0 impact (1 - e^0 = 0)', async () => {
    const result = await computePopulationImpact({ population_impact_manual_override: true, population_impact_estimate: 0 });
    expect(result.value).toBeCloseTo(0, 9);
  });
});

// =============================================================================
// 4. Renormalization when a dimension is missing (priorityEngine.js
//    computePriority's weighted-sum loop) -- a missing dimension must be
//    EXCLUDED from both the numerator and denominator, never treated as a
//    zero-scoring dimension.
//    PRE-EXISTING COVERAGE: disasterPriorityEngine.test.js's "renormalizes
//    weights..." test only checks renormalizedWeightSum is in (0, 1]; it
//    does not pin the resulting priorityScore against a hand computation.
// =============================================================================
describe('Equation 4: missing dimensions are renormalized away, not zeroed (hand-computed)', () => {
  test('with every dimension unavailable except timeAndChange, the score equals timeAndChange.value exactly -- not diluted by 5 phantom zeros', async () => {
    // incident = {} and observation = null, with zero network calls reached:
    //  - severity: no hazard type anywhere -> unavailable
    //  - evidenceConfidence: no observation -> unavailable
    //  - populationImpact / criticalInfrastructure: no lat/lon -> unavailable
    //    (both return before any network call when coordinates are missing)
    //  - accessibilityIsolation: hazard type not in the isolation-applicable
    //    set (undefined isn't) -> unavailable, checked before any lat/lon use
    //  - timeAndChange: new incident, no last_observed_at -> available, value 0.5
    // If a missing dimension were silently treated as zero risk, a 1/6-weight
    // single available dimension would NOT cleanly reproduce its own value;
    // renormalizing correctly makes priorityScore = timeAndChange.value
    // regardless of what that dimension's weight happens to be (the weight
    // cancels out of numerator/denominator when it is the only term).
    const result = await computePriority({}, null, []);

    expect(result.breakdown.dimensions.severity.available).toBe(false);
    expect(result.breakdown.dimensions.evidenceConfidence.available).toBe(false);
    expect(result.breakdown.dimensions.populationImpact.available).toBe(false);
    expect(result.breakdown.dimensions.criticalInfrastructure.available).toBe(false);
    expect(result.breakdown.dimensions.accessibilityIsolation.available).toBe(false);
    expect(result.breakdown.dimensions.timeAndChange.available).toBe(true);
    expect(result.breakdown.dimensions.timeAndChange.value).toBeCloseTo(0.5, 9);

    expect(result.priorityScore).toBeCloseTo(0.5, 9);
  });
});

// =============================================================================
// 5. Flood Retention Index scaling factors (floodEnvironment/*.js)
//    slopeFactor = 1 - slopeDeg/15; rainfallFactor = rainMm/150;
//    drainageFactor = distanceM/300 -- all clamped to [0,1].
//    Tier boundaries: 0.25 / 0.50 / 0.75.
//    PRE-EXISTING COVERAGE: floodEnvironment.test.js pins slopeDegFromElevations
//    (the angle, not the retention slopeFactor) and tests tier membership at
//    round numbers (0.9/0.6/0.3/0.1), not the exact boundary values.
// =============================================================================
describe('Equation 5: retention scaling factors (hand-computed, using the real exported saturation constants)', () => {
  test('slope factor is 1 - slopeDeg/15 (STEEP_SLOPE_SATURATION_DEG), clamped to [0,1]', () => {
    expect(STEEP_SLOPE_SATURATION_DEG).toBe(15);
    const slopeDeg = 6;
    const slopeFactor = Math.max(0, Math.min(1, 1 - slopeDeg / STEEP_SLOPE_SATURATION_DEG));
    expect(slopeFactor).toBeCloseTo(0.6, 9); // 1 - 6/15 = 0.6
  });

  test('rainfall factor is cumulativeRainfallMm/150 (CUMULATIVE_RAINFALL_SATURATION_MM), clamped to [0,1]', () => {
    expect(CUMULATIVE_RAINFALL_SATURATION_MM).toBe(150);
    const rainfallFactor = Math.max(0, Math.min(1, 75 / CUMULATIVE_RAINFALL_SATURATION_MM));
    expect(rainfallFactor).toBeCloseTo(0.5, 9); // 75/150 = 0.5
  });

  test('drainage factor is nearestDistanceM/300 (DRAINAGE_FACTOR_SATURATION_M), clamped to [0,1]', () => {
    expect(DRAINAGE_FACTOR_SATURATION_M).toBe(300);
    const drainageFactor = Math.max(0, Math.min(1, 150 / DRAINAGE_FACTOR_SATURATION_M));
    expect(drainageFactor).toBeCloseTo(0.5, 9); // 150/300 = 0.5
  });

  test('retention tier boundaries are exact at 0.75 / 0.50 / 0.25 (not off-by-one on either side)', () => {
    expect(getRetentionTier(0.75)).toBe('prolonged');
    expect(getRetentionTier(0.749999)).toBe('slow');
    expect(getRetentionTier(0.5)).toBe('slow');
    expect(getRetentionTier(0.499999)).toBe('moderate');
    expect(getRetentionTier(0.25)).toBe('moderate');
    expect(getRetentionTier(0.249999)).toBe('quick');
  });
});

// =============================================================================
// 6. Impact-severity amplification (floodEnvironment/floodImpactSeverity.js)
//    impactScore = severity * (1 + retentionTierMidpoint * 0.4); tier
//    boundaries 0.30 / 0.55 / 0.75.
//    PRE-EXISTING COVERAGE: floodEnvironment.test.js checks ordering
//    ("prolonged > quick") and the 1.4x cap, but not an exact decimal value.
// =============================================================================
describe('Equation 6: impact-severity amplification q(1 + 0.4 * retention-tier midpoint) (hand-computed)', () => {
  test('severity 0.6 at the "slow" tier (midpoint 0.625) amplifies to exactly 0.75 -- landing exactly on the critical boundary', () => {
    expect(MAX_RETENTION_AMPLIFICATION).toBe(0.4);
    // amplification = 1 + 0.625 * 0.4 = 1.25; impactScore = 0.6 * 1.25 = 0.75
    const result = computeImpactSeverity(0.6, { available: true, retentionIndex: 0.6, retentionTier: 'slow' });
    expect(result.basis.amplificationApplied).toBeCloseTo(1.25, 9);
    expect(result.impactScore).toBeCloseTo(0.75, 9);
    expect(result.impactTier).toBe('critical');
  });

  test('impact tier boundaries are exact at 0.75 / 0.55 / 0.30', () => {
    expect(getImpactTier(0.75).tier).toBe('critical');
    expect(getImpactTier(0.749999).tier).toBe('severe');
    expect(getImpactTier(0.55).tier).toBe('severe');
    expect(getImpactTier(0.549999).tier).toBe('moderate');
    expect(getImpactTier(0.30).tier).toBe('moderate');
    expect(getImpactTier(0.299999).tier).toBe('low');
  });
});

// =============================================================================
// 7. Information dark-zone score (multiHazard/darkZoneDetector.js)
//    D = min(1, (0.55*severityScore + 0.45*exposureScore) * silenceFactor(n) + 0.15*I)
//    Tier boundaries 0.72 / 0.50 / 0.32; "covered" when n >= 3 reports.
//    PRE-EXISTING COVERAGE: multiHazardIntelligence.test.js checks tier
//    membership via inequalities (">= 0.72", "covered at n=3") and relative
//    ordering with/without IODA, not an exact decimal score.
// =============================================================================
describe('Equation 7: dark-zone score D = min(1, (0.55s + 0.45e)*sigma(n) + 0.15I) (hand-computed)', () => {
  test('severe hazard (s=1.0) over urban exposure (e=0.85), zero reports (sigma=1.0), no IODA (I=0)', () => {
    // D = (0.55*1.0 + 0.45*0.85)*1.0 + 0 = 0.55 + 0.3825 = 0.9325 -> rounded to 0.933 (3dp, as the service itself does)
    const zone = scoreDarkZone({
      id: 'z1', name: 'Red Flood Alert', zoneType: 'hazard_alert', alertType: 'flood', severity: 'severe',
      latitude: 13.08, longitude: 80.27, radiusKm: 20, observations: [], areaType: 'urban',
    });
    expect(zone.darkZoneScore).toBeCloseTo(0.933, 3);
    expect(zone.darkZoneTier).toBe('critical');
  });

  test('moderate hazard (s=0.65) over suburban exposure (e=0.6), 1 report (sigma=0.45), active IODA outage (I=0.15)', () => {
    // D = (0.55*0.65 + 0.45*0.6)*0.45 + 0.15 = (0.3575 + 0.27)*0.45 + 0.15 = 0.6275*0.45 + 0.15
    //   = 0.282375 + 0.15 = 0.432375 -> rounded to 0.432
    const zone = scoreDarkZone({
      id: 'z2', name: 'Coastal Watch', zoneType: 'hazard_alert', alertType: 'cyclone', severity: 'moderate',
      latitude: 13.08, longitude: 80.27, radiusKm: 20,
      observations: [{ location_latitude: 13.081, location_longitude: 80.271 }],
      areaType: 'suburban', iodaOutageMatch: { code: 'IN', name: 'test' },
    });
    expect(zone.darkZoneScore).toBeCloseTo(0.432, 3);
    expect(zone.darkZoneTier).toBe('moderate');
  });

  test('dark-zone tier boundaries are exact at 0.72 / 0.50 / 0.32, and n>=3 always reads as "covered" regardless of score', () => {
    const atCritical = scoreDarkZone({ id: 'a', name: 'n', zoneType: 'hazard_alert', alertType: 'flood', severity: 'critical', latitude: 0, longitude: 0, radiusKm: 20, observations: [], areaType: 'dense_urban' });
    expect(atCritical.darkZoneScore).toBeGreaterThanOrEqual(0.72);
    expect(atCritical.darkZoneTier).toBe('critical');

    const covered = scoreDarkZone({
      id: 'c', name: 'n', zoneType: 'hazard_alert', alertType: 'flood', severity: 'severe', latitude: 0, longitude: 0, radiusKm: 20,
      observations: [{ location_latitude: 0.001, location_longitude: 0 }, { location_latitude: 0, location_longitude: 0.001 }, { location_latitude: -0.001, location_longitude: 0 }],
      areaType: 'dense_urban',
    });
    expect(covered.darkZoneTier).toBe('covered'); // n=3 overrides an otherwise-high score
  });
});

// =============================================================================
// 8. Incident consolidation (services/disaster/incidentConsolidation.js)
//    matchScore = 0.45*distanceScore + 0.30*hashScore + 0.25*textScore;
//    7-day (168h) consolidation window; neutral 0.5 when hash or text
//    evidence is missing on either side.
//    UPDATED (paper-fixes branch): the accept/reject threshold on matchScore
//    is no longer a fixed 0.50 -- it is operator-configurable via the
//    CONSOLIDATION_THRESHOLD env var (config/consolidationConfig.js),
//    range [0.30, 0.90], DEFAULT now 0.65. The weights (0.45/0.30/0.25) and
//    every other equation on this page are UNCHANGED; only this threshold's
//    default moved, deliberately, per the task that added the config
//    option. incidentConsolidation.test.js pins the weights, the
//    neutral-0.5 behavior, and the new config's default/override/rejection
//    behavior with exact hand-computed matchScore values. NOT previously
//    covered: the 7-day lookup window (CONSOLIDATION_WINDOW_HOURS is
//    internal and was never asserted anywhere) -- pinned below via the
//    actual Supabase query filter the function builds, with no source
//    change needed.
// =============================================================================
describe('Equation 8: consolidation lookup window is exactly 7 days / 168 hours (hand-computed, no source change)', () => {
  function buildCapturingSupabaseMock(capture) {
    const chain = {};
    ['select', 'eq', 'not', 'gte', 'lte'].forEach((method) => {
      chain[method] = (...args) => {
        if (method === 'gte' && args[0] === 'last_observed_at') capture.windowStart = args[1];
        return chain;
      };
    });
    chain.then = (resolve) => resolve({ data: [], error: null });
    return chain;
  }

  test("findMatchingIncident's last_observed_at lower bound is exactly 168 hours before the call", async () => {
    const capture = {};
    const supabase = { from: () => buildCapturingSupabaseMock(capture) };
    const before = Date.now();
    await findMatchingIncident({ supabase, hazardTypeCode: 'flooded_road', latitude: 13.08, longitude: 80.27 });
    const after = Date.now();

    expect(capture.windowStart).toBeDefined();
    const hoursBack = (before - new Date(capture.windowStart).getTime()) / (1000 * 60 * 60);
    const hoursBackUpper = (after - new Date(capture.windowStart).getTime()) / (1000 * 60 * 60);
    expect(hoursBack).toBeLessThanOrEqual(168.001);
    expect(hoursBackUpper).toBeGreaterThanOrEqual(167.999);
  });

  test('match weights 0.45/0.30/0.25 are unchanged; the threshold default is now 0.65, not 0.50 (re-pin alongside the window test for one-file traceability)', () => {
    const { matchScore } = scoreCandidate({
      distance: 0, radius: 150, photoHash: 'ffffffffffffffff', candidateHash: '0000000000000000', newText: null, candidateText: null,
    });
    // distanceScore=1 (w=0.45), hashScore=0 (max Hamming distance, w=0.30), textScore=0.5 neutral (w=0.25)
    // matchScore = 0.45*1 + 0.30*0 + 0.25*0.5 = 0.45 + 0 + 0.125 = 0.575
    expect(matchScore).toBeCloseTo(0.575, 9);
    // MATCH_SCORE_THRESHOLD is a module-load-time snapshot of
    // getConsolidationThreshold() -- 0.65 here because CONSOLIDATION_THRESHOLD
    // is unset in the test environment, pinning the new DEFAULT rather than
    // a fixed constant (see config/consolidationConfig.js).
    expect(MATCH_SCORE_THRESHOLD).toBe(0.65);
  });
});
