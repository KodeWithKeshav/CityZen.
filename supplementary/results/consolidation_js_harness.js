#!/usr/bin/env node
/**
 * JS consolidation harness -- Task A.5.
 *
 * IMPORTANT, read first: the task that asked for this harness said to use
 * "the same synthetic scenes ... as in run_revision_experiments.py". That
 * file does NOT exist anywhere in this repository or its git history (I
 * searched every branch and the filesystem) and no file anywhere contains
 * the 0.88/0.63/0.29 / 0.87/0.84/0.73 Python numbers either. Per the user's
 * explicit choice when asked how to proceed, this script is a FRESH scene
 * generator I wrote myself, using exactly the parameters stated in the
 * task text (400 sites, 2-4 reports/site, 20 m scatter, seeds 100-109) and
 * my own explicitly-documented definition of sparse/medium/dense density
 * (the one thing the task text did not itself pin a number to). It is NOT
 * a replication of a script that could not be found -- see the README
 * section below and supplementary/results/S4_js_harness_methodology.md
 * for the full disclosure.
 *
 * It calls the REAL, deployed services/disaster/incidentConsolidation.js
 * findMatchingIncident() against an in-memory fake Supabase client -- the
 * same function the live route (routes/disaster/observations.js) calls --
 * at consolidationThreshold 0.50 and 0.65, over the same 10 seeded scenes
 * for a fair paired comparison.
 *
 * Methodology
 * -----------
 * - 400 "sites" (true distinct incidents) per scene, placed uniformly at
 *   random in a square region centered on a fixed reference point
 *   (13.08 N, 80.27 E -- arbitrary; only relative distances matter).
 * - Each site gets 2, 3 or 4 reports (uniform over {2,3,4}), each offset
 *   from the site's true location by a uniformly-random point within a
 *   20 m disk (20 m scatter).
 * - Hazard type is held fixed across every report in a scene, using an
 *   unseeded hazard-type code so getConsolidationRadius() falls back to
 *   DEFAULT_CONSOLIDATION_RADIUS_M (150 m) -- density is the only
 *   manipulated variable, not the per-hazard-type radius.
 * - No photo hash or description text is simulated for any report (both
 *   left null/absent on every call) -- scoreCandidate treats a missing
 *   signal as neutral (0.5), so this isolates the DISTANCE-driven
 *   component of the match score, which is what site density stresses.
 * - Density controls the mean nearest-neighbour spacing between the 400
 *   site centres, via the standard 2D Poisson-process relation
 *   E[NN] = 0.5 * sqrt(area / N) => area = N * (meanSpacing / 0.5)^2:
 *     dense:  mean site spacing  80 m (~0.53x the 150 m radius)
 *     medium: mean site spacing 200 m (~1.33x the 150 m radius)
 *     sparse: mean site spacing 500 m (~3.33x the 150 m radius)
 *   These three numbers are my own calibration choice (documented, not
 *   fitted to reproduce any target F1) -- there was no reference
 *   methodology to recover them from.
 * - Reports from all 400 sites in a scene are pooled and processed in one
 *   shuffled (seeded) arrival order, exactly as the live route would see
 *   them arrive from citizens over time -- not grouped site-by-site.
 * - Evaluation is standard pairwise clustering precision/recall/F1 over
 *   every pair of reports in the scene: a pair is a true positive if both
 *   reports came from the same site AND ended up linked to the same
 *   incident id; a false merge (FP) if they came from different sites but
 *   were linked to the same incident; a false split (FN) if they came
 *   from the same site but were NOT linked to the same incident.
 *     false-merge rate = FP / (# different-site pairs)
 *     false-split rate = FN / (# same-site pairs)
 *     F1 = 2*TP / (2*TP + FP + FN)
 * - 10 scenes per density (seeds 100-109), same scene reused for both
 *   thresholds. 95% CI is a t-interval (df=9) over the 10 per-scene values.
 */

const path = require('path');
const fs = require('fs');

const {
  findMatchingIncident,
  DEFAULT_CONSOLIDATION_RADIUS_M,
} = require(path.join(__dirname, '..', '..', 'backend', 'services', 'disaster', 'incidentConsolidation'));

const METERS_PER_DEGREE_LAT = 111320;
const REF_LAT = 13.08;
const REF_LON = 80.27;
const HAZARD_TYPE_CODE = 'synthetic_harness_hazard'; // unseeded -> DEFAULT_CONSOLIDATION_RADIUS_M
const N_SITES = 400;
const SCATTER_RADIUS_M = 20;
const SEEDS = Array.from({ length: 10 }, (_, i) => 100 + i);
const THRESHOLDS = [0.5, 0.65];

// mean nearest-neighbour site spacing per density (meters) -- see module
// doc above for how these were chosen and why they are not fitted values.
const DENSITY_MEAN_SPACING_M = {
  dense: 80,
  medium: 200,
  sparse: 500,
};

// --- seeded PRNG (mulberry32) -- deterministic given an integer seed ---
function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function metersToLatLon(dxM, dyM, lat0) {
  const dLat = dyM / METERS_PER_DEGREE_LAT;
  const metersPerDegreeLon = METERS_PER_DEGREE_LAT * Math.cos((lat0 * Math.PI) / 180);
  const dLon = dxM / metersPerDegreeLon;
  return { lat: lat0 + dLat, lon: REF_LON + dLon };
}

function squareSideForDensity(meanSpacingM, nSites) {
  // E[NN] = 0.5 * sqrt(area / n)  =>  area = n * (meanSpacing / 0.5)^2
  const area = nSites * (meanSpacingM / 0.5) ** 2;
  return Math.sqrt(area);
}

/** Builds one scene: 400 sites, each with 2-4 reports, 20m-scattered, in a shuffled arrival order. */
function buildScene(seed, density) {
  const rng = mulberry32(seed * 1000 + density.length); // density folded into seed for distinctness
  const side = squareSideForDensity(DENSITY_MEAN_SPACING_M[density], N_SITES);

  const sites = [];
  for (let i = 0; i < N_SITES; i++) {
    const dx = (rng() - 0.5) * side;
    const dy = (rng() - 0.5) * side;
    const { lat, lon } = metersToLatLon(dx, dy, REF_LAT);
    sites.push({ siteId: i, lat, lon });
  }

  const reports = [];
  for (const site of sites) {
    const nReports = 2 + Math.floor(rng() * 3); // uniform over {2,3,4}
    for (let k = 0; k < nReports; k++) {
      const r = SCATTER_RADIUS_M * Math.sqrt(rng()); // uniform-in-disk
      const theta = rng() * 2 * Math.PI;
      const dx = r * Math.cos(theta);
      const dy = r * Math.sin(theta);
      const { lat, lon } = metersToLatLon(dx, dy, site.lat);
      reports.push({ siteId: site.siteId, lat, lon });
    }
  }

  // Fisher-Yates shuffle with the same seeded rng, continuing its stream
  for (let i = reports.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [reports[i], reports[j]] = [reports[j], reports[i]];
  }

  return { sites, reports, side };
}

// --- in-memory fake Supabase: enough of the chain + filter semantics that
// findMatchingIncident's real query logic (eq/not/gte/lte on `incidents`,
// then .in/.order on `observations` and `incident_evidence_log`) behaves
// exactly as it would against a real Postgres table. ---
function makeFakeSupabase(store) {
  return {
    from(table) {
      const filters = [];
      const chain = {
        select: () => chain,
        eq: (col, val) => { filters.push((row) => row[col] === val); return chain; },
        not: (col, op, val) => {
          if (op === 'eq') filters.push((row) => row[col] !== val);
          return chain;
        },
        gte: (col, val) => { filters.push((row) => row[col] >= val); return chain; },
        lte: (col, val) => { filters.push((row) => row[col] <= val); return chain; },
        in: () => chain,
        order: () => chain,
        then: (resolve) => {
          if (table === 'incidents') {
            const data = store.incidents.filter((row) => filters.every((f) => f(row)));
            return resolve({ data, error: null });
          }
          // No text/hash evidence is simulated in this experiment -- both
          // observations and incident_evidence_log are always empty, so
          // scoreCandidate's hash/text signals stay neutral (0.5) for
          // every candidate, isolating the distance-driven component.
          return resolve({ data: [], error: null });
        },
      };
      return chain;
    },
  };
}

async function runScene(scene, threshold) {
  const store = { incidents: [] };
  const supabase = makeFakeSupabase(store);
  let nextId = 1;
  const reportIncidentId = new Array(scene.reports.length);
  const reportSiteId = new Array(scene.reports.length);

  for (let i = 0; i < scene.reports.length; i++) {
    const report = scene.reports[i];
    const matched = await findMatchingIncident({
      supabase,
      hazardTypeCode: HAZARD_TYPE_CODE,
      latitude: report.lat,
      longitude: report.lon,
      description: null,
      photoHash: null,
      consolidationThreshold: threshold,
    });
    let incidentId;
    if (matched) {
      incidentId = matched.id;
    } else {
      incidentId = `inc-${nextId++}`;
      store.incidents.push({
        id: incidentId,
        hazard_type_code: HAZARD_TYPE_CODE,
        centroid_latitude: report.lat,
        centroid_longitude: report.lon,
        status: 'open',
        last_observed_at: new Date().toISOString(),
      });
    }
    reportIncidentId[i] = incidentId;
    reportSiteId[i] = report.siteId;
  }

  // Pairwise evaluation over every pair of reports in the scene.
  let tp = 0, fp = 0, fn = 0, tn = 0;
  let sameSitePairs = 0, diffSitePairs = 0;
  const n = scene.reports.length;
  for (let i = 0; i < n; i++) {
    for (let j = i + 1; j < n; j++) {
      const sameSite = reportSiteId[i] === reportSiteId[j];
      const sameIncident = reportIncidentId[i] === reportIncidentId[j];
      if (sameSite) sameSitePairs++; else diffSitePairs++;
      if (sameSite && sameIncident) tp++;
      else if (!sameSite && sameIncident) fp++;
      else if (sameSite && !sameIncident) fn++;
      else tn++;
    }
  }

  const precision = tp + fp === 0 ? 1 : tp / (tp + fp);
  const recall = tp + fn === 0 ? 1 : tp / (tp + fn);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  const falseMergeRate = diffSitePairs === 0 ? 0 : fp / diffSitePairs;
  const falseSplitRate = sameSitePairs === 0 ? 0 : fn / sameSitePairs;

  return {
    nReports: n,
    nIncidents: store.incidents.length,
    tp, fp, fn, tn,
    sameSitePairs, diffSitePairs,
    precision, recall, f1,
    falseMergeRate, falseSplitRate,
  };
}

// t-critical values for a 95% two-sided CI, by degrees of freedom (df = n-1)
const T_CRIT_95 = { 9: 2.262 };

function meanAndCI(values) {
  const n = values.length;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  const variance = values.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1);
  const sd = Math.sqrt(variance);
  const sem = sd / Math.sqrt(n);
  const tCrit = T_CRIT_95[n - 1];
  if (tCrit === undefined) throw new Error(`No t-critical value tabulated for df=${n - 1}`);
  return { mean, ci_lo: mean - tCrit * sem, ci_hi: mean + tCrit * sem, sd, n };
}

async function main() {
  const outDir = __dirname; // this script already lives in supplementary/results/
  fs.mkdirSync(outDir, { recursive: true });

  const rawRows = [];
  const densities = ['sparse', 'medium', 'dense'];

  for (const density of densities) {
    for (const seed of SEEDS) {
      const scene = buildScene(seed, density);
      for (const threshold of THRESHOLDS) {
        const result = await runScene(scene, threshold);
        rawRows.push({
          density,
          threshold,
          seed,
          n_sites: N_SITES,
          n_reports: result.nReports,
          n_incidents_predicted: result.nIncidents,
          scene_side_m: scene.side.toFixed(1),
          tp: result.tp,
          fp: result.fp,
          fn: result.fn,
          tn: result.tn,
          same_site_pairs: result.sameSitePairs,
          diff_site_pairs: result.diffSitePairs,
          precision: result.precision,
          recall: result.recall,
          f1: result.f1,
          false_merge_rate: result.falseMergeRate,
          false_split_rate: result.falseSplitRate,
        });
        console.log(
          `density=${density} threshold=${threshold} seed=${seed} -> F1=${result.f1.toFixed(4)} ` +
          `falseMerge=${result.falseMergeRate.toFixed(4)} falseSplit=${result.falseSplitRate.toFixed(4)} ` +
          `(reports=${result.nReports}, predicted incidents=${result.nIncidents})`
        );
      }
    }
  }

  // Raw per-scene CSV
  const rawHeader = Object.keys(rawRows[0]);
  const rawCsv = [rawHeader.join(',')]
    .concat(rawRows.map((r) => rawHeader.map((h) => r[h]).join(',')))
    .join('\n');
  fs.writeFileSync(path.join(outDir, 'E11_consolidation_js_harness_raw.csv'), rawCsv + '\n');

  // Python reference numbers as GIVEN in the task text (order: sparse, medium, dense)
  const PYTHON_REFERENCE = {
    0.5: { sparse: 0.88, medium: 0.63, dense: 0.29 },
    0.65: { sparse: 0.87, medium: 0.84, dense: 0.73 },
  };
  const DISAGREEMENT_THRESHOLD = 0.02;

  const summaryRows = [];
  for (const threshold of THRESHOLDS) {
    for (const density of densities) {
      const sceneRows = rawRows.filter((r) => r.density === density && r.threshold === threshold);
      const f1Stats = meanAndCI(sceneRows.map((r) => r.f1));
      const fmStats = meanAndCI(sceneRows.map((r) => r.false_merge_rate));
      const fsStats = meanAndCI(sceneRows.map((r) => r.false_split_rate));
      const pythonF1 = PYTHON_REFERENCE[threshold][density];
      const absDiff = Math.abs(f1Stats.mean - pythonF1);
      summaryRows.push({
        threshold,
        density,
        js_f1_mean: f1Stats.mean,
        js_f1_ci_lo: f1Stats.ci_lo,
        js_f1_ci_hi: f1Stats.ci_hi,
        js_false_merge_mean: fmStats.mean,
        js_false_merge_ci_lo: fmStats.ci_lo,
        js_false_merge_ci_hi: fmStats.ci_hi,
        js_false_split_mean: fsStats.mean,
        js_false_split_ci_lo: fsStats.ci_lo,
        js_false_split_ci_hi: fsStats.ci_hi,
        python_reference_f1: pythonF1,
        abs_diff_js_vs_python_f1: absDiff,
        disagreement_over_0_02: absDiff > DISAGREEMENT_THRESHOLD ? 'YES' : 'no',
      });
    }
  }

  const summaryHeader = Object.keys(summaryRows[0]);
  const summaryCsv = [summaryHeader.join(',')]
    .concat(summaryRows.map((r) => summaryHeader.map((h) => r[h]).join(',')))
    .join('\n');
  fs.writeFileSync(path.join(outDir, 'E11_consolidation_js_harness_summary.csv'), summaryCsv + '\n');

  console.log('\n=== SUMMARY (JS harness vs Python reference given in the task) ===');
  for (const row of summaryRows) {
    console.log(
      `threshold=${row.threshold} density=${row.density}: ` +
      `JS F1=${row.js_f1_mean.toFixed(3)} [${row.js_f1_ci_lo.toFixed(3)}, ${row.js_f1_ci_hi.toFixed(3)}] ` +
      `vs Python F1=${row.python_reference_f1} -> abs diff=${row.abs_diff_js_vs_python_f1.toFixed(3)} ` +
      `${row.disagreement_over_0_02 === 'YES' ? '*** DISAGREEMENT > 0.02 ***' : '(within 0.02)'}`
    );
  }

  console.log(`\nDEFAULT_CONSOLIDATION_RADIUS_M used throughout: ${DEFAULT_CONSOLIDATION_RADIUS_M} m`);
  console.log(`Raw CSV:     ${path.join(outDir, 'E11_consolidation_js_harness_raw.csv')}`);
  console.log(`Summary CSV: ${path.join(outDir, 'E11_consolidation_js_harness_summary.csv')}`);
}

main().catch((err) => {
  console.error('Harness failed:', err);
  process.exit(1);
});
