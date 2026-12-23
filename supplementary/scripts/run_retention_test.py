"""E6: controlled test of the flood retention index (Eq. for R and Table of weights).
Synthetic factor values; weights and tier cut-offs are the ones the platform loads
(results/S2_code_outputs.json, floodRetentionConfig.js). Fixed seed 20261213.
Outputs results/E6_retention.csv and prints the numbers quoted in the paper."""
import json, numpy as np, pandas as pd
from scipy.stats import kendalltau
rng = np.random.default_rng(20261213)
OUT = "results"
names = ["soilSaturation", "slope", "rainfallLoading", "drainageDistance", "historicalPattern"]
w = np.array([json.load(open(f"{OUT}/S2_code_outputs.json"))["retention"]["weights"][k] for k in names])
scores = np.array([8, 7, 5, 6, 3], float)
CUTS = [0.25, 0.50, 0.75]
tier = lambda r: np.digitize(r, CUTS)           # 0 quick, 1 moderate, 2 slow, 3 prolonged
N = 20000
X = rng.beta(2, 2, size=(N, 5))                 # factor values in [0,1], higher = water sits longer
full = X @ w
t_full = tier(full)
rows = []

# (a) missing factors: renormalise (platform rule) against zero fill
for p in (0.1, 0.2, 0.3, 0.4):
    avail = rng.random((N, 5)) > p
    avail[np.arange(N), rng.integers(0, 5, N)] = True      # at least one factor present
    wa = avail * w
    ren = (X * wa).sum(1) / wa.sum(1)
    zero = (X * wa).sum(1)
    for lab, s in (("renormalised", ren), ("zero_fill", zero)):
        rows.append(dict(test="missing_factors", setting=f"p_missing={p}", method=lab,
                         tier_agreement=float((tier(s) == t_full).mean()),
                         within_one_tier=float((abs(tier(s) - t_full) <= 1).mean()),
                         kendall_tau=float(kendalltau(s[:3000], full[:3000])[0])))

# (b) expert-score sensitivity: move every 1 to 9 score by -1, 0 or +1 (same protocol as E3)
agree, taus, within = [], [], []
for _ in range(500):
    s2 = np.clip(scores + rng.integers(-1, 2, 5), 1, 9)
    w2 = s2 / s2.sum()
    r2 = X[:4000] @ w2
    agree.append((tier(r2) == t_full[:4000]).mean())
    within.append((abs(tier(r2) - t_full[:4000]) <= 1).mean())
    taus.append(kendalltau(r2[:1500], full[:1500])[0])
rows.append(dict(test="score_shift", setting="each score -1/0/+1, 500 draws", method="perturbed_weights",
                 tier_agreement=float(np.mean(agree)), within_one_tier=float(np.mean(within)),
                 kendall_tau=float(np.mean(taus))))
rows.append(dict(test="score_shift_5th_pct", setting="worst 5% of draws", method="perturbed_weights",
                 tier_agreement=float(np.percentile(agree, 5)), within_one_tier=float(np.percentile(within, 5)),
                 kendall_tau=float(np.percentile(taus, 5))))

# (c) how close are points to a tier boundary
d = np.min(np.abs(full[:, None] - np.array(CUTS)[None, :]), axis=1)
rows.append(dict(test="boundary_margin", setting="share within 0.05 of a cut-off", method="full_data",
                 tier_agreement=float((d < 0.05).mean()), within_one_tier=np.nan, kendall_tau=np.nan))

# (d) effect of each single factor: drop one at a time, renormalise
for j, n in enumerate(names):
    keep = np.ones(5, bool); keep[j] = False
    r = (X[:, keep] * w[keep]).sum(1) / w[keep].sum()
    rows.append(dict(test="drop_one_factor", setting=f"without {n}", method="renormalised",
                     tier_agreement=float((tier(r) == t_full).mean()),
                     within_one_tier=float((abs(tier(r) - t_full) <= 1).mean()),
                     kendall_tau=float(kendalltau(r[:3000], full[:3000])[0])))

df = pd.DataFrame(rows).round(3)
df.to_csv(f"{OUT}/E6_retention.csv", index=False)
print(df.to_string(index=False))
print("tier shares (full data):", np.bincount(t_full, minlength=4) / N)
