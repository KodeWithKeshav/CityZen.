# Architecture

> This document describes the **disaster-research redesign** (Post-Disaster
> Damage Intelligence) that is currently live. The platform's original
> civic-complaint design is superseded, not deleted — see "Known Legacy Code"
> at the end of this document for exactly which files that affects.

## Overview

CityZen is organized as a monorepo with one backend service and two client
applications, structured in four layers:

```
Clients                  Citizen web/mobile apps  +  Admin situation room / responder app
                                       |
                                       v  HTTPS / REST
Evidence pipeline        Integrity check -> Text authenticity -> Photo check (SAM3) -> Consolidation
                                       |
                                       v
Priority & hazard        Six-dimension priority score, Flood Retention Index, Dark-zone score,
engines                  + other hazard modules (road isolation, earthquake, landslide/washout,
                          compound cascades, pothole measurement)
                                       |
                                       v
Data & feeds              Supabase (PostgreSQL): observations, incidents, evidence log, validation log
                           Open feeds: SRTM, NASA POWER, OpenStreetMap, Open-Meteo, GDACS, IODA, Google Places
```

The backend is the single source of truth: both client applications call the
same REST API, and every scoring step (evidence verification, text
authenticity, priority, retention, dark-zone) happens server-side, so the
result a citizen sees and the result a responder relies on for triage are
always identical.

### System Architecture Diagram

<p align="center">
  <img src="screenshots/architecture_diagram.jpg" alt="CityZen system architecture" width="100%" />
</p>

## Request Flow: Submitting an Observation

An **observation** is one submitted report; it is evidence *about* a
(possibly already-tracked) **incident** — the platform deliberately keeps
this distinction, so a flood that gets reported ten times is one incident
with ten pieces of evidence, not ten separate complaints. The request flow
below is `routes/disaster/observations.js`'s `POST /submit` handler, in the
order it actually runs:

1. **Report integrity** — a VPN/proxy and timezone/tamper check
   (`ReportIntegrityService`). A failed check is recorded, not auto-rejected:
   it strongly discounts the incident's evidence-confidence dimension
   instead of blocking submission outright.
2. **Text authenticity** — a blend of category-match and text-quality
   heuristics with a multilingual zero-shot NLI model (70% model / 30%
   rule-based). A score below **0.25** hard-blocks submission; a score below
   **0.45** lets it through but flags the observation for review.
3. **Photo check** — the new disaster-specific Roboflow SAM3 workflow (ten
   damage classes: flooded road, waterlogged area, collapsed building,
   structural damage, damaged bridge, blocked road/debris, fallen tree,
   fallen electric pole/line, damaged public facility, pothole), checked
   against the citizen's declared hazard type. For pothole reports, the
   photo also drives a homography + device-tilt depth estimate
   (`potholeGeometryMath.js`) instead of a confidence-only severity proxy.
4. **Incident consolidation** — is this observation evidence for an
   already-tracked incident, or a new one? A candidate incident must share
   the same hazard type, lie within its (hazard-type-specific) radius, be
   less than 7 days old, and score above the configurable consolidation
   threshold (default **0.65**) on a weighted blend of position (45%),
   photo-hash similarity (30%), and text similarity (25%). Below threshold,
   a new incident opens; at or above it, the observation links to the
   matched incident and its evidence state becomes `corroborated`.
5. **Evidence-log entry** — every observation appends a row to
   `incident_evidence_log` (a severity measurement, a trust weight, and the
   full raw verification/consolidation payload) — the observation itself is
   never deleted or edited, regardless of which incident it merges into.
6. **Priority recompute** — the incident's six-dimension priority score (see
   below) is recomputed from scratch using the full evidence log, not just
   the new observation.
7. **Responder review** — a human can confirm, correct, or reject the
   AI-assessed state at any point; every state transition is written to the
   evidence log.

### Evidence State Diagram

<p align="center">
  <img src="../supplementary/figures/Fig2_evidence_flow.jpg" alt="Evidence state machine: reported, ai_assessed, corroborated, human_reviewed" width="100%" />
</p>

Raw observations are never deleted or edited. Every state change —
`reported` → `ai_assessed` → `corroborated` → `human_reviewed` — is written
to the evidence log, so the full history behind a priority score is always
reconstructable.

### Legacy UML and Data-Flow Diagrams

The diagrams below describe the platform's **original civic-complaint
design** (one complaint, four-signal priority blend, no incident
consolidation or evidence states) and have not been redrawn for the
disaster redesign. They are kept for reference, matching the rest of the
superseded civic code — see "Known Legacy Code" below.

<p align="center">
  <img src="../frontend/docs/diagrams/sequence.png" alt="Complaint submission sequence diagram (civic-era)" width="90%" />
</p>
<p align="center">
  <img src="../frontend/docs/diagrams/dfd0.png" alt="Data flow diagram - context level (civic-era)" width="80%" />
</p>
<p align="center">
  <img src="../frontend/docs/diagrams/dfd1.png" alt="Data flow diagram - level 1 (civic-era)" width="100%" />
</p>
<p align="center">
  <img src="../frontend/docs/diagrams/dfd2.png" alt="Data flow diagram - AI pipeline, level 2 (civic-era)" width="100%" />
</p>
<p align="center">
  <img src="../frontend/docs/diagrams/usecase.jpg" alt="Use case diagram (civic-era)" width="70%" />
</p>
<p align="center">
  <img src="../frontend/docs/diagrams/activity.png" alt="End-to-end activity diagram (civic-era)" width="100%" />
</p>
<p align="center">
  <img src="../frontend/docs/diagrams/class.png" alt="Class diagram (civic-era)" width="100%" />
</p>

## The Priority Engine

Six dimensions replace the civic app's 4-signal blend (image evidence /
infrastructure / emotion / votes), per the research proposal's "Proposed
Response-Prioritisation Model." Every weight is derived from a documented
**Analytic Hierarchy Process (AHP)** judgment (`services/ahp.js`, Saaty's
method), defined once in `services/disaster/priorityConfig.js`. A dimension
that is `available: false` for a given incident is **excluded**, not
treated as zero risk, and the remaining weights are renormalized.

### Top-Level Dimension Weights

| Dimension | Criticality score (1–9) | Weight |
|---|:---:|:---:|
| Severity (how bad is the damage) | 9 | ~23.7% |
| Accessibility / isolation (does this cut a settlement off from emergency care) | 8 | ~21.1% |
| Evidence confidence (how much can the other dimensions be trusted) | 7 | ~18.4% |
| Critical infrastructure (proximity to hospitals/fire stations/schools) | 6 | ~15.8% |
| Population impact (area-density proxy, not yet a ground-truth count) | 5 | ~13.2% |
| Time and change (recency + observed worsening/improving trend) | 3 | ~7.9% |

AHP consistency ratio: 0. "Time and change" is a literal, descriptive
recency/trend signal (exponential recency decay, half-life 48h, plus a
trend adjustment clamped to ±0.15) — it is never an extrapolated forecast;
the civic app's Kalman trend-filter engine (`services/dynamicPriority/*`) is
deliberately disconnected from this redesign.

### Text Authenticity Blend

Reused unchanged from the civic engine (domain-neutral judgments):

| Signal | Weight |
|---|:---:|
| Category match | ~63.6% |
| Text quality | ~36.4% |

Blended 70% multilingual NLI model / 30% rule-based. Hard-block below 0.25;
flag for review below 0.45.

### Hazard-Type Severity Tiers

Used only when no direct measurement exists yet (e.g. no pothole-geometry
reading):

| Tier | Score | Hazard types |
|---|:---:|---|
| Life-safety critical | 9 | Building damage, bridge/access-route damage |
| High impact | 7 | Flooded road, blocked road/debris, fallen electric pole |
| Moderate impact | 4 | Waterlogged area, fallen tree, pothole |
| Low impact | 2 | Damaged public facility |

### Priority Levels

Same equal-interval convention as the civic engine (an explicit interim
convention, pending real outcome data for quantile/Jenks thresholds):

| Level | Score range |
|---|---|
| CRITICAL | ≥ 0.80 |
| HIGH | ≥ 0.60 |
| MEDIUM | ≥ 0.40 |
| LOW | ≥ 0.20 |
| MINIMAL | < 0.20 |

## Incident Consolidation

`services/disaster/incidentConsolidation.js` scores a new observation
against every open, in-radius, same-hazard-type incident from the last 7
days:

| Match signal | Weight |
|---|:---:|
| Position (haversine distance within radius) | 45% |
| Photo perceptual-hash similarity | 30% |
| Text similarity (token overlap, no ML model) | 25% |

Default consolidation threshold: **0.65** (operator-configurable per
deployment, with per-hazard-type radius overrides; default radius 150m).
Every decision — merge or new incident — is logged with the exact threshold
and match score that produced it, so a retuned threshold never changes past
behavior silently.

## Hazard and Retention Engines

Two hazard-specific scoring engines are evaluated in the paper; several more
exist in the codebase but are not evaluated there (road cut-sets/detours,
earthquake modules, landslide/washout, compound cascades, pothole
measurement — see `services/disaster/multiHazard/`).

### Flood Retention Index

<p align="center">
  <img src="../supplementary/figures/Fig5_replay_index.jpg" alt="Flood Retention Index replayed against observed drainage outcomes" width="100%" />
</p>

`services/disaster/floodEnvironment/floodRetentionIndex.js` combines up to
five factors via AHP weights (`floodRetentionConfig.js`), excluding and
renormalizing over whichever factors are available for a given location:

| Factor | Weight |
|---|:---:|
| Soil saturation (NASA POWER) | ~27.6% |
| Slope (elevation-derived) | ~24.1% |
| Drainage distance (OpenStreetMap) | ~20.7% |
| Rainfall loading (NASA POWER) | ~17.2% |
| Historical pattern | ~10.3% |

| Tier | Index range |
|---|---|
| Prolonged | ≥ 0.75 |
| Slow | ≥ 0.50 |
| Moderate | ≥ 0.25 |
| Quick | < 0.25 |

See [`supplementary/`](../supplementary/) for the full replay methodology,
pre-registration notes, and result tables against 31 real localities across
three Indian floods.

### Dark-Zone Score (Information Dark-Zone Detector)

<p align="center">
  <img src="../supplementary/figures/Fig3_dark_zone_score.jpg" alt="Dark-zone score vs. citizen reports, by alert severity and area density" width="100%" />
</p>

Crowdsourced reporting systematically under-prioritizes the hardest-hit
neighborhoods, because residents there lose power/cellular service or are
busy evacuating. `services/disaster/multiHazard/darkZoneDetector.js` scores
each active hazard zone as:

```
D = (0.55 × severity_weight + 0.45 × area_exposure_weight) × silence_factor + ioda_boost
```

where `silence_factor` is 1.0 at zero nearby citizen reports in the last
48h, decaying to 0.45 at one report, 0.18 at two, and 0 at three or more;
`ioda_boost` adds 0.15 if a live regional internet-outage alert (CAIDA/
Georgia Tech IODA) corroborates a communications blackout. High physical
hazard + populated area + zero citizen reports flags a zone as an
Information Dark Zone recommending field/drone/NDRF reconnaissance.

## AI / ML Components

| Component | Technology | Role |
|---|---|---|
| Photo check | Roboflow (new, disaster-specific SAM3 workflow — a separate workflow asset from the civic app's, untouched) | Detects one of ten disaster-damage classes and whether it matches the declared hazard type. |
| Pothole geometry | Roboflow + homography/depth math (`potholeGeometryMath.js`) | Direct width/depth/area measurement from a single photo + device tilt, overriding the classification-only severity proxy. |
| Text authenticity | Rule-based heuristics + multilingual zero-shot NLI | Category-match and spam/gibberish detection across all supported languages. |
| Speech-to-text | Sarvam AI (10 Indian languages) | Transcribes voice-reported observations. |
| Incident consolidation | Perceptual hash + token-overlap text similarity (no ML model) | Decides whether a new observation is evidence for an existing incident. |
| Flood Retention Index | NASA POWER, Open-Elevation/OpenTopography, OpenStreetMap Overpass | Five-factor AHP-weighted retention estimate per location. |
| Dark-zone detector | `disaster_alerts` (USGS/GDACS/Open-Meteo) + IODA outage feed | Flags populated, actively-hazardous zones with no citizen reports. |

## Data Storage

PostgreSQL via Supabase. Core tables (`database/disaster/001_core_schema.sql`
onward): `hazard_types`, `observations`, `incidents`, `incident_evidence_log`,
`disaster_alerts`, `flood_watch_points`, `observation_confirmations`,
`external_corroboration`, `incident_feedback`, `priority_history`,
`retention_validation_log`, `responders`, `response_agencies`,
`hazard_type_agency_map`, `users`.

## Monorepo Layout

See [README.md — Repository Structure](../README.md#repository-structure)
for the full annotated directory tree.

## Known Legacy Code

The platform's original civic-complaint design is superseded by the
redesign above, not deleted — per the redesign brief, the original files
are kept on disk, simply unmounted from `backend/server.js`, for reference.
None of the following are reachable from the live API:

- **Routes**: `complaints.js`, `complaintDetails.js`, `admin.js`,
  `adminComplaints.js`, `adminEnhanced.js`, `adminSimplified.js`,
  `adminMinimal.js`, `dynamicPriority.js`, `emotion.js`, `heatMap.js`,
  `locationPriority.js`, `reportManagement.js`, `guest-votes.js`,
  `simplified-votes.js`, `statistics.js`, `test-map.js`, `transparency.js`.
- **The Kalman trend-filter forecasting engine**
  (`services/dynamicPriority/*`) — deliberately disconnected from the
  redesign; the disaster engine's "time and change" dimension is a literal
  descriptive signal, never an extrapolated forecast.
- **The original "CityZen SAM3 2" Roboflow workflow** — the disaster
  platform points at a separate, new workflow slug
  (`ROBOFLOW_DISASTER_WORKFLOW`) with its own class set; the civic workflow
  is left completely untouched and unused.

Only `auth.js`, `cloudinary.js`, `transcribe.js`, `translate.js`,
`chatbot.js`, `tts.js`, `feedback.js`, `weather.js`, `imageAnalysis.js`, and
the six `routes/disaster/*.js` files are mounted in `server.js` today.
