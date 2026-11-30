import { bakeData, type Cell, cell, cellOrNull, put, sheet } from './art';
import { biomeOf, coastRows, grass, inView, layoutOf, place, placeGround, type Rect, RIFT_RIM, riftMood, seeded, SIDES, SOURCE_R, TAU, touches, turned } from './ground';
import type { Circle, FoodKind, World } from './types';

export { type Rect, setRiftTheme } from './ground';

// The world as a frame places it: the ground (ground.ts) and what moves over it (the surf, the river's current, ripples,
// the Rift's ring and runes, lava's glow, crust and bubbles, tar's bubbles, a ginkgo's sway, a crystal's glow), then
// ferns and kelp over the creatures, and food. Every picture is baked (art/); the frame places cells and picks frames by
// phase. All in world units, on a context the view has moved.

type Ctx = CanvasRenderingContext2D;

const frames = (prefix: string, n: number): Cell[] => Array.from({ length: n }, (_, j) => cell(`${prefix}:${j}`));
/** The frame of a list for a phase in [0, 1). */
const at = (list: readonly Cell[], phase: number): Cell => list[Math.min(list.length - 1, Math.floor(phase * list.length))]!;
const fract = (x: number): number => x - Math.floor(x);
const world = (c: Ctx, v: Rect): void => c.setTransform(v.k, 0, 0, v.k, -v.x0 * v.k, -v.y0 * v.k);

/** Dashes along the current space's x from 0 to len, from `u` along a baked dash strip. */
function dash(c: Ctx, k: Cell, u: number, len: number): void {
  const px = k.sw / k.w;
  c.drawImage(sheet, k.sx + (u - k.x) * px, k.sy, len * px, k.sh, 0, k.y, len, k.h);
}

// ---- the ground

const RUNES = Object.fromEntries(Object.keys(RIFT_RIM).map((theme) => [theme, cell(`rune:${theme}`)]));
const RIM_DASH = Object.fromEntries(Object.keys(RIFT_RIM).map((theme) => [theme, cell(`rim:${theme}`)]));
const PULSE = cell('rift:pulse');
const CURRENT = cell('current');
const LAKE_RIPPLE = cell('ripple:lake');
const POND_RIPPLE = cell('ripple:pond');

/** The ground in view (ground.ts), then the surf, the Rift's ring and runes, the river's current and the lake's ripples. */
export function drawGround(c: Ctx, w: World | null, v: Rect, t: number): void {
  if (!w) {
    grass(c, v);
    return;
  }
  placeGround(c, w, v, t);
  const [first, last] = coastRows(w, v);
  let west = Infinity;
  for (let i = first; i <= last; i++) west = Math.min(west, w.coast[i]!);
  if (west - 160 < v.x1) { // surf: lines that roll in to the shore, each a band 5 wide along each step of the coast
    const cs = w.coastStep;
    c.fillStyle = '#ffffff';
    for (let k = 0; k < 3; k++) {
      const phase = (t * 0.22 + k / 3) % 1;
      const out = 18 + (1 - phase) * 70;
      c.globalAlpha = 0.55 * (1 - phase);
      for (let i = first; i < last; i++) {
        const y = i * cs;
        const a = w.coast[i]! + out + Math.sin(y / 80 + t) * 6;
        const b = w.coast[i + 1]! + out + Math.sin((y + cs) / 80 + t) * 6;
        if (Math.max(a, b) + 3 < v.x0 || Math.min(a, b) - 3 > v.x1) continue;
        const s = (b - a) / cs;
        c.setTransform(v.k, 0, v.k * s, v.k, -v.x0 * v.k - v.k * s * y, -v.y0 * v.k);
        c.fillRect(a - 2.5, y, 5, cs);
      }
    }
    c.globalAlpha = 1;
  }
  drawRift(c, w, v, t);
  drawRiver(c, w, v, t);
  world(c, v);
}

/** What moves on the Rift: the inferno's glow brightening, the ring glowing round its rim (but over the river) and the
 * runes on its standing stones. */
function drawRift(c: Ctx, w: World, v: Rect, t: number): void {
  const r = w.rift;
  if (!touches(r, v, 60)) return;
  const theme = riftMood.to;
  world(c, v);
  if (theme === 'inferno') {
    c.globalAlpha = (Math.sin(t * 1.6) + 1) / 2;
    put(c, PULSE, r.x, r.y, r.r);
    c.globalAlpha = 1;
  }
  // the rim reaches the view only if a corner of it is out of the Rift
  const far = Math.max(Math.hypot(v.x0 - r.x, v.y0 - r.y), Math.hypot(v.x1 - r.x, v.y0 - r.y), Math.hypot(v.x0 - r.x, v.y1 - r.y), Math.hypot(v.x1 - r.x, v.y1 - r.y));
  if (far < r.r - 50) return;
  const L = layoutOf(w);
  const rim = L.rim;
  const side = Math.hypot(rim[2]! - rim[0]!, rim[3]! - rim[1]!);
  const gap = Number.isNaN(L.gap) ? -1 : (w.river.half + 30) / r.r + Math.PI / (SIDES * 2);
  const ring = RIM_DASH[theme]!;
  c.globalAlpha = 0.55 + Math.sin(t * 2) * 0.15;
  for (let j = 0; j < SIDES * 2; j++) { // the ring's dashes along each side, running round
    const x0 = rim[j * 2]!;
    const y0 = rim[j * 2 + 1]!;
    const x1 = rim[j * 2 + 2]!;
    const y1 = rim[j * 2 + 3]!;
    if (Math.max(x0, x1) + 4 < v.x0 || Math.min(x0, x1) - 4 > v.x1 || Math.max(y0, y1) + 4 < v.y0 || Math.min(y0, y1) - 4 > v.y1) continue;
    const mid = -Math.PI / 2 + ((j + 0.5) * Math.PI) / SIDES - L.gap;
    if (Math.abs(Math.atan2(Math.sin(mid), Math.cos(mid))) < gap) continue;
    turned(c, v, x0, y0, Math.atan2(y1 - y0, x1 - x0), 1, 1);
    dash(c, ring, fract((j * side - t * 12) / 64) * 64, side);
  }
  world(c, v);
  const rune = RUNES[theme]!;
  const st = L.stones;
  for (let i = 0; i < st.length; i += 4) {
    const x = st[i]!;
    const y = st[i + 1]!;
    if (x < v.x0 - 10 || x > v.x1 + 10 || y < v.y0 - 10 || y > v.y1 + 10) continue;
    c.globalAlpha = 0.5 + Math.sin(t * 3 + st[i + 3]!) * 0.35;
    put(c, rune, x, y);
  }
  c.globalAlpha = 1;
}

/** The river's current, running to the sea over its water (not the lake's), and ripples on the lake. */
function drawRiver(c: Ctx, w: World, v: Rect, t: number): void {
  const L = layoutOf(w);
  const b = L.riverBox;
  if (b.x1 < v.x0 || b.x0 > v.x1 || b.y1 < v.y0 || b.y0 > v.y1) return;
  const cur = L.current;
  for (let i = 0; i < cur.length; i += 5) {
    const x = cur[i]!;
    const y = cur[i + 1]!;
    const a = cur[i + 2]!;
    const len = cur[i + 3]!;
    const ex = x + Math.cos(a) * len;
    const ey = y + Math.sin(a) * len;
    if (Math.max(x, ex) + 4 < v.x0 || Math.min(x, ex) - 4 > v.x1 || Math.max(y, ey) + 4 < v.y0 || Math.min(y, ey) - 4 > v.y1) continue;
    turned(c, v, x, y, a, 1, 1);
    dash(c, CURRENT, fract((cur[i + 4]! - t * 70) / 160) * 160, len);
  }
  world(c, v);
  const lake = w.lake;
  if (!touches(lake, v, 60)) return;
  for (let k = 0; k < 3; k++) {
    const p = (t * 0.25 + k / 3) % 1;
    c.globalAlpha = 0.3 * (1 - p);
    put(c, LAKE_RIPPLE, lake.x, lake.y, lake.r * (0.25 + p * 0.7));
  }
  c.globalAlpha = 1;
}

/** Ripples on the ponds. */
export function drawPonds(c: Ctx, w: World, v: Rect, t: number): void {
  const ponds = inView(w.ponds, v, 30);
  if (ponds.length === 0) return;
  for (const i of ponds) {
    const p = w.ponds[i]!;
    for (let k = 0; k < 2; k++) {
      const phase = (t * 0.25 + k * 0.5 + i * 0.13) % 1;
      c.globalAlpha = 0.35 * (1 - phase);
      put(c, POND_RIPPLE, p.x + p.r * 0.2, p.y - p.r * 0.15, p.r * (0.15 + phase * 0.4));
    }
  }
  c.globalAlpha = 1;
}

// ---- what moves on the terrain

const LAVA_HOT = cell('lava:hot');
const LAVA_CRUST = cell('lava:crust');
const LAVA_BUBBLES = frames('ripple:lava', bakeData.source.ripple);
const TAR_BUBBLES = frames('ripple:tar', bakeData.source.ripple);
const HOLE_RIPPLES = frames('ripple:hole', bakeData.source.ripple);
const TREES = frames('source:tree', bakeData.source.tree);
const CRYSTAL = cell('source:crystal');
const CRYSTAL_GLOW = cell('source:crystal-glow');
const GLINT = cell('source:bones-glint');
const PUFF = cell('dot:rgb(230,240,255)');

/** A feature's random layout: angle and distance pairs, found once. */
const layouts = new WeakMap<Circle, Float64Array>();
function layout(o: Circle, seed: number, skip: number, pairs: readonly (readonly [number, number])[]): Float64Array {
  let l = layouts.get(o);
  if (l) return l;
  const rnd = seeded(seed);
  for (let k = 0; k < skip; k++) rnd();
  const out = new Float64Array(pairs.length * 2);
  pairs.forEach(([d0, dd], k) => {
    out[k * 2] = rnd() * TAU;
    out[k * 2 + 1] = o.r * (d0 + rnd() * dd);
  });
  layouts.set(o, out);
  return out;
}
const CRUST = [0.25, 0.45] as const;
const BUBBLE = [0, 0.6] as const;
const LAVA = [CRUST, CRUST, CRUST, CRUST, CRUST, BUBBLE, BUBBLE, BUBBLE, BUBBLE];
const TAR_BUBBLE = [0, 0.7] as const;
const TAR = [TAR_BUBBLE, TAR_BUBBLE, TAR_BUBBLE, TAR_BUBBLE];

/** Lava's middle brightening and dimming, its drifting crust and bubbles; tar's bubbles; and the places food grows: a
 * ginkgo's crown swaying, a crystal in its glow, the shine on bones, a hole's ripple, a vent's smoke. */
export function drawTerrain(c: Ctx, w: World, v: Rect, t: number): void {
  for (const i of inView(w.lava, v, 40)) {
    const p = w.lava[i]!;
    const l = layout(p, 1500 + i, 23, LAVA);
    c.globalAlpha = (Math.sin(t * 1.5 + i) + 1) / 2;
    put(c, LAVA_HOT, p.x, p.y, p.r * 0.85);
    c.globalAlpha = 1;
    for (let k = 0; k < 5; k++) { // drifting crust
      const a = l[k * 2]! + t * 0.05 * (k % 2 ? 1 : -1);
      turned(c, v, p.x + Math.cos(a) * l[k * 2 + 1]!, p.y + Math.sin(a) * l[k * 2 + 1]!, a, p.r, p.r);
      place(c, LAVA_CRUST);
    }
    world(c, v);
    for (let b = 0; b < 4; b++) { // bubbles that swell and pop
      const a = l[10 + b * 2]!;
      put(c, at(LAVA_BUBBLES, (t * 0.7 + b * 0.25 + i * 0.13) % 1), p.x + Math.cos(a) * l[11 + b * 2]!, p.y + Math.sin(a) * l[11 + b * 2]!);
    }
  }
  for (const i of inView(w.tar, v, 20)) {
    const p = w.tar[i]!;
    const l = layout(p, 300 + i, 25, TAR);
    for (let b = 0; b < 4; b++) {
      const a = l[b * 2]!;
      put(c, at(TAR_BUBBLES, (t * 0.5 + b * 0.27 + i * 0.1) % 1), p.x + Math.cos(a) * l[b * 2 + 1]!, p.y + Math.sin(a) * l[b * 2 + 1]!);
    }
  }
  for (const i of inView(w.sources, v, 0, 2)) { // a source shows out to twice its radius
    const s = w.sources[i]!;
    const k = s.r / (SOURCE_R[s.kind] ?? s.r);
    switch (s.kind) {
      case 'tree':
        put(c, at(TREES, fract((t * 0.8) / TAU)), s.x, s.y, k);
        break;
      case 'crystal':
        c.globalAlpha = 0.45 + Math.sin(t * 2 + s.x) * 0.12;
        put(c, CRYSTAL_GLOW, s.x, s.y, s.r);
        c.globalAlpha = 1;
        put(c, CRYSTAL, s.x, s.y, k);
        break;
      case 'bones': // a slow shine, so it catches the eye as food does
        c.globalAlpha = 0.15 + ((Math.sin(t * 2 + s.x) + 1) / 2) * 0.35;
        put(c, GLINT, s.x, s.y, k);
        c.globalAlpha = 1;
        break;
      case 'hole':
        put(c, at(HOLE_RIPPLES, fract(t * 0.5 + s.x)), s.x, s.y, k);
        break;
      case 'vent':
        for (let b = 0; b < 3; b++) {
          const phase = (t * 0.6 + b / 3) % 1;
          c.globalAlpha = 0.35 * (1 - phase);
          put(c, PUFF, s.x + Math.sin(t + b) * 6, s.y - phase * s.r * 2.2, s.r * (0.25 + phase * 0.5));
        }
        c.globalAlpha = 1;
        break;
    }
  }
}

// ---- ferns and kelp, over the creatures, so whatever hides in them is out of sight

const BUSH = bakeData.bush;
const BUSHES: Record<string, Cell[]> = Object.fromEntries(['meadow', 'swamp', 'tundra', 'volcano'].map((b) => [b, frames(`bush:${b}`, BUSH.variants)]));
const EMBER_HOT = cell('ember:hot');
const EMBER_COLD = cell('ember:cold');

/** Each bush as the biome it grows in has it: a snowdrift, a charred shrub with its embers glowing, or a fern (dark in
 * the swamp), one of a few baked, at its size. */
export function drawCover(c: Ctx, w: World, v: Rect, t: number): void {
  for (const i of inView(w.bushes, v, 20)) {
    const b = w.bushes[i]!;
    const biome = biomeOf(w, b);
    const n = i % BUSH.variants;
    put(c, (BUSHES[biome] ?? BUSHES.meadow!)[n]!, b.x, b.y, b.r / BUSH.r);
    if (biome !== 'volcano') continue;
    const e = BUSH.embers[n]!;
    for (let k = 0; k < 6; k++) put(c, Math.sin(t * 3 + k + b.x) > 0 ? EMBER_HOT : EMBER_COLD, b.x + e[k * 2]! * b.r, b.y + e[k * 2 + 1]! * b.r);
  }
}

const KELP = bakeData.kelp;
const FRONDS = 18; // a clump's
const FROND_CELLS = [frames('frond:0', KELP.bends), frames('frond:1', KELP.bends)];
const KELP_DISC = cell('kelp:disc');
const PODS = frames('kelp:pods', KELP.pods);

/** A kelp clump's fronds, angle and length each, found once. */
const kelpLayouts = new WeakMap<Circle, Float64Array>();
function kelpLayout(k: Circle, i: number): Float64Array {
  let l = kelpLayouts.get(k);
  if (l) return l;
  l = new Float64Array(FRONDS * 2);
  const rnd = seeded(900 + i);
  for (let f = 0; f < FRONDS; f++) {
    l[f * 2] = (f / FRONDS) * TAU + rnd() * 0.5;
    l[f * 2 + 1] = k.r * (0.8 + rnd() * 0.35);
  }
  kelpLayouts.set(k, l);
  return l;
}

/** Kelp clumps: a disc, 18 fronds each placed turned to its tip and picked by its sway, and seed pods over them. */
export function drawKelp(c: Ctx, w: World, v: Rect, t: number): void {
  const kelp = inView(w.kelp, v, 30);
  if (kelp.length === 0) return;
  const m = v.k; // the world's transform: a scale and a shift, no turn
  const e = -v.x0 * m;
  const f = -v.y0 * m;
  for (const i of kelp) {
    const k = w.kelp[i]!;
    const l = kelpLayout(k, i);
    put(c, KELP_DISC, k.x, k.y, k.r / KELP.disc);
    // each frond is a quadratic from the middle, its control 0.6 of the way out at a + sway, its tip at a - sway: turned
    // to its tip, it is the baked frond bent by twice the sway, mirrored when the sway is negative
    for (let fr = 0; fr < FRONDS; fr++) {
      const a = l[fr * 2]!;
      const L = l[fr * 2 + 1]!;
      const sway = Math.sin(t * 1.6 + fr + i) * 0.25;
      const cl = FROND_CELLS[fr % 2]![Math.round((Math.abs(sway) / 0.25) * (KELP.bends - 1))]!;
      const ux = Math.cos(a - sway) * L;
      const uy = Math.sin(a - sway) * L;
      const across = ((k.r * 0.18) / (KELP.frondW * L)) * (sway < 0 ? -1 : 1); // the frond's width, and its mirror
      c.setTransform(m * ux, m * uy, -m * uy * across, m * ux * across, m * k.x + e, m * k.y + f);
      place(c, cl);
    }
    c.setTransform(m, 0, 0, m, e, f);
    put(c, PODS[i % KELP.pods]!, k.x, k.y, k.r / KELP.r);
  }
}

// ---- food

const FOOD = bakeData.food;
const foodTurns = new Map<string, Cell[]>(); // each food's picture at each of its turns
/** A food's turns; a kind the bake has no picture for is meat, as its painter had it. */
function turnsOf(name: string): Cell[] {
  let turns = foodTurns.get(name);
  if (!turns) {
    turns = cellOrNull(`food:${name}:0`) ? frames(`food:${name}`, name === 'starfruit' ? FOOD.starTurns : FOOD.turns) : turnsOf('meat');
    foodTurns.set(name, turns);
  }
  return turns;
}
const GLOW = cell('food:ambrosia-glow');
const TERMITES = frames('food:termite', FOOD.termiteTurns);

/** A food of `kind`, `size` times its radius, at x, y: its picture at its turn, pulsing; a starfruit turning; a little
 * swarm of termites. */
export function drawFood(c: Ctx, kind: FoodKind, x: number, y: number, size: number, t: number, id: number): void {
  const name = kind.name;
  const s = kind.r * size * (1 + Math.sin(t * 3 + id) * 0.06);
  const turn = (id % 12) * 0.5;
  if (name === 'termites') {
    const cos = Math.cos(turn);
    const sin = Math.sin(turn);
    for (let n = 0; n < 6; n++) {
      const a = t * 3 + n * 1.05;
      const px = Math.cos(a) * 0.6;
      const py = Math.sin(a * 1.3) * 0.6;
      put(c, at(TERMITES, fract((a + turn) / TAU)), x + (px * cos - py * sin) * s, y + (px * sin + py * cos) * s, s);
    }
    return;
  }
  if (name === 'ambrosia') { // its glow breathes
    const alpha = c.globalAlpha;
    c.globalAlpha = alpha * (0.5 + Math.sin(t * 4 + id) * 0.15);
    put(c, GLOW, x, y, s);
    c.globalAlpha = alpha;
  }
  const turns = turnsOf(name);
  put(c, name === 'starfruit' ? at(turns, fract((turn + t * 0.8) / (TAU / 5))) : turns[id % 12]!, x, y, s);
}
