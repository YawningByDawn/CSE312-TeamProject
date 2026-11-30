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
//     kind, how hard it hits for its size, and how far a stomp or pull reaches; and its role (hunter, mixed or
//     forager, bots.go), which the rewards it was trained with went by.
//   - act: what it does, five choices made together every decideEvery seconds: one of 8 ways to go or to stop,
//     whether to boost, whether to use its skill (aimed the way it goes), whether to be under the water (for those
//     that dive), and what to aim for: its own way (the first choice), or straight at the nearest prey, to the nearest
//     food, away from the nearest predator, or to the nearest refuge. Aiming goes straight there, where 8 ways would
//     zigzag; with nothing of the kind about, it goes its own way.
//   - policy: the network, two tanh layers and a set of logits for each choice, loaded from policy.json (made by the
//     trainer and built into the server). The live game samples each choice from its softmax. Small creatures (up to
//     climbTier, the ones that fit under cover and climb crags) have a network of their own, policy_small.json,
//     trained on small creatures only; without one, they use the main one.
//
// Bots still choose what to evolve into the old way, and learned bots never grow past botTopTier either.

const (
	obsSize      = 122
	moveChoices  = 9                                    // 8 ways, east first and going clockwise on screen, then staying put
	logitCount   = moveChoices + 2 + 2 + 2 + aimChoices // move, boost, skill, dive, aim
	refugeRange  = 900.0
	senseRange   = 900.0
	foodRange    = 600.0
	nearCount    = 6
	foodCount    = 4
	decideEvery  = 0.1 // seconds between a learned bot's choices
	learnedShare = 1.0 // of new bots, when a policy is built in and BOT_LEARNED does not say otherwise: all of them
)

// What a learned bot can aim for.
const (
	ownWay   = iota // the way its move choice says
	atPrey          // straight at the nearest creature it could eat, leading it a little
	toFood          // to the nearest food it can eat and reach
	awayFrom        // straight away from the nearest creature that could eat it
	toRefuge        // to the nearest refuge it could get to, as observe sees it
	aimChoices
)

// action is a learned bot's choice: a way to go (moveChoices-1 for none), whether to boost and use its skill, whether
// it wants to be under the water, and what it aims for (ownWay to go the way move says).
type action struct {
	move, aim          int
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
	// the nearest refuge it could get to, from its middle: 3
	rx, ry, best := a.refuge(c)
	put(max(-1, min(1, rx/refugeRange)), max(-1, min(1, ry/refugeRange)), best/refugeRange)
	// whether it is safe where it is: up on a crag it climbs, or in lava it is fireproof against: 2
	onCrag := climbs(c) && sp.Habitat != air && (a.rocks.at(c.x, c.y) != nil || a.reefs.at(c.x, c.y) != nil)
	inLava := sp.Fireproof && sp.Habitat != air && a.lava.at(c.x, c.y) != nil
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
		x := near[i].v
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
	// its role: 3
	role := -1
	if c.bot != nil {
		role = c.bot.role
	}
	put(flag(role == hunter), flag(role == mixed), flag(role == forager))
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

// refuge is where the nearest refuge c could get to is from its middle, and how far it has to go to be well in it
// (refugeRange and nowhere if none is that near): ferns or kelp it fits under (or a pond, for an amphibious one), a
// crag it can climb, or lava it is fireproof against.
func (a *arena) refuge(c *creature) (rx, ry, dist float64) {
	sp := c.kind()
	dist = refugeRange
	consider := func(set []circle) {
		for _, k := range set {
			if math.Abs(k.X-c.x) > dist+k.R || math.Abs(k.Y-c.y) > dist+k.R {
				continue
			}
			if d := max(0, math.Hypot(k.X-c.x, k.Y-c.y)-k.R*0.6); d < dist {
				dist, rx, ry = d, k.X-c.x, k.Y-c.y
			}
		}
	}
	if sp.Hides {
		consider(a.bushes.list)
		consider(a.kelp.list)
		if sp.Habitat == amph {
			consider(a.ponds.list)
		}
	}
	if climbs(c) && sp.Habitat != air {
		consider(a.rocks.list)
		consider(a.reefs.list)
	}
	if sp.Fireproof && sp.Habitat != air {
		consider(a.lava.list)
	}
	return rx, ry, dist
}

// aimFor is the way c goes for what it aims at, and false if there is nothing of the kind about (or it aims its own
// way). A way of 0, 0 is to stay put: it is in the middle of its refuge.
func (a *arena) aimFor(c *creature, aim int) (dx, dy float64, ok bool) {
	sp := c.kind()
	nearest := func(bigger bool) *creature {
		var best *creature
		bd := senseRange
		for _, o := range a.creatures {
			if o == c || o.dead != nil || o.hidden || o.diving && !c.diving || bigger != (o.tier() > c.tier()) ||
				!bigger && (o.tier() == c.tier() || o.guard > 0 || !a.fits(sp.Habitat, o.x, o.y)) ||
				math.Abs(o.x-c.x) > bd || math.Abs(o.y-c.y) > bd {
				continue
			}
			if d := math.Hypot(o.x-c.x, o.y-c.y); d < bd {
				best, bd = o, d
			}
		}
		return best
	}
	switch aim {
	case atPrey:
		if o := nearest(false); o != nil {
			return o.x + o.vx*0.25 - c.x, o.y + o.vy*0.25 - c.y, true
		}
	case awayFrom:
		if o := nearest(true); o != nil {
			return c.x - o.x, c.y - o.y, true
		}
	case toFood:
		bd, fx, fy, found := foodRange, 0.0, 0.0, false
		crags := a.cragsNear(c, foodRange)
		a.grid.near(c.x, c.y, foodRange, func(f *foodItem) {
			if f.gone || foodKinds[f.kind].Mythic && c.tier() < mythicTier {
				return
			}
			// nearer first: whether it can get about there is the dearest to know
			if d := math.Hypot(f.x-c.x, f.y-c.y); d < bd && reaches(c, crags, f.x, f.y) && a.fits(sp.Habitat, f.x, f.y) {
				bd, fx, fy, found = d, f.x, f.y, true
			}
		})
		return fx - c.x, fy - c.y, found
	case toRefuge:
		if rx, ry, d := a.refuge(c); d < refugeRange {
			if math.Hypot(rx, ry) < 15 {
				return 0, 0, true
			}
			return rx, ry, true
		}
	}
	return 0, 0, false
}

// act carries out a learned bot's choice.
func (a *arena) act(c *creature, ac action) {
	var dx, dy float64
	if x, y, ok := a.aimFor(c, ac.aim); ok {
		if m := math.Hypot(x, y); m > 0.001 {
			dx, dy = x/m, y/m
		}
	} else if ac.move < 8 {
		ang := float64(ac.move) * math.Pi / 4
		dx, dy = math.Cos(ang), math.Sin(ang)
	}
	c.dx, c.dy = dx, dy
	if ac.boost {
		a.boost(c)
	}
	if ac.skill {
		if c.dx != 0 || c.dy != 0 {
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

// policy is the trained network: tanh hidden layers, then the logits of the five choices (move, boost, skill, dive,
// aim).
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

// policyTemp is the temperature the live game samples choices at: below 1, a bot sticks more to what it likes best
// (less dithering between ways), at the cost of some of the variety it was trained with. (The trainer samples at 1.)
var policyTemp = 0.5

// SetPolicyTemp sets the temperature choices are sampled at (for evaluations).
func SetPolicyTemp(t float64) { policyTemp = t }

// aimBest says whether the live game takes the aim the policy likes best rather than sampling it: sampled, a bot torn
// between prey and food flips between them every few tenths of a second, and zigzags.
var aimBest = true

// SetAimBest sets aimBest (for evaluations).
func SetAimBest(b bool) { aimBest = b }

func argmax(l []float32) int {
	best := 0
	for i, v := range l {
		if v > l[best] {
			best = i
		}
	}
	return best
}

// choose samples the policy's choice for an observation.
func (p *policy) choose(rng *rand.Rand, obs []float32) action {
	l := p.logits(obs)
	if policyTemp != 1 {
		for i := range l {
			l[i] /= float32(policyTemp)
		}
	}
	at := moveChoices
	pick := func() bool { at += 2; return sample(rng, l[at-2:at]) == 1 }
	ac := action{move: sample(rng, l[:moveChoices]), boost: pick(), skill: pick(), dive: pick()}
	if aimBest {
		ac.aim = argmax(l[at : at+aimChoices])
	} else {
		ac.aim = sample(rng, l[at:at+aimChoices])
	}
	return ac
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
