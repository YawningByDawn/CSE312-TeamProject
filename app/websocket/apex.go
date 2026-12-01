package websocket

import (
	"encoding/json"
	"math"
)

// The apex: the mythical creature with the most xp on the server, crowned afresh every step. From the start there is
// one, an apex bot of the top tier that keeps to the Titan's Rift and guards it: it goes for anyone who comes in, one
// of its own tier first, and uses its skill on them whenever it is ready (intruder, botAttack). When it dies another
// comes after apexRespawn. A player who outgrows it takes the crown.
//
// The Rift takes on its apex's nature (its theme), each to its apex's advantage:
//   - inferno (a fire-born or volcano apex): the fire types hurt harder there (infernoMight);
//   - blizzard (a Frostmarch apex): the Rift is ice, and all but Frostmarch's own slide;
//   - flood (a sea apex): the Rift is under water; sea creatures hurt a little harder there (floodMight), and land
//     ones wade, though less slowly than in other water (riftPace);
//   - bog (a Mirewood apex): the Rift is a bog that slows all but Mirewood's own;
//   - storm (a Fernlands apex, of the sky): a gale drags everything on the ground round the Rift;
//   - calm, with no apex.
// Fliers are above the ice, the bog and the gale. Whatever the theme, a creature on the wrong ground in the Rift (a sea
// creature on its land, a land one in its water) is only a little slowed (riftPace), so every mythic can live there.

// The Rift's themes.
const (
	calm     = "calm"
	inferno  = "inferno"
	blizzard = "blizzard"
	flood    = "flood"
	bog      = "bog"
	storm    = "storm"
)

const (
	apexRespawn     = 90.0 // seconds after the apex bot dies before another comes
	apexXP          = 800  // xp the apex bot has beyond what reaching its tier takes
	apexBoostHunger = 0.3  // the share of a full hunger bar the apex bot keeps back from boosting into its own tier
	infernoMight    = 1.25 // what a fire type's hurts are worth in the Inferno, times
	floodMight      = 1.1  // and a sea creature's in the flood
	riftPace        = 0.85 // the share of its speed a creature keeps on the wrong ground in the Rift
	bogPace         = 0.6  // the share of its speed the bog leaves
	stormWind       = 90.0 // px a second the storm drags things round the Rift
)

// apexNames are the apex bots' names, by species.
var apexNames = map[string]string{"Phoenix": "Cinderking", "Frost Wyrm": "Rimefang", "Jormungandr": "Worldcoil"}

// themeOf is what a species makes of the Rift as its apex.
func themeOf(sp *species) string {
	switch {
	case sp.Fireproof || sp.Home == volcano:
		return inferno
	case sp.Home == tundra:
		return blizzard
	case sp.Home == oceanBiome:
		return flood
	case sp.Home == swamp:
		return bog
	}
	return storm
}

// crown finds the apex and the Rift's theme, keeps an apex bot about, and makes the apex's part of the state
// messages.
func (a *arena) crown(dt float64) {
	if a.apexBot != nil && a.apexBot.dead != nil {
		a.apexBot, a.apexTimer = nil, apexRespawn
	}
	if a.apexBot == nil {
		if a.apexTimer -= dt; a.apexTimer <= 0 {
			a.spawnApex()
		}
	}
	var top *creature
	for _, c := range a.creatures {
		if c.dead == nil && c.tier() >= mythicTier && (top == nil || c.xp > top.xp) {
			top = c
		}
	}
	a.apex, a.theme = top, calm
	if top != nil {
		a.theme = themeOf(top.kind())
	}
	type apexView struct {
		Theme string          `json:"theme"`
		ID    int             `json:"id,omitempty"`
		Sp    int             `json:"sp"`
		Name  json.RawMessage `json:"name,omitempty"`
	}
	v := apexView{Theme: a.theme, Sp: -1}
	if top != nil {
		v.ID, v.Sp, v.Name = top.id, top.sp, top.nameJSON
	}
	a.apexJSON, _ = json.Marshal(v)
}

// spawnApex brings in an apex bot: one of the top tier, in the Rift.
func (a *arena) spawnApex() {
	var tops []int
	for i, s := range speciesList {
		if s.Tier == topTier {
			tops = append(tops, i)
		}
	}
	sp := tops[a.rng.IntN(len(tops))]
	name := apexNames[speciesList[sp].Name]
	if name == "" {
		name = a.botName()
	}
	b := &brain{heading: a.rng.Float64() * 2 * math.Pi, wary: 1, bold: 0.8, lifespan: math.Inf(1), apex: true, role: hunter}
	c := a.add(name, sp, cumulativeXP(topTier)+apexXP, b, rift)
	// a boss: upgraded as a player would be by the top, and hardest to bring down
	c.biteLv, c.abilityLv, c.hpLv, c.regenLv, c.speedLv = 3, 3, 4, 3, 1
	c.hp = c.maxHP()
	if c.kind().Habitat == sea { // in the lake, where it can swim whoever is apex
		c.x, c.y = a.riftSpot(c)
	}
	a.apexBot, a.apexTimer = c, apexRespawn
}

// intruder is who the apex bot c goes for: the nearest creature in the Rift it can see, one of its own tier (that can
// hurt it) before any smaller one. A hungry apex leaves the smaller ones to its usual hunting, which feeds it.
func (a *arena) intruder(c *creature, hungry bool) *creature {
	var best *creature
	bd := math.Inf(1)
	for _, o := range a.creatures {
		if o == c || o.dead != nil || o.hidden || o.guard > 0 || apart(c, o) || !a.inRift(o) {
			continue
		}
		d := math.Hypot(o.x-c.x, o.y-c.y)
		if o.tier() >= c.tier() {
			d -= 2 * a.rift.R // nearer than anything smaller
		} else if hungry {
			continue
		}
		if d < bd {
			best, bd = o, d
		}
	}
	return best
}

// riftSpot is a place in the Rift for c to make for: one it fits (the lake, for a sea creature while the Rift is dry).
func (a *arena) riftSpot(c *creature) (float64, float64) {
	for range 12 {
		if x, y, ok := a.pointIn(rift, 200); ok && a.fits(c.kind().Habitat, x, y) {
			return x, y
		}
	}
	ang := a.rng.Float64() * 2 * math.Pi
	return a.lake.X + math.Cos(ang)*a.lake.R*0.5, a.lake.Y + math.Sin(ang)*a.lake.R*0.5
}

// inRift says whether a creature is in the Titan's Rift.
func (a *arena) inRift(c *creature) bool {
	return math.Abs(c.x-a.rift.X) < a.rift.R && math.Hypot(c.x-a.rift.X, c.y-a.rift.Y) < a.rift.R
}

// grounded says whether the Rift's ice, bog and gale reach a creature: it is in the Rift, and does not fly.
func (a *arena) grounded(c *creature) bool {
	return c.kind().Habitat != air && a.inRift(c)
}

// might is what a creature's hurts are worth where it is, times: more in the Rift for the apex's own kind.
func (a *arena) might(c *creature) float64 {
	sp := c.kind()
	switch {
	case a.theme == inferno && (sp.Fireproof || sp.Home == volcano) && a.inRift(c):
		return infernoMight
	case a.theme == flood && sp.Home == oceanBiome && a.inRift(c):
		return floodMight
	}
	return 1
}

// gale drags a creature in a stormy Rift round its middle.
func (a *arena) gale(c *creature, dt float64) {
	if a.theme != storm || !a.grounded(c) {
		return
	}
	dx, dy := c.x-a.rift.X, c.y-a.rift.Y
	d := math.Hypot(dx, dy)
	if d < 1 {
		return
	}
	c.x += -dy / d * stormWind * dt
	c.y += dx / d * stormWind * dt
}
