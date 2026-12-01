package websocket

import (
	"encoding/json"
	"html"
	"maps"
	"math"
	"math/rand/v2"
	"slices"
)

// The arena is the game, Gobble Grove: one world that every logged-in player shares, topped up with bots
// so it is never empty. Land runs west to a beach; the sea lies east of it. Creatures eat food to gain xp, and with
// enough of it a creature may evolve into one of the species its own leads to (species.go), and each evolution earns
// a stat point that raises its bite, ability, health, regen or speed. The top tier evolves no further.
//
// Fights are hp against bites. A creature bites any smaller creature it touches, every preyBiteCd, except behind it:
// there its teeth cannot reach, and at its tail the smaller one bites its weak spot (tailBonus). One of its own tier
// it bites only with a boost, or at its tail, as a smaller one would. No one hit takes more than maxHitShare of a
// creature's health, so nothing is eaten in one bite: a bitten creature is thrown clear, gets a burst of speed to run
// with, and bites back as it goes (unless bitten from behind), and a boost
// into a bigger creature bites it too, the harder the closer in size they are. A hurt that empties a creature's hp
// eats it, whichever of the two is bigger. Health grows back only once a creature has not been hurt for a while.
// Small creatures hide in bushes and kelp, where nothing can bite them. Hunger falls all the time, faster the bigger
// the creature is, and an empty belly costs hp. Only the hub goroutine touches an arena; it steps it once a tick.

type foodKind struct {
	Name   string  `json:"name"`
	R      float64 `json:"r"`
	XP     float64 `json:"xp"`
	Hunger float64 `json:"hunger"`
	Sea    bool    `json:"sea"`    // found at sea
	Full   bool    `json:"full"`   // feeds big creatures as much as small ones; other food feeds them less
	Mythic bool    `json:"mythic"` // only the mythical tiers can eat it
}

// foodKinds are all the food there is. What grows loose in each biome is in looseFood (biome.go); the rest comes from
// sources (terrain.go) or from creatures.
var foodKinds = []foodKind{
	{Name: "berry", R: 7, XP: 3, Hunger: 5},
	{Name: "mushroom", R: 9, XP: 6, Hunger: 7},
	{Name: "egg", R: 10, XP: 12, Hunger: 12},
	{Name: "krill", R: 7, XP: 3, Hunger: 5, Sea: true},
	{Name: "clam", R: 9, XP: 6, Hunger: 7, Sea: true},
	{Name: "fish", R: 11, XP: 12, Hunger: 12, Sea: true},
	{Name: "meat", R: 10, XP: 15, Hunger: 18, Full: true},
	{Name: "ginkgo", R: 9, XP: 8, Hunger: 9},
	{Name: "termites", R: 8, XP: 4, Hunger: 5},
	{Name: "lily", R: 10, XP: 5, Hunger: 8},
	{Name: "shrimp", R: 8, XP: 6, Hunger: 6, Sea: true},
	{Name: "starfruit", R: 13, XP: 60, Hunger: 30, Full: true},
	{Name: "fernhead", R: 9, XP: 6, Hunger: 7},
	{Name: "emberberry", R: 8, XP: 7, Hunger: 6},
	{Name: "frostberry", R: 8, XP: 5, Hunger: 6},
	{Name: "pinecone", R: 10, XP: 8, Hunger: 8},
	{Name: "ambrosia", R: 14, XP: 70, Hunger: 40, Full: true, Mythic: true}, // the Titan's Rift's own
}

const meat = 6 // index of meat in foodKinds

const (
	worldW, worldH = 20000.0, 16000.0
	coastStep      = 150.0 // px between the points of the coastline
	maxHunger      = 100.0
	spawnGuard     = 3.0  // seconds a new creature cannot be eaten or hurt
	boostTime      = 0.35 // seconds a boost lasts
	boostCooldown  = 1.6  // seconds between boosts
	boostCost      = 4.0  // hunger
	boostSpeed     = 2.1  // times the species' speed
	maxLevel       = 5    // the most a stat can be raised
	biteBonus      = 0.15 // bite damage a level adds, as a share
	abilityBonus   = 0.12 // skill damage a level adds, as a share
	hpBonus        = 0.2  // max health a level adds, as a share
	regenBonus     = 0.3  // how fast health grows back: what a level adds, as a share
	regenSooner    = 0.3  // and how much sooner after a hurt it starts, seconds a level
	speedBonus     = 0.05 // speed a level adds, as a share
	regenRate      = 0.04 // the share of its max health a creature heals a second, before levels
	preyBiteCd     = 0.75 // seconds between a creature's bites on smaller ones it touches
	maxHitShare    = 0.5  // the most of a creature's health one hit can take
	sameTierBite   = 1.2  // a boosting bite on a creature of one's own tier, times the bite
	counterShare   = 0.5  // a bitten creature bites back with this share of its bite
	adrenaline     = 1.0  // seconds a bitten creature runs faster
	adrenalineMul  = 1.3  // and how much faster
	healDelay      = 3.0  // seconds after a hurt before health grows back
	tailBonus      = 1.5  // a bite on a bigger creature's tail, times the bite
	tailBoostBonus = 1.4  // and with a boost, times that again
	spectatorView  = 1100.0
)

// terrain under a point
const (
	ground = iota
	pond
	ocean
)

var botNames = []string{
	"Bramble", "Thistle", "Mossback", "Pebble", "Juniper", "Clover", "Sorrel", "Burdock", "Nettle", "Fennel",
	"Hazel", "Rowan", "Tansy", "Yarrow", "Bracken", "Sedge", "Wren", "Marlow", "Quill", "Tumble", "Cinder",
	"Dapple", "Flint", "Gorse", "Heath", "Larch", "Midge", "Nutmeg", "Pip", "Rush", "Sloe", "Teasel", "Umber",
	"Vetch", "Whin", "Burr", "Coral", "Kelpie", "Brine", "Shoal", "Driftwood", "Barnacle", "Skerry", "Tidewrack",
	"Pumice", "Obsidian", "Amber", "Fossil",
}

type circle struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
	R float64 `json:"r"`
}

type creature struct {
	id                     int
	name                   string
	nameJSON               []byte // name as a JSON string, html-escaped like every name the app sends
	bot                    *brain // nil for a player's creature
	sp                     int    // its species: an index in speciesList
	x, y, vx, vy, angle    float64
	dx, dy                 float64 // where it is steering; |d| <= 1 is the share of full speed
	xp                     float64 // all it has gained: its score
	progress               float64 // xp gained toward its next evolution
	grazed                 float64 // of its xp, what it gained from food (the rest is from creatures it ate)
	hp, hunger             float64
	cooldown, dash, guard  float64         // seconds
	abilityCd              float64         // seconds until its ability is ready
	biteCd                 float64         // seconds until it bites a smaller creature again
	flee                   float64         // seconds of speed left from being bitten
	tailBit                float64         // seconds its tail shows as bitten
	hurtAt                 float64         // arena clock when it was last hurt
	healAt                 float64         // arena clock when its health may start growing back
	charging               float64         // seconds left of an ability charge
	fx                     float64         // seconds its ability shows
	bit                    bool            // this boost already bit someone
	chargeHits             []int           // the creatures this charge has hit
	st                     [nStatus]status // its status effects (status.go)
	stopSafe               float64         // seconds it cannot be frozen or stunned again
	away                   float64         // seconds it has been out of its home biome
	grace                  float64         // seconds it may be away before it wastes away: longer just after evolving
	diving                 bool            // under the water (dive.go)
	oxygen                 float64         // its breath, for diving
	diveCd                 float64         // seconds before it can dive again
	offer                  bool            // it may evolve, and has not chosen
	points                 int             // stat points to spend
	biteLv, abilityLv      int
	hpLv, speedLv, regenLv int
	hidden, wet            bool
	kills                  int
	killWorth              float64 // its kills, each counted at what it was worth (preyWorth): for the gym's reward
	dealt                  float64 // the hurt it has done others, as shares of their max health times what they were worth
	born                   float64 // arena clock
	dead                   *death  // set the tick it dies
}

func (c *creature) kind() *species { return &speciesList[c.sp] }
func (c *creature) tier() int      { return speciesList[c.sp].Tier }
func (c *creature) r() float64     { return speciesList[c.sp].R }
func (c *creature) maxHP() float64 { return speciesList[c.sp].HP * (1 + hpBonus*float64(c.hpLv)) }

// death is how a creature ended; a player's view shows it until they spawn again.
type death struct {
	By    string // the name of who ate it, "" when it starved or burned
	Cause string // "eaten", "starved" or "lava"
	BySp  int    // their species
	Sp    int    // the species it had reached
	XP    float64
	Kills int
	Secs  float64 // how long it lived
	left  bool    // its player left: no meat
}

type foodItem struct {
	id, kind int
	x, y     float64
	src      *source // the source it grew from; nil for none
	biome    string  // the biome it grew loose in; "" for none
	gone     bool    // eaten this step
}

// eaten is one thing eaten this tick, for the views to animate: food or a creature, and the id of the creature that ate it.
type eaten struct {
	food   bool
	id, by int
}

type arena struct {
	rng                 *rand.Rand
	rate                int
	prof                tickProf
	clock               float64
	nextID              int
	creatures           []*creature
	food                []*foodItem
	grid                foodGrid // the food by where it lies, rebuilt each step (grid.go)
	shots               []*shot
	coast               []float64 // the coastline: the sea starts at coast[i] px from the west, at y = i*coastStep
	ponds, bushes, kelp circles
	islands, tar        circles
	lava, ice           circles
	edges               edges
	rift                circle // the Titan's Rift
	lake                circle // the lake in the middle of the Rift (river.go)
	river               river
	apex                *creature // the server's apex (apex.go); nil for none
	apexBot             *creature // the apex bot, while it lives
	apexTimer           float64   // seconds until another apex bot comes
	theme               string    // the Rift's, after its apex
	apexJSON            []byte    // the apex and theme, for the state messages
	rocks, reefs        circles   // crags: land and sea
	sources             []*source
	starTimer           float64
	eaten               []eaten
	foodTarget          map[string]int // how much loose food each biome grows back to
	minBots             int            // bots the arena keeps however many players there are
	learnedShare        float64        // the share of new bots steered by the trained policy (policy.go)
	totalCreatures      int            // creatures bots fill the arena up to
	crowd               int            // bots brought round a player as it spawns (crowdNear); 0 in play
	botTimer            float64
	world               []byte // the map as a "world" message, sent once to each connection
	board               []byte // the leaderboard as JSON, refreshed each step
}

func newArena(rng *rand.Rand, rate int) *arena {
	a := &arena{rng: rng, rate: rate, minBots: 60, totalCreatures: 240, foodTarget: maps.Clone(foodTarget)}
	a.makeMap()
	a.world = encodeWorld(a)
	a.restockFood(math.MaxInt)
	for range a.totalCreatures {
		a.spawnBot()
	}
	a.spawnApex()
	a.crown(0)
	a.board = encodeBoard(a.creatures)
	return a
}

// scatter places n circles with radii in [minR, maxR] where ok says, apart from each other and from `avoid`.
func (a *arena) scatter(n int, minR, maxR float64, avoid []circle, ok func(x, y, r float64) bool) []circle {
	out := []circle{}
	for tries := 0; len(out) < n && tries < n*80; tries++ {
		c := circle{R: minR + a.rng.Float64()*(maxR-minR)}
		c.X = c.R + 120 + a.rng.Float64()*(worldW-2*c.R-240)
		c.Y = c.R + 120 + a.rng.Float64()*(worldH-2*c.R-240)
		if !ok(c.X, c.Y, c.R) {
			continue
		}
		clear := true
		for _, o := range slices.Concat(out, avoid) {
			if math.Hypot(c.X-o.X, c.Y-o.Y) < c.R+o.R+80 {
				clear = false
				break
			}
		}
		if clear {
			out = append(out, c)
		}
	}
	return out
}

func (a *arena) id() int {
	a.nextID++
	return a.nextID
}

// coastX is how far east the land runs at y.
func (a *arena) coastX(y float64) float64 {
	f := max(0, min(worldH, y)) / coastStep
	i := min(int(f), len(a.coast)-2)
	return a.coast[i] + (a.coast[i+1]-a.coast[i])*(f-float64(i))
}

func (a *arena) terrain(x, y float64) int {
	if x > a.coastX(y) && a.islands.at(x, y) == nil || a.inLake(x, y) || a.inRiver(x, y) {
		return ocean
	}
	if a.theme == flood && math.Hypot(x-a.rift.X, y-a.rift.Y) < a.rift.R {
		return ocean // a sea apex floods the Rift
	}
	if a.ponds.at(x, y) != nil {
		return pond
	}
	return ground
}

// covered says whether a creature of radius r at x, y is hidden by a bush or kelp: its middle well inside one.
func (a *arena) covered(x, y, r float64) bool {
	for _, set := range []*circles{&a.bushes, &a.kelp} {
		for _, i := range set.cell(x, y) {
			if b := set.list[i]; math.Abs(x-b.X) < b.R && math.Hypot(x-b.X, y-b.Y)+r*0.6 < b.R {
				return true
			}
		}
	}
	return false
}

// fits says whether a species can get about at x, y: land creatures out of the sea, sea creatures in it, and anything
// anywhere in the Titan's Rift.
func (a *arena) fits(habitat string, x, y float64) bool {
	if math.Hypot(x-a.rift.X, y-a.rift.Y) < a.rift.R {
		return true
	}
	switch habitat {
	case land:
		return a.terrain(x, y) != ocean
	case sea:
		return a.terrain(x, y) == ocean
	}
	return true
}

// pace is the share of its speed a species moves at over a terrain.
func pace(habitat string, t int) float64 {
	switch {
	case habitat == air || t == ground && habitat != sea:
		return 1
	case habitat == land && t == pond:
		return 0.6
	case habitat == land:
		return 0.45
	case habitat == sea && t == ocean:
		return 1
	case habitat == sea && t == pond:
		return 0.8
	case habitat == sea:
		return 0.35 // stranded
	}
	return 1.1 // amphibious, in water
}

// growFood adds one loose food to a biome, of a kind drawn by its share there.
func (a *arena) growFood(biome string) {
	roll := a.rng.Float64()
	name := ""
	for _, k := range looseFood[biome] {
		name = k.name
		if roll < k.share {
			break
		}
		roll -= k.share
	}
	if x, y, ok := a.pointIn(biome, 30); ok {
		a.food = append(a.food, &foodItem{id: a.id(), kind: foodIndex(name), x: x, y: y, biome: biome})
	}
}

// looseOrder is the biomes food grows loose in, in the order they are restocked.
var looseOrder = append(slices.Clone(biomeOrder), rift)

// restockFood grows up to n loose food in the biomes that have less than they should.
func (a *arena) restockFood(n int) {
	have := make([]int, len(looseOrder))
	for _, f := range a.food {
		if i := slices.Index(looseOrder, f.biome); i >= 0 {
			have[i]++
		}
	}
	for i, b := range looseOrder {
		want := a.foodTarget[b]
		for ; n > 0 && have[i] < want; n-- {
			a.growFood(b)
			have[i]++
		}
	}
}

// spawnPoint is a place in a biome, the one of a few tries furthest from anything that could eat a creature of sp.
func (a *arena) spawnPoint(sp int, biome string) (float64, float64) {
	tier := speciesList[sp].Tier
	bestX, bestY, best := worldW/2, worldH/2, -1.0
	for range 24 {
		x, y, ok := a.pointIn(biome, 150)
		if !ok {
			continue
		}
		near := 1e9
		for _, c := range a.creatures {
			if c.tier() > tier {
				near = min(near, math.Hypot(c.x-x, c.y-y))
			}
		}
		if near > best {
			bestX, bestY, best = x, y, near
		}
	}
	return bestX, bestY
}

func (a *arena) add(name string, sp int, xp float64, bot *brain, biome string) *creature {
	c := &creature{id: a.id(), name: name, bot: bot, sp: sp, xp: xp, hp: speciesList[sp].HP, hunger: maxHunger * 0.8, guard: spawnGuard, born: a.clock, hurtAt: -healDelay, grace: awayGrace, oxygen: maxOxygen}
	c.nameJSON, _ = json.Marshal(html.EscapeString(name))
	c.x, c.y = a.spawnPoint(sp, biome)
	c.angle = a.rng.Float64() * 2 * math.Pi
	a.creatures = append(a.creatures, c)
	return c
}

// spawn starts a player's new creature as the starter species, in the meadow, in place of a bot (makeRoom).
func (a *arena) spawn(name string) *creature {
	a.makeRoom()
	c := a.add(name, starter, 0, nil, meadow)
	a.crowdNear(c)
	return c
}

// makeRoom takes out the bot with the least xp (never the apex bot) for a player about to spawn, if the arena holds more
// bots than it keeps with that player in (botsWanted): bots, learned ones above all, are most of what a tick costs, so a
// player takes one's place rather than adding to them. One goes for each spawn, as restockBots brings one back for each
// player that dies or leaves.
func (a *arena) makeRoom() {
	players, bots := 1, 0 // the player about to come in
	var least *creature
	for _, c := range a.creatures {
		switch {
		case c.dead != nil:
		case c.bot == nil:
			players++
		default:
			bots++
			if c != a.apexBot && (least == nil || c.xp < least.xp) {
				least = c
			}
		}
	}
	if least != nil && bots > a.botsWanted(players) {
		a.remove(least)
	}
}

// botsWanted is how many bots the arena keeps with this many players in: enough to fill it to totalCreatures, and never
// fewer than minBots.
func (a *arena) botsWanted(players int) int {
	return max(a.minBots, a.totalCreatures-players)
}

// remove takes a creature out at the next step, as when its player has gone for good.
func (a *arena) remove(c *creature) {
	if c.dead == nil {
		c.dead = &death{left: true}
	}
}

// boost starts a dash, if the creature has the hunger and is not cooling down. A boost ends spawn protection.
func (a *arena) boost(c *creature) {
	if c.dead != nil || c.cooldown > 0 || c.hunger < boostCost || c.stopped() {
		return
	}
	c.dash, c.cooldown, c.bit, c.guard = boostTime, boostCooldown, false, 0
	c.hunger -= boostCost
}

// evolve answers a creature's offer: into species `to`, one its species leads to, for a stat point. The next bar starts
// from nothing: no xp carries over, so every tier is earned in full.
func (a *arena) evolve(c *creature, to int) {
	if c.dead != nil || !c.offer || !slices.Contains(c.kind().Next, to) {
		return
	}
	c.offer = false
	c.points++
	c.progress = 0
	c.sp = to
	c.st, c.away, c.grace = [nStatus]status{}, 0, evolveGrace // a new body: its old troubles are gone, and it has time to find its new home
	c.hp = c.maxHP()
	c.hunger = min(maxHunger, c.hunger+25)
	c.abilityCd = 0
}

// stats are what a stat point can raise.
var stats = []string{"bite", "ability", "health", "regen", "speed"}

// statBonus is what a level of each stat adds, for the views.
var statBonus = map[string]float64{"bite": biteBonus, "ability": abilityBonus, "health": hpBonus, "regen": regenBonus, "speed": speedBonus}

// upgrade spends a stat point on "bite", "ability", "health" (max health), "regen" (health growing back faster and
// sooner) or "speed". Raising health heals by what it adds.
func (a *arena) upgrade(c *creature, stat string) {
	if c.dead != nil || c.points == 0 {
		return
	}
	lv := map[string]*int{"bite": &c.biteLv, "ability": &c.abilityLv, "health": &c.hpLv, "regen": &c.regenLv, "speed": &c.speedLv}[stat]
	if lv == nil || *lv >= maxLevel {
		return
	}
	before := c.maxHP()
	*lv++
	c.points--
	c.hp += c.maxHP() - before
}

func (a *arena) step(dt float64) {
	a.clock += dt
	a.eaten = a.eaten[:0]
	a.grid.build(a.food)
	for _, c := range a.creatures {
		if c.bot != nil {
			a.think(c, dt)
		}
	}
	a.prof.lap(phThink)
	for _, c := range a.creatures {
		a.move(c, dt)
	}
	a.prof.lap(phMove)
	a.abilities(dt)
	a.graze()
	a.contact()
	a.statuses(dt)
	a.metabolise(dt)
	a.prof.lap(phRules)
	a.creatures = slices.DeleteFunc(a.creatures, func(c *creature) bool { return c.dead != nil })
	for _, c := range a.creatures { // pushes and growing can reach past the border, or onto a crag
		a.keepOffCrags(c)
		r := c.r()
		c.x, c.y = max(r, min(worldW-r, c.x)), max(r, min(worldH-r, c.y))
	}
	a.growSources(dt)
	a.restockFood(int(math.Ceil(dt * 60 * mapScale * mapScale)))
	a.restockBots(dt)
	a.crown(dt)
	a.board = encodeBoard(a.creatures)
	a.prof.lap(phUpkeep)
}

func (a *arena) move(c *creature, dt float64) {
	sp := c.kind()
	c.cooldown = max(0, c.cooldown-dt)
	c.guard = max(0, c.guard-dt)
	c.dash = max(0, c.dash-dt)
	c.biteCd = max(0, c.biteCd-dt)
	c.flee = max(0, c.flee-dt)
	c.tailBit = max(0, c.tailBit-dt)
	dx, dy := c.dx, c.dy
	m := math.Hypot(dx, dy)
	if m > 1 {
		dx, dy, m = dx/m, dy/m, 1
	}
	if m > 0.05 && c.charging <= 0 && !c.stopped() {
		c.angle = math.Atan2(dy, dx)
	}
	t := a.terrain(c.x, c.y)
	c.wet = t != ground
	c.breathe(dt)
	p := pace(sp.Habitat, t)
	if p < riftPace && a.inRift(c) { // the wrong ground in the Rift only slows a little
		p = riftPace
	}
	speed := sp.Speed * p * a.tarPaceOf(c) * (1 + speedBonus*float64(c.speedLv))
	if c.diving {
		speed *= diveSpeed
	}
	if c.flee > 0 {
		speed *= adrenalineMul
	}
	speed *= c.slowedBy()
	if t == ground && sp.Habitat == land && !sp.Hides && a.bushes.at(c.x, c.y) != nil {
		speed *= 0.75 // the big ones push through
	}
	tx, ty := dx*speed, dy*speed
	switch { // a dash and a charge go the way it faces, flat out
	case c.stopped():
		tx, ty = 0, 0
	case c.charging > 0:
		tx, ty = math.Cos(c.angle)*speed*2.6, math.Sin(c.angle)*speed*2.6
	case c.dash > 0:
		tx, ty = math.Cos(c.angle)*speed*boostSpeed, math.Sin(c.angle)*speed*boostSpeed
	}
	k := min(1, dt*8)
	if a.onIce(c) { // it slides: slow to turn or stop, and a little faster
		k = min(1, dt*1.4)
		tx, ty = tx*1.15, ty*1.15
	}
	c.vx += (tx - c.vx) * k
	c.vy += (ty - c.vy) * k
	c.x = max(sp.R, min(worldW-sp.R, c.x+c.vx*dt))
	c.y = max(sp.R, min(worldH-sp.R, c.y+c.vy*dt))
	a.gale(c, dt)
	a.keepOffCrags(c)
	c.hidden = sp.Hides && (a.covered(c.x, c.y, sp.R) || sp.Habitat == amph && c.wet)
}

// graze lets each creature eat the food it touches. Most food feeds the big ones less; meat and starfruit feed
// everyone the same.
func (a *arena) graze() {
	ate := false
	for _, c := range a.creatures {
		r := c.r()
		plant := max(0.3, 1-0.08*float64(c.tier()))
		a.grid.near(c.x, c.y, r+maxFoodR, func(f *foodItem) {
			k := foodKinds[f.kind]
			if f.gone || math.Hypot(f.x-c.x, f.y-c.y) > r+k.R*0.3 || k.Mythic && c.tier() < mythicTier {
				return
			}
			share := plant
			if k.Full {
				share = 1
			}
			if f.src != nil {
				f.src.count--
			}
			c.grazed += a.gain(c, k.XP*share)
			c.hunger = min(maxHunger, c.hunger+k.Hunger*share)
			a.eaten = append(a.eaten, eaten{food: true, id: f.id, by: c.id})
			f.gone, ate = true, true
		})
	}
	if ate {
		a.food = slices.DeleteFunc(a.food, func(f *foodItem) bool { return f.gone })
	}
}

// gain adds xp, a bot's more slowly, and says how much.
func (a *arena) gain(c *creature, xp float64) float64 {
	if c.bot != nil {
		xp *= botXP
	}
	c.xp += xp
	c.progress += xp
	return xp
}

func biteDamage(c *creature) float64 {
	d := c.kind().ATK * (1 + biteBonus*float64(c.biteLv))
	if c.has(feared) {
		d *= fearBite
	}
	return d
}

// fightBack is the share of its damage a creature does to one `gap` tiers bigger: all of it a tier up, less beyond.
func fightBack(gap int) float64 {
	return 1 / (1 + 0.35*float64(gap-1))
}

// against is the share of the damage `by` does that reaches `o`: less the bigger o is.
func against(by, o *creature) float64 {
	if gap := o.tier() - by.tier(); gap > 0 {
		return fightBack(gap)
	}
	return 1
}

// tailSpot is the weak spot at a creature's tail: its middle and radius.
func tailSpot(c *creature) (x, y, r float64) {
	R := c.r()
	return c.x - math.Cos(c.angle)*R*0.9, c.y - math.Sin(c.angle)*R*0.9, R * 0.5
}

// atTail says whether small touches big's weak spot.
func atTail(big, small *creature) bool {
	x, y, r := tailSpot(big)
	return math.Hypot(small.x-x, small.y-y) < small.r()+r
}

// behind says whether p is in the half of o behind it, out of reach of o's teeth.
func behind(p, o *creature) bool {
	return (p.x-o.x)*math.Cos(o.angle)+(p.y-o.y)*math.Sin(o.angle) < 0
}

// preyBite is a bigger creature's bite on a smaller one it touches: harder the bigger the gap, and the smaller one
// bites back, unless bitten from behind, and runs.
func (a *arena) preyBite(big, small *creature) {
	gap := big.tier() - small.tier()
	big.biteCd = preyBiteCd
	small.flee = adrenaline
	a.hurt(big, small, biteDamage(big)*(1+0.3*float64(gap-1)), 380)
	if small.dead == nil && !small.stopped() && !behind(big, small) {
		a.hurt(small, big, biteDamage(small)*counterShare*fightBack(gap), 0)
	}
}

// contact settles every pair of creatures that touch: one eats the other, bites it, or they push apart.
func (a *arena) contact() {
	for i, p := range a.creatures {
		for _, q := range a.creatures[i+1:] {
			if p.dead != nil {
				break
			}
			if q.dead != nil {
				continue
			}
			if reach := p.r() + q.r(); math.Abs(p.x-q.x) >= reach || math.Abs(p.y-q.y) >= reach { // apart on an axis
				continue
			}
			big, small := p, q
			if q.tier() > p.tier() {
				big, small = q, p
			}
			rb, rs := big.r(), small.r()
			d := math.Hypot(big.x-small.x, big.y-small.y)
			if d >= rb+rs || small.hidden || big.hidden && big.tier() == small.tier() || apart(big, small) {
				continue
			}
			switch {
			case big.tier() > small.tier() && atTail(big, small):
				// at a bigger creature's tail, the smaller one bites its weak spot, and it cannot bite back from there
				if big.guard == 0 && !small.stopped() && (small.biteCd == 0 || small.dash > 0 && !small.bit) {
					dmg := biteDamage(small) * tailBonus * fightBack(big.tier()-small.tier())
					if small.dash > 0 && !small.bit {
						small.bit = true
						dmg *= tailBoostBonus
					}
					small.biteCd = preyBiteCd
					a.hurt(small, big, dmg, 260) // and knocks it on, away from its biter
					big.tailBit = abilityShow
				}
				if big.dead == nil && small.dead == nil {
					push(big, small, d, rb+rs)
				}
			case big.tier() > small.tier():
				// a boost into a bigger creature bites it, before it can bite back
				if small.dash > 0 && !small.bit && big.guard == 0 {
					small.bit = true
					small.flee = adrenaline
					a.hurt(small, big, biteDamage(small)*fightBack(big.tier()-small.tier()), 420)
				}
				if big.dead == nil && small.guard == 0 && big.biteCd == 0 && !big.stopped() && !behind(small, big) {
					a.preyBite(big, small)
				}
				if big.dead == nil && small.dead == nil {
					push(big, small, d, rb+rs)
				}
			default:
				// one of its own tier at its tail bites its weak spot too, without a boost, out of reach of its teeth
				a.sameTierTail(p, q)
				if p.dead == nil && q.dead == nil {
					a.sameTierTail(q, p)
				}
				if p.dead != nil || q.dead != nil {
					continue
				}
				if p.dash > 0 && !p.bit && q.guard == 0 {
					p.bit = true
					a.hurt(p, q, biteDamage(p)*sameTierBite, 320)
				}
				if q.dead == nil && q.dash > 0 && !q.bit && p.guard == 0 {
					q.bit = true
					a.hurt(q, p, biteDamage(q)*sameTierBite, 320)
				}
				if p.dead == nil && q.dead == nil {
					push(p, q, d, rb+rs)
				}
			}
		}
	}
}

// sameTierTail lets biter bite the weak spot of bitten, one of its own tier, if it is at bitten's tail (and bitten
// not at its): every preyBiteCd, harder with a boost.
func (a *arena) sameTierTail(biter, bitten *creature) {
	if bitten.guard > 0 || biter.stopped() || !atTail(bitten, biter) || atTail(biter, bitten) || biter.biteCd > 0 && !(biter.dash > 0 && !biter.bit) {
		return
	}
	dmg := biteDamage(biter) * tailBonus
	if biter.dash > 0 && !biter.bit {
		biter.bit = true
		dmg *= tailBoostBonus
	}
	biter.biteCd = preyBiteCd
	a.hurt(biter, bitten, dmg, 260)
	bitten.tailBit = abilityShow
}

// push moves two overlapping creatures apart, the smaller further.
func push(p, q *creature, d, reach float64) {
	nx, ny := 1.0, 0.0
	if d > 0.001 {
		nx, ny = (q.x-p.x)/d, (q.y-p.y)/d
	}
	overlap := reach - d
	rp, rq := p.r(), q.r()
	wp := rq * rq / (rp*rp + rq*rq)
	p.x, p.y = p.x-nx*overlap*wp, p.y-ny*overlap*wp
	q.x, q.y = q.x+nx*overlap*(1-wp), q.y+ny*overlap*(1-wp)
}

// wound marks c hurt now: its health grows back only healDelay later (sooner with regen levels).
func (c *creature) wound(now float64) {
	c.hurtAt = now
	c.healAt = max(c.healAt, now+healDelay-regenSooner*float64(c.regenLv))
}

// hurt takes dmg, worth what `by`'s might makes it, from the victim, never more than maxHitShare of its health, and
// knocks it away from `by` (toward it, for a negative knock); a hurt that empties its hp eats it.
func (a *arena) hurt(by, victim *creature, dmg, knock float64) {
	dmg = min(dmg*a.might(by), maxHitShare*victim.maxHP())
	if by != victim {
		by.dealt += min(dmg, max(0, victim.hp)) / victim.maxHP() * preyWorth(by.tier()-victim.tier())
	}
	victim.hp -= dmg
	victim.wound(a.clock)
	if d := math.Hypot(victim.x-by.x, victim.y-by.y); d > 0.001 {
		victim.vx += (victim.x - by.x) / d * knock
		victim.vy += (victim.y - by.y) / d * knock
	}
	if victim.hp <= 0 && victim.dead == nil {
		a.eat(by, victim)
	}
}

// eat ends prey, and feeds eater: less, the much smaller the prey (preyWorth), and more for a mythical creature that
// eats another in the Titan's Rift.
func (a *arena) eat(eater, prey *creature) {
	prey.dead = &death{By: eater.name, Cause: "eaten", BySp: eater.sp, Sp: prey.sp, XP: prey.xp, Kills: prey.kills, Secs: a.clock - prey.born}
	worth := preyWorth(eater.tier() - prey.tier())
	if eater.tier() >= mythicTier && prey.tier() >= mythicTier && a.biomeAt(eater.x, eater.y) == rift {
		worth *= riftBonus
	}
	a.gain(eater, (10+prey.xp*0.4)*worth)
	eater.hunger = min(maxHunger, eater.hunger+(25+5*float64(prey.tier()))*min(1, worth))
	eater.hp = min(eater.maxHP(), eater.hp+0.15*eater.maxHP())
	eater.kills++
	eater.killWorth += worth
	a.eaten = append(a.eaten, eaten{id: prey.id, by: eater.id})
}

// dropMeat leaves a dead creature's meat where it fell.
func (a *arena) dropMeat(c *creature) {
	for range 2 + c.tier()/2 {
		a.food = append(a.food, &foodItem{id: a.id(), kind: meat, x: c.x + (a.rng.Float64()-0.5)*40, y: c.y + (a.rng.Float64()-0.5)*40})
	}
}

// metabolise burns hunger, heals or starves, wears down whoever is too long away from home, and offers an evolution to
// whoever has gained enough, below the top of the chain. Old bots die.
func (a *arena) metabolise(dt float64) {
	for _, c := range a.creatures {
		if c.dead != nil {
			continue
		}
		top := c.maxHP()
		burned := a.lavaBurns(c, dt)
		if a.atHome(c) {
			c.away, c.grace = 0, awayGrace
		} else {
			c.away += dt
		}
		homesick := c.away > c.grace
		if homesick {
			c.hp -= awayDrain * top * dt
		}
		c.hunger -= (0.4 + 0.15*float64(c.tier())) * dt
		switch {
		case c.hunger <= 0:
			c.hunger = 0
			c.hp -= 0.06 * top * dt
		case c.hunger > 30 && a.clock >= c.healAt && !c.hurting() && c.away == 0:
			c.hp = min(top, c.hp+regenRate*(1+regenBonus*float64(c.regenLv))*top*dt)
		}
		if c.hp <= 0 || c.bot != nil && a.clock-c.born > c.bot.lifespan {
			cause := "starved"
			if c.hp > 0 {
				cause = "age" // a bot at the end of its lifespan
			} else if burned {
				cause = "lava"
			} else if homesick && c.hunger > 0 {
				cause = "away"
			}
			c.dead = &death{Cause: cause, Sp: c.sp, XP: c.xp, Kills: c.kills, Secs: a.clock - c.born}
			a.dropMeat(c)
			continue
		}
		if t := c.tier(); t < topTier && !c.offer && c.progress >= tierNeed[t] {
			c.offer = true
		}
	}
}

// restockBots brings in bots, a couple a second, until the arena is full again.
func (a *arena) restockBots(dt float64) {
	players, bots := 0, 0
	for _, c := range a.creatures {
		if c.bot == nil {
			players++
		} else {
			bots++
		}
	}
	if bots >= a.botsWanted(players) {
		a.botTimer = 0
		return
	}
	if a.botTimer += dt; a.botTimer >= 0.5 {
		a.botTimer = 0
		a.spawnBot()
	}
}

// spawnBot adds a bot to a biome, drawn by its share of the world: one of the species at home there, most of them
// small, and none above botTopTier.
func (a *arena) spawnBot() {
	roll := a.rng.Float64()
	biome := meadow
	for _, b := range biomeOrder {
		if share := biomeShare[b]; roll < share {
			biome = b
			break
		} else {
			roll -= share
		}
	}
	r := a.rng.Float64()
	want := int(r * r * r * float64(botTopTier+1))
	var pool []int
	// the species of this biome at the tier drawn, or the nearest tier that has one
	for d := 0; len(pool) == 0 && d <= botTopTier; d++ {
		for _, t := range []int{want - d, want + d} {
			for i, s := range speciesList {
				if s.Tier == t && t <= botTopTier && s.Home == biome && (s.Habitat == sea) == (biome == oceanBiome) {
					pool = append(pool, i)
				}
			}
		}
	}
	sp := starter
	if len(pool) > 0 {
		sp = pool[a.rng.IntN(len(pool))]
	} else {
		biome = meadow
	}
	a.addBot(sp, biome)
}

// addBot brings in a bot of species sp somewhere in a biome, part of the way through its tier.
func (a *arena) addBot(sp int, biome string) *creature {
	t := speciesList[sp].Tier
	b := &brain{heading: a.rng.Float64() * 2 * math.Pi, wary: 0.6 + a.rng.Float64()*0.5, bold: 0.2 + a.rng.Float64()*0.5, lifespan: 90 + a.rng.Float64()*180,
		role: a.rng.IntN(nRoles)}
	if a.learnedShare > 0 && botPolicy != nil {
		b.learned = a.rng.Float64() < a.learnedShare
	}
	c := a.add(a.botName(), sp, cumulativeXP(t)+a.rng.Float64()*tierNeed[t]*0.5, b, biome)
	c.progress = c.xp - cumulativeXP(t)
	return c
}

// crowdReach is how far round a player its crowd stands: on its screen.
const crowdReach = 500.0

// crowdNear brings in bots of any species up to botTopTier round c, each where it can get about, until a.crowd stand
// within crowdReach: a crowd on the player's screen for the perf run (CROWD, e2e/perf.cjs).
func (a *arena) crowdNear(c *creature) {
	near := 0
	for _, o := range a.creatures {
		if o.bot != nil && math.Hypot(o.x-c.x, o.y-c.y) < crowdReach {
			near++
		}
	}
	for tries := 0; near < a.crowd && tries < 20*a.crowd; tries++ {
		sp := a.rng.IntN(len(speciesList))
		s := &speciesList[sp]
		ang, d := a.rng.Float64()*2*math.Pi, crowdReach*(0.25+0.7*a.rng.Float64())
		x, y := c.x+math.Cos(ang)*d, c.y+math.Sin(ang)*d
		if s.Tier > botTopTier || x < 0 || y < 0 || x > worldW || y > worldH || !a.fits(s.Habitat, x, y) {
			continue
		}
		b := a.addBot(sp, s.Home)
		b.x, b.y = x, y
		near++
	}
}

// botName picks a name no living creature has, if a few tries find one.
func (a *arena) botName() string {
	name := botNames[a.rng.IntN(len(botNames))]
	for range 8 {
		if !slices.ContainsFunc(a.creatures, func(c *creature) bool { return c.name == name }) {
			break
		}
		name = botNames[a.rng.IntN(len(botNames))]
	}
	return name
}

func leader(cs []*creature) *creature {
	var top *creature
	for _, c := range cs {
		if c.dead == nil && (top == nil || c.xp > top.xp) {
			top = c
		}
	}
	return top
}
