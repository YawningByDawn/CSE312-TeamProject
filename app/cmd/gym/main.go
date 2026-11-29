// Command gym runs Gobble Grove's arena headless, for training learned bots (app/training/train.py starts it and
// talks to it over stdin and stdout), or with -eval, pits learned bots against rule-driven ones and prints how each
// fared as JSON.
package main

import (
	"encoding/json"
	"flag"
	"log"
	"os"

	"github.com/YawningByDawn/CSE312-TeamProject/app/websocket"
)

func main() {
	agents := flag.Int("agents", 64, "learning agents in the arena")
	seed := flag.Uint64("seed", 1, "the arena's seed")
	repeat := flag.Int("repeat", 2, "ticks (of 0.05 s) a step")
	maxSteps := flag.Int("max", 1500, "steps before an agent's life is cut short")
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
	if *eval {
		learned, rule := websocket.Evaluate(*seed, *share, *secs)
		json.NewEncoder(os.Stdout).Encode(map[string]websocket.EvalResult{"learned": learned, "rule": rule})
		return
	}
	cfg := websocket.GymConfig{Agents: *agents, Seed: *seed, Repeat: *repeat, MaxSteps: *maxSteps}
	if err := websocket.RunGym(cfg, os.Stdin, os.Stdout); err != nil {
		log.Fatal(err)
	}
}
