import { bakeData, type Cell, cell, put, sheet, tiles } from './art';
import { biomeAt, coastX, riverDist } from './geo';
import type { Biome, Circle, Theme, World } from './types';

// The ground under everything. The server lays its map out at random, so the ground is the baked tiles and cells (art/)
// placed where this map has them, and nothing is painted: the land is the grass tile; a biome over it is its tile in one
// band a step of its border, sheared to the border's slope with the tile kept square to the world; the Rift is its
// theme's tile likewise inside its rim; the sea and the beach are a band a step of the coast; the river is its baked
// cross-section along each stretch; ponds, tar, lava, ice, crags, reefs, islands and the lake are cells, a few of each,
// scaled to each. Each piece in view is one fill or one image; what moves over it is scene.ts's.

type Ctx = CanvasRenderingContext2D;
export const TAU = Math.PI * 2;
const MAP = bakeData.map;
const TILE = 384; // a ground tile's side, world units

/** A small seeded random, so each feature looks the same every frame and for everyone. */
export function seeded(seed: number): () => number {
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

export const touches = (o: Circle, v: Rect, pad = 0): boolean => o.x + o.r + pad > v.x0 && o.x - o.r - pad < v.x1 && o.y + o.r + pad > v.y0 && o.y - o.r - pad < v.y1;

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
export function inView(list: readonly Circle[], v: Rect, pad: number, grow = 1): readonly number[] {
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
export function biomeOf(w: World, k: Circle): Biome {
  let b = biomes.get(k);
  if (!b) {
    b = biomeAt(w, k.x, k.y);
    biomes.set(k, b);
  }
  return b;
}

// ---- the Rift's theme

/** Each theme's rim: the trench's colour and the glowing ring's. */
export const RIFT_RIM: Record<Theme, [string, string]> = {
  calm: ['rgba(30,22,40,0.55)', '240,200,90'],
  inferno: ['rgba(60,16,8,0.6)', '255,110,30'],
  blizzard: ['rgba(150,190,215,0.6)', '255,255,255'],
  flood: ['rgba(20,60,100,0.55)', '170,230,255'],
  bog: ['rgba(40,40,20,0.6)', '190,210,90'],
  storm: ['rgba(20,24,32,0.65)', '255,236,110'],
};
const RIFT_TILE = Object.fromEntries(Object.keys(RIFT_RIM).map((t) => [t, [`tile-rift-${t}`, `${t}+`, `${t}-`]])) as Record<Theme, [string, string, string]>;

/** The Rift's theme as drawn: the last one, the one it is turning into, and when it began to turn. */
export const riftMood: { from: Theme; to: Theme; t0: number } = { from: 'calm', to: 'calm', t0: -10 };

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
export const SIDES = 27; // the Rift's rim is a polygon of twice this many sides, each about 200 units
const RIVER_REACH = MAP.riverHalf + 28; // the river's banks from its middle, at the half it was baked at

type Region = 'swamp' | 'volcano' | 'tundra';

/** The map's layout: what every frame reads to place its pieces. */
export interface Layout {
  w: World;
  rim: Float64Array; // the Rift rim's corners from its top round the right, x, y each: SIDES * 2 + 1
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

export function layoutOf(w: World): Layout {
  if (layoutNow?.w === w) return layoutNow;
  const r = w.rift;
  const rim = new Float64Array((SIDES * 2 + 1) * 2);
  for (let j = 0; j <= SIDES * 2; j++) {
    const a = -Math.PI / 2 + (j * Math.PI) / SIDES;
    rim[j * 2] = r.x + Math.cos(a) * r.r;
    rim[j * 2 + 1] = r.y + Math.sin(a) * r.r;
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
  return (layoutNow = { w, rim, stones: Float64Array.from(st), gap, river: Float64Array.from(river), mouth, current: Float64Array.from(current), riverBox, lines, pats: new Map(), sea: null });
}

// ---- placing

const tile = (name: string): HTMLCanvasElement => {
  const t = tiles.get(name);
  if (!t) throw new Error(`no baked tile ${name}`);
  return t;
};
const flat = new Map<string, CanvasPattern>();
/** A tile repeating square to the world. */
function tiled(c: Ctx, name: string): CanvasPattern {
  let p = flat.get(name);
  if (!p) flat.set(name, (p = c.createPattern(tile(name), 'repeat')!));
  return p;
}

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

/** The context's transform: the world's, turned by angle a about x, y and scaled sx along x and sy along y. */
export function turned(c: Ctx, v: Rect, x: number, y: number, a: number, sx: number, sy: number): void {
  const k = v.k;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  c.setTransform(k * cos * sx, k * sin * sx, -k * sin * sy, k * cos * sy, k * x - v.x0 * k, k * y - v.y0 * k);
}

/** A cell placed with its origin at 0, 0 of the current space. */
export const place = (c: Ctx, k: Cell): void => c.drawImage(sheet, k.sx, k.sy, k.sw, k.sh, k.x, k.y, k.w, k.h);

/** A cross-section cell's middle row stretched over x, y to x + w, y + h of the current space. */
const stretch = (c: Ctx, k: Cell, x: number, y: number, w: number, h: number): void =>
  c.drawImage(sheet, k.sx, k.sy + k.sh / 2 - 0.5, k.sw, 1, x, y, w, h);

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

const GLOW = cell('rift:glow');
const STONE = [0, 1, 2, 3].map((i) => cell(`stone:${i}`));
const STONE_SHADOW = cell('stone:shadow');

/** The Rift in a theme: its tile inside its rim (a band a side of the rim's polygon: the middle square to the world and a
 * sheared wedge each side), the inferno's glow, the trench round it and its standing stones. */
function rift(c: Ctx, L: Layout, v: Rect, theme: Theme): void {
  const r = L.w.rift;
  const [name, right, left] = RIFT_TILE[theme];
  const inner = r.r * Math.cos(Math.PI / (SIDES * 2));
  const far = Math.max(Math.hypot(v.x0 - r.x, v.y0 - r.y), Math.hypot(v.x1 - r.x, v.y0 - r.y), Math.hypot(v.x0 - r.x, v.y1 - r.y), Math.hypot(v.x1 - r.x, v.y1 - r.y));
  const rim = L.rim;
  if (far < inner) { // the view is all Rift
    world(c, v);
    c.fillStyle = tiled(c, name);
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
      c.fillStyle = tiled(c, name);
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
  if (theme === 'inferno') put(c, GLOW, r.x, r.y, r.r); // a glow from below, at its dimmest; scene.ts brightens it
  if (far < r.r - 60) return;
  c.fillStyle = RIFT_RIM[theme][0];
  for (let j = 0; j < SIDES * 2; j++) { // the trench: a band 34 wide along each side
    const x0 = rim[j * 2]!;
    const y0 = rim[j * 2 + 1]!;
    const x1 = rim[j * 2 + 2]!;
    const y1 = rim[j * 2 + 3]!;
    if (Math.max(x0, x1) + 17 < v.x0 || Math.min(x0, x1) - 17 > v.x1 || Math.max(y0, y1) + 17 < v.y0 || Math.min(y0, y1) - 17 > v.y1) continue;
    turned(c, v, x0, y0, Math.atan2(y1 - y0, x1 - x0), 1, 1);
    c.fillRect(0, -17, Math.hypot(x1 - x0, y1 - y0), 34);
  }
  const st = L.stones;
  const ice = theme === 'blizzard' ? 2 : 0;
  for (let i = 0; i < st.length; i += 4) {
    const x = st[i]!;
    const y = st[i + 1]!;
    if (x < v.x0 - 40 || x > v.x1 + 40 || y < v.y0 - 40 || y > v.y1 + 40) continue;
    turned(c, v, x + 5, y + 7, st[i + 2]!, 1, 1);
    place(c, STONE_SHADOW);
    turned(c, v, x, y, st[i + 2]!, 1, 1);
    place(c, STONE[ice + (st[i + 3]! % 2)]!);
  }
}

const BEACH = cell('beach');
const RIVER = cell('river');
const ISLAND = cell('island');
const LAKE_SHORE = cell('lake:shore');
const LAKE_WATER = cell('lake:water');
const variants = (name: string, n: number): Cell[] => Array.from({ length: n }, (_, j) => cell(`${name}:${j}`));
const PONDS = { clear: variants('pond:clear', MAP.pond), murky: variants('pond:murky', MAP.pond) };
const TAR = variants('tar', MAP.tar);
const LAVA = variants('lava', MAP.lava);
const ICE = variants('ice', MAP.ice);
const REEF = variants('reef', MAP.reef);
const ROCK: Record<string, Cell[]> = Object.fromEntries(['meadow', 'swamp', 'volcano', 'tundra', 'rift'].map((b) => [b, variants(`rock:${b}`, MAP.rock)]));
const TREE_SHADOW = cell('shadow:tree');
/** The radius each place food grows was baked at. */
export const SOURCE_R: Record<string, number> = bakeData.source.r;
const SOURCE: Record<string, Cell> = Object.fromEntries(['mound', 'nest', 'bones', 'hole', 'vent'].map((k) => [k, cell(`source:${k}`)]));

/** The rows of the coast that reach the rect: from `first` to `last`. */
export function coastRows(w: World, v: Rect): [number, number] {
  return [Math.max(0, Math.floor(v.y0 / w.coastStep) - 1), Math.min(w.coast.length - 1, Math.ceil(v.y1 / w.coastStep) + 1)];
}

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
    else c.drawImage(sheet, BEACH.sx - BEACH.x * px, BEACH.sy + BEACH.sh / 2 - 0.5, 4 * px, 1, a, y, 4, cs);
  }
}

/** The river's stretches from the land to the sea, its cross-section along each, as wide as the map has it. */
function river(c: Ctx, L: Layout, v: Rect): void {
  const b = L.riverBox;
  if (b.x1 < v.x0 || b.x0 > v.x1 || b.y1 < v.y0 || b.y0 > v.y1) return;
  const rv = L.river;
  const wide = L.w.river.half / MAP.riverHalf;
  const reach = RIVER_REACH * wide;
  for (let i = 0; i < rv.length; i += 4) {
    const x = rv[i]!;
    const y = rv[i + 1]!;
    const a = rv[i + 2]!;
    const len = rv[i + 3]!;
    const ex = x + Math.cos(a) * len;
    const ey = y + Math.sin(a) * len;
    if (Math.max(x, ex) + reach < v.x0 || Math.min(x, ex) - reach > v.x1 || Math.max(y, ey) + reach < v.y0 || Math.min(y, ey) - reach > v.y1) continue;
    turned(c, v, x, y, a + Math.PI / 2, wide, 1); // its x across, its y back upstream
    stretch(c, RIVER, RIVER.x, -len, RIVER.w, len);
  }
}

/** The ground in view: grass, the swamp, volcano and tundra over it, the Rift, the sea, beach and islands, the river and
 * lake, the world's edge and border, then ponds, lava, ice, tar, crags, reefs and the still parts of the places food
 * grows. */
export function placeGround(c: Ctx, w: World, v: Rect, t: number): void {
  const L = layoutOf(w);
  const W = w.w;
  const H = w.h;
  world(c, v);
  const x0 = Math.max(0, v.x0);
  const y0 = Math.max(0, v.y0);
  c.fillStyle = tiled(c, 'tile-grass');
  c.fillRect(x0, y0, Math.min(W, v.x1) - x0, Math.min(H, v.y1) - y0);
  region(c, L, v, 'swamp');
  region(c, L, v, 'volcano');
  region(c, L, v, 'tundra');
  if (touches(w.rift, v, 60)) {
    const fade = Math.min(1, (t - riftMood.t0) / 2);
    if (fade < 1) rift(c, L, v, riftMood.from);
    c.globalAlpha = fade;
    rift(c, L, v, riftMood.to);
    c.globalAlpha = 1;
  }
  const [first, last] = coastRows(w, v);
  coast(c, L, v, first, last, true);
  for (const i of inView(w.islands, v, 0, 1.4)) {
    const isl = w.islands[i]!;
    turned(c, v, isl.x, isl.y, i * 2.4, isl.r, isl.r);
    place(c, ISLAND);
  }
  const lake = w.lake;
  const lakeIn = touches(lake, v, 60);
  world(c, v);
  if (lakeIn) put(c, LAKE_SHORE, lake.x, lake.y, lake.r);
  river(c, L, v);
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
}

/** The world's dashed border, 18 wide round it: a side's dashes are one tile repeating along it. */
function border(c: Ctx, w: World, v: Rect): void {
  const xa = Math.max(-18, v.x0);
  const xb = Math.min(w.w + 18, v.x1);
  const ya = Math.max(-18, v.y0);
  const yb = Math.min(w.h + 18, v.y1);
  if (xb <= xa || yb <= ya) return;
  if (v.y0 < 0 || v.y1 > w.h) {
    c.fillStyle = tiled(c, 'border-h');
    if (v.y0 < 0) c.fillRect(xa, -18, xb - xa, 18);
    if (v.y1 > w.h) c.fillRect(xa, w.h, xb - xa, 18);
  }
  if (v.x0 < 0 || v.x1 > w.w) {
    c.fillStyle = tiled(c, 'border-v');
    if (v.x0 < 0) c.fillRect(-18, ya, 18, yb - ya);
    if (v.x1 > w.w) c.fillRect(w.w, ya, 18, yb - ya);
  }
}

/** Grass over the view with no map: the menu's ground. */
export function grass(c: Ctx, v: Rect): void {
  c.fillStyle = tiled(c, 'tile-grass');
  c.fillRect(v.x0, v.y0, v.x1 - v.x0, v.y1 - v.y0);
}
