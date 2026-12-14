"""The whole offline pipeline in one command (laptop CPU, before the event):

    solve exactly -> train floor -> calibrate -> model store (models/) [-> evaluate]

    python training/pipeline.py            # full: ~10 min on 4 cores
    python training/pipeline.py --quick    # small smoke run: ~1-2 min
    python training/pipeline.py --eval     # also run the evaluation (results/EVAL.md)

The server loads models/floor_model.py + models/calibration.json at startup and
reports models/manifest.json in its hello message."""
import argparse
import json
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
PY = sys.executable


def step(name, args):
    t = time.time()
    print(f"== {name}: {' '.join(args)}", flush=True)
    subprocess.run([PY, "-W", "ignore", *args], cwd=ROOT, check=True)
    print(f"   done in {time.time() - t:.0f}s", flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--quick", action="store_true")
    ap.add_argument("--eval", action="store_true")
    ap.add_argument("--delta", type=float, default=0.05)
    ap.add_argument("--levels", type=int, default=10)
    a = ap.parse_args()
    n_train, n_cal, n_test = (120, 250, 100) if a.quick else (800, 1200, 600)
    t0 = time.time()
    step("1/4 solve exactly (training set)", ["training/gen_data.py", "train", "0", str(n_train), "8"])
    step("1/4 solve exactly (calibration set)", ["training/gen_data.py", "calib", "10000", str(n_cal), "0"])
    if a.eval:
        step("1/4 solve exactly (test set)", ["training/gen_data.py", "test", "20000", str(n_test), "0"])
    step("2-3/4 train floor + calibrate", ["training/train.py", str(a.delta), str(a.levels)])
    cal = json.loads((ROOT / "models" / "calibration.json").read_text())
    manifest = {
        "created": time.strftime("%Y-%m-%dT%H:%M:%S"),
        "model": "LightGBM regressor, compiled to Python (models/floor_model.py)",
        "delta": cal["delta"], "levels": cal["K"],
        "train_rows": cal.get("train_rows"), "calibration_instances": cal["n_calib_instances"],
        "heldout_mae": cal.get("heldout_mae"), "quick": a.quick,
        "per_depth_margins": cal["per_depth"], "joint_q": cal["joint_q"],
    }
    (ROOT / "models" / "manifest.json").write_text(json.dumps(manifest, indent=2))
    print("== 4/4 model store: models/ (floor_model.py, calibration.json, manifest.json)")
    if a.eval:
        step("evaluate", ["training/evaluate.py"])
    print(f"pipeline finished in {time.time() - t0:.0f}s")


if __name__ == "__main__":
    main()
