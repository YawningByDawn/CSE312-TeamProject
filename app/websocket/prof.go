package websocket

import (
	"slices"
	"sync"
	"sync/atomic"
	"time"

	"github.com/gofiber/fiber/v3"
)

// The tick's timer: each tick's phases, in ms, over the last profTicks ticks. The hub's arena publishes its timer, and
// GET /api/tick reads it as p50, p95 and max a phase (docs/perf.md). A lap is one clock read into a fixed row: the
// timer allocates nothing while it runs.

type phase int

const (
	phInput  phase = iota // the players' input onto their creatures (hub.go tick)
	phThink               // the bots decide
	phMove                // every creature moves
	phRules               // skills, grazing, contact, statuses, metabolism
	phUpkeep              // borders, food and bots restocked, the apex, the board
	phViews               // each player's view encoded and sent (hub.go tick)
	nPhase
)

var phaseNames = [nPhase]string{"input", "think", "move", "rules", "upkeep", "views"}

const profTicks = 256

type tickProf struct {
	at   time.Time
	row  [nPhase]float32
	mu   sync.Mutex // the ring, between the hub and the route
	ring [profTicks][nPhase]float32
	n    int
}

// begin starts a tick's row.
func (p *tickProf) begin() {
	p.row = [nPhase]float32{}
	p.at = time.Now()
}

// lap credits the time since the last lap to `ph`.
func (p *tickProf) lap(ph phase) {
	t := time.Now()
	p.row[ph] += float32(t.Sub(p.at).Seconds() * 1000)
	p.at = t
}

// end puts the tick's row in the ring.
func (p *tickProf) end() {
	p.mu.Lock()
	p.ring[p.n%profTicks] = p.row
	p.n++
	p.mu.Unlock()
}

// spread is p50, p95 and max of some ms.
type spread struct {
	P50 float32 `json:"p50"`
	P95 float32 `json:"p95"`
	Max float32 `json:"max"`
}

func spreadOf(v []float32) spread {
	slices.Sort(v)
	if len(v) == 0 {
		return spread{}
	}
	return spread{v[len(v)/2], v[len(v)*95/100], v[len(v)-1]}
}

// tickReport is what /api/tick answers.
type tickReport struct {
	Rate   int               `json:"rate"`
	Ticks  int               `json:"ticks"`
	Tick   spread            `json:"tick"`
	Phases map[string]spread `json:"phases"`
}

func (p *tickProf) report(rate int) tickReport {
	p.mu.Lock()
	rows := p.ring[:min(p.n, profTicks)]
	cols := make([][]float32, nPhase+1)
	for _, r := range rows {
		var t float32
		for ph, ms := range r {
			cols[ph] = append(cols[ph], ms)
			t += ms
		}
		cols[nPhase] = append(cols[nPhase], t)
	}
	p.mu.Unlock()
	out := tickReport{Rate: rate, Ticks: len(rows), Tick: spreadOf(cols[nPhase]), Phases: map[string]spread{}}
	for ph, name := range phaseNames {
		out.Phases[name] = spreadOf(cols[ph])
	}
	return out
}

// hubArena is the hub's arena, once it runs.
var hubArena atomic.Pointer[arena]

func tickStats(c fiber.Ctx) error {
	a := hubArena.Load()
	if a == nil {
		return c.SendStatus(fiber.StatusServiceUnavailable)
	}
	return c.JSON(a.prof.report(a.rate))
}
