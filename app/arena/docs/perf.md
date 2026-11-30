# Performance: where the frame and the tick go

This page holds the measured state of Gobble Grove's frame and the arena's tick. The rules for perf work are in `docs/contracts/perf.md`; paths here are relative to `app/arena`.

## How these numbers are made

- **Machine:** the game VM (headless Chromium, 2D canvas on its GPU through ANGLE on Vulkan), 1600x900, DPR 1, the site as production runs it: the Go app (`site/server`) serving the game's build, its arena and bots at the default `TICK_RATE` (20 Hz). The server runs on the game VM too, so its tick is the game VM's, not production's.
- **Command:** `python tools/browser_job.py --build node e2e/perf.cjs`. A logged-in player joins, steers its creature round a 260 px circle about the screen's centre with the pointer (one turn in 4 s) and plays again on a death; 5 s warm, then 20 s measured.
- **cb** is the rAF callback: the game's CPU work in the frame, on the game's own page (no probe). **interval** is the time between frames. **tick** is `GET /api/tick` read at the end of the measured window, the client still live: the last 256 ticks.
- **profiled** is the `?prof=1` page played the same way; its report covers its last 240 frames. Its ms are its probes' as much as the game's (a probe wraps every named function): it names where the frame goes; the game's own page gives what the frame costs.

## The frame while playing (game VM, N=5 runs of `e2e/perf.cjs` through `tools/perf_pairs.py`, VM 1-minute load 0.65-1.0 before each)

| measure | mean (range) |
|---|---|
| cb mean ms (game's own page) | 0.63 (0.58-0.72) |
| cb p95 ms | 0.94 (0.9-1.0) |
| cb worst ms | 6.3 (4.4-7.3) |
| interval median ms (p95) | 16.70 (16.72) |
| intervals over 20 ms in ~1200 | 0 |
| profiled cb mean ms | 0.95 (0.89-1.08) |
| named by the profiler | 99.7% or more, unattributed under 0.004 ms |
| canvas draw calls a frame | 201 (150-320) |
| allocated a frame, profiled | 88 KB (84-93), 5.4 GCs (2-9) in its heap frames |
| heap MB (profiled) | 13.4 (11.8-15.5) |

## The frame in a crowd (`CROWD=40`, game VM, `tools/perf_pairs.py`: live-drawn creatures N=5, baked N=4, VM 1-minute load 0.2-2.3)

| measure | creatures drawn live | creatures baked |
|---|---|---|
| cb mean ms (p95, p99, worst) | 2.53 (6.6, 9.3, 19.6) | 1.05 (2.5, 5.0, 11.5) |
| intervals over 20 ms in ~1200 | 6 (1-14) | 3 (1-8) |
| canvas calls a frame (draw calls) | 4,184 (769) | 1,046 (195) |
| calls a frame from creatures and their outlines | 2,725 | 108 |
| redundant state sets a frame | 357 | 52 |
| heap MB (profiled) | 31.1 | 11.7 |
| allocated a frame, profiled | 578 KB | 149 KB |
| canvases and bitmaps alive, MB | 37.8, 12.1 MB | 24.3, 26.9 MB (the creature atlas 18.3 MB of it) |

## What the long frames are (game VM, `e2e/perf.cjs` traced; crowd `CROWD=40` N=10 through `tools/perf_pairs.py`, VM CPUs 9-36% busy with other jobs; empty N=3, 6-7% busy)

A long window is a callback over 4 ms or a frame over 20 ms late (`e2e/lib/trace.cjs`). Ms a 20 s run, share of all long-window ms:

| cause | crowd | empty |
|---|---|---|
| long windows a run (intervals over 20 ms) | 38.6 (11.4) | 7.7 (1.7) |
| machine stall: the GPU process's begin-frame tick 3 to 21 times its median at once | 488 ms, 85.5% | 54.6 ms, 89.7% |
| script in the rAF callback | 32.6 ms, 5.7% | 4.4 ms, 7.2% |
| no traced thread busy | 25.4 ms, 4.4% | 0 |
| the canvas's flush to the GPU process | 10.3 ms, 1.8% | 1.8 ms, 2.9% |
| the GPU process: display frame, canvas raster, other | 10.0 ms, 1.7% | 0 |
| GC on the main thread | 1.5 ms, 0.3% | 0 |
| attributed | 95.6% | 100% |

- **Machine stalls** are most of every run's long frames. In them, work of fixed cost on threads the frame does not touch (the display compositor's tick, the renderer compositor's draw) runs 5 to 20 times slower at the same instant as the page's script, and the slow script's CPU samples have the same functions in the same shares as a normal frame. No VM process uses the CPU in step with them (`vm.procs`: Chrome, the perf script and the server alone) and the VM reports no stolen time. Within a run they keep a phase of about 1 s; across runs the wall-clock phase differs. They are the VM or its host, not the page.
- **The page's own long callbacks** in a crowd are its heavy frames (5 to 15 ms profiled, 5,000 to 11,000 canvas calls and 1,100 to 1,800 draw calls): by function over the profiled page's long frames a run, `draw` (a creature part's `setTransform` and `drawImage`, `animals.ts`) 21.7 ms, `Fx.draw` 18.3, `View.frame` 17.8, scene `place` 9.0, `drawFood` 8.5, `walk` 7.0, `paintBush` 5.3 with `bake` 4.2 (bushes baked in one frame when many enter or the zoom crosses a bucket: frames to 26 ms profiled), `Hud.paintBoard` 4.9. A major GC's incremental marking with embedder tracing landed in one callback (9.2 ms of a 23.9 ms frame); the major GCs (12 to 13.5 ms) otherwise run between frames.
- **The GPU process** alone: Vulkan pipeline compiles (`VulkanCreateGraphicsPipelines`, 24 to 34 ms, a fresh browser profile each run) and display frames of 15 to 30 ms, which come in the stalls.

## The state message (`CROWD=40`, game VM, `tools/perf_pairs.py` N=5 a arm, VM 1-minute load 0.4-1.3 before each)

A state sends a food once, as it comes into the player's view, and the ids of those that leave it; a creature's species and name only as it comes into view or changes species (`app/websocket/view.go`, `seen`). Its JSON is parsed whole in `Net.connect.onmessage`; `Net.receive` builds the snapshot.

| measure | every food and name each state | sent as they change |
|---|---|---|
| bytes a message (a second) | 3,221 (63.1 KB) | 1,667 (32.6 KB) |
| `Net.connect.onmessage` ms (KB) a frame, profiled | 0.011 (6.0) | 0.008 (1.7) |
| `Net.receive` ms (KB) a frame, profiled | 0.009 (13.8) | 0.007 (2.6) |
| GCs in the profiled page's 240 frames | 17.4 (5-33) | 9.8 (6-14) |
| tick views phase p50 ms (p95) | 0.069 (0.111) | 0.064 (0.109) |

## The tick while playing (game VM, N=2 runs of `e2e/perf.cjs`, VM 1-minute load 0.33 before the second)

| measure | run 1 | run 2 |
|---|---|---|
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
| one player's view, `BenchmarkView` | 17 µs, 9 allocs, 3.4 KB; 1,138 B to a client that holds the view before, 2,595 B for a first view |

By phase, p50 ms over the last 256 of 2,000 ticks: think 0.41, upkeep 0.14, rules 0.14, move 0.04, input and views 0.00 (no players).

Where it goes (pprof, share of the tick, inclusive): the policy's forward pass (`logits`) 15%; `restockFood` counting all 8,300 food by biome 14%; `foodGrid.build` 12%; `observe` 11%; `riverDist` (every terrain and biome lookup) 10%; `decide` 9%; `contact`, the pass over every pair of creatures, 7%. A view walks every creature and food for what is near its player: 17 µs a connected player a tick.

`TestSeededArenaStepsAsItDid` digests a seeded arena's world message and 60 s of its steps with two players (every creature, food, shot and both views each tick); a server speedup leaves it as it is.

How the frame draws (`src/scene.ts`, `src/hud.ts`):

- **Culling** of the world's features (bushes, kelp, rocks, reefs, ponds, tar, lava, ice, islands, sources) is `inView`: a grid of 512-unit cells built once per list, each item in the cell of its middle, read in list order. No frame walks a whole list.
- **Still pictures are baked.** Bushes, rocks, reefs, ice and the still part of each food source are painted once into a canvas of their own at the frame's zoom bucket (device pixels a world unit, rounded up to an eighth of an octave) and placed with one `drawImage`; `Stills` keeps only what its pass placed, so their memory follows the view. What moves is drawn live over them: a charred shrub's embers, a crystal's glow, the shine on bones, a hole's ripple, a vent's smoke.
- **A food kind is one picture** at the bucket, turned and pulsing as it is placed; the ambrosia's glow is its own picture at its breathing alpha. Termites swarm live, in two fills.
- **Kelp fronds are baked:** one sheet holds a frond in each of its two colours at 17 bends, from straight to the most the sway bends it, at the frame's bucket and the size of the world's longest frond, baked only in a frame with a clump in view. A clump is its disc (one fill), 18 fronds, each one `drawImage` turned to its tip, picked by its sway, mirrored for a negative sway and scaled to its length and width, and its six seed pods (one fill). Each clump's frond angles, lengths and pods are found once.
- **HUD panels:** the player's card and the leaderboard are canvases painted again only when what they show changes (`Panel`), placed with one draw call each.
- **Creatures are baked** (`src/animals.ts`, `src/rig.ts`): the painters in `scripts/bake/` run offline (`python tools/browser_job.py SPECIES="$(node scripts/bake/species.cjs)" node scripts/bake/creatures.cjs`, about 12 s on the game VM) and record each species as a tree of parts and their cells in one atlas, `src/creatures/creatures.png` (4096x1168, 18.3 MB decoded, 2.7 MB PNG) and its manifest. Each cell carries eight light overlays at a quarter resolution and red and green ring silhouettes at 0.35; a tail is a cell per 0.3 rad of bend, a serpent 18 segments laid on its head's trail, feet planted by the rig. A creature is a `setTransform` and a `drawImage` per part, its ring the same per part beneath it; nothing is drawn into another canvas.

The frame's costs by function, the run with the most draw calls (320, at sea), profiled self ms a frame: `place` (baked pictures) 0.11 at 56 draws, `drawFood` 0.09 (53 foods: a save, transform and restore each), `drawCover` 0.08 with 140 draws, nearly all kelp, HUD bars and dials about 30 draws.

Baking costs `bake` about 0.04 ms a frame on average while playing, as features come into view, with single frames up to 1.1 ms (profiled) when many enter at once or the zoom crosses a bucket.

The game's own page reads 0.0 KB allocated a frame and no GC in every run, as `performance.memory` moves in steps too coarse for one frame; the profiled page's 88 KB a frame is mostly its probes' boxing. The plain figure has not been checked against a heap profile.

Bundle: `npm run build` writes 312 kB under `dist/assets/`, of which the game's own page loads `index`, the plain `main` (139 KB, 47 KB gzip) and the CSS, about 151 KB; the probed `main`, `probe` and `prof` load only on `?prof=1`.

## Tools

Every browser script runs on the game VM as `python tools/browser_job.py --build [NAME=VALUE]... node <script>`: `--build` puts the site at `site/` in the job's copy (`site/server`, the Go app built from `app/` as `app/Dockerfile` builds it, in a scratch copy with the caller's Go environment; `site/public/game`, the game's build), reused while `app/` is unchanged; `e2e/lib/browser.cjs` `startSite` runs it on the job's port with a fresh RSA key pair; its `login(page)` signs an RS256 JWT with the private half and sets the `authToken` cookie, so a script's player is logged in as the arena requires. Each `NAME=VALUE` is the job's environment and reaches the server (`TICK_RATE`, `BOT_LEARNED`); what the job writes under the folder (`screenshots/`, `OUT=`) comes back.

| Measurement | The one tool |
|---|---|
| Where the frame goes, by function | the profiled page, `?prof=1` (F3 on the game's page reloads into it, F3 leaves). `tools/probes.ts` builds a `?prof` copy of every src module with a probe around each named function's body; the game's own modules carry none. `src/prof` times each rAF callback as a frame segment and credits the time between probe edges to the function on top: self ms, calls, KB and canvas draw calls per function per frame, the server's messages (`Net.receive`), the work between frames (the callbacks the browser calls there, socket handlers, input listeners, timers and promise jobs, each probed under the function that set it, `Net.connect.onmessage` with its `JSON.parse`), the call tree, and `spikes`: every long timed frame (its callback's own work over 4 ms or the interval after it over 20 ms) kept whole with its self ms by function, the named work between it and the next frame, its canvas and draw calls and whether the heap shrank (a GC) since the frame before, with their ms by class and the share of the long callbacks the functions name. `__gg.prof(since)` is the report as numbers (`spikes` from frame `since`; `closed` is the next frame's number), `__gg.profText(since)` the Copy report text |
| What ran in each long frame, every thread | the Chrome trace `e2e/perf.cjs` records over the game's own measured window (`e2e/lib/trace.cjs`): each callback over 4 ms, and each interval over 20 ms from when its frame was due to when it came, split instant by instant into the main thread's class (script by what invoked it, GC, style and layout, the canvas's flush to the GPU process, paint and commit, decode), else the GPU process's main thread by class (pipeline compile, texture create or upload, canvas raster, display frame), else the display compositor, the renderer's compositor or the browser's main thread, else `unattributed`: no traced thread ran. A window in which the display compositor's begin-frame tick (the same small work every vsync, in the GPU process) ran 3 times its median or slower is a machine stall, whole: the VM or its host ran slow, not the page. Each window's wall-clock ms in its second is beside it; the VM's CPUs' busy and stolen share and its processes' CPU ms over the window are in `vm`. CrGpuMain busy is the GPU proxy: the CPU time the GPU process spends issuing work, not the GPU's execution |
| The tick, by phase | `GET /api/tick` on the app (`app/websocket/prof.go`): p50, p95 and max of the tick and of each phase over the last 256 ticks; `BenchmarkTick` in `app/websocket` for the tick alone, `BenchmarkView` for one player's view |
| The frame and the tick while playing | `e2e/perf.cjs` (`OUT=<dir>`, `CROWD=<n>`: the server brings n bots of every tier round the player at each spawn, a crowd of outlined creatures on screen): the game's own callback (mean, p95, p99, over 16.7 ms), interval (p95, p99, over 20 ms), allocation, GCs and the gaps between the socket's messages (median, p95, worst, and how many outran the view's snapshot buffer) and their bytes a message and a second (`game`), `/api/tick` under the live client (`server`), the trace's long frames and each traced thread's busy ms a frame (`traced`), the profiler's report, the VM's 1-minute load before the run and its CPUs' busy share over the traced window in `perf.json`, the report's text and the traced spikes in `perf.txt`, the trace in `trace.json.gz` (opens in Perfetto); exits 1 on a console error |
| A change priced before and after | `python tools/perf_pairs.py --pairs N --before <app/arena of the before worktree> [NAME=VALUE]...` (the jobs' environment, both arms): alternated pairs of `e2e/perf.cjs` (this folder the after arm), each run's VM load beside it, the mean, range and N per metric and arm in `screenshots/pairs/<stamp>/summary.json` |
| What a drawn thing looks like | `python tools/shot.py [--play] <query>`: the site on the game VM, a logged-in player joined with `--play`. It proves a picture did or did not change, never a count |
| Bundle size | `npm run build`, then the sizes in `dist/assets/` |
