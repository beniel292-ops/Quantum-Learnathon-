"""Generate solved instances. Usage:
    python training/gen_data.py train 0 800 8
    python training/gen_data.py calib 10000 800 0
    python training/gen_data.py test 20000 500 0
(split, first seed, count, off-route states per instance)"""
import json
import sys
import time
from multiprocessing import Pool
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from qforge.router.dataset import solve_instance  # noqa: E402

OUT = Path(__file__).resolve().parents[1] / "data"


def work(args):
    seed, off = args
    return solve_instance(seed, time_limit=60.0, off_route=off)


if __name__ == "__main__":
    split, start, count, off = sys.argv[1], int(sys.argv[2]), int(sys.argv[3]), int(sys.argv[4])
    OUT.mkdir(exist_ok=True)
    t = time.time()
    insts, rows = [], []
    with Pool(4) as pool:
        for inst, r in pool.imap_unordered(work, [(s, off) for s in range(start, start + count)], chunksize=2):
            insts.append(inst)
            rows.extend(r)
    insts.sort(key=lambda i: i["seed"])
    (OUT / f"{split}_instances.json").write_text(json.dumps(insts))
    (OUT / f"{split}_rows.json").write_text(json.dumps(rows))
    ok = sum(i["ok"] for i in insts)
    print(f"{split}: {ok}/{len(insts)} solved, {len(rows)} rows, {time.time()-t:.0f}s")
