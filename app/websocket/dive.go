package websocket

// Diving: a sea or amphibious creature in water (the sea or a pond) can dive under the surface. Down there nothing on
// the surface can see, bite or hit it, and it cannot bite or hit anything on the surface either, nor use its skill;
// creatures that are both under water fight as usual. A dive lasts as long as the creature's breath: its oxygen runs
// down while it is under (faster for an amphibious creature than a sea one), and it comes back up when the oxygen runs
// out or it leaves the water. Back at the surface it breathes again, and cannot dive again until diveCooldown has
// passed, so it cannot bob up and down to dodge. Other players see only ripples and bubbles where a diver is.

const (
	maxOxygen     = 100.0
	seaDiveFor    = 10.0 // seconds a sea creature can stay under on a full breath
	amphDiveFor   = 6.0  // and an amphibious one
	breatheFor    = 5.0  // seconds to fill up again at the surface
	minDiveOxygen = 25.0 // the least it needs to dive
	diveSpeed     = 0.9  // the share of its speed it keeps under water
	diveCooldown  = 4.0  // seconds after coming up before it can dive again
)

// divers can dive: sea and amphibious creatures.
func divers(c *creature) bool {
	h := c.kind().Habitat
	return h == sea || h == amph
}

// canDive says whether a creature could dive now: a diver, in water, with breath enough, not stopped, and not just up.
func canDive(c *creature) bool {
	return divers(c) && c.wet && !c.diving && c.oxygen >= minDiveOxygen && c.diveCd == 0 && !c.stopped()
}

// dive takes a creature under, or brings it back up if it is under already.
func (a *arena) dive(c *creature) {
	switch {
	case c.dead != nil:
	case c.diving:
		c.surface()
	case canDive(c):
		c.diving, c.charging, c.guard = true, 0, 0
	}
}

// breathe runs a creature's oxygen down while it is under and up while it is not, and brings it up when it is out of
// breath or out of the water.
func (c *creature) breathe(dt float64) {
	if !c.diving {
		c.oxygen = min(maxOxygen, c.oxygen+maxOxygen/breatheFor*dt)
		c.diveCd = max(0, c.diveCd-dt)
		return
	}
	lasts := seaDiveFor
	if c.kind().Habitat == amph {
		lasts = amphDiveFor
	}
	c.oxygen = max(0, c.oxygen-maxOxygen/lasts*dt)
	if c.oxygen == 0 || !c.wet || !divers(c) {
		c.surface()
	}
}

// surface brings a diver up, and starts the wait before it can dive again.
func (c *creature) surface() {
	c.diving, c.diveCd = false, diveCooldown
}

// apart says whether two creatures are on either side of the surface, so they cannot touch.
func apart(p, q *creature) bool { return p.diving != q.diving }
