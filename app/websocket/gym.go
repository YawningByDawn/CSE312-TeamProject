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
//	gym -> trainer, once:  "GYM1", n (int32), obsSize (int32)
//	gym -> trainer, each step: observations (n x obsSize float32), rewards (n float32), dones (n uint8),
//	                           episode xp so far (n float32), tiers gained this episode (n uint8)
//	trainer -> gym, each step: actions (n x 4 uint8: move, boost, skill, dive)
//
// all little-endian. A step is `repeat` ticks of the arena with the agents' choices held. An agent's episode is a
// life: when it dies (or lives maxSteps steps) its done is 1, and the observation in that row is already the next
// agent's, born in its place at a tier drawn evenly from 1 to botTopTier+1, in its home biome.
//
// Rewards: xp gained (what eating gives), a bonus for each tier it evolves up, a little for each step it spends out
// of reach of a predator that is near (hidden, up a crag, in lava or under water: see refuged), a sting for health
// lost, and a penalty for dying, each as GymConfig says (cmd/gym's flags; the defaults are below).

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
	threatRange  = 400.0
)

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
	MinTier  int     // the tiers agents are born at, counting from 0
	MaxTier  int     // and the most they may be: an agent that evolves past it ends its life (with the tier reward)
}

type agent struct {
	c                      *creature
	startXP, lastXP, hp    float64
	startTier, lastTier    int
	x, y, killWorth, dealt float64
	steps                  int
}

// DefaultGym is the gym as cmd/gym runs it unless told otherwise.
func DefaultGym() GymConfig {
	return GymConfig{Agents: 64, Seed: 1, Repeat: 2, MaxSteps: 3000, Hurt: hurtPenalty, Death: deathPenalty, Tier: tierReward, Hide: hideReward, Kill: killReward, Hit: hitReward, Still: stillPenalty,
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
	b := &brain{heading: a.rng.Float64() * 2 * math.Pi, lifespan: math.Inf(1), agent: true}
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
		agents[i] = agent{c: c, startXP: c.xp, lastXP: c.xp, hp: c.hp, startTier: c.tier(), lastTier: c.tier(), x: c.x, y: c.y}
	}
	for i := range n {
		born(i)
	}
	a.step(0.05)
	if _, err := w.WriteString("GYM1"); err != nil {
		return err
	}
	binary.Write(w, binary.LittleEndian, [2]int32{int32(n), obsSize})
	rewards := make([]float32, n)
	dones := make([]uint8, n)
	xps := make([]float32, n)
	tiers := make([]uint8, n) // gained this episode
	acts := make([]uint8, n*4)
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
			ac := acts[i*4 : i*4+4]
			a.act(agents[i].c, action{move: int(ac[0]) % moveChoices, boost: ac[1] == 1, skill: ac[2] == 1, dive: ac[3] == 1})
		}
		for range cfg.Repeat {
			a.step(0.05)
		}
		for i := range agents {
			g := &agents[i]
			c := g.c
			g.steps++
			rw := (c.xp - g.lastXP) * xpReward
			rw -= cfg.Hurt * max(0, g.hp-max(0, c.hp)) / c.maxHP()
			if t := c.tier(); t > g.lastTier {
				rw += cfg.Tier * float64(t-g.lastTier)
			}
			rw += cfg.Kill*(c.killWorth-g.killWorth) + cfg.Hit*(c.dealt-g.dealt)
			threatened, safe := a.refuged(c)
			if safe && c.dead == nil {
				rw += cfg.Hide
			}
			if c.dead == nil && math.Hypot(c.x-g.x, c.y-g.y) < stillStep && !(threatened && safe) {
				rw -= cfg.Still // standing about where hiding does it no good
			}
			g.x, g.y, g.killWorth, g.dealt = c.x, c.y, c.killWorth, c.dealt
			g.lastXP, g.hp, g.lastTier = c.xp, max(0, c.hp), c.tier()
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
}

// Evaluate runs an arena for secs seconds with share of its bots learned, and reports how learned and rule-driven bots
// fared: the same spawns, the same world, only who chooses differs.
func Evaluate(seed uint64, share, secs float64) (learned, rule EvalResult) {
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
	}
	lives := map[*creature]life{}
	var sums [2]struct {
		n, secs, xp, eaten, kills, tiers float64
		threatened, safe                 float64 // ticks
		smallThreatened, smallSafe       float64 // and of those, the small creatures' (up to climbTier)
		idle                             float64 // ticks it hardly moved without hiding from a predator near it
	}
	last := map[*creature][2]float64{}
	end := func(c *creature, l life) {
		k := 1
		if c.bot.learned {
			k = 0
		}
		s := &sums[k]
		s.n++
		s.secs += a.clock - l.start
		s.xp += (c.xp - l.xp0) / botXP // as a player would have gained it
		s.kills += float64(c.kills - l.kills)
		s.tiers += float64(c.tier() - l.tier)
		if c.dead != nil && c.dead.Cause == "eaten" {
			s.eaten++
		}
	}
	for t := 0.0; t < secs; t += 0.05 {
		for _, c := range a.creatures {
			if _, ok := lives[c]; !ok && c.bot != nil && !c.bot.apex {
				lives[c] = life{a.clock, c.xp, c.kills, c.tier()}
			}
		}
		a.step(0.05)
		for c, l := range lives {
			if c.dead != nil {
				end(c, l)
				delete(lives, c)
				continue
			}
			k := 1
			if c.bot.learned {
				k = 0
			}
			threatened, safe := a.refuged(c)
			if p, ok := last[c]; ok && math.Hypot(c.x-p[0], c.y-p[1]) < stillStep/2 && !(threatened && safe) {
				sums[k].idle++
			}
			last[c] = [2]float64{c.x, c.y}
			if threatened {
				sums[k].threatened++
				if safe {
					sums[k].safe++
				}
				if c.tier() <= climbTier {
					sums[k].smallThreatened++
					if safe {
						sums[k].smallSafe++
					}
				}
			}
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
	result := func(k int) EvalResult {
		s := sums[k]
		if s.n == 0 || s.secs == 0 {
			return EvalResult{}
		}
		return EvalResult{Bots: int(s.n), XPPerMin: s.xp / s.secs * 60, Lifetime: s.secs / s.n, EatenShare: s.eaten / s.n, Kills: s.kills / s.secs * 60, Tiers: s.tiers / s.n, Refuged: s.safe / max(1, s.threatened),
			Threatened: s.threatened * 0.05 / s.secs, SmallSafe: s.smallSafe / max(1, s.smallThreatened),
			Idle: s.idle * 0.05 / s.secs}
	}
	return result(0), result(1)
}
