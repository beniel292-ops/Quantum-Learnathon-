"""Fit the learned floor (LightGBM), compile it to Python, calibrate it.
    python training/train.py [delta] [K]"""
import json
import sys
import time
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))
from qforge.router.learned import LearnedFloor, calibrate, compile_lgbm, load_predict  # noqa: E402

DATA = ROOT / "data"


def main(delta=0.05, K=10):
    import lightgbm as lgb

    rows = json.loads((DATA / "train_rows.json").read_text())
    seeds = sorted({r["seed"] for r in rows})
    hold = set(seeds[::4])  # 25% of training instances held out (sigma + per-node baseline)
    fit = [r for r in rows if r["seed"] not in hold]
    held = [r for r in rows if r["seed"] in hold]
    X = np.array([r["x"] for r in fit], dtype=float)
    y = np.array([r["label"] for r in fit], dtype=float)
    t = time.time()
    model = lgb.LGBMRegressor(n_estimators=80, num_leaves=15, learning_rate=0.1, min_child_samples=10,
                              subsample=0.9, subsample_freq=1, colsample_bytree=0.9, verbose=-1, random_state=0)
    model.fit(X, y)
    src = compile_lgbm(model.booster_)
    pred = load_predict(src)
    Xh = np.array([r["x"] for r in held], dtype=float)
    yh = np.array([r["label"] for r in held], dtype=float)
    ph = np.array([pred(list(x)) for x in Xh])
    pb = model.predict(Xh)
    assert np.allclose(ph, pb, atol=1e-6), "compiled model disagrees with LightGBM"
    proven = Xh[:, 0]
    print(f"fit {len(fit)} rows in {time.time()-t:.1f}s; held-out MAE model {np.mean(np.abs(ph-yh)):.3f}, "
          f"proven floor MAE {np.mean(np.abs(proven-yh)):.3f}; model over-predicts on {np.mean(ph>yh+0.5):.1%}")
    calib_insts = json.loads((DATA / "calib_instances.json").read_text())
    calib_rows = json.loads((DATA / "calib_rows.json").read_text())
    n_ok = sum(i["ok"] for i in calib_insts)
    sigma_rows = [r for r in held if r["on_route"]]
    pernode_rows = held  # random + on-route states, the "typical states" of per-node calibration
    cal = calibrate(pred, calib_rows, sigma_rows, pernode_rows, n_ok, K=K, delta=delta)
    cal["train_rows"] = len(fit)
    cal["heldout_mae"] = float(np.mean(np.abs(ph - yh)))
    lf = LearnedFloor(src, cal)
    lf.save(ROOT / "models")
    print(json.dumps({k: cal[k] for k in ("per_depth", "level_counts", "sigma", "joint_q", "per_node_q")}, indent=1))


if __name__ == "__main__":
    a = sys.argv[1:]
    main(float(a[0]) if a else 0.05, int(a[1]) if len(a) > 1 else 10)
