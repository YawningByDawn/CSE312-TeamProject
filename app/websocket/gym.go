package websocket

import (
	"bufio"
	"encoding/binary"
	"errors"
	"io"
	"math"
	"math/rand/v2"
	"slices"
)

// The gym: a headless arena for training learned bots (policy.go) with reinforcement learning, run as fast as the CPU
// allows. It holds a full arena of rule-driven bots and an apex, and n agents among them: bots whose every choice
// comes from the trainer. The trainer (app/training/train.py) talks to it over stdin and stdout:
//
//	gym -> trainer, once:  "GYM2", n (int32), obsSize (int32)
//	gym -> trainer, each step: observations (n x obsSize float32), rewards (n float32), dones (n uint8),
//	                           episode xp so far (n float32), tiers gained this episode (n uint8)
//	trainer -> gym, each step: actions (n x 5 uint8: move, boost, skill, dive, aim)
//
// all little-endian. A step is `repeat` ticks of the arena with the agents' choices held. An agent's episode is a
// life: when it dies (or lives maxSteps steps) its done is 1, and the observation in that row is already the next
// agent's, born in its place at a tier drawn evenly from 1 to botTopTier+1, in its home biome, with a role (bots.go)
// drawn evenly too.
//
// Rewards: xp gained (what eating gives), a bonus for each tier it evolves up, more for each creature it eats and for
// the damage it does others, a little for each step it spends out of reach of a predator that is near (hidden, up a
// crag, in lava or under water: see refuged), a sting for health lost, a penalty for dying, one for standing about,
// and one for each step it lets its hunger bar fall below its role's mark while no predator is after it, each as
// GymConfig says (cmd/gym's flags; the defaults are below) and its role weighs them (roleRewards).

const (
	xpReward     = 0.25 // a step's reward for each xp gained (bots gain xp at botXP of the rate)
	hurtPenalty  = 2.0  // for losing all its health
	deathPenalty = 25.0 // for dying: about half what a life of eating earns
	tierReward   = 40.0 // for each tier it evolves up
	killReward   = 60.0 // for each creature it eats, times what that was worth (preyWorth: little for the much smaller)
	hitReward    = 10.0 // for each whole max health of others' it takes away, times what they were worth
	hideReward   = 0.2  // for each step out of reach of every predator near it
	stillPenalty = 0.1  // for each step it hardly moves, unless it is out of reach of a predator near it (hiding)
	stillStep    = 5.0  // px a step under which it hardly moved
	hungerCost   = 0.5  // for each step with an empty hunger bar, less the less far below its role's mark it is
	threatRange  = 400.0
)

// roleRewards weigh the rewards by role: what xp from food is worth against xp from creatures eaten, and the shares of
// the kill and hit rewards. Hunters are paid for hunting and little for grazing, foragers the other way round.
var roleRewards = [nRoles]struct{ food, kill, hit float64 }{
	mixed:   {food: 1, kill: 0.6, hit: 0.5},
	hunter:  {food: 0.5, kill: 1, hit: 1},
	forager: {food: 1.5, kill: 0.15, hit: 0.2},
}

// refuged says whether a predator is near c (bigger, within threatRange, and on the same side of the water's surface
// or able to see it there), and if so whether c is out of its reach: hidden under cover, on a crag it can climb and
// the predator cannot (fliers reach anything), in lava it is fireproof against and the predator is not, or under water
// with the predator above. With several near, it must be out of reach of all of them.
func (a *arena) refuged(c *creature) (threatened, safe bool) {
	safe = true
	for _, o := range a.creatures {
		if o == c || o.dead != nil || o.tier() <= c.tier() || math.Abs(o.x-c.x) > threatRange || math.Abs(o.y-c.y) > threatRange ||
			math.Hypot(o.x-c.x, o.y-c.y) > threatRange {
			continue
		}
		threatened = true
		air := o.kind().Habitat == air
		switch {
		case c.hidden:
		case c.diving && !o.diving:
		case !air && climbs(c) && !climbs(o) && (inside(a.rocks, c.x, c.y) != nil || inside(a.reefs, c.x, c.y) != nil):
		case !air && c.kind().Fireproof && !o.kind().Fireproof && inside(a.lava, c.x, c.y) != nil:
		default:
			safe = false
		}
	}
	return threatened, threatened && safe
}

// GymConfig says how to run a gym.
type GymConfig struct {
	Agents   int     // learning agents in the arena
	Seed     uint64  // for the arena's randomness
	Repeat   int     // ticks a step
	MaxSteps int     // steps before an agent's life is cut short
	Hurt     float64 // the penalty for losing all its health
	Death    float64 // the penalty for dying
	Tier     float64 // the reward for each tier it evolves up
	Hide     float64 // the reward for each step out of reach of every predator near it
	Kill     float64 // the reward for each creature eaten, times what it was worth
	Hit      float64 // the reward for each whole max health of others' taken away, times what they were worth
	Still    float64 // the penalty for each step it hardly moves without hiding
	Hunger   float64 // the penalty for each step with an empty hunger bar while no predator is near: less the nearer its role's mark
	MinTier  int     // the tiers agents are born at, counting from 0
	MaxTier  int     // and the most they may be: an agent that evolves past it ends its life (with the tier reward)
}

type agent struct {
	c                      *creature
	startXP, lastXP, hp    float64
	startTier, lastTier    int
	x, y, killWorth, dealt float64
	grazed                 float64
	steps                  int
}

// DefaultGym is the gym as cmd/gym runs it unless told otherwise.
func DefaultGym() GymConfig {
	return GymConfig{Agents: 64, Seed: 1, Repeat: 2, MaxSteps: 3000, Hurt: hurtPenalty, Death: deathPenalty, Tier: tierReward, Hide: hideReward, Kill: killReward, Hit: hitReward, Still: stillPenalty, Hunger: hungerCost,
		MinTier: 0, MaxTier: botTopTier}
}

// spawnAgent brings in an agent bot of a random tier from minT to maxT, in its home biome.
func (a *arena) spawnAgent(minT, maxT int) *creature {
	minT, maxT = max(0, minT), min(botTopTier, maxT)
	t := minT + a.rng.IntN(max(1, maxT-minT+1))
	var pool []int
	for i, s := range speciesList {
		if s.Tier == t {
			pool = append(pool, i)
		}
	}
	sp := pool[a.rng.IntN(len(pool))]
	b := &brain{heading: a.rng.Float64() * 2 * math.Pi, lifespan: math.Inf(1), agent: true, role: a.rng.IntN(nRoles)}
	c := a.add(a.botName(), sp, cumulativeXP(t), b, speciesList[sp].Home)
	c.guard = 0
	return c
}

// RunGym runs a gym until the trainer closes its input.
func RunGym(cfg GymConfig, in io.Reader, out io.Writer) error {
	a := newArena(rand.New(rand.NewPCG(cfg.Seed, 0x67796d)), 20)
	r := bufio.NewReader(in)
	w := bufio.NewWriter(out)
	n := cfg.Agents
	agents := make([]agent, n)
	born := func(i int) {
		c := a.spawnAgent(cfg.MinTier, cfg.MaxTier)
		agents[i] = agent{c: c, startXP: c.xp, lastXP: c.xp, hp: c.hp, startTier: c.tier(), lastTier: c.tier(), x: c.x, y: c.y, grazed: c.grazed}
	}
	for i := range n {
		born(i)
	}
	a.step(0.05)
	if _, err := w.WriteString("GYM2"); err != nil {
		return err
	}
	binary.Write(w, binary.LittleEndian, [2]int32{int32(n), obsSize})
	rewards := make([]float32, n)
	dones := make([]uint8, n)
	xps := make([]float32, n)
	tiers := make([]uint8, n) // gained this episode
	acts := make([]uint8, n*5)
	for {
		obs := make([]float32, 0, n*obsSize)
		for i := range agents {
			obs = append(obs, a.observe(agents[i].c)...)
		}
		for _, v := range []any{obs, rewards, dones, xps, tiers} {
			if err := binary.Write(w, binary.LittleEndian, v); err != nil {
				return err
			}
		}
		if err := w.Flush(); err != nil {
			return err
		}
		if _, err := io.ReadFull(r, acts); err != nil {
			if errors.Is(err, io.EOF) || errors.Is(err, io.ErrUnexpectedEOF) {
				return nil
			}
			return err
		}
		for i := range agents {
			ac := acts[i*5 : i*5+5]
			a.act(agents[i].c, action{move: int(ac[0]) % moveChoices, boost: ac[1] == 1, skill: ac[2] == 1, dive: ac[3] == 1, aim: int(ac[4]) % aimChoices})
		}
		for range cfg.Repeat {
			a.step(0.05)
		}
		for i := range agents {
			g := &agents[i]
			c := g.c
			g.steps++
			rw := a.reward(cfg, g)
			dones[i], xps[i], tiers[i] = 0, float32(c.xp-g.startXP), uint8(c.tier()-g.startTier)
			if c.dead != nil || g.steps >= cfg.MaxSteps || c.tier() > cfg.MaxTier {
				if c.dead != nil {
					rw -= cfg.Death
				} else {
					a.remove(c)
				}
				dones[i] = 1
				born(i)
			}
			rewards[i] = float32(rw)
		}
	}
}

// reward is what an agent earned in the step just gone (but for dying), weighed by its role, and notes where it is now.
func (a *arena) reward(cfg GymConfig, g *agent) float64 {
	c := g.c
	rr := roleRewards[c.bot.role]
	food := c.grazed - g.grazed
	rw := (food*rr.food + c.xp - g.lastXP - food) * xpReward
	rw -= cfg.Hurt * max(0, g.hp-max(0, c.hp)) / c.maxHP()
	if t := c.tier(); t > g.lastTier {
		rw += cfg.Tier * float64(t-g.lastTier)
	}
	rw += rr.kill*cfg.Kill*(c.killWorth-g.killWorth) + rr.hit*cfg.Hit*(c.dealt-g.dealt)
	threatened, safe := a.refuged(c)
	if mark := roles[c.bot.role].hungry * maxHunger; c.dead == nil && c.hunger < mark && !threatened {
		rw -= cfg.Hunger * (mark - c.hunger) / mark // hungry, with nothing after it to excuse it
	}
	if safe && c.dead == nil {
		rw += cfg.Hide
	}
	if c.dead == nil && math.Hypot(c.x-g.x, c.y-g.y) < stillStep && !(threatened && safe) {
		rw -= cfg.Still // standing about where hiding does it no good
	}
	g.x, g.y, g.killWorth, g.dealt, g.grazed = c.x, c.y, c.killWorth, c.dealt, c.grazed
	g.lastXP, g.hp, g.lastTier = c.xp, max(0, c.hp), c.tier()
	return rw
}

// LoadPolicy sets the policy learned bots use, from the trainer's JSON.
func LoadPolicy(data []byte) error {
	p, err := parsePolicy(data)
	if err == nil {
		botPolicy = p
	}
	return err
}

// LoadSmallPolicy sets the policy small learned bots use, from the trainer's JSON.
func LoadSmallPolicy(data []byte) error {
	p, err := parsePolicy(data)
	if err == nil {
		smallPolicy = p
	}
	return err
}

// EvalResult is how one kind of bot fared in an evaluation.
type EvalResult struct {
	Bots       int     `json:"bots"`                // lives counted
	XPPerMin   float64 `json:"xpPerMin"`            // xp gained a minute of life
	Lifetime   float64 `json:"lifetime"`            // seconds a life lasted, on average (lives cut short by the end count as they were)
	EatenShare float64 `json:"eatenShare"`          // the share of lives that ended in being eaten
	Kills      float64 `json:"killsPerMin"`         // creatures eaten a minute of life
	Tiers      float64 `json:"tiersGained"`         // tiers it evolved up in a life, on average
	Refuged    float64 `json:"safeWhenThreat"`      // the share of the time a predator was near that it spent out of its reach
	Threatened float64 `json:"threatShare"`         // the share of its life a predator was near
	SmallSafe  float64 `json:"smallSafeWhenThreat"` // safeWhenThreat, for the small creatures (up to climbTier) only
	Idle       float64 `json:"idleShare"`           // the share of its life it hardly moved without hiding from a predator near it
	Straight   float64 `json:"straightOnPrey"`      // with prey near, how straight it went: a second's distance made over the path it took
	Starved    float64 `json:"starvedShare"`        // the share of lives that ended in starving
	Hunger     float64 `json:"hunger"`              // its hunger bar, on average (0 to 1)
	Hungry     float64 `json:"hungryShare"`         // the share of its life its hunger bar was below a fifth
}

// preyNear says whether something c could eat is within 400 px and in sight.
func (a *arena) preyNear(c *creature) bool {
	for _, o := range a.creatures {
		if o == c || o.dead != nil || o.tier() >= c.tier() || o.hidden || o.guard > 0 || o.diving && !c.diving ||
			math.Abs(o.x-c.x) > 400 || math.Abs(o.y-c.y) > 400 || math.Hypot(o.x-c.x, o.y-c.y) > 400 {
			continue
		}
		if a.fits(c.kind().Habitat, o.x, o.y) {
			return true
		}
	}
	return false
}

// Evaluate runs an arena for secs seconds with share of its bots learned, and reports how learned and rule-driven bots
// fared: the same spawns, the same world, only who chooses differs. It reports them as "learned" and "rule", and each
// by role too ("learned hunter", "rule forager" and so on).
func Evaluate(seed uint64, share, secs float64) map[string]EvalResult {
	a := newArena(rand.New(rand.NewPCG(seed, 0x6576616c)), 20)
	a.learnedShare = share
	for _, c := range a.creatures {
		if c.bot != nil && !c.bot.apex {
			c.bot.learned = a.rng.Float64() < share
		}
	}
	type life struct {
		start, xp0  float64
		kills, tier int
		wx, wy      float64 // where its current second began
		path        float64 // how far it went in it
		prey        bool    // whether prey was near when it began
	}
	type sum struct {
		n, secs, xp, eaten, kills, tiers float64
		threatened, safe                 float64 // ticks
		smallThreatened, smallSafe       float64 // and of those, the small creatures' (up to climbTier)
		idle                             float64 // ticks it hardly moved without hiding from a predator near it
		straight, onPrey                 float64 // seconds with prey near, and the sum of how straight it went in them
		starved, hunger, hungry          float64
	}
	sums := map[string]*sum{}
	groups := func(c *creature) [2]*sum { // its kind, and its kind and role
		k := "rule"
		if c.bot.learned {
			k = "learned"
		}
		var g [2]*sum
		for i, name := range [2]string{k, k + " " + roleNames[c.bot.role]} {
			if sums[name] == nil {
				sums[name] = &sum{}
			}
			g[i] = sums[name]
		}
		return g
	}
	lives := map[*creature]life{}
	last := map[*creature][2]float64{}
	end := func(c *creature, l life) {
		for _, s := range groups(c) {
			s.n++
			s.secs += a.clock - l.start
			s.xp += (c.xp - l.xp0) / botXP // as a player would have gained it
			s.kills += float64(c.kills - l.kills)
			s.tiers += float64(c.tier() - l.tier)
			if c.dead != nil && c.dead.Cause == "eaten" {
				s.eaten++
			}
			if c.dead != nil && c.dead.Cause == "starved" {
				s.starved++
			}
		}
	}
	for tick := 1; float64(tick)*0.05 <= secs; tick++ {
		for _, c := range a.creatures {
			if _, ok := lives[c]; !ok && c.bot != nil && !c.bot.apex {
				lives[c] = life{start: a.clock, xp0: c.xp, kills: c.kills, tier: c.tier(), wx: c.x, wy: c.y, prey: a.preyNear(c)}
			}
		}
		a.step(0.05)
		for c, l := range lives {
			if c.dead != nil {
				end(c, l)
				delete(lives, c)
				continue
			}
			threatened, safe := a.refuged(c)
			moved := -1.0
			if p, ok := last[c]; ok {
				moved = math.Hypot(c.x-p[0], c.y-p[1])
				l.path += moved
			}
			last[c] = [2]float64{c.x, c.y}
			second := tick%20 == 0 // each second: how straight it went, if prey was near
			straight := -1.0
			if second && l.prey && l.path > 40 {
				straight = math.Hypot(c.x-l.wx, c.y-l.wy) / l.path
			}
			for _, s := range groups(c) {
				if moved >= 0 && moved < stillStep/2 && !(threatened && safe) {
					s.idle++
				}
				s.hunger += c.hunger / maxHunger
				if c.hunger < 0.2*maxHunger {
					s.hungry++
				}
				if straight >= 0 {
					s.onPrey++
					s.straight += straight
				}
				if threatened {
					s.threatened++
					if safe {
						s.safe++
					}
					if c.tier() <= climbTier {
						s.smallThreatened++
						if safe {
							s.smallSafe++
						}
					}
				}
			}
			if second {
				l.wx, l.wy, l.path, l.prey = c.x, c.y, 0, a.preyNear(c)
			}
			lives[c] = l
		}
	}
	keys := slices.Collect(func(yield func(*creature) bool) {
		for c := range lives {
			if !yield(c) {
				return
			}
		}
	})
	for _, c := range keys {
		end(c, lives[c])
	}
	out := map[string]EvalResult{}
	for name, s := range sums {
		if s.n == 0 || s.secs == 0 {
			continue
		}
		out[name] = EvalResult{Bots: int(s.n), XPPerMin: s.xp / s.secs * 60, Lifetime: s.secs / s.n, EatenShare: s.eaten / s.n, Kills: s.kills / s.secs * 60,
			Tiers: s.tiers / s.n, Refuged: s.safe / max(1, s.threatened), Threatened: s.threatened * 0.05 / s.secs, SmallSafe: s.smallSafe / max(1, s.smallThreatened),
			Idle: s.idle * 0.05 / s.secs, Straight: s.straight / max(1, s.onPrey), Starved: s.starved / s.n, Hunger: s.hunger * 0.05 / s.secs,
			Hungry: s.hungry * 0.05 / s.secs}
	}
	return out
}
