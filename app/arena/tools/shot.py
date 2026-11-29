#!/usr/bin/env python3
"""The only sanctioned screenshot launcher. One job on the game VM (tools/browser_job.py --build): the site served there by
the Go app, shot by headless Chromium on the VM's GPU (tools/shot-driver.cjs); the PNGs come back under screenshots/.

usage: python tools/shot.py [--out DIR] [--size 1280x720] [--settle MS] [--wait-for JS] [--wait-for-ms MS] [--play] <url-or-query> [...]
e.g.   python tools/shot.py --play "?prof=1"

A target is a query string ("?prof=1") or a path. Each shot waits for `window.__gg` and --wait-for, then with --play logs in
(startSite's login) and joins the arena (Play), then --settle wall-clock ms. --out is a directory under screenshots/ (default
screenshots/shot-<timestamp>). Prints per shot its path, its cost (boot: load and the waits; settle; capture) and its console
errors; the job's own cost is browser_job.py's line. Exit 1 when any shot recorded a console or page error, 2 on usage or
infrastructure failure.
"""
from __future__ import annotations

import argparse
import json
import re
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from browser_job import run_browser_job  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
SHOTS = "screenshots"


def check_out_dir(root: Path, out: str | None, stamp: str) -> Path:
    """The output dir: inside <root>/screenshots. SystemExit(2) otherwise."""
    shots = (root / SHOTS).resolve()
    d = (root / (out or f"{SHOTS}/shot-{stamp}")).resolve()
    if d == shots or shots not in d.parents:
        raise SystemExit(f"--out must be a directory under {SHOTS}/ (got {d})")
    return d


def shot_name(i: int, target: str) -> str:
    slug = re.sub(r"[^A-Za-z0-9]+", "-", target).strip("-")[:80] or "root"
    return f"{i + 1:02d}-{slug}.png"


def norm_target(t: str) -> str:
    return t if t.startswith("/") else "/" + t


def parse_size(s: str) -> tuple[int, int]:
    m = re.fullmatch(r"(\d+)x(\d+)", s)
    if not m:
        raise SystemExit(f"--size is WIDTHxHEIGHT (got {s!r})")
    return int(m[1]), int(m[2])


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("targets", nargs="+", help='query strings or paths, e.g. "?prof=1"')
    ap.add_argument("--out")
    ap.add_argument("--size", default="1280x720")
    ap.add_argument("--settle", type=int, default=2500, help="wall-clock ms to let pass after load (and the join) before each shot")
    ap.add_argument("--wait-for", help="JS expression that must turn truthy before the shot (e.g. window.__gg.net.status==='open')")
    ap.add_argument("--wait-for-ms", type=int, default=90000, help="wall-clock ms each wait may take")
    ap.add_argument("--play", action="store_true", help="log in and join the arena before the settle")
    a = ap.parse_args(argv)
    w, h = parse_size(a.size)
    out = check_out_dir(ROOT, a.out, time.strftime("%Y%m%d-%H%M%S"))
    rel = out.relative_to(ROOT.resolve())
    result = rel / "shots.json"
    shots = [{"url": norm_target(t), "file": str(rel / shot_name(i, t))} for i, t in enumerate(a.targets)]
    job = {"shots": shots, "width": w, "height": h, "settleMs": a.settle, "waitFor": a.wait_for, "waitForMs": a.wait_for_ms,
           "play": a.play, "result": str(result)}
    try:
        code = run_browser_job(["node", "tools/shot-driver.cjs", json.dumps(job)], build=True, root=ROOT)
    except (ValueError, RuntimeError) as e:
        print(f"shot.py: {e}", file=sys.stderr)
        return 2
    if code:
        print(f"shot.py: the shot job exited {code}", file=sys.stderr)
        return 2
    bad = 0
    for s in json.loads((ROOT / result).read_text())["shots"]:
        print(ROOT / s["file"])
        print("  cost: " + ", ".join(f"{k} {v / 1000:.1f} s" for k, v in s["ms"].items()))
        for e in s["errors"]:
            print(f"  console error: {e}")
            bad += 1
    return 1 if bad else 0


if __name__ == "__main__":
    sys.exit(main())
