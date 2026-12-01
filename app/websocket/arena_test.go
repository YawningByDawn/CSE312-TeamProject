package websocket

import (
	"encoding/json"
	"maps"
	"math"
	"math/rand/v2"
	"slices"
	"strings"
	"testing"
)

// newTestArena keeps the map's coast (the sea is east of x = 14600 or so), the Rift (about 10100, 8000) and biome borders but nothing else: no food,
// bots (nor an apex bot), bushes, kelp, ponds, islands, tar, lava, ice, crags or food sources, and nothing grows back.
// The river and the Rift's lake stay.
func newTestArena() *arena {
	a := newArena(rand.New(rand.NewPCG(1, 2)), 20)
	a.creatures, a.food, a.sources = nil, nil, nil
	a.bushes, a.kelp, a.ponds, a.islands, a.tar, a.rocks, a.reefs, a.lava, a.ice = circles{}, circles{}, circles{}, circles{}, circles{}, circles{}, circles{}, circles{}, circles{}
	a.foodTarget, a.minBots, a.totalCreatures = map[string]int{}, 0, 0
	a.apex, a.apexBot, a.apexTimer, a.theme = nil, nil, math.Inf(1), calm // no apex bot, and none comes
	return a
}

func spOf(t *testing.T, name string) int {
	for i, s := range speciesList {
		if s.Name == name {
			return i
		}
	}
	t.Fatalf("no species %q", name)
	return -1
}

// put adds a player's creature of the named species at x, y, with full hp and no spawn protection.
func put(t *testing.T, a *arena, name, species string, x, y float64) *creature {
	c := a.spawn(name)
	c.sp, c.x, c.y, c.guard = spOf(t, species), x, y, 0
	c.hp = c.maxHP()
	return c
}

func TestTheTreeGrowsOneTierAtATimeAndBothWaysReachTheTop(t *testing.T) {
	reached := map[int]bool{starter: true}
	for changed := true; changed; {
		changed = false
		for i := range speciesList {
			for _, n := range speciesList[i].Next {
				if speciesList[n].Tier != speciesList[i].Tier+1 || speciesList[n].R <= speciesList[i].R {
					t.Fatalf("%s -> %s is not one tier up", speciesList[i].Name, speciesList[n].Name)
				}
				if reached[i] && !reached[n] {
					reached[n], changed = true, true
				}
			}
		}
	}
	for i, s := range speciesList {
		if !reached[i] {
			t.Errorf("nothing evolves into %s", s.Name)
		}
		if s.Tier < topTier && len(s.Next) == 0 {
			t.Errorf("%s is a dead end", s.Name)
		}
	}
	if !reached[spOf(t, "Leviathan")] || !reached[spOf(t, "Dragon")] {
		t.Fatal("a top is out of reach")
	}
}

func TestABiggerCreatureBitesASmallerOneThatBitesBackAndRuns(t *testing.T) {
	a := newTestArena()
	rex := put(t, a, "ann", "T-Rex", 1000, 1000)
	rex.angle = 0 // facing the raptor, not showing it its tail
	raptor := put(t, a, "bea", "Raptor", 1060, 1000)
	raptor.angle = math.Pi // facing the rex, to bite back
	a.step(0.05)
	if raptor.dead != nil || raptor.hp >= raptor.maxHP() {
		t.Fatalf("after one bite the raptor is dead (%v) or unhurt (%v hp)", raptor.dead, raptor.hp)
	}
	if raptor.flee == 0 || raptor.vx <= 0 {
		t.Fatalf("the raptor was not thrown clear to run: flee %v, vx %v", raptor.flee, raptor.vx)
	}
	if rex.hp >= rex.maxHP() {
		t.Fatal("the raptor did not bite back")
	}
	hp := raptor.hp
	raptor.x, raptor.y = 1060, 1000
	a.step(0.05)
	if raptor.hp != hp {
		t.Fatal("bit again before the bite cooled down")
	}
	for i := 0; i < 100 && raptor.dead == nil; i++ { // held against the rex, it is eaten in the end
		raptor.x, raptor.y, raptor.vx, raptor.vy, rex.angle = rex.x+60, rex.y, 0, 0, 0
		a.step(0.05)
	}
	if raptor.dead == nil || raptor.dead.By != "ann" || rex.kills != 1 || rex.xp <= 0 {
		t.Fatalf("death %+v, kills %d, xp %v", raptor.dead, rex.kills, rex.xp)
	}
}

func TestNoHitTakesMoreThanHalfAHealth(t *testing.T) {
	a := newTestArena()
	dragon := put(t, a, "ann", "Dragon", 1000, 1000)
	dragon.biteLv = maxLevel
	m := put(t, a, "bea", "Millipede", 1050, 1000)
	a.step(0.05)
	if m.dead != nil || m.hp < m.maxHP()*(1-maxHitShare)-0.01 {
		t.Fatalf("one bite from a dragon left the millipede at %v of %v (dead %v)", m.hp, m.maxHP(), m.dead)
	}
}

func TestASmallerCreatureFightsBackWithABoost(t *testing.T) {
	a := newTestArena()
	compy := put(t, a, "ann", "Compy", 1000, 1000)
	compy.angle = 0
	tooth := put(t, a, "bea", "Sabertooth", 1045, 1000)
	tooth.biteCd, tooth.angle = 10, math.Pi // so only the compy bites, and at its face, not its tail
	a.boost(compy)
	a.step(0.05)
	want := biteDamage(compy) * fightBack(tooth.tier()-compy.tier())
	if got := tooth.maxHP() - tooth.hp; math.Abs(got-want) > 0.01 || want >= biteDamage(compy) {
		t.Fatalf("the compy's bite took %v, want %v (its bite is %v)", got, want, biteDamage(compy))
	}
	tooth.hp = 1
	compy.bit, compy.dash = false, boostTime
	compy.x, compy.y = 1000, 1000
	tooth.x, tooth.y, tooth.vx, tooth.angle = 1045, 1000, 0, math.Pi
	a.step(0.05)
	if tooth.dead == nil || tooth.dead.By != "ann" {
		t.Fatal("a fight-back bite that emptied the sabertooth's hp did not eat it")
	}
}

// atHome adds a player's creature of the named species somewhere in its home biome.
func atHome(t *testing.T, a *arena, name, species string) *creature {
	x, y, ok := a.pointIn(speciesList[spOf(t, species)].Home, 400)
	if !ok {
		t.Fatalf("no room at home for a %s", species)
	}
	return put(t, a, name, species, x, y)
}

func TestHealthGrowsBackOnlyAWhileAfterAHurt(t *testing.T) {
	a := newTestArena()
	c := atHome(t, a, "ann", "Raptor")
	a.hurt(c, c, 50, 0)
	hp := c.hp
	a.step(1)
	if c.hp != hp {
		t.Fatalf("healed %v a second after a hurt", c.hp-hp)
	}
	for range 3 {
		a.step(1)
	}
	if c.hp <= hp {
		t.Fatal("never healed")
	}
}

func TestSpeciesStatsTradeHealthForBite(t *testing.T) {
	anky, raptor := speciesList[spOf(t, "Ankylosaurus")], speciesList[spOf(t, "Terror Bird")]
	if anky.Tier != raptor.Tier || anky.HP <= raptor.HP || anky.ATK >= raptor.ATK {
		t.Fatalf("ankylosaurus %v hp %v atk, terror bird %v hp %v atk", anky.HP, anky.ATK, raptor.HP, raptor.ATK)
	}
}

func TestSpawnProtectionKeepsANewCreatureFromBeingEaten(t *testing.T) {
	a := newTestArena()
	put(t, a, "ann", "T-Rex", 1000, 1000)
	m := a.spawn("bea")
	m.x, m.y = 1010, 1000
	a.step(0.05)
	if m.dead != nil {
		t.Fatal("a protected millipede was eaten")
	}
}

func liveBots(a *arena) int {
	n := 0
	for _, c := range a.creatures {
		if c.bot != nil && c.dead == nil {
			n++
		}
	}
	return n
}

func TestAJoiningPlayerTakesTheLeastBotsPlace(t *testing.T) {
	a := newArena(rand.New(rand.NewPCG(1, 2)), 20)
	if a.apexBot == nil {
		t.Fatal("no apex bot")
	}
	a.apexBot.xp = -1 // the least of all, and still it stays
	least := func() *creature {
		var l *creature
		for _, c := range a.creatures {
			if c.bot != nil && c.dead == nil && c != a.apexBot && (l == nil || c.xp < l.xp) {
				l = c
			}
		}
		return l
	}
	all := len(a.creatures)
	for i, name := range []string{"ann", "bea"} {
		bots, gone := liveBots(a), least()
		me := a.spawn(name)
		if gone.dead == nil || !gone.dead.left {
			t.Fatalf("%s: the bot with the least xp (%v) is still in", name, gone.xp)
		}
		if liveBots(a) != bots-1 || a.apexBot.dead != nil {
			t.Fatalf("%s: bots %d, from %d; apex out: %v", name, liveBots(a), bots, a.apexBot.dead != nil)
		}
		a.step(0.05)
		if me.dead != nil || len(a.creatures) != all {
			t.Fatalf("%s: %d creatures after %d players came, want %d", name, len(a.creatures), i+1, all)
		}
	}
}

func TestBotsMakeRoomOnlyDownToWhatTheArenaKeeps(t *testing.T) {
	a := newTestArena()
	a.minBots, a.totalCreatures = 3, 5
	for range 4 {
		a.addBot(spOf(t, "Millipede"), meadow)
	}
	for i, want := range []int{4, 3, 3} { // 5 less 1 player; then 3, the least the arena keeps
		a.spawn("p")
		if n := liveBots(a); n != want {
			t.Fatalf("after %d players, %d bots, want %d", i+1, n, want)
		}
	}
}

func TestACrowdStandsRoundASpawnedPlayerOnlyWhenAsked(t *testing.T) {
	a := newArena(rand.New(rand.NewPCG(1, 2)), 20)
	before := len(a.creatures)
	a.spawn("ann")
	if len(a.creatures) != before+1 {
		t.Fatalf("no crowd asked, yet %d creatures came with the player", len(a.creatures)-before-1)
	}
	a.crowd = 30
	c := a.spawn("bea")
	n := 0
	for _, o := range a.creatures {
		if o.bot != nil && math.Hypot(o.x-c.x, o.y-c.y) < crowdReach {
			n++
			if o.tier() > botTopTier && o != a.apexBot {
				t.Fatalf("a crowd bot above botTopTier: %s", o.kind().Name)
			}
		}
	}
	if n < 30 {
		t.Fatalf("%d bots round the player, want 30", n)
	}
}

func TestCreaturesOfOneTierPushApartAndOnlyBiteWithABoostOrAtTheTail(t *testing.T) {
	a := newTestArena()
	p := put(t, a, "ann", "Sabertooth", 1000, 1000)
	q := put(t, a, "bea", "Triceratops", 1040, 1000)
	p.angle, q.angle = 0, math.Pi // face to face: neither at the other's tail
	a.step(0.05)
	if p.dead != nil || q.dead != nil {
		t.Fatal("one ate the other")
	}
	if d := math.Hypot(p.x-q.x, p.y-q.y); d < p.r()+q.r()-0.01 {
		t.Fatalf("still overlapping: %v apart", d)
	}
	if p.hp != p.maxHP() || q.hp != q.maxHP() {
		t.Fatalf("hp %v and %v without a bite", p.hp, q.hp)
	}
	q.x, q.y = 1060, 1000
	p.angle = 0
	a.boost(p)
	a.step(0.05)
	if q.hp >= q.maxHP() || p.hp != p.maxHP() {
		t.Fatalf("after ann's boost: ann %v hp, bea %v hp", p.hp, q.hp)
	}
}

func TestABiteThatEmptiesHPEatsTheVictim(t *testing.T) {
	a := newTestArena()
	p := put(t, a, "ann", "Sabertooth", 1000, 1000)
	q := put(t, a, "bea", "Sabertooth", 1060, 1000)
	q.hp, p.angle = 10, 0
	a.boost(p)
	a.step(0.05)
	if q.dead == nil || q.dead.By != "ann" {
		t.Fatal("a bite that emptied bea's hp did not eat her")
	}
}

func TestCoverHidesSmallCreaturesOnLandAndAtSea(t *testing.T) {
	a := newTestArena()
	a.bushes = newCircles([]circle{{X: 1000, Y: 1000, R: 80}})
	sea := a.coastX(3000) + 800
	a.kelp = newCircles([]circle{{X: sea, Y: 3000, R: 90}})
	put(t, a, "ann", "T-Rex", 1010, 1000)
	raptor := put(t, a, "bea", "Raptor", 1000, 1000)
	put(t, a, "cy", "Mosasaur", sea+10, 3000)
	ammonite := put(t, a, "dee", "Ammonite", sea, 3000)
	a.step(0.05)
	if !raptor.hidden || raptor.dead != nil || !ammonite.hidden || ammonite.dead != nil {
		t.Fatalf("raptor hidden %v dead %v; ammonite hidden %v dead %v", raptor.hidden, raptor.dead, ammonite.hidden, ammonite.dead)
	}
	tooth := put(t, a, "eve", "Sabertooth", 1000, 1000)
	a.step(0.05)
	if tooth.hidden {
		t.Fatal("a sabertooth hid in a bush")
	}
}

func TestDevilFrogsHideUnderWater(t *testing.T) {
	a := newTestArena()
	a.ponds = newCircles([]circle{{X: 1000, Y: 1000, R: 200}})
	frog := put(t, a, "ann", "Devil Frog", 1000, 1000)
	put(t, a, "bea", "Raptor", 1010, 1000)
	a.step(0.05)
	if !frog.hidden || frog.dead != nil {
		t.Fatalf("the frog in the pond: hidden %v, dead %v", frog.hidden, frog.dead)
	}
}

func TestHabitatsSetTheSpeed(t *testing.T) {
	a := newTestArena()
	sea := a.coastX(2000) + 600
	if a.terrain(1000, 2000) != ground || a.terrain(sea, 2000) != ocean {
		t.Fatal("the coast is not where it should be")
	}
	run := func(species string, x float64) float64 {
		c := put(t, a, "ann", species, x, 2000)
		c.dx = 1
		for range 20 {
			a.step(0.05)
		}
		c.dead = &death{left: true}
		a.step(0.05)
		return c.x - x
	}
	if land, wet := run("Raptor", 1000), run("Raptor", sea); wet > land*0.6 {
		t.Fatalf("a raptor went %v at sea and %v on land", wet, land)
	}
	if land, wet := run("Megalodon", 1000), run("Megalodon", sea); land > wet*0.5 {
		t.Fatalf("a megalodon went %v on land and %v at sea", land, wet)
	}
	if land, wet := run("Griffin", 1000), run("Griffin", sea); math.Abs(land-wet) > 1 {
		t.Fatalf("a griffin went %v on land and %v at sea", land, wet)
	}
}

func TestEnoughXPOffersTheSpeciesItLeadsTo(t *testing.T) {
	a := newTestArena()
	c := put(t, a, "ann", "Millipede", 1000, 1000)
	c.progress = tierNeed[0] - 1
	a.food = []*foodItem{{id: a.id(), kind: 2, x: 1005, y: 1000}}
	a.step(0.05)
	if !c.offer || c.sp != starter {
		t.Fatalf("offer %v, species %s after the egg", c.offer, c.kind().Name)
	}
	a.evolve(c, spOf(t, "Raptor")) // not one the millipede leads to
	if !c.offer || c.sp != starter {
		t.Fatal("evolved into a species the millipede does not lead to")
	}
	a.evolve(c, spOf(t, "Compy"))
	if c.offer || c.kind().Name != "Compy" || c.progress != 0 || c.hp != c.maxHP() {
		t.Fatalf("after choosing Compy: offer %v, %s, progress %v, hp %v", c.offer, c.kind().Name, c.progress, c.hp)
	}
}

func TestEvolvingGivesAStatPointAndStartsTheBarAgain(t *testing.T) {
	a := newTestArena()
	c := put(t, a, "ann", "Raptor", 1000, 1000)
	c.progress, c.offer = tierNeed[2], true
	a.evolve(c, -1) // no staying: only a species answers the offer
	if !c.offer || c.points != 0 {
		t.Fatalf("stayed: offer %v, points %d", c.offer, c.points)
	}
	a.evolve(c, spOf(t, "Terror Bird"))
	if c.offer || c.points != 1 || c.sp != spOf(t, "Terror Bird") || c.progress != 0 {
		t.Fatalf("after evolving: offer %v, points %d, %s, progress %v", c.offer, c.points, c.kind().Name, c.progress)
	}
	bite := biteDamage(c)
	a.upgrade(c, "bite")
	if c.points != 0 || c.biteLv != 1 || biteDamage(c) <= bite {
		t.Fatalf("after upgrading: points %d, bite %d, damage %v from %v", c.points, c.biteLv, biteDamage(c), bite)
	}
	a.upgrade(c, "ability") // no points left
	if c.abilityLv != 0 {
		t.Fatal("upgraded without a point")
	}
	c.points, c.abilityLv = 3, maxLevel
	a.upgrade(c, "ability")
	if c.abilityLv != maxLevel || c.points != 3 {
		t.Fatal("raised a stat past its top level")
	}
}

func TestTheTopOfTheChainEarnsNoStatPoints(t *testing.T) {
	a := newTestArena()
	c := put(t, a, "ann", "Phoenix", 1000, 1000)
	if c.tier() != topTier {
		t.Fatalf("the phoenix is tier %d, the top %d", c.tier(), topTier)
	}
	c.progress = 1e6
	a.step(0.05)
	a.evolve(c, -1)
	var m meAlive
	if err := json.Unmarshal(encodeMe(nil, viewer{cr: c}), &m); err != nil {
		t.Fatal(err)
	}
	if c.offer || c.points != 0 || m.Offer != nil {
		t.Fatalf("offer %v, points %d, choices %v", c.offer, c.points, m.Offer)
	}
}

func TestABotSpendsItsEvolutionsPointAndWaitsAtItsCap(t *testing.T) {
	a := newTestArena()
	c := put(t, a, "bot", "Raptor", 1000, 1000)
	c.bot = &brain{lifespan: 1e9}
	c.progress, c.offer = tierNeed[c.tier()], true
	a.botEvolve(c)
	if c.offer || c.points != 0 || c.biteLv+c.abilityLv+c.hpLv+c.regenLv+c.speedLv != 1 {
		t.Fatalf("after evolving: offer %v, points %d", c.offer, c.points)
	}
	rex := put(t, a, "bot2", "T-Rex", 1000, 1000)
	rex.bot = &brain{lifespan: 1e9}
	rex.progress, rex.offer = tierNeed[rex.tier()], true
	a.botEvolve(rex)
	if !rex.offer || rex.sp != spOf(t, "T-Rex") || rex.biteLv+rex.abilityLv+rex.hpLv+rex.regenLv+rex.speedLv != 0 {
		t.Fatal("a bot at its cap evolved or gained a stat")
	}
}

func TestAStompHurtsWhatIsNearAndBiggerOnesLess(t *testing.T) {
	a := newTestArena()
	rex := put(t, a, "ann", "T-Rex", 1000, 1000)
	near := put(t, a, "bea", "Mosasaur", 1100, 1000)  // its tier
	big := put(t, a, "cy", "Sea Serpent", 1000, 1100) // a tier up
	huge := put(t, a, "dee", "Kraken", 900, 1000)     // two tiers up
	far := put(t, a, "eve", "Titanoboa", 1600, 1000)  // out of reach
	a.useAbility(rex)
	dmg := abilityDamage(rex)
	if hit := near.maxHP() - near.hp; math.Abs(hit-dmg) > 0.01 {
		t.Fatalf("its own tier took %v, want %v", hit, dmg)
	}
	if hit := big.maxHP() - big.hp; math.Abs(hit-dmg) > 0.01 {
		t.Fatalf("a tier up took %v, want %v", hit, dmg)
	}
	if hit := huge.maxHP() - huge.hp; math.Abs(hit-dmg*fightBack(2)) > 0.01 {
		t.Fatalf("two tiers up took %v, want %v", hit, dmg*fightBack(2))
	}
	if far.hp != far.maxHP() {
		t.Fatalf("hurt out of reach (%v)", far.hp)
	}
	if near.vx <= 0 {
		t.Fatal("not thrown back")
	}
	if rex.abilityCd == 0 {
		t.Fatal("no cooldown")
	}
	hp := near.hp
	a.useAbility(rex)
	if near.hp != hp {
		t.Fatal("the stomp went off again while cooling down")
	}
}

func TestAPullDragsIn(t *testing.T) {
	a := newTestArena()
	boa := put(t, a, "ann", "Titanoboa", 1000, 1000)
	prey := put(t, a, "bea", "T-Rex", 1150, 1000)
	a.useAbility(boa)
	if prey.vx >= 0 || prey.hp >= prey.maxHP() {
		t.Fatalf("pulled at %v, hp %v", prey.vx, prey.hp)
	}
}

func TestAChargeHurtsTheFirstCreatureItRunsInto(t *testing.T) {
	a := newTestArena()
	tri := put(t, a, "ann", "Triceratops", 1000, 1000)
	tri.angle = 0
	foe := put(t, a, "bea", "Sabertooth", 1120, 1000)
	a.useAbility(tri)
	for range 10 {
		a.step(0.05)
	}
	if foe.hp >= foe.maxHP() || len(tri.chargeHits) == 0 {
		t.Fatalf("foe at %v hp after the charge", foe.hp)
	}
}

func TestASpitFliesAndHitsAndALevelHurtsMore(t *testing.T) {
	a := newTestArena()
	frog := put(t, a, "ann", "Devil Frog", 1000, 1000)
	frog.angle = 0
	foe := put(t, a, "bea", "Compy", 1300, 1000)
	foe.hunger = 20 // too hungry to heal
	weak := abilityDamage(frog)
	a.useAbility(frog)
	if len(a.shots) != 1 {
		t.Fatalf("%d shots", len(a.shots))
	}
	for range 20 {
		a.step(0.05)
	}
	if len(a.shots) != 0 || foe.maxHP()-foe.hp < weak-0.01 {
		t.Fatalf("shots %d, foe hp %v", len(a.shots), foe.hp)
	}
	frog.abilityLv = 2
	if abilityDamage(frog) <= weak {
		t.Fatal("a level did not raise the damage")
	}
}

func TestAnAbilityThatEmptiesHPEatsTheVictim(t *testing.T) {
	a := newTestArena()
	rex := put(t, a, "ann", "T-Rex", 1000, 1000)
	foe := put(t, a, "bea", "Mosasaur", 1100, 1000)
	foe.hp = 1
	a.useAbility(rex)
	if foe.dead == nil || foe.dead.By != "ann" || rex.kills != 1 {
		t.Fatalf("death %+v, kills %d", foe.dead, rex.kills)
	}
}

func TestStarvingCostsHPAndDropsMeat(t *testing.T) {
	a := newTestArena()
	c := put(t, a, "ann", "Sabertooth", 1000, 1000)
	c.hunger, c.hp = 0, 1
	a.step(0.5)
	if c.dead == nil || c.dead.By != "" {
		t.Fatalf("death %+v, want starved", c.dead)
	}
	if len(a.food) != 4 {
		t.Fatalf("%d meat, want 4", len(a.food))
	}
}

func TestBoostsCostHungerAndCoolDown(t *testing.T) {
	a := newTestArena()
	c := put(t, a, "ann", "Millipede", 1000, 1000)
	h := c.hunger
	a.boost(c)
	a.boost(c)
	if c.hunger != h-boostCost || c.dash != boostTime {
		t.Fatalf("hunger %v, dash %v", c.hunger, c.dash)
	}
}

func TestCreaturesStayInTheWorld(t *testing.T) {
	a := newTestArena()
	c := put(t, a, "ann", "Ankylosaurus", 20, 20)
	c.dx, c.dy = -1, -1
	for range 40 {
		a.step(0.05)
	}
	if r := c.r(); c.x < r || c.y < r {
		t.Fatalf("at %v, %v", c.x, c.y)
	}
}

// A full arena runs for a few simulated minutes: bots come and go, keep to where they belong, never grow past their
// cap (but for the apex bot), and nothing leaves the world or turns NaN.
func TestAFullArenaRuns(t *testing.T) {
	a := newArena(rand.New(rand.NewPCG(3, 4)), 20)
	ann := a.spawn("ann")
	ann.dx = 1
	seaBots, wet := 0, 0
	for i := range 4000 {
		a.step(0.05)
		for _, c := range a.creatures {
			r := c.r()
			if math.IsNaN(c.x) || math.IsNaN(c.y) || c.x < r-0.01 || c.y < r-0.01 || c.x > worldW-r+0.01 || c.y > worldH-r+0.01 {
				t.Fatalf("step %d: %s at %v, %v", i, c.name, c.x, c.y)
			}
			if c.bot != nil && !c.bot.apex && c.tier() > botTopTier {
				t.Fatalf("step %d: a bot %s", i, c.kind().Name)
			}
			if c.bot != nil && !c.bot.apex && c.kind().Habitat == sea && i%100 == 0 {
				seaBots++
				if a.terrain(c.x, c.y) == ocean {
					wet++
				}
			}
		}
	}
	if len(a.creatures) < a.minBots || len(a.food) < 1000 {
		t.Fatalf("%d creatures and %d food after the run", len(a.creatures), len(a.food))
	}
	if seaBots == 0 || float64(wet) < 0.9*float64(seaBots) {
		t.Fatalf("sea bots were at sea %d times in %d", wet, seaBots)
	}
}

func TestAViewSendsOnlyWhatItsClientDoesNotHold(t *testing.T) {
	a := newTestArena()
	ann := put(t, a, "ann", "Devil Frog", 1000, 1000)
	bea := put(t, a, "bea", "Millipede", 1100, 1000)
	a.food = []*foodItem{{id: a.id(), x: 1200, y: 1000}, {id: a.id(), x: 1300, y: 1000}}
	held := &seen{}
	view := func() (rows map[int]int, f [][]int, g []int) {
		var got struct {
			C [][]any
			F [][]int
			G []int
		}
		data := a.view(viewer{cr: ann, seen: held})
		if err := json.Unmarshal(data, &got); err != nil {
			t.Fatalf("%v in %s", err, data)
		}
		rows = map[int]int{} // each creature's id to its row's length
		for _, r := range got.C {
			rows[int(r[0].(float64))] = len(r)
		}
		return rows, got.F, got.G
	}
	if rows, f, g := view(); rows[ann.id] != 9 || rows[bea.id] != 9 || len(f) != 2 || g != nil {
		t.Fatalf("first view: rows %v, food %v, gone %v", rows, f, g)
	}
	if rows, f, g := view(); rows[ann.id] != 7 || rows[bea.id] != 7 || len(f) != 0 || g != nil {
		t.Fatalf("second view: rows %v, food %v, gone %v", rows, f, g)
	}
	eaten := a.food[0]
	a.food = append(a.food[1:], &foodItem{id: a.id(), kind: 1, x: 900, y: 1000})
	bea.sp = spOf(t, "Devil Frog")
	if rows, f, g := view(); rows[ann.id] != 7 || rows[bea.id] != 9 || len(f) != 1 || f[0][0] != a.food[1].id || f[0][3] != 1 || len(g) != 1 || g[0] != eaten.id {
		t.Fatalf("after one food went, one came and bea evolved: rows %v, food %v, gone %v", rows, f, g)
	}
	bea.x = 3900
	if rows, _, _ := view(); len(rows) != 1 || rows[ann.id] != 7 {
		t.Fatalf("bea out of view: rows %v", rows)
	}
	bea.x = 1100
	if rows, _, _ := view(); rows[bea.id] != 9 {
		t.Fatalf("bea back in view: rows %v", rows)
	}
}

func TestTheViewIsJSONAndOnlyWhatIsNear(t *testing.T) {
	a := newTestArena()
	c := put(t, a, "ann", "Devil Frog", 1000, 1000)
	put(t, a, "bea", "Millipede", 1100, 1000)
	put(t, a, "cy", "Millipede", 3900, 3900)
	a.food = []*foodItem{{id: a.id(), kind: 0, x: 1200, y: 1000}, {id: a.id(), kind: 1, x: 3800, y: 3800}}
	c.angle, c.offer = 0, true
	a.useAbility(c)
	a.step(0.05)
	var got struct {
		Type string
		Me   struct {
			Alive bool
			ID    int
			Offer []int
			MaxHP int
		}
		C  [][]any
		F  [][]int
		P  [][]int
		E  [][]int
		LB []boardEntry
	}
	data := a.view(viewer{cr: c})
	if err := json.Unmarshal(data, &got); err != nil {
		t.Fatalf("%v in %s", err, data)
	}
	if got.Type != "state" || !got.Me.Alive || got.Me.ID != c.id || len(got.Me.Offer) != len(c.kind().Next) || got.Me.MaxHP != int(c.maxHP()) ||
		len(got.C) != 2 || len(got.F) != 1 || len(got.P) != 1 || len(got.LB) != 3 {
		t.Fatalf("view %s", data)
	}
}

func TestADeadPlayersViewSaysWhoAteThem(t *testing.T) {
	a := newTestArena()
	data := a.view(viewer{died: &death{By: "<b>", BySp: 6, Sp: 2, XP: 150, Secs: 61}, camX: 500, camY: 500})
	var got struct {
		Me struct {
			Alive bool
			By    string
			XP    int
		}
	}
	if err := json.Unmarshal(data, &got); err != nil || got.Me.Alive || got.Me.By != "&lt;b&gt;" || got.Me.XP != 150 {
		t.Fatalf("view %s (%v)", data, err)
	}
	if data := a.view(viewer{follow: true}); !json.Valid(data) {
		t.Fatalf("spectator view %s", data)
	}
}

func TestTheWorldMessageIsJSON(t *testing.T) {
	a := newArena(rand.New(rand.NewPCG(5, 6)), 20)
	var got worldMessage
	if err := json.Unmarshal(a.world, &got); err != nil || got.Type != "world" || len(got.Species) != len(speciesList) ||
		len(got.Ponds) == 0 || len(got.Bushes) == 0 || len(got.Kelp) == 0 || len(got.Coast) < int(worldH)/int(coastStep) {
		t.Fatalf("world %.300s (%v)", a.world, err)
	}
}

func TestCragsKeepBigCreaturesOffAndLetSmallOnesAndFliersOn(t *testing.T) {
	a := newTestArena()
	a.rocks = newCircles([]circle{{X: 1000, Y: 1000, R: 100}, {X: 1000, Y: 1500, R: 100}, {X: 1000, Y: 2000, R: 100}})
	big := put(t, a, "ann", "Sabertooth", 850, 1000)
	small := put(t, a, "bea", "Raptor", 850, 1500)
	flier := put(t, a, "cy", "Griffin", 850, 2000)
	for _, c := range []*creature{big, small, flier} {
		c.dx = 1
	}
	for range 10 {
		a.step(0.05)
	}
	if d := math.Hypot(big.x-1000, big.y-1000); d < 100-0.01 {
		t.Fatalf("the sabertooth got %v from the rock's middle", d)
	}
	if small.x < 920 || flier.x < 920 {
		t.Fatalf("the raptor (at %v) or the griffin (at %v) did not get onto its rock", small.x, flier.x)
	}
	// on the rock, the raptor is out of the sabertooth's reach
	small.x, small.y, small.dx = 1000, 1000, 0
	big.x, big.y, big.dx = 880, 1000, 1
	for range 20 {
		a.step(0.05)
	}
	if small.hp != small.maxHP() {
		t.Fatalf("the sabertooth reached the raptor on the rock: %v hp", small.hp)
	}
}

func TestBotsGrazeOnlyFoodTheyCanReach(t *testing.T) {
	a := newTestArena()
	x, y, ok := a.pointIn(tundra, 600)
	if !ok {
		t.Fatal("no room in the tundra")
	}
	a.rocks = newCircles([]circle{{X: x + 150, Y: y, R: 100}})
	grazes := func(species string, fx, fy float64) bool {
		a.creatures = nil
		c := put(t, a, "bot", species, x, y)
		c.bot = &brain{lifespan: 1e9, wary: 1, bold: 0.5}
		a.food = []*foodItem{{id: a.id(), kind: foodIndex("frostberry"), x: fx, y: fy}}
		a.grid.build(a.food)
		a.decide(c)
		return c.bot.mode == grazing && c.bot.goalX == fx && c.bot.goalY == fy
	}
	if grazes("Sabertooth", x+150, y) {
		t.Fatal("a sabertooth went for food in the middle of a rock it cannot climb")
	}
	if !grazes("Sabertooth", x+150-95, y) {
		t.Fatal("a sabertooth did not go for food at the near edge of a rock, in its reach")
	}
	if !grazes("Raptor", x+150, y) {
		t.Fatal("a raptor did not go for food up a rock it climbs")
	}
}

func TestRulesBotsHuntOrForageByRole(t *testing.T) {
	a := newTestArena()
	x, y, _ := a.pointIn(meadow, 600)
	chases := func(role int, hunger, gap float64) bool {
		a.creatures = nil
		c := put(t, a, "bot", "Sabertooth", x, y)
		c.bot = &brain{lifespan: 1e9, wary: 1, bold: 0.5, role: role}
		c.hunger = hunger
		put(t, a, "prey", "Raptor", x+gap+c.r()+speciesList[spOf(t, "Raptor")].R, y)
		a.decide(c)
		return c.bot.mode == chasing
	}
	if !chases(hunter, 80, 400) || chases(mixed, 80, 400) {
		t.Fatal("only a hunter should start after prey 400 px off")
	}
	if !chases(mixed, 80, 200) || chases(forager, 80, 200) {
		t.Fatal("a mixed bot should start after prey 200 px off, and a forager not")
	}
	if !chases(forager, 80, 100) || chases(forager, 30, 100) {
		t.Fatal("a forager should chase prey close by, but not when hungry")
	}
	if !chases(hunter, 10, 100) {
		t.Fatal("a hungry hunter should still hunt")
	}
}

func TestAWanderingBotTurnsBeforeTheEdgeOfTheMap(t *testing.T) {
	a := newTestArena()
	x := 2000.0
	for ; a.biomeAt(x, worldH-200) != tundra || !a.fits(land, x, worldH-200); x += 200 {
		if x > worldW {
			t.Fatal("no tundra along the south edge")
		}
	}
	c := put(t, a, "bot", "Woolly Rhino", x, worldH-200)
	c.bot = &brain{lifespan: 1e9, wary: 1, bold: 0.5, heading: math.Pi / 2} // straight for the edge
	x0, y0 := c.x, c.y
	for range 200 {
		a.step(0.05)
	}
	if d := math.Hypot(c.x-x0, c.y-y0); d < 300 {
		t.Fatalf("a woolly rhino wandering south got only %.0f px in 10 s", d)
	}
}

func TestTarBogsDownBigCreaturesMoreThanSmallOnes(t *testing.T) {
	a := newTestArena()
	a.tar = newCircles([]circle{{X: 1500, Y: 1500, R: 400}})
	run := func(species string) float64 {
		c := put(t, a, "ann", species, 1300, 1500)
		c.dx = 1
		for range 10 {
			a.step(0.05)
		}
		c.dead = &death{left: true}
		a.step(0.05)
		return (c.x - 1300) / speciesList[c.sp].Speed
	}
	if small, big := run("Raptor"), run("Mammoth"); big > small*0.5 {
		t.Fatalf("in tar a mammoth kept %v of its pace, a raptor %v", big, small)
	}
}

func TestIslandsAreLandOutAtSea(t *testing.T) {
	a := newTestArena()
	x := a.coastX(3000) + 1200
	if a.terrain(x, 3000) != ocean {
		t.Fatal("not at sea")
	}
	a.islands = newCircles([]circle{{X: x, Y: 3000, R: 300}})
	if a.terrain(x, 3000) != ground || a.fits(sea, x, 3000) || !a.fits(land, x, 3000) {
		t.Fatal("the island is not land")
	}
}

func TestSourcesGrowTheirFoodUpToTheirMost(t *testing.T) {
	a := newTestArena()
	a.sources = []*source{{Kind: "tree", X: 1000, Y: 1000, R: 50}}
	for range 400 {
		a.step(0.05)
	}
	nuts := 0
	for _, f := range a.food {
		if foodKinds[f.kind].Name == "ginkgo" && math.Hypot(f.x-1000, f.y-1000) <= 50*1.4+0.01 {
			nuts++
		}
	}
	if k := sourceKinds["tree"]; nuts != k.max || a.sources[0].count != k.max {
		t.Fatalf("%d nuts (counted %d), want %d", nuts, a.sources[0].count, k.max)
	}
	f := a.food[0]
	c := put(t, a, "ann", "Millipede", f.x, f.y)
	a.step(0.05)
	ate := int(math.Round(c.xp / foodKinds[foodIndex("ginkgo")].XP))
	if ate == 0 || a.sources[0].count != sourceKinds["tree"].max-ate {
		t.Fatalf("after one was eaten: xp %v, count %d", c.xp, a.sources[0].count)
	}
}

func TestStarfruitFeedsBigCreaturesAsMuchAsSmall(t *testing.T) {
	a := newTestArena()
	star := foodIndex("starfruit")
	rex := put(t, a, "ann", "T-Rex", 1000, 1000)
	a.food = []*foodItem{{id: a.id(), kind: star, x: 1000, y: 1000}, {id: a.id(), kind: foodIndex("berry"), x: 3000, y: 3000}}
	a.step(0.05)
	if rex.xp != foodKinds[star].XP {
		t.Fatalf("the rex got %v xp from a starfruit, want %v", rex.xp, foodKinds[star].XP)
	}
}

func TestStatPointsRaiseHealthAndSpeedToo(t *testing.T) {
	a := newTestArena()
	c := put(t, a, "ann", "Raptor", 1000, 1000)
	c.points = 3
	top, hp := c.maxHP(), c.hp
	a.upgrade(c, "health")
	if c.hpLv != 1 || c.maxHP() <= top || c.hp-hp != c.maxHP()-top {
		t.Fatalf("health level %d: max %v from %v, hp %v from %v", c.hpLv, c.maxHP(), top, c.hp, hp)
	}
	a.upgrade(c, "speed")
	a.upgrade(c, "nonsense")
	if c.speedLv != 1 || c.points != 1 {
		t.Fatalf("speed level %d, %d points left", c.speedLv, c.points)
	}
	slow := put(t, a, "bea", "Raptor", 1000, 2000)
	c.dx, slow.dx = 1, 1
	for range 20 {
		a.step(0.05)
	}
	if c.x-1000 <= slow.x-1000 {
		t.Fatalf("a speed level went %v, none %v", c.x-1000, slow.x-1000)
	}
}

func TestEveryFoodAndSourceKindIsKnown(t *testing.T) {
	for name, k := range sourceKinds {
		if foodIndex(k.food) < 0 {
			t.Errorf("source %s grows unknown food %q", name, k.food)
		}
	}
	if foodKinds[meat].Name != "meat" {
		t.Error("meat is not at its index")
	}
}

func TestASmallerCreatureBitesATailAndCannotBeBittenThere(t *testing.T) {
	a := newTestArena()
	tooth := put(t, a, "ann", "Sabertooth", 1000, 4000)
	tooth.angle = 0 // facing east: its tail is to the west
	x, y, _ := tailSpot(tooth)
	raptor := put(t, a, "bea", "Raptor", x-10, y)
	raptor.angle = 0
	a.step(0.05)
	if tooth.hp >= tooth.maxHP() || tooth.tailBit == 0 {
		t.Fatalf("the tail bite took nothing: %v hp", tooth.hp)
	}
	if raptor.hp != raptor.maxHP() {
		t.Fatalf("the sabertooth bit back from its tail: raptor at %v", raptor.hp)
	}
	want := biteDamage(raptor) * tailBonus * fightBack(tooth.tier()-raptor.tier())
	if got := tooth.maxHP() - tooth.hp; math.Abs(got-want) > 0.01 {
		t.Fatalf("the tail bite took %v, want %v", got, want)
	}
	// in front, the sabertooth bites
	front := put(t, a, "cy", "Raptor", 1000+tooth.r()+10, 4000)
	tooth.biteCd = 0
	a.step(0.05)
	if front.hp >= front.maxHP() {
		t.Fatal("the sabertooth did not bite the raptor in front of it")
	}
}

func TestLavaBurnsAllButTheFireproofAndFliers(t *testing.T) {
	a := newTestArena()
	a.lava = newCircles([]circle{{X: 3000, Y: 1000, R: 400}})
	rex := put(t, a, "ann", "T-Rex", 3000, 1000)
	sal := put(t, a, "bea", "Salamander", 3100, 1100)
	bird := put(t, a, "cy", "Argentavis", 2900, 900)
	a.step(0.5)
	if rex.hp >= rex.maxHP() || sal.hp != sal.maxHP() || bird.hp != bird.maxHP() {
		t.Fatalf("rex %v, salamander %v, argentavis %v", rex.hp, sal.hp, bird.hp)
	}
	rex.hp = 1
	a.step(0.5)
	if rex.dead == nil || rex.dead.Cause != "lava" {
		t.Fatalf("death %+v, want lava", rex.dead)
	}
}

func TestIceSlidesAllButTundraCreatures(t *testing.T) {
	a := newTestArena()
	a.ice = newCircles([]circle{{X: 3000, Y: 7000, R: 600}})
	raptor := put(t, a, "ann", "Raptor", 3000, 7000)
	rhino := put(t, a, "bea", "Woolly Rhino", 3000, 7300)
	for _, c := range []*creature{raptor, rhino} {
		c.vx = 300
	}
	a.step(0.05)
	if raptor.vx < 250 || rhino.vx > 250 {
		t.Fatalf("after letting go: raptor %v, rhino %v", raptor.vx, rhino.vx)
	}
}

func TestTheBiomesLieWhereTheyShould(t *testing.T) {
	a := newTestArena()
	for _, c := range []struct {
		x, y float64
		want string
	}{{8000, 800, volcano}, {8000, 15200, tundra}, {1200, 8000, swamp}, {7000, 6000, meadow}, {19400, 8000, oceanBiome}, {a.rift.X, a.rift.Y, rift}} {
		if got := a.biomeAt(c.x, c.y); got != c.want {
			t.Errorf("%v, %v is %s, want %s", c.x, c.y, got, c.want)
		}
	}
}

func TestEachBiomeGrowsItsOwnFood(t *testing.T) {
	a := newTestArena()
	a.foodTarget = maps.Clone(foodTarget)
	a.restockFood(math.MaxInt)
	for _, f := range a.food {
		if a.biomeAt(f.x, f.y) != f.biome {
			t.Fatalf("%s food at %v, %v, in %s", f.biome, f.x, f.y, a.biomeAt(f.x, f.y))
		}
		if !slices.ContainsFunc(looseFood[f.biome], func(k struct {
			name  string
			share float64
		}) bool {
			return k.name == foodKinds[f.kind].Name
		}) {
			t.Fatalf("%s grew in %s", foodKinds[f.kind].Name, f.biome)
		}
	}
	if len(a.food) < 1500 {
		t.Fatalf("only %d food", len(a.food))
	}
}

func TestBotsAreBornAtHome(t *testing.T) {
	a := newArena(rand.New(rand.NewPCG(8, 8)), 20)
	home := 0
	for _, c := range a.creatures {
		if a.biomeAt(c.x, c.y) == c.kind().Home {
			home++
		}
	}
	if home < len(a.creatures)*9/10 {
		t.Fatalf("%d of %d bots were born at home", home, len(a.creatures))
	}
}

func TestSkillsGrowWithTheirLevel(t *testing.T) {
	a := newTestArena()
	frog := put(t, a, "ann", "Devil Frog", 1000, 4000)
	for _, c := range []struct{ lv, shots int }{{0, 1}, {3, 3}, {5, 5}} {
		a.shots, frog.abilityCd, frog.abilityLv = nil, 0, c.lv
		a.useAbility(frog)
		if len(a.shots) != c.shots {
			t.Fatalf("level %d fired %d shots, want %d", c.lv, len(a.shots), c.shots)
		}
	}
	rex := put(t, a, "bea", "T-Rex", 3000, 4000)
	near := reach(rex)
	rex.abilityLv = 3
	if reach(rex) <= near {
		t.Fatal("a stomp's reach did not grow")
	}
	foe := put(t, a, "cy", "Mosasaur", 3100, 4000)
	a.useAbility(rex)
	if !foe.has(dazed) {
		t.Fatal("a level 3 stomp did not daze")
	}
	// a level 2 charge goes through two creatures, by its side as it passes
	tri := put(t, a, "dee", "Triceratops", 1000, 5000)
	tri.angle, tri.abilityLv = 0, 2
	put(t, a, "eve", "Raptor", 1100, 5045)
	put(t, a, "fay", "Raptor", 1250, 4955)
	a.useAbility(tri)
	for range 10 {
		a.step(0.05)
	}
	if len(tri.chargeHits) != 2 {
		t.Fatalf("the charge hit %d creatures, want 2", len(tri.chargeHits))
	}
}

func TestEverySpeciesHasAHomeAndTheTopIsTier11(t *testing.T) {
	top := 0
	for _, s := range speciesList {
		if _, ok := biomeShare[s.Home]; !ok {
			t.Errorf("%s lives in %q", s.Name, s.Home)
		}
		top = max(top, s.Tier)
	}
	if top != topTier || top != 10 {
		t.Fatalf("the top tier is %d", top)
	}
}

func TestSkillsHaveTheEffectsTheirNamesSay(t *testing.T) {
	want := map[string]string{
		"Fire Breath": burnFx, "Ember Spit": burnFx, "Ink Jet": blindFx, "Tentacle Grab": blindFx, "Tongue Spit": poisonFx,
		"Deadly Gaze": stoneFx, "Lightning": shockFx, "Constrict": squeezeFx, "Roar": fearFx, "Stampede": dazeFx,
		"Frost Breath": chillFx, "Saber Pounce": bleedFx, "Pounce": "",
	}
	for _, s := range speciesList {
		if e, ok := want[s.Ability.Name]; ok && s.Ability.Effect != e {
			t.Errorf("%s's %s does %q, want %q", s.Name, s.Ability.Name, s.Ability.Effect, e)
		}
	}
}

func TestADragonsFireBurnsUntilWaterPutsItOut(t *testing.T) {
	a := newTestArena()
	dragon := put(t, a, "ann", "Dragon", 3000, 4000)
	dragon.angle = 0
	rex := put(t, a, "bea", "T-Rex", 3300, 4000)
	a.useAbility(dragon)
	for range 10 {
		a.step(0.05)
	}
	if !rex.has(burning) || rex.st[burning].by != dragon {
		t.Fatal("the fire breath did not set the t-rex alight")
	}
	hp := rex.hp
	a.step(1)
	if rex.hp >= hp {
		t.Fatal("burning did not hurt")
	}
	// the fireproof do not burn, and water puts a fire out
	phoenix := put(t, a, "cy", "Phoenix", 1000, 1000)
	a.inflict(dragon, phoenix, dragon.kind().Ability, 0, 50)
	if phoenix.has(burning) {
		t.Fatal("a phoenix caught fire")
	}
	rex.x, rex.y = 19000, 8000
	a.step(0.05)
	if rex.has(burning) {
		t.Fatal("the sea did not put out the fire")
	}
	// a burn that empties a creature's health is the dragon's kill
	rex.x, rex.y = 3300, 4000
	a.step(0.05) // out of the water
	rex.hp = 1
	a.inflict(dragon, rex, dragon.kind().Ability, 0, 50)
	a.step(0.5)
	if rex.dead == nil || rex.dead.By != "ann" || rex.dead.Cause != "burn" {
		t.Fatalf("burned to death: %+v", rex.dead)
	}
}

func TestBurnsPoisonAndBleedingStopHealing(t *testing.T) {
	a := newTestArena()
	c := atHome(t, a, "ann", "Raptor")
	snake := put(t, a, "bea", "Sea Serpent", 9000, 4000)
	c.hp = c.maxHP() / 2
	a.inflict(snake, c, snake.kind().Ability, 0, 1)
	hp := c.hp
	a.step(1)
	if !c.has(poisoned) || c.hp >= hp {
		t.Fatalf("poisoned %v, hp %v from %v", c.has(poisoned), c.hp, hp)
	}
}

func TestAStoneGazeStopsACreatureAndItCannotBeStoppedAgainAtOnce(t *testing.T) {
	a := newTestArena()
	basilisk := put(t, a, "ann", "Basilisk", 3000, 4000)
	rex := put(t, a, "bea", "T-Rex", 3400, 4000)
	a.inflict(basilisk, rex, basilisk.kind().Ability, 0, 1)
	if !rex.stopped() || rex.st[stunned].how != stoneFx {
		t.Fatal("the gaze did not turn the t-rex to stone")
	}
	rex.dx, rex.vx = 1, 0
	x := rex.x
	a.useAbility(rex)
	a.boost(rex)
	a.step(0.05)
	if rex.x != x || rex.abilityCd != 0 || rex.dash != 0 {
		t.Fatalf("stone moved %v, used its skill %v, boosted %v", rex.x-x, rex.abilityCd, rex.dash)
	}
	for range 40 {
		a.step(0.05)
	}
	if rex.stopped() || rex.stopSafe == 0 {
		t.Fatalf("still stopped %v, safe %v", rex.stopped(), rex.stopSafe)
	}
	a.inflict(basilisk, rex, basilisk.kind().Ability, 0, 1)
	if rex.stopped() {
		t.Fatal("stopped again at once")
	}
}

func TestFrostChillsAndFromLevel3Freezes(t *testing.T) {
	a := newTestArena()
	wyrm := put(t, a, "ann", "Frost Wyrm", 1000, 7000)
	slow := put(t, a, "bea", "Raptor", 3000, 4000)
	fast := put(t, a, "cy", "Raptor", 3000, 4300)
	a.inflict(wyrm, slow, wyrm.kind().Ability, 0, 1)
	if !slow.has(chilled) || slow.stopped() {
		t.Fatalf("level 0 frost: chilled %v, frozen %v", slow.has(chilled), slow.stopped())
	}
	slow.dx, fast.dx = 1, 1
	for range 20 {
		a.step(0.05)
	}
	if slow.x-3000 >= (fast.x-3000)*0.75 {
		t.Fatalf("chilled went %v, free %v", slow.x-3000, fast.x-3000)
	}
	a.inflict(wyrm, fast, wyrm.kind().Ability, 3, 1)
	if !fast.has(frozen) {
		t.Fatal("level 3 frost did not freeze")
	}
}

func TestInkBlindsABotToItsPrey(t *testing.T) {
	a := newTestArena()
	a.minBots = 1 // the bot stays as players come in
	bot := put(t, a, "bot", "Raptor", 3000, 4000)
	bot.bot = &brain{lifespan: 1e9, wary: 1, bold: 0.5}
	put(t, a, "bea", "Compy", 3150, 4000)
	a.decide(bot)
	if bot.bot.mode != chasing {
		t.Fatalf("a bot did not chase prey in sight: mode %d", bot.bot.mode)
	}
	ammonite := put(t, a, "cy", "Ammonite", 9000, 4000)
	a.inflict(ammonite, bot, ammonite.kind().Ability, 0, 1)
	bot.bot.mode = wandering
	a.decide(bot)
	if !bot.has(blinded) || bot.bot.mode == chasing {
		t.Fatalf("blinded %v, mode %d", bot.has(blinded), bot.bot.mode)
	}
}

func TestARoarFrightens(t *testing.T) {
	a := newTestArena()
	rex := put(t, a, "ann", "T-Rex", 3000, 4000)
	bot := put(t, a, "bot", "Mammoth", 3200, 4000)
	bot.bot = &brain{lifespan: 1e9, wary: 1, bold: 0.5}
	bite := biteDamage(bot)
	a.inflict(rex, bot, rex.kind().Ability, 0, 1)
	if biteDamage(bot) >= bite || !bot.has(feared) {
		t.Fatalf("a frightened mammoth bites %v, was %v", biteDamage(bot), bite)
	}
	a.decide(bot)
	if bot.bot.mode != fleeing || bot.bot.target != rex {
		t.Fatalf("a frightened bot is in mode %d", bot.bot.mode)
	}
}

func TestEffectsAreShorterOnBiggerCreatures(t *testing.T) {
	a := newTestArena()
	ammonite := put(t, a, "ann", "Ammonite", 9000, 4000)
	small := put(t, a, "bea", "Compy", 3000, 4000)
	big := put(t, a, "cy", "Mammoth", 3000, 4500)
	a.inflict(ammonite, small, ammonite.kind().Ability, 2, 1)
	a.inflict(ammonite, big, ammonite.kind().Ability, 2, 1)
	if big.st[blinded].left >= small.st[blinded].left {
		t.Fatalf("blind %v on a mammoth, %v on a compy", big.st[blinded].left, small.st[blinded].left)
	}
	high := put(t, a, "dee", "Compy", 3000, 5000)
	a.inflict(ammonite, high, ammonite.kind().Ability, 5, 1)
	if high.st[blinded].left <= small.st[blinded].left {
		t.Fatal("a higher level did not blind longer")
	}
}

func TestAwayFromHomeACreatureStopsHealingThenWastesAway(t *testing.T) {
	a := newTestArena()
	x, y, _ := a.pointIn(tundra, 400)
	c := put(t, a, "ann", "Raptor", x, y) // a meadow creature in the tundra
	c.hp = c.maxHP() / 2
	hp := c.hp
	a.step(1)
	if c.away == 0 || c.hp < hp {
		t.Fatalf("away %v, hp %v from %v", c.away, c.hp, hp)
	}
	if c.hp > hp {
		t.Fatal("healed away from home")
	}
	for range 8 {
		a.step(1)
	}
	if c.hp >= hp {
		t.Fatal("did not waste away from home")
	}
	// home again, it heals
	hx, hy, _ := a.pointIn(meadow, 400)
	c.x, c.y = hx, hy
	a.step(0.05)
	hp = c.hp
	a.step(1)
	if c.away != 0 || c.hp <= hp {
		t.Fatalf("at home: away %v, hp %v from %v", c.away, c.hp, hp)
	}
	// and wasting away to nothing is a death of its own
	c.x, c.y, c.away, c.hp = x, y, awayGrace+1, 0.01
	a.step(0.05)
	if c.dead == nil || c.dead.Cause != "away" {
		t.Fatalf("died %+v", c.dead)
	}
}

func TestABotAwayFromHomeHeadsBack(t *testing.T) {
	a := newTestArena()
	x, y, _ := a.pointIn(tundra, 400)
	bot := put(t, a, "bot", "Raptor", x, y)
	bot.bot = &brain{lifespan: 1e9, wary: 1, bold: 0.5}
	bot.away = botAwayFor + 1
	a.decide(bot)
	if bot.bot.mode != homing || a.biomeAt(bot.bot.goalX, bot.bot.goalY) != meadow {
		t.Fatalf("mode %d, goal in %s", bot.bot.mode, a.biomeAt(bot.bot.goalX, bot.bot.goalY))
	}
	d := math.Hypot(bot.bot.goalX-bot.x, bot.bot.goalY-bot.y)
	for range 40 {
		a.step(0.05)
	}
	if math.Hypot(bot.bot.goalX-bot.x, bot.bot.goalY-bot.y) >= d {
		t.Fatal("the bot did not head home")
	}
}

func TestStatusesReachThePlayer(t *testing.T) {
	a := newTestArena()
	dragon := put(t, a, "ann", "Dragon", 3000, 4000)
	c := put(t, a, "bea", "Raptor", 3300, 7600)
	a.inflict(dragon, c, dragon.kind().Ability, 0, 50)
	a.step(0.05)
	var m meAlive
	if err := json.Unmarshal(encodeMe(nil, viewer{cr: c}), &m); err != nil {
		t.Fatal(err)
	}
	if m.Status["burn"] <= 0 || m.Away <= 0 || a.flags(c)&(512|1<<21) != 512|1<<21 {
		t.Fatalf("status %v, away %v, flags %b", m.Status, m.Away, a.flags(c))
	}
}

func TestOnlyMythicsEatAmbrosiaAndTheRiftIsTheirHome(t *testing.T) {
	a := newTestArena()
	x, y := a.rift.X, a.rift.Y
	rex := put(t, a, "ann", "T-Rex", x, y)
	griffin := put(t, a, "bea", "Griffin", x+600, y)
	amb := foodIndex("ambrosia")
	a.food = []*foodItem{{id: a.id(), kind: amb, x: x + 5, y: y}, {id: a.id(), kind: amb, x: x + 605, y: y}}
	a.step(0.05)
	if len(a.food) != 1 || a.food[0].x != x+5 {
		t.Fatalf("food left %d: a t-rex ate ambrosia or a griffin did not", len(a.food))
	}
	if !a.atHome(griffin) || a.atHome(rex) {
		t.Fatalf("griffin at home %v, t-rex at home %v", a.atHome(griffin), a.atHome(rex))
	}
}

func TestPickingOnTheSmallPaysLittleAndMythicFightsInTheRiftPayMore(t *testing.T) {
	a := newTestArena()
	dragon := put(t, a, "ann", "Dragon", 3000, 3000)
	compy := put(t, a, "bea", "Compy", 3000, 3000)
	raptor := put(t, a, "cy", "Raptor", 3000, 3000)
	compy.xp, raptor.xp = 100, 100
	xp := dragon.xp
	a.eat(dragon, compy)
	small := dragon.xp - xp
	if small >= 10+100*0.4 {
		t.Fatalf("a dragon gained %v for a compy", small)
	}
	serpent := put(t, a, "dee", "Sea Serpent", 3000, 3000)
	serpent.xp = 100
	xp = dragon.xp
	a.eat(dragon, serpent)
	outside := dragon.xp - xp
	griffin := put(t, a, "eve", "Griffin", a.rift.X, a.rift.Y)
	griffin.xp = 100
	dragon.x, dragon.y = a.rift.X, a.rift.Y
	xp = dragon.xp
	a.eat(dragon, griffin)
	if inRift := dragon.xp - xp; inRift <= outside || outside <= small {
		t.Fatalf("a compy %v, a mythic outside %v, in the Rift %v", small, outside, inRift)
	}
}

func TestAfterEvolvingThereIsLongerToFindANewHome(t *testing.T) {
	a := newTestArena()
	x, y, _ := a.pointIn(tundra, 400)
	c := put(t, a, "ann", "Millipede", x, y)
	c.offer = true
	a.evolve(c, spOf(t, "Compy"))
	for range 15 {
		a.step(1)
	}
	if c.away < 14 || c.hp < c.maxHP() {
		t.Fatalf("away %v, hp %v of %v", c.away, c.hp, c.maxHP())
	}
}

func TestADiverIsOutOfReachOfTheSurfaceUntilItsBreathRunsOut(t *testing.T) {
	a := newTestArena()
	sx := a.coastX(8000) + 2000
	mosa := put(t, a, "ann", "Mosasaur", sx, 8000)
	fish := put(t, a, "bea", "Ichthyosaur", sx+60, 8000)
	land := put(t, a, "cy", "Plesiosaur", 3000, 3000)
	a.step(0.05)
	a.dive(land)
	if land.diving {
		t.Fatal("dived on land")
	}
	a.dive(fish)
	if !fish.diving {
		t.Fatal("a sea creature in the sea did not dive")
	}
	hp := fish.hp
	for range 10 {
		a.step(0.05)
	}
	a.useAbility(fish)
	if fish.hp != hp || fish.abilityCd != 0 {
		t.Fatalf("a diver was bitten (%v from %v) or used its skill", fish.hp, hp)
	}
	a.useAbility(mosa)
	if fish.hp != hp {
		t.Fatal("a skill from the surface hurt a diver")
	}
	for range 200 {
		a.step(0.05)
	}
	if fish.diving {
		t.Fatalf("still under after its breath ran out: oxygen %v", fish.oxygen)
	}
	o := fish.oxygen
	a.step(0.5)
	if fish.dead == nil && fish.oxygen <= o {
		t.Fatal("did not breathe again at the surface")
	}
}

func TestBotsDiveToGetAway(t *testing.T) {
	a := newTestArena()
	sx := a.coastX(8000) + 2000
	a.minBots = 1 // the bot stays as players come in
	bot := put(t, a, "bot", "Ichthyosaur", sx, 8000)
	bot.bot = &brain{lifespan: 1e9, wary: 1, bold: 0.5}
	put(t, a, "ann", "Livyatan", sx+150, 8000)
	a.step(0.05)
	a.decide(bot)
	a.think(bot, 0.05)
	if bot.bot.mode != fleeing || !bot.diving {
		t.Fatalf("mode %d, diving %v", bot.bot.mode, bot.diving)
	}
}

func TestADiverMustWaitBeforeDivingAgain(t *testing.T) {
	a := newTestArena()
	sx := a.coastX(8000) + 2000
	fish := put(t, a, "ann", "Ichthyosaur", sx, 8000)
	a.step(0.05)
	a.dive(fish)
	a.step(0.05)
	a.dive(fish) // back up
	a.dive(fish) // and straight down again: too soon
	if fish.diving || fish.diveCd == 0 {
		t.Fatalf("dived again at once: diving %v, wait %v", fish.diving, fish.diveCd)
	}
	for range int(diveCooldown/0.05) + 2 {
		a.step(0.05)
	}
	a.dive(fish)
	if !fish.diving {
		t.Fatalf("could not dive after the wait: wait %v, oxygen %v", fish.diveCd, fish.oxygen)
	}
	// running out of breath starts the wait too
	fish.oxygen = 1
	a.step(0.2)
	if fish.diving || fish.diveCd == 0 {
		t.Fatalf("out of breath: diving %v, wait %v", fish.diving, fish.diveCd)
	}
}

func TestTheRiverRunsFromTheRiftsLakeToTheSea(t *testing.T) {
	a := newArena(rand.New(rand.NewPCG(5, 6)), 20)
	pts := a.river.Pts
	first, last := pts[0], pts[len(pts)-1]
	if !a.inLake(first[0], first[1]) || last[0] < a.coastX(last[1]) {
		t.Fatalf("the river runs from %v to %v; the lake is at %v, the coast at %v", first, last, a.lake, a.coastX(last[1]))
	}
	for _, p := range pts {
		if a.terrain(p[0], p[1]) != ocean || pace(sea, a.terrain(p[0], p[1])) != 1 {
			t.Fatalf("a sea creature is slowed in the river at %v", p)
		}
		if b := a.biomeAt(p[0], p[1]); b != oceanBiome && b != rift {
			t.Fatalf("the river at %v is %s", p, b)
		}
		for _, set := range [][]circle{a.bushes.list, a.rocks.list, a.ponds.list, a.tar.list, a.lava.list, a.ice.list} {
			for _, k := range set {
				if math.Hypot(k.X-p[0], k.Y-p[1]) < k.R+riverHalf && math.Hypot(k.X-a.rift.X, k.Y-a.rift.Y) > a.rift.R {
					t.Fatalf("%v sits in the river at %v", k, p)
				}
			}
		}
	}
	for _, s := range a.sources {
		if s.Kind != "lilies" && !a.clearOfWater(s.X, s.Y, s.R-41) {
			t.Fatalf("a %s sits in the water at %v, %v", s.Kind, s.X, s.Y)
		}
	}
}

func TestTheServerStartsWithAnApexInTheRift(t *testing.T) {
	a := newArena(rand.New(rand.NewPCG(5, 6)), 20)
	ap := a.apex
	if ap == nil || ap != a.apexBot || ap.tier() != topTier || !a.inRift(ap) || a.theme != themeOf(ap.kind()) {
		t.Fatalf("apex %v, bot %v, theme %s", ap, a.apexBot, a.theme)
	}
	var m map[string]json.RawMessage
	if err := json.Unmarshal(a.view(viewer{follow: true}), &m); err != nil || !strings.Contains(string(m["apex"]), `"theme":"`+a.theme+`"`) {
		t.Fatalf("the state's apex: %s (%v)", m["apex"], err)
	}
	// it comes back after it dies
	ap.dead = &death{}
	a.step(0.05)
	if a.apexBot != nil {
		t.Fatal("a dead apex bot is still the apex bot")
	}
	for range int(apexRespawn/0.5) + 2 {
		a.step(0.5)
	}
	if a.apexBot == nil || a.apexBot.dead != nil {
		t.Fatal("no apex bot came back")
	}
}

func TestTheRiftTakesItsApexsNature(t *testing.T) {
	for name, want := range map[string]string{"Phoenix": inferno, "Dragon": inferno, "Frost Wyrm": blizzard, "Jormungandr": flood, "Kraken": flood, "Hydra": bog, "Thunderbird": storm, "Raptor": calm} {
		a := newTestArena()
		c := put(t, a, "ann", name, 3000, 3000)
		c.xp = 9000
		if c.tier() >= mythicTier {
			put(t, a, "bea", "Griffin", 3000, 3500).xp = 100 // a lesser mythic: not the apex
		}
		a.crown(0)
		if a.theme != want || want != calm && a.apex != c {
			t.Errorf("a %s apex makes the Rift %s, want %s", name, a.theme, want)
		}
	}
}

func TestASeaCreatureIsOnlyALittleSlowOnTheRiftsLand(t *testing.T) {
	a := newTestArena()
	x, y := a.rift.X+a.rift.R*0.7, a.rift.Y
	if a.terrain(x, y) != ground || !a.fits(sea, x, y) {
		t.Fatal("the Rift's land is not ground a sea creature can get about")
	}
	ox, oy, ok := a.pointIn(meadow, 400)
	if !ok || a.terrain(ox, oy) != ground {
		t.Fatal("no dry meadow")
	}
	in := put(t, a, "ann", "Jormungandr", x, y)
	out := put(t, a, "bea", "Jormungandr", ox, oy)
	for range 20 {
		for _, c := range []*creature{in, out} {
			c.dx, c.dy = 0, 1
		}
		a.step(0.05)
	}
	if gone, stranded := math.Hypot(in.x-x, in.y-y), math.Hypot(out.x-ox, out.y-oy); gone < stranded*riftPace/0.35*0.8 {
		t.Fatalf("in the Rift a Jormungandr went %v, on the meadow %v", gone, stranded)
	}
}

func TestTheRiftsMoodsFavourTheirApex(t *testing.T) {
	a := newTestArena()
	x, y := a.rift.X+a.rift.R*0.7, a.rift.Y
	raptor := put(t, a, "ann", "Raptor", x, y)
	salamander := put(t, a, "bea", "Salamander", x, y+300)
	yeti := put(t, a, "cy", "Yeti", x, y-300)
	worm := put(t, a, "dee", "Jormungandr", x, y+150)
	a.theme = inferno
	hp := raptor.hp
	a.metabolise(1)
	if raptor.hp < hp || a.might(salamander) != infernoMight || a.might(raptor) != 1 || a.might(worm) != 1 {
		t.Fatalf("the Inferno: raptor %v from %v, might salamander %v raptor %v", raptor.hp, hp, a.might(salamander), a.might(raptor))
	}
	a.theme = blizzard
	if !a.onIce(raptor) || a.onIce(yeti) {
		t.Fatalf("the blizzard: raptor slides %v, yeti slides %v", a.onIce(raptor), a.onIce(yeti))
	}
	a.theme = flood
	if a.terrain(x, y) != ocean || a.might(worm) != floodMight || floodMight >= infernoMight || a.might(raptor) != 1 {
		t.Fatalf("the flood: dry %v, might Jormungandr %v raptor %v", a.terrain(x, y) != ocean, a.might(worm), a.might(raptor))
	}
	a.theme = bog
	if a.tarPaceOf(raptor) >= 1 {
		t.Fatal("the bog did not slow a raptor")
	}
	a.theme = storm
	ox, oy := raptor.x, raptor.y
	a.gale(raptor, 1)
	if math.Hypot(raptor.x-ox, raptor.y-oy) < stormWind*0.9 {
		t.Fatal("the storm did not drag the raptor round")
	}
	a.theme = calm
	if a.onIce(raptor) || a.terrain(x, y) == ocean || a.tarPaceOf(raptor) != 1 || a.might(salamander) != 1 {
		t.Fatal("a calm Rift still does something")
	}
}

func TestTheApexBotKeepsToTheRift(t *testing.T) {
	a := newTestArena()
	a.apexTimer = 0
	a.crown(0)
	bot := a.apexBot
	if bot == nil {
		t.Fatal("no apex bot")
	}
	bot.x, bot.y = a.rift.X+a.rift.R+900, a.rift.Y-1200 // strayed out into the Fernlands
	if a.terrain(bot.x, bot.y) == ocean {
		bot.y += 600
	}
	a.decide(bot)
	if bot.bot.mode != homing || math.Hypot(bot.bot.goalX-a.rift.X, bot.bot.goalY-a.rift.Y) > a.rift.R {
		t.Fatalf("mode %d, goal %v, %v", bot.bot.mode, bot.bot.goalX, bot.bot.goalY)
	}
}

func TestTheApexBotGuardsTheRift(t *testing.T) {
	a := newTestArena()
	a.apexTimer = 0
	a.crown(0)
	apex := a.apexBot
	apex.sp = spOf(t, "Phoenix") // its fire blasts reach 450 px
	apex.x, apex.y, apex.hunger = a.rift.X, a.rift.Y, maxHunger
	small := put(t, a, "ann", "Compy", apex.x+150, apex.y)
	rival := put(t, a, "bea", "Frost Wyrm", apex.x+400, apex.y)
	think := func() {
		apex.bot.rethink, apex.abilityCd, apex.cooldown = 0, 0, 0
		a.think(apex, 0.05)
	}
	think()
	if apex.bot.mode != chasing || apex.bot.target != rival {
		t.Fatalf("mode %d: went for %v, not the rival of its own tier", apex.bot.mode, apex.bot.target)
	}
	if apex.abilityCd == 0 || apex.dash > 0 {
		t.Fatalf("skill cooling %v, boosting %v: want its skill on a rival in range, and no boost from afar", apex.abilityCd, apex.dash)
	}
	rival.x = apex.x + apex.r() + rival.r() + 20
	think()
	if apex.dash == 0 {
		t.Fatal("did not boost into a rival of its own tier up close, the only way to bite one")
	}
	rival.x = a.rift.X + a.rift.R + 300 // out of the Rift: let go
	think()
	if apex.bot.target != small || apex.abilityCd == 0 {
		t.Fatalf("went for %v, skill cooling %v: want the small one left in the Rift, skill and all", apex.bot.target, apex.abilityCd)
	}
	for range 200 { // as long as it is in the Rift, it keeps after it
		apex.bot.chased += 0.05
		a.think(apex, 0.05)
	}
	if apex.bot.mode != chasing || apex.bot.target != small {
		t.Fatalf("mode %d: gave up on what is in the Rift", apex.bot.mode)
	}
}

// volleys has a Phoenix with its skill at level 5 spit fireballs at a Phoenix at close range until it is eaten, and
// says how many volleys that took.
func volleys(t *testing.T, target func(a *arena) *creature) int {
	a := newTestArena()
	shooter := put(t, a, "ann", "Phoenix", 3000, 3000)
	shooter.abilityLv, shooter.angle = 5, 0
	foe := target(a)
	for n := 1; n <= 40; n++ {
		shooter.abilityCd = 0
		a.useAbility(shooter)
		for range int(shooter.kind().Ability.Cooldown / 0.05) { // until it can spit again
			foe.x, foe.y, foe.vx, foe.vy = 3250, 3000, 0, 0
			shooter.x, shooter.y, shooter.vx, shooter.vy, shooter.angle = 3000, 3000, 0, 0, 0
			a.step(0.05)
			if foe.dead != nil {
				return n
			}
		}
	}
	return 99
}

func TestAMaxedPhoenixNeedsSeveralVolleysForAnother(t *testing.T) {
	plain := volleys(t, func(a *arena) *creature { return put(t, a, "bea", "Phoenix", 3250, 3000) })
	boss := volleys(t, func(a *arena) *creature {
		c := put(t, a, "bea", "Phoenix", 3250, 3000)
		c.biteLv, c.abilityLv, c.hpLv, c.regenLv, c.speedLv = 3, 3, 4, 3, 1 // as the apex bot
		c.hp = c.maxHP()
		return c
	})
	if plain < 4 || boss < plain+2 {
		t.Fatalf("a level 5 Phoenix eats a plain Phoenix in %d volleys and the apex in %d", plain, boss)
	}
}

func TestAVolleyHitsEachCreatureOnce(t *testing.T) {
	a := newTestArena()
	shooter := put(t, a, "ann", "Phoenix", 3000, 3000)
	shooter.abilityLv, shooter.angle = 5, 0
	foe := put(t, a, "bea", "Phoenix", 3220, 3000)
	hp := foe.hp
	a.useAbility(shooter)
	if len(a.shots) != 5 {
		t.Fatalf("%d shots", len(a.shots))
	}
	for range 10 {
		foe.x, foe.y = 3220, 3000
		a.step(0.05)
	}
	taken := hp - foe.hp
	one := min(abilityDamage(shooter), skillHitShare*foe.maxHP())
	if taken > one*1.2 || taken < one*0.5 {
		t.Fatalf("a volley took %v, one shot is %v", taken, one)
	}
}

func TestRegenHealsFasterAndSooner(t *testing.T) {
	a := newTestArena()
	slow := atHome(t, a, "ann", "Raptor")
	fast := atHome(t, a, "bea", "Raptor")
	fast.regenLv = 5
	for _, c := range []*creature{slow, fast} {
		c.hp = c.maxHP() / 2
		c.wound(a.clock)
	}
	for range 40 { // two seconds: before the usual wait is over
		a.step(0.05)
	}
	if slow.hp != slow.maxHP()/2 || fast.hp <= fast.maxHP()/2 {
		t.Fatalf("after 2 s: slow %v, fast %v (of %v)", slow.hp, fast.hp, slow.maxHP())
	}
	h0, f0 := slow.hp, fast.hp
	for range 40 {
		a.step(0.05)
	}
	if fast.hp-f0 <= (slow.hp-h0)*1.5 {
		t.Fatalf("regen 5 healed %v to the plain %v", fast.hp-f0, slow.hp-h0)
	}
}

func TestASkillUsedAsOftenAsItCanOutpacesRegen(t *testing.T) {
	a := newTestArena()
	foe := atHome(t, a, "ann", "Mammoth")
	foe.regenLv, foe.hpLv = maxLevel, maxLevel
	puller := put(t, a, "bea", "Millipede", foe.x+3000, foe.y) // far off, out of the fight
	puller.sp = spOf(t, "Kraken")
	hp := foe.maxHP() * 0.8
	foe.hp = hp
	for range 4 { // a pull, the weakest skill on the longest cooldown, every time it is ready
		puller.abilityCd = puller.kind().Ability.Cooldown
		a.strike(puller, foe, puller.kind().Ability, 0, abilityDamage(puller), 0)
		for range int(puller.kind().Ability.Cooldown / 0.05) {
			puller.abilityCd = max(0, puller.abilityCd-0.05)
			a.metabolise(0.05)
		}
	}
	if foe.hp >= hp-abilityDamage(puller)*against(puller, foe)*3 {
		t.Fatalf("four pulls took %v of %v, one is %v", hp-foe.hp, foe.maxHP(), abilityDamage(puller)*against(puller, foe))
	}
}

func TestNothingBitesBackFromBehind(t *testing.T) {
	a := newTestArena()
	big := put(t, a, "ann", "Raptor", 5000, 5000)
	small := put(t, a, "bea", "Millipede", 0, 0)
	big.angle, small.angle = 0, 0 // both face +x
	d := big.r() + small.r()*0.5
	small.x, small.y = big.x+d*math.Cos(1.75), big.y+d*math.Sin(1.75) // at big's side, behind its middle, off its tail
	if !behind(small, big) || atTail(big, small) {
		t.Fatalf("behind %v, at the tail %v", behind(small, big), atTail(big, small))
	}
	hp := small.hp
	a.contact()
	if small.hp != hp {
		t.Fatal("a raptor bit what was behind it")
	}
	small.x, small.y = big.x+big.r()+small.r()*0.5, big.y // in front of big; big behind small
	bhp := big.hp
	a.preyBite(big, small)
	if small.hp >= hp || big.hp != bhp {
		t.Fatalf("bitten from behind: millipede %v from %v, raptor %v from %v", small.hp, hp, big.hp, bhp)
	}
}

func TestEveryStatCanBeRaised(t *testing.T) {
	a := newTestArena()
	c := put(t, a, "ann", "Raptor", 3000, 3000)
	c.points = len(stats)
	for _, s := range stats {
		a.upgrade(c, s)
	}
	if c.points != 0 || c.biteLv+c.abilityLv+c.hpLv+c.regenLv+c.speedLv != len(stats) {
		t.Fatalf("points left %d", c.points)
	}
}

func TestOneOfTheSameTierBitesATailAndCannotBeBittenThere(t *testing.T) {
	a := newTestArena()
	front := put(t, a, "ann", "Raptor", 3000, 3000)
	back := put(t, a, "bea", "Raptor", 3000-front.r()*1.5, 3000) // behind it, at its tail
	front.angle, back.angle = 0, 0
	hp, bhp := front.hp, back.hp
	a.contact()
	if front.hp >= hp || back.hp != bhp || front.tailBit == 0 {
		t.Fatalf("the raptor at the tail took %v and gave %v", bhp-back.hp, hp-front.hp)
	}
	// side by side, neither at the other's tail, and with no boost: no bite
	a2 := newTestArena()
	p := put(t, a2, "ann", "Raptor", 3000, 3000)
	q := put(t, a2, "bea", "Raptor", 3000, 3000+p.r()*1.5)
	p.angle, q.angle = 0, 0
	a2.contact()
	if p.hp != p.maxHP() || q.hp != q.maxHP() {
		t.Fatal("same-tier creatures side by side bit each other without a boost")
	}
}
