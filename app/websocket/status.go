package websocket

import "math"

// Status effects: what a skill does besides its damage, as its name says. Fire burns, venom poisons, claws and teeth
// make wounds bleed, ink blinds, frost chills (and from level 3 freezes for a moment), a gaze turns to stone,
// lightning shocks, a constrictor squeezes, a roar frightens and a quake dazes. Each ability's effect is in species.go;
// the client draws them on the creature and tells a player what they are suffering.
//
// Burning, poison and bleeding hurt a little every tick for a few seconds, and the one who caused them gets the kill.
// While any of them lasts, health does not grow back. Water puts out a fire, and the fireproof never burn. A blinded
// player's screen goes dark but for a little round them, and a blinded bot loses sight of others. A chilled creature is
// slowed; a frozen, stony, shocked or squeezed one cannot move, bite, boost or use its skill, and is safe from being
// stopped again for a moment after. A frightened creature bites half as hard, and a frightened bot runs. Effects last
// longer the higher the skill's level, and less long on creatures bigger than the one that caused them.

// Effects, as species.go names them.
const (
	burnFx    = "burn"
	poisonFx  = "poison"
	bleedFx   = "bleed"
	blindFx   = "blind"
	chillFx   = "chill" // and from level 3, freeze
	stoneFx   = "stone"
	shockFx   = "shock"
	squeezeFx = "squeeze"
	fearFx    = "fear"
	dazeFx    = "daze"
)

// The statuses a creature can have.
const (
	burning = iota
	poisoned
	bleeding
	blinded
	chilled
	frozen
	stunned // by a gaze, lightning or a squeeze: status.how says which
	feared
	dazed
	nStatus
)

// statusNames are the statuses as a player's own numbers name them.
var statusNames = [nStatus]string{"burn", "poison", "bleed", "blind", "chill", "freeze", "stun", "fear", "daze"}

const (
	burnFor, burnRate     = 3.0, 0.15 // seconds, and the share of the hit it hurts a second
	poisonFor, poisonRate = 5.0, 0.08
	bleedFor, bleedRate   = 3.0, 0.14
	chillSlow             = 0.6 // a chilled creature's share of its speed
	dazeSlow              = 0.5
	dazeTime              = 1.0 // seconds a stomp from level 3 dazes what it hits
	fearBite              = 0.5 // a frightened creature's share of its bite
	stopSafe              = 1.5 // seconds after being stopped that it cannot be stopped again
)

type status struct {
	left float64   // seconds
	dps  float64   // hp a second, for burning, poison and bleeding
	by   *creature // who caused it
	how  string    // for stunned: stone, shock or squeeze
}

func (c *creature) has(s int) bool { return c.st[s].left > 0 }

// stopped says whether a creature can do nothing: frozen or stunned.
func (c *creature) stopped() bool { return c.has(frozen) || c.has(stunned) }

// afflict puts status s on c for at least `secs`, hurting at least dps a second.
func (c *creature) afflict(s int, secs, dps float64, by *creature) {
	st := &c.st[s]
	st.left, st.dps, st.by = max(st.left, secs), max(st.dps, dps), by
}

// stop freezes or stuns c, unless it was stopped just now.
func (c *creature) stop(s int, secs float64, how string, by *creature) {
	if c.stopSafe > 0 || c.stopped() {
		return
	}
	c.afflict(s, secs, 0, by)
	c.st[s].how = how
	c.charging, c.dash = 0, 0
}

// inflict is what `by`'s ability (at skill level lv) does to o besides the hurt dmg it just took.
func (a *arena) inflict(by, o *creature, ab ability, lv int, dmg float64) {
	if o.dead != nil {
		return
	}
	l := float64(lv)
	long := 0.5 + 0.5*against(by, o) // less long on bigger creatures
	switch ab.Effect {
	case burnFx:
		if !o.kind().Fireproof && !o.wet {
			o.afflict(burning, burnFor, dmg*burnRate, by)
		}
	case poisonFx:
		o.afflict(poisoned, poisonFor, dmg*poisonRate, by)
	case bleedFx:
		o.afflict(bleeding, bleedFor, dmg*bleedRate, by)
	case blindFx:
		o.afflict(blinded, (2.5+0.3*l)*long, 0, by)
	case chillFx:
		o.afflict(chilled, (2.5+0.25*l)*long, 0, by)
		if lv >= 3 {
			o.stop(frozen, (0.5+0.1*l)*long, "", by)
		}
	case stoneFx:
		o.stop(stunned, (0.8+0.12*l)*long, stoneFx, by)
	case shockFx:
		o.stop(stunned, (0.5+0.1*l)*long, shockFx, by)
	case squeezeFx:
		o.stop(stunned, (0.7+0.1*l)*long, squeezeFx, by)
	case fearFx:
		o.afflict(feared, (2.5+0.25*l)*long, 0, by)
	case dazeFx:
		o.afflict(dazed, (1+0.15*l)*long, 0, by)
	}
	if ab.Kind == stomp && lv >= 3 {
		o.afflict(dazed, dazeTime, 0, by)
	}
}

// statuses runs every creature's statuses down, and lets burning, poison and bleeding hurt. One that dies of them is
// eaten by whoever caused them.
func (a *arena) statuses(dt float64) {
	for _, c := range a.creatures {
		if c.dead != nil {
			continue
		}
		c.stopSafe = max(0, c.stopSafe-dt)
		if c.wet {
			c.st[burning] = status{}
		}
		for s := range c.st {
			st := &c.st[s]
			if st.left <= 0 {
				continue
			}
			if st.dps > 0 {
				c.hp -= st.dps * min(dt, st.left)
				if c.hp <= 0 && c.dead == nil {
					if st.by != nil && st.by != c {
						a.eat(st.by, c)
						c.dead.Cause = statusNames[s]
					}
					// with nobody to blame, metabolise lets it starve
				}
			}
			if st.left = max(0, st.left-dt); st.left == 0 {
				if s == frozen || s == stunned {
					c.stopSafe = stopSafe
				}
				*st = status{}
			}
		}
	}
}

// hurting says whether burning, poison or bleeding is hurting c, so its health does not grow back.
func (c *creature) hurting() bool {
	return c.has(burning) || c.has(poisoned) || c.has(bleeding)
}

// slowedBy is the share of its speed its statuses leave a creature.
func (c *creature) slowedBy() float64 {
	k := 1.0
	if c.has(chilled) {
		k *= chillSlow
	}
	if c.has(dazed) {
		k *= dazeSlow
	}
	return k
}

// statusTimes are a creature's statuses with the seconds they have left, for its player.
func (c *creature) statusTimes() map[string]float64 {
	var m map[string]float64
	for s, st := range c.st {
		if st.left > 0 {
			if m == nil {
				m = map[string]float64{}
			}
			m[statusNames[s]] = math.Ceil(st.left*10) / 10
		}
	}
	return m
}
