"""Additional controlled tests for the CityZen paper (Sections 5.2, 5.3, 5.5, 5.6).

Run:  python run_revision_experiments.py
Writes CSV files to ./results_revision/ . Needs numpy, pandas, scipy.
All scenes are synthetic. Reference labels come from the constructed scene, so each
number measures agreement with that reference and is not a field accuracy.
Seeds are fixed. Intervals are 95 percent t intervals over repeated seeds.
"""
import os
import numpy as np
import pandas as pd
from scipy.stats import kendalltau, t as tdist

OUT = "results_revision"
os.makedirs(OUT, exist_ok=True)


def ci(v):
    v = np.asarray(v, float)
    m = v.mean()
    h = tdist.ppf(0.975, len(v) - 1) * v.std(ddof=1) / np.sqrt(len(v)) if len(v) > 1 else 0.0
    return m, m - h, m + h


def fmt(v):
    m, lo, hi = ci(v)
    return round(m, 3), round(lo, 3), round(hi, 3)


# ======================================================================
# A. Priority score under four missingness mechanisms (repeated seeds)
# ======================================================================
W6 = np.array([9, 8, 7, 6, 5, 3]) / 38.0
NAMES = ["severity", "access", "evidence", "infrastructure", "population", "time"]
CUTS = [0.2, 0.4, 0.6, 0.8]


def tiers(s):
    return np.digitize(s, CUTS)


def qwk(a, b, k=5):
    O = np.zeros((k, k))
    for i, j in zip(a, b):
        O[i, j] += 1
    E = np.outer(O.sum(1), O.sum(0)) / O.sum()
    w = (np.arange(k)[:, None] - np.arange(k)[None, :]) ** 2 / (k - 1) ** 2
    den = (w * E).sum()
    return 1 - (w * O).sum() / den if den > 0 else np.nan


def mask(mech, X, p, rng):
    N = X.shape[0]
    if mech == "MCAR":
        miss = rng.random((N, 6)) < p
    elif mech == "MAR":
        # missing more often when accessibility (always observed) is low
        q = 2 * p * (1 - X[:, 1])
        miss = rng.random((N, 6)) < q[:, None]
        miss[:, 1] = rng.random(N) < 0
    elif mech == "MNAR":
        # a dimension is missing more often when its own value is high
        miss = rng.random((N, 6)) < np.clip(2 * p * X, 0, 1)
    elif mech == "CORR":
        # photo-linked pair (severity, evidence) and feed-linked pair (infrastructure, population) vanish together
        miss = np.zeros((N, 6), bool)
        a = rng.random(N) < p
        b = rng.random(N) < p
        miss[a, 0] = miss[a, 2] = True
        miss[b, 3] = miss[b, 4] = True
        miss[:, 1] = rng.random(N) < p
        miss[:, 5] = rng.random(N) < p
    avail = ~miss
    dead = ~avail.any(1)
    avail[np.where(dead)[0], rng.integers(0, 6, dead.sum())] = True
    return avail


rows = []
SEEDS = 20
for mech in ["MCAR", "MAR", "MNAR", "CORR"]:
    for p in [0.2, 0.4]:
        acc = {m: {k: [] for k in ["agree", "kappa", "tau", "under", "frac_missing"]}
               for m in ["rescaled", "zero_fill"]}
        for sd in range(SEEDS):
            rng = np.random.default_rng(20261221 + sd)
            N = 2000
            X = rng.beta(2, 2, (N, 6))
            ref = X @ W6
            rt = tiers(ref)
            av = mask(mech, X, p, rng)
            sc = {"rescaled": (X * av) @ W6 / (av @ W6), "zero_fill": (X * av) @ W6}
            hi = rt >= 3
            for m, s in sc.items():
                pt = tiers(s)
                acc[m]["agree"].append(np.mean(pt == rt))
                acc[m]["kappa"].append(qwk(rt, pt))
                acc[m]["tau"].append(kendalltau(ref, s)[0])
                acc[m]["under"].append(np.mean(pt[hi] < rt[hi]) if hi.any() else np.nan)
                acc[m]["frac_missing"].append(1 - av.mean())
        for m in acc:
            r = dict(mechanism=mech, target_missing=p, method=m,
                     observed_missing=round(float(np.mean(acc[m]["frac_missing"])), 3))
            for k in ["agree", "kappa", "tau", "under"]:
                a, lo, hi_ = fmt(acc[m][k])
                r[k], r[k + "_lo"], r[k + "_hi"] = a, lo, hi_
            rows.append(r)
pd.DataFrame(rows).to_csv(f"{OUT}/R1_missingness.csv", index=False)

# ---- weight sensitivity beyond one-step shifts
rows = []
rng = np.random.default_rng(20261222)
N = 2000
X = rng.beta(2, 2, (N, 6))
ref = X @ W6
rt = tiers(ref)
hi = rt >= 3
sets = {"equal weights": np.ones(6) / 6}
for name, conc in [("Dirichlet, narrow (concentration 100)", 100), ("Dirichlet, wide (concentration 25)", 25)]:
    taus, ag, un = [], [], []
    for _ in range(500):
        w = rng.dirichlet(conc * W6)
        s = X @ w
        taus.append(kendalltau(ref, s)[0])
        ag.append(np.mean(tiers(s) == rt))
        un.append(np.mean(tiers(s)[hi] < rt[hi]))
    rows.append(dict(weights=name, tau=round(np.mean(taus), 3), tau_p5=round(np.percentile(taus, 5), 3),
                     tier_agreement=round(np.mean(ag), 3), agreement_p5=round(np.percentile(ag, 5), 3),
                     high_priority_under_triage=round(np.mean(un), 3),
                     pair_reversal_rate=round((1 - np.mean(taus)) / 2, 3)))
s = X @ sets["equal weights"]
rows.append(dict(weights="equal weights", tau=round(kendalltau(ref, s)[0], 3), tau_p5=np.nan,
                 tier_agreement=round(np.mean(tiers(s) == rt), 3), agreement_p5=np.nan,
                 high_priority_under_triage=round(np.mean(tiers(s)[hi] < rt[hi]), 3),
                 pair_reversal_rate=round((1 - kendalltau(ref, s)[0]) / 2, 3)))
agree_shift = []
for d in [-0.05, -0.025, 0.025, 0.05]:
    cuts = np.array(CUTS) + d
    agree_shift.append(np.mean(np.digitize(ref, cuts) == rt))
rows.append(dict(weights="tier boundaries shifted by 0.025 or 0.05", tau=np.nan, tau_p5=np.nan,
                 tier_agreement=round(float(np.mean(agree_shift)), 3), agreement_p5=round(float(np.min(agree_shift)), 3),
                 high_priority_under_triage=np.nan, pair_reversal_rate=np.nan))
pd.DataFrame(rows).to_csv(f"{OUT}/R2_weight_sensitivity.csv", index=False)

# ======================================================================
# C. Consolidation: ablation, error types, stress tests, order dependence
# ======================================================================


def make_scene(seed, area, n_inc=400, gps=20.0, ph_miss=0.2, tx_miss=0.25):
    rng = np.random.default_rng(seed)
    cent = rng.uniform(0, area, (n_inc, 2))
    cnt = rng.integers(2, 5, n_inc)
    truth = np.repeat(np.arange(n_inc), cnt)
    pos = cent[truth] + rng.normal(0, gps, (len(truth), 2))
    n = len(truth)
    same = truth[:, None] == truth[None, :]
    ph = np.where(same, rng.beta(6, 2, (n, n)), rng.beta(2, 6, (n, n)))
    tx = np.where(same, rng.beta(4, 3, (n, n)), rng.beta(2, 5, (n, n)))
    ph = np.triu(ph, 1)
    ph = ph + ph.T
    tx = np.triu(tx, 1)
    tx = tx + tx.T
    mp = rng.random(n) < ph_miss
    mt = rng.random(n) < tx_miss
    ph[mp, :] = 0.5
    ph[:, mp] = 0.5
    tx[mt, :] = 0.5
    tx[:, mt] = 0.5
    dist = np.linalg.norm(pos[:, None, :] - pos[None, :, :], axis=2)
    return dict(truth=truth, ph=ph, tx=tx, dist=dist, n=n)


def consolidate(sc, w, thr, R, order):
    truth, ph, tx, dist = sc["truth"], sc["ph"], sc["tx"], sc["dist"]
    reps = []
    label = np.full(sc["n"], -1)
    for k in order:
        if reps:
            r = np.array(reps)
            d = dist[k, r]
            ok = d <= R
            if ok.any():
                s = w[0] * (1 - d / R) + w[1] * ph[k, r] + w[2] * tx[k, r]
                s = np.where(ok, s, -1)
                j = int(np.argmax(s))
                if s[j] >= thr:
                    label[k] = label[reps[j]]
                    continue
        label[k] = k
        reps.append(k)
    return label


def pair_metrics(truth, label):
    ct = pd.crosstab(truth, label).values.astype(float)
    c2 = lambda x: x * (x - 1) / 2
    tp = c2(ct).sum()
    pp = c2(ct.sum(0)).sum()
    tt = c2(ct.sum(1)).sum()
    prec = tp / pp if pp else 1.0
    rec = tp / tt if tt else 1.0
    f1 = 2 * prec * rec / (prec + rec) if prec + rec else 0.0
    return prec, rec, f1


def ari(a, b):
    ct = pd.crosstab(a, b).values.astype(float)
    c2 = lambda x: x * (x - 1) / 2
    s = c2(ct).sum()
    sa = c2(ct.sum(1)).sum()
    sb = c2(ct.sum(0)).sum()
    n2 = c2(ct.sum())
    exp = sa * sb / n2
    return (s - exp) / (0.5 * (sa + sb) - exp)


SCORERS = {
    "distance only": [1, 0, 0],
    "image only": [0, 1, 0],
    "text only": [0, 0, 1],
    "equal weights": [1 / 3, 1 / 3, 1 / 3],
    "proposed weights": [.45, .30, .25],
}
AREAS = {"dense": 1500, "medium": 3000, "sparse": 6000}


def run_cfg(w, thr, area, seeds, R=250, **kw):
    out = {"prec": [], "rec": [], "f1": [], "fmerge": [], "fsplit": []}
    for sd in seeds:
        sc = make_scene(sd, area, **kw)
        order = np.random.default_rng(sd + 777).permutation(sc["n"])
        lab = consolidate(sc, w, thr, R, order)
        p, r, f = pair_metrics(sc["truth"], lab)
        out["prec"].append(p)
        out["rec"].append(r)
        out["f1"].append(f)
        out["fmerge"].append(1 - p)
        out["fsplit"].append(1 - r)
    return out


# tuned thresholds on separate tuning seeds (medium density)
tune_seeds = [9001, 9002, 9003]
grid = np.round(np.arange(0.3, 0.91, 0.05), 2)
best_thr = {}
for name, w in SCORERS.items():
    f = [np.mean(run_cfg(w, g, AREAS["medium"], tune_seeds)["f1"]) for g in grid]
    best_thr[name] = float(grid[int(np.argmax(f))])
pd.DataFrame([dict(scorer=k, tuned_threshold=v) for k, v in best_thr.items()]).to_csv(f"{OUT}/R3a_tuned_thresholds.csv", index=False)

EVAL_SEEDS = list(range(100, 110))
rows = []
for dens, area in AREAS.items():
    neigh = 400 / (area / 1000) ** 2 * np.pi * 0.25 ** 2
    for name, w in SCORERS.items():
        configs = [(name + (" (threshold tuned)" if name != "proposed weights" else " (tuned)"), best_thr[name])]
        if name == "proposed weights":
            configs.insert(0, ("proposed weights (platform threshold 0.5)", 0.5))
        for label, thr in configs:
            o = run_cfg(w, thr, area, EVAL_SEEDS)
            r = dict(density=dens, neighbours_within_250m=round(neigh, 1), scorer=label, threshold=thr)
            for k in ["prec", "rec", "f1", "fmerge", "fsplit"]:
                a, lo, hi_ = fmt(o[k])
                r[k], r[k + "_lo"], r[k + "_hi"] = a, lo, hi_
            rows.append(r)
pd.DataFrame(rows).to_csv(f"{OUT}/R3_consolidation_ablation.csv", index=False)

# stress tests (thresholds tuned once on baseline tuning scenes, not re-tuned per stress)
rows = []
stress = [("baseline", {}), ("GPS error 50 m", dict(gps=50.0)), ("GPS error 100 m", dict(gps=100.0)),
          ("photos missing 50%", dict(ph_miss=0.5)), ("text missing 50%", dict(tx_miss=0.5)),
          ("photos and text missing 50%", dict(ph_miss=0.5, tx_miss=0.5))]
for sname, kw in stress:
    for name, w, thr in [("proposed weights, threshold 0.5", SCORERS["proposed weights"], 0.5),
                         ("proposed weights, tuned threshold", SCORERS["proposed weights"], best_thr["proposed weights"]),
                         ("equal weights, tuned threshold", SCORERS["equal weights"], best_thr["equal weights"]),
                         ("distance only, tuned threshold", SCORERS["distance only"], best_thr["distance only"])]:
        o = run_cfg(w, thr, AREAS["medium"], EVAL_SEEDS, **kw)
        r = dict(scenario=sname, scorer=name)
        for k in ["f1", "fmerge", "fsplit"]:
            a, lo, hi_ = fmt(o[k])
            r[k], r[k + "_lo"], r[k + "_hi"] = a, lo, hi_
        rows.append(r)
pd.DataFrame(rows).to_csv(f"{OUT}/R4_consolidation_stress.csv", index=False)

# threshold, weight and radius sensitivity (medium density, proposed scorer)
rows = []
for thr in [0.4, 0.45, 0.5, 0.55, 0.6, 0.65, 0.7]:
    o = run_cfg(SCORERS["proposed weights"], thr, AREAS["medium"], EVAL_SEEDS)
    rows.append(dict(factor="threshold", value=thr, f1=fmt(o["f1"])[0], fmerge=fmt(o["fmerge"])[0], fsplit=fmt(o["fsplit"])[0]))
for w in [(.35, .35, .30), (.55, .25, .20), (.40, .40, .20), (.60, .20, .20), (.33, .33, .34)]:
    o = run_cfg(list(w), 0.5, AREAS["medium"], EVAL_SEEDS)
    rows.append(dict(factor="weights", value=str(w), f1=fmt(o["f1"])[0], fmerge=fmt(o["fmerge"])[0], fsplit=fmt(o["fsplit"])[0]))
for R in [150, 250, 400]:
    o = run_cfg(SCORERS["proposed weights"], 0.5, AREAS["medium"], EVAL_SEEDS, R=R)
    rows.append(dict(factor="search radius (m)", value=R, f1=fmt(o["f1"])[0], fmerge=fmt(o["fmerge"])[0], fsplit=fmt(o["fsplit"])[0]))
pd.DataFrame(rows).to_csv(f"{OUT}/R5_consolidation_sensitivity.csv", index=False)

# order dependence: same reports, two random arrival orders
rows = []
for dens, area in AREAS.items():
    aris, df1 = [], []
    for sd in EVAL_SEEDS:
        sc = make_scene(sd, area)
        l1 = consolidate(sc, SCORERS["proposed weights"], 0.5, 250, np.random.default_rng(sd + 1).permutation(sc["n"]))
        l2 = consolidate(sc, SCORERS["proposed weights"], 0.5, 250, np.random.default_rng(sd + 2).permutation(sc["n"]))
        aris.append(ari(l1, l2))
        df1.append(abs(pair_metrics(sc["truth"], l1)[2] - pair_metrics(sc["truth"], l2)[2]))
    rows.append(dict(density=dens, ARI_between_orders=fmt(aris)[0], ARI_lo=fmt(aris)[1], ARI_hi=fmt(aris)[2],
                     abs_F1_difference=fmt(df1)[0]))
pd.DataFrame(rows).to_csv(f"{OUT}/R6_order_dependence.csv", index=False)

print("done: results written to", OUT)
