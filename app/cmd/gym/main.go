// Command gym runs Gobble Grove's arena headless, for training learned bots (app/training/train.py starts it and
// talks to it over stdin and stdout); with -eval, pits learned bots against rule-driven ones and prints how each
// fared as JSON; with -demos, records the rule-driven bots' observations and choices for behaviour cloning
// (app/training/clone.py).
package main

import (
	"encoding/json"
	"flag"
	"log"
	"os"

	"github.com/YawningByDawn/CSE312-TeamProject/app/websocket"
)

func main() {
	d := websocket.DefaultGym()
	agents := flag.Int("agents", d.Agents, "learning agents in the arena")
	seed := flag.Uint64("seed", d.Seed, "the arena's seed")
	repeat := flag.Int("repeat", d.Repeat, "ticks (of 0.05 s) a step")
	maxSteps := flag.Int("max", d.MaxSteps, "steps before an agent's life is cut short")
	hurt := flag.Float64("hurt", d.Hurt, "the penalty for losing all its health")
	death := flag.Float64("death", d.Death, "the penalty for dying")
	tier := flag.Float64("tier", d.Tier, "the reward for each tier an agent evolves up")
	hide := flag.Float64("hide", d.Hide, "the reward for each step out of reach of every predator near it")
	kill := flag.Float64("kill", d.Kill, "the reward for each creature eaten, times what it was worth")
	hit := flag.Float64("hit", d.Hit, "the reward for each whole max health of others' taken away, times what they were worth")
	still := flag.Float64("still", d.Still, "the penalty for each step an agent hardly moves without hiding")
	minTier := flag.Int("mintier", d.MinTier, "the lowest tier agents are born at, counting from 0")
	maxTier := flag.Int("maxtier", d.MaxTier, "the highest tier agents are born at; one that evolves past it ends its life")
	small := flag.String("small", "", "a small creatures' policy JSON to use instead of the built-in one (for -eval)")
	demos := flag.String("demos", "", "record the rule-driven bots' observations and choices to this file instead (for behaviour cloning)")
	samples := flag.Int("samples", 400000, "how many to record (for -demos); bots up to -maxtier")
	eval := flag.Bool("eval", false, "pit learned bots against rule-driven ones instead")
	policy := flag.String("policy", "", "a policy JSON to use instead of the built-in one (for -eval)")
	share := flag.Float64("share", 0.5, "the share of bots that are learned (for -eval)")
	secs := flag.Float64("secs", 600, "seconds of game to run (for -eval)")
	flag.Parse()
	if *policy != "" {
		data, err := os.ReadFile(*policy)
		if err != nil {
			log.Fatal(err)
		}
		if err := websocket.LoadPolicy(data); err != nil {
			log.Fatal(err)
		}
	}
	if *small != "" {
		data, err := os.ReadFile(*small)
		if err != nil {
			log.Fatal(err)
		}
		if err := websocket.LoadSmallPolicy(data); err != nil {
			log.Fatal(err)
		}
	}
	if *demos != "" {
		f, err := os.Create(*demos)
		if err != nil {
			log.Fatal(err)
		}
		if err := websocket.RecordDemos(*seed, *samples, *maxTier, f); err != nil {
			log.Fatal(err)
		}
		if err := f.Close(); err != nil {
			log.Fatal(err)
		}
		return
	}
	if *eval {
		learned, rule := websocket.Evaluate(*seed, *share, *secs)
		json.NewEncoder(os.Stdout).Encode(map[string]websocket.EvalResult{"learned": learned, "rule": rule})
		return
	}
	cfg := websocket.GymConfig{Agents: *agents, Seed: *seed, Repeat: *repeat, MaxSteps: *maxSteps, Hurt: *hurt, Death: *death, Tier: *tier, Hide: *hide, Kill: *kill, Hit: *hit, Still: *still, MinTier: *minTier, MaxTier: *maxTier}
	if err := websocket.RunGym(cfg, os.Stdin, os.Stdout); err != nil {
		log.Fatal(err)
	}
}
