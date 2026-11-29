package websocket

import (
	_ "embed"
	"encoding/json"
	"math"
	"math/rand/v2"
	"slices"
)

// Learned bots: some bots are steered by a small neural network trained offline with reinforcement learning
// (app/training: PPO, the bots playing in a headless arena against each other and the rule-driven bots, gym.go). This
// file is what both sides share, so training and the live game see and act the same way:
//
//   - observe: what a bot knows, as obsSize numbers: itself, the nearest creatures and food within its senses (where
//     they are from it, how big, whether they could eat it or it them), and which ways it should not go.
//   - act: what it does, three choices made together every decideEvery seconds: one of 8 ways to go or to stop,
//     whether to boost, and whether to use its skill (aimed the way it goes).
//   - policy: the network, two tanh layers and a set of logits for each choice, loaded from policy.json (made by the
//     trainer and built into the server). The live game samples each choice from its softmax.
//
// Bots still choose what to evolve into the old way, and learned bots never grow past botTopTier either.

const (
	obsSize      = 80
	moveChoices  = 9 // 8 ways, east first and going clockwise on screen, then staying put
	senseRange   = 900.0
	foodRange    = 600.0
	nearCount    = 6
	foodCount    = 4
	decideEvery  = 0.1 // seconds between a learned bot's choices
	learnedShare = 0.3 // of new bots, when a policy is built in and BOT_LEARNED does not say otherwise
)

// action is a learned bot's choice: a way to go (moveChoices-1 for none), and whether to boost and use its skill.
type action struct {
	move         int
	boost, skill bool
}

// observe is what c knows of the world, for its policy.
func (a *arena) observe(c *creature) []float32 {
	o := make([]float32, 0, obsSize)
	put := func(vs ...float64) {
		for _, v := range vs {
			o = append(o, float32(v))
		}
	}
	flag := func(b bool) float64 {
		if b {
			return 1
		}
		return 0
	}
	sp := c.kind()
	away := 0.0
	if c.away > 0 {
		away = min(1, c.away/max(1, c.grace))
	}
	// itself: 12
	put(float64(c.tier())/10, max(0, c.hp)/c.maxHP(), c.hunger/maxHunger, flag(c.abilityCd == 0), flag(c.cooldown == 0),
		flag(sp.Habitat == land), flag(sp.Habitat == sea), flag(sp.Habitat == amph), flag(sp.Habitat == air), flag(c.wet), away, flag(c.hidden))
	// the nearest creatures it can see: 6 x 8
	var nearBuf [nearCount]ranked[*creature]
	near := nearBuf[:0]
	for _, x := range a.creatures {
		if x == c || x.dead != nil || x.hidden || x.diving && !c.diving || math.Abs(x.x-c.x) >= senseRange {
			continue
		}
		if d := math.Hypot(x.x-c.x, x.y-c.y); d < senseRange {
			near = rank(near, x, d)
		}
	}
	for i := range nearCount {
		if i >= len(near) {
			put(0, 0, 0, 0, 0, 0, 0, 0)
			continue
		}
		x, d := near[i].v, near[i].d
		gap := float64(x.tier() - c.tier())
		put((x.x-c.x)/senseRange, (x.y-c.y)/senseRange, d/senseRange, max(-1, min(1, gap/4)),
			flag(gap > 0), flag(gap < 0 && x.guard == 0), facing(x, c), max(0, x.hp)/x.maxHP())
	}
	// the nearest food it can eat: 4 x 3
	var foodBuf [foodCount]ranked[*foodItem]
	food := foodBuf[:0]
	a.grid.near(c.x, c.y, foodRange, func(f *foodItem) {
		k := foodKinds[f.kind]
		if f.gone || k.Mythic && c.tier() < mythicTier {
			return
		}
		if d := math.Hypot(f.x-c.x, f.y-c.y); d < foodRange {
			food = rank(food, f, d)
		}
	})
	plant := max(0.3, 1-0.08*float64(c.tier()))
	for i := range foodCount {
		if i >= len(food) {
			put(0, 0, 0)
			continue
		}
		f := food[i].v
		k := foodKinds[f.kind]
		share := plant
		if k.Full {
			share = 1
		}
		put((f.x-c.x)/foodRange, (f.y-c.y)/foodRange, min(1, k.XP*share/20))
	}
	// which of the 8 ways are bad to go: 1 into what it cannot get about in or lava that would burn it, 0.5 out of
	// its home: 8
	for i := range 8 {
		ang := float64(i) * math.Pi / 4
		px, py := c.x+math.Cos(ang)*(160+c.r()), c.y+math.Sin(ang)*(160+c.r())
		bad := 0.0
		switch {
		case px < 0 || py < 0 || px > worldW || py > worldH || !a.fits(sp.Habitat, px, py):
			bad = 1
		case !sp.Fireproof && sp.Habitat != air && a.lava.at(px, py) != nil:
			bad = 1
		case a.biomeAt(px, py) != sp.Home && !(a.biomeAt(px, py) == rift && c.tier() >= mythicTier):
			bad = 0.5
		}
		put(bad)
	}
	return o
}

// ranked is something at a distance, among the nearest few.
type ranked[T any] struct {
	v T
	d float64
}

// rank puts v, at distance d, among top: the nearest cap(top) so far, nearest first; of two as near, the earlier.
func rank[T any](top []ranked[T], v T, d float64) []ranked[T] {
	i := len(top)
	if i == cap(top) {
		if d >= top[i-1].d {
			return top
		}
		i--
	} else {
		top = top[:i+1]
	}
	for ; i > 0 && top[i-1].d > d; i-- {
		top[i] = top[i-1]
	}
	top[i] = ranked[T]{v, d}
	return top
}

// learn has the trained policy steer share of the bots, those there now (but the apex bot) and those to come.
func (a *arena) learn(share float64) {
	a.learnedShare = share
	for _, c := range a.creatures {
		if c.bot != nil && !c.bot.apex {
			c.bot.learned = a.rng.Float64() < share
		}
	}
}

// act carries out a learned bot's choice.
func (a *arena) act(c *creature, ac action) {
	if ac.move < 8 {
		ang := float64(ac.move) * math.Pi / 4
		c.dx, c.dy = math.Cos(ang), math.Sin(ang)
	} else {
		c.dx, c.dy = 0, 0
	}
	if ac.boost {
		a.boost(c)
	}
	if ac.skill {
		if ac.move < 8 {
			c.angle = math.Atan2(c.dy, c.dx)
		}
		a.useAbility(c)
	}
}

// layer is one of the network's layers: out x in weights, row by row, and out biases.
type layer struct {
	W   []float32 `json:"w"`
	B   []float32 `json:"b"`
	In  int       `json:"in"`
	Out int       `json:"out"`
}

// policy is the trained network: tanh hidden layers, then the logits of the three choices (move, boost, skill).
type policy struct {
	Obs    int     `json:"obs"`
	Layers []layer `json:"layers"`
	Steps  int     `json:"steps"` // how many decisions it was trained on, for the record
}

//go:embed policy.json
var policyJSON []byte

// botPolicy is the built-in policy; nil if it does not fit this build's observations.
var botPolicy = func() *policy {
	var p policy
	if json.Unmarshal(policyJSON, &p) != nil || p.Obs != obsSize || len(p.Layers) == 0 || p.Layers[len(p.Layers)-1].Out != moveChoices+4 {
		return nil
	}
	return &p
}()

// logits runs the network on an observation.
func (p *policy) logits(obs []float32) []float32 {
	x := obs
	for li, l := range p.Layers {
		y := make([]float32, l.Out)
		row := func(i int) []float32 { return l.W[i*l.In:][:len(x)] } // as long as x: no bounds checks in the loops
		i := 0
		for ; i+4 <= l.Out; i += 4 { // four rows at a time, each summed in its own order, so no one chain waits on another
			r0, r1, r2, r3 := row(i), row(i+1), row(i+2), row(i+3)
			s0, s1, s2, s3 := l.B[i], l.B[i+1], l.B[i+2], l.B[i+3]
			for j, v := range x {
				s0 += r0[j] * v
				s1 += r1[j] * v
				s2 += r2[j] * v
				s3 += r3[j] * v
			}
			y[i], y[i+1], y[i+2], y[i+3] = s0, s1, s2, s3
		}
		for ; i < l.Out; i++ {
			s, r := l.B[i], row(i)
			for j, v := range x {
				s += r[j] * v
			}
			y[i] = s
		}
		if li < len(p.Layers)-1 {
			for i, s := range y {
				y[i] = float32(math.Tanh(float64(s)))
			}
		}
		x = y
	}
	return x
}

// sample draws an index from logits' softmax.
func sample(rng *rand.Rand, logits []float32) int {
	top := slices.Max(logits)
	total := 0.0
	ps := make([]float64, len(logits))
	for i, l := range logits {
		ps[i] = math.Exp(float64(l - top))
		total += ps[i]
	}
	r := rng.Float64() * total
	for i, p := range ps {
		if r -= p; r <= 0 {
			return i
		}
	}
	return len(ps) - 1
}

// choose samples the policy's choice for an observation.
func (p *policy) choose(rng *rand.Rand, obs []float32) action {
	l := p.logits(obs)
	return action{move: sample(rng, l[:moveChoices]), boost: sample(rng, l[moveChoices:moveChoices+2]) == 1, skill: sample(rng, l[moveChoices+2:]) == 1}
}

// thinkLearned steers a learned bot by its policy, a choice every decideEvery seconds.
func (a *arena) thinkLearned(c *creature, dt float64) {
	b := c.bot
	if c.offer {
		a.botEvolve(c)
	}
	if b.rethink -= dt; b.rethink > 0 {
		return
	}
	b.rethink = decideEvery
	a.act(c, botPolicy.choose(a.rng, a.observe(c)))
}
