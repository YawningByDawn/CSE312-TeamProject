// The shapes creatures are painted from: bodies, feet, tails, wings, fins, eyes. Each paints at a radius of 1, facing +x,
// at rest and flat (the light is baked apart, bake.ts). They run only in the bake: a painter's raw canvas calls go into
// the cell being recorded, and each part that moves on its own (a tail bending, planted feet, a wing flapping, a
// serpent's coils) is a node of the species' part tree, its pictures cells of their own, which src/animals.ts places.

import type { Move, Node } from '../../src/animals';
import { HIP, JOINTS, LINK, type Rig, spine as rigSpine, TAU } from '../../src/rig';

export { TAU };
export type Ctx = CanvasRenderingContext2D;
export type Draw = (c: Ctx) => void;

/** What the recorder (bake.ts) gives the shapes. */
export interface Recorder {
  /** Ends the cell being recorded, if any, into the open node list. */
  cut(): void;
  /** Records `draw` as a node list of its own and returns it: its cells in the creature's frame, or with `own` in a
   * frame of their own (a serpent's head: the origin at the head). */
  into(draw: () => void, own?: boolean): Node[];
  /** Adds a node to the open list. */
  add(node: Node): void;
  /** Records the solid ellipse just filled, for its gloss: centre, radii and turn in the cell's frame. */
  gloss(x: number, y: number, rx: number, ry: number, rot: number): void;
  /** Records `draw` as one cell, in the creature's frame with its origin at (ox, 0); returns its name. */
  cell(draw: () => void, ox?: number): string;
}

/** The bake's state: the recorder, whether the eyes are shut (the blink's run) and the rig a bend is painted on. */
export const bake: { rec: Recorder | null; shut: boolean; rig: Rig | null } = { rec: null, shut: false, rig: null };
const rec = (): Recorder => bake.rec!;

// ---- paths and paint

/** The ellipse the current path is, while `on`: one record, set in place. */
const lastEll = { on: false, x: 0, y: 0, rx: 0, ry: 0, rot: 0 };

function setEll(x: number, y: number, rx: number, ry: number, rot: number): void {
  Object.assign(lastEll, { on: true, x, y, rx, ry, rot });
}

/** An ellipse as the current path; given a fill, painted at once (paint). */
export function ell(c: Ctx, x: number, y: number, rx: number, ry: number, rot = 0, fill?: string, stroke?: string): void {
  c.beginPath();
  c.ellipse(x, y, rx, ry, rot, 0, TAU);
  setEll(x, y, rx, ry, rot);
  if (fill !== undefined) paint(c, fill, stroke);
}

/** Fills the current path and strokes it. A big solid ellipse takes a gloss toward the light (bake.ts). */
export function paint(c: Ctx, fill: string, stroke?: string): void {
  c.fillStyle = fill;
  c.fill();
  if (stroke) {
    c.strokeStyle = stroke;
    c.stroke();
  }
  const e = lastEll;
  const glossy = e.on && fill.length === 7 && fill[0] === '#' && e.rx * e.ry >= 0.06;
  e.on = false;
  if (glossy) rec().gloss(e.x, e.y, e.rx, e.ry, e.rot);
}

/** A polygon as the current path; given a fill, painted at once (paint). */
export function poly(c: Ctx, pts: readonly (readonly [number, number])[], fill?: string, stroke?: string): void {
  c.beginPath();
  for (const [i, [x, y]] of pts.entries()) {
    if (i === 0) c.moveTo(x, y);
    else c.lineTo(x, y);
  }
  c.closePath();
  lastEll.on = false;
  if (fill !== undefined) paint(c, fill, stroke);
}

/** A row of teeth down each side of a jaw, from x0 to before x1, each `w` wide every `step`, roots at ±root and tips
 * at ±tip: one path, painted once. */
export function teeth(c: Ctx, x0: number, x1: number, step: number, w: number, root: number, tip: number, fill: string): void {
  c.beginPath();
  for (const s of [-1, 1]) {
    for (let x = x0; x < x1; x += step) {
      c.moveTo(x, s * root);
      c.lineTo(x + w / 2, s * tip);
      c.lineTo(x + w, s * root);
      c.closePath();
    }
  }
  lastEll.on = false;
  paint(c, fill);
}

/** A wavy outline round an ellipse: fur, spines, a mane. */
export function shag(c: Ctx, x: number, y: number, rx: number, ry: number, bumps: number, depth: number, from = 0, to = TAU): void {
  c.beginPath();
  const n = bumps * 2;
  for (let i = 0; i <= n; i++) {
    const a = from + ((to - from) * i) / n;
    const k = i % 2 ? 1 - depth : 1;
    const px = x + Math.cos(a) * rx * k;
    const py = y + Math.sin(a) * ry * k;
    if (i === 0) c.moveTo(px, py);
    else c.lineTo(px, py);
  }
  c.closePath();
  // fur is round too: it takes a gloss like an ellipse would
  if (to - from >= TAU - 0.01) setEll(x, y, rx, ry, 0);
  else lastEll.on = false;
}

/** A serpent's points with the way each faces (toward the head), for laying patterns along its body. */
export function bodyLine(pts: [number, number][]): { x: number; y: number; a: number }[] {
  return pts.map(([x, y], i) => {
    const [ax, ay] = pts[Math.max(0, i - 1)]!;
    const [bx, by] = pts[Math.min(pts.length - 1, i + 1)]!;
    return { x, y, a: Math.atan2(by - ay, bx - ax) };
  });
}

/** A point `side` units across a body line at p. */
export function across(p: { x: number; y: number; a: number }, side: number, ahead = 0): [number, number] {
  return [p.x + Math.cos(p.a) * ahead - Math.sin(p.a) * side, p.y + Math.sin(p.a) * ahead + Math.cos(p.a) * side];
}

// ---- parts that move

/** The link of the chain src/animals.ts reads a bend at, for a part u radii of chain long (src/rig.ts along). */
export const bendLink = (u: number): number => Math.min(Math.max(0, Math.ceil(u / LINK) - 1), JOINTS - 2);

/** A rig whose chain bends at one even rate, its link bendLink(u) turned `b` radians from straight back. */
function arcRig(u: number, b: number): Rig {
  const turn = b / (bendLink(u) + 0.5); // each link turns this much from the one before
  const chain: [number, number][] = [[HIP, 0]];
  for (let i = 0; i < JOINTS - 1; i++) {
    const a = Math.PI + turn * (i + 0.5);
    const [x, y] = chain[i]!;
    chain.push([x + Math.cos(a) * LINK, y + Math.sin(a) * LINK]);
  }
  return { chain, link: LINK, feet: [], next: 0, x: 0, y: 0, a: 0, spin: 0, r: 1, kx: 1, ky: 1, dt: 0, trail: [], travel: 0 };
}

/** The radians between a bend's pictures. */
const BEND_STEP = 0.3;

/** A part that bends with the chain, u radii of it behind the hip: painted at every bend BEND_STEP apart, up to the
 * most the chain can turn by its link bendLink(u) (src/rig.ts BEND); a bend the other way is its mirror. `wig` is how
 * far it waves on its own, radians, at w rad/s and phase ph. Its painter reads the chain through `spine`. */
export function bend(c: Ctx, u: number, draw: () => void, wig = 0, w = 3, ph = 0): void {
  const most = Math.min(2.4, (bendLink(u) + 1) * (Math.PI / 9));
  const n: Node[][] = [];
  for (let k = 0; k * BEND_STEP <= most + 1e-9; k++) {
    bake.rig = arcRig(u, k * BEND_STEP);
    n.push(rec().into(draw));
  }
  bake.rig = null;
  rec().add({ bend: [u, BEND_STEP, wig, w, ph], n });
}

/** A point on the body's line, `back` units behind local x = 0, pushed `side` units across it: straight ahead of the
 * hip, along the bend behind it. */
export const spine = (back: number, side = 0): { x: number; y: number; a: number } => rigSpine(bake.rig, back, side);

/** A tail from x0 back `len`, `w` wide at the root and tapering, bending with the chain; `tip` paints what it ends in,
 * given where it ends. */
export function tail(c: Ctx, x0: number, len: number, w: number, fill: string, stroke: string, tip?: (p: { x: number; y: number; a: number }) => void): void {
  bend(c, HIP - (x0 - len), () => {
    const n = 12;
    const mid: { x: number; y: number; a: number }[] = [];
    for (let i = 0; i <= n; i++) mid.push(spine(-x0 + (len * i) / n));
    const half = (i: number): number => (w / 2) * (1 - (i / n) * 0.9);
    c.beginPath();
    for (let i = 0; i <= n; i++) c.lineTo(mid[i]!.x + Math.sin(mid[i]!.a) * half(i), mid[i]!.y - Math.cos(mid[i]!.a) * half(i));
    for (let i = n; i >= 0; i--) c.lineTo(mid[i]!.x - Math.sin(mid[i]!.a) * half(i), mid[i]!.y + Math.cos(mid[i]!.a) * half(i));
    c.closePath();
    lastEll.on = false;
    paint(c, fill, stroke);
    if (tip) {
      const e = mid[n]!;
      const p = mid[n - 1]!;
      tip({ x: e.x, y: e.y, a: Math.atan2(e.y - p.y, e.x - p.x) });
    }
  }, 0.08 / Math.max(0.5, len));
}

/** A part moving on a sine (src/animals.ts Move), painted at rest in the creature's frame; `fy` paints the mirror of
 * `draw` across y = 0. */
export function swing(c: Ctx, m: Move, draw: () => void, fy = false): void {
  const n = rec().into(draw);
  rec().add(fy ? { m, n, fy: 1 } : { m, n });
}

/** A part painted at n moments of a loop of w rad/s at phase ph: `draw(t)` paints moment t, in full motion. With
 * `rest`, a first picture painted still (`draw(-1)`) shows while the creature stands. */
export function frames(c: Ctx, w: number, n: number, draw: (t: number) => void, ph = 0, rest = false): void {
  const out: Node[][] = [];
  if (rest) out.push(rec().into(() => draw(-1)));
  for (let i = 0; i < n; i++) out.push(rec().into(() => draw(((i + 0.5) / n) * (TAU / w))));
  rec().add({ f: [w, ph, rest ? 1 : 0], n: out });
}

/** Feet, each the same picture, resting at `at` (x, y pairs): planted with a rig, stepping when their resting spot has
 * moved `reach` radii (`wait`: per foot, a bit mask of the feet it waits on), else pattering at `rate`, `amp` radii,
 * each at its phase. */
function placedFeet(at: number[], reach: number, wait: number[], rate: number, amp: number, ph: number[], paintFoot: () => void): void {
  rec().add({ feet: { at, reach, wait, rate, amp, ph }, c: rec().cell(paintFoot) });
}

/** Four feet. With a rig they stay planted and step in a diagonal gait; without one they patter in place. */
export function feet(c: Ctx, x: number, y: number, rx: number, ry: number, fill: string, stroke: string, rate = 9): void {
  // each waits while the other diagonal's feet are in the air
  placedFeet([x, y, x, -y, -x, y, -x, -y], 0.42, [0b0110, 0b1001, 0b1001, 0b0110], rate, 0.14, [0, Math.PI, Math.PI, 0], () => {
    ell(c, 0, 0, rx, ry);
    paint(c, fill, stroke);
  });
}

/** Two big hind feet, for the creatures that walk upright: one steps while the other stands. */
export function stride(c: Ctx, x: number, y: number, rx: number, ry: number, fill: string, stroke: string): void {
  placedFeet([x, -y, x, y], 0.5, [0b10, 0b01], 9, 0.22, [0, Math.PI], () => {
    ell(c, 0, 0, rx, ry);
    paint(c, fill, stroke);
    c.beginPath();
    for (const k of [-1, 0, 1]) {
      c.moveTo(rx * 0.8, k * ry * 0.5);
      c.lineTo(rx * 1.25, k * ry * 0.7);
    }
    c.stroke();
  });
}

// ---- eyes

export function eyes(c: Ctx, x: number, y: number, r: number, fill = '#24170e'): void {
  for (const s of [-1, 1]) {
    if (bake.shut) {
      c.beginPath();
      c.moveTo(x - r, s * y);
      c.lineTo(x + r, s * y);
      c.strokeStyle = fill;
      c.lineWidth = r * 0.5;
      c.stroke();
      continue;
    }
    ell(c, x, s * y, r, r);
    c.fillStyle = fill;
    c.fill();
    lastEll.on = false;
    ell(c, x + r * 0.35, s * y - r * 0.35, r * 0.35, r * 0.35);
    c.fillStyle = 'rgba(255,255,255,0.85)';
    c.fill();
    lastEll.on = false;
  }
}

/** Eyes that shine, for the mythical ones. */
export function glowEyes(c: Ctx, x: number, y: number, r: number, color: string): void {
  c.save();
  c.shadowColor = color;
  c.shadowBlur = 8;
  for (const s of [-1, 1]) {
    ell(c, x, s * y, r, bake.shut ? r * 0.15 : r * 0.8);
    c.fillStyle = color;
    c.fill();
    lastEll.on = false;
  }
  c.restore();
}

// ---- wings and fins

/** Wings spread to both sides, flapping at w rad/s: feathered, or membranes with bones. `extra` paints more on the +y
 * wing, which the other mirrors. */
export function wings(c: Ctx, x: number, span: number, fill: string, stroke: string, feathered: boolean, w = 7, extra?: () => void): void {
  for (const fy of [false, true]) {
    swing(c, { at: [x, 0], w, sy0: 0.88, sy: 0.12 }, () => {
      const tipX = x + 0.05;
      const tipY = span;
      const rootX = x - 0.75;
      const rootY = 0.28;
      const n = feathered ? 6 : 3;
      const edge: [number, number][] = [];
      for (let k = 1; k <= n; k++) edge.push([tipX + (rootX - tipX) * (k / n), tipY + (rootY - tipY) * (k / n)]);
      c.beginPath();
      c.moveTo(x + 0.2, 0.22);
      c.quadraticCurveTo(x + 0.5, tipY * 0.55, tipX, tipY);
      let [px, py] = [tipX, tipY];
      for (const [ex, ey] of edge) {
        // feathers bulge out; a membrane sags in between its bones
        const bulge = feathered ? -0.09 : 0.14;
        c.quadraticCurveTo((px + ex) / 2 + bulge, (py + ey) / 2 + Math.abs(bulge) * (feathered ? 1 : -1.6), ex, ey);
        [px, py] = [ex, ey];
      }
      c.closePath();
      lastEll.on = false;
      paint(c, fill, stroke);
      c.beginPath();
      for (const [ex, ey] of [[tipX, tipY] as [number, number], ...edge.slice(0, -1)]) {
        c.moveTo(x + 0.15, 0.25);
        c.lineTo(ex, ey);
      }
      c.strokeStyle = stroke;
      c.stroke();
      extra?.();
    }, fy);
  }
}

/** Paddles on both sides at x, y, swept back, beating `ph` s behind the creature's clock. */
export function flippers(c: Ctx, x: number, y: number, len: number, fill: string, stroke: string, ph = 0): void {
  const cx = x - len * 0.4;
  const cy = y + len * 0.35;
  for (const fy of [false, true]) {
    swing(c, { at: [cx, cy], w: 6, ph: ph * 6 + x, base: 0.3, mvk: 1, rot: 0.25 }, () => {
      ell(c, cx, cy, len * 0.55, len * 0.2, 0.6);
      paint(c, fill, stroke);
    }, fy);
  }
}

/** A crescent tail fin at x. */
export function tailFin(c: Ctx, x: number, h: number, fill: string, stroke: string): void {
  c.beginPath();
  c.moveTo(x + 0.1, 0);
  c.quadraticCurveTo(x - 0.1, -h * 0.4, x - 0.35, -h);
  c.quadraticCurveTo(x - 0.15, 0, x - 0.35, h);
  c.quadraticCurveTo(x - 0.1, h * 0.4, x + 0.1, 0);
  lastEll.on = false;
  paint(c, fill, stroke);
}

// ---- serpents

/** The pieces a serpent's body is cut into, between SEGMENTS + 1 points. */
export const SEGMENTS = 18;

/** A long body from `from` (its tail end, behind) to `to` (its head), thick at the front and thin at the tail: snakes
 * and serpents. At run time it lies on its head's trail (src/rig.ts serpentLine), each of its SEGMENTS pieces placed
 * between two of its points, with a sheen on the side toward the light (painted on either side and in the middle).
 * `marks` paints what lies along it, given its straight body line; `head` the head in its own frame (the origin at the
 * head, facing +x). */
export function serpent(c: Ctx, from: number, to: number, w: number, fill: string, stroke: string, amp: number, head: () => void, marks?: (line: { x: number; y: number; a: number }[]) => void): void {
  const n = SEGMENTS;
  const pts: [number, number][] = [];
  for (let i = 0; i <= n; i++) pts.push([from + ((to - from) * i) / n, 0]);
  const line = bodyLine(pts);
  const half = (i: number): number => w * (0.19 + (0.31 * i) / n);
  const band = (k: number, s: number): void => { // a strip from the tail end to the head, its tail end round
    c.beginPath();
    c.moveTo(from, k * half(0) - s * half(0));
    c.lineTo(to, k * half(n) - s * half(n));
    c.lineTo(to, k * half(n) + s * half(n));
    c.lineTo(from, k * half(0) + s * half(0));
    c.arc(from, k * half(0), s * half(0), Math.PI / 2, (Math.PI * 3) / 2);
    c.closePath();
    lastEll.on = false;
  };
  const body = (sheen: number): void => {
    c.lineCap = 'round';
    c.lineJoin = 'round';
    c.lineWidth = 0.08;
    band(0, 1);
    paint(c, fill, stroke);
    band(0.45 * sheen, 0.22);
    c.fillStyle = 'rgba(255,255,255,0.16)';
    c.fill();
    marks?.(line);
  };
  const segs: string[][] = [];
  for (let i = 0; i < n; i++) {
    const x0 = pts[i]![0];
    const x1 = pts[i + 1]![0];
    const lo = i === 0 ? from - 1 : x0;
    const hi = i === n - 1 ? to + 1 : x1;
    segs.push([-1, 0, 1].map((sheen) => rec().cell(() => {
      // its own stretch of the body, cut square at its tail end, rounded at its head end so a bend shows no gap
      c.save();
      c.beginPath();
      c.rect(lo, -2, hi - lo, 4);
      c.clip();
      body(sheen);
      c.restore();
      if (i < n - 1) {
        c.save();
        c.beginPath();
        c.rect(x1, -2, 2, 4);
        c.clip();
        c.lineWidth = 0.08;
        ell(c, x1, 0, half(i + 1), half(i + 1));
        paint(c, fill, stroke);
        c.restore();
      }
    }, x0)));
  }
  rec().add({ snake: [from, to, amp], segs, head: rec().into(head, true) });
}

/** Paints `part` (legs, wings) as set at local x on a serpent: moved and turned at run time to where x lies on its
 * head's trail, so it stays on the body as the body bends; its planted feet too. */
export function onBody(c: Ctx, x: number, part: () => void): void {
  rec().add({ on: x, n: rec().into(part) });
}
