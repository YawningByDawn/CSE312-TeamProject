# Performance: where the frame and the tick go

This page holds the measured state of Gobble Grove's frame and the arena's tick. The rules for perf work are in `docs/contracts/perf.md`; paths here are relative to `app/arena`.

## How these numbers are made

- **Machine:** the game VM (headless Chromium, 2D canvas on its GPU through ANGLE on Vulkan), 1600x900, DPR 1, the site as production runs it: the Go app (`site/server`) serving the game's build, its arena and bots at the default `TICK_RATE` (20 Hz). The server runs on the game VM too, so its tick is the game VM's, not production's.
- **Command:** `python tools/browser_job.py --build node e2e/perf.cjs`. A logged-in player joins, steers its creature round a 260 px circle about the screen's centre with the pointer (one turn in 4 s) and plays again on a death; 5 s warm, then 20 s measured.
- **cb** is the rAF callback: the game's CPU work in the frame, on the game's own page (no probe). **interval** is the time between frames. **tick** is `GET /api/tick` read at the end of the measured window, the client still live: the last 256 ticks.
- **profiled** is the `?prof=1` page played the same way; its report covers its last 240 frames. Its ms are its probes' as much as the game's (a probe wraps every named function): it names where the frame goes; the game's own page gives what the frame costs.

## The frame (game VM, `tools/perf_pairs.py`, N=5 a column, VM 1-minute load 0.69-1.05 before each arena run, 0.02-1.44 before each crowd run)

Every picture is baked (`art/`, `src/creatures/`): the frame places cells and tiles. The columns are the arena alone and `CROWD=40` (forty creatures round the player; how many are on screen differs run to run: 100 to 700 creature canvas calls a frame).

| measure | arena | crowd |
|---|---|---|
| cb mean ms (game's own page) | 0.50 (0.42-0.64) | 0.99 (0.79-1.27) |
| cb p95, p99, worst ms | 0.78, 0.98, 2.2 | 2.6, 4.1, 7.4 |
| frames over 16.7 ms in ~1200 | 0 | 0 |
| intervals over 20 ms in ~1200 | 0 | 0 |
| profiled cb mean ms | 1.35 (0.99-1.59) | 3.14 (1.27-4.56) |
| named by the profiler | 100% | 100% |
| canvas calls a frame (draws) | 292 (168) | 798 (378) |
| path ops, redundant state sets, reads a frame | 0.4, 13.6, 0.2 | 0.5, 35.6, 0.2 |
| heap MB (profiled) | 10.9 | 12.2 |
| allocated a frame, profiled | 82 KB | 248 KB |
| canvases alive, MB with bitmaps | 61, 61.9 MB | 60, 61.8 MB |
| GPU process busy ms a frame (the GPU proxy) | 0.82 | 1.22 |
| canvas flush to the GPU process in long windows, ms a run | 0 | 45 (7-94) |

Of the 61.9 MB: the world sheets 28.0 MB (`art/world.png` 16.8, `art/over.png` 11.2), the creature atlas 19.1 MB, the view canvas 5.8 MB at 1600x900, the tiles (each a canvas, `src/art.ts`) and the HUD's panels the rest. The map's pieces (ponds, the lake, islands, lava, ice) are baked at fewer px than the owner's 2560x1440 screen shows them.

A tile repeats from a canvas, never from an ImageBitmap: a pattern of an ImageBitmap drops the view canvas out of GPU compositing, and Chrome then paints the whole page and reads the view back about 17 times a frame (33.5 ms a frame in a crowd).

## What the long frames are (game VM, `e2e/perf.cjs` traced, N=5 a column through `tools/perf_pairs.py`, the same runs as the frame table)

A long window is a callback over 4 ms or a frame over 20 ms late (`e2e/lib/trace.cjs`). Ms a 20 s run, share of all long-window ms:

| cause | crowd | empty |
|---|---|---|
| long windows a run | 18 (3-36) | 0 |
| the canvas's flush to the GPU process | 45.0 ms, 50.5% | 0 |
| script in the rAF callback | 43.0 ms, 48.2% | 0 |
| style and layout, GC, paint and commit, other | 1.1 ms, 1.3% | 0 |
| attributed | 100% | 100% |

- **The flush** is the 2D canvas playing its recorded draws to the GPU process when the images drawn since its last flush pass about 32 MiB; a crowd frame draws from both world sheets and the creature atlas (45 MiB decoded together).
- **The page's own long callbacks** in a crowd (24 a run profiled, 154 ms of named functions): by function, `drawFood` (`ground.ts`) 26.5 ms, a creature part's `draw` (`animals.ts`) 23.3, `Fx.keep` 11.2, `View.frame` 8.0, `drawShadow` 7.3, `walk` 7.0, `Labels.place` 5.9, `lay` 5.5, `View.effects` 5.4, `View.creature` 4.4.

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

How the frame draws (`src/ground.ts`, `src/hud.ts`):

- **Culling** of the world's features (bushes, kelp, rocks, reefs, ponds, tar, lava, ice, islands, sources) is `inView`: a grid of 512-unit cells built once per list, each item in the cell of its middle, read in list order. No frame walks a whole list.
- **The world is baked** (`scripts/bake/world.ts`, `python tools/browser_job.py node scripts/bake/bake.cjs world`, a few seconds on the game VM): the ground's tiles (each wraps, each its own PNG) and every other picture of the world, as cells of two sheets and one manifest, `art/world.json`. `art/world.png` (2048x2045, 322 cells) holds what is drawn before the creatures: the map's pieces (ponds, the lake, islands, lava, ice, tar, rocks, reefs), the river and beach, the Rift, ripples, food and the places it grows. `art/over.png` (2048x1363, 487 cells) holds what is drawn with and over them: bushes, kelp fronds, glows and embers, effects, statuses, weather and the HUD's marks. A 2D canvas plays what it has recorded to the GPU process mid-frame once the images drawn since its last flush pass about 32 MiB (Chrome's pinned-image limit); `over.png` (10.7 MiB decoded) and the creature atlas (18.3 MiB) fit under it together, and `world.png` (16.0 MiB) is done with before them, so a frame flushes about once.
- **The ground is one pass** (`src/ground.ts`): the tiles as patterns, sheared a band a step along each border, then the cells placed where the map has them; the river is its cross-section cell stretched along straight pieces of its course. What moves is a cell picked by phase: embers, glows, ripples, a frond by its sway. Nothing is painted in the frame but a HUD panel whose contents changed and the evolution tree while it is open.
- **HUD panels:** the player's card and the leaderboard are canvases painted again only when what they show changes (`Panel`), placed with one draw call each.
- **Creatures are baked** (`src/animals.ts`, `src/rig.ts`): the painters in `scripts/bake/` run offline (`python tools/browser_job.py SPECIES="$(node scripts/bake/species.cjs)" node scripts/bake/bake.cjs creatures`, about 12 s on the game VM) and record each species as a tree of parts and their cells in one atlas, `src/creatures/creatures.png` (4096x1168, 19.1 MB decoded, 2.8 MB PNG) and its manifest. Each cell carries eight light overlays at a quarter resolution and red and green ring silhouettes at 0.35; a tail is a cell per 0.3 rad of bend, a serpent 18 segments laid on its head's trail, feet planted by the rig. A creature is a `setTransform` and a `drawImage` per part, its ring the same per part beneath it; nothing is drawn into another canvas.

The game's own page reads 0.0 KB allocated a frame and no GC in every run, as `performance.memory` moves in steps too coarse for one frame; the profiled page's 82 KB a frame (248 KB in a crowd) is mostly its probes' boxing. The plain figure has not been checked against a heap profile.

Bundle: `npm run build` writes 7.25 MB under `dist/assets/`: 0.49 MB of script and CSS and 6.76 MB of PNGs (the creature atlas 2.77 MB, `world.png` 2.36, `over.png` 1.19, the tiles and weather the rest). The game's own page loads `index`, the plain `main` (86 KB, 34 KB gzip), the shared `creatures` chunk with the manifests (278 KB, 64 KB gzip) and the CSS, about 376 KB; the probed `main`, `probe` and `prof` load only on `?prof=1`.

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
