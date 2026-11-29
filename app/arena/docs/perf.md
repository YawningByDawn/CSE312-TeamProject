# Performance: where the frame and the tick go

This page holds the measured state of Gobble Grove's frame and the arena's tick. The rules for perf work are in `docs/contracts/perf.md`; paths here are relative to `app/arena`.

## How these numbers are made

- **Machine:** the game VM (headless Chromium, 2D canvas on its GPU through ANGLE on Vulkan), 1600x900, DPR 1, the site as production runs it: the Go app (`site/server`) serving the game's build, its arena and bots at the default `TICK_RATE` (20 Hz). The server runs on the game VM too, so its tick is the game VM's, not production's.
- **Command:** `python tools/browser_job.py --build node e2e/perf.cjs`. A logged-in player joins, steers its creature round a 260 px circle about the screen's centre with the pointer (one turn in 4 s) and plays again on a death; 5 s warm, then 20 s measured.
- **cb** is the rAF callback: the game's CPU work in the frame, on the game's own page (no probe). **interval** is the time between frames. **tick** is `GET /api/tick` read at the end of the measured window, the client still live: the last 256 ticks.
- **profiled** is the `?prof=1` page played the same way; its report covers its last 240 frames. Its ms are its probes' as much as the game's (a probe wraps every named function): it names where the frame goes; the game's own page gives what the frame costs.

## The frame and the tick while playing (game VM, N=2 runs of `e2e/perf.cjs`, VM 1-minute load 0.33 before the second)

| measure | run 1 | run 2 |
|---|---|---|
| cb mean ms (game's own page) | 0.89 | 1.10 |
| cb p95 ms | 1.30 | 1.50 |
| cb worst ms | 6.6 | 6.8 |
| interval median ms (p95) | 16.70 (16.70) | 16.70 (16.70) |
| intervals over 20 ms in ~1200 | 0 | 1 |
| profiled cb mean ms (p95) | 3.14 (4.20) | 2.72 (3.90) |
| probes' own ms | 0.97 | 0.87 |
| named by the profiler | 99.9% | 100.0% |
| canvas draw calls a frame | 706 | 649 |
| heap MB (profiled) | 8.1 | 9.7 |
| server tick p50 ms (p95, max) | 2.35 (3.75, 4.59) | 2.48 (3.59, 4.81) |

The tick by phase, run 2, p50 ms: think 1.36, move 0.42, rules 0.42, upkeep 0.31, views 0.07, input 0.00. Those runs' tick rows are the server at e782b4d; the game VM has not run this page's server, whose tick alone is below.

## The tick alone (`BenchmarkTick`, AMD Ryzen 7 5800X3D, Go 1.27.4, median of N=10)

The arena as the hub starts it, seeded: 240 bots, `learnedShare` (30%) of them on the trained policy, no players.

| measure | value (range) |
|---|---|
| ns/op | 731,000 (716,000-757,000) |
| tick p50 ms (p95) | 0.76 (1.05) |
| think p50 ms | 0.44 |
| allocs/op (B/op) | 175 (33,900) |
| one player's view, `BenchmarkView` | 22 µs, 12 allocs, 9.9 KB |

By phase, p50 ms over the last 256 of 2,000 ticks: think 0.41, upkeep 0.14, rules 0.14, move 0.04, input and views 0.00 (no players).

Where it goes (pprof, share of the tick, inclusive): the policy's forward pass (`logits`) 15%; `restockFood` counting all 8,300 food by biome 14%; `foodGrid.build` 12%; `observe` 11%; `riverDist` (every terrain and biome lookup) 10%; `decide` 9%; `contact`, the pass over every pair of creatures, 7%. A view walks every creature and food for what is near its player: 22 µs a connected player a tick.

`TestSeededArenaStepsAsItDid` digests a seeded arena's world message and 60 s of its steps with two players (every creature, food, shot and both views each tick); a server speedup leaves it as it is.

The frame by function, run 2, profiled, self ms a frame: `touches` (scene.ts) 0.41 at 1,900 calls a frame, `drawCover` 0.41, `drawTerrain` 0.20, `drawFood` and `paint` (shapes.ts) next; `drawFood` and `drawCover` issue about 500 of the frame's draw calls.

The game's own page read 0.0 KB allocated a frame and no GC in either run's 1,200 frames, while the profiled page reads 240-370 KB a frame, most of it its probes' boxing. The plain figure has not been checked against a heap profile.

Bundle: `npm run build` writes 316 KB under `dist/assets/`, of which the game's own page loads `index`, the plain `main` (136 KB) and the CSS, about 148 KB; the probed `main`, `probe` and `prof` load only on `?prof=1`.

## Tools

Every browser script runs on the game VM as `python tools/browser_job.py --build [NAME=VALUE]... node <script>`: `--build` puts the site at `site/` in the job's copy (`site/server`, the Go app built from `app/` as `app/Dockerfile` builds it, in a scratch copy with the caller's Go environment; `site/public/game`, the game's build), reused while `app/` is unchanged; `e2e/lib/browser.cjs` `startSite` runs it on the job's port with a fresh RSA key pair; its `login(page)` signs an RS256 JWT with the private half and sets the `authToken` cookie, so a script's player is logged in as the arena requires. Each `NAME=VALUE` is the job's environment and reaches the server (`TICK_RATE`, `BOT_LEARNED`); what the job writes under the folder (`screenshots/`, `OUT=`) comes back.

| Measurement | The one tool |
|---|---|
| Where the frame goes, by function | the profiled page, `?prof=1` (F3 on the game's page reloads into it, F3 leaves). `tools/probes.ts` builds a `?prof` copy of every src module with a probe around each named function's body; the game's own modules carry none. `src/prof` times each rAF callback as a frame segment and credits the time between probe edges to the function on top: self ms, calls, KB and canvas draw calls per function per frame, the server's messages (`Net.receive`), the work between frames, the call tree. `__gg.prof()` is the report as numbers, `__gg.profText()` the Copy report text |
| The tick, by phase | `GET /api/tick` on the app (`app/websocket/prof.go`): p50, p95 and max of the tick and of each phase over the last 256 ticks; `BenchmarkTick` in `app/websocket` for the tick alone, `BenchmarkView` for one player's view |
| The frame and the tick while playing | `e2e/perf.cjs` (`OUT=<dir>`): the game's own callback, interval, allocation and GCs (`game`), `/api/tick` under the live client (`server`), the profiler's report and the VM's 1-minute load before the run in `perf.json`, the report's text in `perf.txt`; exits 1 on a console error |
| A change priced before and after | `python tools/perf_pairs.py --pairs N --before <app/arena of the before worktree>`: alternated pairs of `e2e/perf.cjs` (this folder the after arm), each run's VM load beside it, the mean, range and N per metric and arm in `screenshots/pairs/<stamp>/summary.json` |
| What a drawn thing looks like | `python tools/shot.py [--play] <query>`: the site on the game VM, a logged-in player joined with `--play`. It proves a picture did or did not change, never a count |
| Bundle size | `npm run build`, then the sizes in `dist/assets/` |
