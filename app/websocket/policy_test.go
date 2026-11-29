package websocket

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"io"
	"math"
	"math/rand/v2"
	"os"
	"slices"
	"testing"
)

func TestRankKeepsTheNearestFewInOrder(t *testing.T) {
	rng := rand.New(rand.NewPCG(1, 1))
	for range 1000 {
		ds := make([]float64, rng.IntN(20))
		for i := range ds {
			ds[i] = rng.Float64()
		}
		var buf [4]ranked[int]
		top := buf[:0]
		for i, d := range ds {
			top = rank(top, i, d)
		}
		sorted := slices.Sorted(slices.Values(ds))
		if len(top) != min(4, len(ds)) {
			t.Fatalf("%d kept of %d", len(top), len(ds))
		}
		for i, r := range top {
			if r.d != sorted[i] || ds[r.v] != r.d {
				t.Fatalf("%v from %v", top, ds)
			}
		}
	}
}

func TestTheBuiltInPolicyComputesWhatTheTrainerDid(t *testing.T) {
	if botPolicy == nil {
		t.Skip("no policy built in")
	}
	data, err := os.ReadFile("policy_check.json")
	if err != nil {
		t.Fatal(err)
	}
	var check struct {
		Obs    [][]float32 `json:"obs"`
		Logits [][]float32 `json:"logits"`
	}
	if err := json.Unmarshal(data, &check); err != nil || len(check.Obs) == 0 {
		t.Fatalf("the check: %v", err)
	}
	for i, obs := range check.Obs {
		got := botPolicy.logits(obs)
		for j, want := range check.Logits[i] {
			if math.Abs(float64(got[j]-want)) > 1e-3 {
				t.Fatalf("sample %d logit %d: Go %v, PyTorch %v", i, j, got[j], want)
			}
		}
	}
}

func TestObservationsAreTheirSizeAndInRange(t *testing.T) {
	a := newArena(rand.New(rand.NewPCG(1, 2)), 20)
	for _, c := range a.creatures[:40] {
		o := a.observe(c)
		if len(o) != obsSize {
			t.Fatalf("%d numbers, want %d", len(o), obsSize)
		}
		for i, v := range o {
			if math.IsNaN(float64(v)) || v < -1.5 || v > 1.5 {
				t.Fatalf("number %d is %v", i, v)
			}
		}
	}
}

func TestLearnedBotsPlay(t *testing.T) {
	if botPolicy == nil {
		t.Skip("no policy built in")
	}
	a := newArena(rand.New(rand.NewPCG(3, 4)), 20)
	learned := 0
	for _, c := range a.creatures {
		if c.bot != nil && !c.bot.apex {
			c.bot.learned = true
			learned++
		}
	}
	moved := 0
	start := map[*creature][2]float64{}
	for _, c := range a.creatures {
		start[c] = [2]float64{c.x, c.y}
	}
	for range 200 {
		a.step(0.05)
	}
	for c, p := range start {
		if c.dead == nil && math.Hypot(c.x-p[0], c.y-p[1]) > 50 {
			moved++
		}
	}
	if moved < learned/2 {
		t.Fatalf("%d of %d learned bots moved", moved, learned)
	}
}

func TestTheGymSpeaksItsProtocol(t *testing.T) {
	inR, inW := io.Pipe()
	var out bytes.Buffer
	done := make(chan error, 1)
	go func() { done <- RunGym(GymConfig{Agents: 4, Seed: 1, Repeat: 2, MaxSteps: 3}, inR, &out) }()
	n := 4
	step := n*obsSize*4 + n*4 + n + n*4 + n
	for range 4 { // past the agents' lives being cut short
		inW.Write(bytes.Repeat([]byte{2, 0, 0}, n))
	}
	inW.Close()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	b := out.Bytes()
	if string(b[:4]) != "GYM1" || binary.LittleEndian.Uint32(b[4:]) != 4 || binary.LittleEndian.Uint32(b[8:]) != obsSize {
		t.Fatalf("header %q", b[:12])
	}
	if (len(b)-12)%step != 0 || (len(b)-12)/step != 5 {
		t.Fatalf("%d bytes after the header, %d a step", len(b)-12, step)
	}
	// the third step cut every life short: done for all
	third := b[12+3*step:]
	dones := third[n*obsSize*4+n*4 : n*obsSize*4+n*4+n]
	if !bytes.Equal(dones, []byte{1, 1, 1, 1}) {
		t.Fatalf("dones after max steps: %v", dones)
	}
}

func TestEvaluatePitsLearnedBotsAgainstRuleBots(t *testing.T) {
	if botPolicy == nil {
		t.Skip("no policy built in")
	}
	learned, rule := Evaluate(1, 0.5, 30)
	if learned.Bots == 0 || rule.Bots == 0 || learned.Lifetime <= 0 || rule.XPPerMin <= 0 {
		t.Fatalf("learned %+v, rule %+v", learned, rule)
	}
}
