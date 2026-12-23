"""Dark-zone screen with controlled report suppression (paper Section 5.6).

Run:  python run_darkzone_suppression.py
Writes CSV files to ./results_revision/ . Needs numpy and pandas. Fixed seeds.
The scene is synthetic. Damaged sites are generated around alert zones, citizens report
each site with a stated probability, and reporting is then suppressed in chosen regions.
The reference label is built from the scene, so the numbers describe agreement with
that constructed reference and are not a field accuracy.
"""
import os
import numpy as np
import pandas as pd

OUT = "results_revision"
os.makedirs(OUT, exist_ok=True)


SEV = {"severe": 1.0, "moderate": 0.65, "minor": 0.35}
EXP = {"dense": 1.0, "urban": 0.85, "suburban": 0.6, "rural": 0.4}
ATYPES = list(EXP)
SIG = {0: 1.0, 1: 0.45, 2: 0.18}


def dscore(s, e, n, ioda):
    # Eq. 5 of the paper; the covered rule (n >= 3) is applied to the tier, not to D
    sig = SIG.get(n, 0.0)
    return min(1.0, (0.55 * s + 0.45 * e) * sig + 0.15 * ioda)


def prf(flag, truth):
    tp = np.sum(flag & truth)
    fp = np.sum(flag & ~truth)
    fn = np.sum(~flag & truth)
    tn = np.sum(~flag & ~truth)
    p = tp / (tp + fp) if tp + fp else np.nan
    r = tp / (tp + fn) if tp + fn else np.nan
    f = 2 * p * r / (p + r) if (tp + fp) and (tp + fn) and (p + r) else np.nan
    far = fp / (fp + tn) if fp + tn else np.nan
    return p, r, f, far


def dark_event(seed, scenario, R=20.0, W=48, truth_thr=10, misclass=0.0, ioda_sens=0.6, ioda_fa=0.1,
               L=150.0, nz=50, Tnow=48.0):
    """One synthetic event. Truth: a zone has hidden impact when at least truth_thr damaged sites lie within
    10 km of the alert centre and fewer than 20 percent of them were reported."""
    rng = np.random.default_rng(seed)
    cen = rng.uniform(15, L - 15, (nz, 2))
    sev = rng.choice(list(SEV), nz, p=[.3, .4, .3])
    s = np.array([SEV[k] for k in sev])
    at = rng.choice(ATYPES, nz, p=[.15, .25, .30, .30])
    e = np.array([EXP[k] for k in at])
    K = rng.poisson(30 * s * e)
    pts = []
    for z in range(nz):
        ang = rng.uniform(0, 2 * np.pi, K[z])
        rad = 10 * np.sqrt(rng.uniform(0, 1, K[z]))
        pts.append(cen[z] + np.c_[rad * np.cos(ang), rad * np.sin(ang)])
    pts = np.vstack(pts)
    zid = np.repeat(np.arange(nz), K)
    supp_site = np.zeros(len(pts), bool)
    supp_zone = np.zeros(nz, bool)
    if scenario == "random":
        sz = rng.random(nz) < 0.3
        supp_site = sz[zid]
        supp_zone = sz
    elif scenario in ("clustered", "clustered with outage signal"):
        blk = rng.uniform(0, L, (3, 2))
        for b in blk:
            supp_site |= np.linalg.norm(pts - b, axis=1) < 25
            supp_zone |= np.linalg.norm(cen - b, axis=1) < 25
    reported = rng.random(len(pts)) < np.where(supp_site, 0.03, 0.5)
    t_rep = rng.exponential(24.0, len(pts))
    nb = rng.poisson(0.0003 * L * L)
    bpts = rng.uniform(0, L, (nb, 2))
    bt = rng.exponential(24.0, nb)
    rp = np.vstack([pts[reported], bpts])
    rt_ = np.concatenate([t_rep[reported], bt])
    inwin = (rt_ >= Tnow - W) & (rt_ <= Tnow)
    truth = np.zeros(nz, bool)
    for z in range(nz):
        m = zid == z
        truth[z] = (m.sum() >= truth_thr) and (reported[m].mean() < 0.2)
    e_seen = e.copy()
    if misclass > 0:
        flip = rng.random(nz) < misclass
        e_seen[flip] = np.array([EXP[k] for k in rng.choice(ATYPES, flip.sum())])
    if scenario == "clustered with outage signal":
        I = np.where(supp_zone, rng.random(nz) < ioda_sens, rng.random(nz) < ioda_fa).astype(int)
    else:
        I = (rng.random(nz) < ioda_fa).astype(int)
    n = np.array([np.sum(inwin & (np.linalg.norm(rp - cen[z], axis=1) <= R)) for z in range(nz)])
    D = np.array([dscore(s[z], e_seen[z], int(n[z]), I[z]) for z in range(nz)])
    return truth, dict(platform=(D >= 0.5) & (n < 3), silence_only=(n < 3),
                       hazard_only=(0.55 * s + 0.45 * e_seen >= 0.5))


SEEDS = range(5000, 5030)
rows = []
for scen in ["none", "random", "clustered", "clustered with outage signal"]:
    acc, nflag = {}, {}
    for sd in SEEDS:
        tr, fl = dark_event(sd, scen)
        for k, f in fl.items():
            acc.setdefault(k, []).append(prf(f, tr) + (tr.sum(),))
            nflag.setdefault(k, []).append(f.sum())
    for k, v in acc.items():
        v = np.array(v, float)
        r = dict(scenario=scen, detector=k, hidden_impact_zones_per_event=round(float(v[:, 4].mean()), 2),
                 flagged_zones_per_event=round(float(np.mean(nflag[k])), 2))
        for j, nm in enumerate(["precision", "recall", "F1", "false_alarm_rate"]):
            col = v[:, j]
            col = col[~np.isnan(col)]
            r[nm] = round(float(col.mean()), 3) if len(col) else np.nan
        rows.append(r)
pd.DataFrame(rows).to_csv(f"{OUT}/R7_darkzone_suppression.csv", index=False)

rows = []
for kind, vals in [("evaluation radius (km)", [5, 10, 20, 35]), ("reporting window (h)", [12, 24, 48]),
                   ("exposure misclassified (share)", [0.0, 0.2, 0.4]), ("outage sensitivity", [0.0, 0.3, 0.6, 0.9]),
                   ("reference threshold (damaged sites)", [5, 10, 15])]:
    for v in vals:
        res = []
        for sd in SEEDS:
            kw = {}
            if kind.startswith("evaluation"):
                kw["R"] = v
            elif kind.startswith("reporting"):
                kw["W"] = v
            elif kind.startswith("exposure"):
                kw["misclass"] = v
            elif kind.startswith("outage"):
                kw["ioda_sens"] = v
            else:
                kw["truth_thr"] = v
            tr, fl = dark_event(sd, "clustered with outage signal", **kw)
            res.append(prf(fl["platform"], tr))
        a = np.array(res, float)
        rows.append(dict(factor=kind, value=v, precision=round(float(np.nanmean(a[:, 0])), 3),
                         recall=round(float(np.nanmean(a[:, 1])), 3), F1=round(float(np.nanmean(a[:, 2])), 3),
                         false_alarm_rate=round(float(np.nanmean(a[:, 3])), 3)))
pd.DataFrame(rows).to_csv(f"{OUT}/R8_darkzone_sensitivity.csv", index=False)
print("done: results written to", OUT)
