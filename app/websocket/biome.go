package websocket

import (
	"math"
	"slices"
)

// Biomes: the world is split into five, each with its own ground, terrain, food and creatures at home in it. The
// Ashen Peaks (volcano) run along the north, with lava that hurts anything not fireproof to stand in; Frostmarch
// (tundra) along the south, with ice that sends all but its own creatures sliding; Mirewood (swamp) in the west,
// thick with tar and murky ponds; the Fernlands (meadow) in the middle; and the sea in the east. The borders wave,
// and the client draws them from the same lines the server uses (`edges`).
//
// In the middle of the Fernlands lies a sixth, the Titan's Rift: home to every mythical creature (besides its own
// biome), and the only place ambrosia grows, the richest food there is, which only they can eat. A mythical creature
// that eats another there gains half as much again. So the mythical tiers have a place of their own to feed and
// fight, rather than hunting the small ones, who in turn gain little for their hunters (preyWorth) and waste away in
// the Rift, which is no home of theirs.

const (
	meadow     = "meadow"
	swamp      = "swamp"
	volcano    = "volcano"
	tundra     = "tundra"
	oceanBiome = "ocean"
	rift       = "rift"
	edgeStep   = 200.0 // px between the points of a biome border
	mapScale   = 2.0   // the world is this many times as wide and high as it was at first: borders and waves scale
	riftR      = 1700.0
	mythicTier = 7    // the first mythical tier, counting from 0
	riftBonus  = 1.5  // what a mythical creature gains for eating another in the Rift, times the usual
	lavaBurn   = 0.12 // the share of its health a creature loses a second in lava
)

// Away from home: a creature out of its home biome stops healing, and after awayGrace it loses awayDrain of its
// health a second until it is back.
const (
	awayGrace   = 8.0
	evolveGrace = 30.0 // just after evolving, to find a new home
	awayDrain   = 0.015
)

// preyWorth is the share of the usual xp and food a creature gets for eating one `gap` tiers smaller: little for
// picking on the small.
func preyWorth(gap int) float64 {
	switch {
	case gap >= 4:
		return 0.25
	case gap == 3:
		return 0.5
	}
	return 1
}

// atHome says whether a creature is in its home biome; for a mythical one, the Titan's Rift is home too.
func (a *arena) atHome(c *creature) bool {
	b := a.biomeAt(c.x, c.y)
	return b == c.kind().Home || b == rift && c.tier() >= mythicTier
}

// biomeOrder is the biomes bots live in, in a fixed order, so a seeded arena comes out the same each time.
var biomeOrder = []string{meadow, swamp, volcano, tundra, oceanBiome}

// biomeShare is roughly how much of the world each biome is, for spreading bots.
var biomeShare = map[string]float64{meadow: 0.28, swamp: 0.18, volcano: 0.15, tundra: 0.17, oceanBiome: 0.22}

// looseFood is what grows loose in each biome, and its share there.
var looseFood = map[string][]struct {
	name  string
	share float64
}{
	meadow:     {{"berry", 0.5}, {"mushroom", 0.3}, {"egg", 0.2}},
	swamp:      {{"mushroom", 0.45}, {"fernhead", 0.4}, {"berry", 0.15}},
	volcano:    {{"emberberry", 0.6}, {"egg", 0.25}, {"mushroom", 0.15}},
	tundra:     {{"frostberry", 0.55}, {"pinecone", 0.45}},
	oceanBiome: {{"krill", 0.55}, {"clam", 0.3}, {"fish", 0.15}},
	rift:       {{"ambrosia", 1}},
}

// foodTarget is how much loose food each biome grows back to.
var foodTarget = map[string]int{meadow: 1680, swamp: 1040, volcano: 880, tundra: 960, oceanBiome: 2080, rift: 150}

// edges are the biome borders: the volcano's southern edge and the tundra's northern one as y at x = i*edgeStep,
// and the swamp's eastern edge as x at y = i*edgeStep.
type edges struct {
	Volcano []float64 `json:"volcano"`
	Tundra  []float64 `json:"tundra"`
	Swamp   []float64 `json:"swamp"`
	Step    float64   `json:"step"`
}

func wave(a *arena, n int, base, at float64) []float64 {
	p1, p2 := a.rng.Float64()*6, a.rng.Float64()*6
	out := make([]float64, n)
	for i := range out {
		v := float64(i) * edgeStep
		out[i] = base + mapScale*(160*math.Sin(v/at+p1)+60*math.Sin(v/(at/3)+p2))
	}
	return out
}

func (a *arena) makeEdges() {
	a.edges = edges{
		Volcano: wave(a, int(worldW/edgeStep)+2, 1900*mapScale, 800*mapScale),
		Tundra:  wave(a, int(worldW/edgeStep)+2, 6100*mapScale, 850*mapScale),
		Swamp:   wave(a, int(worldH/edgeStep)+2, 2500*mapScale, 700*mapScale),
		Step:    edgeStep,
	}
}

func along(line []float64, v float64) float64 {
	f := max(0, v) / edgeStep
	i := min(int(f), len(line)-2)
	return line[i] + (line[i+1]-line[i])*(f-float64(i))
}

// biomeAt is the biome at x, y. Islands count as meadow.
func (a *arena) biomeAt(x, y float64) string {
	switch {
	case math.Abs(x-a.rift.X) < a.rift.R && math.Hypot(x-a.rift.X, y-a.rift.Y) < a.rift.R:
		return rift
	case a.inRiver(x, y):
		return oceanBiome // the river is the sea's
	case x > a.coastX(y) && a.islands.at(x, y) == nil:
		return oceanBiome
	case y < along(a.edges.Volcano, x):
		return volcano
	case y > along(a.edges.Tundra, x):
		return tundra
	case x < along(a.edges.Swamp, y):
		return swamp
	}
	return meadow
}

// pointIn is a random point in a biome on open ground (or open sea), or false if a few tries find none.
func (a *arena) pointIn(biome string, margin float64) (float64, float64, bool) {
	for range 40 {
		x, y := margin+a.rng.Float64()*(worldW-2*margin), margin+a.rng.Float64()*(worldH-2*margin)
		if a.biomeAt(x, y) != biome {
			continue
		}
		if t := a.terrain(x, y); biome != rift && ((t == ocean) != (biome == oceanBiome) || t == pond) {
			continue // the Rift's lake grows ambrosia too
		}
		if a.lava.at(x, y) != nil || a.tar.at(x, y) != nil {
			continue
		}
		return x, y, true
	}
	return 0, 0, false
}

// in is a scatter test: a circle that lies well inside one biome.
func (a *arena) in(biome string) func(x, y, r float64) bool {
	return func(x, y, r float64) bool {
		for _, d := range [][2]float64{{0, 0}, {r, 0}, {-r, 0}, {0, r}, {0, -r}} {
			if a.biomeAt(x+d[0], y+d[1]) != biome {
				return false
			}
		}
		if biome == oceanBiome {
			return x-r-220 > a.coastX(y)
		}
		return x+r+220 < a.coastX(y) && a.clearOfWater(x, y, r)
	}
}

// makeMap lays out the world: the coast and the biome borders, then each biome's terrain and food sources.
func (a *arena) makeMap() {
	p1, p2 := a.rng.Float64()*6, a.rng.Float64()*6
	for y := 0.0; y <= worldH+coastStep; y += coastStep {
		a.coast = append(a.coast, mapScale*(7600+260*math.Sin(y/(1100*mapScale)+p1)+120*math.Sin(y/(380*mapScale)+p2)))
	}
	a.makeEdges()
	// the Rift: in the middle of the Fernlands, between the swamp and the coast, the volcano and the tundra
	a.rift = circle{X: (mean(a.edges.Swamp) + mean(a.coast)) / 2, Y: (mean(a.edges.Volcano) + mean(a.edges.Tundra)) / 2, R: riftR}
	a.makeRiver()
	m, sw, vo, tu, oc, ri := a.in(meadow), a.in(swamp), a.in(volcano), a.in(tundra), a.in(oceanBiome), a.in(rift)
	var ponds, lava, ice, tar, bushes, rocks []circle
	taken := func() []circle { return slices.Concat(ponds, tar, lava, ice, bushes, rocks) }
	// n of something for each of the first map's, now there is mapScale² as much room
	n := func(k int) int { return int(float64(k) * mapScale * mapScale) }
	ponds = slices.Concat(a.scatter(n(6), 140, 280, nil, m), a.scatter(n(10), 130, 260, nil, sw))
	lava = a.scatter(n(12), 110, 230, nil, vo)
	ice = a.scatter(n(12), 160, 320, nil, tu)
	tar = slices.Concat(a.scatter(n(2), 110, 180, taken(), m), a.scatter(n(7), 110, 200, taken(), sw), a.scatter(n(3), 100, 160, taken(), vo))
	bushes = slices.Concat(a.scatter(n(70), 55, 95, taken(), m), a.scatter(n(60), 60, 105, taken(), sw), a.scatter(n(20), 50, 80, taken(), vo), a.scatter(n(35), 55, 95, taken(), tu))
	rocks = slices.Concat(a.scatter(n(18), 60, 110, taken(), m), a.scatter(n(18), 60, 110, taken(), vo), a.scatter(n(16), 60, 110, taken(), tu), a.scatter(n(6), 60, 100, taken(), sw),
		a.scatter(10, 70, 120, taken(), ri)) // the Rift's spires
	islands := a.scatter(n(5), 220, 380, nil, func(x, y, r float64) bool { return x-r-350 > a.coastX(y) })
	for _, isl := range islands { // each island has a fern, a rock and (in placeSources) a ginkgo tree
		at := a.rng.Float64() * 2 * math.Pi
		spot := func(k float64) (float64, float64) {
			return isl.X + math.Cos(at+k*2.1)*isl.R*0.45, isl.Y + math.Sin(at+k*2.1)*isl.R*0.45
		}
		x, y := spot(0)
		bushes = append(bushes, circle{X: x, Y: y, R: 55 + a.rng.Float64()*15})
		x, y = spot(1)
		rocks = append(rocks, circle{X: x, Y: y, R: 55 + a.rng.Float64()*20})
	}
	a.ponds, a.lava, a.ice, a.tar, a.bushes, a.rocks, a.islands = newCircles(ponds), newCircles(lava), newCircles(ice), newCircles(tar), newCircles(bushes), newCircles(rocks), newCircles(islands)
	kelp := a.scatter(n(50), 60, 110, islands, oc)
	a.kelp = newCircles(kelp)
	a.reefs = newCircles(a.scatter(n(24), 60, 100, slices.Concat(islands, kelp), oc))
	a.placeSources(map[string]func(x, y, r float64) bool{meadow: m, swamp: sw, volcano: vo, tundra: tu, oceanBiome: oc, rift: ri})
}

func mean(v []float64) float64 {
	total := 0.0
	for _, x := range v {
		total += x
	}
	return total / float64(len(v))
}

// lavaBurns hurts a creature standing in lava, unless it flies or is fireproof; it reports whether it did.
func (a *arena) lavaBurns(c *creature, dt float64) bool {
	if c.kind().Habitat == air || c.kind().Fireproof || a.lava.at(c.x, c.y) == nil {
		return false
	}
	c.hp -= lavaBurn * c.maxHP() * dt
	c.hurtAt = a.clock
	return true
}

// onIce says whether a creature slides: on ice, unless it flies or the tundra is its home.
func (a *arena) onIce(c *creature) bool {
	return c.kind().Habitat != air && c.kind().Home != tundra && (a.ice.at(c.x, c.y) != nil || a.theme == blizzard && a.grounded(c))
}
