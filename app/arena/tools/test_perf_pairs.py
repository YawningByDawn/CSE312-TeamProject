import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import perf_pairs as pp  # noqa: E402


def test_the_arms_alternate_which_runs_first():
    assert pp.order(3) == [(1, "before"), (1, "after"), (2, "after"), (2, "before"), (3, "before"), (3, "after")]


REP = {
    "game": {"frames": 1200, "cb": 1.2, "cbP95": 2.5, "cbP99": 4.0, "cbWorst": 9.0, "cbLong": 1, "interval": 16.7, "intervalP95": 17.4,
             "intervalP99": 18.0, "intervalMean": 17.0, "long": 2, "gapP95": 61.0, "starved": 3, "allocKB": 3.5, "gcs": 4,
             "msgBytes": 2000.0, "msgBytesPerSec": 40960.0},
    "server": {"rate": 20, "ticks": 256, "tick": {"p50": 1.1, "p95": 1.6, "max": 3.0}, "phases": {"views": {"p50": 0.05, "p95": 0.1}}},
    "frame": {"cb": 3.1, "draws": 840.5, "allocKB": 80.0, "gcs": 6},
    "between": [{"name": "Net.receive (net.ts:65)", "ms": 0.01, "kb": 2.0}, {"name": "showDeath (main.ts:115)", "ms": 0.02, "kb": 0}],
    "memory": {"heapMB": 12.0, "canvases": 9, "canvasMB": 20.5},
    "census": {"calls": 900.0, "kinds": {"image": 300.0, "redundant": 4.0}, "sources": [{"src": "creatures", "calls": 500.0}]},
    "vm": {"load1Start": 0.5, "cpuBusy": 7.5, "cpuSteal": 0.0},
    "traced": {"spikes": [{}, {}], "ms": 40.0, "attributed": 99.5, "classes": {"script rAF": 30.0, "gpu: pipeline compile": 9.8},
               "threads": {"main": {"busyMsPerFrame": 2.0, "classes": {"script rAF": 1.5}}, "gpu": {"busyMsPerFrame": 1.8, "classes": {}}}},
    "processes": {"GPU Process 7": {"footprintMB": 200.0, "allocators": {"gpu": 90.0, "gpu/shared_images": 80.0, "gpu/shared_images/x": 5.0}},
                  "Renderer 8": {"footprintMB": 80.0, "allocators": {"v8": 12.0}},
                  "Renderer 9": {"footprintMB": 40.0, "allocators": {}}},
    "procMem": [{"s": 0, "GPU": {"rssMB": 100.0, "pssMB": 90.0}}, {"s": 25, "GPU": {"rssMB": 300.0, "pssMB": 250.0}}],
    "spikes": {"long": 12, "ms": 80.0, "attributed": 100.0},
}


def test_a_report_gives_the_games_own_frame_the_tick_and_the_profiled_counts():
    assert pp.metrics(REP) == {"cb ms": 1.2, "cb p95 ms": 2.5, "cb p99 ms": 4.0, "cb worst ms": 9.0, "cb over 16.7 ms": 1,
                               "interval ms": 16.7, "interval mean ms": 17.0, "interval p95 ms": 17.4, "interval p99 ms": 18.0,
                               "intervals over 20 ms": 2, "message gap p95 ms": 61.0, "gaps outrunning the buffer": 3,
                               "bytes/message": 2000.0, "KB/s": 40.0,
                               "alloc KB/f": 3.5, "GCs": 4, "tick p50 ms": 1.1, "tick p95 ms": 1.6,
                               "views p50 ms": 0.05, "views p95 ms": 0.1, "profiled GCs": 6,
                               "Net.receive ms/f": 0.01, "Net.receive KB/f": 2.0,
                               "profiled cb ms": 3.1, "draws/f": 840.5, "heap MB": 12.0, "profiled alloc KB/f": 80.0,
                               "canvases": 9, "canvas MB": 20.5, "canvas calls/f": 900.0,
                               "traced long windows": 2, "traced long ms": 40.0, "traced attributed %": 99.5,
                               "traced ms script rAF": 30.0, "traced ms gpu: pipeline compile": 9.8,
                               "main busy ms/f": 2.0, "gpu busy ms/f": 1.8, "main ms/f script rAF": 1.5, "VM CPU busy %": 7.5, "VM CPU stolen %": 0.0,
                               "profiled long frames": 12, "profiled long ms": 80.0, "profiled long named %": 100.0,
                               "calls/f image": 300.0,
                               "calls/f redundant": 4.0, "calls/f from creatures": 500.0,
                               "MB GPU Process footprint": 200.0, "MB GPU Process gpu": 90.0, "MB GPU Process gpu/shared_images": 80.0,
                               "MB Renderer footprint": 120.0, "MB Renderer v8": 12.0, "MB GPU RSS": 300.0, "MB GPU PSS": 250.0}


def test_the_summary_counts_only_clean_runs_per_arm():
    runs = [{"arm": "before", "why": "", "metrics": {"x": 4}}, {"arm": "before", "why": "", "metrics": {"x": 6}},
            {"arm": "after", "why": "", "metrics": {"x": 1}}, {"arm": "after", "why": "exit 1", "metrics": {"x": 99}}]
    assert pp.summary(runs) == {"x": {"before": {"mean": 5, "min": 4, "max": 6, "n": 2}, "after": {"mean": 1, "min": 1, "max": 1, "n": 1}}}
    assert pp.cell(None) == "-" and pp.cell({"mean": 5, "min": 4, "max": 6, "n": 2}) == "5 (4-6, N=2)"
