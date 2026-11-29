package websocket

import (
	"math"
	"slices"
)

// The world's grid: square cells gridCell px a side. foodGrid buckets the food on it (a spatial hash), so a creature
// looks only at the food in the cells about it rather than at all of it; circles index the map's terrain the same way.

const gridCell = 256.0 // px a side

var gridCols, gridRows = int(math.Ceil(worldW / gridCell)), int(math.Ceil(worldH / gridCell))

func gridCol(x float64) int { return max(0, min(gridCols-1, int(x/gridCell))) }
func gridRow(y float64) int { return max(0, min(gridRows-1, int(y/gridCell))) }

// foodGrid is the food by cell, packed as circles' indices are: cell i's food is items[start[i]:start[i+1]], in
// a.food's order. The arena rebuilds it from a.food at the start of each step, which keeps a.food the one true list;
// nothing in a step adds food before grazing and the bots' choices are done with it.
type foodGrid struct {
	start []int32
	cell  []int32 // each food's cell, while building
	items []*foodItem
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
	if g.start == nil {
		g.start = make([]int32, gridCols*gridRows+1)
	}
	clear(g.start)
	g.cell = g.cell[:0]
	for _, f := range food {
		i := int32(gridRow(f.y)*gridCols + gridCol(f.x))
		g.cell = append(g.cell, i)
		g.start[i+1]++
	}
	for i := range gridCols * gridRows {
		g.start[i+1] += g.start[i]
	}
	clear(g.items[min(len(food), len(g.items)):]) // let go of food gone since the last build
	g.items = slices.Grow(g.items[:0], len(food))[:len(food)]
	for k, f := range food { // start[i] runs on through cell i as it fills, ending at where cell i+1 starts
		i := g.cell[k]
		g.items[g.start[i]] = f
		g.start[i]++
	}
	copy(g.start[1:], g.start[:gridCols*gridRows]) // each cell's end is the next one's start
	g.start[0] = 0
}

// near calls fn for each food in the cells that the square of half-side r about x, y touches: all the food within r
// of it, and some a little further, so fn checks the distance itself.
func (g *foodGrid) near(x, y, r float64, fn func(f *foodItem)) {
	if g.start == nil {
		return
	}
	r = math.Abs(r)
	x0, x1 := gridCol(x-r), gridCol(x+r)
	for cy := gridRow(y - r); cy <= gridRow(y+r); cy++ { // a row's cells are side by side in items
		for _, f := range g.items[g.start[cy*gridCols+x0]:g.start[cy*gridCols+x1+1]] {
			fn(f)
		}
	}
}

// circles is one of the map's sets of circles (ponds, bushes, crags and the rest), fixed once made, with the index of
// each circle whose bounding square touches a cell listed under that cell in the set's order: a point is in a circle
// only if the circle is in the point's cell, so a lookup there finds what a walk through the whole set would, first
// to last. The cells are packed: cell i's indices are idx[start[i]:start[i+1]].
type circles struct {
	list  []circle
	start []int32
	idx   []int32
}

func newCircles(list []circle) circles {
	s := circles{list: list, start: make([]int32, gridCols*gridRows+1)}
	each := func(fn func(cell int, i int32)) {
		for i, c := range list {
			for cy := gridRow(c.Y - c.R); cy <= gridRow(c.Y+c.R); cy++ {
				for cx := gridCol(c.X - c.R); cx <= gridCol(c.X+c.R); cx++ {
					fn(cy*gridCols+cx, int32(i))
				}
			}
		}
	}
	each(func(cell int, _ int32) { s.start[cell+1]++ })
	for i := range gridCols * gridRows {
		s.start[i+1] += s.start[i]
	}
	s.idx = make([]int32, s.start[len(s.start)-1])
	fill := append([]int32(nil), s.start[:gridCols*gridRows]...)
	each(func(cell int, i int32) { s.idx[fill[cell]] = i; fill[cell]++ })
	return s
}

// cell is the indices, in order, of the circles that may hold x, y.
func (s *circles) cell(x, y float64) []int32 {
	if s.start == nil { // the zero value: the empty set
		return nil
	}
	i := gridRow(y)*gridCols + gridCol(x)
	return s.idx[s.start[i]:s.start[i+1]]
}

// next is the index of the first circle after index `after` that x, y is in, or -1.
func (s *circles) next(x, y float64, after int32) int32 {
	for _, i := range s.cell(x, y) {
		if c := &s.list[i]; i > after && math.Abs(x-c.X) < c.R && math.Hypot(x-c.X, y-c.Y) < c.R {
			return i
		}
	}
	return -1
}

// at is the first circle of the set that x, y is in, or nil.
func (s *circles) at(x, y float64) *circle {
	if i := s.next(x, y, -1); i >= 0 {
		return &s.list[i]
	}
	return nil
}
