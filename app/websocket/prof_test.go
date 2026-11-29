package websocket

import (
	"math/rand/v2"
	"testing"
)

func TestTickReportSpreadsTheLastTicks(t *testing.T) {
	var p tickProf
	for i := range profTicks + 10 { // the ring keeps the last profTicks
		p.begin()
		p.row[phMove] = float32(i % 100)
		p.end()
	}
	r := p.report(20)
	if r.Ticks != profTicks || r.Rate != 20 {
		t.Fatalf("ticks %d rate %d", r.Ticks, r.Rate)
	}
	if m := r.Phases["move"]; m.Max != 99 || m.P50 < 40 || m.P50 > 60 || m.P95 < 90 {
		t.Fatalf("move %+v", m)
	}
	if r.Tick.Max < r.Phases["move"].Max {
		t.Fatalf("tick %+v under its phase", r.Tick)
	}
}

func TestTickTimerAllocatesNothing(t *testing.T) {
	var p tickProf
	if n := testing.AllocsPerRun(100, func() { p.begin(); p.lap(phThink); p.lap(phViews); p.end() }); n != 0 {
		t.Fatalf("%v allocs a tick", n)
	}
}

// BenchmarkTick steps the full arena (its 240 bots, food and map) as the hub does, with no players.
func BenchmarkTick(b *testing.B) {
	a := newArena(rand.New(rand.NewPCG(1, 2)), 20)
	players := map[string]*player{}
	lb := newLobbies(func(string, []byte) {})
	for b.Loop() {
		tick(players, lb, a, 1.0/20)
	}
	r := a.prof.report(20)
	b.ReportMetric(float64(r.Tick.P50), "p50-ms")
	b.ReportMetric(float64(r.Tick.P95), "p95-ms")
}
