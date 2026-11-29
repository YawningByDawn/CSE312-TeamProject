package websocket

import (
	"bytes"
	"encoding/binary"
	"encoding/json"
	"io"
	"math"
	"math/rand/v2"
	"os"
	"testing"
)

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
		inW.Write(bytes.Repeat([]byte{2, 0, 0, 0}, n))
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

func TestRefugedKnowsWhatIsOutOfAPredatorsReach(t *testing.T) {
	a := newTestArena()
	rex := put(t, a, "rex", "T-Rex", 3000, 3000)
	compy := put(t, a, "ann", "Compy", 3200, 3000)
	if threatened, safe := a.refuged(compy); !threatened || safe {
		t.Fatalf("a compy in the open by a t-rex: threatened %v, safe %v", threatened, safe)
	}
	a.bushes = []circle{{X: 3200, Y: 3000, R: 90}}
	a.step(0.05)
	if _, safe := a.refuged(compy); !compy.hidden || !safe {
		t.Fatal("a compy in a fern is not safe")
	}
	a.bushes = nil
	raptor := put(t, a, "bea", "Raptor", 3000, 3300)
	a.rocks = []circle{{X: 3000, Y: 3300, R: 100}}
	if _, safe := a.refuged(raptor); !safe {
		t.Fatal("a raptor on a rock is not safe from a t-rex")
	}
	put(t, a, "cy", "Pteranodon", 3000, 3450) // a flier reaches the rock
	if _, safe := a.refuged(raptor); safe {
		t.Fatal("a raptor on a rock is safe from a flier")
	}
	rex.x, rex.y = 9000, 9000
	far := put(t, a, "dee", "Raptor", 15000, 3000)
	if threatened, _ := a.refuged(far); threatened {
		t.Fatal("threatened with nothing near")
	}
}

func TestTheSmallCreaturesPolicyComputesWhatTheTrainerDid(t *testing.T) {
	if smallPolicy == nil {
		t.Skip("no small creatures' policy built in")
	}
	data, err := os.ReadFile("policy_small_check.json")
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
		got := smallPolicy.logits(obs)
		for j, want := range check.Logits[i] {
			if math.Abs(float64(got[j]-want)) > 1e-3 {
				t.Fatalf("sample %d logit %d: Go %v, PyTorch %v", i, j, got[j], want)
			}
		}
	}
}

func TestSmallCreaturesUseTheirOwnPolicy(t *testing.T) {
	if botPolicy == nil || smallPolicy == nil {
		t.Skip("not both policies built in")
	}
	a := newTestArena()
	small := put(t, a, "ann", "Raptor", 3000, 3000)
	big := put(t, a, "bea", "T-Rex", 3000, 3500)
	if policyFor(small) != smallPolicy || policyFor(big) != botPolicy {
		t.Fatal("the wrong policy steers a raptor or a t-rex")
	}
}

func TestTheGymEndsALifeThatOutgrowsItsTiers(t *testing.T) {
	inR, inW := io.Pipe()
	var out bytes.Buffer
	done := make(chan error, 1)
	go func() {
		done <- RunGym(GymConfig{Agents: 2, Seed: 1, Repeat: 1, MaxSteps: 1000, MaxTier: -1}, inR, &out) // every tier is past it
	}()
	inW.Write(bytes.Repeat([]byte{8, 0, 0, 0}, 2))
	inW.Close()
	if err := <-done; err != nil {
		t.Fatal(err)
	}
	n, step := 2, 2*obsSize*4+2*4+2+2*4+2
	dones := out.Bytes()[12+step+n*obsSize*4+n*4:][:n]
	if !bytes.Equal(dones, []byte{1, 1}) {
		t.Fatalf("dones %v", dones)
	}
}

func TestDemosRecordWhatRuleBotsSawAndChose(t *testing.T) {
	var out bytes.Buffer
	if err := RecordDemos(1, 500, 3, &out); err != nil {
		t.Fatal(err)
	}
	b := out.Bytes()
	row := obsSize*4 + 5
	if string(b[:4]) != "DEM1" || binary.LittleEndian.Uint32(b[4:]) != obsSize || (len(b)-8) != 500*row {
		t.Fatalf("header %q, %d bytes", b[:8], len(b))
	}
	stops := 0
	for i := range 500 {
		ch := b[8+i*row+obsSize*4:][:5]
		if ch[0] >= moveChoices || ch[1] > 1 || ch[2] > 1 || ch[3] > 1 || ch[4] > 1 {
			t.Fatalf("sample %d chose %v", i, ch)
		}
		if ch[0] == moveChoices-1 {
			stops++
		}
		if tier := math.Float32frombits(binary.LittleEndian.Uint32(b[8+i*row:])) * 10; tier > 3.01 {
			t.Fatalf("sample %d is of tier %v, past the most asked for", i, tier)
		}
	}
	if stops == 500 {
		t.Fatal("every bot stood still")
	}
}
