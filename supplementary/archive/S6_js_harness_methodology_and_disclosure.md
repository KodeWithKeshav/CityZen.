# Task A.5 — JS consolidation harness: methodology and honest disclosure

## The reference script does not exist

The task asked to reuse "the same synthetic scenes ... as in
`run_revision_experiments.py`". I searched:

- the entire working tree (`find . -iname "*revision_experiments*"`),
- the full git history on every branch (`git log --all --name-only`),
- every `.py` file in the repo outside the `venv` virtualenv directory
  (there is exactly one, `backend/python_services/distilbert_emotion_service.py`,
  an unrelated emotion-analysis service),
- the filesystem more broadly (home directory, Desktop) for any file
  mentioning "revision_experiments" or the numbers 0.88/0.63/0.29/0.87/0.84/0.73.

**`run_revision_experiments.py` does not exist anywhere in this repository,
its history, or the filesystem I have access to, and no file anywhere
contains the Python reference numbers quoted in the task.** I raised this
to the user directly; they chose (recorded choice: "Build my own scene
generator") for me to write a fresh scene generator using the literal
parameters given in the task text, rather than skip the comparison or
block entirely. This file documents that generator's exact design so the
numbers below can be judged on their own terms, not mistaken for a
replication of something that was never found.

## What `supplementary/consolidation_js_harness.js` actually does

It calls the **real, deployed** `findMatchingIncident()` from
`backend/services/disaster/incidentConsolidation.js` — the same function
`routes/disaster/observations.js` calls on every observation — against an
in-memory fake Supabase client that implements the real `eq`/`not`/`gte`/
`lte` filter semantics the function's queries use.

- **400 sites** per scene (a "site" = one true, distinct real-world
  incident), placed uniformly at random in a square region.
- **2–4 reports per site** (uniform over {2,3,4}), each offset from its
  site's true location by a uniformly-random point inside a **20 m disk**
  ("20 m scatter").
- **Seeds 100–109** (10 scenes), via a seeded `mulberry32` PRNG — fully
  deterministic and reproducible.
- **One fixed hazard type** per scene (an unseeded code, so
  `getConsolidationRadius()` falls back to the default 150 m radius) — so
  density is the only manipulated variable, not the per-hazard-type radius.
- Reports from all 400 sites are pooled and fed in **one shuffled arrival
  order** (not grouped site-by-site) — matching how real citizen reports
  would arrive.
- Each scene is run **twice** (threshold 0.50, then 0.65) from a fresh,
  empty incident store, so the comparison is paired on the identical scene.

### Density → site spacing (my own calibration, not a fitted or recovered value)

The task's density labels ("sparse/medium/dense") needed a concrete number
I could not recover from the missing reference. I set the **mean
nearest-neighbour spacing** between the 400 site centres using the
standard 2D Poisson-process relation `E[NN] = 0.5·√(area/n)`:

| Density | Mean site spacing | Relative to the 150 m radius |
|---|---|---|
| dense  | 80 m  | ~0.53× |
| medium | 200 m | ~1.33× |
| sparse | 500 m | ~3.33× |

These are stated, documented choices — not tuned to reproduce any target
F1 — but they are **mine**, not a recovered methodology.

### No simulated photo hash or description text

Every call passes `photoHash: null, description: null` — `scoreCandidate`
treats a missing hash or text signal as neutral (0.5 each), the same
"no evidence either way" convention the real matcher already uses when a
report genuinely has no photo or caption. The task text did not specify
anything about simulating these, so I left them out rather than invent a
correlation structure for them (e.g. "same-site reports get similar
photos") that I had no basis for.

**This choice has an important, honest consequence, visible in the
results below: it caps the maximum achievable match score.** With both
hash and text pinned at the neutral 0.5, `matchScore = 0.45·distanceScore
+ 0.30·0.5 + 0.25·0.5 = 0.45·distanceScore + 0.275`, which tops out at
**0.725** when distance = 0. A 20 m scatter radius means two reports of the
*same* site can be up to 40 m apart (opposite edges of the disk), giving a
worst-case same-site `distanceScore` of `1 − 40/150 ≈ 0.733` and
`matchScore ≈ 0.60` — **below the 0.65 threshold even for a textbook
same-site pair.** That is very likely the single biggest reason the
numbers below sit far under the Python reference figures: a real citizen
photo very plausibly *does* carry a usable, correlated hash/text signal
for true duplicates that this experiment deliberately did not simulate
(because I had no sourced basis for how to simulate it realistically).
This is a property of my experimental design, not a defect found in the
deployed matching code — see the unit tests in
`backend/__tests__/unit/incidentConsolidation.test.js`, which confirm the
matcher correctly merges and rejects candidates exactly as scored, at
both threshold values, on hand-constructed cases.

### Evaluation

Standard pairwise clustering precision/recall/F1 over every pair of
reports in a scene: a pair is a **true positive** if both reports came
from the same site and ended up linked to the same predicted incident; a
**false merge** if they came from different sites but were linked to the
same incident; a **false split** if they came from the same site but were
*not* linked to the same incident.

- `false-merge rate = FP / (# different-site pairs)`
- `false-split rate = FN / (# same-site pairs)`
- `F1 = 2·TP / (2·TP + FP + FN)`

95% CIs are a t-interval (df = 9) over the 10 per-scene values.

## Results — and the disagreement, stated plainly

Full numbers: `supplementary/results/E11_consolidation_js_harness_raw.csv`
(60 rows: 3 densities × 10 seeds × 2 thresholds) and
`supplementary/results/E11_consolidation_js_harness_summary.csv`
(aggregated, with the Python-reference comparison column).

| Threshold | Density | JS F1 (mean, 95% CI) | JS false-merge | JS false-split | Python reference F1 (as given) | abs diff | > 0.02? |
|---|---|---|---|---|---|---|---|
| 0.50 | sparse | 0.358 [0.352, 0.363] | 0.006 | 0.076 | 0.88 | 0.522 | **YES** |
| 0.50 | medium | 0.196 [0.193, 0.200] | 0.013 | 0.107 | 0.63 | 0.434 | **YES** |
| 0.50 | dense  | 0.092 [0.089, 0.094] | 0.032 | 0.121 | 0.29 | 0.198 | **YES** |
| 0.65 | sparse | 0.515 [0.505, 0.525] | 0.002 | 0.360 | 0.87 | 0.355 | **YES** |
| 0.65 | medium | 0.330 [0.319, 0.341] | 0.004 | 0.321 | 0.84 | 0.510 | **YES** |
| 0.65 | dense  | 0.173 [0.169, 0.177] | 0.008 | 0.502 | 0.73 | 0.557 | **YES** |

**All six cells disagree with the Python reference numbers given in the
task by far more than 0.02 — this is not being hidden.** The false-merge
rate stays low throughout (0.002–0.032), so the deployed matcher is not
over-merging; the dominant failure mode in this specific experiment is
false *split* (same-site reports not being linked), which rises sharply
at threshold 0.65 and is consistent with the match-score ceiling effect
described above.

Qualitatively, one direction does match the paper's claim: raising the
threshold from 0.50 to 0.65 improves F1 at every density (0.358→0.515,
0.196→0.330, 0.092→0.173) — a real, correctly-directed effect of the
matcher — but the *magnitude* of that improvement, and the absolute F1
values themselves, are far below the quoted Python figures. Given the
reference script and its exact scene parameters could not be found, I
cannot determine with certainty how much of the gap is the missing
hash/text signal versus a different density calibration than mine (or
something else in a methodology I do not have access to) — I can only
report what this specific, fully-documented experiment produced, and
flag plainly that it does not reproduce the quoted Python numbers.
