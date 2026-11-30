import { bakeData, cell, pattern, put } from './art';
import { biomeAt, riverDist } from './geo';
import type { Biome, Circle, Theme, World } from './types';

// The ground under everything, as pictures of the map: the server lays the map out at random when it starts, so its
// ground cannot ship baked. It is composed from the baked tiles and cells (art/) and the map's shapes into one canvas
// round the view at the zoom's bucket, and placed by up to four draw calls a frame: grass and the biomes, the Rift in
// its theme, the beach, sea and islands, the river and lake, ponds, tar, lava, ice, crags and reefs, and what is still
// of the places food grows. A pan paints only the strip it brings in, between frames; what moves over it is scene.ts's.
// Cost: one canvas of the screen's size times up to 1.41 (the bucket's slack squared) and a 64 px margin.

type Ctx = CanvasRenderingContext2D;
export const TAU = Math.PI * 2;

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

// ---- what the map's shapes are, worked out once a map

const STONES = 64; // standing stones round the Rift's rim

/** The map's paths and the Rift's stones, made once a map. */
export interface Shapes {
  w: World;
  land: Path2D; // west of the coast, less the lake: where the river's current shows
  course: Path2D; // the river's middle
  stones: Float64Array; // x, y, angle and number of each standing stone clear of the river
  gap: number; // the angle at which the river crosses the Rift's rim
  river: Rect; // round the river and the lake
}
let shapesNow: Shapes | null = null;

export function shapesOf(w: World): Shapes {
  if (shapesNow?.w === w) return shapesNow;
  const land = new Path2D();
  w.coast.forEach((x, i) => land.lineTo(x, i * w.coastStep));
  land.lineTo(-100, (w.coast.length - 1) * w.coastStep);
  land.lineTo(-100, 0);
  land.closePath();
  land.moveTo(w.lake.x + w.lake.r, w.lake.y);
  land.arc(w.lake.x, w.lake.y, w.lake.r, 0, TAU);
  const course = new Path2D();
  const pts = w.river.pts;
  if (pts.length >= 2) {
    course.moveTo(pts[0]![0], pts[0]![1]);
    for (let i = 1; i < pts.length - 1; i++) {
      const [x, y] = pts[i]!;
      const [nx, ny] = pts[i + 1]!;
      course.quadraticCurveTo(x, y, (x + nx) / 2, (y + ny) / 2);
    }
    course.lineTo(pts.at(-1)![0], pts.at(-1)![1]);
  }
  const r = w.rift;
  const st: number[] = [];
  for (let s = 0; s < STONES; s++) {
    const a = (s / STONES) * TAU;
    const x = r.x + Math.cos(a) * (r.r + 30);
    const y = r.y + Math.sin(a) * (r.r + 30);
    if (riverDist(w, x, y) >= w.river.half + 30) st.push(x, y, a, s);
  }
  const out = pts.find(([x, y]) => Math.hypot(x - r.x, y - r.y) > r.r);
  const gap = out ? Math.atan2(out[1] - r.y, out[0] - r.x) : NaN;
  const lake = w.lake;
  const ys = pts.map(([, y]) => y);
  const river = {
    x0: Math.min(pts[0]?.[0] ?? lake.x, lake.x - lake.r) - w.river.half, x1: (pts.at(-1)?.[0] ?? lake.x) + w.river.half,
    y0: Math.min(...ys, lake.y - lake.r) - w.river.half, y1: Math.max(...ys, lake.y + lake.r) + w.river.half, k: 1,
  };
  return (shapesNow = { w, land, course, stones: Float64Array.from(st), gap, river });
}

// ---- the ground's picture: one canvas round the view, that a pan scrolls

const SLACK = 2 ** 0.25; // a bucket is a quarter of an octave: the picture is placed shrunk at most this much
const MARGIN = 64; // px painted past each side of the view, so a pan paints ahead of need
const BAND = 96; // a band painted between frames is at most this many rows of the window's width

/** The bake scale for k device pixels a unit: k rounded up to a quarter of an octave, so a zoom re-paints a few times
 * and a pan never. */
const bucket = (k: number): number => 2 ** (Math.ceil(Math.log2(k) * 4) / 4);

/** The ground over a window of the world round the view, at s px a unit, in a canvas that wraps: world px X (x times s)
 * is column X mod bw, row Y mod bh, so a window that moves keeps what it still covers and paints only what it brings in. */
interface Layer {
  cv: HTMLCanvasElement;
  g: Ctx;
  s: number;
  theme: Theme; // the Rift's, where it is painted
  bw: number;
  bh: number;
  x0: number; // the window's corner, world px
  y0: number;
  dirty: number[]; // rects of the window still to paint, world px: x0, y0, x1, y1 each
}

let world: World | null = null;
let cur: Layer | null = null; // what is placed
let old: Layer | null = null; // the Rift's last theme, placed under cur while cur's fades in
let next: Layer | null = null; // painted between frames, for a new bucket or theme, placed once it is whole
let fadeT0 = 0;
const spare: HTMLCanvasElement[] = []; // canvases of dropped layers, emptied
let pumping = false;

/** A layer whose window has the view in its middle, all of it to paint. */
function layer(s: number, theme: Theme, bw: number, bh: number, v: Rect): Layer {
  const cv = spare.pop() ?? document.createElement('canvas');
  cv.width = bw;
  cv.height = bh;
  const x0 = Math.round(((v.x0 + v.x1) * s - bw) / 2);
  const y0 = Math.round(((v.y0 + v.y1) * s - bh) / 2);
  return { cv, g: cv.getContext('2d')!, s, theme, bw, bh, x0, y0, dirty: [x0, y0, x0 + bw, y0 + bh] };
}

function drop(l: Layer | null): null {
  if (l) {
    l.cv.width = l.cv.height = 0; // its memory goes now, not at the next GC
    spare.push(l.cv);
  }
  return null;
}

/** The Rift's box (its stones and their shadows), world px at scale s. */
const riftBox = (w: World, s: number): number[] => {
  const r = w.rift;
  const e = r.r + 60;
  return [Math.floor((r.x - e) * s), Math.floor((r.y - e) * s), Math.ceil((r.x + e) * s), Math.ceil((r.y + e) * s)];
};

/** Adds the part of rect x0..x1, y0..y1 inside the layer's window to what it has to paint. */
function dirty(l: Layer, x0: number, y0: number, x1: number, y1: number): void {
  const a = Math.max(x0, l.x0);
  const b = Math.max(y0, l.y0);
  const c = Math.min(x1, l.x0 + l.bw);
  const d = Math.min(y1, l.y0 + l.bh);
  if (a < c && b < d) l.dirty.push(a, b, c, d);
}

/** Moves the layer's window to keep the view inside it with a margin: what it brings in becomes dirty. */
function follow(l: Layer, v: Rect): void {
  const s = l.s;
  const m = MARGIN / 4;
  if (v.x0 * s >= l.x0 + m && v.x1 * s <= l.x0 + l.bw - m && v.y0 * s >= l.y0 + m && v.y1 * s <= l.y0 + l.bh - m) return;
  const x0 = Math.round(((v.x0 + v.x1) * s - l.bw) / 2);
  const y0 = Math.round(((v.y0 + v.y1) * s - l.bh) / 2);
  const was = l.dirty;
  const [px0, py0] = [l.x0, l.y0];
  l.x0 = x0;
  l.y0 = y0;
  l.dirty = [];
  for (let i = 0; i < was.length; i += 4) dirty(l, was[i]!, was[i + 1]!, was[i + 2]!, was[i + 3]!);
  // what the old window did not cover: up to two strips
  const px1 = px0 + l.bw;
  const py1 = py0 + l.bh;
  if (x0 < px0) dirty(l, x0, y0, px0, y0 + l.bh);
  if (x0 + l.bw > px1) dirty(l, px1, y0, x0 + l.bw, y0 + l.bh);
  const ix0 = Math.max(x0, px0);
  const ix1 = Math.min(x0 + l.bw, px1);
  if (y0 < py0) dirty(l, ix0, y0, ix1, py0);
  if (y0 + l.bh > py1) dirty(l, ix0, py1, ix1, y0 + l.bh);
}

/** Paints world px x0..x1, y0..y1 of the layer, in up to four pieces where it wraps. */
function paint(w: World, l: Layer, x0: number, y0: number, x1: number, y1: number): void {
  const { g, s, bw, bh } = l;
  for (let y = y0; y < y1;) {
    const r = Math.floor(y / bh);
    const ye = Math.min(y1, (r + 1) * bh);
    for (let x = x0; x < x1;) {
      const q = Math.floor(x / bw);
      const xe = Math.min(x1, (q + 1) * bw);
      g.save();
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.beginPath();
      g.rect(x - q * bw, y - r * bh, xe - x, ye - y);
      g.clip();
      g.clearRect(x - q * bw, y - r * bh, xe - x, ye - y);
      g.setTransform(s, 0, 0, s, -q * bw, -r * bh);
      const pad = 2 / s;
      paintGround(g, w, { x0: x / s - pad, y0: y / s - pad, x1: xe / s + pad, y1: ye / s + pad, k: s }, l.theme);
      g.restore();
      x = xe;
    }
    y = ye;
  }
}

/** Paints the layer's dirty rects that reach the view, now: the view never shows what is not painted. */
function paintSeen(w: World, l: Layer, v: Rect): void {
  const s = l.s;
  const d = l.dirty;
  for (let i = 0; i < d.length;) {
    if (d[i]! < v.x1 * s && d[i + 2]! > v.x0 * s && d[i + 1]! < v.y1 * s && d[i + 3]! > v.y0 * s) {
      paint(w, l, d[i]!, d[i + 1]!, d[i + 2]!, d[i + 3]!);
      d.splice(i, 4);
    } else i += 4;
  }
}

/** Paints a band of the layer's first dirty rect, at most BAND rows of the window's width; false when it has none. */
function paintBand(w: World, l: Layer | null): boolean {
  const d = l?.dirty;
  if (!d?.length) return false;
  const y1 = Math.min(d[3]!, d[1]! + Math.ceil((BAND * l!.bw) / (d[2]! - d[0]!)));
  paint(w, l!, d[0]!, d[1]!, d[2]!, y1);
  if (y1 >= d[3]!) d.splice(0, 4);
  else d[1] = y1;
  return true;
}

/** Paints dirty bands between frames, 4 ms at a time: what is placed first, then what is coming. */
function pump(): void {
  pumping = false;
  const w = world;
  if (!w) return;
  const until = performance.now() + 4;
  while (performance.now() < until && (paintBand(w, cur) || paintBand(w, old) || paintBand(w, next)));
  later();
}

function later(): void {
  if (!pumping && (cur?.dirty.length || old?.dirty.length || next?.dirty.length)) {
    pumping = true;
    setTimeout(pump, 0);
  }
}

/** Places the layer over the view at alpha a: up to four draw calls, where its window wraps. */
function place(c: Ctx, l: Layer, v: Rect, a: number): void {
  const { s, bw, bh } = l;
  const f = v.k / s;
  const X0 = Math.floor(v.x0 * s);
  const X1 = Math.ceil(v.x1 * s);
  const Y1 = Math.ceil(v.y1 * s);
  c.globalAlpha = a;
  for (let y = Math.floor(v.y0 * s); y < Y1;) {
    const r = Math.floor(y / bh);
    const ye = Math.min(Y1, (r + 1) * bh);
    for (let x = X0; x < X1;) {
      const q = Math.floor(x / bw);
      const xe = Math.min(X1, (q + 1) * bw);
      c.drawImage(l.cv, x - q * bw, y - r * bh, xe - x, ye - y, (x - v.x0 * s) * f, (y - v.y0 * s) * f, (xe - x) * f, (ye - y) * f);
      x = xe;
    }
    y = ye;
  }
  c.globalAlpha = 1;
}

/** Places the ground's picture over the view; leaves the context in the world's space. A new bucket or a new Rift
 * theme is painted between frames into a second layer, placed once it is whole (a theme fading in over 2 s). */
export function placeGround(c: Ctx, w: World, v: Rect, t: number): void {
  const s = bucket(v.k);
  const bw = Math.ceil((v.x1 - v.x0) * v.k * SLACK) + 2 * MARGIN;
  const bh = Math.ceil((v.y1 - v.y0) * v.k * SLACK) + 2 * MARGIN;
  const theme = riftMood.to;
  if (world !== w || cur?.bw !== bw || cur.bh !== bh) { // a new map or screen: painted at once
    world = w;
    old = drop(old);
    next = drop(next);
    drop(cur);
    cur = layer(s, theme, bw, bh, v);
  }
  if (next && (next.s !== s || next.theme !== theme)) next = drop(next);
  if (!next && (cur.s !== s || cur.theme !== theme)) {
    const box = riftBox(w, cur.s);
    const rift = box[0]! < cur.x0 + bw && box[2]! > cur.x0 && box[1]! < cur.y0 + bh && box[3]! > cur.y0;
    if (cur.s === s && !rift) cur.theme = theme; // the Rift is not in the picture
    else if (cur.s !== s) next = layer(s, theme, bw, bh, v);
    else { // the same picture but the Rift's
      next = layer(s, theme, bw, bh, v);
      next.x0 = cur.x0;
      next.y0 = cur.y0;
      next.g.drawImage(cur.cv, 0, 0);
      next.dirty = cur.dirty.slice();
      dirty(next, box[0]!, box[1]!, box[2]!, box[3]!);
    }
  }
  for (const l of [cur, old, next]) if (l) follow(l, v);
  // a zoom out past what cur's window holds: next is needed now
  if (next && (v.x1 - v.x0) * cur.s > bw || next && (v.y1 - v.y0) * cur.s > bh) while (paintBand(w, next));
  if (next && !next.dirty.length) { // whole: placed from now
    drop(old);
    if (next.s === cur.s) {
      old = cur;
      fadeT0 = t;
    } else old = drop(cur);
    cur = next;
    next = null;
  }
  paintSeen(w, cur, v);
  c.setTransform(1, 0, 0, 1, 0, 0);
  const fade = Math.min(1, (t - fadeT0) / 2);
  if (old && fade < 1) {
    paintSeen(w, old, v);
    place(c, old, v, 1);
    place(c, cur, v, fade);
  } else {
    old = drop(old);
    place(c, cur, v, 1);
  }
  c.setTransform(v.k, 0, 0, v.k, -v.x0 * v.k, -v.y0 * v.k);
  later();
}

// ---- the composer: the ground over a rect, in world units

const TILE: Record<string, string> = { meadow: 'tile-grass', swamp: 'tile-swamp', volcano: 'tile-volcano', tundra: 'tile-tundra' };
const patterns = new Map<string, CanvasPattern>();
const tiled = (c: Ctx, name: string): CanvasPattern => {
  let p = patterns.get(name);
  if (!p) patterns.set(name, (p = pattern(c, name)));
  return p;
};

/** Grass over the view with no map: the menu's ground. */
export function grass(c: Ctx, v: Rect): void {
  c.fillStyle = tiled(c, TILE.meadow!);
  c.fillRect(v.x0, v.y0, v.x1 - v.x0, v.y1 - v.y0);
}

/** The outline of a biome region, from its border: swamp (west), volcano (north) or tundra (south). */
function region(c: Ctx, w: World, which: 'swamp' | 'volcano' | 'tundra'): void {
  const e = w.edges;
  c.beginPath();
  if (which === 'swamp') {
    c.moveTo(-50, -50);
    e.swamp.forEach((x, i) => c.lineTo(x, i * e.step));
    c.lineTo(-50, w.h + 50);
  } else {
    const line = which === 'volcano' ? e.volcano : e.tundra;
    const far = which === 'volcano' ? -50 : w.h + 50;
    c.moveTo(-50, far);
    line.forEach((y, i) => c.lineTo(i * e.step, y));
    c.lineTo(w.w + 50, far);
  }
  c.closePath();
}

/** The Titan's Rift in a theme: its ground inside, a trench round it and its ring of standing stones (but where the
 * river runs out). Its glowing ring and runes move, over the chunks. */
function paintRift(c: Ctx, w: World, v: Rect, theme: Theme): void {
  const r = w.rift;
  c.save();
  c.beginPath();
  c.arc(r.x, r.y, r.r, 0, TAU);
  c.clip();
  c.fillStyle = tiled(c, `tile-rift-${theme}`);
  c.fillRect(v.x0, v.y0, v.x1 - v.x0, v.y1 - v.y0);
  if (theme === 'inferno') { // a glow from below, at its dimmest (it brightens over the chunks)
    const g = c.createRadialGradient(r.x, r.y, r.r * 0.2, r.x, r.y, r.r);
    g.addColorStop(0, 'rgba(255,120,30,0.14)');
    g.addColorStop(1, 'rgba(255,60,20,0.05)');
    c.fillStyle = g;
    c.fillRect(v.x0, v.y0, v.x1 - v.x0, v.y1 - v.y0);
  }
  c.restore();
  c.beginPath();
  c.arc(r.x, r.y, r.r, 0, TAU);
  c.lineWidth = 34;
  c.strokeStyle = RIFT_RIM[theme][0];
  c.stroke();
  const st = shapesOf(w).stones;
  for (let i = 0; i < st.length; i += 4) {
    const x = st[i]!;
    const y = st[i + 1]!;
    const a = st[i + 2]!;
    const s = st[i + 3]!;
    if (x < v.x0 - 40 || x > v.x1 + 40 || y < v.y0 - 40 || y > v.y1 + 40) continue;
    c.beginPath();
    c.ellipse(x + 5, y + 7, 16, 11, a, 0, TAU);
    c.fillStyle = 'rgba(20,14,28,0.3)';
    c.fill();
    c.beginPath();
    c.ellipse(x, y, 15, 10, a, 0, TAU);
    c.fillStyle = theme === 'blizzard' ? (s % 2 ? '#c8dce8' : '#e4f0f6') : s % 2 ? '#5a4e6e' : '#6a5c80';
    c.fill();
    c.strokeStyle = '#2a2236';
    c.lineWidth = 3;
    c.stroke();
  }
}

/** The river from the Rift's lake to the sea, sandy banks either side, and the lake: over the land and clipped to it, so
 * it runs into the sea at the shore; the lake's shore goes under the river and its water over it. */
function paintRiver(c: Ctx, w: World, v: Rect, first: number, last: number): void {
  const { pts, half } = w.river;
  if (pts.length < 2) return;
  const lake = w.lake;
  const lakeIn = touches(lake, v, 60);
  if (lakeIn) {
    for (const [grow, fill] of [[28, '#e2cf98'], [12, '#cfb97c']] as const) {
      c.beginPath();
      c.arc(lake.x, lake.y, lake.r + grow, 0, TAU);
      c.fillStyle = fill;
      c.fill();
    }
  }
  c.save();
  c.beginPath(); // the land here: west of the coast
  for (let i = first; i <= last; i++) c.lineTo(w.coast[i]!, i * w.coastStep);
  c.lineTo(v.x0 - 100, last * w.coastStep);
  c.lineTo(v.x0 - 100, first * w.coastStep);
  c.closePath();
  c.clip();
  c.lineCap = 'round';
  c.lineJoin = 'round';
  const course = shapesOf(w).course;
  for (const [width, color] of [[half * 2 + 56, '#e2cf98'], [half * 2 + 22, '#cfb97c'], [half * 2, '#3f9ccb'], [half * 1.1, '#56b0dc']] as const) {
    c.lineWidth = width;
    c.strokeStyle = color;
    c.stroke(course);
  }
  c.restore();
  if (lakeIn) {
    const g = c.createRadialGradient(lake.x, lake.y, lake.r * 0.2, lake.x, lake.y, lake.r);
    g.addColorStop(0, '#1d6a9e');
    g.addColorStop(1, '#3f9ccb');
    c.beginPath();
    c.arc(lake.x, lake.y, lake.r, 0, TAU);
    c.fillStyle = g;
    c.fill();
  }
}

/** The rows of the coast that reach the rect: from `first` to `last`. */
export function coastRows(w: World, v: Rect): [number, number] {
  return [Math.max(0, Math.floor(v.y0 / w.coastStep) - 1), Math.min(w.coast.length - 1, Math.ceil(v.y1 / w.coastStep) + 1)];
}

/** The ground over the rect: past the world's edge, grass, the swamp, volcano and tundra over it, the Rift, the beach,
 * the sea and its islands, the river and lake, the world's border, then ponds and the terrain. */
function paintGround(c: Ctx, w: World, v: Rect, theme: Theme): void {
  const W = w.w;
  const H = w.h;
  c.fillStyle = '#4f7d45';
  if (v.x0 < 0) c.fillRect(v.x0, v.y0, -v.x0, v.y1 - v.y0);
  if (v.x1 > W) c.fillRect(W, v.y0, v.x1 - W, v.y1 - v.y0);
  if (v.y0 < 0) c.fillRect(v.x0, v.y0, v.x1 - v.x0, -v.y0);
  if (v.y1 > H) c.fillRect(v.x0, H, v.x1 - v.x0, v.y1 - H);
  const x0 = Math.max(0, v.x0);
  const y0 = Math.max(0, v.y0);
  const y1 = Math.min(H, v.y1);
  const [first, last] = coastRows(w, v);
  let west = Infinity;
  let east = -Infinity;
  for (let i = first; i <= last; i++) {
    west = Math.min(west, w.coast[i]!);
    east = Math.max(east, w.coast[i]!);
  }
  const landX1 = Math.min(v.x1, W, east + 4);
  if (landX1 > x0) {
    c.fillStyle = tiled(c, TILE.meadow!);
    c.fillRect(x0, y0, landX1 - x0, y1 - y0);
    const e = w.edges;
    for (const which of ['swamp', 'volcano', 'tundra'] as const) {
      const near = which === 'swamp' ? v.x0 < Math.max(...e.swamp) : which === 'volcano' ? v.y0 < Math.max(...e.volcano) : v.y1 > Math.min(...e.tundra);
      if (!near) continue;
      c.save();
      region(c, w, which);
      c.clip();
      c.fillStyle = tiled(c, TILE[which]!);
      c.fillRect(x0, y0, landX1 - x0, y1 - y0);
      c.restore();
      region(c, w, which); // a soft border
      c.strokeStyle = which === 'tundra' ? 'rgba(255,255,255,0.55)' : which === 'volcano' ? 'rgba(40,30,25,0.35)' : 'rgba(50,70,40,0.35)';
      c.lineWidth = 16;
      c.stroke();
    }
    if (touches(w.rift, v, 60)) paintRift(c, w, v, theme);
  }
  if (west - 160 < v.x1) {
    // the beach, two bands of sand west of the waterline, then the sea east of it
    const strip = (from: number, to: number, fill: string | CanvasGradient): void => {
      c.beginPath();
      for (let i = first; i <= last; i++) c.lineTo(w.coast[i]! - from, i * w.coastStep);
      if (to === -Infinity) {
        c.lineTo(W, last * w.coastStep);
        c.lineTo(W, first * w.coastStep);
      } else {
        for (let i = last; i >= first; i--) c.lineTo(w.coast[i]! - to, i * w.coastStep);
      }
      c.closePath();
      c.fillStyle = fill;
      c.fill();
    };
    strip(130, 40, '#e8d6a2');
    strip(40, 0, '#d8c287');
    const deep = c.createLinearGradient(Math.min(...w.coast), 0, W, 0);
    deep.addColorStop(0, '#6cc2dc');
    deep.addColorStop(0.25, '#3c93c0');
    deep.addColorStop(1, '#1d5f8f');
    strip(0, -Infinity, deep);
    for (const i of inView(w.islands, v, 160)) {
      const isl = w.islands[i]!;
      for (const [grow, fill] of [[110, 'rgba(255,255,255,0.35)'], [70, '#e8d6a2'], [40, '#d8c287'], [0, '']] as const) {
        c.beginPath();
        c.arc(isl.x, isl.y, isl.r + grow, 0, TAU);
        if (fill) {
          c.fillStyle = fill;
          c.fill();
        } else {
          c.save();
          c.clip();
          c.fillStyle = tiled(c, TILE.meadow!);
          c.fillRect(isl.x - isl.r, isl.y - isl.r, isl.r * 2, isl.r * 2);
          c.restore();
        }
      }
    }
    c.strokeStyle = 'rgba(255,255,255,0.75)'; // the waterline
    c.lineWidth = 4;
    c.beginPath();
    for (let i = first; i <= last; i++) c.lineTo(w.coast[i]! + 2, i * w.coastStep);
    c.stroke();
  }
  paintRiver(c, w, v, first, last);
  paintBorder(c, w, v);
  paintPonds(c, w, v);
  paintTerrain(c, w, v);
}

/** The world's dashed border, 9 units out: only the part of the side the rect reaches (dashing the whole border is the
 * cost of a long path), in the dashes' phase along the border; near a corner, all of it. */
function paintBorder(c: Ctx, w: World, v: Rect): void {
  const E = 10; // the border's half width, and a unit
  const R = w.w + 9;
  const B = w.h + 9;
  const top = v.y0 < -9 + E && v.y1 > -9 - E;
  const right = v.x1 > R - E && v.x0 < R + E;
  const bottom = v.y1 > B - E && v.y0 < B + E;
  const left = v.x0 < -9 + E && v.x1 > -9 - E;
  const sides = +top + +right + +bottom + +left;
  if (!sides) return;
  const pw = R + 9;
  const ph = B + 9;
  c.strokeStyle = '#3f6b37';
  c.lineWidth = 18;
  c.setLineDash([26, 18]);
  c.beginPath();
  if (sides > 1) c.rect(-9, -9, pw, ph);
  else if (top || bottom) {
    const a = Math.max(-9, v.x0 - E);
    const b = Math.min(R, v.x1 + E);
    c.lineDashOffset = top ? a + 9 : pw + ph + R - b;
    c.moveTo(top ? a : b, top ? -9 : B);
    c.lineTo(top ? b : a, top ? -9 : B);
  } else {
    const a = Math.max(-9, v.y0 - E);
    const b = Math.min(B, v.y1 + E);
    c.lineDashOffset = right ? pw + a + 9 : 2 * pw + ph + B - b;
    c.moveTo(right ? R : -9, right ? a : b);
    c.lineTo(right ? R : -9, right ? b : a);
  }
  c.stroke();
  c.setLineDash([]);
  c.lineDashOffset = 0;
}

function paintPonds(c: Ctx, w: World, v: Rect): void {
  for (const i of inView(w.ponds, v, 30)) {
    const p = w.ponds[i]!;
    const murky = biomeOf(w, p) === 'swamp';
    c.beginPath();
    c.arc(p.x, p.y, p.r + 12, 0, TAU);
    c.fillStyle = murky ? '#7a6e48' : '#d8c891';
    c.fill();
    const g = c.createRadialGradient(p.x - p.r * 0.2, p.y - p.r * 0.2, p.r * 0.1, p.x, p.y, p.r);
    g.addColorStop(0, murky ? '#7a9a6a' : '#79c3e0');
    g.addColorStop(1, murky ? '#3e5a40' : '#3f90bd');
    c.beginPath();
    c.arc(p.x, p.y, p.r, 0, TAU);
    c.fillStyle = g;
    c.fill();
    const rnd = seeded(1000 + i);
    for (let k = 0; k < 4; k++) { // lily pads, some in flower
      const a = rnd() * TAU;
      const d = p.r * (0.45 + rnd() * 0.4);
      const x = p.x + Math.cos(a) * d;
      const y = p.y + Math.sin(a) * d;
      const r = 12 + rnd() * 10;
      const notch = rnd() * TAU;
      c.beginPath();
      c.moveTo(x, y);
      c.arc(x, y, r, notch + 0.5, notch + TAU - 0.1);
      c.closePath();
      c.fillStyle = '#5aa04a';
      c.fill();
      if (rnd() < 0.5) {
        c.beginPath();
        c.arc(x + 3, y - 3, 4, 0, TAU);
        c.fillStyle = '#f6c5dc';
        c.fill();
      }
    }
  }
}

/** A lumpy outline round p: n + 1 points at p.r times (base + a sway of `sway` + up to `jitter` at random). */
function lumpy(c: Ctx, p: Circle, n: number, base: number, sway: number, jitter: number, i: number, rnd: () => number): void {
  c.beginPath();
  for (let k = 0; k <= n; k++) {
    const a = (k / n) * TAU;
    const r = p.r * (base + Math.sin(a * 3 + i) * sway + rnd() * jitter);
    c.lineTo(p.x + Math.cos(a) * r, p.y + Math.sin(a) * r);
  }
  c.closePath();
}

const ROCK_LOOK: Record<string, [string, string, string, string]> = {
  // fill, edge, top, cracks
  meadow: ['#9a958a', '#5e5a52', '#b5b0a4', '#7d786e'],
  swamp: ['#7a8a6a', '#4a5a3e', '#8e9e7c', '#5a7a3a'],
  volcano: ['#2e2834', '#15121a', '#463e50', '#8a7aa0'],
  tundra: ['#9aa4ac', '#5a646c', '#c8d0d6', '#7a848c'],
  ocean: ['#9a958a', '#5e5a52', '#b5b0a4', '#7d786e'],
  rift: ['#4a3e5e', '#241c30', '#66587e', '#e8b84a'],
};

/** Lava's crust and halo and its middle at its dimmest, tar pits, ice sheets, crags and reefs, and the still parts of
 * the places food grows; what moves on them (lava's glow, crust and bubbles, tar's bubbles, ...) is scene.ts's. */
function paintTerrain(c: Ctx, w: World, v: Rect): void {
  for (const i of inView(w.lava, v, 40, 1.22)) {
    const p = w.lava[i]!;
    const halo = c.createRadialGradient(p.x, p.y, p.r * 0.9, p.x, p.y, p.r * 1.22);
    halo.addColorStop(0, 'rgba(255,110,30,0.55)');
    halo.addColorStop(1, 'rgba(255,110,30,0)');
    c.beginPath();
    c.arc(p.x, p.y, p.r * 1.22, 0, TAU);
    c.fillStyle = halo;
    c.fill();
    lumpy(c, p, 22, 0.95, 0.04, 0.04, i, seeded(1500 + i));
    c.fillStyle = '#2a1a14';
    c.fill();
    const g = c.createRadialGradient(p.x, p.y, p.r * 0.1, p.x, p.y, p.r * 0.85);
    g.addColorStop(0, 'rgb(255,210,80)');
    g.addColorStop(0.55, '#ff7a1a');
    g.addColorStop(1, '#b8340e');
    c.beginPath();
    c.arc(p.x, p.y, p.r * 0.84, 0, TAU);
    c.fillStyle = g;
    c.fill();
  }
  for (const i of inView(w.ice, v, 20, 1.1)) paintIce(c, w.ice[i]!, i);
  for (const i of inView(w.tar, v, 20)) {
    const p = w.tar[i]!;
    lumpy(c, p, 24, 0.92, 0.05, 0.04, i, seeded(300 + i));
    c.fillStyle = '#2a2018';
    c.fill();
    c.strokeStyle = '#6b5a3a';
    c.lineWidth = 8;
    c.stroke();
    c.beginPath();
    c.ellipse(p.x - p.r * 0.25, p.y - p.r * 0.3, p.r * 0.35, p.r * 0.12, -0.4, 0, TAU);
    c.fillStyle = 'rgba(255,255,255,0.08)';
    c.fill();
  }
  for (const i of inView(w.rocks, v, 30, 1.1)) paintCrag(c, w, w.rocks[i]!, i, false);
  for (const i of inView(w.reefs, v, 30, 1.1)) paintCrag(c, w, w.reefs[i]!, i, true);
  for (const i of inView(w.sources, v, 20, 1.5)) {
    const s = w.sources[i]!;
    if (s.kind === 'tree') { // its shadow; its crown sways over the chunks
      c.beginPath();
      c.arc(s.x + 8, s.y + 10, s.r * 1.1, 0, TAU);
      c.fillStyle = 'rgba(20,50,20,0.2)';
      c.fill();
    } else if (s.kind !== 'lilies' && s.kind !== 'crystal') put(c, cell(`source:${s.kind}`), s.x, s.y, s.r / SOURCE_R[s.kind]!);
  }
}

/** The radius each place food grows was baked at. */
export const SOURCE_R: Record<string, number> = bakeData.source.r;

/** An ice sheet: pale and glassy, with cracks. */
function paintIce(c: Ctx, p: Circle, i: number): void {
  const rnd = seeded(1700 + i);
  c.beginPath();
  for (let k = 0; k <= 18; k++) {
    const a = (k / 18) * TAU;
    const r = p.r * (0.92 + rnd() * 0.1);
    c.lineTo(p.x + Math.cos(a) * r, p.y + Math.sin(a) * r);
  }
  c.closePath();
  c.fillStyle = 'rgba(196,232,250,0.9)';
  c.fill();
  c.strokeStyle = '#9ccae4';
  c.lineWidth = 5;
  c.stroke();
  c.strokeStyle = 'rgba(255,255,255,0.8)';
  c.lineWidth = 6;
  c.lineCap = 'round';
  for (let k = 0; k < 3; k++) { // shine
    const x = p.x - p.r * 0.4 + rnd() * p.r * 0.5;
    const y = p.y - p.r * 0.4 + rnd() * p.r * 0.5;
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(x + p.r * 0.25, y - p.r * 0.12);
    c.stroke();
  }
  c.strokeStyle = '#a8d0e8';
  c.lineWidth = 2;
  for (let k = 0; k < 4; k++) { // cracks
    let x = p.x + (rnd() - 0.5) * p.r;
    let y = p.y + (rnd() - 0.5) * p.r;
    c.beginPath();
    c.moveTo(x, y);
    for (let n = 0; n < 3; n++) {
      x += (rnd() - 0.5) * p.r * 0.4;
      y += (rnd() - 0.5) * p.r * 0.4;
      c.lineTo(x, y);
    }
    c.stroke();
  }
}

/** A crag on land or a reef at sea: a lumpy outline, a flat top, and cracks or coral. */
function paintCrag(c: Ctx, w: World, k: Circle, i: number, sea: boolean): void {
  const rnd = seeded((sea ? 700 : 500) + i);
  c.beginPath();
  c.ellipse(k.x + 10, k.y + 14, k.r * 1.02, k.r * 0.95, 0, 0, TAU);
  c.fillStyle = sea ? 'rgba(10,40,70,0.25)' : 'rgba(20,40,20,0.25)';
  c.fill();
  c.beginPath();
  for (let n = 0; n <= 16; n++) {
    const a = (n / 16) * TAU;
    const r = k.r * (0.9 + rnd() * 0.12);
    c.lineTo(k.x + Math.cos(a) * r, k.y + Math.sin(a) * r);
  }
  c.closePath();
  const biome = biomeOf(w, k);
  const look = ROCK_LOOK[biome] ?? ROCK_LOOK.meadow!;
  c.fillStyle = sea ? '#e07a6a' : look[0];
  c.fill();
  c.strokeStyle = sea ? '#9a4038' : look[1];
  c.lineWidth = 4;
  c.stroke();
  c.beginPath();
  c.arc(k.x - k.r * 0.12, k.y - k.r * 0.12, k.r * 0.68, 0, TAU);
  c.fillStyle = sea ? '#f0a08a' : look[2];
  c.fill();
  if (!sea && biome === 'tundra') { // a cap of snow
    c.beginPath();
    c.ellipse(k.x - k.r * 0.2, k.y - k.r * 0.25, k.r * 0.5, k.r * 0.32, -0.3, 0, TAU);
    c.fillStyle = '#f6fafc';
    c.fill();
  }
  if (!sea && biome === 'volcano') { // a glassy gleam
    c.beginPath();
    c.ellipse(k.x - k.r * 0.25, k.y - k.r * 0.3, k.r * 0.28, k.r * 0.08, -0.5, 0, TAU);
    c.fillStyle = 'rgba(200,180,255,0.45)';
    c.fill();
  }
  if (sea) {
    for (let n = 0; n < 9; n++) {
      const a = rnd() * TAU;
      const d = rnd() * k.r * 0.7;
      c.beginPath();
      c.arc(k.x + Math.cos(a) * d, k.y + Math.sin(a) * d, 5 + rnd() * 6, 0, TAU);
      c.fillStyle = ['#f6c26a', '#c86ad0', '#fff0e0'][n % 3]!;
      c.fill();
    }
  } else {
    c.strokeStyle = look[3];
    c.lineWidth = 2.5;
    for (let n = 0; n < 3; n++) {
      const a = rnd() * TAU;
      c.beginPath();
      c.moveTo(k.x + Math.cos(a) * k.r * 0.15, k.y + Math.sin(a) * k.r * 0.15);
      c.lineTo(k.x + Math.cos(a + 0.3) * k.r * 0.5, k.y + Math.sin(a + 0.3) * k.r * 0.5);
      c.lineTo(k.x + Math.cos(a) * k.r * 0.75, k.y + Math.sin(a) * k.r * 0.75);
      c.stroke();
    }
  }
}
