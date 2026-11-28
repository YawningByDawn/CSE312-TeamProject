package websocket

import "math"

// The river: from a lake in the middle of the Titan's Rift it winds east through the Fernlands to the sea, so sea
// creatures can swim to the Rift rather than strand themselves on land to get there. Its water is the sea's (terrain
// ocean, biome ocean: a sea creature in it is at home and at full pace), land creatures wade across it slowly, and
// nothing is placed on it. The lake lies in the Rift, so it is the Rift's: ambrosia grows in it as well as on its
// shores, and a mythical sea creature is at home there.

const (
	riverHalf = 150.0 // px from the river's middle to either bank
	riverStep = 150.0 // px east between the points of its middle
	lakeR     = 520.0 // the lake in the middle of the Rift
)

// river is the river's middle, west to east, a point every riverStep of x, and how far either side its banks lie.
type river struct {
	Pts  [][2]float64 `json:"pts"`
	Half float64      `json:"half"`
}

// makeRiver lays the lake in the Rift's middle and the river from it to the sea: straight out of the lake, then
// winding, and on past the coast.
func (a *arena) makeRiver() {
	a.lake = circle{X: a.rift.X, Y: a.rift.Y, R: lakeR}
	a.river = river{Half: riverHalf}
	phase := a.rng.Float64() * 2 * math.Pi
	x0 := a.lake.X + a.lake.R*0.4
	for x := x0; x < worldW-riverHalf; x += riverStep {
		k := min(1, (x-x0)/900)
		y := a.lake.Y + k*(420*math.Sin((x-x0)/1100+phase)+180*math.Sin((x-x0)/420+phase*2))
		a.river.Pts = append(a.river.Pts, [2]float64{x, y})
		if x > a.coastX(y)+500 {
			break
		}
	}
}

// riverDist is how far x, y is from the river's middle.
func (a *arena) riverDist(x, y float64) float64 {
	pts := a.river.Pts
	if len(pts) < 2 {
		return math.Inf(1)
	}
	i := max(0, min(len(pts)-2, int((x-pts[0][0])/riverStep)))
	best := math.Inf(1)
	for j := max(0, i-2); j <= min(len(pts)-2, i+2); j++ {
		best = min(best, segDist(x, y, pts[j], pts[j+1]))
	}
	return best
}

// segDist is how far x, y is from the segment p-q.
func segDist(x, y float64, p, q [2]float64) float64 {
	dx, dy := q[0]-p[0], q[1]-p[1]
	k := 0.0
	if l := dx*dx + dy*dy; l > 0 {
		k = max(0, min(1, ((x-p[0])*dx+(y-p[1])*dy)/l))
	}
	return math.Hypot(x-p[0]-k*dx, y-p[1]-k*dy)
}

// inRiver says whether x, y is in the river (not the lake).
func (a *arena) inRiver(x, y float64) bool {
	return a.riverDist(x, y) < riverHalf
}

// inLake says whether x, y is in the Rift's lake.
func (a *arena) inLake(x, y float64) bool {
	return math.Abs(x-a.lake.X) < a.lake.R && math.Hypot(x-a.lake.X, y-a.lake.Y) < a.lake.R
}

// clearOfWater says whether a circle at x, y of radius r keeps a margin from the river and the lake.
func (a *arena) clearOfWater(x, y, r float64) bool {
	return a.riverDist(x, y) > r+riverHalf+40 && math.Hypot(x-a.lake.X, y-a.lake.Y) > r+a.lake.R+40
}
