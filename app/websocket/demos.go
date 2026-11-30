package websocket

import (
	"bufio"
	"encoding/binary"
	"io"
	"math"
	"math/rand/v2"
)

// Demonstrations for behaviour cloning: an arena of rule-driven bots (no learned ones) is run, and every decision
// (0.1 s, as a learned bot decides) each bot up to a tier writes down what it saw, as observe makes it, and what it
// chose, in the learned bots' terms: the nearest of the 8 ways it steered (or to stay put, if it hardly steered),
// whether it boosted or used its skill in that time, whether it was under the water at the end of it, and what it was
// after, as an aim: prey when chasing, food when grazing, cover when fleeing to it, away when fleeing otherwise, and
// its own way when wandering, going home or going for a tail. Bots of every role are recorded, each seeing its own. The
// trainer (app/training/clone.py) teaches a network to make the same choices from the same observations, so learned
// bots start out doing what the rule-driven ones do (fleeing to cover among it) before reinforcement learning goes
// on from there.
//
// The file: "DEM2", obsSize (int32), then for each sample its observation (obsSize float32), its 5 choices (uint8:
// move, boost, skill, dive, aim) and whether a predator was near it (uint8), little-endian.

// RecordDemos writes n samples from the rule-driven bots up to maxTier (counting from 0) of an arena seeded with seed.
func RecordDemos(seed uint64, n, maxTier int, out io.Writer) error {
	a := newArena(rand.New(rand.NewPCG(seed, 0x64656d6f)), 20)
	w := bufio.NewWriter(out)
	w.WriteString("DEM2")
	binary.Write(w, binary.LittleEndian, int32(obsSize))
	type seen struct {
		c          *creature
		obs        []float32
		threatened bool
		aim        int
	}
	ticks := int(math.Round(decideEvery / 0.05))
	for written := 0; written < n; {
		var batch []seen
		for _, c := range a.creatures {
			if c.bot != nil && !c.bot.apex && !c.bot.learned && c.tier() <= maxTier {
				threatened, _ := a.refuged(c)
				batch = append(batch, seen{c, a.observe(c), threatened, ruleAim(c.bot)})
			}
		}
		for range ticks {
			a.step(0.05)
		}
		for _, s := range batch {
			c := s.c
			if c.dead != nil || written >= n {
				continue
			}
			move := moveChoices - 1
			if math.Hypot(c.dx, c.dy) > 0.15 {
				move = (int(math.Round(math.Atan2(c.dy, c.dx)/(math.Pi/4))) + 8) % 8
			}
			window := decideEvery + 0.001
			choices := [6]uint8{uint8(move), flag8(c.cooldown > boostCooldown-window), flag8(c.abilityCd > c.kind().Ability.Cooldown-window),
				flag8(c.diving), uint8(s.aim), flag8(s.threatened)}
			if err := binary.Write(w, binary.LittleEndian, s.obs); err != nil {
				return err
			}
			w.Write(choices[:])
			written++
		}
	}
	return w.Flush()
}

// ruleAim is what a rule-driven bot is after, as a learned bot would aim for it.
func ruleAim(b *brain) int {
	switch b.mode {
	case chasing:
		return atPrey
	case grazing:
		return toFood
	case fleeing:
		if b.goalX != 0 || b.goalY != 0 {
			return toRefuge
		}
		return awayFrom
	}
	return ownWay
}

func flag8(b bool) uint8 {
	if b {
		return 1
	}
	return 0
}
