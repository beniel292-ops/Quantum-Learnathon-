import json
import math
from pathlib import Path

import numpy as np
import pytest

from qforge.router.learned import LearnedFloor, compile_lgbm, conformal_quantile, load_predict

MODELS = Path(__file__).resolve().parents[1] / "models"


def test_conformal_quantile_finite_sample():
    s = list(range(1, 20))  # n = 19
    assert conformal_quantile(s, 0.05) == 19  # ceil(20*0.95)=19 -> 19th smallest
    assert conformal_quantile(s, 0.01) == math.inf  # needs more data
    assert conformal_quantile([], 0.1) == math.inf


def test_conformal_coverage_empirically():
    rng = np.random.default_rng(0)
    alpha, hits = 0.1, 0
    for _ in range(400):
        cal = rng.normal(size=50)
        q = conformal_quantile(cal, alpha)
        hits += rng.normal() <= q
    assert hits / 400 >= 1 - alpha - 0.04


def test_compiled_model_matches_lightgbm():
    lgb = pytest.importorskip("lightgbm")
    rng = np.random.default_rng(1)
    X = rng.normal(size=(300, 5))
    y = X[:, 0] * 2 + (X[:, 1] > 0)
    m = lgb.LGBMRegressor(n_estimators=20, num_leaves=7, verbose=-1).fit(X, y)
    f = load_predict(compile_lgbm(m.booster_))
    assert np.allclose([f(list(x)) for x in X[:50]], m.predict(X[:50]), atol=1e-9)


def test_saved_calibration_is_sane():
    if not (MODELS / "calibration.json").exists():
        pytest.skip("no trained model")
    c = json.loads((MODELS / "calibration.json").read_text())
    assert c["delta"] == 0.05 and c["K"] >= 1
    finite = [m for m in c["per_depth"] if m != math.inf]
    assert finite, "at least one level must be calibrated"
    lf = LearnedFloor.load(MODELS, "per_depth")
    assert lf.guarantee_delta == 0.05
    assert LearnedFloor.load(MODELS, "per_node").guarantee_delta is None
