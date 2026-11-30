package websocket

import (
	_ "embed"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"math/rand/v2"
	"slices"
)

// Learned bots: some bots are steered by a small neural network trained offline with reinforcement learning
// (app/training: PPO, the bots playing in a headless arena against each other and the rule-driven bots, gym.go). This
// file is what both sides share, so training and the live game see and act the same way:
//
//   - observe: what a bot knows, as obsSize numbers: itself, the nearest creatures and food within its senses (where
//     they are from it, how big, whether they could eat it or it them), which ways it should not go, the nearest
//     refuge it could get to (cover it fits under, a crag it can climb, lava if it is fireproof) and whether it is
//     safe in one now, and its breath for diving; then, for the same nearest creatures, where their tails are, whether
//     they are of its own tier, and how much of their health a bite on the tail would take (any tier can be hurt:
//     the smaller with a bite, its own tier and bigger ones at the tail or with a skill); and its own skill: which
//     kind, how hard it hits for its size, and how far a stomp or pull reaches.
//   - act: what it does, four choices made together every decideEvery seconds: one of 8 ways to go or to stop,
//     whether to boost, whether to use its skill (aimed the way it goes), and whether to be under the water (for
//     those that dive).
//   - policy: the network, two tanh layers and a set of logits for each choice, loaded from policy.json (made by the
//     trainer and built into the server). The live game samples each choice from its softmax. Small creatures (up to
//     climbTier, the ones that fit under cover and climb crags) have a network of their own, policy_small.json,
//     trained on small creatures only; without one, they use the main one.
//
// Bots still choose what to evolve into the old way, and learned bots never grow past botTopTier either.

const (
	obsSize      = 119
	moveChoices  = 9                       // 8 ways, east first and going clockwise on screen, then staying put
	logitCount   = moveChoices + 2 + 2 + 2 // move, boost, skill, dive
	refugeRange  = 900.0
	senseRange   = 900.0
	foodRange    = 600.0
	nearCount    = 6
	foodCount    = 4
	decideEvery  = 0.1 // seconds between a learned bot's choices
	learnedShare = 1.0 // of new bots, when a policy is built in and BOT_LEARNED does not say otherwise: all of them
)

// action is a learned bot's choice: a way to go (moveChoices-1 for none), whether to boost and use its skill, and
// whether it wants to be under the water.
type action struct {
	move               int
	boost, skill, dive bool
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
	type seen struct {
		c *creature
		d float64
	}
	var near []seen
	for _, x := range a.creatures {
		if x == c || x.dead != nil || x.hidden || x.diving && !c.diving {
			continue
		}
		if d := math.Hypot(x.x-c.x, x.y-c.y); d < senseRange {
			near = append(near, seen{x, d})
		}
	}
	slices.SortFunc(near, func(p, q seen) int { return int(math.Copysign(1, p.d-q.d)) })
	for i := range nearCount {
		if i >= len(near) {
			put(0, 0, 0, 0, 0, 0, 0, 0)
			continue
		}
		x, d := near[i].c, near[i].d
		gap := float64(x.tier() - c.tier())
		put((x.x-c.x)/senseRange, (x.y-c.y)/senseRange, d/senseRange, max(-1, min(1, gap/4)),
			flag(gap > 0), flag(gap < 0 && x.guard == 0), facing(x, c), max(0, x.hp)/x.maxHP())
	}
	// the nearest food it can eat: 4 x 3
	type morsel struct {
		f *foodItem
		d float64
	}
	var food []morsel
	a.grid.near(c.x, c.y, foodRange, func(f *foodItem) {
		k := foodKinds[f.kind]
		if f.gone || k.Mythic && c.tier() < mythicTier {
			return
		}
		if d := math.Hypot(f.x-c.x, f.y-c.y); d < foodRange {
			food = append(food, morsel{f, d})
		}
	})
	slices.SortFunc(food, func(p, q morsel) int { return int(math.Copysign(1, p.d-q.d)) })
	plant := max(0.3, 1-0.08*float64(c.tier()))
	for i := range foodCount {
		if i >= len(food) {
			put(0, 0, 0)
			continue
		}
		f := food[i].f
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
		case !sp.Fireproof && sp.Habitat != air && inside(a.lava, px, py) != nil:
			bad = 1
		case a.biomeAt(px, py) != sp.Home && !(a.biomeAt(px, py) == rift && c.tier() >= mythicTier):
			bad = 0.5
		}
		put(bad)
	}
	// the nearest refuge it could get to, from its middle: 3
	best, rx, ry := refugeRange, 0.0, 0.0
	consider := func(set []circle) {
		for _, k := range set {
			if math.Abs(k.X-c.x) > best+k.R || math.Abs(k.Y-c.y) > best+k.R {
				continue
			}
			if d := max(0, math.Hypot(k.X-c.x, k.Y-c.y)-k.R*0.6); d < best {
				best, rx, ry = d, k.X-c.x, k.Y-c.y
			}
		}
	}
	if sp.Hides { // under ferns or kelp, or for an amphibious one in a pond
		consider(a.bushes)
		consider(a.kelp)
		if sp.Habitat == amph {
			consider(a.ponds)
		}
	}
	if climbs(c) && sp.Habitat != air {
		consider(a.rocks)
		consider(a.reefs)
	}
	if sp.Fireproof && sp.Habitat != air {
		consider(a.lava)
	}
	put(max(-1, min(1, rx/refugeRange)), max(-1, min(1, ry/refugeRange)), best/refugeRange)
	// whether it is safe where it is: up on a crag it climbs, or in lava it is fireproof against: 2
	onCrag := climbs(c) && sp.Habitat != air && (inside(a.rocks, c.x, c.y) != nil || inside(a.reefs, c.x, c.y) != nil)
	inLava := sp.Fireproof && sp.Habitat != air && inside(a.lava, c.x, c.y) != nil
	put(flag(onCrag), flag(inLava))
	// diving: whether it ever can, can now, is under, and its breath: 4
	put(flag(divers(c)), flag(canDive(c)), flag(c.diving), c.oxygen/maxOxygen)
	// the nearest creatures again, as the ones it could hurt: where their tails are, whether of its own tier, and how
	// much of their health a tail bite would take: 6 x 4
	for i := range nearCount {
		if i >= len(near) {
			put(0, 0, 0, 0)
			continue
		}
		x := near[i].c
		tx, ty, _ := tailSpot(x)
		hit := biteDamage(c) * tailBonus
		if gap := x.tier() - c.tier(); gap > 0 {
			hit *= fightBack(gap)
		}
		put(max(-1, min(1, (tx-c.x)/senseRange)), max(-1, min(1, (ty-c.y)/senseRange)), flag(x.tier() == c.tier()), min(1, hit/max(1, x.hp)))
	}
	// its own skill: which kind, how much of its own health one hit takes (so: of one of its tier), and how far a stomp
	// or pull reaches: 6
	ab := sp.Ability
	far := 0.0
	if ab.Kind == stomp || ab.Kind == pull {
		far = reach(c) / senseRange
	}
	put(flag(ab.Kind == charge), flag(ab.Kind == stomp), flag(ab.Kind == spit), flag(ab.Kind == pull), min(1, abilityDamage(c)/c.maxHP()), min(1, far))
	return o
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
	if ac.dive != c.diving && (c.diving || canDive(c)) { // under, or back up, as it wants
		a.dive(c)
	}
}

// layer is one of the network's layers: out x in weights, row by row, and out biases.
type layer struct {
	W   []float32 `json:"w"`
	B   []float32 `json:"b"`
	In  int       `json:"in"`
	Out int       `json:"out"`
}

// policy is the trained network: tanh hidden layers, then the logits of the four choices (move, boost, skill, dive).
type policy struct {
	Obs    int     `json:"obs"`
	Layers []layer `json:"layers"`
	Steps  int     `json:"steps"` // how many decisions it was trained on, for the record
}

//go:embed policy.json
var policyJSON []byte

//go:embed policy_small.json
var smallPolicyJSON []byte

// parsePolicy reads a policy, and says why if it does not fit this build's observations and choices.
func parsePolicy(data []byte) (*policy, error) {
	var p policy
	if err := json.Unmarshal(data, &p); err != nil {
		return nil, err
	}
	if len(p.Layers) == 0 {
		return nil, errors.New("the policy has no layers")
	}
	if out := p.Layers[len(p.Layers)-1].Out; p.Obs != obsSize || out != logitCount {
		return nil, fmt.Errorf("the policy takes %d numbers and gives %d, not %d and %d", p.Obs, out, obsSize, logitCount)
	}
	return &p, nil
}

// botPolicy and smallPolicy are the built-in policies: the main one, and the small creatures' own; nil if there is
// none that fits.
var botPolicy, _ = parsePolicy(policyJSON)
var smallPolicy, _ = parsePolicy(smallPolicyJSON)

// policyFor is the policy that steers c: the small creatures' own while it is small, if there is one.
func policyFor(c *creature) *policy {
	if c.tier() <= climbTier && smallPolicy != nil {
		return smallPolicy
	}
	return botPolicy
}

// logits runs the network on an observation.
func (p *policy) logits(obs []float32) []float32 {
	x := obs
	for li, l := range p.Layers {
		y := make([]float32, l.Out)
		for i := range l.Out {
			s := l.B[i]
			row := l.W[i*l.In : (i+1)*l.In]
			for j, v := range x {
				s += row[j] * v
			}
			if li < len(p.Layers)-1 {
				s = float32(math.Tanh(float64(s)))
			}
			y[i] = s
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
	at := moveChoices
	pick := func() bool { at += 2; return sample(rng, l[at-2:at]) == 1 }
	return action{move: sample(rng, l[:moveChoices]), boost: pick(), skill: pick(), dive: pick()}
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
	a.act(c, policyFor(c).choose(a.rng, a.observe(c)))
}
