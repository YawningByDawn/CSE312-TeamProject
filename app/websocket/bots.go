package websocket

import "math"

// Bots: they flee what could eat them (into cover, if they fit), chase what they could eat, graze, or wander, and keep
// to where their species gets about. They evolve when they can, but never past botTopTier, so the mythical top of
// the chain is for players; each evolution's stat point goes on a stat at random.

const (
	botTopTier    = 6     // the biggest a bot grows
	botXP         = 0.35  // bots gain xp at this share of the rate players do
	botChaseRange = 280.0 // px between bodies at which a bot starts after prey
	botRestFor    = 2.5   // seconds before it chases again
	borderGap     = 150.0 // px from the map's edge a bot keeps
)

// A bot's role: what it lives by. Hunters start after prey from further off and keep after it longer, and graze only
// food right by them unless hungry; foragers graze, run and hide, chase only what is close, and when hungry nothing
// at all; mixed bots do some of both. Each counts as hungry below its own share of a full hunger bar, and then eats
// before it does anything but run. A learned bot sees its role and was trained with rewards to match (gym.go).
const (
	mixed = iota
	hunter
	forager
	nRoles
)

var roleNames = [nRoles]string{"mixed", "hunter", "forager"}

type roleTraits struct {
	chase    float64 // how far off it starts after prey, as a share of botChaseRange
	chaseFor float64 // seconds it keeps after prey before it gives up
	hungry   float64 // the share of a full hunger bar under which it is hungry
}

var roles = [nRoles]roleTraits{
	mixed:   {chase: 1, chaseFor: 3.5, hungry: 0.35},
	hunter:  {chase: 1.6, chaseFor: 5, hungry: 0.2},
	forager: {chase: 0.5, chaseFor: 2, hungry: 0.5},
}

// hungry says whether c is below its role's share of a full hunger bar (players count as mixed).
func (c *creature) hungry() bool {
	role := mixed
	if c.bot != nil {
		role = c.bot.role
	}
	return c.hunger < roles[role].hungry*maxHunger
}

type brain struct {
	mode         int // what it is doing: wandering, grazing, chasing or fleeing
	role         int // hunter, forager or mixed
	target       *creature
	goalX, goalY float64
	heading      float64
	rethink      float64 // seconds until it decides again
	chased       float64 // seconds it has spent on this chase
	rest         float64 // seconds until it will chase again, after giving one up
	wary         float64 // how far off it notices danger, as a share of the usual
	bold         float64 // the chance it boosts when it could
	lifespan     float64 // seconds it lives, unless something eats it first
	apex         bool    // the apex bot (apex.go): it keeps to the Rift
	learned      bool    // steered by the trained policy (policy.go)
	agent        bool    // steered by a trainer, in a gym (gym.go)
}

const (
	wandering = iota
	grazing
	chasing
	fleeing
	tailing // going for a bigger creature's tail
	homing  // back to its home biome
)

const botAwayFor = 3.0 // seconds out of its home biome before a bot turns back

// think steers a bot: away from what could eat it, after what it could eat, to food, or anywhere it fits.
func (a *arena) think(c *creature, dt float64) {
	b := c.bot
	switch {
	case b.agent: // the trainer chooses for it
		if c.offer {
			a.botEvolve(c)
		}
		return
	case b.learned && botPolicy != nil:
		a.thinkLearned(c, dt)
		return
	}
	sp := c.kind()
	if c.offer {
		a.botEvolve(c)
	}
	b.rest = max(0, b.rest-dt)
	switch { // under water to get away, and up again once safe
	case b.mode == fleeing && canDive(c) && c.oxygen > 50:
		a.dive(c)
	case c.diving && b.mode != fleeing:
		a.dive(c)
	}
	if b.mode == chasing {
		if b.chased += dt; b.chased > roles[b.role].chaseFor && !b.apex { // the apex never lets go of what is in the Rift
			b.mode, b.target, b.rest, b.rethink = wandering, nil, botRestFor, 0
		}
	} else {
		b.chased = 0
	}
	if b.rethink -= dt; b.rethink <= 0 {
		b.rethink = 0.15 + a.rng.Float64()*0.2
		a.decide(c)
	}
	var tx, ty float64
	switch b.mode {
	case tailing:
		t := b.target
		if t == nil || t.dead != nil || facing(t, c) > 0.2 { // it turned round: run
			b.mode, b.rethink = fleeing, 0
			return
		}
		x, y, _ := tailSpot(t)
		tx, ty = x-c.x, y-c.y
		if math.Hypot(tx, ty) < sp.R+t.r() && a.rng.Float64() < b.bold*dt*4 {
			a.boost(c)
		}
	case fleeing, chasing:
		t := b.target
		if t == nil || t.dead != nil || (b.mode == chasing && (t.hidden || b.apex && !a.inRift(t))) {
			b.mode, b.rethink = wandering, 0 // the apex lets go of what leaves the Rift
			return
		}
		d := math.Hypot(t.x-c.x, t.y-c.y) - t.r() - sp.R
		if b.mode == chasing {
			tx, ty = t.x+t.vx*0.2-c.x, t.y+t.vy*0.2-c.y
			a.botAttack(c, t, d)
		} else {
			tx, ty = c.x-t.x, c.y-t.y
			if b.goalX != 0 || b.goalY != 0 { // cover to hide in
				tx, ty = b.goalX-c.x, b.goalY-c.y
			}
			perched := climbs(c) && !climbs(t) && (a.rocks.at(c.x, c.y) != nil || a.reefs.at(c.x, c.y) != nil)
			if c.hidden || perched {
				tx, ty = 0, 0
			} else if d < 140 && c.abilityCd == 0 && a.rng.Float64() < b.bold*dt*4 {
				switch sp.Ability.Kind {
				case stomp, spit:
					if t.tier() <= c.tier()+1 {
						c.angle = math.Atan2(t.y-c.y, t.x-c.x)
						a.useAbility(c)
					}
				case charge: // a charge away is an escape
					c.angle = math.Atan2(ty, tx)
					a.useAbility(c)
				}
			}
		}
		if d < 90 && a.rng.Float64() < b.bold*dt*6 {
			a.boost(c)
		}
	case grazing, homing:
		tx, ty = b.goalX-c.x, b.goalY-c.y
		if b.mode == homing && c.away == 0 && (!b.apex || a.inRift(c)) {
			b.mode, b.rethink = wandering, 0
		}
	default:
		ahead := 160 + sp.R
		hx, hy := c.x+math.Cos(b.heading)*ahead, c.y+math.Sin(b.heading)*ahead
		offMap := hx < borderGap || hy < borderGap || hx > worldW-borderGap || hy > worldH-borderGap // or it would wander into the edge for good
		if here := a.biomeAt(hx, hy); offMap || !a.fits(sp.Habitat, hx, hy) || (b.apex && here != rift) || (!b.apex && here != sp.Home) {
			if x, y, ok := a.pointIn(sp.Home, 300); ok && !b.apex {
				b.heading = math.Atan2(y-c.y, x-c.x) // toward somewhere else at home, so a corner of it does not trap it
			} else {
				b.heading += math.Pi/2 + a.rng.Float64()*math.Pi
			}
		}
		tx, ty = math.Cos(b.heading), math.Sin(b.heading)
	}
	// keep off the border
	if c.x < borderGap {
		tx += 2
	} else if c.x > worldW-borderGap {
		tx -= 2
	}
	if c.y < borderGap {
		ty += 2
	} else if c.y > worldH-borderGap {
		ty -= 2
	}
	if m := math.Hypot(tx, ty); m > 0.001 {
		c.dx, c.dy = tx/m, ty/m
	} else {
		c.dx, c.dy = 0, 0
	}
	a.avoidLava(c)
	if b.mode == wandering && (b.role != hunter || b.apex) { // a hunter roams at full speed, looking for prey
		c.dx, c.dy = c.dx*0.55, c.dy*0.55
	}
}

// facing is how much `from` faces toward `to`: 1 straight at it, -1 straight away.
func facing(from, to *creature) float64 {
	d := math.Hypot(to.x-from.x, to.y-from.y)
	if d < 0.001 {
		return 0
	}
	return (math.Cos(from.angle)*(to.x-from.x) + math.Sin(from.angle)*(to.y-from.y)) / d
}

// avoidLava turns a bot that is not fireproof away from lava ahead of it.
func (a *arena) avoidLava(c *creature) {
	sp := c.kind()
	if sp.Fireproof || sp.Habitat == air || (c.dx == 0 && c.dy == 0) {
		return
	}
	ahead := sp.R + 70
	if a.lava.at(c.x+c.dx*ahead, c.y+c.dy*ahead) == nil {
		return
	}
	for _, turn := range []float64{math.Pi / 2, -math.Pi / 2, math.Pi} {
		cos, sin := math.Cos(turn), math.Sin(turn)
		dx, dy := c.dx*cos-c.dy*sin, c.dx*sin+c.dy*cos
		if a.lava.at(c.x+dx*ahead, c.y+dy*ahead) == nil {
			c.dx, c.dy = dx, dy
			return
		}
	}
}

// botAttack uses a bot's ability on its prey when it would land: the apex bot whenever it is ready, and up close to one
// of its own tier, which only a boost bites, it boosts too while it has the hunger to spare.
func (a *arena) botAttack(c, t *creature, d float64) {
	if c.bot.apex && t.tier() >= c.tier() && d < 40 && c.hunger > apexBoostHunger*maxHunger {
		a.boost(c)
	}
	if c.abilityCd > 0 || !c.bot.apex && a.rng.Float64() > c.bot.bold*0.5 {
		return
	}
	switch c.kind().Ability.Kind {
	case charge:
		if d < 160 {
			a.useAbility(c)
		}
	case stomp, pull:
		if math.Hypot(t.x-c.x, t.y-c.y) < reach(c) {
			a.useAbility(c)
		}
	case spit:
		if d < 450 {
			c.angle = math.Atan2(t.y-c.y, t.x-c.x)
			a.useAbility(c)
		}
	}
}

// botEvolve answers a bot's offer: one of its species' next, at random, that is no bigger than a bot may be and gets
// about where the bot is, spending the stat point it earns; or, if none is, it leaves the offer open.
func (a *arena) botEvolve(c *creature) {
	var options []int
	for _, n := range c.kind().Next {
		if s := speciesList[n]; s.Tier <= botTopTier && a.fits(s.Habitat, c.x, c.y) {
			options = append(options, n)
		}
	}
	if len(options) == 0 {
		return
	}
	a.evolve(c, options[a.rng.IntN(len(options))])
	a.upgrade(c, stats[a.rng.IntN(len(stats))])
}

func (a *arena) decide(c *creature) {
	b := c.bot
	sp := c.kind()
	var threat, prey *creature
	hungry := c.hungry()
	td, pd := 320*b.wary, botChaseRange*roles[b.role].chase
	if b.rest > 0 || c.away > botAwayFor || hungry && b.role != hunter { // a hungry forager or mixed bot eats first
		pd = 0
	}
	if c.has(blinded) { // it sees only what it bumps into
		td, pd = min(td, 40), min(pd, 40)
	}
	if f := c.st[feared]; f.left > 0 && f.by != nil && f.by.dead == nil {
		b.mode, b.target, b.goalX, b.goalY = fleeing, f.by, 0, 0
		return
	}
	if b.apex && !c.has(blinded) {
		if t := a.intruder(c, hungry); t != nil {
			if b.mode != chasing || b.target != t {
				b.chased = 0
			}
			b.mode, b.target = chasing, t
			return
		}
	}
	for _, o := range a.creatures {
		if o == c || o.dead != nil || o.diving && !c.diving { // nobody sees a diver from above
			continue
		}
		// d is at least this, so beyond both ranges on an axis it is beyond them
		if far := max(math.Abs(o.x-c.x), math.Abs(o.y-c.y)) - o.r() - sp.R; far >= td && far >= pd {
			continue
		}
		d := math.Hypot(o.x-c.x, o.y-c.y) - o.r() - sp.R
		if o.tier() > c.tier() && d < td {
			threat, td = o, d
		}
		if o.tier() < c.tier() && !o.hidden && o.guard == 0 && d < pd && a.fits(sp.Habitat, o.x, o.y) && (!b.apex || a.inRift(o)) {
			prey, pd = o, d
		}
	}
	switch {
	case threat != nil && b.bold > 0.55 && threat.tier()-c.tier() <= 2 && c.hp > 0.6*c.maxHP() && facing(threat, c) < -0.3:
		b.mode, b.target = tailing, threat // a bold one goes for the tail of a predator facing away
	case threat != nil:
		b.mode, b.target, b.goalX, b.goalY = fleeing, threat, 0, 0
		if sp.Hides || climbs(c) && !climbs(threat) {
			best := 300.0
			tx, ty := threat.x-c.x, threat.y-c.y
			tl := max(1, math.Hypot(tx, ty))
			refuges := [][]circle{a.rocks.list, a.reefs.list} // somewhere the threat cannot follow
			if sp.Hides {
				refuges = append(refuges, a.bushes.list, a.kelp.list)
			}
			if sp.Fireproof && !threat.kind().Fireproof && threat.kind().Habitat != air {
				refuges = append(refuges, a.lava.list)
			}
			for _, set := range refuges {
				for _, bu := range set {
					d := math.Hypot(bu.X-c.x, bu.Y-c.y)
					// the nearest cover that is not past the threat
					if d < best && (bu.X-c.x)*tx+(bu.Y-c.y)*ty < 0.3*d*tl {
						best, b.goalX, b.goalY = d, bu.X, bu.Y
					}
				}
			}
		}
	case prey != nil:
		if b.mode != chasing || b.target != prey {
			b.chased = 0
		}
		b.mode, b.target = chasing, prey
	case c.away > botAwayFor || b.apex && !a.inRift(c):
		if b.mode != homing {
			b.mode, b.goalX, b.goalY = homing, c.x, c.y
			best := math.Inf(1)
			home := sp.Home
			if b.apex {
				home = rift
				b.goalX, b.goalY = a.riftSpot(c)
			}
			for range 6 { // the nearest of a few spots at home
				if x, y, ok := a.pointIn(home, 200); ok && math.Hypot(x-c.x, y-c.y) < best && a.fits(sp.Habitat, x, y) {
					best, b.goalX, b.goalY = math.Hypot(x-c.x, y-c.y), x, y
				}
			}
		}
	default:
		best := 420.0
		if b.role == hunter && !hungry && !b.apex {
			best = 150 // a hunter that is not hungry roams for prey, grazing only what is right by it
		}
		b.mode = wandering
		crags := a.cragsNear(c, best)
		a.grid.near(c.x, c.y, best, func(f *foodItem) {
			if d := math.Hypot(f.x-c.x, f.y-c.y); d < best && !f.gone && a.fits(sp.Habitat, f.x, f.y) && (!foodKinds[f.kind].Mythic || c.tier() >= mythicTier) &&
				(!b.apex || math.Hypot(f.x-a.rift.X, f.y-a.rift.Y) < a.rift.R-c.r()) && reaches(c, crags, f.x, f.y) {
				best, b.goalX, b.goalY, b.mode = d, f.x, f.y, grazing
			}
		})
		if b.mode == wandering && a.rng.Float64() < 0.15 {
			b.heading += (a.rng.Float64() - 0.5) * 2
		}
	}
}
