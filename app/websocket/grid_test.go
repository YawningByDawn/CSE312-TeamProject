package websocket

import (
	"math"
	"math/rand/v2"
	"testing"
)

// A set's cells find, for any point, the circles that hold it in the set's order, as a walk through the set does.
func TestCirclesFindWhatAWalkFinds(t *testing.T) {
	a := newArena(rand.New(rand.NewPCG(1, 2)), 20)
	rng := rand.New(rand.NewPCG(9, 9))
	for _, s := range []*circles{&a.ponds, &a.bushes, &a.kelp, &a.islands, &a.tar, &a.lava, &a.ice, &a.rocks, &a.reefs} {
		for range 20000 {
			x, y := rng.Float64()*(worldW+400)-200, rng.Float64()*(worldH+400)-200
			if rng.IntN(2) == 0 { // near a circle's edge, where it matters
				c := s.list[rng.IntN(len(s.list))]
				ang := rng.Float64() * 2 * math.Pi
				x, y = c.X+math.Cos(ang)*c.R*(0.98+rng.Float64()*0.04), c.Y+math.Sin(ang)*c.R*(0.98+rng.Float64()*0.04)
			}
			var walk []int32
			for i, c := range s.list {
				if math.Hypot(x-c.X, y-c.Y) < c.R {
					walk = append(walk, int32(i))
				}
			}
			var cells []int32
			for i := s.next(x, y, -1); i >= 0; i = s.next(x, y, i) {
				cells = append(cells, i)
			}
			if len(walk) != len(cells) {
				t.Fatalf("at %v, %v: the walk finds %v, the cells %v", x, y, walk, cells)
			}
			for i := range walk {
				if walk[i] != cells[i] {
					t.Fatalf("at %v, %v: the walk finds %v, the cells %v", x, y, walk, cells)
				}
			}
		}
	}
}
