import { bakeData, type Cell, cell, cellOrNull, pattern, put, tile } from './art';
import { biomeAt, coastX, riverDist } from './geo';
import type { Biome, Circle, FoodKind, Theme, World } from './types';

// The ground under everything. The server lays its map out at random, so the ground is the baked tiles and cells (art/)
// placed where this map has them, and nothing is painted: the land is the grass tile; a biome over it is its tile in one
// band a step of its border, sheared to the border's slope with the tile kept square to the world; the Rift is its
// theme's tile likewise inside its rim; the sea and the beach are a band a step of the coast; the river is its baked
// cross-section along each stretch; ponds, tar, lava, ice, crags, reefs, islands and the lake are cells, a few of each,
// scaled to each. Each piece in view is one fill or one image. Over it what moves is a cell picked by phase: the surf,
// the river's current, ripples, the Rift's ring and runes, lava's glow, crust and bubbles, tar's bubbles, a ginkgo's
// sway, a crystal's glow; then ferns and kelp over the creatures, and food. All in world units, on a context the view
// has moved.

type Ctx = CanvasRenderingContext2D;
const TAU = Math.PI * 2;
const MAP = bakeData.map;
const TILE = 384; // a ground tile's side, world units

/** A small seeded random, so each feature looks the same every frame and for everyone. */
function seeded(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  k: number; // device pixels per world unit
}

const touches = (o: Circle, v: Rect, pad = 0): boolean => o.x + o.r + pad > v.x0 && o.x - o.r - pad < v.x1 && o.y + o.r + pad > v.y0 && o.y - o.r - pad < v.y1;

const CELL = 512;
interface Grid {
  cols: number;
  rows: number;
  cells: number[][]; // each item's index, in the cell of its middle
  reach: number; // the biggest item's radius
  out: number[];
}
const grids = new WeakMap<readonly Circle[], Grid>();
const ascending = (a: number, b: number): number => a - b;

/** The indices of a list's items whose radius times `grow`, plus `pad`, touches the rect, in list order (so overlaps
 * draw as they always have), from a grid built once per list. The array is the list's own, reused by its next call. */
function inView(list: readonly Circle[], v: Rect, pad: number, grow = 1): readonly number[] {
  let g = grids.get(list);
  if (!g) {
    let cols = 1;
    let rows = 1;
    let reach = 0;
    for (const o of list) {
      cols = Math.max(cols, Math.floor(o.x / CELL) + 1);
      rows = Math.max(rows, Math.floor(o.y / CELL) + 1);
      reach = Math.max(reach, o.r);
    }
    const cells: number[][] = Array.from({ length: cols * rows }, () => []);
    list.forEach((o, i) => cells[Math.max(0, Math.floor(o.y / CELL)) * cols + Math.max(0, Math.floor(o.x / CELL))]!.push(i));
    grids.set(list, (g = { cols, rows, cells, reach, out: [] }));
  }
  const m = g.reach * grow + pad;
  const cx0 = Math.max(0, Math.floor((v.x0 - m) / CELL));
  const cx1 = Math.min(g.cols - 1, Math.floor((v.x1 + m) / CELL));
  const cy0 = Math.max(0, Math.floor((v.y0 - m) / CELL));
  const cy1 = Math.min(g.rows - 1, Math.floor((v.y1 + m) / CELL));
  const out = g.out;
  out.length = 0;
  for (let cy = cy0; cy <= cy1; cy++) {
    for (let cx = cx0; cx <= cx1; cx++) {
      const cell = g.cells[cy * g.cols + cx]!;
      for (let j = 0; j < cell.length; j++) {
        const o = list[cell[j]!]!;
        const e = o.r * grow + pad;
        if (o.x + e > v.x0 && o.x - e < v.x1 && o.y + e > v.y0 && o.y - e < v.y1) out.push(cell[j]!);
      }
    }
  }
  return out.sort(ascending);
}

const biomes = new WeakMap<Circle, Biome>();
/** The biome a feature of the map is in, worked out once. */
function biomeOf(w: World, k: Circle): Biome {
  let b = biomes.get(k);
  if (!b) {
    b = biomeAt(w, k.x, k.y);
    biomes.set(k, b);
  }
  return b;
}

// ---- the Rift's theme

/** Each theme's rim: the trench's colour and the glowing ring's. */
const RIFT_RIM: Record<Theme, [string, string]> = {
  calm: ['rgba(30,22,40,0.55)', '240,200,90'],
  inferno: ['rgba(60,16,8,0.6)', '255,110,30'],
  blizzard: ['rgba(150,190,215,0.6)', '255,255,255'],
  flood: ['rgba(20,60,100,0.55)', '170,230,255'],
  bog: ['rgba(40,40,20,0.6)', '190,210,90'],
  storm: ['rgba(20,24,32,0.65)', '255,236,110'],
};
const RIFT_TILE = Object.fromEntries(Object.keys(RIFT_RIM).map((t) => [t, [`tile-rift-${t}`, `${t}+`, `${t}-`]])) as Record<Theme, [string, string, string]>;

/** The Rift's theme as drawn: the last one, the one it is turning into, and when it began to turn. */
const riftMood: { from: Theme; to: Theme; t0: number } = { from: 'calm', to: 'calm', t0: -10 };

/** Tells the scene the Rift's theme; a change fades in over a couple of seconds. */
export function setRiftTheme(theme: Theme, t: number): void {
  if (theme === riftMood.to) return;
  const k = Math.min(1, (t - riftMood.t0) / 2);
  riftMood.from = k < 0.5 ? riftMood.from : riftMood.to;
  riftMood.to = theme;
  riftMood.t0 = t;
}

// ---- where this map's pieces go, worked out once a map

const STONES = 64; // standing stones round the Rift's rim
const SIDES = 27; // the Rift's rim is a polygon of twice this many sides, each about 200 units
const RIVER_REACH = MAP.riverHalf + 28; // the river's banks from its middle, at the half it was baked at

type Region = 'swamp' | 'volcano' | 'tundra';

/** The map's layout: what every frame reads to place its pieces. */
interface Layout {
  w: World;
  rim: Float64Array; // the Rift rim's corners from its top round the right, x, y each: SIDES * 2 + 1
  sides: Float64Array; // the rim's sides as pieces: x, y, angle and length each
  stones: Float64Array; // x, y, angle and number of each standing stone clear of the river
  gap: number; // the angle at which the river crosses the Rift's rim
  river: Float64Array; // each stretch of the river from the land: x, y at its start (less its overlap), angle, length
  mouth: [number, number]; // the coast's rows the sea is placed again over, where the river runs into it
  current: Float64Array; // the current's pieces, on the land and off the lake: x, y, angle, length, distance downstream
  riverBox: Rect; // round the river and the lake
  lines: Record<Region, { lo: number; hi: number }>; // each border's reach
  pats: Map<string, (CanvasPattern | undefined)[]>; // each sheared band's tile, by its border or the Rift's theme and side
  sea: CanvasGradient | null;
}

let layoutNow: Layout | null = null;

/** The river's course as the map draws it (a quadratic from each point's midpoint to the next, through the point),
 * sampled 16 times a curve and merged into straight pieces that each turn at most 0.04 rad. */
function knots(pts: readonly (readonly [number, number])[]): [number, number][] {
  if (pts.length < 2) return pts.map(([x, y]) => [x, y]);
  const path: [number, number][] = [[pts[0]![0], pts[0]![1]]];
  for (let i = 1; i < pts.length - 1; i++) {
    const [sx, sy] = path.at(-1)!;
    const [cx, cy] = pts[i]!;
    const ex = (cx + pts[i + 1]![0]) / 2;
    const ey = (cy + pts[i + 1]![1]) / 2;
    for (let k = 1; k <= 16; k++) {
      const t = k / 16;
      const u = 1 - t;
      path.push([u * u * sx + 2 * u * t * cx + t * t * ex, u * u * sy + 2 * u * t * cy + t * t * ey]);
    }
  }
  path.push([pts.at(-1)![0], pts.at(-1)![1]]);
  const dir = (k: number): number => Math.atan2(path[k + 1]![1] - path[k]![1], path[k + 1]![0] - path[k]![0]);
  const out = [path[0]!];
  let base = dir(0);
  for (let k = 1; k + 1 < path.length; k++) {
    const d = dir(k);
    if (Math.abs(Math.atan2(Math.sin(d - base), Math.cos(d - base))) <= 0.04) continue;
    out.push(path[k]!);
    base = d;
  }
  out.push(path.at(-1)!);
  return out;
}

function layoutOf(w: World): Layout {
  if (layoutNow?.w === w) return layoutNow;
  const r = w.rift;
  const rim = new Float64Array((SIDES * 2 + 1) * 2);
  for (let j = 0; j <= SIDES * 2; j++) {
    const a = -Math.PI / 2 + (j * Math.PI) / SIDES;
    rim[j * 2] = r.x + Math.cos(a) * r.r;
    rim[j * 2 + 1] = r.y + Math.sin(a) * r.r;
  }
  const sides = new Float64Array(SIDES * 8);
  for (let j = 0; j < SIDES * 2; j++) {
    const [x0, y0, x1, y1] = [rim[j * 2]!, rim[j * 2 + 1]!, rim[j * 2 + 2]!, rim[j * 2 + 3]!];
    sides.set([x0, y0, Math.atan2(y1 - y0, x1 - x0), Math.hypot(x1 - x0, y1 - y0)], j * 4);
  }
  const st: number[] = [];
  for (let s = 0; s < STONES; s++) {
    const a = (s / STONES) * TAU;
    const x = r.x + Math.cos(a) * (r.r + 30);
    const y = r.y + Math.sin(a) * (r.r + 30);
    if (riverDist(w, x, y) >= w.river.half + 30) st.push(x, y, a, s);
  }
  const pts = w.river.pts;
  const out = pts.find(([x, y]) => Math.hypot(x - r.x, y - r.y) > r.r);
  const gap = out ? Math.atan2(out[1] - r.y, out[0] - r.x) : NaN;
  // the river's stretches that start on land, each run on past its ends by enough to close the outer side of a bend
  const reach = RIVER_REACH * (w.river.half / MAP.riverHalf);
  const river: number[] = [];
  const current: number[] = [];
  let my0 = Infinity;
  let my1 = -Infinity;
  let along = 0;
  const lake = w.lake;
  const kn = knots(pts);
  const angle = (i: number): number => Math.atan2(kn[i + 1]![1] - kn[i]![1], kn[i + 1]![0] - kn[i]![0]);
  for (let i = 0; i + 1 < kn.length; i++) {
    const [x, y] = kn[i]!;
    const [nx, ny] = kn[i + 1]!;
    const a = angle(i);
    const len = Math.hypot(nx - x, ny - y);
    if (x < coastX(w, y)) {
      const bend = (j: number): number => (j < 0 || j + 1 >= kn.length ? 0 : reach * Math.tan(Math.abs(Math.atan2(Math.sin(angle(j) - a), Math.cos(angle(j) - a))) / 2) + 1);
      const e0 = bend(i - 1);
      const e1 = bend(i + 1);
      river.push(x - Math.cos(a) * e0, y - Math.sin(a) * e0, a, len + e0 + e1);
      if (nx + reach > coastX(w, ny)) {
        my0 = Math.min(my0, y - reach, ny - reach);
        my1 = Math.max(my1, y + reach, ny + reach);
      }
      // the current over its water: from where it leaves the lake to where it meets the sea
      let t0 = 0;
      let t1 = 1;
      for (let s = 0; s <= 1; s += 1 / 32) {
        const px = x + (nx - x) * s;
        const py = y + (ny - y) * s;
        if (Math.hypot(px - lake.x, py - lake.y) < lake.r) t0 = Math.min(1, s + 1 / 32);
        if (px > coastX(w, py)) {
          t1 = Math.min(t1, s);
          break;
        }
      }
      if (t1 > t0) current.push(x + (nx - x) * t0, y + (ny - y) * t0, a, len * (t1 - t0), along + len * t0);
    }
    along += len;
  }
  const cs = w.coastStep;
  const mouth: [number, number] = my0 < my1 ? [Math.max(0, Math.floor(my0 / cs)), Math.min(w.coast.length - 2, Math.floor(my1 / cs))] : [1, 0];
  const ys = pts.map(([, y]) => y);
  const riverBox = {
    x0: Math.min(pts[0]?.[0] ?? lake.x, lake.x - lake.r) - reach, x1: (pts.at(-1)?.[0] ?? lake.x) + reach,
    y0: Math.min(...ys, lake.y - lake.r) - reach, y1: Math.max(...ys, lake.y + lake.r) + reach, k: 1,
  };
  const e = w.edges;
  const span = (l: number[]): { lo: number; hi: number } => ({ lo: Math.min(...l), hi: Math.max(...l) });
  const lines = { swamp: span(e.swamp), volcano: span(e.volcano), tundra: span(e.tundra) };
  return (layoutNow = { w, rim, sides, stones: Float64Array.from(st), gap, river: Float64Array.from(river), mouth, current: Float64Array.from(current), riverBox, lines, pats: new Map(), sea: null });
}

// ---- placing

/** The tile for band i of a set of sheared bands (`key`), kept square to the world under the shear `shear` sets, made
 * once. */
function sheared(c: Ctx, L: Layout, key: string, name: string, i: number, s: number, u0: number, across: boolean): CanvasPattern {
  let list = L.pats.get(key);
  if (!list) L.pats.set(key, (list = []));
  let p = list[i];
  if (!p) {
    p = c.createPattern(tile(name), 'repeat')!;
    const o = (s * u0) % TILE;
    p.setTransform(across ? new DOMMatrix([1, 0, -s, 1, o, 0]) : new DOMMatrix([1, -s, 0, 1, 0, o]));
    list[i] = p;
  }
  return p;
}

/** The context's transform: the world's, sheared so that x shifts by s a unit of y from y = u0 (across) or y by s a unit
 * of x from x = u0. */
function shear(c: Ctx, v: Rect, s: number, u0: number, across: boolean): void {
  const k = v.k;
  if (across) c.setTransform(k, 0, k * s, k, -v.x0 * k - k * s * u0, -v.y0 * k);
  else c.setTransform(k, k * s, 0, k, -v.x0 * k, -v.y0 * k - k * s * u0);
}

const world = (c: Ctx, v: Rect): void => c.setTransform(v.k, 0, 0, v.k, -v.x0 * v.k, -v.y0 * v.k);
/** The frame of a list for a phase in [0, 1). */
const at = (list: readonly Cell[], phase: number): Cell => list[Math.min(list.length - 1, Math.floor(phase * list.length))]!;
const fract = (x: number): number => x - Math.floor(x);

/** The context's transform: the world's, turned by angle a about x, y and scaled sx along x and sy along y. */
function turned(c: Ctx, v: Rect, x: number, y: number, a: number, sx: number, sy: number): void {
  const k = v.k;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  c.setTransform(k * cos * sx, k * sin * sx, -k * sin * sy, k * cos * sy, k * x - v.x0 * k, k * y - v.y0 * k);
}

/** Each piece of `segs` (x, y, angle and length, `stride` numbers a piece) that reaches within `pad` of the view, under
 * the world's transform turned along it, or with `across`, turned a quarter more and `across` wide: draw(i, length). */
function along(c: Ctx, v: Rect, segs: Float64Array, stride: number, pad: number, draw: (i: number, len: number) => void, across = 0): void {
  for (let i = 0; i < segs.length; i += stride) {
    const x = segs[i]!;
    const y = segs[i + 1]!;
    const a = segs[i + 2]!;
    const len = segs[i + 3]!;
    const ex = x + Math.cos(a) * len;
    const ey = y + Math.sin(a) * len;
    if (Math.max(x, ex) + pad < v.x0 || Math.min(x, ex) - pad > v.x1 || Math.max(y, ey) + pad < v.y0 || Math.min(y, ey) - pad > v.y1) continue;
    if (across) turned(c, v, x, y, a + Math.PI / 2, across, 1);
    else turned(c, v, x, y, a, 1, 1);
    draw(i, len);
  }
}

/** A cross-section cell's middle row stretched over x, y to x + w, y + h of the current space. */
const stretch = (c: Ctx, k: Cell, x: number, y: number, w: number, h: number): void =>
  c.drawImage(k.img, k.sx, k.sy + k.sh / 2 - 0.5, k.sw, 1, x, y, w, h);

/** Dashes along the current space's x from 0 to len, from `u` along a baked dash strip. */
function dash(c: Ctx, k: Cell, u: number, len: number): void {
  const px = k.sw / k.w;
  c.drawImage(k.img, k.sx + (u - k.x) * px, k.sy, len * px, k.sh, 0, k.y, len, k.h);
}

const REGION_TILE: Record<Region, string> = { swamp: 'tile-swamp', volcano: 'tile-volcano', tundra: 'tile-tundra' };
const REGION_EDGE: Record<Region, string> = { swamp: 'rgba(50,70,40,0.35)', volcano: 'rgba(40,30,25,0.35)', tundra: 'rgba(255,255,255,0.55)' };

/** A biome over the grass: its tile from the view's (or the world's) edge to its border, a band a step of the border,
 * then the border's soft line along it. The swamp is west of a line down the map; the volcano north and the tundra
 * south of lines across it. */
function region(c: Ctx, L: Layout, v: Rect, which: Region): void {
  const w = L.w;
  const line = w.edges[which];
  const st = w.edges.step;
  const across = which === 'swamp';
  const reach = L.lines[which];
  if (across ? v.x0 > reach.hi + 8 : which === 'volcano' ? v.y0 > reach.hi + 8 : v.y1 < reach.lo - 8) return;
  const i0 = Math.max(0, Math.floor((across ? v.y0 : v.x0) / st));
  const i1 = Math.min(line.length - 2, Math.floor((across ? v.y1 : v.x1) / st));
  const near = across ? Math.max(0, v.x0) : which === 'volcano' ? Math.max(0, v.y0) : Math.min(w.h, v.y1);
  for (let i = i0; i <= i1; i++) {
    const a = line[i]!;
    const b = line[i + 1]!;
    const s = (b - a) / st;
    const u0 = i * st;
    const d = which === 'tundra' ? near - Math.min(a, b) : Math.max(a, b) - near; // the band's depth, out to the view
    if (d <= 0) continue;
    c.fillStyle = sheared(c, L, which, REGION_TILE[which], i, s, u0, across);
    shear(c, v, s, u0, across);
    if (across) c.fillRect(a - d, u0, d, st + 1); // one past the stretch so the next sheared fill covers the AA seam
    else c.fillRect(u0, which === 'volcano' ? a - d : a, st + 1, d);
  }
  c.fillStyle = REGION_EDGE[which];
  for (let i = i0; i <= i1; i++) {
    const a = line[i]!;
    const b = line[i + 1]!;
    const s = (b - a) / st;
    const half = 8 * Math.sqrt(1 + s * s); // 16 wide square to the line
    if (across ? Math.max(a, b) + half < v.x0 || Math.min(a, b) - half > v.x1 : Math.max(a, b) + half < v.y0 || Math.min(a, b) - half > v.y1) continue;
    shear(c, v, s, i * st, across);
    if (across) c.fillRect(a - half, i * st, half * 2, st + 1);
    else c.fillRect(i * st, a - half, st + 1, half * 2);
  }
}

const RIFT_GLOW = cell('rift:glow');
const STONE = [0, 1, 2, 3].map((i) => cell(`stone:${i}`));
const STONE_SHADOW = cell('stone:shadow');
const RUNES = Object.fromEntries(Object.keys(RIFT_RIM).map((theme) => [theme, cell(`rune:${theme}`)]));
const RIM_DASH = Object.fromEntries(Object.keys(RIFT_RIM).map((theme) => [theme, cell(`rim:${theme}`)]));
const PULSE = cell('rift:pulse');

/** The view's corner furthest from the Rift's middle. */
function farCorner(r: Circle, v: Rect): number {
  return Math.max(Math.hypot(v.x0 - r.x, v.y0 - r.y), Math.hypot(v.x1 - r.x, v.y0 - r.y), Math.hypot(v.x0 - r.x, v.y1 - r.y), Math.hypot(v.x1 - r.x, v.y1 - r.y));
}

/** The Rift in a theme: its tile inside its rim (a band a side of the rim's polygon: the middle square to the world and a
 * sheared wedge each side), the inferno's glow, the trench round it and its standing stones. */
function rift(c: Ctx, L: Layout, v: Rect, theme: Theme, far: number): void {
  const r = L.w.rift;
  const [name, right, left] = RIFT_TILE[theme];
  const inner = r.r * Math.cos(Math.PI / (SIDES * 2));
  const rim = L.rim;
  if (far < inner) { // the view is all Rift
    world(c, v);
    c.fillStyle = pattern(c, name);
    c.fillRect(v.x0, v.y0, v.x1 - v.x0, v.y1 - v.y0);
  } else {
    for (let j = 0; j < SIDES; j++) {
      const y0 = rim[j * 2 + 1]!;
      const y1 = rim[j * 2 + 3]!;
      if (y1 < v.y0 || y0 > v.y1) continue;
      const w0 = rim[j * 2]! - r.x; // the half widths at the band's top and bottom
      const w1 = rim[j * 2 + 2]! - r.x;
      const n = Math.min(w0, w1);
      const dw = Math.max(w0, w1) - n;
      if (r.x - n - dw > v.x1 || r.x + n + dw < v.x0) continue;
      const s = (w1 - w0) / (y1 - y0);
      world(c, v);
      c.fillStyle = pattern(c, name);
      c.fillRect(r.x - n, y0, n * 2, y1 - y0);
      if (r.x + n < v.x1) {
        c.fillStyle = sheared(c, L, right, name, j, s, y0, true);
        shear(c, v, s, y0, true);
        c.fillRect(r.x + w0 - dw, y0, dw, y1 - y0);
      }
      if (r.x - n > v.x0) {
        c.fillStyle = sheared(c, L, left, name, j, -s, y0, true);
        shear(c, v, -s, y0, true);
        c.fillRect(r.x - w0, y0, dw, y1 - y0);
      }
    }
  }
  world(c, v);
  if (theme === 'inferno') put(c, RIFT_GLOW, r.x, r.y, r.r); // a glow from below, at its dimmest; riftMoving brightens it
  if (far < r.r - 60) return;
  c.fillStyle = RIFT_RIM[theme][0];
  along(c, v, L.sides, 4, 17, (_, len) => c.fillRect(0, -17, len, 34)); // the trench: a band 34 wide along each side
  const st = L.stones;
  const ice = theme === 'blizzard' ? 2 : 0;
  for (let i = 0; i < st.length; i += 4) {
    const x = st[i]!;
    const y = st[i + 1]!;
    if (x < v.x0 - 40 || x > v.x1 + 40 || y < v.y0 - 40 || y > v.y1 + 40) continue;
    turned(c, v, x + 5, y + 7, st[i + 2]!, 1, 1);
    put(c, STONE_SHADOW);
    turned(c, v, x, y, st[i + 2]!, 1, 1);
    put(c, STONE[ice + (st[i + 3]! % 2)]!);
  }
}

/** What moves on the Rift: the inferno's glow brightening, the ring glowing round its rim (but over the river) and the
 * runes on its standing stones. */
function riftMoving(c: Ctx, L: Layout, v: Rect, t: number, far: number): void {
  const r = L.w.rift;
  const theme = riftMood.to;
  world(c, v);
  if (theme === 'inferno') {
    c.globalAlpha = (Math.sin(t * 1.6) + 1) / 2;
    put(c, PULSE, r.x, r.y, r.r);
    c.globalAlpha = 1;
  }
  if (far < r.r - 50) return; // the rim reaches the view only if a corner of it is out of the Rift
  const gap = Number.isNaN(L.gap) ? -1 : (L.w.river.half + 30) / r.r + Math.PI / (SIDES * 2);
  const ring = RIM_DASH[theme]!;
  c.globalAlpha = 0.55 + Math.sin(t * 2) * 0.15;
  along(c, v, L.sides, 4, 4, (i, len) => { // the ring's dashes along each side, running round
    const mid = -Math.PI / 2 + ((i / 4 + 0.5) * Math.PI) / SIDES - L.gap;
    if (Math.abs(Math.atan2(Math.sin(mid), Math.cos(mid))) >= gap) dash(c, ring, fract(((i / 4) * len - t * 12) / 64) * 64, len);
  });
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

const BEACH = cell('beach');
const RIVER = cell('river');
const CURRENT = cell('current');
const ISLAND = cell('island');
const LAKE_SHORE = cell('lake:shore');
const LAKE_WATER = cell('lake:water');
const LAKE_RIPPLE = cell('ripple:lake');
const POND_RIPPLE = cell('ripple:pond');
const variants = (name: string, n: number): Cell[] => Array.from({ length: n }, (_, j) => cell(`${name}:${j}`));
const PONDS = { clear: variants('pond:clear', MAP.pond), murky: variants('pond:murky', MAP.pond) };
const TAR = variants('tar', MAP.tar);
const LAVA = variants('lava', MAP.lava);
const ICE = variants('ice', MAP.ice);
const REEF = variants('reef', MAP.reef);
const ROCK: Record<string, Cell[]> = Object.fromEntries(['meadow', 'swamp', 'volcano', 'tundra', 'rift'].map((b) => [b, variants(`rock:${b}`, MAP.rock)]));
const TREE_SHADOW = cell('shadow:tree');
/** The radius each place food grows was baked at. */
const SOURCE_R: Record<string, number> = bakeData.source.r;
const SOURCE: Record<string, Cell> = Object.fromEntries(['mound', 'nest', 'bones', 'hole', 'vent'].map((k) => [k, cell(`source:${k}`)]));

/** The sea east of the coast and the beach west of it, row i0 up to row i1 (with `beach` false, only the waterline). */
function coast(c: Ctx, L: Layout, v: Rect, i0: number, i1: number, beach: boolean): void {
  const w = L.w;
  const cs = w.coastStep;
  const east = Math.min(w.w, v.x1 + 1);
  if (!L.sea) {
    const g = c.createLinearGradient(Math.min(...w.coast), 0, w.w, 0);
    g.addColorStop(0, '#6cc2dc');
    g.addColorStop(0.25, '#3c93c0');
    g.addColorStop(1, '#1d5f8f');
    L.sea = g;
  }
  c.fillStyle = L.sea;
  const px = BEACH.sw / BEACH.w; // the beach cell's px a unit
  for (let i = i0; i < i1; i++) {
    const a = w.coast[i]!;
    const b = w.coast[i + 1]!;
    if (Math.min(a, b) - 132 > v.x1) continue;
    const y = i * cs;
    if (Math.max(a, b) + 4 < v.x0) { // the coast west of the view: only the sea, square to it
      if (beach) {
        world(c, v);
        c.fillRect(v.x0, y, east - v.x0, cs + 1);
      }
      continue;
    }
    shear(c, v, (b - a) / cs, y, true);
    const d = east - Math.min(a, b);
    if (d > 0) c.fillRect(a, y, d, cs + 1); // one past the step so the next sheared fill covers the AA seam
    if (beach) stretch(c, BEACH, a + BEACH.x, y, BEACH.w, cs + 1);
    else c.drawImage(BEACH.img, BEACH.sx - BEACH.x * px, BEACH.sy + BEACH.sh / 2 - 0.5, 4 * px, 1, a, y, 4, cs);
  }
}

/** Surf: lines that roll in to the shore, each a band 5 wide along each step of the coast, rows i0 to i1. */
function surf(c: Ctx, w: World, v: Rect, t: number, i0: number, i1: number): void {
  let west = Infinity;
  for (let i = i0; i <= i1; i++) west = Math.min(west, w.coast[i]!);
  if (west - 160 >= v.x1) return;
  const cs = w.coastStep;
  c.fillStyle = '#ffffff';
  for (let k = 0; k < 3; k++) {
    const phase = (t * 0.22 + k / 3) % 1;
    const out = 18 + (1 - phase) * 70;
    c.globalAlpha = 0.55 * (1 - phase);
    for (let i = i0; i < i1; i++) {
      const y = i * cs;
      const a = w.coast[i]! + out + Math.sin(y / 80 + t) * 6;
      const b = w.coast[i + 1]! + out + Math.sin((y + cs) / 80 + t) * 6;
      if (Math.max(a, b) + 3 < v.x0 || Math.min(a, b) - 3 > v.x1) continue;
      shear(c, v, (b - a) / cs, y, true);
      c.fillRect(a - 2.5, y, 5, cs);
    }
  }
  c.globalAlpha = 1;
}

/** The ground in view: grass, the swamp, volcano and tundra over it, the Rift, the sea, beach and islands, the river (its
 * cross-section along each stretch from the land to the sea) and lake, the world's edge and border, ponds, lava, ice,
 * tar, crags, reefs and the still parts of the places food grows; then what moves on it: the surf, the Rift's glow, ring
 * and runes, the river's current (to the sea over its water, not the lake's) and the lake's ripples. With no map, grass:
 * the menu's ground. */
export function drawGround(c: Ctx, w: World | null, v: Rect, t: number): void {
  if (!w) {
    c.fillStyle = pattern(c, 'tile-grass');
    c.fillRect(v.x0, v.y0, v.x1 - v.x0, v.y1 - v.y0);
    return;
  }
  const L = layoutOf(w);
  const W = w.w;
  const H = w.h;
  world(c, v);
  const x0 = Math.max(0, v.x0);
  const y0 = Math.max(0, v.y0);
  c.fillStyle = pattern(c, 'tile-grass');
  c.fillRect(x0, y0, Math.min(W, v.x1) - x0, Math.min(H, v.y1) - y0);
  region(c, L, v, 'swamp');
  region(c, L, v, 'volcano');
  region(c, L, v, 'tundra');
  const riftIn = touches(w.rift, v, 60);
  const far = riftIn ? farCorner(w.rift, v) : 0;
  if (riftIn) {
    const fade = Math.min(1, (t - riftMood.t0) / 2);
    if (fade < 1) rift(c, L, v, riftMood.from, far);
    c.globalAlpha = fade;
    rift(c, L, v, riftMood.to, far);
    c.globalAlpha = 1;
  }
  const first = Math.max(0, Math.floor(v.y0 / w.coastStep) - 1); // the rows of the coast that reach the view
  const last = Math.min(w.coast.length - 1, Math.ceil(v.y1 / w.coastStep) + 1);
  coast(c, L, v, first, last, true);
  for (const i of inView(w.islands, v, 0, 1.4)) {
    const isl = w.islands[i]!;
    turned(c, v, isl.x, isl.y, i * 2.4, isl.r, isl.r);
    put(c, ISLAND);
  }
  const lake = w.lake;
  const lakeIn = touches(lake, v, 60);
  world(c, v);
  if (lakeIn) put(c, LAKE_SHORE, lake.x, lake.y, lake.r);
  const b = L.riverBox;
  const riverIn = b.x1 >= v.x0 && b.x0 <= v.x1 && b.y1 >= v.y0 && b.y0 <= v.y1;
  const wide = w.river.half / MAP.riverHalf; // its x across, its y back upstream
  if (riverIn) along(c, v, L.river, 4, RIVER_REACH * wide, (_, len) => stretch(c, RIVER, RIVER.x, -len, RIVER.w, len), wide);
  const [m0, m1] = L.mouth;
  if (m1 >= first && m0 <= last) coast(c, L, v, Math.max(first, m0), Math.min(last, m1 + 1), false);
  world(c, v);
  if (lakeIn) put(c, LAKE_WATER, lake.x, lake.y, lake.r);
  c.fillStyle = '#4f7d45'; // past the world's edge
  if (v.x0 < 0) c.fillRect(v.x0, v.y0, -v.x0, v.y1 - v.y0);
  if (v.x1 > W) c.fillRect(W, v.y0, v.x1 - W, v.y1 - v.y0);
  if (v.y0 < 0) c.fillRect(v.x0, v.y0, v.x1 - v.x0, -v.y0);
  if (v.y1 > H) c.fillRect(v.x0, H, v.x1 - v.x0, v.y1 - H);
  border(c, w, v);
  for (const i of inView(w.ponds, v, 0, 1.06)) {
    const p = w.ponds[i]!;
    put(c, PONDS[biomeOf(w, p) === 'swamp' ? 'murky' : 'clear'][i % MAP.pond]!, p.x, p.y, p.r);
  }
  for (const i of inView(w.lava, v, 0, 1.25)) put(c, LAVA[i % MAP.lava]!, w.lava[i]!.x, w.lava[i]!.y, w.lava[i]!.r);
  for (const i of inView(w.ice, v, 0, 1.3)) put(c, ICE[i % MAP.ice]!, w.ice[i]!.x, w.ice[i]!.y, w.ice[i]!.r);
  for (const i of inView(w.tar, v, 0, 1.12)) put(c, TAR[i % MAP.tar]!, w.tar[i]!.x, w.tar[i]!.y, w.tar[i]!.r);
  for (const i of inView(w.rocks, v, 0, 1.3)) {
    const k = w.rocks[i]!;
    put(c, (ROCK[biomeOf(w, k)] ?? ROCK.meadow!)[i % MAP.rock]!, k.x, k.y, k.r);
  }
  for (const i of inView(w.reefs, v, 0, 1.3)) put(c, REEF[i % MAP.reef]!, w.reefs[i]!.x, w.reefs[i]!.y, w.reefs[i]!.r);
  for (const i of inView(w.sources, v, 20, 1.5)) {
    const s = w.sources[i]!;
    if (s.kind === 'tree') put(c, TREE_SHADOW, s.x + 8, s.y + 10, s.r); // its crown sways, over it
    else if (SOURCE[s.kind]) put(c, SOURCE[s.kind]!, s.x, s.y, s.r / SOURCE_R[s.kind]!);
  }
  surf(c, w, v, t, first, last);
  if (riftIn) riftMoving(c, L, v, t, far);
  if (riverIn) {
    const cur = L.current;
    along(c, v, cur, 5, 4, (i, len) => dash(c, CURRENT, fract((cur[i + 4]! - t * 70) / 160) * 160, len));
    world(c, v);
    if (lakeIn) {
      for (let k = 0; k < 3; k++) {
        const p = (t * 0.25 + k / 3) % 1;
        c.globalAlpha = 0.3 * (1 - p);
        put(c, LAKE_RIPPLE, lake.x, lake.y, lake.r * (0.25 + p * 0.7));
      }
      c.globalAlpha = 1;
    }
  }
  world(c, v);
  ponds(c, w, v, t);
  terrain(c, w, v, t);
}

/** The world's dashed border, 18 wide round it: a side's dashes are one tile repeating along it. */
function border(c: Ctx, w: World, v: Rect): void {
  const xa = Math.max(-18, v.x0);
  const xb = Math.min(w.w + 18, v.x1);
  const ya = Math.max(-18, v.y0);
  const yb = Math.min(w.h + 18, v.y1);
  if (xb <= xa || yb <= ya) return;
  if (v.y0 < 0 || v.y1 > w.h) {
    c.fillStyle = pattern(c, 'border-h');
    if (v.y0 < 0) c.fillRect(xa, -18, xb - xa, 18);
    if (v.y1 > w.h) c.fillRect(xa, w.h, xb - xa, 18);
  }
  if (v.x0 < 0 || v.x1 > w.w) {
    c.fillStyle = pattern(c, 'border-v');
    if (v.x0 < 0) c.fillRect(-18, ya, 18, yb - ya);
    if (v.x1 > w.w) c.fillRect(w.w, ya, 18, yb - ya);
  }
}

/** Ripples on the ponds. */
function ponds(c: Ctx, w: World, v: Rect, t: number): void {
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
const LAVA_BUBBLES = variants('ripple:lava', bakeData.source.ripple);
const TAR_BUBBLES = variants('ripple:tar', bakeData.source.ripple);
const HOLE_RIPPLES = variants('ripple:hole', bakeData.source.ripple);
const TREES = variants('source:tree', bakeData.source.tree);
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
const LAVA_SPOTS = [CRUST, CRUST, CRUST, CRUST, CRUST, BUBBLE, BUBBLE, BUBBLE, BUBBLE];
const TAR_BUBBLE = [0, 0.7] as const;
const TAR_SPOTS = [TAR_BUBBLE, TAR_BUBBLE, TAR_BUBBLE, TAR_BUBBLE];

/** Lava's middle brightening and dimming, its drifting crust and bubbles; tar's bubbles; and the places food grows: a
 * ginkgo's crown swaying, a crystal in its glow, the shine on bones, a hole's ripple, a vent's smoke. */
function terrain(c: Ctx, w: World, v: Rect, t: number): void {
  for (const i of inView(w.lava, v, 40)) {
    const p = w.lava[i]!;
    const l = layout(p, 1500 + i, 23, LAVA_SPOTS);
    c.globalAlpha = (Math.sin(t * 1.5 + i) + 1) / 2;
    put(c, LAVA_HOT, p.x, p.y, p.r * 0.85);
    c.globalAlpha = 1;
    for (let k = 0; k < 5; k++) { // drifting crust
      const a = l[k * 2]! + t * 0.05 * (k % 2 ? 1 : -1);
      turned(c, v, p.x + Math.cos(a) * l[k * 2 + 1]!, p.y + Math.sin(a) * l[k * 2 + 1]!, a, p.r, p.r);
      put(c, LAVA_CRUST);
    }
    world(c, v);
    for (let b = 0; b < 4; b++) { // bubbles that swell and pop
      const a = l[10 + b * 2]!;
      put(c, at(LAVA_BUBBLES, (t * 0.7 + b * 0.25 + i * 0.13) % 1), p.x + Math.cos(a) * l[11 + b * 2]!, p.y + Math.sin(a) * l[11 + b * 2]!);
    }
  }
  for (const i of inView(w.tar, v, 20)) {
    const p = w.tar[i]!;
    const l = layout(p, 300 + i, 25, TAR_SPOTS);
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
const BUSHES: Record<string, Cell[]> = Object.fromEntries(['meadow', 'swamp', 'tundra', 'volcano'].map((b) => [b, variants(`bush:${b}`, BUSH.variants)]));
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
const FROND_CELLS = [variants('frond:0', KELP.bends), variants('frond:1', KELP.bends)];
const KELP_DISC = cell('kelp:disc');
const PODS = variants('kelp:pods', KELP.pods);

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
      put(c, cl);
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
    turns = cellOrNull(`food:${name}:0`) ? variants(`food:${name}`, name === 'starfruit' ? FOOD.starTurns : FOOD.turns) : turnsOf('meat');
    foodTurns.set(name, turns);
  }
  return turns;
}
const AMBROSIA_GLOW = cell('food:ambrosia-glow');
const TERMITES = variants('food:termite', FOOD.termiteTurns);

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
    put(c, AMBROSIA_GLOW, x, y, s);
    c.globalAlpha = alpha;
  }
  const turns = turnsOf(name);
  put(c, name === 'starfruit' ? at(turns, fract((turn + t * 0.8) / (TAU / 5))) : turns[id % 12]!, x, y, s);
}
