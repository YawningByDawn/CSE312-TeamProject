package websocket

import (
	"bufio"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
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
//	                           episode xp so far (n float32), tiers (n uint8)
//	trainer -> gym, each step: actions (n x 3 uint8: move, boost, skill)
//
// all little-endian. A step is `repeat` ticks of the arena with the agents' choices held. An agent's episode is a
// life: when it dies (or lives maxSteps steps) its done is 1, and the observation in that row is already the next
// agent's, born in its place at a tier drawn evenly from 1 to botTopTier+1, in its home biome.
//
// Rewards: xp gained (what eating gives), a sting for health lost, and a penalty for dying.

const (
	xpReward     = 0.25 // a step's reward for each xp gained (bots gain xp at botXP of the rate)
	hurtPenalty  = 1.0  // and for losing all its health
	deathPenalty = 3.0
)

// GymConfig says how to run a gym.
type GymConfig struct {
	Agents   int    // learning agents in the arena
	Seed     uint64 // for the arena's randomness
	Repeat   int    // ticks a step
	MaxSteps int    // steps before an agent's life is cut short
}

type agent struct {
	c                   *creature
	startXP, lastXP, hp float64
	steps               int
}

// spawnAgent brings in an agent bot of a random tier, in its home biome.
func (a *arena) spawnAgent() *creature {
	t := a.rng.IntN(botTopTier + 1)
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
		c := a.spawnAgent()
		agents[i] = agent{c: c, startXP: c.xp, lastXP: c.xp, hp: c.hp}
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
	tiers := make([]uint8, n)
	acts := make([]uint8, n*3)
	for {
		obs := make([]float32, 0, n*obsSize)
		for i := range agents {
			obs = append(obs, a.observe(agents[i].c)...)
			tiers[i] = uint8(agents[i].c.tier())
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
			a.act(agents[i].c, action{move: int(acts[i*3]) % moveChoices, boost: acts[i*3+1] == 1, skill: acts[i*3+2] == 1})
		}
		for range cfg.Repeat {
			a.step(0.05)
		}
		for i := range agents {
			g := &agents[i]
			c := g.c
			g.steps++
			rw := (c.xp - g.lastXP) * xpReward
			rw -= hurtPenalty * max(0, g.hp-max(0, c.hp)) / c.maxHP()
			g.lastXP, g.hp = c.xp, max(0, c.hp)
			dones[i], xps[i] = 0, float32(c.xp-g.startXP)
			if c.dead != nil || g.steps >= cfg.MaxSteps {
				if c.dead != nil {
					rw -= deathPenalty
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
	var p policy
	if err := json.Unmarshal(data, &p); err != nil {
		return err
	}
	if p.Obs != obsSize || len(p.Layers) == 0 || p.Layers[len(p.Layers)-1].Out != moveChoices+4 {
		return fmt.Errorf("the policy takes %d numbers and gives %d, not %d and %d", p.Obs, p.Layers[len(p.Layers)-1].Out, obsSize, moveChoices+4)
	}
	botPolicy = &p
	return nil
}

// EvalResult is how one kind of bot fared in an evaluation.
type EvalResult struct {
	Bots       int     `json:"bots"`        // lives counted
	XPPerMin   float64 `json:"xpPerMin"`    // xp gained a minute of life
	Lifetime   float64 `json:"lifetime"`    // seconds a life lasted, on average (lives cut short by the end count as they were)
	EatenShare float64 `json:"eatenShare"`  // the share of lives that ended in being eaten
	Kills      float64 `json:"killsPerMin"` // creatures eaten a minute of life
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
		start, xp0 float64
		kills      int
	}
	lives := map[*creature]life{}
	var sums [2]struct {
		n, secs, xp, eaten, kills float64
	}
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
		if c.dead != nil && c.dead.Cause == "eaten" {
			s.eaten++
		}
	}
	for t := 0.0; t < secs; t += 0.05 {
		for _, c := range a.creatures {
			if _, ok := lives[c]; !ok && c.bot != nil && !c.bot.apex {
				lives[c] = life{a.clock, c.xp, c.kills}
			}
		}
		a.step(0.05)
		for c, l := range lives {
			if c.dead != nil {
				end(c, l)
				delete(lives, c)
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
		return EvalResult{Bots: int(s.n), XPPerMin: s.xp / s.secs * 60, Lifetime: s.secs / s.n, EatenShare: s.eaten / s.n, Kills: s.kills / s.secs * 60}
	}
	return result(0), result(1)
}
