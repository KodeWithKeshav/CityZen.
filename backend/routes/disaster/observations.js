/**
 * Citizen-facing disaster observation API -- the redesign of the civic
 * app's routes/complaints.js for the post-disaster-damage-intelligence use
 * case. An "observation" is one submitted report; it is evidence ABOUT a
 * (possibly already-tracked) "incident" -- see services/disaster/
 * incidentConsolidation.js for how the two get linked, and the proposal's
 * explicit instruction (section 4) that the two must never be conflated.
 */

const express = require('express');
const router = express.Router();

const { evaluate: evaluateIntegrity } = require('../../services/ReportIntegrityService');
const { analyzeTextAuthenticityBlended } = require('../../services/disaster/textAuthenticity');
const { computeImageHash } = require('../../services/perceptualHash');
const { validateObservationEvidence, explainObservationEvidence } = require('../../services/disaster/evidenceVerification');
const { findMatchingIncident } = require('../../services/disaster/incidentConsolidation');
const { getConsolidationThreshold } = require('../../config/consolidationConfig');
const { computePriority } = require('../../services/disaster/priorityEngine');
const { estimatePotholeGeometry } = require('../../services/disaster/potholeGeometry');
const { computeFloodRetentionIndex } = require('../../services/disaster/floodEnvironment/floodRetentionIndex');
const { computeImpactSeverity } = require('../../services/disaster/floodEnvironment/floodImpactSeverity');
const { assessCompoundEventRisk } = require('../../services/disaster/floodEnvironment/compoundEventRisk');
const { computeMultiHazardIntelligence } = require('../../services/disaster/multiHazard/multiHazardOrchestrator');

function getSupabase(req) {
  return req.app.get('supabase');
}

/**
 * POST /validate-evidence
 * Pre-submit check: does this already-uploaded photo (e.g. a Cloudinary
 * URL) support the declared hazard type? Same "verify before you commit"
 * pattern as the civic app's /image-analysis/validate-image.
 */
router.post('/validate-evidence', async (req, res) => {
  try {
    const { imageUrl, hazardTypeCode } = req.body || {};
    if (!imageUrl) {
      return res.status(400).json({ success: false, message: 'imageUrl is required' });
    }
    const result = await validateObservationEvidence(imageUrl, hazardTypeCode);
    res.json({ success: true, result });
  } catch (error) {
    console.error('❌ /validate-evidence error:', error.message);
    res.status(500).json({ success: false, message: 'Evidence validation failed', error: error.message });
  }
});

/**
 * POST /explain
 * Re-runs the disaster SAM3 workflow against an already-submitted
 * observation's photo and returns an annotated overlay + explanation --
 * powers the admin "Explain AI" panel.
 */
router.post('/explain', async (req, res) => {
  try {
    const { imageUrl, hazardTypeCode } = req.body || {};
    if (!imageUrl) {
      return res.status(400).json({ success: false, message: 'imageUrl is required' });
    }
    const result = await explainObservationEvidence(imageUrl, hazardTypeCode);
    res.json({ success: true, ...result });
  } catch (error) {
    console.error('❌ /explain error:', error.message);
    res.status(500).json({ success: false, message: 'Evidence explanation failed', error: error.message });
  }
});

/**
 * POST /submit
 * Main citizen flow: integrity check -> text authenticity -> evidence
 * verification (new SAM3 disaster workflow) -> incident consolidation
 * (merge into an existing incident, or create a new one) -> priority
 * recompute -> insert the observation (with its own evidence_state and
 * verification results retained, regardless of which incident it merges
 * into -- see database/disaster/001_core_schema.sql module doc).
 */
router.post('/submit', async (req, res) => {
  const supabase = getSupabase(req);
  try {
    const {
      hazardTypeCode,
      title,
      description,
      language,
      imageUrls,
      audioUrl,
      latitude,
      longitude,
      locationAccuracyM,
      locationAddress,
      locationPrivacyLevel,
      deviceTiltDeg,
      deviceHeadingDeg,
      browserTimezone,
      tampered,
    } = req.body || {};

    if (!hazardTypeCode || !Number.isFinite(Number(latitude)) || !Number.isFinite(Number(longitude))) {
      return res.status(400).json({ success: false, message: 'hazardTypeCode, latitude and longitude are required' });
    }

    const lat = Number(latitude);
    const lon = Number(longitude);
    const primaryImageUrl = Array.isArray(imageUrls) && imageUrls.length > 0 ? imageUrls[0] : null;

    // 1. Integrity check (VPN/timezone/tamper detection) -- fails open if
    // unconfigured, same as the civic app's /submit. A failed check is
    // recorded, not auto-rejected -- it strongly discounts evidence
    // confidence instead (see priorityEngine.js's evidenceConfidenceDimension).
    const integrity = await evaluateIntegrity({ req, latitude: lat, longitude: lon, browserTimezone, tampered });

    // 2. Text authenticity (reused unchanged from the civic app -- category
    // match + text-quality heuristics, multilingual model blend).
    let authenticity = { authenticityScore: 0.7, hardBlocked: false, flagged: false };
    if (description) {
      try {
        authenticity = await analyzeTextAuthenticityBlended({
          text: description,
          title,
          category: hazardTypeCode,
          language,
        });
      } catch (textErr) {
        console.warn('⚠️ Text authenticity check failed (continuing with neutral default):', textErr.message);
      }
    }
    if (authenticity.hardBlocked) {
      return res.status(400).json({
        success: false,
        message: 'This report could not be submitted -- its description does not look genuine or on-topic. Please re-check the details and try again.',
      });
    }

    // 3. Evidence verification against the NEW disaster SAM3 workflow (see
    // module doc -- a separate workflow from the civic app's, untouched).
    let verification = { success: false, confidence: 0, allowUpload: true, categoryMatch: null, reason: 'No image provided' };
    if (primaryImageUrl) {
      verification = await validateObservationEvidence(primaryImageUrl, hazardTypeCode);
      if (verification.success && verification.allowUpload === false) {
        return res.status(400).json({ success: false, message: verification.reason, verification });
      }
    }

    // 3b. Pothole geometry: for hazard types whose severity_model is
    // 'geometry' (currently just 'pothole'), reuse the civic app's
    // already-built homography+depth pipeline (see potholeGeometry.js's
    // module doc) to turn the photo into a real width/depth/area estimate
    // instead of a confidence-only severity proxy. No-ops (not_applicable)
    // for every other hazard type.
    let geometry = { status: 'not_applicable' };
    if (primaryImageUrl) {
      geometry = await estimatePotholeGeometry(primaryImageUrl, hazardTypeCode, deviceTiltDeg);
      if (geometry.status === 'failed') {
        console.warn('⚠️ Pothole geometry estimation failed (continuing with classification-tier severity):', geometry.error);
      }
    }

    // 4. Whole-photo perceptual hash, for incident consolidation (reused
    // unchanged from the civic app).
    let photoHash = null;
    if (primaryImageUrl) {
      try {
        const axios = require('axios');
        const imgRes = await axios.get(primaryImageUrl, { responseType: 'arraybuffer', timeout: 15000 });
        photoHash = await computeImageHash(Buffer.from(imgRes.data));
      } catch (hashErr) {
        console.warn('⚠️ Could not compute photo hash (continuing without it):', hashErr.message);
      }
    }

    // 5. Incident consolidation: does this observation describe an
    // already-tracked incident, or a new one? Read the threshold once so
    // the decision and the evidence-log row below (step 8) agree on
    // exactly the same value even if the env is edited mid-request.
    const consolidationThresholdUsed = getConsolidationThreshold();
    const matchedIncident = await findMatchingIncident({
      supabase,
      hazardTypeCode,
      latitude: lat,
      longitude: lon,
      description,
      photoHash,
      consolidationThreshold: consolidationThresholdUsed,
    });

    let incident = matchedIncident;
    let isNewIncident = false;
    if (!incident) {
      isNewIncident = true;
      const { data: created, error: createErr } = await supabase
        .from('incidents')
        .insert({
          hazard_type_code: hazardTypeCode,
          centroid_latitude: lat,
          centroid_longitude: lon,
          status: 'open',
          first_observed_at: new Date().toISOString(),
          last_observed_at: new Date().toISOString(),
          observation_count: 0,
        })
        .select()
        .single();
      if (createErr) throw createErr;
      incident = created;
    }

    // 6. Evidence state: ai_assessed once verification has run; corroborated
    // if this observation merged into an ALREADY-EXISTING incident (proposal
    // section: evidence states must not be conflated -- see
    // database/disaster/001_core_schema.sql module doc).
    const evidenceState = !isNewIncident ? 'corroborated' : (primaryImageUrl ? 'ai_assessed' : 'reported');

    const integrityFlags = {
      blocked: false,
      vpnOrProxy: integrity?.vpn?.isVpnOrProxy || false,
      timezoneMismatch: integrity?.timezone?.mismatch || false,
      clientTamperSignals: integrity?.tampered || false,
    };

    // 7. Insert the observation -- the original report, retained untouched
    // regardless of which incident it merges into.
    const { data: observation, error: obsErr } = await supabase
      .from('observations')
      .insert({
        reporter_id: req.user?.id || null,
        hazard_type_code: hazardTypeCode,
        title: title || null,
        description: description || null,
        language: language || 'en',
        status: 'submitted',
        evidence_state: evidenceState,
        image_urls: imageUrls || null,
        audio_url: audioUrl || null,
        location_latitude: lat,
        location_longitude: lon,
        location_accuracy_m: Number.isFinite(Number(locationAccuracyM)) ? Number(locationAccuracyM) : null,
        location_address: locationAddress || null,
        location_privacy_level: locationPrivacyLevel || 'exact',
        device_tilt_deg: Number.isFinite(Number(deviceTiltDeg)) ? Number(deviceTiltDeg) : null,
        device_heading_deg: Number.isFinite(Number(deviceHeadingDeg)) ? Number(deviceHeadingDeg) : null,
        verification_result: geometry.status === 'completed' ? { ...verification, geometry } : verification,
        text_authenticity_score: Number.isFinite(authenticity.authenticityScore) ? authenticity.authenticityScore : null,
        integrity_flags: integrityFlags,
        incident_id: incident.id,
      })
      .select()
      .single();
    if (obsErr) throw obsErr;

    // 8. Append an evidence-log reading -- this is what the priority
    // engine's severity/time_and_change dimensions consume (see
    // priorityEngine.js, which already prefers a real measurement's
    // severity_x over the classification-tier fallback below the moment
    // one exists). A geometry reading (currently: pothole) is a direct
    // physical measurement, so it overrides the confidence-weighted
    // baseline proxy used for every other, classification-only hazard type.
    const { getBaselineSeverity } = require('../../services/disaster/priorityConfig');
    const baselineSeverity = getBaselineSeverity(hazardTypeCode);
    const modelConfidence = Number(verification?.confidence);
    const classificationSeverity = Math.max(
      0,
      Math.min(1, baselineSeverity * (Number.isFinite(modelConfidence) ? Math.max(0.5, Math.min(1, modelConfidence)) : 0.75))
    );
    const measuredSeverity = geometry.status === 'completed' ? geometry.severityX : classificationSeverity;
    const measurementTrust = geometry.status === 'completed'
      ? Math.max(0.3, Math.min(1, geometry.result.confidence))
      : (Number.isFinite(modelConfidence) ? Math.max(0.3, Math.min(1, modelConfidence)) : 0.5);

    // Consolidation decision metadata -- recorded on every evidence-log row
    // (new incident or merge alike) so a retuned CONSOLIDATION_THRESHOLD
    // never changes past behaviour silently: the exact threshold and, when
    // there was a candidate to score against, the match score it was
    // compared against are preserved alongside the evidence they produced.
    const consolidationMeta = {
      threshold: consolidationThresholdUsed,
      matchScore: matchedIncident ? matchedIncident._matchScore : null,
      merged: !isNewIncident,
    };

    const { error: evidenceLogErr } = await supabase.from('incident_evidence_log').insert({
      incident_id: incident.id,
      observation_id: observation.id,
      severity_x: measuredSeverity,
      trust_weight: measurementTrust,
      source: isNewIncident ? 'citizen_report' : 'duplicate_photo',
      raw_payload: geometry.status === 'completed'
        ? { verification, authenticityScore: authenticity.authenticityScore, geometry, consolidation: consolidationMeta }
        : { verification, authenticityScore: authenticity.authenticityScore, consolidation: consolidationMeta },
      crop_phash: photoHash,
    });
    if (evidenceLogErr) console.error('⚠️ Failed to record incident_evidence_log row:', evidenceLogErr.message);

    // 9. Recompute this incident's priority with the new evidence.
    const { data: evidenceLog } = await supabase
      .from('incident_evidence_log')
      .select('*')
      .eq('incident_id', incident.id)
      .order('measured_at', { ascending: true });

    const nowIso = new Date().toISOString();
    const incidentForScoring = { ...incident, last_observed_at: nowIso };
    const priorityResult = await computePriority(incidentForScoring, observation, evidenceLog || []);

    const previousTier = incident.priority_tier || null;
    const previousScore = incident.priority_score ?? null;

    const { data: updatedIncident, error: updateErr } = await supabase
      .from('incidents')
      .update({
        centroid_latitude: lat,
        centroid_longitude: lon,
        last_observed_at: nowIso,
        observation_count: (incident.observation_count || 0) + 1,
        priority_score: priorityResult.priorityScore,
        priority_tier: priorityResult.priorityTier,
        priority_breakdown: priorityResult.breakdown,
        severity_score: priorityResult.breakdown.dimensions.severity.value,
        severity_basis: priorityResult.breakdown.dimensions.severity.basis,
        evidence_confidence: priorityResult.breakdown.dimensions.evidenceConfidence.value,
        evidence_confidence_basis: priorityResult.breakdown.dimensions.evidenceConfidence.basis,
        accessibility_isolation_score: priorityResult.breakdown.dimensions.accessibilityIsolation.available
          ? priorityResult.breakdown.dimensions.accessibilityIsolation.value
          : null,
        accessibility_basis: priorityResult.breakdown.dimensions.accessibilityIsolation.basis,
        population_impact_basis: priorityResult.breakdown.dimensions.populationImpact.basis,
        critical_infrastructure: priorityResult.breakdown.dimensions.criticalInfrastructure.facilityAnalysis || null,
        updated_at: nowIso,
      })
      .eq('id', incident.id)
      .select()
      .single();
    if (updateErr) throw updateErr;

    if (previousTier !== priorityResult.priorityTier) {
      const { error: historyErr } = await supabase.from('priority_history').insert({
        incident_id: incident.id,
        old_score: previousScore,
        new_score: priorityResult.priorityScore,
        old_tier: previousTier,
        new_tier: priorityResult.priorityTier,
        reason: isNewIncident ? 'new incident created' : 'new corroborating observation',
        breakdown: priorityResult.breakdown,
      });
      if (historyErr) console.error('⚠️ Failed to record priority_history row:', historyErr.message);
    }

    // 10. Flood Environmental Intelligence (real NASA SRTM slope + NASA
    // POWER soil-saturation/rainfall -- see services/disaster/
    // floodEnvironment/). Every currently-active hazard type is
    // group_name='flood' (database/disaster/002_seed_data.sql), so this
    // runs unconditionally for now; add a hazard_types.group_name check
    // here if a non-flood hazard type is ever activated. Best-effort and
    // never blocks/fails the submission response -- same discipline as
    // potholeGeometry.js above.
    let environmentalIntel = null;
    try {
      const retention = await computeFloodRetentionIndex(lat, lon, { supabase, excludeIncidentId: incident.id });
      const impact = retention.available
        ? computeImpactSeverity(priorityResult.breakdown.dimensions.severity.value, retention)
        : { available: false, reason: retention.reason };
      const compound = await assessCompoundEventRisk({ latitude: lat, longitude: lon }, retention.retentionTier, updatedIncident.status);

      // Isolation-duration compounding: an incident that is BOTH isolating
      // (Access-Loss Index, services/disaster/accessibilityIndex.js) AND
      // slow-draining is a materially worse response problem than either
      // alone -- "cut off right now" vs. "cut off for a long time". Pure
      // combination of two already-computed values, no new data source.
      // 0.6 is a documented engineering threshold (not fitted), same
      // convention as this file's other thresholds.
      const EXTENDED_ISOLATION_SCORE_THRESHOLD = 0.6;
      const isolationDim = priorityResult.breakdown.dimensions.accessibilityIsolation;
      const slowDrainingTiers = new Set(['slow', 'prolonged']);
      const extendedIsolationRisk = Boolean(
        isolationDim?.available && isolationDim.value >= EXTENDED_ISOLATION_SCORE_THRESHOLD &&
        retention.available && slowDrainingTiers.has(retention.retentionTier)
      );
      const extendedIsolationBasis = extendedIsolationRisk
        ? `isolation score ${isolationDim.value.toFixed(2)} >= ${EXTENDED_ISOLATION_SCORE_THRESHOLD} AND retention tier "${retention.retentionTier}" -- this route may stay cut off for longer than a typical isolating incident`
        : null;

      const { data: withIntel, error: intelErr } = await supabase
        .from('incidents')
        .update({
          retention_index: retention.available ? retention.retentionIndex : null,
          retention_tier: retention.available ? retention.retentionTier : null,
          retention_basis: retention.available ? retention.basis : { available: false, reason: retention.reason },
          impact_severity_tier: impact.available ? impact.impactTier : null,
          impact_severity_basis: impact.available ? impact.basis : { available: false, reason: impact.reason },
          compound_event_risk: compound.available ? compound.compoundRisk : false,
          compound_event_basis: compound.available ? { basis: compound.basis } : { available: false, reason: compound.reason },
          extended_isolation_risk: extendedIsolationRisk,
          extended_isolation_basis: extendedIsolationBasis,
          environmental_intel_computed_at: new Date().toISOString(),
        })
        .eq('id', incident.id)
        .select()
        .single();
      if (intelErr) throw intelErr;
      environmentalIntel = { retention, impact, compound, extendedIsolationRisk, extendedIsolationBasis };
      updatedIncident.retention_index = withIntel.retention_index;
      updatedIncident.retention_tier = withIntel.retention_tier;
      updatedIncident.retention_basis = withIntel.retention_basis;
      updatedIncident.impact_severity_tier = withIntel.impact_severity_tier;
      updatedIncident.impact_severity_basis = withIntel.impact_severity_basis;
      updatedIncident.compound_event_risk = withIntel.compound_event_risk;
      updatedIncident.compound_event_basis = withIntel.compound_event_basis;
      updatedIncident.extended_isolation_risk = withIntel.extended_isolation_risk;
      updatedIncident.extended_isolation_basis = withIntel.extended_isolation_basis;
    } catch (intelErr) {
      console.warn('⚠️ Flood environmental intelligence computation failed (continuing without it):', intelErr.message);
    }

    // 11. Multi-Hazard Intelligence (Features #2 Road Cut-Set, #3 USGS Seismic
    // ShakeMap & Aftershock Collapse, #5 NASA LHASA Landslide / Pothole Washout,
    // #7 Compound Utility-Environment Cascades). Reuses already-fetched retention
    // inputs and pothole geometry; best-effort, never blocks submission.
    let multiHazardIntel = null;
    try {
      multiHazardIntel = await computeMultiHazardIntelligence(updatedIncident, {
        supabase,
        retention: environmentalIntel?.retention || null,
        geometry: geometry.status === 'completed' ? geometry : null,
      });
      const { data: withMultiHazard, error: mhErr } = await supabase
        .from('incidents')
        .update({
          network_isolation_intel: multiHazardIntel.networkIsolation,
          seismic_risk_intel: multiHazardIntel.seismicRisk,
          landslide_washout_intel: multiHazardIntel.landslideWashout,
          compound_cascades: multiHazardIntel.compoundCascades,
          multi_hazard_intel_computed_at: multiHazardIntel.computedAt,
        })
        .eq('id', incident.id)
        .select()
        .single();
      if (mhErr) throw mhErr;
      updatedIncident.network_isolation_intel = withMultiHazard.network_isolation_intel;
      updatedIncident.seismic_risk_intel = withMultiHazard.seismic_risk_intel;
      updatedIncident.landslide_washout_intel = withMultiHazard.landslide_washout_intel;
      updatedIncident.compound_cascades = withMultiHazard.compound_cascades;
      updatedIncident.multi_hazard_intel_computed_at = withMultiHazard.multi_hazard_intel_computed_at;
    } catch (mhErr) {
      console.warn('⚠️ Multi-hazard intelligence computation failed (continuing without it):', mhErr.message);
    }

    res.status(201).json({
      success: true,
      observation,
      incident: updatedIncident,
      isNewIncident,
      verification,
      priority: { score: priorityResult.priorityScore, tier: priorityResult.priorityTier, breakdown: priorityResult.breakdown },
      environmentalIntel,
      multiHazardIntel,
    });
  } catch (error) {
    console.error('❌ /submit error:', error.message);
    res.status(500).json({ success: false, message: 'Failed to submit observation', error: error.message });
  }
});

/**
 * GET / - paginated/filterable observation list.
 */
router.get('/', async (req, res) => {
  try {
    const supabase = getSupabase(req);
    const { hazardTypeCode, incidentId, status, mine, limit = 50, offset = 0 } = req.query;

    let query = supabase.from('observations').select('*', { count: 'exact' }).order('created_at', { ascending: false });
    if (hazardTypeCode) query = query.eq('hazard_type_code', hazardTypeCode);
    if (incidentId) query = query.eq('incident_id', incidentId);
    if (status) query = query.eq('status', status);
    // "my observations" is resolved from the caller's own JWT (req.user),
    // never from a client-supplied id -- this endpoint has no auth
    // requirement otherwise, so trusting a client-passed reporterId would
    // let anyone enumerate another citizen's reports.
    if (mine === 'true') {
      if (!req.user?.id) return res.status(401).json({ success: false, message: 'Sign in to view your own observations' });
      query = query.eq('reporter_id', req.user.id);
    }
    query = query.range(Number(offset), Number(offset) + Number(limit) - 1);

    const { data, error, count } = await query;
    if (error) throw error;
    res.json({ success: true, observations: data, total: count });
  } catch (error) {
    console.error('❌ GET /observations error:', error.message);
    res.status(500).json({ success: false, message: 'Failed to list observations', error: error.message });
  }
});

/**
 * GET /:id - single observation detail.
 */
router.get('/:id', async (req, res) => {
  try {
    const supabase = getSupabase(req);
    const { data, error } = await supabase.from('observations').select('*').eq('id', req.params.id).single();
    if (error || !data) return res.status(404).json({ success: false, message: 'Observation not found' });
    res.json({ success: true, observation: data });
  } catch (error) {
    console.error('❌ GET /observations/:id error:', error.message);
    res.status(500).json({ success: false, message: 'Failed to load observation', error: error.message });
  }
});

/**
 * POST /:id/confirm - "I can confirm this" (idempotent per user/device).
 */
router.post('/:id/confirm', async (req, res) => {
  try {
    const supabase = getSupabase(req);
    const { deviceId } = req.body || {};
    const userId = req.user?.id || null;
    if (!userId && !deviceId) {
      return res.status(400).json({ success: false, message: 'deviceId is required for guest confirmations' });
    }
    const { error } = await supabase.from('observation_confirmations').insert({
      observation_id: req.params.id,
      user_id: userId,
      device_id: userId ? null : deviceId,
    });
    // Unique index violation = already confirmed -- treat as success, not an error.
    if (error && error.code !== '23505') throw error;
    res.json({ success: true, alreadyConfirmed: error?.code === '23505' });
  } catch (error) {
    console.error('❌ /observations/:id/confirm error:', error.message);
    res.status(500).json({ success: false, message: 'Failed to confirm observation', error: error.message });
  }
});

/**
 * POST /:id/review - an authorised responder/admin marks this observation
 * human_reviewed (see evidence-state module doc). Separate endpoint rather
 * than a generic PATCH so this state transition is always an explicit,
 * audited human action, never a side effect of something else.
 */
router.post('/:id/review', async (req, res) => {
  try {
    if (!req.user || !['admin', 'responder'].includes(req.user.userType)) {
      return res.status(403).json({ success: false, message: 'Only an admin or responder can mark an observation as human-reviewed' });
    }
    const supabase = getSupabase(req);
    const { data, error } = await supabase
      .from('observations')
      .update({ evidence_state: 'human_reviewed', updated_at: new Date().toISOString() })
      .eq('id', req.params.id)
      .select()
      .single();
    if (error) throw error;
    res.json({ success: true, observation: data });
  } catch (error) {
    console.error('❌ /observations/:id/review error:', error.message);
    res.status(500).json({ success: false, message: 'Failed to mark observation as reviewed', error: error.message });
  }
});

module.exports = router;
