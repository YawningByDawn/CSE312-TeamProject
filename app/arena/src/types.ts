// The arena's messages, as the hub (app/websocket/arena.go) sends them.

export type Biome = 'meadow' | 'swamp' | 'volcano' | 'tundra' | 'ocean' | 'rift';

/** The Titan's Rift's mood, after the server's apex (app/websocket/apex.go). */
export type Theme = 'calm' | 'inferno' | 'blizzard' | 'flood' | 'bog' | 'storm';

/** The server's apex, the mythical creature with the most xp, and the Rift's theme after it. */
export interface Apex {
  theme: Theme;
  id?: number; // none while there is no apex
  sp: number; // -1 for none
  name?: string;
}

/** The biome borders: the volcano's southern edge and the tundra's northern one as y at x = i * step, the swamp's
 * eastern edge as x at y = i * step. */
export interface Edges {
  volcano: number[];
  tundra: number[];
  swamp: number[];
  step: number;
}

/** What a skill does besides hurting (app/websocket/status.go). */
export type Effect = '' | 'burn' | 'poison' | 'bleed' | 'blind' | 'chill' | 'stone' | 'shock' | 'squeeze' | 'fear' | 'daze';

/** A status a creature can suffer, as a player's own numbers name it. */
export type Status = 'burn' | 'poison' | 'bleed' | 'blind' | 'chill' | 'freeze' | 'stun' | 'fear' | 'daze';

export interface Ability {
  name: string;
  kind: 'charge' | 'stomp' | 'spit' | 'pull';
  style: string; // dust, quake, roar, wind, fire, venom, ink, water, gaze, frost or storm
  cooldown: number;
  effect: Effect; // what it does besides hurting
}

export interface Species {
  name: string;
  tier: number;
  hp: number; // health, full
  atk: number; // what a bite takes, before levels
  r: number;
  speed: number;
  view: number; // the height of the world a player of it sees
  habitat: 'land' | 'sea' | 'amph' | 'air';
  home: Biome; // where it lives
  fireproof: boolean; // walks through lava
  hides: boolean;
  next: number[]; // what it can evolve into
  ability: Ability;
}

export interface FoodKind {
  name: string;
  r: number;
  xp: number;
  hunger: number;
  sea: boolean;
  full: boolean; // feeds big creatures as much as small ones
  mythic: boolean; // only the mythical tiers can eat it
}

/** A place that grows food: a ginkgo tree, termite mound, nest, bones, sea vent, or a pond's lilies. */
export interface Source {
  kind: 'tree' | 'mound' | 'nest' | 'bones' | 'vent' | 'lilies' | 'hole' | 'crystal';
  x: number;
  y: number;
  r: number;
}

export interface Circle {
  x: number;
  y: number;
  r: number;
}

export interface World {
  type: 'world';
  w: number;
  h: number;
  tick: number; // state messages a second
  boost: number; // seconds between boosts
  coast: number[]; // the sea starts coast[i] px from the west, at y = i * coastStep
  coastStep: number;
  needs: number[]; // xp to gain at each tier below the top before evolving
  maxLevel: number;
  species: Species[];
  foods: FoodKind[];
  ponds: Circle[];
  bushes: Circle[];
  kelp: Circle[];
  islands: Circle[];
  tar: Circle[];
  rocks: Circle[]; // crags on land: only climbers (up to climbTier) and fliers get on
  reefs: Circle[]; // and at sea
  sources: Source[];
  climbTier: number;
  awayGrace: number; // seconds out of its home biome before a creature starts to waste away
  rift: Circle; // the Titan's Rift: home to every mythical creature, and where ambrosia grows
  mythicTier: number; // the first mythical tier
  diveCooldown: number; // seconds after coming up before a creature can dive again
  lake: Circle; // in the middle of the Rift
  bonus: Record<'bite' | 'ability' | 'health' | 'regen' | 'speed', number>; // what a level of each stat adds, as a share
  river: { pts: [number, number][]; half: number }; // from the lake east to the sea: its middle, and half its width
  lava: Circle[];
  ice: Circle[];
  edges: Edges;
}

export interface MeAlive {
  alive: true;
  id: number;
  sp: number;
  xp: number;
  progress: number; // xp toward the next evolution
  hp: number;
  maxHp: number;
  hunger: number;
  cooldown: number; // seconds until the boost is ready
  abilityCd: number;
  kills: number;
  offer: number[] | null; // what it may evolve into now
  status: Partial<Record<Status, number>> | null; // what it suffers, and the seconds left of each
  away: number; // seconds out of its home biome
  grace: number; // seconds it may be away before it wastes away, this time
  oxygen: number; // its breath for diving, out of 100
  diving: boolean;
  canDive: boolean; // it could dive now
  diveCd: number; // seconds before it can dive again
  points: number;
  bite: number; // levels
  ability: number;
  health: number; // max health
  regen: number;
  speed: number;
}

export interface MeDead {
  alive: false;
  by: string; // '' when they starved or burned
  cause: 'eaten' | 'starved' | 'lava' | 'burn' | 'poison' | 'bleed' | 'away';
  bySp: number;
  sp: number;
  xp: number;
  kills: number;
  secs: number;
}

export interface BoardRow {
  name: string;
  xp: number;
  sp: number;
  bot?: boolean;
}

/**
 * id, x, y, angle, species, hp %, flags, name, skill level as a creature comes into view or changes species; else id, x,
 * y, angle, hp %, flags, skill level, its species and name those of the last state
 */
export type CreatureRow = [number, number, number, number, number, number, number, string, number] | [number, number, number, number, number, number, number];
/** id, x, y, kind: food as it comes into view, sent once */
export type FoodRow = [number, number, number, number];
/** 0 food or 1 creature, its id, the id of who ate it */
export type EatRow = [number, number, number];
/** id, x, y, the species that spat it, its skill level */
export type ShotRow = [number, number, number, number, number];

export interface StateMessage {
  type: 'state';
  t: number;
  x: number;
  y: number;
  me: MeAlive | MeDead | null;
  c: CreatureRow[];
  f: FoodRow[];
  g?: number[]; // the ids of the food that left the view (eaten or out of it), when any did
  p: ShotRow[];
  e: EatRow[];
  lb: BoardRow[];
  apex: Apex;
}

export const HIDDEN = 1;
export const BOOSTING = 2;
export const BOT = 4;
export const GUARDED = 8;
export const WET = 16;
export const USING = 32; // its ability
export const CHARGING = 64;
export const HURT = 128; // just now
export const TAIL_BIT = 256; // its tail, just now
export const BURNING = 512; // in lava, or set alight
export const DAZED = 1024;
export const SLIDING = 2048; // on ice
export const POISONED = 1 << 12;
export const BLEEDING = 1 << 13;
export const BLINDED = 1 << 14;
export const CHILLED = 1 << 15;
export const FROZEN = 1 << 16;
export const STUNNED = 1 << 17; // turned to stone, shocked or squeezed: the next two say which
export const STONE = 1 << 18;
export const SHOCKED = 1 << 19;
export const FEARED = 1 << 20;
export const AWAY = 1 << 21; // out of its home biome
export const DIVING = 1 << 22; // under the water

export interface Creature {
  id: number;
  x: number;
  y: number;
  a: number;
  sp: number;
  hp: number;
  flags: number;
  name: string;
  lv: number; // skill level
}

export interface Food {
  id: number;
  x: number;
  y: number;
  kind: number;
  t: number; // the server time of the state it came into view with
}

export interface Shot {
  id: number;
  x: number;
  y: number;
  sp: number;
  lv: number;
}

/** One state message, kept to interpolate between. */
export interface Snap {
  t: number;
  x: number;
  y: number;
  me: MeAlive | MeDead | null;
  creatures: Map<number, Creature>;
  gone: Food[]; // the food that left the view with this state; what is in it is the socket's `food`
  shots: Map<number, Shot>;
  eaten: EatRow[];
  board: BoardRow[];
  apex: Apex;
  played: boolean; // its events have been shown
}
