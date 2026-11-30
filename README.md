# CSE312-TeamProject

Deployed at: https://your-domain.com

## Run locally

```
docker compose up
```

Then open http://localhost:8080. No `.env` is needed; `compose.yaml` has defaults.

## Game

This branch (`backup-game`) serves **Gobble Grove**, a multiplayer "eat and evolve" arena game, instead of Hungry God Inc. (whose code stays in `app/game`, unbuilt). The client lives in `app/arena` (TypeScript, Vite, Canvas 2D); the app image builds it in a Node stage and serves the build at the site's root, `/`, after every other route. The game itself runs on the server, in the app's websocket hub (`app/websocket`: `arena.go`, `species.go`, `ability.go`, `bots.go`, `view.go`).

How it plays: everyone shares one world (20000 × 16000), topped up with bots, split into five biomes, each with its own ground, terrain, food and creatures: the Fernlands (meadow) in the middle, Mirewood (swamp, tar pits and murky ponds) to the west, the Ashen Peaks (volcano) along the north, Frostmarch (tundra) along the south, and the sea to the east, with islands, kelp and reefs. Lava in the Ashen Peaks burns anything that is not fireproof or flying, so fireproof creatures can hide in it; ice in Frostmarch sends everyone sliding except the creatures born there. You start as a millipede. Food and anything smaller you catch give xp, and with enough of it you choose what to evolve into: 48 species over 11 tiers, prehistoric up to tier 7 and mythical above, splitting into land, sea (through the Devil Frog) and air (through the Meganeura) lines, up to Jormungandr, the Phoenix and the Frost Wyrm. The menu's "See the evolution tree" (or T in game) shows it all, tinted by each species' home biome: in game it draws your path so far and lights what you can still become, and hovering or tapping a species lights its whole line and shows its details. Once a tier, instead of evolving, you can stay as you are for a stat point, which raises your bite (+15%), skill (+12%), max HP (+20%), regen (+30% healing, starting 0.3 s sooner after a hurt) or speed (+5%) by a level, up to 5 each (Z, X, C, B, V, or the + on the upgrade bars at the bottom left, which light up while you have points); the bar then starts again from nothing, and the next offer is only to evolve (evolving starts it from nothing too: no xp carries over). The top tier earns no stat points.

Some ground is safe for some creatures only. Rocks on land and coral reefs at sea are too steep for anything above tier 4: small creatures can get onto them and big ones are pushed back to the edge (fliers can still reach you). Tar pits bog big creatures down while small ones skitter across. Islands are land out at sea, where sea creatures are stranded. Each biome grows its own loose food (berries, mushrooms, eggs in the meadow; fernheads in the swamp; emberberries in the volcano; frostberries and pinecones in the tundra; krill, clams, fish at sea), and food sources keep growing their own: ginkgo trees drop nuts, termite mounds swarm, nests lay eggs, the meat on the bones of fallen giants grows back, ponds grow lilies, fishing holes in the tundra ice give fish, and vents in the sea feed shrimp. Now and then a glowing starfruit ripens somewhere on land, worth 60 xp to anyone.

Fights are health (HP) against bites (ATK); each species has its own, tanks more health and a weaker bite, hunters the other way. Anything a tier or more above you bites you when it touches you, but no single bite takes more than half your health, nor a skill more than 35%: a bitten creature is thrown clear, runs faster for a second, and bites back, so it has a chance to get away, and health only grows back a few seconds after the last hurt. A bigger creature's tail is its weak spot: touching it bites it for half as much again, and it cannot bite you back from there. The same goes for one of your own tier: at its tail you bite it without a boost (elsewhere, only a boost bites one your size). A boost (click or Space) dashes and bites a creature your size, or a bigger one (less, the bigger it is). Every species also has a skill (right-click, E or Shift) with a cooldown: a charge, a stomp that throws back everything near, a pull that drags it in, or a spit that flies; skills hurt bigger creatures less too, and grow with their level: stomps and pulls reach further (and from level 3 a stomp dazes), charges run longer and go through more creatures, and spits fly bigger and further, three at a time from level 3 and five at level 5, fanned out to hit a crowd: a volley hits any one creature only once. Skills also do what their names say (`app/websocket/status.go`): fire burns, venom poisons, claws and teeth make wounds bleed (burning, poison and bleeding hurt for a few seconds, stop health growing back, and count as the caster's kill; water puts out a fire, and the fireproof never burn), ink blinds (a blinded player's screen goes dark but for a small round about them, and a blinded bot loses sight of its prey), frost chills and from level 3 freezes, a gaze turns to stone, lightning shocks, a constrictor squeezes (a frozen, stony, shocked or squeezed creature cannot move, bite, boost or use its skill, and cannot be stopped again for a moment after), a roar frightens (bites at half strength, and bots run), and a quake dazes. Effects last longer the higher the skill's level and less long on bigger creatures; they show on the creature, and your own as chips over your bars. Stomps' shockwaves, cracks and dents and pulls' vortices are drawn on the ground, under the creatures. A bite or skill that empties a creature's health eats it, whichever is bigger.

Every species has a home biome (the evolve choices and the tree show it). Away from it you stop healing, and after 8 seconds you waste away, losing 1.5% of your health a second until you are back; a warning and an arrow by your creature point the way home. Evolving gives you 30 seconds to find your new home. Bots keep to their homes and head back when they stray.

In the middle of the Fernlands lies the Titan's Rift, a ring of violet stone veined with gold. It is home to every mythical creature (tier 8 and up) as well as its own biome, and the only place ambrosia grows, loose and round its crystals: the richest food there is, which only the mythical tiers can eat. A mythical creature that eats another in the Rift gains half as much again. Eating something much smaller pays little anywhere (half the xp and food three tiers down, a quarter four or more), so the big ones have every reason to feed and fight in the Rift rather than hunt the small, who in turn waste away there.

A river runs from a lake in the middle of the Rift east through the Fernlands to the sea, so sea creatures can swim to the Rift: it is the sea's water (home to sea creatures, full pace for them), land creatures wade across it slowly, and ambrosia grows in the lake as well as round it.

The server always has an apex: the mythical creature with the most xp, crowned on the leaderboard and over its name. From the start there is an apex bot of the top tier (Cinderking the Phoenix, Rimefang the Frost Wyrm or Worldcoil the Jormungandr), upgraded like a strong player (bite and skill 3, max HP 4, regen 3, speed 1), that keeps to the Rift and hunts whatever comes in; when it dies another comes 90 seconds later, and a player who outgrows it takes the crown. The Rift takes on its apex's nature, to its advantage: a fire-born or Ashen Peaks apex makes it an inferno that burns anything on the ground that is not fireproof (2% of its health a second); a Frostmarch apex a blizzard that turns it to ice, where all but Frostmarch's own slide; a sea apex floods it, so sea creatures swim it and land ones wade; a Mirewood apex makes it a bog that slows all but Mirewood's own; and a Fernlands apex brings a storm whose gale drags everything on the ground round the Rift. Fliers are above all of it. The Rift's ground, rim, weather and minimap colour change with it, and a toast names each new apex. (`app/websocket/apex.go`, `river.go`)

Sea and amphibious creatures can dive while in water (Q, or the Dive button on a touch screen). Under the water nothing on the surface can see, bite or hit you, and you cannot bite or use your skill on anything up there either; divers fight each other as usual. Your breath (the DIVE dial) lasts 10 seconds for a sea creature and 6 for an amphibious one, and you come up when it runs out or you leave the water; it fills again at the surface, and you can dive again 4 seconds after coming up (the dial refills as you wait), so you cannot bob up and down to dodge. Others see only ripples where a diver is, and bots dive to get away. While you play, creatures that can eat you are outlined red and ones you can eat green.

Anyone can play: the menu's "Play as guest" plays without an account, under a made-up name like `Guest4821` (usernames are lower case, so no account can have one). Logging in or registering (the menu posts to the auth service's `/register` and `/login`) plays under your username; `/api/me` names who is logged in, `null` for nobody. The game opens the app's `/ws` socket with the login cookie, or as a guest with `?guest=<key>`, a random 32-hex-digit key the tab keeps, so a guest who reconnects gets the same name and creature back. Its messages are JSON:

- To the hub: `{"type":"input","dx":..,"dy":..}` (where to steer, each in [-1, 1]), `{"type":"spawn"}` (start a new creature, when you have none), `{"type":"boost"}`, `{"type":"ability"}`, `{"type":"dive"}` (under the water, or back up), `{"type":"evolve","to":<species>}` (one your offer lists, or -1 to stay for a stat point, once a tier), `{"type":"upgrade","stat":"bite"|"ability"|"health"|"regen"|"speed"}`. The lobby messages (`host`, `search`, `join`, `leave`, `start`) and the `game` relay still work as on main; the arena does not use them.
- From the hub: `hello` once per connection (the name you play under), `world` (the map: size, coastline, ponds, ferns, kelp, islands, tar pits, rocks, reefs and food sources; the species tree, food kinds, xp needs and tick rate), then a `state` each tick: your own numbers in `me` (`null` before your first spawn; `offer` lists what you may evolve into, and `stay` says whether you may still stay at this tier for a stat point; `status` your status effects with the seconds left of each, `away` the seconds you have been out of your home biome and `grace` how long you may be before wasting away, and `oxygen`, `diving`, `canDive` and `diveCd` for diving; `alive: false` with who ate you after a death), and the creatures (`c`), food (`f`), shots (`p`) and what was eaten (`e`) near you, plus the leaderboard (`lb`). `kicked` when a newer tab takes the player over.

Creatures are drawn procedurally on the canvas (`app/arena/src/animals.ts`, `beasts.ts`, `shapes.ts`), lit from the top left with a gloss on round parts. Each one on screen has a rig: a chain of joints trailing its hip, each a fixed distance behind the last and bending only so far from it (the distance and angle constraints of argonaut's procedural animation, github.com/argonautcode/animal-proc-anim), so tails, serpent bodies and tentacles follow the path it took, and serpents slither, with S-shaped bends fixed to the ground that run back down the body as they go; walkers' feet stay planted and step in a diagonal gait; and they breathe and blink.

The arena keeps its food in a spatial hash (`app/websocket/grid.go`): a grid of 256 px cells rebuilt each step, so grazing and the bots' search for food look only at the cells about each creature rather than at all of the food. On the full map (240 creatures, about 6,000 food) that took a step from 5 ms to 1 ms.

### Learned bots (offline reinforcement learning)

Bots are steered by a small neural network trained offline with reinforcement learning, or by the rule-driven brain. `BOT_LEARNED` (in `.env`, 0 to 1, default 1.0: every bot) is the share of new bots that are learned; set it to 0 to turn them off and bring back the rule-driven ones, or anything between for a mix. A server tick takes about 4.7 ms with every bot learned, against 1.5 ms with rule-driven ones. The rule-driven ones (and the apex bot, which is always one) go only for food they can reach, not food up a crag too high for them, and a wandering one that would walk out of its home or into the map's edge heads for somewhere else at home instead, so a corner of it does not trap it: big ones used to stand for good pressing against a rock with food on it, and tundra ones to pace along the south edge.

Every bot has a role, drawn evenly when it spawns (`bots.go`): **hunters** start after prey from 1.6 times as far off and keep after it longer, roam at full speed and graze only what is right by them unless hungry; **foragers** graze, run and hide, chase only what is close, and when hungry nothing at all; **mixed** bots do some of both. Each counts as hungry below its own share of a full hunger bar (hunters 20%, mixed 35%, foragers 50%) and then eats before anything but running. Learned bots see their role and were trained with rewards to match. The apex bot is a hunter.

- **What a bot sees and does** (`app/websocket/policy.go`): 122 numbers: itself (tier, health, hunger, whether its skill and boost are ready, habitat, whether it is in water, away from home or hidden), the 6 nearest creatures it can sense (where they are from it, how far, how much bigger or smaller, whether they could eat it or it them, whether they face it, their health), the 4 nearest food it can eat, which of 8 ways lead somewhere it cannot go, into lava, or out of its home, the nearest refuge it could get to (ferns or kelp it fits under, a pond for an amphibious one, a rock or reef it can climb, lava if it is fireproof) and whether it is safe on a crag or in lava now, its diving (whether it can, is under, its breath), and, so it knows it can hurt its own tier and bigger ones too, where the nearest creatures' tails are, whether they are of its own tier, how much of their health a tail bite would take, its own skill (which kind, how hard it hits for its size, how far a stomp or pull reaches), and its role. Every 0.1 s it chooses, together, one of 8 ways to go or to stop, whether to boost, whether to use its skill, whether to be under the water, and what to aim for: its own way (the first choice), or straight at the nearest prey (leading it a little), to the nearest food it can reach, straight away from the nearest predator, or to the nearest refuge. With only 8 ways, a bot after prey at an angle between two of them could only zigzag; aiming goes straight there. The network is two tanh layers of 64 with logits for each choice. The server takes the aim the network likes best and samples the other choices from their softmax at a temperature of 0.5 (the trainer samples everything at 1): sampled, a bot torn between prey and food flipped its aim on nearly half its choices and zigzagged between them. Bots still choose what to evolve into the old way.
- **Where it trains** (`app/websocket/gym.go`, `app/cmd/gym`): a headless arena with the real game code, full of rule bots and an apex, with 64 agents among them whose choices come from the trainer over stdin/stdout. A step is 0.1 s of game. An agent's episode is one life; when it dies another is born in its place at a random tier, in its home biome. Each agent gets a role, drawn evenly. The reward is xp gained, 40 for each tier climbed, 60 for each creature eaten and 10 for each whole max health bitten off others on the way (less for much smaller prey, as the game gives), 0.2 a step for being out of reach of a nearby predator, and penalties for health lost, for dying (25), for standing still (0.1 a step) unless it is hiding from a predator near it, and for letting its hunger bar fall below its role's mark while no predator is near (up to 0.5 a step, the further below the more). The role weighs them (`roleRewards`): a hunter's xp from food counts half and it gets the whole kill and damage rewards; a mixed bot's food counts in full, with 60% of the kill reward and half the damage reward; a forager's food counts one and a half times, with 15% of the kill reward and a fifth of the damage reward.
- **Learning from the rule-driven bots first** (`app/websocket/demos.go`, `app/training/clone.py`): `gym -demos` records, every 0.1 s, what rule-driven bots of every role saw and chose in the learned bots' terms (the nearest of the 8 ways they steered or staying put, boosting, the skill, being under water, and what they were after as an aim: prey when chasing, food when grazing, cover or away when fleeing), and `clone.py` trains the network to choose the same (behaviour cloning), the moments a predator was near counting four times. That gives the learned bots the rule bots' habits, hiding among them, as a starting point.
- **How it learns** (`app/training/train.py`): PPO with one network shared by every agent (parameter sharing: they learn from each other's lives and play against each other and the rule bots), a separate value network, GAE, three gyms at once on a CPU. It writes the network as JSON in the form `policy.go` reads, with a few sample outputs that a Go test checks the server computes the same. `--init` trains on from a checkpoint, widening it if the observation or the choices have grown since (the new inputs start at zero, so what was learned is kept). `--demos` keeps imitating the recordings as it goes, with a weight that fades over the run, so what was copied is not forgotten at once.

To train and build a new policy into the server:

```bash
cd app
python3 -m venv .venv && .venv/bin/pip install -r training/requirements.txt
go build -o training/gym ./cmd/gym
./training/gym -demos demos.bin -samples 600000
.venv/bin/python training/clone.py demos.bin --epochs 40 --out training/clone
.venv/bin/python training/train.py --minutes 30 --init training/clone/checkpoint.pt --demos demos.bin
.venv/bin/python training/plot.py
./training/gym -eval -policy training/runs/policy.json -secs 600
cp training/runs/policy.json training/runs/policy_check.json websocket/
# a small creatures' policy: train with --maxtier 3 into another --out, then copy its policy.json and policy_check.json to websocket/policy_small.json and policy_small_check.json
```

`-eval` runs the arena with half its bots learned (with `-policy` and `-small` to try policies not yet built in, and `-temp` to sample their choices at another temperature) and prints, for learned and rule bots alike and for each role of them, xp a minute, how long a life lasts, the share eaten, kills a minute, tiers gained a life, how much of a life a predator is near and how much of that time it is out of reach, how much it stands still, how straight it goes while prey is near (each second, the distance it made over the path it took), the share of lives that end in starving (bots at the end of their lifespan die of age, not hunger), its hunger bar on average, and how much of its life the bar is below a fifth. PyTorch for the CPU only is enough: `pip install torch --index-url https://download.pytorch.org/whl/cpu`.

The built-in policies came from eleven rounds of training on 4 CPU cores (about 19,000 decisions a second), each going on from the last:

1. 35 minutes (39.5 million decisions) with a light death penalty (3) and no tier bonus: the bots fed as fast as the rule-driven ones but died far more, since the reward paid much more for eating than it cost to die.
2. 30 minutes (32.8 million) with the rewards now in `gym.go`: dying costs 25, losing all its health 2, each tier evolved up earns 15, and lives last up to 300 s. Longer lives and fewer deaths for a little xp.
3. 30 minutes (33.7 million) with the refuge and diving numbers and the dive choice added.
4. 30 minutes (36.8 million) with a reward for each step out of reach of every predator within 400 px (hidden, up a crag, in lava, under water: `refuged` in `gym.go`).
5. 40 minutes each for two networks side by side, with that reward raised to 0.2: the main one on all tiers (`policy.json`) and the small creatures' own on lives born at tiers 1 to 4 that end when they evolve past it (`--maxtier 3`, `policy_small.json`, which steers learned bots while they are small enough to hide and climb). They gained as much xp as the rule-driven bots, but no reward had taught them to hide: small ones were out of reach for 8% of the time a predator was near, against 34%. Hiding needs a run of right choices (go to the nearest fern, get well under it, stop) before its reward comes, and with predators rarely near, trial and error seldom stumbled on it.
6. Behaviour cloning, then PPO: both networks were first taught to copy the rule-driven bots (40 epochs over 400,000 recorded decisions of small bots and 600,000 of all tiers; they then chose the rule bots' way 67-71% of the time, 56-57% with a predator near), which on its own gave hiding (18%) but less xp (262-274 a minute), then trained 35 minutes each with PPO (32 million decisions each) while imitating the recordings less and less (`--demos`, weight 0.5 fading to 0.05):

7. 35 minutes each (30 million decisions each), with tails, same tier and their own skill added to what they see, the tier reward raised to 40, 20 for each kill, a penalty for standing still without hiding, and a light imitation fading to nothing. This round came with a change to the game: same-tier tail bites (see above), which made every fight deadlier, the rule-driven bots' too.
8. 35 minutes each (29 million decisions each) from run 7, with kills paying 60 and a new reward of 10 for each whole max health taken from others (so every bite on the way to a kill counts). They hunted hard, two and a half times as often as the rule-driven bots, but died far more: 45% of their lives ended eaten, and with every bot learned 53%. Built in.
9. The same from run 7, with kills paying 35 and damage 5: about as many kills as the rule-driven bots, and lives nearly as long as run 7's. Not built in (`-kill 35 -hit 5` to train it again).
10. 35 minutes each (22 million decisions each) from run 8, with roles, the aim choice and the hunger penalty added, imitating new recordings of rule-driven bots of every role (weight 0.5 fading to nothing). Run 8 went only 0.72 as straight as it could with prey near (rule-driven bots 0.86) and starved in 1.1% of its lives. Aiming made the small creatures hide far better (out of reach 45-51% of the time a predator was near, against 13%), and with the server taking the best aim, they go 0.82-0.83 as straight with prey near and 0.90 while chasing (rule-driven bots 0.94). The roles came out as meant: hunters kill most and forage least, foragers the other way round.
11. 90 minutes each (60 million decisions for the main network, 64 million for the small creatures') from run 10, with no imitation and half the entropy bonus (`--entropy 0.005 --lr 2e-4 --init`). Both networks' reward a life rose for the first half and then levelled off (the main one's 190, 208, 224, 213, 217 by fifths of the run; the small creatures' 150, 158, 162, 165, 164), so more of the same training would now add little. Its bots kill a quarter to a third more often than run 10's (hunters 0.51-0.58 a minute, against 0.35-0.37), gain 12-16% more xp a minute, climb more tiers, stand still half as much and chase as straight, and in games with rule-driven bots are eaten no more often; it is the rule-driven bots around them that are eaten more. With every bot learned, the harder hunting falls on the learned bots themselves: 53% of lives end eaten (run 10: 46%), lives are shorter (87 s, against 95 s) and small creatures are out of reach less often (45%, against 51%). Starving stays rare (1-2% of lives). Built in.

![learning curve, main network](app/training/learning_curve.png)

![learning curve, small creatures' network](app/training/learning_curve_small.png)

Against the rule-driven bots, in two 10-minute games with half the bots learned (`-eval`, seeds 7 and 8; every bot also has its usual 90-270 s lifespan). The rule-driven rows are from the same games as the learned ones above them, so compare down to the next rule row:

| | xp a minute | life (s) | lives that end eaten | kills a minute | tiers gained a life | standing still | small creatures out of reach when a predator is near |
|---|---|---|---|---|---|---|---|
| learned, run 1 | 351, 355 | 78, 87 | 57%, 50% | | 0.65, 0.65 | | |
| learned, run 2 | 331, 333 | 88, 92 | 49%, 43% | | 0.64, 0.68 | | |
| learned, run 3 | 329, 330 | 103, 97 | 40%, 39% | | 0.82, 0.77 | | 6%, 6% (all) |
| learned, run 4 | 339, 332 | 107, 115 | 31%, 25% | | 0.92, 0.95 | | 6%, 7% |
| learned, run 5 | 346, 354 | 113, 112 | 25%, 23% | | 0.99, 0.95 | | 7%, 8% |
| cloned only | 274, 262 | 113, 123 | 22%, 20% | | 0.87, 0.85 | | 18%, 18% |
| learned, run 6: cloned, then PPO | 398, 387 | 128, 130 | 14%, 13% | 0.04 | 1.32, 1.25 | 7.7% | 18%, 21% |
| rule-driven | 353, 366 | 139, 141 | 16%, 15% | 0.10 | 1.34, 1.41 | 12.5% | 35%, 35% |
| learned, run 7 (same-tier tail bites) | 502, 508 | 123, 119 | 17%, 19% | 0.08, 0.11 | 1.53, 1.41 | 5.4%, 6.0% | 14%, 14% |
| rule-driven (same-tier tail bites) | 373, 379 | 119, 118 | 27%, 34% | 0.15, 0.15 | 1.22, 1.22 | 10.8%, 10.9% | 33%, 34% |
| learned, run 8: kills 60, damage 10 | 543, 543 | 100, 95 | 45%, 46% | 0.38, 0.41 | 1.40, 1.26 | 3.3%, 3.5% | 15%, 13% |
| rule-driven | 400, 388 | 104, 107 | 44%, 48% | 0.16, 0.17 | 1.13, 1.19 | 8.5%, 8.7% | 36%, 34% |
| learned, run 9: kills 35, damage 5 | 513, 509 | 111, 115 | 25%, 24% | 0.14, 0.15 | 1.39, 1.39 | 5.5%, 5.5% | 15%, 15% |
| rule-driven | 382, 380 | 118, 114 | 35%, 32% | 0.18, 0.14 | 1.18, 1.21 | 10.4%, 11.1% | 36%, 35% |
| learned, run 10: roles, aim, hunger | 573, 566 | 98, 102 | 42%, 42% | 0.30, 0.30 | 1.34, 1.33 | 1.7%, 1.9% | 45%, 51% |
| rule-driven (with roles; rocks and edges fixed) | 388, 374 | 108, 108 | 38%, 38% | 0.18, 0.16 | 1.10, 1.02 | 1.9%, 2.0% | 35%, 35% |
| learned, run 11 (built in): run 10 trained 90 minutes more | 651, 632 | 101, 101 | 41%, 39% | 0.39, 0.37 | 1.49, 1.44 | 0.8%, 1.1% | 46%, 51% |
| rule-driven | 372, 374 | 103, 101 | 45%, 45% | 0.13, 0.13 | 0.98, 0.94 | 1.8%, 1.9% | 32%, 35% |

Run 11 by role, in the same two games (the rule-driven bots' roles beside them):

| | xp a minute | life (s) | lives that end eaten | kills a minute | starved | hunger bar, on average |
|---|---|---|---|---|---|---|
| learned hunters | 606, 594 | 89, 97 | 48%, 41% | 0.51, 0.58 | 2.9%, 1.3% | 93%, 90% |
| learned mixed | 648, 626 | 98, 99 | 40%, 40% | 0.38, 0.36 | 0.5%, 0% | 96%, 94% |
| learned foragers | 690, 672 | 115, 107 | 36%, 37% | 0.31, 0.19 | 0%, 0.4% | 97%, 97% |
| rule-driven hunters | 301, 307 | 103, 101 | 48%, 46% | 0.18, 0.12 | 0%, 0% | 96%, 96% |
| rule-driven mixed | 401, 398 | 101, 98 | 46%, 50% | 0.12, 0.16 | 0%, 0% | 98%, 97% |
| rule-driven foragers | 407, 415 | 105, 105 | 40%, 39% | 0.09, 0.11 | 0%, 0% | 98%, 98% |

Starting from a copy of the rule-driven bots and then improving on it (run 6) did what five rounds of reinforcement learning alone could not, and run 7's rewards for tiers and kills and against standing about pushed further: the learned bots now gain a third more xp a minute than the rule-driven ones, climb more tiers, stand about half as much, and end eaten less often. They kill two to three times as often as run 6 did, though still less than the rule-driven bots, and hide less than run 6. Paying more for kills (runs 8 and 9) made them hunt: run 8 kills more than twice as often as the rule-driven bots and gains the most xp a minute of any round, at the cost of shorter lives and dying nearly as often as the rule-driven bots, while run 9 kills about as often as the rule-driven bots and is eaten less. Run 10, with roles and aiming, gained more xp than any round before it, is eaten less than run 8, hides better than the rule-driven bots, and kills less than run 8 overall, since only its hunters are paid as run 8 was. Its hunters still starve now and then (up to 3% of their lives), since they are paid only half for food and their hunger mark is low. Run 11, run 10 trained three times as long, hunts about as often as run 8 while being eaten less, and gains the most xp of any round.

With every bot learned (the default), a 10-minute game gives 618 xp a minute, 87 s lives, 53% of lives eaten, 0.37 kills a minute, 1.23 tiers a life and 1% standing still (run 7: 484, 121 s, 17%, 0.09, 1.45, 5%; run 8: 541, 92 s, 53%, 0.35, 1.33, 3%; run 9: 486, 117 s, 24%, 0.13, 1.41, 5%; run 10: 555, 95 s, 46%, 0.30, 1.27, 2%); with every bot rule-driven (before the fixes for rocks and the map's edge, and before roles), 366, 115 s, 35%, 0.18, 1.09 and 14%.

The hub steps the arena `TICK_RATE` times a second (20 by default); the client draws a little in the past, between two states, so movement stays smooth.

To work on the client alone, with the stack running (`docker compose up`) for logging in and the socket:

```
cd app/arena
npm ci
npm run dev
```

Then open http://127.0.0.1:5173; the dev server forwards `/ws`, `/api`, `/login`, `/register` and `/logout` to http://localhost:8080. The server's tests: `cd app && go mod tidy && go test ./...` (the repo leaves `go.sum` out; the Dockerfile tidies too).

## Deploy (Ubuntu server)

Host nginx terminates HTTPS and forwards to the compose stack on `127.0.0.1:8080`. Its config is `deploy/host-nginx.conf`.

1. Point a DNS A record for your domain at the server's IP.
2. Install Docker, nginx and Certbot:
   ```
   curl -fsSL https://get.docker.com | sudo sh
   sudo apt install -y nginx certbot
   ```
3. Clone the repo, then create `.env` from `.env.example` with real passwords and `HTTP_BIND=127.0.0.1:8080` (keeps port 8080 off the internet).
4. Get a certificate. Certbot briefly stops nginx to use port 80, and renews the same way automatically:
   ```
   sudo certbot certonly --standalone -d your-domain.com \
     --pre-hook "systemctl stop nginx" --post-hook "systemctl start nginx"
   ```
5. Install the host nginx config, replacing `your-domain.com` with your domain:
   ```
   sudo cp deploy/host-nginx.conf /etc/nginx/sites-available/webproject
   sudo sed -i 's/your-domain.com/YOUR_DOMAIN/g' /etc/nginx/sites-available/webproject
   sudo ln -s /etc/nginx/sites-available/webproject /etc/nginx/sites-enabled/
   sudo rm /etc/nginx/sites-enabled/default
   sudo nginx -t && sudo systemctl reload nginx
   ```
6. Link the deploy command once, from the repo's folder, then run it from anywhere to start the app and to redeploy after pushing changes: `deploy io` deploys Gobble Grove (the `backup-game` branch), and `deploy` deploys Hungry God Inc. (`main`):
   ```
   chmod +x deploy/deploy.sh
   sudo ln -sf "$PWD/deploy/deploy.sh" /usr/local/bin/deploy
   deploy
   ```
