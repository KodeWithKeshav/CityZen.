// Replays the paper's own consolidation scenes (export_scenes.py / run_revision_experiments.py)
// through the real deployed matcher (incidentConsolidation.js's scoreCandidate, same weights,
// same accept-if->=threshold rule) instead of a synthetic scene generator.
//
// Usage: node consolidation_js_replay.js <scenes_dir> <out_dir>
//
// For each scene file (density x seed), for each threshold in [0.50, 0.65]:
//   - process reports in the file's own stored `order`
//   - for each new report, build the candidate list from the incidents opened so far
//     (one representative report each -- same as the paper's `consolidate()`)
//   - call the real scoreCandidate at radius 250m, using distance from x/y and the
//     *stored* quantised photo/text similarity for that exact pair
//   - merge into the best in-radius candidate if its score >= the live threshold
//     (read from config/consolidationConfig.js via CONSOLIDATION_THRESHOLD), else open new
//
// Both 0.50 and 0.65 are set by exporting CONSOLIDATION_THRESHOLD before each run, not by
// passing an override into the code -- same as a real deployment change.

const fs = require('fs');
const path = require('path');
const { scoreCandidate } = require('../../backend/services/disaster/incidentConsolidation');
const { textSimilarity } = require('../../backend/services/disaster/textSimilarity');
const { getConsolidationThreshold } = require('../../backend/config/consolidationConfig');

const RADIUS_M = 250;

// ---------------------------------------------------------------------------
// Upper-triangle flat-index helper, matching numpy's triu_indices(n, 1) order:
// pairs (0,1),(0,2),...,(0,n-1),(1,2),...,(1,n-1),(2,3),... for i<j.
function pairIndex(i, j, n) {
  if (i > j) { const t = i; i = j; j = t; }
  const offset = i * (n - 1) - (i * (i - 1)) / 2;
  return offset + (j - i - 1);
}

// ---------------------------------------------------------------------------
// Photo hash construction: fixed 64-bit base (all-zero), candidate hash with
// exactly n bits flipped -- same convention as code_parity.js's own h(n) helper.
function hashWithBitsSet(n) {
  const bits = Array(64).fill('0');
  for (let i = 0; i < n; i++) bits[i] = '1';
  let s = '';
  for (let i = 0; i < 64; i += 4) s += parseInt(bits.slice(i, i + 4).join(''), 2).toString(16);
  return s;
}
const BASE_HASH = hashWithBitsSet(0);
const HASH_BY_BITS = Array.from({ length: 65 }, (_, n) => hashWithBitsSet(n));

// ---------------------------------------------------------------------------
// Text-string construction: for a requested overlap k/20 (k = 0..20), build two token
// strings A, B such that the deployed textSimilarity (Jaccard over tokenized sets) returns
// exactly k/20. Recipe: shared tokens = k, extra unique-to-A = m, extra unique-to-B = n,
// with m+n = 20-k (split as evenly as possible). Then:
//   intersection = k, union = k + m + n = k + (20-k) = 20  =>  Jaccard = k/20 exactly.
let tokenCounter = 0;
function freshTokens(count, tag) {
  const out = [];
  for (let i = 0; i < count; i++) out.push(`tok${tag}${tokenCounter++}xq`);
  return out;
}
function buildTextPair(k) {
  const shared = freshTokens(k, 's');
  const rest = 20 - k;
  const m = Math.ceil(rest / 2);
  const n = Math.floor(rest / 2);
  const onlyA = freshTokens(m, 'a');
  const onlyB = freshTokens(n, 'b');
  const textA = shared.concat(onlyA).join(' ');
  const textB = shared.concat(onlyB).join(' ');
  return [textA, textB];
}
const TEXT_PAIR_BY_K = Array.from({ length: 21 }, (_, k) => buildTextPair(k));

// ---------------------------------------------------------------------------
// Pre-check 1: requested vs returned text overlap, k = 0..20.
function checkTextOverlap() {
  console.log('\n=== text overlap pre-check: requested k/20 vs deployed textSimilarity() ===');
  console.log('k\trequested\treturned\tmatch(<=1e-9)');
  let allOk = true;
  for (let k = 0; k <= 20; k++) {
    const [a, b] = TEXT_PAIR_BY_K[k];
    const returned = textSimilarity(a, b);
    const requested = k / 20;
    const ok = Math.abs(returned - requested) <= 1e-9;
    if (!ok) allOk = false;
    console.log(`${k}\t${requested.toFixed(4)}\t${returned.toFixed(4)}\t${ok}`);
  }
  return allOk;
}

// ---------------------------------------------------------------------------
// Pre-check 2: 20 random pairs, assert real scoreCandidate matches
// 0.45*D + 0.30*H + 0.25*T computed by hand, within 0.001.
function checkHandFormula() {
  console.log('\n=== hand-formula sanity check: 20 random (distance, photo_bits, text_twentieths) ===');
  const rng = mulberry32(20261223);
  let maxDiff = 0;
  for (let i = 0; i < 20; i++) {
    const distance = rng() * RADIUS_M;
    const photoBits = Math.floor(rng() * 65);
    const textK = Math.floor(rng() * 21);
    const D = Math.max(0, Math.min(1, 1 - distance / RADIUS_M));
    const H = Math.max(0, Math.min(1, 1 - photoBits / 64));
    const T = textK / 20;
    const expected = 0.45 * D + 0.30 * H + 0.25 * T;
    const [textA, textB] = TEXT_PAIR_BY_K[textK];
    const { matchScore } = scoreCandidate({
      distance, radius: RADIUS_M,
      photoHash: BASE_HASH, candidateHash: HASH_BY_BITS[photoBits],
      newText: textA, candidateText: textB,
    });
    const diff = Math.abs(matchScore - expected);
    maxDiff = Math.max(maxDiff, diff);
    console.log(`  d=${distance.toFixed(1)} hb=${photoBits} tx=${textK} expected=${expected.toFixed(4)} actual=${matchScore.toFixed(4)} diff=${diff.toExponential(2)}`);
  }
  console.log('max diff over 20 pairs:', maxDiff, '(tolerance 0.001)');
  return maxDiff <= 0.001;
}
function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------------------------------------------------------------------------
// Pairwise-F1 via contingency table (same combinatorial method as the paper's pair_metrics).
function c2(x) { return (x * (x - 1)) / 2; }
function pairMetrics(truth, label) {
  const joint = new Map();
  const truthMarg = new Map();
  const labelMarg = new Map();
  const n = truth.length;
  for (let i = 0; i < n; i++) {
    const t = truth[i], l = label[i];
    const key = t + '|' + l;
    joint.set(key, (joint.get(key) || 0) + 1);
    truthMarg.set(t, (truthMarg.get(t) || 0) + 1);
    labelMarg.set(l, (labelMarg.get(l) || 0) + 1);
  }
  let tp = 0;
  for (const cnt of joint.values()) tp += c2(cnt);
  let pp = 0;
  for (const cnt of labelMarg.values()) pp += c2(cnt);
  let tt = 0;
  for (const cnt of truthMarg.values()) tt += c2(cnt);
  const prec = pp > 0 ? tp / pp : NaN;
  const rec = tt > 0 ? tp / tt : NaN;
  const f1 = (prec + rec) > 0 ? (2 * prec * rec) / (prec + rec) : NaN;
  return { precision: prec, recall: rec, f1, falseMerge: 1 - prec, falseSplit: 1 - rec };
}

// ---------------------------------------------------------------------------
// The replay itself: mirrors the paper's consolidate(sc, w, thr, R, order) loop exactly,
// but scores every candidate through the real, deployed scoreCandidate().
function consolidateScene(scene, threshold) {
  const { n, x, y, order, photo_bits: photoBits, text_twentieths: textTw } = scene;
  const label = new Array(n).fill(-1);
  const reps = [];
  for (const k of order) {
    let bestScore = -1;
    let bestRepIdx = -1;
    for (const r of reps) {
      const dx = x[k] - x[r];
      const dy = y[k] - y[r];
      const distance = Math.sqrt(dx * dx + dy * dy);
      if (distance > RADIUS_M) continue;
      const idx = pairIndex(k, r, n);
      const pb = photoBits[idx];
      const tk = textTw[idx];
      const photoHash = pb === 255 ? null : BASE_HASH;
      const candidateHash = pb === 255 ? null : HASH_BY_BITS[pb];
      let newText = null, candidateText = null;
      if (tk !== 255) { [newText, candidateText] = TEXT_PAIR_BY_K[tk]; }
      const { matchScore } = scoreCandidate({ distance, radius: RADIUS_M, photoHash, candidateHash, newText, candidateText });
      if (matchScore > bestScore) { bestScore = matchScore; bestRepIdx = r; }
    }
    if (bestRepIdx !== -1 && bestScore >= threshold) {
      label[k] = label[bestRepIdx];
    } else {
      label[k] = k;
      reps.push(k);
    }
  }
  return label;
}

// ---------------------------------------------------------------------------
function tInterval95(values) {
  const n = values.length;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  if (n < 2) return { mean, halfWidth: NaN };
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1);
  const sd = Math.sqrt(variance);
  // t critical value, df = n-1 = 9, two-sided 95% -> 2.262 (fixed: always 10 seeds per density here)
  const T_CRIT_DF9 = 2.262;
  const halfWidth = n === 10 ? T_CRIT_DF9 * sd / Math.sqrt(n) : NaN;
  return { mean, halfWidth };
}

// ---------------------------------------------------------------------------
function main() {
  const scenesDir = process.argv[2];
  const outDir = process.argv[3];
  if (!scenesDir || !outDir) {
    console.error('Usage: node consolidation_js_replay.js <scenes_dir> <out_dir>');
    process.exit(1);
  }
  fs.mkdirSync(outDir, { recursive: true });

  const textOk = checkTextOverlap();
  if (!textOk) {
    console.error('\nSTOP: deployed textSimilarity() cannot hit the requested k/20 overlap values. Aborting step 2 per instructions.');
    process.exit(1);
  }
  const handOk = checkHandFormula();
  if (!handOk) {
    console.error('\nWARNING: hand-formula check exceeded 0.001 tolerance -- see table above.');
  }

  const files = fs.readdirSync(scenesDir).filter((f) => f.startsWith('scene_') && f.endsWith('.json')).sort();
  console.log(`\n=== replaying ${files.length} scenes at thresholds 0.50 and 0.65 ===`);

  const rows = [];
  for (const file of files) {
    const scene = JSON.parse(fs.readFileSync(path.join(scenesDir, file)));
    const { density, seed, truth } = scene;
    for (const threshold of [0.5, 0.65]) {
      process.env.CONSOLIDATION_THRESHOLD = String(threshold);
      const liveThreshold = getConsolidationThreshold();
      if (Math.abs(liveThreshold - threshold) > 1e-9) {
        throw new Error(`config did not pick up CONSOLIDATION_THRESHOLD=${threshold}, read back ${liveThreshold}`);
      }
      const label = consolidateScene(scene, liveThreshold);
      const { f1, falseMerge, falseSplit } = pairMetrics(truth, label);
      rows.push({ density, seed, threshold, f1, false_merge: falseMerge, false_split: falseSplit });
      console.log(`  ${density} seed=${seed} thr=${threshold} -> f1=${f1.toFixed(4)} false_merge=${falseMerge.toFixed(4)} false_split=${falseSplit.toFixed(4)}`);
    }
  }

  const header = 'density,seed,threshold,f1,false_merge,false_split\n';
  const body = rows.map((r) => `${r.density},${r.seed},${r.threshold},${r.f1},${r.false_merge},${r.false_split}`).join('\n');
  fs.writeFileSync(path.join(outDir, 'E11_consolidation_js_replay.csv'), header + body + '\n');

  // Summary: mean F1/false_merge/false_split with 95% t-interval over the 10 seeds, per density/threshold.
  const densities = [...new Set(rows.map((r) => r.density))];
  const thresholds = [0.5, 0.65];
  const summaryRows = [];
  for (const density of densities) {
    for (const threshold of thresholds) {
      const cell = rows.filter((r) => r.density === density && r.threshold === threshold);
      const f1Stats = tInterval95(cell.map((r) => r.f1));
      const fmStats = tInterval95(cell.map((r) => r.false_merge));
      const fsStats = tInterval95(cell.map((r) => r.false_split));
      summaryRows.push({
        density, threshold, n_seeds: cell.length,
        f1_mean: f1Stats.mean, f1_ci95: f1Stats.halfWidth,
        false_merge_mean: fmStats.mean, false_merge_ci95: fmStats.halfWidth,
        false_split_mean: fsStats.mean, false_split_ci95: fsStats.halfWidth,
      });
    }
  }
  const sumHeader = 'density,threshold,n_seeds,f1_mean,f1_ci95,false_merge_mean,false_merge_ci95,false_split_mean,false_split_ci95\n';
  const sumBody = summaryRows.map((r) =>
    `${r.density},${r.threshold},${r.n_seeds},${r.f1_mean},${r.f1_ci95},${r.false_merge_mean},${r.false_merge_ci95},${r.false_split_mean},${r.false_split_ci95}`
  ).join('\n');
  fs.writeFileSync(path.join(outDir, 'E11_consolidation_js_replay_summary.csv'), sumHeader + sumBody + '\n');

  // Compare against the Python reference (same scenes, same quantised inputs).
  const pyRefPath = path.join(scenesDir, 'python_reference.csv');
  const pyLines = fs.readFileSync(pyRefPath, 'utf8').trim().split('\n').slice(1);
  const pyByKey = new Map();
  for (const line of pyLines) {
    const [density, seed, threshold, f1, falseMerge, falseSplit] = line.split(',');
    pyByKey.set(`${density}|${threshold}`, { f1: [], falseMerge: [], falseSplit: [] });
  }
  // rebuild properly, accumulating per (density,threshold) across seeds
  const pyAgg = new Map();
  for (const line of pyLines) {
    const [density, seed, threshold, f1, falseMerge, falseSplit] = line.split(',');
    const key = `${density}|${threshold}`;
    if (!pyAgg.has(key)) pyAgg.set(key, { f1: [], falseMerge: [], falseSplit: [] });
    const agg = pyAgg.get(key);
    agg.f1.push(parseFloat(f1));
    agg.falseMerge.push(parseFloat(falseMerge));
    agg.falseSplit.push(parseFloat(falseSplit));
  }
  const avg = (a) => a.reduce((x, y) => x + y, 0) / a.length;

  console.log('\n=== JS replay vs Python reference, per density x threshold (mean over 10 seeds) ===');
  console.log('density\tthr\tjs_f1\tpy_f1\tdiff_f1\tjs_fm\tpy_fm\tdiff_fm\tjs_fs\tpy_fs\tdiff_fs\tflag');
  const diffRows = [];
  for (const density of densities) {
    for (const threshold of thresholds) {
      const jsRow = summaryRows.find((r) => r.density === density && r.threshold === threshold);
      const key = `${density}|${threshold}`;
      const py = pyAgg.get(key);
      const pyF1 = avg(py.f1), pyFm = avg(py.falseMerge), pyFs = avg(py.falseSplit);
      const diffF1 = jsRow.f1_mean - pyF1;
      const diffFm = jsRow.false_merge_mean - pyFm;
      const diffFs = jsRow.false_split_mean - pyFs;
      const maxAbsDiff = Math.max(Math.abs(diffF1), Math.abs(diffFm), Math.abs(diffFs));
      const flag = maxAbsDiff > 0.03 ? 'DIFFERS >0.03' : '';
      console.log(`${density}\t${threshold}\t${jsRow.f1_mean.toFixed(4)}\t${pyF1.toFixed(4)}\t${diffF1.toFixed(4)}\t${jsRow.false_merge_mean.toFixed(4)}\t${pyFm.toFixed(4)}\t${diffFm.toFixed(4)}\t${jsRow.false_split_mean.toFixed(4)}\t${pyFs.toFixed(4)}\t${diffFs.toFixed(4)}\t${flag}`);
      diffRows.push({ density, threshold, diffF1, diffFm, diffFs, flag });
    }
  }
  fs.writeFileSync(path.join(outDir, 'E11_vs_python_diff.json'), JSON.stringify(diffRows, null, 2));
  console.log('\nWrote:', path.join(outDir, 'E11_consolidation_js_replay.csv'));
  console.log('Wrote:', path.join(outDir, 'E11_consolidation_js_replay_summary.csv'));
  console.log('Wrote:', path.join(outDir, 'E11_vs_python_diff.json'));
}

main();
