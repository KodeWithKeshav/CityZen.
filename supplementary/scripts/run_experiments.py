"""Reproduces every controlled test in the CityZen paper (Section 5).

Run:  python run_experiments.py
Writes CSV files to ./results_rerun/ . Needs numpy, pandas, scipy.
All settings are stated in Appendix B of the paper. Seeds are fixed.
These are synthetic tests: they show how the rules behave, not field accuracy.
"""
import os
import numpy as np
import pandas as pd
from scipy.stats import kendalltau

OUT = "results_rerun"
os.makedirs(OUT, exist_ok=True)

# ---------- E1: AHP weights from documented 1 to 9 scores ----------
RI = {1: 0, 2: 0, 3: .58, 4: .90, 5: 1.12, 6: 1.24, 7: 1.32, 8: 1.41, 9: 1.45}


def ahp(scores):
    s = np.array(scores, float)
    n = len(s)
    A = s[:, None] / s[None, :]
    w = s / s.sum()
    lam = float(np.mean((A @ w) / w))
    ci = (lam - n) / (n - 1)
    return w, lam, ci, (ci / RI[n] if RI[n] else 0.0)


sets = {
    "priority_6dim": (["Damage severity", "Accessibility", "Evidence confidence",
                       "Critical infrastructure", "Population impact", "Time and change"],
                      [9, 8, 7, 6, 5, 3]),
    "retention_5factor": (["Root-zone wetness", "Slope", "Drainage proximity",
                           "16-day rainfall", "Local history"], [8, 7, 6, 5, 3]),
    "facility_8": (["hospital", "fire_station", "police", "school", "transit",
                    "pharmacy", "government", "bank"], [9, 9, 7, 6, 5, 5, 4, 2]),
}
rows = []
for k, (names, sc) in sets.items():
    w, lam, ci, cr = ahp(sc)
    for n_, s_, w_ in zip(names, sc, w):
        rows.append(dict(set=k, item=n_, score=s_, weight_pct=round(100 * w_, 1),
                         lambda_max=round(lam, 4), CI=round(ci, 6), CR=round(cr, 6)))
pd.DataFrame(rows).to_csv(f"{OUT}/E1_ahp_weights.csv", index=False)

# ---------- E2 and E3: missing data and weight sensitivity ----------
rng = np.random.default_rng(20261208)
W6 = np.array([9, 8, 7, 6, 5, 3]) / 38
N = 2000
X = rng.beta(2, 2, size=(N, 6))
full = X @ W6


def tiers(s):
    return np.digitize(s, [.2, .4, .6, .8])


res = []
for p_miss in [0.0, 0.1, 0.2, 0.3, 0.4, 0.5]:
    avail = rng.random((N, 6)) > p_miss
    avail[np.arange(N), rng.integers(0, 6, N)] = True
    zero = np.where(avail, X, 0.0) @ W6
    renorm = (X * avail) @ W6 / (avail @ W6)
    for name, sc in [("renormalised", renorm), ("zero_fill", zero)]:
        k = int(0.1 * N)
        top_full = set(np.argsort(-full)[:k])
        top = set(np.argsort(-sc)[:k])
        res.append(dict(p_missing=p_miss, method=name,
                        kendall_tau=round(kendalltau(full, sc)[0], 3),
                        MAE=round(np.mean(np.abs(full - sc)), 3),
                        tier_agreement=round(np.mean(tiers(full) == tiers(sc)), 3),
                        top10pct_overlap=round(len(top_full & top) / k, 3)))
pd.DataFrame(res).to_csv(f"{OUT}/E2_missing_data.csv", index=False)

base = np.array([9, 8, 7, 6, 5, 3.])
ts, ov, tg = [], [], []
for _ in range(1000):
    s = np.clip(base + rng.integers(-1, 2, 6), 1, 9)
    sc = X @ (s / s.sum())
    ts.append(kendalltau(full, sc)[0])
    k = int(0.1 * N)
    ov.append(len(set(np.argsort(-full)[:k]) & set(np.argsort(-sc)[:k])) / k)
    tg.append(np.mean(tiers(full) == tiers(sc)))
pd.DataFrame([dict(metric=m, mean=round(np.mean(v), 3), p5=round(np.percentile(v, 5), 3),
                   min=round(np.min(v), 3))
              for m, v in [("kendall_tau", ts), ("top10pct_overlap", ov), ("tier_agreement", tg)]]
             ).to_csv(f"{OUT}/E3_weight_sensitivity.csv", index=False)

# ---------- E4: consolidation across scene densities ----------
rng4 = np.random.default_rng(20261210)


def run(w, area, thr=0.5, R=250, n_inc=400, seeds=6, ph_miss=0.2, tx_miss=0.25):
    ok = wm = wn = n = 0
    for _ in range(seeds):
        cent = rng4.uniform(0, area, (n_inc, 2))
        seq = [(i, cent[i] + rng4.normal(0, 20, 2)) for i in range(n_inc)
               for _ in range(rng4.integers(2, 5))]
        pos, tid = [], []
        for k in rng4.permutation(len(seq)):
            t, p = seq[k]
            best, bi = -1, None
            if pos:
                P = np.array(pos)
                d = np.linalg.norm(P - p, axis=1)
                for j in np.where(d <= R)[0]:
                    same = tid[j] == t
                    ph = rng4.beta(6, 2) if same else rng4.beta(2, 6)
                    tx = rng4.beta(4, 3) if same else rng4.beta(2, 5)
                    if rng4.random() < ph_miss:
                        ph = .5
                    if rng4.random() < tx_miss:
                        tx = .5
                    sc = w[0] * (1 - d[j] / R) + w[1] * ph + w[2] * tx
                    if sc > best:
                        best, bi = sc, j
            exists = t in tid
            if bi is not None and best >= thr:
                if tid[bi] == t:
                    ok += 1
                else:
                    wm += 1
            else:
                if exists:
                    wn += 1
                else:
                    ok += 1
                pos.append(p)
                tid.append(t)
            n += 1
    return ok / n, wm / n, wn / n


rows = []
for area in [1500, 3000, 6000, 12000]:
    dens = 400 / (area / 1000) ** 2 * np.pi * 0.25 ** 2
    for name, w, thr in [("combined, threshold 0.5", [.45, .30, .25], .5),
                         ("combined, threshold 0.6", [.45, .30, .25], .6),
                         ("distance only", [1, 0, 0], .5),
                         ("equal weights", [1 / 3] * 3, .5)]:
        c, wm, wn = run(w, area, thr)
        rows.append(dict(neighbours_within_250m=round(dens, 1), scorer=name, correct=round(c, 3),
                         wrong_merge=round(wm, 3), wrong_new=round(wn, 3)))
pd.DataFrame(rows).to_csv(f"{OUT}/E4d_density_sweep.csv", index=False)

# ---------- E5: Reasenberg and Jones aftershock probability ----------
a, b, p, c = -1.67, 0.91, 1.08, 0.05


def expected_n(M, Mc, t1, days=7):
    t2 = t1 + days
    integral = ((t2 + c) ** (1 - p) - (t1 + c) ** (1 - p)) / (1 - p)
    return 10 ** (a + b * (M - Mc)) * integral


rows = [dict(mainshock_M=M, start_day=t1, Mc_damaging=5.0,
             P_7day=round(1 - np.exp(-expected_n(M, 5.0, t1)), 3))
        for M in [5.5, 6.0, 6.5, 7.0] for t1 in [0.1, 1, 3]]
pd.DataFrame(rows).to_csv(f"{OUT}/E5_omori.csv", index=False)
print("done: results written to", OUT)
