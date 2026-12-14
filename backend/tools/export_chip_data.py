"""Export the fake IBM chips' calibration into qforge/chip_data.json.

Only needed if you add a chip to the catalog.  Needs qiskit-ibm-runtime, which the
app itself no longer installs (it drags in `cryptography`, which has no wheel for
Intel Macs and then fails to build):
    pip install qiskit-ibm-runtime==0.52.1
    python tools/export_chip_data.py
"""
import json
import sys
import warnings
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from qforge.chips import CATALOG  # noqa: E402
from qforge.twin import CHIP_DATA, export_from_fake_provider  # noqa: E402

with warnings.catch_warnings():
    warnings.simplefilter("ignore")
    data = {name: export_from_fake_provider(name) for name, _ in CATALOG}
CHIP_DATA.write_text(json.dumps(data, indent=1) + "\n")
print(f"wrote {len(data)} chips to {CHIP_DATA}")
