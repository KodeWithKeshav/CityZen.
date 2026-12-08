/**
 * Paper Supplementary S2 -- reproducible end-to-end smoke test.
 *
 * Runs the live disaster-intelligence pipeline at one fixed test location
 * (Chennai, 13.0827, 80.2707) against the real external feeds this app
 * already depends on (NASA SRTM/elevation, NASA POWER, USGS, Open-Meteo,
 * Copernicus GloFAS via Open-Meteo, OSRM) and writes a single timestamped
 * JSON evidence file to backend/scripts/out/.
 *
 * Exercises, in order:
 *   1. Flood Retention Index        (floodEnvironment/floodRetentionIndex.js)
 *   2. Seismic risk                 (multiHazard/seismicRiskService.js)
 *   3. Landslide trigger            (multiHazard/landslideWashoutService.js)
 *   4. Pavement washout             (multiHazard/landslideWashoutService.js)
 *   5. Compound cascades            (multiHazard/compoundCascadesService.js)
 *   6. OSRM ambulance baseline      (multiHazard/roadNetworkIsolation.js)
 *
 * Every step is wrapped so a single feed being down (network failure, rate
 * limit, outage) is recorded as `{ available: false, reason }` in the
 * output and does NOT stop the script or crash the process -- the same
 * never-throws discipline every service module above already follows on
 * its own. No scoring constant, threshold, weight or formula is touched
 * here; this script only calls the existing services and records what they
 * return.
 *
 * Usage: node backend/scripts/paperSmokeTest.js
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const { computeFloodRetentionIndex } = require('../services/disaster/floodEnvironment/floodRetentionIndex');
const { assessSeismicRisk } = require('../services/disaster/multiHazard/seismicRiskService');
const { assessLandslideTrigger, assessPavementWashout } = require('../services/disaster/multiHazard/landslideWashoutService');
const { assessCompoundCascades } = require('../services/disaster/multiHazard/compoundCascadesService');
const { computeRoadNetworkIsolation } = require('../services/disaster/multiHazard/roadNetworkIsolation');
const { getWeather } = require('../services/weather_service');

// Fixed paper test location (Chennai) -- see paper section on reproducibility.
const TEST_LOCATION = { name: 'Chennai, India', latitude: 13.0827, longitude: 80.2707 };

// Fixed, documented facility for the OSRM ambulance baseline (Rajiv Gandhi
// Government General Hospital, Chennai) -- used instead of a live
// Nominatim/Google Places lookup so this leg of the smoke test has no
// additional, optional-API-key dependency and is fully reproducible from a
// clean checkout with zero keys configured.
const FIXED_AMBULANCE_FACILITY = {
  name: 'Rajiv Gandhi Government General Hospital (fixed, documented test facility)',
  type: 'hospital',
  latitude: 13.0836,
  longitude: 80.2745,
};

// A synthetic, not-persisted incident object -- same shape every service
// below already expects from a real `incidents` row. hazard_type_code is
// flooded_road so every pipeline stage (seismic, landslide, washout,
// cascades, and the route-blocking OSRM leg) is actually applicable and
// exercised at this one location, rather than short-circuiting on
// "not applicable to this hazard type".
function buildTestIncident() {
  return {
    id: 'paper-smoke-test',
    hazard_type_code: 'flooded_road',
    centroid_latitude: TEST_LOCATION.latitude,
    centroid_longitude: TEST_LOCATION.longitude,
    status: 'open',
    last_observed_at: new Date().toISOString(),
  };
}

function getGitCommitHash() {
  try {
    return execSync('git rev-parse HEAD', { cwd: path.join(__dirname, '..', '..'), encoding: 'utf8' }).trim();
  } catch (err) {
    return null;
  }
}

/**
 * Runs one pipeline step, never letting it throw out of the smoke test --
 * an unexpected exception is recorded the same way a service's own
 * `{ available: false, reason }` result is, so a single broken/unreachable
 * feed can never crash the whole run.
 */
async function runStep(label, fn) {
  try {
    const result = await fn();
    return { label, result };
  } catch (err) {
    return { label, result: { available: false, reason: `unhandled error: ${err.message}` } };
  }
}

/**
 * Walk a result tree and collect every `{ available: false, reason }` leaf
 * found anywhere in it, tagged with the step label and its path -- this is
 * how the output surfaces "any feed that failed or was unavailable"
 * without having to special-case each service's own nesting.
 */
function collectUnavailable(label, node, pathParts, out) {
  if (!node || typeof node !== 'object') return;
  if (node.available === false) {
    out.push({ step: label, path: pathParts.join('.') || '(root)', reason: node.reason || 'no reason given' });
  }
  for (const [key, value] of Object.entries(node)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      collectUnavailable(label, value, [...pathParts, key], out);
    }
  }
}

async function main() {
  const incident = buildTestIncident();
  const { latitude, longitude } = TEST_LOCATION;

  const retentionStep = await runStep('floodRetentionIndex', () => computeFloodRetentionIndex(latitude, longitude));
  const retention = retentionStep.result;

  // Reuse the retention step's already-fetched NASA SRTM/POWER readings
  // (when available) so the landslide/washout steps don't double-query the
  // same external APIs -- same reuse the real orchestrator
  // (multiHazard/multiHazardOrchestrator.js) does.
  const inputs = retention?.basis?.inputs || {};
  const slopeDeg = Number.isFinite(Number(inputs?.slope?.slopeDeg)) ? Number(inputs.slope.slopeDeg) : null;
  const rootWetness = Number.isFinite(Number(inputs?.soil?.rootWetness)) ? Number(inputs.soil.rootWetness) : null;
  const cumulativeRainfallMm = Number.isFinite(Number(inputs?.soil?.cumulativeRainfallMm))
    ? Number(inputs.soil.cumulativeRainfallMm)
    : null;
  const retentionTier = retention?.retentionTier || null;

  const weatherStep = await runStep('weather_service.getWeather', () => getWeather(latitude, longitude));
  const isHeavyRainExpected = Boolean(weatherStep.result?.isHeavyRainExpected);

  const seismicStep = await runStep('seismicRisk', () => assessSeismicRisk(incident, { slopeDeg, rootWetness }));

  const landslideStep = await runStep('landslideTrigger', () =>
    Promise.resolve(
      assessLandslideTrigger({
        hazardTypeCode: incident.hazard_type_code,
        slopeDeg,
        rootWetness,
        cumulativeRainfallMm,
        isHeavyRainExpected,
        nearbyQuakeMmi: seismicStep?.result?.available && seismicStep.result.hasRecentQuake ? seismicStep.result.estimatedMmi : null,
      })
    )
  );

  const washoutStep = await runStep('pavementWashout', () =>
    Promise.resolve(
      assessPavementWashout({
        hazardTypeCode: incident.hazard_type_code,
        rootWetness,
        cumulativeRainfallMm,
        isHeavyRainExpected,
        retentionTier,
        geometry: null,
      })
    )
  );

  const cascadesStep = await runStep('compoundCascades', () =>
    assessCompoundCascades(incident, { nearbyOpenIncidents: [], rootWetness, retentionTier })
  );

  const ambulanceStep = await runStep('osrmAmbulanceBaseline', () =>
    computeRoadNetworkIsolation(incident, { openBlockingIncidents: [], facility: FIXED_AMBULANCE_FACILITY })
  );

  const steps = [retentionStep, weatherStep, seismicStep, landslideStep, washoutStep, cascadesStep, ambulanceStep];

  const unavailableFeeds = [];
  for (const step of steps) collectUnavailable(step.label, step.result, [], unavailableFeeds);

  const output = {
    paperSupplement: 'S2 -- reproducible end-to-end smoke test',
    generatedAt: new Date().toISOString(),
    gitCommitHash: getGitCommitHash(),
    testLocation: TEST_LOCATION,
    testIncident: incident,
    ambulanceBaselineFacility: FIXED_AMBULANCE_FACILITY,
    results: {
      floodRetentionIndex: retentionStep.result,
      weather: weatherStep.result,
      seismicRisk: seismicStep.result,
      landslideTrigger: landslideStep.result,
      pavementWashout: washoutStep.result,
      compoundCascades: cascadesStep.result,
      osrmAmbulanceBaseline: ambulanceStep.result,
    },
    unavailableFeeds,
  };

  const outDir = path.join(__dirname, 'out');
  fs.mkdirSync(outDir, { recursive: true });
  const dateStamp = output.generatedAt.slice(0, 10); // YYYY-MM-DD
  const outPath = path.join(outDir, `smoke_${dateStamp}.json`);
  fs.writeFileSync(outPath, JSON.stringify(output, null, 2));

  console.log(`Paper smoke test (S2) complete. Wrote ${outPath}`);
  console.log(`git commit: ${output.gitCommitHash}`);
  if (unavailableFeeds.length > 0) {
    console.log(`${unavailableFeeds.length} feed(s) unavailable this run:`);
    for (const f of unavailableFeeds) console.log(`  - [${f.step}] ${f.path}: ${f.reason}`);
  } else {
    console.log('All feeds available this run.');
  }
}

main().catch((err) => {
  // Should be unreachable (every step above is already wrapped by
  // runStep), kept only as a last-resort guard so the process still exits
  // cleanly with a visible error instead of an unhandled rejection.
  console.error('Paper smoke test failed unexpectedly:', err);
  process.exitCode = 1;
});
