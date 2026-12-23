const {
  scoreCandidate,
  getConsolidationRadius,
  findMatchingIncident,
  MATCH_SCORE_THRESHOLD,
  DEFAULT_CONSOLIDATION_RADIUS_M,
  getConsolidationThreshold,
  DEFAULT_CONSOLIDATION_THRESHOLD,
  MIN_CONSOLIDATION_THRESHOLD,
  MAX_CONSOLIDATION_THRESHOLD,
} = require('../../services/disaster/incidentConsolidation');
const { textSimilarity } = require('../../services/disaster/textSimilarity');

const EARTH_RADIUS_M = 6371000; // same constant incidentConsolidation.js's haversineMeters uses

// A pure-latitude offset so the haversine great-circle distance between the
// two points is EXACTLY `distanceMeters` (to floating-point precision): with
// dLon=0, haversine's `a` reduces to sin(dLat/2)^2, so distance = R * dLat
// exactly, not an approximation.
function latOffsetDegreesForDistance(distanceMeters) {
  const dLatRad = distanceMeters / EARTH_RADIUS_M;
  return (dLatRad * 180) / Math.PI;
}

// A minimal thenable supabase chain: every chain method is a no-op that
// returns the same chain, and awaiting it resolves to canned data keyed by
// table name -- enough to drive findMatchingIncident's three `.from()`
// calls (incidents / observations / incident_evidence_log) without a real
// database.
function buildMockSupabase({ incidentsData }) {
  return {
    from(table) {
      const chain = {};
      ['select', 'eq', 'not', 'gte', 'lte', 'in', 'order'].forEach((method) => {
        chain[method] = () => chain;
      });
      chain.then = (resolve) => {
        if (table === 'incidents') return resolve({ data: incidentsData, error: null });
        return resolve({ data: [], error: null });
      };
      return chain;
    },
  };
}

describe('incidentConsolidation.getConsolidationRadius', () => {
  test('a diffuse hazard (flooded_road) gets a wider radius than a point hazard (fallen_tree)', () => {
    expect(getConsolidationRadius('flooded_road')).toBeGreaterThan(getConsolidationRadius('fallen_tree'));
  });

  test('an unknown hazard type falls back to the default radius', () => {
    expect(getConsolidationRadius('something_unseeded')).toBe(DEFAULT_CONSOLIDATION_RADIUS_M);
  });
});

describe('incidentConsolidation.scoreCandidate', () => {
  test('a candidate at distance 0 with an identical hash and identical text scores near 1', () => {
    const { matchScore } = scoreCandidate({
      distance: 0,
      radius: 150,
      photoHash: 'ffffffffffffffff',
      candidateHash: 'ffffffffffffffff',
      newText: 'flooding on main street near the bridge',
      candidateText: 'flooding on main street near the bridge',
    });
    expect(matchScore).toBeGreaterThan(0.95);
  });

  test('a candidate at half the radius with no hash/text evidence lands at the no-evidence breakeven point (all 3 signals neutral at 0.5)', () => {
    // A structural fact about scoreCandidate's own arithmetic, independent
    // of the (now configurable) MATCH_SCORE_THRESHOLD -- the two happened
    // to be equal when the threshold was hard-coded at 0.5; they are no
    // longer coupled, so this test no longer compares the two.
    const { matchScore } = scoreCandidate({ distance: 75, radius: 150, photoHash: null, candidateHash: null, newText: null, candidateText: null });
    expect(matchScore).toBeCloseTo(0.5, 5);
  });

  test('a candidate right at the radius edge with no other evidence scores below the lowest allowed threshold (distance alone is not neutral there)', () => {
    const { matchScore } = scoreCandidate({ distance: 150, radius: 150, photoHash: null, candidateHash: null, newText: null, candidateText: null });
    // Below MIN_CONSOLIDATION_THRESHOLD (not just the live configured value)
    // so this holds no matter how CONSOLIDATION_THRESHOLD is set.
    expect(matchScore).toBeLessThan(MIN_CONSOLIDATION_THRESHOLD);
  });

  test('a far-away candidate with a completely different hash scores low even with unrelated text', () => {
    const { matchScore } = scoreCandidate({
      distance: 149,
      radius: 150,
      photoHash: '0000000000000000',
      candidateHash: 'ffffffffffffffff', // max Hamming distance
      newText: 'flooded road near the hospital',
      candidateText: 'completely unrelated garbage pile',
    });
    expect(matchScore).toBeLessThan(MIN_CONSOLIDATION_THRESHOLD);
  });
});

describe('incidentConsolidation consolidation threshold (configurable, env-backed)', () => {
  const ORIGINAL_ENV_THRESHOLD = process.env.CONSOLIDATION_THRESHOLD;

  afterEach(() => {
    if (ORIGINAL_ENV_THRESHOLD === undefined) delete process.env.CONSOLIDATION_THRESHOLD;
    else process.env.CONSOLIDATION_THRESHOLD = ORIGINAL_ENV_THRESHOLD;
  });

  test('default is 0.65 when CONSOLIDATION_THRESHOLD is unset', () => {
    delete process.env.CONSOLIDATION_THRESHOLD;
    expect(getConsolidationThreshold()).toBe(0.65);
    expect(DEFAULT_CONSOLIDATION_THRESHOLD).toBe(0.65);
  });

  test('an in-range env override is honoured', () => {
    process.env.CONSOLIDATION_THRESHOLD = '0.42';
    expect(getConsolidationThreshold()).toBe(0.42);
  });

  test.each([
    ['0.10', 'below the 0.30 floor'],
    ['0.95', 'above the 0.90 ceiling'],
    ['not-a-number', 'unparseable'],
  ])('an out-of-range or invalid value (%s, %s) is rejected and the default is used instead', (value) => {
    process.env.CONSOLIDATION_THRESHOLD = value;
    expect(getConsolidationThreshold()).toBe(DEFAULT_CONSOLIDATION_THRESHOLD);
  });

  test('the valid range is exactly [0.30, 0.90] -- the boundary values themselves are accepted', () => {
    process.env.CONSOLIDATION_THRESHOLD = String(MIN_CONSOLIDATION_THRESHOLD);
    expect(getConsolidationThreshold()).toBe(MIN_CONSOLIDATION_THRESHOLD);
    process.env.CONSOLIDATION_THRESHOLD = String(MAX_CONSOLIDATION_THRESHOLD);
    expect(getConsolidationThreshold()).toBe(MAX_CONSOLIDATION_THRESHOLD);
  });

  test('a pair scoring M=0.55 merges when the threshold is 0.50 and does not merge when it is 0.65', async () => {
    // Neutral hash + neutral text (both null -> 0.5 each), so the whole
    // score comes from distance: M = 0.45*distanceScore + 0.30*0.5 + 0.25*0.5
    // = 0.45*distanceScore + 0.275. Solving 0.55 = 0.45*distanceScore + 0.275
    // gives distanceScore = 0.611111..., i.e. distance = 58.3333...m at the
    // default (unknown-hazard-type) 150m radius.
    const radius = 150; // DEFAULT_CONSOLIDATION_RADIUS_M, via an unseeded hazard type below
    const targetDistanceM = radius * (1 - (0.55 - 0.3 * 0.5 - 0.25 * 0.5) / 0.45);

    const direct = scoreCandidate({ distance: targetDistanceM, radius, photoHash: null, candidateHash: null, newText: null, candidateText: null });
    expect(direct.matchScore).toBeCloseTo(0.55, 6);

    const baseLat = 13.08;
    const baseLon = 80.27;
    const candidateRow = {
      id: 'cand-1',
      centroid_latitude: baseLat,
      centroid_longitude: baseLon,
    };
    const newLat = baseLat + latOffsetDegreesForDistance(targetDistanceM);
    const supabase = buildMockSupabase({ incidentsData: [candidateRow] });

    const mergedAt050 = await findMatchingIncident({
      supabase,
      hazardTypeCode: 'something_unseeded',
      latitude: newLat,
      longitude: baseLon,
      description: null,
      photoHash: null,
      consolidationThreshold: 0.5,
    });
    expect(mergedAt050).not.toBeNull();
    expect(mergedAt050._matchScore).toBeCloseTo(0.55, 6);

    const mergedAt065 = await findMatchingIncident({
      supabase,
      hazardTypeCode: 'something_unseeded',
      latitude: newLat,
      longitude: baseLon,
      description: null,
      photoHash: null,
      consolidationThreshold: 0.65,
    });
    expect(mergedAt065).toBeNull();
  });
});

describe('textSimilarity', () => {
  test('identical descriptions score 1', () => {
    expect(textSimilarity('flooded road near bridge', 'flooded road near bridge')).toBeCloseTo(1, 5);
  });

  test('completely disjoint descriptions score 0', () => {
    expect(textSimilarity('collapsed building debris', 'fallen electric pole wires')).toBeCloseTo(0, 5);
  });

  test('missing text on either side is neutral (0.5), not penalized', () => {
    expect(textSimilarity(null, 'something')).toBe(0.5);
    expect(textSimilarity('something', undefined)).toBe(0.5);
  });

  test('partial overlap scores strictly between 0 and 1', () => {
    const score = textSimilarity('flooded road near the market', 'flooded road near the school');
    expect(score).toBeGreaterThan(0);
    expect(score).toBeLessThan(1);
  });
});
