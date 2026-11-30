package websocket

import (
	"encoding/binary"
	"hash/fnv"
	"math"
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

// liveArena is the arena as the hub starts it, seeded: its 240 bots, learnedShare of them steered by the policy.
func liveArena() *arena {
	a := newArena(rand.New(rand.NewPCG(1, 2)), 20)
	a.learn(learnedShare)
	return a
}

// TestSeededArenaStepsAsItDid digests the live arena's world message, then steps it with two players for 60 s and
// digests every creature, food, shot and both players' views each tick. A speedup leaves the digest as it is; a change to the rules changes it, and
// then the new digest is written here with the change.
func TestSeededArenaStepsAsItDid(t *testing.T) {
	const want = uint64(0x49950cf6400c64ec)
	a := liveArena()
	h := fnv.New64a()
	h.Write(a.world)
	var buf []byte
	num := func(vs ...float64) {
		for _, v := range vs {
			buf = binary.LittleEndian.AppendUint64(buf, math.Float64bits(v))
		}
	}
	var me [2]*creature
	for i := range 20 * 60 {
		for k := range me {
			if me[k] == nil || me[k].dead != nil {
				me[k] = a.spawn("p")
			}
			ang := float64(i)*0.05 + float64(k)*math.Pi
			me[k].dx, me[k].dy = math.Cos(ang), math.Sin(ang)
			if i%40 == k*20 {
				a.boost(me[k])
				a.useAbility(me[k])
			}
		}
		a.step(0.05)
		buf = buf[:0]
		num(a.clock, float64(a.nextID), float64(len(a.creatures)), float64(len(a.food)), float64(len(a.shots)))
		for _, c := range a.creatures {
			num(float64(c.id), float64(c.sp), c.x, c.y, c.vx, c.vy, c.angle, c.dx, c.dy, c.hp, c.hunger, c.xp, c.away)
			if c.bot != nil {
				num(float64(c.bot.mode), c.bot.goalX, c.bot.goalY, c.bot.heading, c.bot.rethink)
			}
		}
		for _, f := range a.food {
			num(float64(f.id), float64(f.kind), f.x, f.y)
		}
		for _, s := range a.shots {
			num(float64(s.id), s.x, s.y)
		}
		buf = append(buf, a.board...)
		for _, c := range me {
			buf = append(buf, a.view(viewer{cr: c})...)
		}
		h.Write(buf)
	}
	if got := h.Sum64(); got != want {
		t.Fatalf("digest %#x, want %#x", got, want)
	}
}

// BenchmarkTick steps the live arena as the hub does, with no players.
func BenchmarkTick(b *testing.B) {
	a := liveArena()
	players := map[string]*player{}
	lb := newLobbies(func(string, []byte) {})
	for b.Loop() {
		tick(players, lb, a, 1.0/20)
	}
	r := a.prof.report(20)
	b.ReportMetric(float64(r.Tick.P50), "p50-ms")
	b.ReportMetric(float64(r.Tick.P95), "p95-ms")
	b.ReportMetric(float64(r.Phases["think"].P50), "think-ms")
}

// BenchmarkView encodes one player's view of the live arena, as each connected player's tick costs it: first-B the
// bytes of a first view, B of one to a client that holds the view before.
func BenchmarkView(b *testing.B) {
	a := liveArena()
	me := a.spawn("p")
	for range 100 {
		a.step(0.05)
	}
	held := &seen{} // a client that holds the view before, as every player's after their first
	full := len(a.view(viewer{cr: me, seen: held}))
	n := 0
	for b.Loop() {
		n = len(a.view(viewer{cr: me, seen: held}))
	}
	b.ReportMetric(float64(full), "first-B")
	b.ReportMetric(float64(n), "B")
}
