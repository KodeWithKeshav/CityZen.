// Runs the platform's own functions and writes their outputs for comparison with the paper's Python tests.
// Usage (from CityZen-Disaster/backend): node <path>/code_parity.js <out_dir>
const fs = require('fs'); const path = require('path');
const out = process.argv[2] || '.';
const pc = require('./services/disaster/priorityConfig');
const rc = require('./services/disaster/floodEnvironment/floodRetentionConfig');
const { scoreCandidate } = require('./services/disaster/incidentConsolidation');
const { scoreDarkZone } = require('./services/disaster/multiHazard/darkZoneDetector');
// MATCH_SCORE_THRESHOLD moved: it is no longer fixed in incidentConsolidation.js -- the
// live, configurable value now comes from config/consolidationConfig.js's
// getConsolidationThreshold() (default 0.65, env-overridable via CONSOLIDATION_THRESHOLD).
const { getConsolidationThreshold } = require('./config/consolidationConfig');

const res = { commit: process.env.COMMIT || null };
res.priority = { weights: pc.DIMENSION_AHP.weights, lambdaMax: pc.DIMENSION_AHP.lambdaMax, CR: pc.DIMENSION_AHP.consistencyRatio };
res.retention = { weights: rc.RETENTION_FACTOR_AHP.weights, lambdaMax: rc.RETENTION_FACTOR_AHP.lambdaMax, CR: rc.RETENTION_FACTOR_AHP.consistencyRatio };
res.threshold = getConsolidationThreshold();

// consolidation score on a fixed grid of inputs (distance fraction, hash bits differing, text overlap)
const h = (n) => { let bits = Array(64).fill('0'); for (let i = 0; i < n; i++) bits[i] = '1'; let s = ''; for (let i = 0; i < 64; i += 4) s += parseInt(bits.slice(i, i + 4).join(''), 2).toString(16); return s; };
const base = h(0);
res.consolidation = [];
for (const d of [0, 25, 50, 100, 150, 200, 250]) for (const hb of [0, 8, 16, 32]) {
  const r = scoreCandidate({ distance: d, radius: 250, photoHash: base, candidateHash: h(hb), newText: 'water on road near school', candidateText: 'water on road near school' });
  res.consolidation.push({ distance: d, hashBits: hb, textSim: 1, matchScore: r.matchScore });
}

// dark-zone grid from the real scorer
res.darkzone = [];
for (const sev of ['minor', 'moderate', 'severe']) for (const area of ['rural', 'suburban', 'urban', 'dense_urban']) for (const n of [0, 1, 2, 3]) for (const ioda of [false, true]) {
  const obs = Array.from({ length: n }, () => ({ location_latitude: 13.0, location_longitude: 80.0 }));
  const z = scoreDarkZone({ id: 'x', name: 'x', zoneType: 'alert', alertType: 'flood', severity: sev, latitude: 13.0, longitude: 80.0, radiusKm: 20, observations: obs, areaType: area, iodaOutageMatch: ioda ? { name: 'x' } : null });
  res.darkzone.push({ severity: sev, area, reports: n, ioda, score: z.darkZoneScore, tier: z.darkZoneTier, isDark: z.isDarkZone });
}
fs.writeFileSync(path.join(out, 'S2_code_outputs.json'), JSON.stringify(res, null, 1));
console.log('ok', res.consolidation.length, res.darkzone.length);
