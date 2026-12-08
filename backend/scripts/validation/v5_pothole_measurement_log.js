/**
 * V5 -- Pothole geometry measurement log export.
 *
 * Reads every `incident_evidence_log` row for a `pothole` incident whose
 * raw_payload.geometry.status is 'completed' (the homography+depth pipeline
 * in services/disaster/potholeGeometry.js -- see raw_payload's exact shape
 * written in routes/disaster/observations.js) and exports the camera-pose
 * assumptions and estimated geometry the model used, with empty columns
 * for the matching tape-measured ground truth to be filled in during a
 * field visit.
 *
 * Reads existing data only; never writes to the database; does not touch
 * potholeGeometryConfig.js's CAMERA_HEIGHT_M/CAMERA_TILT_DEG defaults or
 * potholeGeometryMath.js's geometry formulas.
 *
 * Usage: node backend/scripts/validation/v5_pothole_measurement_log.js
 */

const { getSupabaseClient, writeCsvFile, todayStamp } = require('./_lib');

/**
 * Pure row-builder -- exported for unit testing without a live database.
 * @param {Array<object>} evidenceRows - incident_evidence_log rows, each
 *   with incident_id, measured_at, raw_payload.geometry.{result,status}
 */
function buildMeasurementRows(evidenceRows) {
  const rows = [];
  for (const row of evidenceRows || []) {
    const geometry = row.raw_payload?.geometry;
    if (!geometry || geometry.status !== 'completed') continue;
    const result = geometry.result || {};
    const assumptions = result.assumptions || {};
    rows.push({
      incident_id: row.incident_id,
      observation_id: row.observation_id,
      measured_at: row.measured_at,
      camera_height_m: assumptions.cameraHeightM ?? '',
      camera_tilt_deg: assumptions.cameraTiltDeg ?? '',
      tilt_source: assumptions.tiltSource ?? '',
      estimated_depth_cm: result.depthCm ?? '',
      estimated_area_cm2: result.areaCm2 ?? '',
      estimated_width_cm: result.widthCm ?? '',
      estimated_length_cm: result.lengthCm ?? '',
      model_confidence: result.confidence ?? '',
      geometry_method: geometry.geometryMethod ?? '',
      tape_measured_depth_cm: '',
      tape_measured_area_cm2: '',
      tape_measured_width_cm: '',
      tape_measured_length_cm: '',
      field_visit_notes: '',
    });
  }
  return rows;
}

async function main() {
  const supabase = getSupabaseClient();
  let evidenceRows = [];

  if (supabase) {
    const { data: potholeIncidents, error: incErr } = await supabase
      .from('incidents')
      .select('id')
      .eq('hazard_type_code', 'pothole');
    if (incErr) {
      console.error('⚠️  Failed to read pothole incidents (continuing with 0 rows):', incErr.message);
    } else if (potholeIncidents && potholeIncidents.length > 0) {
      const ids = potholeIncidents.map((i) => i.id);
      const { data, error } = await supabase
        .from('incident_evidence_log')
        .select('incident_id, observation_id, measured_at, raw_payload')
        .in('incident_id', ids)
        .order('measured_at', { ascending: false });
      if (error) {
        console.error('⚠️  Failed to read incident_evidence_log (continuing with 0 rows):', error.message);
      } else {
        evidenceRows = data || [];
      }
    }
  }

  const rows = buildMeasurementRows(evidenceRows);
  const path = writeCsvFile(
    `pothole_measurement_log_v5_${todayStamp()}.csv`,
    ['incident_id', 'observation_id', 'measured_at', 'camera_height_m', 'camera_tilt_deg', 'tilt_source',
     'estimated_depth_cm', 'estimated_area_cm2', 'estimated_width_cm', 'estimated_length_cm', 'model_confidence',
     'geometry_method', 'tape_measured_depth_cm', 'tape_measured_area_cm2', 'tape_measured_width_cm', 'tape_measured_length_cm', 'field_visit_notes'],
    rows
  );
  console.log(`V5: wrote ${rows.length} geometry measurement row(s) to ${path}`);
}

if (require.main === module) {
  main().catch((err) => {
    console.error('V5 export failed unexpectedly:', err);
    process.exitCode = 1;
  });
}

module.exports = { buildMeasurementRows };
