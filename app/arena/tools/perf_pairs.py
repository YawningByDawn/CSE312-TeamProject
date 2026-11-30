#!/usr/bin/env python3
"""Price a change: alternated before/after pairs of the frame's and the tick's cost on the game VM, the one way
(docs/contracts/perf.md, Method).

usage: python tools/perf_pairs.py --pairs N --before <folder> [NAME=VALUE]...
  e.g. python tools/perf_pairs.py --pairs 5 --before ../../.worktrees/perf-base/app/arena CROWD=40

The after arm is this folder, the before arm <folder> (app/arena of a worktree of the same base without the change). Each run
is one `tools/browser_job.py --build OUT=... [NAME=VALUE]... node e2e/perf.cjs` job from its arm's own folder, both arms
with the same NAME=VALUE environment; pair i runs before first when i
is odd and after first when it is even, so the VM's load drift falls on both arms. Every run's perf.json and log land under
screenshots/pairs/<stamp>/ here; the summary (each metric's mean, range and N per arm, and each run's 1-minute VM load before
it) is printed and written as summary.json there. A run that failed (a console error fails it) is listed with its reason and
left out of the means. Exits 1 when any run failed.
"""
from __future__ import annotations

import argparse
import json
import shutil
import statistics
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ARMS = ("before", "after")


def order(pairs: int) -> list[tuple[int, str]]:
    """(pair, arm) in run order: pair i runs before first when i is odd, after first when it is even."""
    return [(i, arm) for i in range(1, pairs + 1) for arm in (ARMS if i % 2 else ARMS[::-1])]


def metrics(rep: dict) -> dict[str, float]:
    """The numbers of one perf.json: the game's own frame, the server's tick, the trace's long frames (their ms by
    cause, the share attributed, each traced thread's busy ms a frame: `gpu` is the GPU process's main thread, the GPU
    proxy), the profiled page's long frames, and its counts: its canvas calls a frame in all, by kind and by source,
    and the canvases and bitmaps alive and their memory; each process's memory (summed by process name: its footprint
    and its allocators to the second level of their names, MB, and RSS and PSS by type at the window's end); the socket's bytes, the tick's views phase and the profiled
    socket handlers (`Net.`) between frames, ms and KB a frame."""
    g, t, f, m, c = rep["game"], rep["server"]["tick"], rep["frame"], rep["memory"], rep["census"]
    views = rep["server"]["phases"]["views"]
    net = {k: v for b in rep["between"] if b["name"].startswith("Net.") for k, v in
           ((f"{b['name'].split(' (')[0]} ms/f", b["ms"]), (f"{b['name'].split(' (')[0]} KB/f", b["kb"]))}
    tr, sp = rep["traced"], rep["spikes"]
    spikes = {"traced long windows": len(tr["spikes"]), "traced long ms": tr["ms"], "traced attributed %": tr["attributed"],
              **{f"traced ms {k}": v for k, v in tr["classes"].items()},
              **{f"{k} busy ms/f": v["busyMsPerFrame"] for k, v in tr["threads"].items()},
              **{f"{k} ms/f {c}": ms for k, v in tr["threads"].items() for c, ms in v["classes"].items()}, "VM CPU busy %": rep["vm"]["cpuBusy"],
              "VM CPU stolen %": rep["vm"]["cpuSteal"],
              "profiled long frames": sp["long"], "profiled long ms": sp["ms"], "profiled long named %": sp["attributed"]}
    mem: dict[str, float] = {}
    for proc, p in rep["processes"].items():
        name = proc.rsplit(" ", 1)[0]
        for k, v in [("footprint", p["footprintMB"]), *((a, mb) for a, mb in p["allocators"].items() if a.count("/") <= 1)]:
            mem[f"MB {name} {k}"] = mem.get(f"MB {name} {k}", 0) + v
    for kind, pm in rep["procMem"][-1].items():
        if kind != "s":
            mem[f"MB {kind} RSS"], mem[f"MB {kind} PSS"] = pm["rssMB"], pm["pssMB"]
    return {"cb ms": g["cb"], "cb p95 ms": g["cbP95"], "cb p99 ms": g["cbP99"], "cb worst ms": g["cbWorst"], "cb over 16.7 ms": g["cbLong"],
            "interval ms": g["interval"], "interval mean ms": g["intervalMean"], "interval p95 ms": g["intervalP95"], "interval p99 ms": g["intervalP99"],
            "intervals over 20 ms": g["long"], "message gap p95 ms": g["gapP95"], "gaps outrunning the buffer": g["starved"],
            "bytes/message": g["msgBytes"], "KB/s": g["msgBytesPerSec"] / 1024,
            "alloc KB/f": g["allocKB"], "GCs": g["gcs"], "tick p50 ms": t["p50"], "tick p95 ms": t["p95"],
            "views p50 ms": views["p50"], "views p95 ms": views["p95"], "profiled GCs": f["gcs"], **net,
            "profiled cb ms": f["cb"], "draws/f": f["draws"], "heap MB": m["heapMB"], "profiled alloc KB/f": f["allocKB"],
            "canvases": m["canvases"], "canvas MB": m["canvasMB"], "canvas calls/f": c["calls"], **spikes,
            **{f"calls/f {k}": v for k, v in c["kinds"].items()}, **{f"calls/f from {s['src']}": s["calls"] for s in c["sources"]}, **mem}


def summary(runs: list[dict]) -> dict[str, dict[str, dict[str, float]]]:
    """{metric: {arm: {mean, min, max, n}}} over the runs that count (no failure, no console error)."""
    vals: dict[str, dict[str, list[float]]] = {}
    for run in runs:
        if run["why"]:
            continue
        for k, v in run["metrics"].items():
            vals.setdefault(k, {}).setdefault(run["arm"], []).append(v)
    return {k: {arm: {"mean": round(statistics.mean(vs), 3), "min": min(vs), "max": max(vs), "n": len(vs)}
                for arm, vs in arms.items()} for k, arms in vals.items()}


def cell(m: dict[str, float] | None) -> str:
    return f"{m['mean']} ({m['min']:.3g}-{m['max']:.3g}, N={m['n']})" if m else "-"


def run_one(folder: Path, rel: str, log: Path, env: list[str]) -> dict:
    """One perf job from `folder` with the NAME=VALUE `env`; its report (or why there is none) and the VM load it ran under."""
    argv = [sys.executable, "tools/browser_job.py", "--build", f"OUT={rel}", *env, "node", "e2e/perf.cjs"]
    p = subprocess.run(argv, cwd=folder, capture_output=True, text=True)
    log.write_text(p.stdout + p.stderr)
    rep_path = folder / rel / "perf.json"
    rep = json.loads(rep_path.read_text()) if rep_path.is_file() else None
    why = (f"exit {p.returncode}" if p.returncode else "") or ("no perf.json" if rep is None else "")
    return {"rep": rep, "why": why, "vm": (rep or {}).get("vm")}


def main(argv: list[str]) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--pairs", type=int, required=True)
    ap.add_argument("--before", type=Path, required=True, help="the before arm's app/arena")
    ap.add_argument("env", nargs="*", metavar="NAME=VALUE", help="the jobs' environment, the same for both arms (CROWD=40)")
    a = ap.parse_args(argv)
    if a.pairs < 1 or not (a.before / "e2e" / "perf.cjs").is_file():
        ap.error("--pairs is at least 1 and --before an app/arena with e2e/perf.cjs")
    if any(not (a.before / f.relative_to(ROOT)).is_file() or (a.before / f.relative_to(ROOT)).read_bytes() != f.read_bytes() for f in (ROOT / "e2e").rglob("*.cjs")):
        ap.error("--before runs another e2e/: copy this folder's e2e/ into it, so both arms measure the same way")
    if not all("=" in e for e in a.env):
        ap.error("each environment entry is NAME=VALUE")
    trees = {"before": a.before.resolve(), "after": ROOT}
    stamp = time.strftime("%Y%m%d-%H%M%S")
    out = ROOT / "screenshots" / "pairs" / stamp
    out.mkdir(parents=True)
    runs = []
    for i, arm in order(a.pairs):
        rel = f"screenshots/pairs/{stamp}/{arm}-{i}"
        r = run_one(trees[arm], rel, out / f"{arm}-{i}.log", a.env)
        if trees[arm] != ROOT and (trees[arm] / rel).is_dir():
            shutil.copytree(trees[arm] / rel, ROOT / rel, dirs_exist_ok=True)
        vm = r["vm"] or {}
        runs.append({"pair": i, "arm": arm, "why": r["why"], "vm": vm, "metrics": metrics(r["rep"]) if r["rep"] else {}})
        print(f"{arm}-{i}: {r['why'] or 'ok'} | VM load {vm.get('load1Start', '-')} before", flush=True)
    s = summary(runs)
    (out / "summary.json").write_text(json.dumps({"before": str(trees["before"]), "env": a.env, "runs": runs, "summary": s}, indent=1))
    print("\n| metric | before | after |\n|---|---|---|")
    for k, arms in s.items():
        print(f"| {k} | {cell(arms.get('before'))} | {cell(arms.get('after'))} |")
    print(f"\n{out.relative_to(ROOT)}/summary.json")
    return 1 if any(r["why"] for r in runs) else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
