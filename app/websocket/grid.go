package websocket

import "math"

// foodGrid buckets the food by where it lies (a spatial hash on a square grid), so a creature looks only at the food
// in the cells about it rather than at all of it. The arena rebuilds it from a.food at the start of each step, which
// keeps a.food the one true list; nothing in a step adds food before grazing and the bots' choices are done with it.

const gridCell = 256.0 // px a side

type foodGrid struct {
	cols, rows int
	cells      [][]*foodItem
}

// maxFoodR is the biggest food's radius, for how far round a creature to look.
var maxFoodR = func() float64 {
	r := 0.0
	for _, k := range foodKinds {
		r = max(r, k.R)
	}
	return r
}()

func (g *foodGrid) build(food []*foodItem) {
	if g.cells == nil {
		g.cols, g.rows = int(math.Ceil(worldW/gridCell)), int(math.Ceil(worldH/gridCell))
		g.cells = make([][]*foodItem, g.cols*g.rows)
	}
	for i := range g.cells {
		clear(g.cells[i])
		g.cells[i] = g.cells[i][:0]
	}
	for _, f := range food {
		i := g.cell(f.x, f.y)
		g.cells[i] = append(g.cells[i], f)
	}
}

func (g *foodGrid) col(x float64) int { return max(0, min(g.cols-1, int(x/gridCell))) }
func (g *foodGrid) row(y float64) int { return max(0, min(g.rows-1, int(y/gridCell))) }

func (g *foodGrid) cell(x, y float64) int { return g.row(y)*g.cols + g.col(x) }

// near calls fn for each food in the cells that the square of half-side r about x, y touches: all the food within r
// of it, and some a little further, so fn checks the distance itself.
func (g *foodGrid) near(x, y, r float64, fn func(f *foodItem)) {
	if g.cells == nil {
		return
	}
	r = math.Abs(r)
	for cy := g.row(y - r); cy <= g.row(y+r); cy++ {
		for cx := g.col(x - r); cx <= g.col(x+r); cx++ {
			for _, f := range g.cells[cy*g.cols+cx] {
				fn(f)
			}
		}
	}
}
