/**
 * Unit coverage for the pure row-shaping functions behind the V1/V2/V3/V5/V7
 * field-validation export scripts (backend/scripts/validation/*.js) -- no
 * live Supabase connection or network call, fixture data only. See that
 * folder's README.md for what each export is for.
 */

const { toCsv, escapeCsvField, seededShuffle } = require('../../scripts/validation/_lib');
const { buildValidationRows, buildAccuracySummary } = require('../../scripts/validation/v1_retention_validation');
const { buildCandidatePairRows } = require('../../scripts/validation/v2_pair_labelling');
const { buildRankingSheets } = require('../../scripts/validation/v3_responder_ranking');
const { buildMeasurementRows } = require('../../scripts/validation/v5_pothole_measurement_log');
const { buildAmbulanceRows } = require('../../scripts/validation/v7_ambulance_router_comparison');

describe('_lib CSV helpers', () => {
  test('escapeCsvField quotes a field containing a comma, quote or newline', () => {
    expect(escapeCsvField('plain')).toBe('plain');
    expect(escapeCsvField('a,b')).toBe('"a,b"');
    expect(escapeCsvField('say "hi"')).toBe('"say ""hi"""');
    expect(escapeCsvField('line1\nline2')).toBe('"line1\nline2"');
    expect(escapeCsvField(null)).toBe('');
    expect(escapeCsvField(undefined)).toBe('');
  });

  test('toCsv writes a header row followed by one row per entry, in header order', () => {
    const csv = toCsv(['a', 'b'], [{ a: 1, b: 'x' }, { a: 2, b: 'y,z' }]);
    const lines = csv.trim().split('\r\n');
    expect(lines[0]).toBe('a,b');
    expect(lines[1]).toBe('1,x');
    expect(lines[2]).toBe('2,"y,z"');
  });

  test('seededShuffle is deterministic for a fixed seed and is a permutation (no items lost or duplicated)', () => {
    const input = [1, 2, 3, 4, 5];
    const a = seededShuffle(input, 42);
    const b = seededShuffle(input, 42);
    expect(a).toEqual(b);
    expect([...a].sort()).toEqual(input);
  });
});

describe('V1 buildValidationRows / buildAccuracySummary', () => {
  const logRows = [
    { incident_id: 'i1', predicted_tier: 'quick', predicted_index: 0.1, actual_drain_hours: 3, within_expected_band: true, logged_at: '2026-01-01' },
    { incident_id: 'i2', predicted_tier: 'quick', predicted_index: 0.15, actual_drain_hours: 20, within_expected_band: false, logged_at: '2026-01-02' },
    { incident_id: 'i3', predicted_tier: 'prolonged', predicted_index: 0.9, actual_drain_hours: 200, within_expected_band: true, logged_at: '2026-01-03' },
  ];

  test('each row carries the predicted tier\'s documented expected band alongside the observed outcome', () => {
    const rows = buildValidationRows(logRows);
    expect(rows[0]).toMatchObject({ incident_id: 'i1', predicted_tier: 'quick', expected_band_min_hours: 0, expected_band_max_hours: 6, observed_drain_hours: 3, within_expected_band: true });
    expect(rows[2]).toMatchObject({ predicted_tier: 'prolonged', expected_band_min_hours: 72, expected_band_max_hours: 'inf' });
  });

  test('empty input produces zero rows, not a crash', () => {
    expect(buildValidationRows([])).toEqual([]);
    expect(buildValidationRows(undefined)).toEqual([]);
  });

  test('per-tier accuracy is computed from the logged rows (1/2 within band for "quick")', () => {
    const summary = buildAccuracySummary(logRows);
    const quick = summary.find((s) => s.predicted_tier === 'quick');
    expect(quick.n_logged_incidents).toBe(2);
    expect(quick.n_within_expected_band).toBe(1);
    expect(quick.accuracy_pct).toBeCloseTo(50.0, 5);

    const prolonged = summary.find((s) => s.predicted_tier === 'prolonged');
    expect(prolonged.n_logged_incidents).toBe(1);
    expect(prolonged.accuracy_pct).toBeCloseTo(100.0, 5);

    const moderate = summary.find((s) => s.predicted_tier === 'moderate');
    expect(moderate.n_logged_incidents).toBe(0);
    expect(moderate.accuracy_pct).toBe('');
  });
});

describe('V2 buildCandidatePairRows', () => {
  test('two same-hazard incidents within radius with identical text/hash are paired with a near-1 match score', () => {
    const incidents = [
      { id: 'a', hazard_type_code: 'flooded_road', centroid_latitude: 13.08, centroid_longitude: 80.27 },
      { id: 'b', hazard_type_code: 'flooded_road', centroid_latitude: 13.0801, centroid_longitude: 80.2701 },
    ];
    const text = new Map([['a', 'flooding near the bridge'], ['b', 'flooding near the bridge']]);
    const hash = new Map([['a', 'ffffffffffffffff'], ['b', 'ffffffffffffffff']]);
    const rows = buildCandidatePairRows(incidents, text, hash);
    expect(rows).toHaveLength(1);
    expect(rows[0].match_score).toBeGreaterThan(0.95);
    expect(rows[0]).toHaveProperty('reviewer1_same_site', '');
    expect(rows[0]).toHaveProperty('reviewer2_same_site', '');
  });

  test('incidents of different hazard types are never paired, regardless of distance', () => {
    const incidents = [
      { id: 'a', hazard_type_code: 'flooded_road', centroid_latitude: 13.08, centroid_longitude: 80.27 },
      { id: 'b', hazard_type_code: 'fallen_tree', centroid_latitude: 13.08, centroid_longitude: 80.27 },
    ];
    const rows = buildCandidatePairRows(incidents, new Map(), new Map());
    expect(rows).toHaveLength(0);
  });

  test('incidents far outside the consolidation radius are excluded', () => {
    const incidents = [
      { id: 'a', hazard_type_code: 'fallen_tree', centroid_latitude: 13.08, centroid_longitude: 80.27 },
      { id: 'b', hazard_type_code: 'fallen_tree', centroid_latitude: 14.5, centroid_longitude: 81.5 }, // >100km away
    ];
    const rows = buildCandidatePairRows(incidents, new Map(), new Map());
    expect(rows).toHaveLength(0);
  });
});

describe('V3 buildRankingSheets', () => {
  const incidents = Array.from({ length: 40 }, (_, i) => ({
    id: `inc-${i}`,
    hazard_type_code: 'flooded_road',
    centroid_latitude: 13 + i * 0.001,
    centroid_longitude: 80 + i * 0.001,
    priority_score: i / 40,
    priority_tier: 'MEDIUM',
    created_at: '2026-01-01',
  }));

  test('the blind sheet never includes the platform priority score or tier', () => {
    const { blindRows } = buildRankingSheets(incidents, 30);
    expect(blindRows).toHaveLength(30);
    for (const row of blindRows) {
      expect(row).not.toHaveProperty('priority_score');
      expect(row).not.toHaveProperty('priority_tier');
      expect(row.responder_rank).toBe('');
    }
  });

  test('the confidential key maps every blind reference back to its real incident id and score, with no overlap in columns', () => {
    const { blindRows, keyRows } = buildRankingSheets(incidents, 30);
    const blindRefs = new Set(blindRows.map((r) => r.reference));
    const keyRefs = new Set(keyRows.map((r) => r.reference));
    expect(blindRefs).toEqual(keyRefs);
    expect(keyRows[0]).toHaveProperty('incident_id');
    expect(keyRows[0]).toHaveProperty('platform_priority_score');
  });

  test('the same seed always produces the same sample (reproducible for re-running the export)', () => {
    const run1 = buildRankingSheets(incidents, 30, 42);
    const run2 = buildRankingSheets(incidents, 30, 42);
    expect(run1.keyRows.map((r) => r.incident_id)).toEqual(run2.keyRows.map((r) => r.incident_id));
  });
});

describe('V5 buildMeasurementRows', () => {
  test('extracts camera assumptions and estimated geometry from a completed raw_payload.geometry, with empty tape-measured columns', () => {
    const evidenceRows = [
      {
        incident_id: 'inc-1',
        observation_id: 'obs-1',
        measured_at: '2026-01-01T00:00:00Z',
        raw_payload: {
          geometry: {
            status: 'completed',
            geometryMethod: 'homography_imu_tilt_v1',
            result: {
              depthCm: 8.5,
              areaCm2: 1200,
              widthCm: 30,
              lengthCm: 40,
              confidence: 0.82,
              assumptions: { cameraHeightM: 1.2, cameraTiltDeg: 45, tiltSource: 'assumed_default' },
            },
          },
        },
      },
    ];
    const rows = buildMeasurementRows(evidenceRows);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      incident_id: 'inc-1',
      camera_height_m: 1.2,
      camera_tilt_deg: 45,
      tilt_source: 'assumed_default',
      estimated_depth_cm: 8.5,
      estimated_area_cm2: 1200,
      tape_measured_depth_cm: '',
      tape_measured_area_cm2: '',
    });
  });

  test('a row with a failed or missing geometry status is excluded, not included with blank measurements', () => {
    const evidenceRows = [
      { incident_id: 'inc-2', raw_payload: { geometry: { status: 'failed' } } },
      { incident_id: 'inc-3', raw_payload: {} },
      { incident_id: 'inc-4', raw_payload: null },
    ];
    expect(buildMeasurementRows(evidenceRows)).toHaveLength(0);
  });
});

describe('V7 buildAmbulanceRows', () => {
  test('records the OSRM baseline minutes and facility from an injected isolation-compute function', async () => {
    const incidents = [{ id: 'inc-1', hazard_type_code: 'flooded_road', centroid_latitude: 13.08, centroid_longitude: 80.27 }];
    const fakeCompute = jest.fn().mockResolvedValue({
      available: true,
      baselineMinutes: 12.4,
      facility: { name: 'General Hospital', type: 'hospital' },
    });
    const rows = await buildAmbulanceRows(incidents, fakeCompute);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      incident_id: 'inc-1',
      facility_name: 'General Hospital',
      facility_type: 'hospital',
      osrm_baseline_minutes: 12.4,
      osrm_unavailable_reason: '',
      second_router_minutes: '',
    });
    expect(fakeCompute).toHaveBeenCalledWith(incidents[0], { openBlockingIncidents: [] });
  });

  test('an unavailable OSRM result is recorded with an empty minutes cell and a reason, not a crash', async () => {
    const incidents = [{ id: 'inc-2', hazard_type_code: 'bridge_damage', centroid_latitude: 13.08, centroid_longitude: 80.27 }];
    const fakeCompute = jest.fn().mockResolvedValue({ available: false, reason: 'no hospital found within 12km' });
    const rows = await buildAmbulanceRows(incidents, fakeCompute);
    expect(rows[0].osrm_baseline_minutes).toBe('');
    expect(rows[0].osrm_unavailable_reason).toBe('no hospital found within 12km');
  });
});
