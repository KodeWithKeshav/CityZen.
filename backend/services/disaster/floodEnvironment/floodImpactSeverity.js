/**
 * Flood Impact Severity Tier -- combines an incident's existing damage
 * severity (priorityEngine.js's severity dimension, already persisted as
 * incidents.severity_score) with the Flood Retention Index above into a
 * single qualitative tier, on the reasoning that water sitting longer
 * compounds the same initial damage (structural soaking, contamination,
 * extended access loss) beyond what the initial assessment alone implies.
 *
 * Deliberately NOT a FEMA HAZUS-style depth-damage curve or a dollar-cost
 * estimate: this session could not verify HAZUS's actual depth-damage
 * percentage tables from a reachable source (FEMA's technical manual PDF
 * returned 403; no secondary source turned up either), and this app has no
 * measured flood depth to feed one anyway (only pothole observations carry
 * a geometry measurement). Rather than invent currency figures, this
 * produces a qualitative tier with a plain-language, defensible practical
 * meaning -- consistent with how populationImpact.js prefers "unknown" and
 * a documented proxy over a fabricated precise number.
 */

// Retention tiers are exposed as discrete labels (floodRetentionConfig.js);
// this is the midpoint of each band's score range, used only to blend with
// severity below -- an engineering convenience, not a re-measurement.
const RETENTION_TIER_MIDPOINT = {
  quick: 0.125,
  moderate: 0.375,
  slow: 0.625,
  prolonged: 0.875,
};

// How much the retention tier can amplify the base severity score --
// capped at +40%, a documented engineering choice (floodwater sitting
// longer makes the same initial damage worse, but shouldn't on its own
// turn a low-severity report into a critical one).
const MAX_RETENTION_AMPLIFICATION = 0.4;

const IMPACT_TIERS = [
  {
    tier: 'critical',
    min: 0.75,
    meaning: 'High damage severity combined with prolonged water retention -- treat as highest priority; the longer this goes unaddressed, the worse the structural/content damage is likely to get.',
  },
  {
    tier: 'severe',
    min: 0.55,
    meaning: 'Water is likely to persist for a day or more at meaningful depth -- real risk of structural and content damage, and extended access loss.',
  },
  {
    tier: 'moderate',
    min: 0.3,
    meaning: 'Water likely to persist for multiple hours -- moderate risk to ground-floor property and to vehicle/foot access in the affected area.',
  },
  { tier: 'low', min: 0, meaning: 'Standing water expected to clear relatively quickly -- limited risk beyond temporary disruption.' },
];

function getImpactTier(score) {
  const num = Number(score);
  if (!Number.isFinite(num)) return IMPACT_TIERS[IMPACT_TIERS.length - 1];
  for (const band of IMPACT_TIERS) {
    if (num >= band.min) return band;
  }
  return IMPACT_TIERS[IMPACT_TIERS.length - 1];
}

/**
 * @param {number} severityScore - incidents.severity_score, 0-1
 * @param {object} retention - computeFloodRetentionIndex()'s result
 */
function computeImpactSeverity(severityScore, retention) {
  const severity = Number(severityScore);
  if (!Number.isFinite(severity)) {
    return { available: false, reason: 'no severity score available yet' };
  }

  if (!retention?.available) {
    return {
      available: false,
      reason: `retention index unavailable (${retention?.reason || 'unknown'}) -- cannot compound severity with retention duration`,
    };
  }

  const retentionMidpoint = RETENTION_TIER_MIDPOINT[retention.retentionTier] ?? retention.retentionIndex;
  const amplification = 1 + retentionMidpoint * MAX_RETENTION_AMPLIFICATION;
  const impactScore = Math.max(0, Math.min(1, severity * amplification));
  const band = getImpactTier(impactScore);

  return {
    available: true,
    impactScore,
    impactTier: band.tier,
    basis: {
      severityScore: severity,
      retentionTier: retention.retentionTier,
      retentionIndex: retention.retentionIndex,
      amplificationApplied: amplification,
      meaning: band.meaning,
      method: 'severityScore * (1 + retentionTierMidpoint * 0.4), capped to [0,1] -- an engineering compounding heuristic, not a calibrated FEMA/HAZUS depth-damage curve (none could be verified from a reachable source).',
    },
  };
}

module.exports = { computeImpactSeverity, IMPACT_TIERS, getImpactTier, MAX_RETENTION_AMPLIFICATION, RETENTION_TIER_MIDPOINT };
