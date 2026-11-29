# Perf contract - work that profiles or optimizes Gobble Grove

Paths are relative to `app/arena`. Below any cap, less is still better. A gain bought with a linear rise in memory, draw calls or bandwidth is a cost increase. No speedup comes from polling, spinning or silently lowering fidelity. Every cost found is named in `docs/perf.md` with its number.

## Tools

- A browser runs only on the game VM, as `python tools/browser_job.py [--build] [NAME=VALUE]... <command>`; `e2e/lib/browser.cjs` `launchBrowser` is the one launch, `startSite` the one server (the Go app with the game's build), and every server binds `jobPort(offset)`. Never `npx playwright` or `playwright install`.
- The VM admits jobs by live load alone: no queue, slot, budget or exclusive job. Every job has one timeout, the hang cap `HANG_CAP_S`, never per script (`tools/test_browser_job.py`).
- `tools/shot.py` is the only way to take a frame; look at every shot you cite.
- Run jobs with Bash `run_in_background`, never inside `timeout` or another wrapper; never sleep or poll. Start a run only with 4 GB free.
- A run that is refused, fails or hits the hang cap: stop and report it with its output. Do not retry around it, switch routes, launch a browser another way, or edit the tools.
- One tool per measurement (`docs/perf.md`, Tools); a second script for the same number is deleted. A gate exits non-zero on failure and on any console error.
- `?prof=1` (the profiler; F3 toggles it), `window.__gg` (the debug and test API) and `GET /api/tick` are permanent. Any other dev switch, debug hook or A/B flag is deleted before the commit.

## Method

- Attribute before cutting: the profiler names at least 98% of the frame (`unattributed` under 2%), and `/api/tick` every phase of the tick. If it does not, fixing the profiler is the task.
- Cut the biggest named cost first, at its cause: the frame's on the client, the tick's on the server.
- Price each cut with `tools/perf_pairs.py`: alternated before/after pairs, N>=5, alternating which arm runs first, arms from separate worktrees of one base. The alternation spreads other jobs' load, never a reservation. Report means, ranges, N and each run's load; a run under heavy load is reported as one, never dropped.
- Frame times come only from the game VM or the owner's screen; name each number's machine. The arena is live and shared: a run's numbers hold for its bots and players, so compare arms only at the same `TICK_RATE` and `BOT_LEARNED`.
- A server speedup leaves the arena's rules and its tests unchanged (`app/websocket` tests green).
- Sweep every run's console; a run with unexplained errors proves nothing.
- Prove with counts and reports, not shots.
- A look or quality cost is a number for the owner to decide, never traded silently.

## Report

Commits; a before/after table in milliseconds with N beside draw calls, heap, allocation per frame, the tick's p50 and p95 and bundle size from the same runs; what is still unexplained and how large; the next three costs and what would cut each.
