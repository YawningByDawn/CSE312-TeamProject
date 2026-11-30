// The creatures: baked parts placed along their rigs. Every picture is a cell of the creature atlas
// (src/creatures/, written by scripts/bake/bake.cjs from the painters in scripts/bake/); each species is a tree of
// parts (Node) its bake recorded, and a frame only places cells: a setTransform and a drawImage each, no path.
// The light comes from the top left of the screen whichever way a creature faces: a lit cell has an overlay for each of
// LIGHTS directions in its own frame, white toward the light and dark away from it with a gloss on its big round parts,
// and the one nearest the light's direction there is laid over it. A creature that can eat mine, or that mine can eat,
// is ringed: under its parts lie their silhouettes, grown and in the ring's colour.

import { image } from './art';
import { along, blinking, LIGHTS, onBody, plant, type Rig, serpentLine, TAU } from './rig';
import atlasUrl from './creatures/creatures.png';
import manifest from './creatures/creatures.json';

/** A cell of the atlas: its rect in the picture, px a unit of the creature's radius, and its origin in the rect. */
export type Cell = [x: number, y: number, w: number, h: number, k: number, ax: number, ay: number];

/** A part moving on a sine, s = sin(t w + ph) (base + mvk mv): turned rot s radians about `at`, slid (dx, dy) s, its y
 * scaled about `at` by sy0 + sy s and its alpha al0 + al s. Unset terms are 0, base 1, sy0 and al0 1. */
export interface Move {
  at: [number, number];
  w: number;
  ph?: number;
  base?: number;
  mvk?: number;
  rot?: number;
  dx?: number;
  dy?: number;
  sy0?: number;
  sy?: number;
  al0?: number;
  al?: number;
}

/** A species' part tree, in the order its parts are laid. */
export type Node =
  /** A cell, in the frame of the nodes round it; b: the cell laid over it while the creature blinks. A lit cell has
   * LIGHTS overlays `c/l<d>`; its silhouettes for the rings are `c/r` and `c/g`. */
  | { c: string; b?: string }
  /** A part moving on a sine; fy: mirrored across y = 0. */
  | { m: Move; n: Node[]; fy?: 1 }
  /** Moments of a loop of w rad/s at phase ph, picked by the creature's clock; with rest, n[0] is shown standing. */
  | { f: [w: number, ph: number, rest: 0 | 1]; n: Node[][] }
  /** A part bending with the chain, u radii of it behind the hip: n[k] is its bend k step radians, mirrored the other
   * way; it waves on its own by wig radians at w rad/s and phase ph. */
  | { bend: [u: number, step: number, wig: number, w: number, ph: number]; n: Node[][] }
  /** Feet, each cell c, planted (src/rig.ts plant) or pattering at rate, amp radii, each at its phase. */
  | { feet: { at: number[]; reach: number; wait: number[]; rate: number; amp: number; ph: number[] }; c: string }
  /** A serpent's body from `from` to `to` in n pieces: a ribbon w thick at its head, in fill and stroke, the cells of
   * what lies along each piece, then its head. */
  | { snake: [from: number, to: number, amp: number, n: number]; body: [w: number, fill: string, stroke: string]; segs: string[]; head: Node[] }
  /** Parts set at local x on a serpent's body. */
  | { on: number; n: Node[] };

export interface Manifest {
  file: string;
  cells: Record<string, Cell>;
  species: Record<string, { color: string; parts: Node[] }>;
  shadow: string;
}

/** Where the light comes from on the screen: the top left. */
const LIGHT = Math.atan2(-0.8, -0.55);

const M = manifest as unknown as Manifest;
// decoded off the main thread, before the page shows a creature: everything that draws one imports this module
const atlas = await image(atlasUrl);

/** The main colour of each species, for its sparks when it is eaten. */
export const BODY_COLOR: Record<string, string> = Object.fromEntries(Object.entries(M.species).map(([k, v]) => [k, v.color]));

// ---- the frame's list of placements, kept between creatures

const MAX = 512;
const cells: Cell[] = [];
const rings: (Cell | undefined)[] = [];
const mats = new Float64Array(MAX * 6);
const alphas = new Float64Array(MAX);
let count = 0;

/** The transform stack while a creature's parts are walked: 6 numbers a level, a b c d e f as setTransform takes them. */
const stack = new Float64Array(64 * 6);
let top = 0;

function push(): void {
  stack.copyWithin((top + 1) * 6, top * 6, top * 6 + 6);
  top++;
}

/** The top of the stack times (a b c d e f). */
function mul(a: number, b: number, c: number, d: number, e: number, f: number): void {
  const o = top * 6;
  const A = stack[o]!, B = stack[o + 1]!, C = stack[o + 2]!, D = stack[o + 3]!, E = stack[o + 4]!, F = stack[o + 5]!;
  stack[o] = A * a + C * b;
  stack[o + 1] = B * a + D * b;
  stack[o + 2] = A * c + C * d;
  stack[o + 3] = B * c + D * d;
  stack[o + 4] = A * e + C * f + E;
  stack[o + 5] = B * e + D * f + F;
}

const move = (x: number, y: number): void => mul(1, 0, 0, 1, x, y);
const turn = (r: number): void => mul(Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0);

/** A cell's pictures: itself, its light overlays by direction (a lit cell's) and its silhouettes for the rings. */
interface Art {
  c: Cell;
  l: (Cell | undefined)[] | null;
  r: Cell | undefined;
  g: Cell | undefined;
}
const ART = new Map<string, Art>();
for (const [name, c] of Object.entries(M.cells)) {
  if (name.includes('/')) continue;
  const l = Array.from({ length: LIGHTS }, (_, d) => M.cells[`${name}/l${d}`]);
  ART.set(name, { c, l: l.some(Boolean) ? l : null, r: M.cells[`${name}/r`], g: M.cells[`${name}/g`] });
}

const LX = Math.cos(LIGHT);
const LY = Math.sin(LIGHT);

/** The overlay of a lit cell for the light's direction in the frame on top of the stack. */
function lightCell(l: (Cell | undefined)[]): Cell | undefined {
  const o = top * 6;
  const a = stack[o]!, b = stack[o + 1]!, c = stack[o + 2]!, d = stack[o + 3]!;
  const det = a * d - b * c;
  const dir = Math.atan2((-b * LX + a * LY) / det, (d * LX - c * LY) / det); // the light, in the frame
  return l[((Math.round((dir / TAU) * LIGHTS) % LIGHTS) + LIGHTS) % LIGHTS];
}

/** This creature's serpent body, placed as the cell RIBBON: its line (src/rig.ts serpentLine) and its points' headings,
 * its look, the light's direction in its frame and its ring's grown width, in its own units. */
const RIBBON: Cell = [0, 0, 0, 0, 1, 0, 0];
const rib = { a: new Float64Array(32), n: 0, w: 0, fill: '', stroke: '', lx: 0, ly: 0, grow: 0 };
const RING_COLOR: Record<string, string> = { r: '#ff3b30', g: '#3ddc57' }; // as the bake's silhouettes (scripts/bake/creatures.ts)
const RING_GROW = 3.5 / 0.8; // the silhouettes' growth, world units: RING css px at the view scale RING_AT

/** Continues the path along the ribbon's edge `side(i)` across its line, i from i0 to i1, smoothly: a curve through
 * each midpoint, bent at each point. */
function edge(c: CanvasRenderingContext2D, side: (i: number) => number, i0: number, i1: number): void {
  const x = (i: number): number => line[i * 2]! - Math.sin(rib.a[i]!) * side(i);
  const y = (i: number): number => line[i * 2 + 1]! + Math.cos(rib.a[i]!) * side(i);
  const s = Math.sign(i1 - i0);
  c.lineTo(x(i0), y(i0));
  for (let i = i0 + s; i !== i1; i += s) c.quadraticCurveTo(x(i), y(i), (x(i) + x(i + s)) / 2, (y(i) + y(i + s)) / 2);
  c.lineTo(x(i1), y(i1));
}

/** The ribbon `half(i)` either side of a middle pushed `mid(i)` across the line, its tail end rounded, as the path. */
function ribbonPath(c: CanvasRenderingContext2D, mid: (i: number) => number, half: (i: number) => number): void {
  const n = rib.n;
  c.beginPath();
  edge(c, (i) => mid(i) + half(i), 0, n);
  edge(c, (i) => mid(i) - half(i), n, 0);
  const a = rib.a[0]!;
  c.arc(line[0]! - Math.sin(a) * mid(0), line[1]! + Math.cos(a) * mid(0), half(0), a - Math.PI / 2, a + Math.PI / 2, true);
  c.closePath();
}

/** Draws the serpent body under the transform `at` (6 numbers in mats): its ring, or itself and its sheen. */
function ribbon(c: CanvasRenderingContext2D, at: number, ringKey: string): void {
  const n = rib.n;
  const half = (i: number): number => rib.w * (0.19 + (0.31 * i) / n);
  c.save();
  c.setTransform(mats[at]!, mats[at + 1]!, mats[at + 2]!, mats[at + 3]!, mats[at + 4]!, mats[at + 5]!);
  c.lineCap = 'round';
  c.lineJoin = 'round';
  ribbonPath(c, () => 0, half);
  if (ringKey) {
    c.strokeStyle = RING_COLOR[ringKey]!;
    c.lineWidth = rib.grow * 2;
    c.stroke();
  } else {
    c.fillStyle = rib.fill;
    c.fill();
    c.strokeStyle = rib.stroke;
    c.lineWidth = 0.08;
    c.stroke();
    ribbonPath(c, (i) => (Math.cos(rib.a[i]!) * rib.ly - Math.sin(rib.a[i]!) * rib.lx) * half(i) * 0.45, (i) => half(i) * 0.22);
    c.fillStyle = 'rgba(255,255,255,0.16)';
    c.fill();
  }
  c.restore();
}

let ring = ''; // the rings' colour key this creature ('r' or 'g'), or ''
let lit = false; // whether this creature takes its light: not when too small to see it
let alpha = 1;

/** Places a cell at the top of the stack; `art` rings it. */
function place(cell: Cell | undefined, art?: Art): void {
  if (!cell || count === MAX) return;
  cells[count] = cell;
  rings[count] = art && ring ? (ring === 'r' ? art.r : art.g) : undefined;
  const o = top * 6;
  const m = count * 6;
  for (let i = 0; i < 6; i++) mats[m + i] = stack[o + i]!;
  alphas[count] = alpha;
  count++;
}

/** Places a cell and, with the creature lit, its light. */
function placeArt(name: string, lights: boolean): void {
  const art = ART.get(name);
  if (!art) return;
  place(art.c, art);
  if (lights && lit && art.l) place(lightCell(art.l));
}

/** Where the creature being placed is, and its clock. */
let T = 0;
let MV = 0;
let RIG: Rig | null = null;
const foot = { x: 0, y: 0, lift: 0 };
const line = new Float64Array(64);
let body: [number, number, number] | null = null; // the onBody frame the parts are in, and its local x
let bodyX = 0;

const osc = (w: number, ph = 0): number => Math.sin(T * w + ph);

function walk(nodes: Node[]): void {
  for (const n of nodes) {
    if ('c' in n && !('feet' in n)) {
      placeArt(n.c, true);
      if (n.b && blinking(T)) place(M.cells[n.b]);
    } else if ('m' in n) {
      const m = n.m;
      const s = osc(m.w, m.ph) * ((m.base ?? 1) + (m.mvk ?? 0) * MV);
      push();
      const was = alpha;
      move((m.dx ?? 0) * s + m.at[0], (m.dy ?? 0) * s + m.at[1]);
      if (m.rot) turn(m.rot * s);
      mul(1, 0, 0, (m.sy0 ?? 1) + (m.sy ?? 0) * s, 0, 0);
      move(-m.at[0], -m.at[1]);
      if (n.fy) mul(1, 0, 0, -1, 0, 0);
      if (m.al0 !== undefined) alpha *= m.al0 + (m.al ?? 0) * s;
      walk(n.n);
      alpha = was;
      top--;
    } else if ('f' in n) {
      const [w, ph, rest] = n.f;
      const loop = n.n.length - rest;
      const k = rest && MV < 0.2 ? 0 : rest + Math.floor((((T * w + ph) / TAU) % 1 + 1) % 1 * loop) % loop;
      walk(n.n[k]!);
    } else if ('bend' in n) {
      const [u, step, wig, w, ph] = n.bend;
      let b = RIG ? along(RIG, u).a - Math.PI : 0;
      b = Math.atan2(Math.sin(b), Math.cos(b)) + wig * (1 + MV) * osc(w, ph);
      const k = Math.min(n.n.length - 1, Math.round(Math.abs(b) / step));
      if (b < 0) {
        push();
        mul(1, 0, 0, -1, 0, 0);
        walk(n.n[k]!);
        top--;
      } else walk(n.n[k]!);
    } else if ('feet' in n) {
      const f = n.feet;
      const base = RIG ? RIG.next : 0;
      for (let j = 0; j < f.wait.length; j++) {
        const ix = f.at[j * 2]!;
        const iy = f.at[j * 2 + 1]!;
        if (RIG) plant(RIG, RIG.next++, ix, iy, f.reach, base, f.wait[j]!, body, bodyX, foot);
        else {
          foot.x = ix + osc(f.rate, f.ph[j]) * f.amp * MV;
          foot.y = iy;
          foot.lift = 0;
        }
        const g = 1 + foot.lift * 0.3;
        push();
        mul(g, 0, 0, g, foot.x, foot.y);
        placeArt(n.c, false);
        top--;
      }
    } else if ('snake' in n) {
      const [from, to, amp, segs] = n.snake;
      serpentLine(RIG, T, MV, from, to, amp, segs, line);
      for (let i = 0; i <= segs; i++) {
        const j = Math.max(0, i - 1);
        const k = Math.min(segs, i + 1);
        rib.a[i] = Math.atan2(line[k * 2 + 1]! - line[j * 2 + 1]!, line[k * 2]! - line[j * 2]!);
      }
      const o = top * 6;
      const a = stack[o]!, b = stack[o + 1]!, c = stack[o + 2]!, d = stack[o + 3]!;
      const det = a * d - b * c;
      const dir = Math.atan2((-b * LX + a * LY) / det, (d * LX - c * LY) / det); // the light, in its frame
      [rib.w, rib.fill, rib.stroke] = n.body;
      Object.assign(rib, { n: segs, lx: Math.cos(dir), ly: Math.sin(dir) });
      place(RIBBON);
      const nominal = (to - from) / segs;
      for (let i = 0; i < n.segs.length; i++) {
        const x0 = line[i * 2]!;
        const y0 = line[i * 2 + 1]!;
        const dx = line[i * 2 + 2]! - x0;
        const dy = line[i * 2 + 3]! - y0;
        const len = Math.hypot(dx, dy);
        push();
        move(x0, y0);
        mul(dx / nominal, dy / nominal, -dy / len, dx / len, 0, 0);
        move(-(from + nominal * i), 0); // a cell is anchored at the creature's origin: its piece back to the piece's start
        placeArt(n.segs[i]!, false);
        top--;
      }
      const hx = line[segs * 2]!;
      const hy = line[segs * 2 + 1]!;
      push();
      move(hx, hy);
      turn(Math.atan2(hy - line[segs * 2 - 1]!, hx - line[segs * 2 - 2]!));
      walk(n.head);
      top--;
    } else if ('on' in n) {
      const at = onBody(RIG, n.on);
      push();
      move(at[0], at[1]);
      turn(at[2]);
      move(-n.on, 0);
      const was = body;
      const wasX = bodyX;
      body = RIG ? at : null;
      bodyX = n.on;
      walk(n.n);
      body = was;
      bodyX = wasX;
      top--;
    }
  }
}

/** Lays the placements on c: the rings first, then the parts. */
function lay(c: CanvasRenderingContext2D, stone: string): void {
  const a0 = c.globalAlpha;
  let al = a0;
  const setAlpha = (v: number): void => {
    if (v !== al) c.globalAlpha = al = v;
  };
  const draw = (cell: Cell, i: number): void => {
    const o = i * 6;
    const k = cell[4];
    c.setTransform(mats[o]! / k, mats[o + 1]! / k, mats[o + 2]! / k, mats[o + 3]! / k,
      mats[o + 4]! - (mats[o]! * cell[5] + mats[o + 2]! * cell[6]) / k, mats[o + 5]! - (mats[o + 1]! * cell[5] + mats[o + 3]! * cell[6]) / k);
    c.drawImage(atlas, cell[0], cell[1], cell[2], cell[3], 0, 0, cell[2], cell[3]);
  };
  if (ring) {
    for (let i = 0; i < count; i++) {
      if (cells[i] === RIBBON) {
        setAlpha(a0 * alphas[i]! * 0.95);
        ribbon(c, i * 6, ring);
        continue;
      }
      const r = rings[i];
      if (!r) continue;
      setAlpha(a0 * alphas[i]! * 0.95);
      draw(r, i);
    }
  }
  if (stone) c.filter = stone;
  for (let i = 0; i < count; i++) {
    setAlpha(a0 * alphas[i]!);
    if (cells[i] === RIBBON) ribbon(c, i * 6, '');
    else draw(cells[i]!, i);
  }
  if (stone) c.filter = 'none';
  setAlpha(a0);
}

/** A uniform world transform: device px a world px, and where the world's origin lies. */
export interface World {
  k: number;
  e: number;
  f: number;
}

const DEFAULT = Object.values(M.species)[0]!;

/** Draws the species named `name` at x, y with radius r, facing angle a, on c under `world` (else c's own transform,
 * which it is left with). With a rig (kept by the view) its tail and body follow where it has been and its feet stay
 * planted; it breathes and blinks. `ringKey` rings it ('r' red, 'g' green); `stone` is a filter for its body. */
export function drawAnimal(c: CanvasRenderingContext2D, name: string, x: number, y: number, r: number, a: number, t: number, mv: number, stretch = 1, rig: Rig | null = null, ringKey = '', stone = '', world?: World): void {
  const breath = rig ? Math.sin(t * 2.4) * 0.02 * (1 - mv * 0.6) : 0;
  const kx = r * stretch * (1 + breath * 0.4);
  const ky = (r / Math.sqrt(stretch)) * (1 + breath);
  let wk: number, we: number, wf: number, wb = 0, wc = 0, wd: number;
  if (world) {
    wk = wd = world.k;
    we = world.e;
    wf = world.f;
  } else {
    const m = c.getTransform();
    [wk, wb, wc, wd, we, wf] = [m.a, m.b, m.c, m.d, m.e, m.f];
  }
  top = 0;
  stack[0] = wk;
  stack[1] = wb;
  stack[2] = wc;
  stack[3] = wd;
  stack[4] = we;
  stack[5] = wf;
  move(x, y);
  turn(a);
  mul(kx, 0, 0, ky, 0, 0);
  if (rig) {
    rig.x = x;
    rig.y = y;
    rig.a = a;
    rig.r = r;
    rig.kx = kx;
    rig.ky = ky;
    rig.next = 0;
  }
  T = t;
  MV = mv;
  RIG = rig;
  ring = ringKey;
  lit = Math.hypot(stack[0]!, stack[1]!) >= 9; // too small to see its light: keep it cheap
  alpha = 1;
  rib.grow = RING_GROW / r;
  count = 0;
  body = null;
  walk((M.species[name] ?? DEFAULT).parts);
  // mipmapped, so cells drawn far smaller than baked stay smooth; a context keeps it until its canvas is resized
  if (c.imageSmoothingQuality !== 'medium') c.imageSmoothingQuality = 'medium';
  lay(c, stone);
  c.setTransform(wk, wb, wc, wd, we, wf);
}

/** The soft shadow under a creature, laid before it. It leaves c's transform set to it. */
export function drawShadow(c: CanvasRenderingContext2D, x: number, y: number, r: number, world: World): void {
  const cell = M.cells[M.shadow]!;
  const k = cell[4];
  c.setTransform((world.k * r * 1.08) / k, 0, 0, (world.k * r * 0.96) / k, world.k * (x + r * 0.12) + world.e - (world.k * r * 1.08 * cell[5]) / k,
    world.k * (y + r * 0.2) + world.f - (world.k * r * 0.96 * cell[6]) / k);
  c.drawImage(atlas, cell[0], cell[1], cell[2], cell[3], 0, 0, cell[2], cell[3]);
}

