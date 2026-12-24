<h1 align="center">CityZen</h1>

<p align="center">
  An AI-assisted civic engagement platform that lets citizens report
  infrastructure issues with a photo, voice note, or text, and gives
  municipal administrators an evidence-backed, automatically prioritized
  queue to act on them.
</p>

<p align="center">
  <img src="https://img.shields.io/badge/Node.js-18%2B-339933?style=flat-square&logo=node.js&logoColor=white" alt="Node.js 18+" />
  <img src="https://img.shields.io/badge/React-18.3-61DAFB?style=flat-square&logo=react&logoColor=black" alt="React 18.3" />
  <img src="https://img.shields.io/badge/Expo-57-000020?style=flat-square&logo=expo&logoColor=white" alt="Expo 57" />
  <img src="https://img.shields.io/badge/Database-Supabase-3ECF8E?style=flat-square&logo=supabase&logoColor=white" alt="Supabase" />
  <img src="https://img.shields.io/badge/License-MIT-blue?style=flat-square" alt="MIT License" />
</p>

---

> ## 🌊 Post-Disaster Damage Intelligence (research redesign)
>
> This codebase has been repurposed as the implementation behind a
> disaster-science research paper: **Post-Disaster Damage Intelligence**, a
> citizen-driven platform that verifies, consolidates and prioritises
> post-disaster damage reports (flood-first, multi-hazard-ready) into
> geospatial, trust-aware intelligence for responders.
>
> The civic-complaint use case described in the rest of this README is
> **superseded, not deleted** — the original route files, screens and the
> Kalman forecasting ("predictive") engine are all still on disk, simply
> unmounted/unimported from the live app, for reference. What changed:
>
> | | Civic (original) | Disaster (current) |
> |---|---|---|
> | Domain model | `complaints` | `observations` (evidence) + `incidents` (consolidated events) |
> | Priority engine | 4-signal AHP blend | 6-dimension AHP engine: severity, evidence confidence, population impact, critical infrastructure, **Access-Loss Index** (novel), time & change |
> | Predictive/forecasting | Kalman trend filter (`services/dynamicPriority/*`) | **disconnected** per the redesign brief — disaster alerts ingestion only, no forecasting |
> | Vision model | Roboflow SAM3 "CityZen SAM3 2" workflow | **separate, new** SAM3 workflow (`ROBOFLOW_DISASTER_WORKFLOW`) — the original workflow is untouched and unused here |
> | Real-time alerts | none | Open-Meteo severe weather + USGS earthquakes + GDACS floods/cyclones |
> | Evidence provenance | implicit | explicit state machine: `reported → ai_assessed → corroborated → human_reviewed` |
> | Database | existing Supabase project | a **new, separate** Supabase project (see `backend/database/disaster/*.sql`) — the original database is never read or written by this redesign |
>
> Start here:
> - `backend/database/disaster/001_core_schema.sql` + `002_seed_data.sql` — run against a **new** Supabase project
> - `backend/.env.disaster.example` — new/changed environment variables, including the exact class list the new Roboflow workflow must produce
> - `backend/services/disaster/priorityEngine.js` — the redesigned priority engine
> - `frontend/urbanpulse-web/src/pages/disaster/*` and `frontend/app/src/screens/disaster/*` — the redesigned web and mobile UIs
>
> **Known gaps in this pass** (flagged honestly, not silently): the citizen
> report flow is a single-screen form rather than the original's full
> multi-step wizard; a response-agency management screen exists on web only,
> not mobile; and the actual SAM3 Roboflow workflow asset still needs to be
> created on roboflow.com using the class list in `.env.disaster.example`.

---

## Table of Contents

- [Overview](#overview)
- [Key Features](#key-features)
- [Screenshots](#screenshots)
- [Tech Stack](#tech-stack)
- [System Architecture](#system-architecture)
- [Repository Structure](#repository-structure)
- [Getting Started](#getting-started)
  - [Prerequisites](#prerequisites)
  - [Installation](#installation)
  - [Environment Configuration](#environment-configuration)
  - [Running the Project](#running-the-project)
- [Documentation](#documentation)
- [Testing](#testing)
- [Reproducing the Evaluations](#reproducing-the-evaluations)
- [Paper Figures](#paper-figures)
- [Deployment](#deployment)
- [Authors](#authors)
- [Contributing](#contributing)
- [License](#license)

---

## Overview

CityZen (backend codename **CivicStack**, web client codename
**UrbanPulse**) is a full-stack civic-complaint management platform built
around one goal: make it easy for a citizen to report a problem — a
pothole, a fallen electric pole, overflowing garbage, waterlogging — and
make it easy for a municipal administrator to know which reports genuinely
need attention first.

Every report is run through a server-side pipeline that:

- validates an attached photo against the declared issue category using an
  AI vision workflow (Roboflow "CityZen SAM3"),
- screens the written description for authenticity and topical relevance
  across six languages,
- scores emotional urgency in the citizen's own words,
- scores the location's proximity to critical infrastructure (hospitals,
  fire stations, schools, and more), and
- combines all of that, using a documented **Analytic Hierarchy Process
  (AHP)** weighting scheme, into one priority score an administrator can
  trust and act on.

The project is split into three applications sharing one backend API:

| Application | Stack | Audience |
|---|---|---|
| **Backend API** (`backend/`) | Node.js, Express, Supabase (PostgreSQL) | Serves both clients below |
| **Web client** (`frontend/urbanpulse-web/`) | React 18, Vite, Tailwind CSS | Citizens and administrators (browser) |
| **Mobile client** (`frontend/app/`) | React Native, Expo | Citizens (Android / iOS / web) |

## Key Features

- **Multimodal complaint reporting** — submit an issue with a photo, a
  voice recording (transcribed in the citizen's own language), typed text,
  or any combination.
- **AI image validation** — a Roboflow SAM3-based workflow detects whether
  an uploaded photo actually shows the declared civic issue before the
  report is accepted.
- **Automated, explainable priority scoring** — every priority score is
  backed by a documented AHP derivation (see
  [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md#the-priority-engine)), not a
  black box or a hand-picked constant.
- **Multilingual content authenticity screening** — a rule-based check plus
  a multilingual zero-shot NLI model catches spam, gibberish, and
  category/description mismatches in English, Hindi, Tamil, Telugu,
  Kannada, and Malayalam.
- **Duplicate detection and community voting** — reports near an existing
  open complaint of the same category are merged as an upvote instead of
  creating a duplicate entry; guests and authenticated users can both vote.
- **Interactive GIS maps** — Leaflet-based heat maps and marker views of
  complaint density and status for both citizens and administrators.
- **Admin workflow management** — a three-stage resolution pipeline
  (Initial Review → Assessment → Resolution) with officer/contractor
  assignment, cost estimates, and completion evidence.
- **Civic chatbot** — a knowledge-grounded assistant (Groq LPU inference
  over a curated civic-knowledge base) for platform help and civic
  procedure questions.
- **Public transparency dashboard** — aggregate resolution rates, category
  breakdowns, and monthly trends, open to every citizen.
- **Full localization** — English, Hindi, Tamil, Telugu, Kannada, and
  Malayalam across both the web and mobile clients.

## Screenshots

The screenshots below are real captures of the running application (admin
portal). The web and mobile citizen-facing screens follow the same visual
language described in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

<table>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshots/admin-priority-queue.png" alt="Admin priority queue" width="100%" /><br/>
      <sub>AI-ranked priority queue (<code>/admin/priority</code>)</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshots/admin-complaint-detail.png" alt="Admin complaint detail view" width="100%" /><br/>
      <sub>Complaint detail and resolution workflow</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="docs/screenshots/admin-live-map.png" alt="Admin live map view" width="100%" /><br/>
      <sub>Geographic overview of active complaints</sub>
    </td>
    <td align="center" width="50%">
      <img src="docs/screenshots/admin-complaint-registry.png" alt="Admin complaint registry" width="100%" /><br/>
      <sub>Unfiltered, arrival-order complaint registry</sub>
    </td>
  </tr>
</table>

## Tech Stack

| Layer | Technology |
|---|---|
| Backend runtime | Node.js, Express |
| Database | Supabase (managed PostgreSQL) |
| Authentication | JSON Web Tokens (JWT), bcrypt |
| AI — image | Roboflow (SAM3 zero-shot instance segmentation) |
| AI — NLP | Groq LPU inference, Hugging Face zero-shot NLI, DistilBERT |
| AI — speech | Sarvam AI, Wit.ai |
| Media storage | Cloudinary |
| Mapping | Leaflet, Google Places API, OpenStreetMap (Nominatim / Overpass / OSRM) |
| Web client | React 18, Vite, Tailwind CSS, React Router, Chart.js, Framer Motion |
| Mobile client | React Native, Expo, React Navigation, i18next |
| Testing | Jest (backend), Vitest + React Testing Library (web) |

## System Architecture

<p align="center">
  <img src="docs/screenshots/architecture_diagram.jpg" alt="CityZen system architecture diagram" width="100%" />
</p>

A full breakdown of the request flow, the priority-engine math, and every
AI/ML component, along with the complete set of UML and data-flow diagrams,
is in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

## Repository Structure

```
CityZen/
├── backend/                        Node.js / Express API and AI service pipeline
│   ├── config/                     Supabase client configuration
│   ├── database/                   Hand-run SQL migration patches (see docs/DATABASE.md)
│   ├── middleware/                 JWT authentication middleware
│   ├── python_services/            Optional Python microservice (DistilBERT emotion model)
│   ├── routes/                     Express route handlers (one file per resource)
│   ├── scripts/                    One-off maintenance/data scripts
│   ├── services/                   Business logic: priority engine, AHP math, AI integrations
│   ├── utils/                      Logger and network/host-resolution helpers
│   ├── server.js                   Express application entry point
│   ├── render.yaml                 Render.com deployment blueprint
│   └── PRIORITY_ENGINE_REPORT.pdf  Generated writeup of the priority engine's AHP derivation
│
├── frontend/
│   ├── app/                        React Native / Expo mobile application
│   │   └── src/
│   │       ├── components/         Reusable UI components
│   │       ├── screens/            Citizen, admin, auth, complaint, and feedback screens
│   │       ├── services/           Device/location/speech/API client services
│   │       ├── i18n/locales/       Translations: en, hi, ta, te, kn, ml
│   │       └── theme/              Shared design tokens
│   │
│   ├── docs/diagrams/              UML and data-flow diagrams (architecture, DFD, sequence, class, use case)
│   │
│   └── urbanpulse-web/             React + Vite web application
│       └── src/
│           ├── pages/              Citizen, admin, and auth pages
│           ├── layouts/            Citizen / admin shell layouts
│           ├── components/         Reusable UI components
│           ├── context/            Authentication context (React Context API)
│           ├── services/           Centralized API client (api.js)
│           ├── i18n/locales/       Web-side translations
│           └── utils/              Priority-score display helpers
│
├── docs/                           Project-level documentation (this folder)
│   ├── API.md                      Full REST API reference
│   ├── ARCHITECTURE.md             System design, data flow, and priority-engine deep dive
│   ├── DATABASE.md                 Schema and migration reference
│   ├── ENVIRONMENT.md              Every environment variable, by application
│   └── screenshots/                Images used in this README
│
├── CONTRIBUTING.md                 Contribution guide and project team
├── LICENSE                         MIT License
├── package.json                    Root npm workspace configuration
└── README.md                       This file
```

## Getting Started

### Prerequisites

| Requirement | Version | Needed for |
|---|---|---|
| Node.js | 18.x or 20.x | Backend and both frontends |
| npm | 9+ | Dependency management |
| A Supabase project | — | Database and auth storage |
| Python | 3.10+ (optional) | Only if running the local DistilBERT emotion microservice |
| Expo Go app or an emulator | — | Only for running the mobile client on a device |

Image validation, voice-to-text, the chatbot, and infrastructure-proximity
scoring additionally require API keys from Roboflow, Sarvam AI / Wit.ai,
Groq, and Google Places respectively — the platform runs and degrades
gracefully without them (see [`docs/ENVIRONMENT.md`](docs/ENVIRONMENT.md)).

### Installation

Clone the repository and install dependencies for each workspace:

```bash
git clone https://github.com/KodeWithKeshav/CityZen.git
cd CityZen

# Backend
cd backend && npm install

# Web client
cd ../frontend/urbanpulse-web && npm install

# Mobile client
cd ../app && npm install
```

### Environment Configuration

**Backend** — create `backend/.env`:

```env
NODE_ENV=development
PORT=3001
JWT_SECRET=replace-with-a-long-random-string

SUPABASE_URL=https://your-project.supabase.co
SUPABASE_ANON_KEY=your-supabase-anon-key

# Optional — enables AI image validation
ROBOFLOW_API_KEY=
ROBOFLOW_WORKSPACE=
ROBOFLOW_WORKFLOW=

# Optional — enables the civic chatbot, voice-to-text, and authenticity screening
GROQ_API_KEY=
SARVAM_API_KEY=
HUGGING_FACE_API_KEY=

# Optional — enables media uploads
CLOUDINARY_CLOUD_NAME=
CLOUDINARY_API_KEY=
CLOUDINARY_API_SECRET=
```

**Web client** — create `frontend/urbanpulse-web/.env` from the provided
template:

```bash
cp frontend/urbanpulse-web/.env.example frontend/urbanpulse-web/.env
```

See [`docs/ENVIRONMENT.md`](docs/ENVIRONMENT.md) for the complete, annotated
list of every variable used across all three applications, including which
ones are strictly required versus optional.

Set up the database schema by following
[`docs/DATABASE.md`](docs/DATABASE.md) — the core tables are created once in
your Supabase project, and a handful of small SQL patches under
`backend/database/` are run afterward to enable optional features
(pothole geometry estimation, multilingual tagging, guest-vote
deduplication).

### Running the Project

From the repository root, using the workspace scripts in the root
`package.json`:

```bash
# Start the backend API (http://localhost:3001)
npm run dev:backend

# Start the web client (http://localhost:5173)
npm run dev:web

# Start the Expo development server for the mobile client
npm run start:mobile
```

Or run each application directly from its own directory:

```bash
cd backend && npm run dev            # nodemon, auto-restarts on change
cd frontend/urbanpulse-web && npm run dev
cd frontend/app && npm start         # then press a / i / w for Android / iOS / web
```

Once the backend is running, visit `http://localhost:3001/health` to
confirm it started correctly.

## Documentation

| Document | Contents |
|---|---|
| [`docs/API.md`](docs/API.md) | Every REST endpoint: method, path, auth requirement, request body, and response shape. |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Request flow, the full priority-engine/AHP derivation with all weights, AI/ML component list, and every UML/DFD diagram. |
| [`docs/DATABASE.md`](docs/DATABASE.md) | Table reference and the order to apply the SQL migration patches in. |
| [`docs/ENVIRONMENT.md`](docs/ENVIRONMENT.md) | Every environment variable across backend, web, and mobile, with defaults and required/optional status. |
| [`CONTRIBUTING.md`](CONTRIBUTING.md) | Contribution workflow, code style, and the project team. |

## Testing

**Backend** (Jest):

```bash
cd backend
npm test
```

Covers the pothole geometry math (`services/potholeGeometryMath.test.js`)
and an end-to-end smoke test of the CityZen SAM3 workflow integration
(`services/__tests__/cityzenWorkflow.smoke.test.js`).

**Web client** (Vitest + React Testing Library):

```bash
cd frontend/urbanpulse-web
npm run test
```

Covers the authentication context and the centralized API client.

## Reproducing the Evaluations

This section maps each table and figure of the paper to the script that produces it and to the file that holds its numbers. All synthetic experiments use fixed random seeds; the R-series CSVs below were regenerated from these scripts and compared numerically against the committed copies (tolerance 1e-9) — all 9 matched exactly.

### Requirements

- Python 3 with `numpy`, `pandas` and `scipy` for the R-series and retention-index scripts (`pip install numpy pandas scipy`)
- `e14_terrain_features.py` additionally needs `rasterio`, `pysheds`, `pyosmium` (imported as `osmium`), `shapely`, `pyproj` and `scikit-learn`. `rasterio` needs a prebuilt wheel (`pip install --only-binary=:all: rasterio`); `pysheds` is used instead of `richdem`, which has no installable wheel on all platforms.
- Node.js, for the replay and consolidation-parity scripts and the unit tests (`cd backend && npm install`)
- No GPU is needed for the synthetic experiments. `e14_terrain_features.py` needs external DEM and OSM data not committed to this repo — see `supplementary/README.md`.

### Which Script Reproduces Which Result

| Paper item | What it shows | Script | Output file |
|---|---|---|---|
| Table 6 | Priority scores with hidden dimensions (missingness) | `supplementary/scripts/run_revision_experiments.py` | `R1_missingness.csv` |
| Section 5.2 text | Weight sensitivity | `supplementary/scripts/run_revision_experiments.py` | `R2_weight_sensitivity.csv` |
| Table 7 | Retention index under missing factors and shifted scores | `supplementary/scripts/run_retention_test.py` | `E6_retention.csv` (not yet committed — see Notes) |
| Table 8 | Consolidation of synthetic reports, with threshold tuning | `supplementary/scripts/run_revision_experiments.py` | `R3_consolidation_ablation.csv`, `R3a_tuned_thresholds.csv` |
| Table 9 | Consolidation under stress | `supplementary/scripts/run_revision_experiments.py` | `R4_consolidation_stress.csv` |
| Section 5.5 text | Consolidation sensitivity and order dependence | `supplementary/scripts/run_revision_experiments.py` | `R5_consolidation_sensitivity.csv`, `R6_order_dependence.csv` |
| Table 10 | Dark-zone screen under report suppression | `supplementary/scripts/run_darkzone_suppression.py` | `R7_darkzone_suppression.csv` |
| Section 5.6 text | Dark-zone sensitivity | `supplementary/scripts/run_darkzone_suppression.py` | `R8_darkzone_sensitivity.csv` |
| Tables 11 and 12 | Retention index replay on three floods (31 pre-registered localities) | `supplementary/replay_live.js`, `supplementary/e13_factor_breakdown.js` | `E9_outcomes.csv` (pre-registered input, not generated), `E10_replay_live.csv`, `E13_factor_breakdown.csv`, `E13_factor_breakdown_meta.json` |
| Table 13 | Terrain features against waterlogging hours | `supplementary/e14_terrain_features.py` | `E14_terrain_features.csv`, `E14_summary.csv`, `E14_summary.json` |
| Figures 4 and 5 | Study areas and replay index | `supplementary/make_maps_and_replay_figure.py` (on `paper-evidence`, not `main` — see Notes) | `supplementary/figures/Fig4_study_area.jpg`, `Fig5_replay_index.jpg` (final, submission versions) |

Committed copies of the R-series files are in `supplementary/results/R_series/`.

### Steps

```bash
# 1. Install
pip install numpy pandas scipy
cd backend && npm install && cd ..

# 2. Synthetic experiments: R-series (each script writes to ./results_revision/ in the folder where it is run)
cd supplementary/scripts
python3 -I run_revision_experiments.py     # R1, R2, R3, R3a, R4, R5, R6
python3 -I run_darkzone_suppression.py     # R7, R8
cd ..

# 3. Synthetic experiment: retention index (E6) -- must run from supplementary/, not supplementary/scripts/,
#    because it reads and writes a relative "results/" path
python3 -I scripts/run_retention_test.py

# 4. Compare the R-series with the committed copies, numerically (a plain text diff can show false
#    differences from floating-point formatting even when values match within 1e-9; a few R2/R7
#    cells are blank/NaN by design, so NaN must compare equal to NaN, not as a difference)
python3 -c "
import pandas as pd, pathlib as p
for f in sorted(p.Path('scripts/results_revision').glob('*.csv')):
    a, b = pd.read_csv(f), pd.read_csv(p.Path('results/R_series') / f.name)
    def col_ok(c):
        if pd.api.types.is_numeric_dtype(a[c]):
            return ((a[c].isna() & b[c].isna()) | (a[c] - b[c]).abs().le(1e-9)).all()
        return (a[c].astype(str) == b[c].astype(str)).all()
    same = a.shape == b.shape and all(col_ok(c) for c in a.columns)
    print(f.name, 'OK' if same else 'DIFFERS')
"

# 5. Replay on the three floods and terrain features (run from supplementary/; these scripts are
#    not in supplementary/scripts/)
node replay_live.js
node e13_factor_breakdown.js
python3 e14_terrain_features.py            # needs the external data listed in supplementary/README.md

# 6. Unit tests of the platform code
cd ../backend && npm test
```

### Notes

- `run_experiments.py` is an earlier script. Its missing-data and consolidation outputs are superseded by R1 and R3 and are not used in the paper.
- The terrain script needs external elevation and OSM data. The sources and download steps are in `supplementary/README.md`.
- `E11_consolidation_js_replay.csv` and the other `E11_*` files come from a separate JS-vs-Python consolidation parity check (`supplementary/scripts/consolidation_js_replay.js`), not from the retention-index replay in Tables 11 and 12.
- `E12_outcomes_quick_drainage.csv` and `E13_replay_quick_drainage.csv` are a separate, exploratory quick-drainage robustness check. `supplementary/results/S5_quick_drainage_preregistration_notes.md` states this check is "not used in the paper" — they do not support any numbered table.
- `E6_retention.csv` (Table 7) has no committed copy in `supplementary/results/` yet, even though the script that produces it is in the repo and runs correctly once invoked from `supplementary/`.
- `make_maps_and_replay_figure.py` (the script that drew draft versions of Figs. 4/5) currently exists only on the unpushed `paper-evidence` branch, not on `main` — so this specific script can't be re-run from `main` yet. The final, submission versions of `Fig4_study_area.jpg` and `Fig5_replay_index.jpg` are committed directly (see "Paper Figures" below) and don't depend on that branch.
- Replaying against live NASA POWER, Overpass and Open-Elevation data (`replay_live.js`, `e13_factor_breakdown.js`, `e14_terrain_features.py`) is not seed-controlled the way the R-series is: these call live external services, so exact reproduction depends on those services' current responses, not just a fixed seed.
- Raw citizen reports are not part of the repository. All evaluations use synthetic scenes, public data feeds and published reports.
- The paper cites the repository by release tag, not by commit.

## Paper Figures

The final, submission versions of the paper's figures, committed under [`supplementary/figures/`](supplementary/figures/):

<table>
  <tr>
    <td align="center" width="50%">
      <img src="supplementary/figures/Graphical_abstract.jpg" alt="Graphical abstract" width="100%" /><br/>
      <sub>Graphical abstract — from scattered citizen reports to a ranked, evidence-based queue</sub>
    </td>
    <td align="center" width="50%">
      <img src="supplementary/figures/Fig1_architecture.jpg" alt="Fig. 1 - system architecture" width="100%" /><br/>
      <sub>Fig. 1 — system architecture (clients, evidence pipeline, priority/hazard engines, data and feeds)</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="supplementary/figures/Fig2_evidence_flow.jpg" alt="Fig. 2 - evidence flow" width="100%" /><br/>
      <sub>Fig. 2 — evidence state machine (reported &rarr; ai_assessed &rarr; corroborated &rarr; human_reviewed)</sub>
    </td>
    <td align="center" width="50%">
      <img src="supplementary/figures/Fig3_dark_zone_score.jpg" alt="Fig. 3 - dark-zone score" width="100%" /><br/>
      <sub>Fig. 3 — dark-zone score vs. citizen reports, by alert severity and area density</sub>
    </td>
  </tr>
  <tr>
    <td align="center" width="50%">
      <img src="supplementary/figures/Fig4_study_area.jpg" alt="Fig. 4 - study areas" width="100%" /><br/>
      <sub>Fig. 4 — study areas: Chennai, Central Kerala, Hyderabad, and the 31 replay localities</sub>
    </td>
    <td align="center" width="50%">
      <img src="supplementary/figures/Fig5_replay_index.jpg" alt="Fig. 5 - replay index" width="100%" /><br/>
      <sub>Fig. 5 — Flood Retention Index replayed against observed drainage outcomes, by event</sub>
    </td>
  </tr>
</table>

`Fig1_architecture.jpg` is also the current [System Architecture](#system-architecture) diagram above; it replaced an older diagram from the platform's earlier civic-complaint-only framing, which predated the disaster-research redesign described at the top of this README. `docs/ARCHITECTURE.md`'s surrounding text still describes that earlier civic-complaint pipeline and has not yet been rewritten for the redesign — only its embedded diagram was updated here.

## Deployment

- **Backend** — configured for [Render](https://render.com) via
  `backend/render.yaml` (see `backend/DEPLOYMENT.md` for the full
  step-by-step guide). Any Node.js host works equally well; the server
  reads its port from `process.env.PORT`.
- **Web client** — a static Vite build (`npm run build` inside
  `frontend/urbanpulse-web`) deployable to Netlify, Vercel, or any static
  host. A `vercel.json` is included for Vercel deployments.
- **Mobile client** — built and distributed via
  [Expo Application Services (EAS)](https://expo.dev/eas); configuration is
  in `frontend/app/eas.json`.

## Authors

| Name | Role | Roll Number | Email | Affiliation |
|---|---|---|---|---|
| Dr. Prathilothamai M | Corresponding author | — | m_prathilothamai@cb.amrita.edu | Department of Computer Science and Engineering, Amrita School of Computing, Amrita Vishwa Vidyapeetham, Coimbatore, India |
| Keshav S | Author | CB.SC.U4CSE23222 | cb.sc.u4cse23222@cb.students.amrita.edu | Department of Computer Science and Engineering, Amrita School of Computing, Amrita Vishwa Vidyapeetham, Coimbatore, India |
| Vimal HariHar S K | Author | CB.SC.U4CSE23254 | cb.sc.u4cse23254@cb.students.amrita.edu | Department of Computer Science and Engineering, Amrita School of Computing, Amrita Vishwa Vidyapeetham, Coimbatore, India |
| Arun N | Author | CB.SC.U4CSE23406 | cb.sc.u4cse23406@cb.students.amrita.edu | Department of Computer Science and Engineering, Amrita School of Computing, Amrita Vishwa Vidyapeetham, Coimbatore, India |
| Kokul M | Author | CB.SC.U4CSE23462 | cb.sc.u4cse23462@cb.students.amrita.edu | Department of Computer Science and Engineering, Amrita School of Computing, Amrita Vishwa Vidyapeetham, Coimbatore, India |
| Ravula Akshith | Author | CB.SC.U4CSE23648 | cb.sc.u4cse23648@cb.students.amrita.edu | Department of Computer Science and Engineering, Amrita School of Computing, Amrita Vishwa Vidyapeetham, Coimbatore, India |

## Contributing

Contributions are welcome. Please read [`CONTRIBUTING.md`](CONTRIBUTING.md)
for the development workflow, code style conventions, and the pull request
checklist before opening a PR.

## License

This project is licensed under the MIT License — see [`LICENSE`](LICENSE)
for the full text.
