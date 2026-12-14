"""End-to-end: start the real server (uvicorn, separate process, real sockets) and
run the contract check client against it, the same way the headset will."""
import os
import socket
import subprocess
import sys
import time
from pathlib import Path
from urllib.request import urlopen

import pytest

ROOT = Path(__file__).resolve().parents[1]


def free_port():
    s = socket.socket()
    s.bind(("127.0.0.1", 0))
    p = s.getsockname()[1]
    s.close()
    return p


@pytest.fixture(scope="module")
def server(tmp_path_factory):
    port = free_port()
    envv = {**os.environ, "QFORGE_DB": str(tmp_path_factory.mktemp("db") / "ev.sqlite"), "QFORGE_FRESH": "1",
            "QFORGE_LLM": "off"}
    envv.pop("QFORGE_NO_APP", None)
    p = subprocess.Popen([sys.executable, "-m", "uvicorn", "qforge.server:app", "--port", str(port),
                          "--host", "127.0.0.1"], cwd=ROOT, env=envv,
                         stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    for _ in range(100):
        try:
            urlopen(f"http://127.0.0.1:{port}/health", timeout=1)
            break
        except OSError:
            time.sleep(0.2)
    else:
        p.kill()
        pytest.fail("server did not start")
    yield f"ws://127.0.0.1:{port}/ws"
    p.terminate()
    p.wait(10)


def test_contract_check_passes_against_live_server(server):
    r = subprocess.run([sys.executable, "-W", "ignore", "tools/contract_check.py", "--url", server], cwd=ROOT,
                       capture_output=True, text=True, timeout=240)
    print(r.stdout)
    assert r.returncode == 0, r.stdout[-3000:] + r.stderr[-2000:]
