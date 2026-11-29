import json
import os
import signal
import subprocess
import sys
import time
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent))
import _proc  # noqa: E402
import shot  # noqa: E402


def test_target_and_name():
    assert shot.norm_target("?prof=1") == "/?prof=1"
    assert shot.norm_target("/game") == "/game"
    assert shot.shot_name(0, "?prof=1") == "01-prof-1.png"
    assert shot.shot_name(1, "?") == "02-root.png"


def test_parse_size():
    assert shot.parse_size("1280x720") == (1280, 720)
    with pytest.raises(SystemExit):
        shot.parse_size("big")


def test_out_dir_rules(tmp_path):
    (tmp_path / "screenshots").mkdir()
    assert shot.check_out_dir(tmp_path, None, "t1") == (tmp_path / "screenshots" / "shot-t1").resolve()
    assert shot.check_out_dir(tmp_path, "screenshots/mine", "t").name == "mine"
    for bad in ("screenshots", "elsewhere", "../x", "screenshots/../x"):
        with pytest.raises(SystemExit):
            shot.check_out_dir(tmp_path, bad, "t")


def _fake_job(tmp_path, monkeypatch, code=0, errors=()):
    """shot.main with the game VM's job replaced: records the call and writes the driver's result as the job would."""
    calls = []

    def job(args, build, root):
        spec = json.loads(args[2])
        calls.append({"args": args[:2], "spec": spec, "build": build, "root": root})
        if code == 0:
            res = {"shots": [{"url": s["url"], "file": s["file"], "errors": list(errors),
                              "ms": {"boot": 4100, "settle": 2600, "capture": 300}} for s in spec["shots"]]}
            (root / spec["result"]).parent.mkdir(parents=True, exist_ok=True)
            (root / spec["result"]).write_text(json.dumps(res))
        return code

    monkeypatch.setattr(shot, "run_browser_job", job)
    monkeypatch.setattr(shot, "ROOT", tmp_path)
    (tmp_path / "screenshots").mkdir()
    return calls


def test_a_shot_is_one_game_vm_job_on_the_site_with_folder_relative_files(tmp_path, monkeypatch, capsys):
    calls = _fake_job(tmp_path, monkeypatch)
    assert shot.main(["--out", "screenshots/a", "--play", "?prof=1"]) == 0
    (c,) = calls
    assert c["args"] == ["node", "tools/shot-driver.cjs"] and c["build"] is True and c["root"] == tmp_path
    assert c["spec"]["shots"] == [{"url": "/?prof=1", "file": "screenshots/a/01-prof-1.png"}]
    assert c["spec"]["result"] == "screenshots/a/shots.json" and c["spec"]["play"] is True
    out = capsys.readouterr().out.splitlines()
    assert out == [str(tmp_path / "screenshots/a/01-prof-1.png"), "  cost: boot 4.1 s, settle 2.6 s, capture 0.3 s"]


def test_console_errors_exit_1(tmp_path, monkeypatch, capsys):
    _fake_job(tmp_path, monkeypatch, errors=["boom"])
    assert shot.main(["--out", "screenshots/e", "?prof=1"]) == 1
    assert "  console error: boom" in capsys.readouterr().out


def test_a_failed_job_exits_2(tmp_path, monkeypatch):
    _fake_job(tmp_path, monkeypatch, code=124)
    assert shot.main(["--out", "screenshots/f", "?prof=1"]) == 2


def test_kill_signals_group_before_reaping_leader(monkeypatch):
    p = _proc.spawn_group([sys.executable, "-c", "import time;time.sleep(60)"])
    calls = []
    real_killpg, real_wait = os.killpg, p.wait
    monkeypatch.setattr(_proc.os, "killpg", lambda pid, sig: (calls.append(("killpg", sig)), real_killpg(pid, sig)))
    monkeypatch.setattr(p, "wait", lambda *a, **k: (calls.append(("wait",)), real_wait(*a, **k))[1])
    _proc.kill_group(p, grace_s=0)
    assert calls[:3] == [("killpg", signal.SIGTERM), ("killpg", signal.SIGKILL), ("wait",)]


def test_kill_of_a_finished_group_does_not_wait_out_the_grace():
    p = _proc.spawn_group([sys.executable, "-c", "pass"])
    p.wait()
    t0 = time.monotonic()
    _proc.kill_group(p, grace_s=5)
    assert time.monotonic() - t0 < 1


TERM_AWARE = (
    "import signal,sys,time\n"
    "signal.signal(signal.SIGTERM, lambda *a: (open(sys.argv[1],'w').write('term'), sys.exit(0)))\n"
    "print('up',flush=True)\n"
    "time.sleep(60)\n"
)


def test_descendants_get_term_before_kill(tmp_path):
    script, mark = tmp_path / "t.py", tmp_path / "mark"
    script.write_text(TERM_AWARE)
    p = _proc.spawn_group([sys.executable, str(script), str(mark)], stdout=subprocess.PIPE, text=True)
    assert p.stdout.readline().strip() == "up"
    _proc.kill_group(p)
    assert mark.read_text() == "term"
