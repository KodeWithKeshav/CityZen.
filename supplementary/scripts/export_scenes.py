"""Export the paper's synthetic consolidation scenes so the deployed JavaScript matcher can replay them.
Run:  python3 -I export_scenes.py <out_dir>
Writes, per density and seed, <out_dir>/scene_<density>_<seed>.json with: truth, x, y, order, and the pairwise
photo and text similarities of every report pair, quantised to integers (photo: bits differing out of 64, text: 0..20),
255 meaning 'missing' (neutral 0.5 in the paper's model). It also writes python_reference.csv with the pairwise F1,
false-merge and false-split rates that the Python model gives on the SAME quantised inputs at thresholds 0.50 and 0.65.
The scene model is the one in run_revision_experiments.py (same generator, same seeds)."""
import sys, os, json, re
import numpy as np, pandas as pd

src = open(os.path.join(os.path.dirname(os.path.abspath(__file__)), "run_revision_experiments.py")).read()
# take only the scene and metric functions, not the experiments that run at import time
start = src.index("def make_scene")
end = src.index("SCORERS =")
ns = {"np": np, "pd": pd}
exec(src[start:end], ns)
make_scene, consolidate, pair_metrics = ns["make_scene"], ns["consolidate"], ns["pair_metrics"]

AREAS = {"dense": 1500, "medium": 3000, "sparse": 6000}
SEEDS = list(range(100, 110))
out = sys.argv[1] if len(sys.argv) > 1 else "scenes"
os.makedirs(out, exist_ok=True)
W = [.45, .30, .25]

def make_scene_with_pos(seed, area, n_inc=400, gps=20.0, ph_miss=0.2, tx_miss=0.25):
    # identical draw order to make_scene, but also returns positions and the missing flags
    rng = np.random.default_rng(seed)
    cent = rng.uniform(0, area, (n_inc, 2)); cnt = rng.integers(2, 5, n_inc)
    truth = np.repeat(np.arange(n_inc), cnt)
    pos = cent[truth] + rng.normal(0, gps, (len(truth), 2)); n = len(truth)
    same = truth[:, None] == truth[None, :]
    ph = np.where(same, rng.beta(6, 2, (n, n)), rng.beta(2, 6, (n, n)))
    tx = np.where(same, rng.beta(4, 3, (n, n)), rng.beta(2, 5, (n, n)))
    ph = np.triu(ph, 1); ph = ph + ph.T; tx = np.triu(tx, 1); tx = tx + tx.T
    mp = rng.random(n) < ph_miss; mt = rng.random(n) < tx_miss
    return truth, pos, ph, tx, mp, mt

rows = []
for dens, area in AREAS.items():
    for sd in SEEDS:
        truth, pos, ph, tx, mp, mt = make_scene_with_pos(sd, area)
        n = len(truth)
        # check the generator matches the paper's function exactly
        sc = make_scene(sd, area)
        assert np.allclose(sc["dist"], np.linalg.norm(pos[:, None] - pos[None], axis=2))
        q_ph = np.rint((1 - ph) * 64).astype(int)          # bits differing, 0..64
        q_tx = np.rint(tx * 20).astype(int)                # overlap in twentieths
        miss_p = mp[:, None] | mp[None, :]; miss_t = mt[:, None] | mt[None, :]
        q_ph[miss_p] = 255; q_tx[miss_t] = 255
        iu = np.triu_indices(n, 1)
        order = np.random.default_rng(sd + 777).permutation(n)
        json.dump(dict(density=dens, seed=sd, n=n, truth=truth.tolist(), x=pos[:, 0].round(3).tolist(), y=pos[:, 1].round(3).tolist(),
                       order=order.tolist(), photo_bits=q_ph[iu].tolist(), text_twentieths=q_tx[iu].tolist()),
                  open(f"{out}/scene_{dens}_{sd}.json", "w"))
        # python reference on the quantised inputs
        phq = np.where(q_ph == 255, 0.5, 1 - q_ph / 64.0); txq = np.where(q_tx == 255, 0.5, q_tx / 20.0)
        sc2 = dict(truth=truth, ph=phq, tx=txq, dist=sc["dist"], n=n)
        for thr in (0.5, 0.65):
            lab = consolidate(sc2, W, thr, 250, order)
            p, r, f = pair_metrics(truth, lab)
            rows.append(dict(density=dens, seed=sd, threshold=thr, f1=f, false_merge=1 - p, false_split=1 - r))
pd.DataFrame(rows).to_csv(f"{out}/python_reference.csv", index=False)
print("done", len(rows))
