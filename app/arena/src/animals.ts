// The creatures: baked parts placed along their rigs. Every picture is a cell of the creature atlas
// (src/creatures/, written by scripts/bake/creatures.cjs from the painters in scripts/bake/); each species is a tree of
// parts (Node) its bake recorded, and a frame only places cells: a setTransform and a drawImage each, no path.
// The light comes from the top left of the screen whichever way a creature faces: a lit cell has an overlay for each of
// LIGHTS directions in its own frame, white toward the light and dark away from it with a gloss on its big round parts,
// and the one nearest the light's direction there is laid over it. A creature that can eat mine, or that mine can eat,
// is ringed: under its parts lie their silhouettes, grown and in the ring's colour.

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
  /** A cell, in the frame of the nodes round it; l: it has LIGHTS overlays `c/l<d>`; b: the cell laid over it while
   * the creature blinks. Its silhouettes for the rings are `c/r` and `c/g`. */
  | { c: string; l?: 1; b?: string }
  /** A part moving on a sine; fy: mirrored across y = 0. */
  | { m: Move; n: Node[]; fy?: 1 }
  /** Moments of a loop of w rad/s at phase ph, picked by the creature's clock; with rest, n[0] is shown standing. */
  | { f: [w: number, ph: number, rest: 0 | 1]; n: Node[][] }
  /** A part bending with the chain, u radii of it behind the hip: n[k] is its bend k step radians, mirrored the other
   * way; it waves on its own by wig radians at w rad/s and phase ph. */
  | { bend: [u: number, step: number, wig: number, w: number, ph: number]; n: Node[][] }
  /** Feet, each cell c, planted (src/rig.ts plant) or pattering at rate, amp radii, each at its phase. */
  | { feet: { at: number[]; reach: number; wait: number[]; rate: number; amp: number; ph: number[] }; c: string }
  /** A serpent's body from `from` to `to`, its segments' cells (sheen to one side, the middle, the other), then its head. */
  | { snake: [from: number, to: number, amp: number]; segs: string[][]; head: Node[] }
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
const atlas = await createImageBitmap(await (await fetch(atlasUrl)).blob());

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
  const [A, B, C, D, E, F] = [stack[o]!, stack[o + 1]!, stack[o + 2]!, stack[o + 3]!, stack[o + 4]!, stack[o + 5]!];
  stack[o] = A * a + C * b;
  stack[o + 1] = B * a + D * b;
  stack[o + 2] = A * c + C * d;
  stack[o + 3] = B * c + D * d;
  stack[o + 4] = A * e + C * f + E;
  stack[o + 5] = B * e + D * f + F;
}

const move = (x: number, y: number): void => mul(1, 0, 0, 1, x, y);
const turn = (r: number): void => mul(Math.cos(r), Math.sin(r), -Math.sin(r), Math.cos(r), 0, 0);

/** The overlay of a lit cell for the light's direction in the frame on top of the stack. */
function lightCell(name: string): Cell | undefined {
  const o = top * 6;
  const [a, b, c, d] = [stack[o]!, stack[o + 1]!, stack[o + 2]!, stack[o + 3]!];
  const lx = Math.cos(LIGHT);
  const ly = Math.sin(LIGHT);
  const det = a * d - b * c;
  const dir = Math.atan2((-b * lx + a * ly) / det, (d * lx - c * ly) / det); // the light, in the frame
  const k = ((Math.round((dir / TAU) * LIGHTS) % LIGHTS) + LIGHTS) % LIGHTS;
  return M.cells[`${name}/l${k}`];
}

let ring = ''; // the rings' colour key this creature, or ''
let lit = false; // whether this creature takes its light: not when too small to see it
let alpha = 1;

function place(cell: Cell | undefined, outline: boolean, ringName?: string): void {
  if (!cell || count === MAX) return;
  cells[count] = cell;
  rings[count] = outline && ring ? M.cells[`${ringName}/${ring}`] : undefined;
  mats.set(stack.subarray(top * 6, top * 6 + 6), count * 6);
  alphas[count] = alpha;
  count++;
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
      place(M.cells[n.c], true, n.c);
      if (n.l && lit) place(lightCell(n.c), false);
      if (n.b && blinking(T)) place(M.cells[n.b], false);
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
      const cell = M.cells[n.c];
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
        place(cell, true, n.c);
        top--;
      }
    } else if ('snake' in n) {
      const [from, to, amp] = n.snake;
      const segs = n.segs.length;
      serpentLine(RIG, T, MV, from, to, amp, segs, line);
      const nominal = (to - from) / segs;
      const lx = Math.cos(LIGHT);
      const ly = Math.sin(LIGHT);
      for (let i = 0; i < segs; i++) {
        const x0 = line[i * 2]!;
        const y0 = line[i * 2 + 1]!;
        const dx = line[i * 2 + 2]! - x0;
        const dy = line[i * 2 + 3]! - y0;
        const len = Math.hypot(dx, dy);
        push();
        move(x0, y0);
        mul(dx / nominal, dy / nominal, -dy / len, dx / len, 0, 0);
        // the light across the segment, as the world sees it: its sheen on that side
        const o = top * 6;
        const side = (stack[o + 2]! * lx + stack[o + 3]! * ly) / Math.hypot(stack[o + 2]!, stack[o + 3]!);
        const name = n.segs[i]![side < -0.5 ? 0 : side > 0.5 ? 2 : 1]!;
        place(M.cells[name], true, name);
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
      const r = rings[i];
      if (!r) continue;
      setAlpha(a0 * alphas[i]! * 0.95);
      draw(r, i);
    }
  }
  if (stone) c.filter = stone;
  for (let i = 0; i < count; i++) {
    setAlpha(a0 * alphas[i]!);
    draw(cells[i]!, i);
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
  stack.set([wk, wb, wc, wd, we, wf], 0);
  move(x, y);
  turn(a);
  mul(kx, 0, 0, ky, 0, 0);
  if (rig) {
    Object.assign(rig, { x, y, a, r, kx, ky });
    rig.next = 0;
  }
  T = t;
  MV = mv;
  RIG = rig;
  ring = ringKey;
  lit = Math.hypot(stack[0]!, stack[1]!) >= 9; // too small to see its light: keep it cheap
  alpha = 1;
  count = 0;
  body = null;
  walk((M.species[name] ?? DEFAULT).parts);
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

