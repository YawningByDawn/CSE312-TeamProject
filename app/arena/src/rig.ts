// A creature's rig: the motion its baked parts are placed by. Each creature's space has its radius as the unit, facing
// +x (its kx and ky stretch it as drawn).
// - A chain of joints trails the creature's hip, each a fixed distance behind the last and bending no more than a set
//   angle from it (after argonaut's animal-proc-anim and its distance and angle constraints): tails, tentacles and long
//   bodies bend along it.
// - A trail of crumbs its head drops as it goes: a serpent's body lies on it, every part passing where the head went.
// - Planted feet: a foot stays where it stood until its resting spot has moved too far, then steps, lifting as it goes,
//   in a diagonal gait (the two diagonals take turns) or, for two feet, one at a time.

export const TAU = Math.PI * 2;

/** The light's directions a lit cell's overlays are baked for (scripts/bake), evenly round, the first along +x. */
export const LIGHTS = 8;

/** The local x of the hip, where the rig's chain starts. */
export const HIP = -0.3;
/** Joints in the chain, a link (0.24 radii) apart: 1.9 radii, the longest tail. */
export const JOINTS = 9;
export const LINK = 0.24;
/** The most a joint turns from the one before it. */
export const BEND = Math.PI / 9;

export interface Foot {
  x: number; // where it stands, in world px
  y: number;
  fromX: number;
  fromY: number;
  step: number; // 0 to 1 through a step; 1 when planted
}

/** A creature's rig, kept by the view between frames. Positions are in world px. */
export interface Rig {
  chain: [number, number][]; // joints from the hip back
  link: number; // px between joints
  feet: Foot[]; // by the order the parts ask for them
  next: number; // the next foot this frame
  x: number; // the creature, this frame
  y: number;
  a: number; // the way it is drawn facing
  spin: number; // how fast a turns, radians a second
  r: number;
  kx: number; // px a unit of its own space, along it and across it, as drawn (its radius, stretched and breathing)
  ky: number;
  dt: number;
  trail: [number, number, number][]; // where its head has been: crumbs a CRUMB apart, oldest first, each [x, y, travel]
  travel: number; // how far its head has gone along the trail, in its radii
}

/** The stiffness of a creature's drawn turn, per second: its heading follows the way it steers as a critically damped
 * spring, settling in about 4 / TURN s. The server's heading snaps (up to a half turn in a tick); drawn as it comes,
 * a long body folds over in one frame. */
const TURN = 18;

/** The local x of the head, where the trail is laid. */
export const HEAD = 0.9;
/** The trail: a crumb each time the head has gone CRUMB radii from the last, kept KEEP radii back (the longest body). */
const CRUMB = 0.1;
const KEEP = 3.4;

/** Moves a rig on to a creature at x, y steering toward `want` (making one if it has none, or it has grown or jumped):
 * its heading `a` turns toward `want` (TURN); its head lays the trail a serpent's body lies along; the chain's first
 * joint is at its hip, each next joint a link behind the one before, turned from it no more than BEND (tails).
 * The creature is drawn facing the rig's `a`. */
export function stepRig(rig: Rig | undefined, x: number, y: number, want: number, r: number, dt: number): Rig {
  const link = r * LINK;
  if (rig && rig.link === link && Math.hypot(rig.x - x, rig.y - y) <= r * 4) {
    // the spring's exact step, steady at any dt: off is how far a is from want
    const off = -Math.atan2(Math.sin(want - rig.a), Math.cos(want - rig.a));
    const b = rig.spin + TURN * off;
    const e = Math.exp(-TURN * dt);
    rig.a = want + (off + b * dt) * e;
    rig.spin = (rig.spin - TURN * b * dt) * e;
  } else {
    rig = { chain: [], link, feet: [], next: 0, x, y, a: want, spin: 0, r, kx: r, ky: r, dt: 0, trail: [], travel: 0 };
  }
  rig.x = x;
  rig.y = y;
  rig.dt = dt;
  const a = rig.a;
  const cos = Math.cos(a);
  const sin = Math.sin(a);
  const tr = rig.trail;
  const headX = x + cos * HEAD * r;
  const headY = y + sin * HEAD * r;
  if (!tr.length) for (let i = Math.ceil(KEEP / CRUMB); i > 0; i--) tr.push([headX - cos * CRUMB * r * i, headY - sin * CRUMB * r * i, -CRUMB * i]);
  const last = tr[tr.length - 1]!;
  const gap = Math.hypot(headX - last[0], headY - last[1]) / r;
  rig.travel = last[2] + gap;
  if (gap >= CRUMB) tr.push([headX, headY, rig.travel]);
  while (tr[1]![2] < rig.travel - KEEP) tr.shift();
  const hx = x + cos * HIP * r;
  const hy = y + sin * HIP * r;
  const ch = rig.chain;
  if (!ch.length) for (let i = 0; i < JOINTS; i++) ch.push([hx - cos * link * i, hy - sin * link * i]);
  ch[0]![0] = hx;
  ch[0]![1] = hy;
  let anchor = a;
  for (let i = 1; i < ch.length; i++) {
    const p = ch[i - 1]!;
    const q = ch[i]!;
    let ang = Math.atan2(p[1] - q[1], p[0] - q[0]);
    const diff = Math.atan2(Math.sin(ang - anchor), Math.cos(ang - anchor));
    if (diff > BEND) ang = anchor + BEND;
    else if (diff < -BEND) ang = anchor - BEND;
    q[0] = p[0] - Math.cos(ang) * link;
    q[1] = p[1] - Math.sin(ang) * link;
    anchor = ang;
  }
  return rig;
}

export function toLocal(r: Rig, wx: number, wy: number): [number, number] {
  const dx = wx - r.x;
  const dy = wy - r.y;
  const cos = Math.cos(r.a);
  const sin = Math.sin(r.a);
  return [(dx * cos + dy * sin) / r.kx, (-dx * sin + dy * cos) / r.ky];
}

export function toWorld(r: Rig, lx: number, ly: number): [number, number] {
  const cos = Math.cos(r.a);
  const sin = Math.sin(r.a);
  return [r.x + (lx * r.kx * cos - ly * r.ky * sin), r.y + (lx * r.kx * sin + ly * r.ky * cos)];
}

/** The point u radii behind the hip along the rig's chain, in the creature's own space, and the way back along it
 * there (pi when straight). */
export function along(r: Rig, u: number): { x: number; y: number; a: number } {
  let left = u * r.r;
  const ch = r.chain;
  let i = 0;
  while (i < ch.length - 2 && left > r.link) {
    left -= r.link;
    i++;
  }
  const [ax, ay] = ch[i]!;
  const [bx, by] = ch[i + 1]!;
  const k = left / r.link; // may run past the last joint: carry on the same way
  const [x, y] = toLocal(r, ax + (bx - ax) * k, ay + (by - ay) * k);
  const [x0, y0] = toLocal(r, ax, ay);
  const [x1, y1] = toLocal(r, bx, by);
  return { x, y, a: Math.atan2(y1 - y0, x1 - x0) };
}

/** A point on the body's line, `back` units behind local x = 0, pushed `side` units across it: straight ahead of the
 * hip, along the chain behind it. Without a rig, straight back. */
export function spine(r: Rig | null, back: number, side = 0): { x: number; y: number; a: number } {
  const x = -back;
  if (!r || x >= HIP) return { x, y: side, a: Math.PI };
  const p = along(r, HIP - x);
  return { x: p.x - Math.sin(p.a) * side, y: p.y + Math.cos(p.a) * side, a: p.a };
}

/** The place `back` radii behind the head along a rig's trail, in world px, and the way the trail runs there (toward
 * the head). */
export function crumb(r: Rig, back: number): [number, number, number] {
  const tr = r.trail;
  const at = r.travel - back;
  let [bx, by] = toWorld(r, HEAD, 0); // the head's own segment: from the newest crumb to the head
  let bd = r.travel;
  let i = tr.length - 1;
  while (i > 0 && tr[i]![2] > at) {
    [bx, by, bd] = tr[i]!;
    i--;
  }
  const [ax, ay, ad] = tr[i]!;
  const k = bd > ad ? (at - ad) / (bd - ad) : 0;
  return [ax + (bx - ax) * k, ay + (by - ay) * k, Math.atan2(by - ay, bx - ax)];
}

const SLITHER = TAU / 1.6; // a full S every 1.6 radii along the body

/** A serpent's body from `from` (its tail end) to `to` (its head), n + 1 points in the creature's own space into pts
 * (x, y pairs). With a rig the body lies on its head's trail, so every part passes where the head went, and slithers
 * on it: S-shaped waves fixed to the ground, so as it goes forward each bend runs back down the body (lateral
 * undulation); stopped, it lies still. The head swings least, the middle most. Without one it sways in place. */
export function serpentLine(r: Rig | null, t: number, mv: number, from: number, to: number, amp: number, n: number, pts: Float64Array): void {
  for (let i = 0; i <= n; i++) {
    const x = from + ((to - from) * i) / n;
    if (r) {
      const u = (to - x) / (to - from); // 0 at the head, 1 at the tail's tip
      const swing = Math.min(1, 0.25 + u * 2.4) * (1 - u * 0.35);
      const [px, py, a] = crumb(r, to - x);
      const side = (Math.sin(SLITHER * (r.travel + x - to)) * amp * 0.62 * swing + Math.sin(t * 2.4 - x * 3) * 0.03 * u) * r.r;
      const [lx, ly] = toLocal(r, px - Math.sin(a) * side, py + Math.cos(a) * side);
      pts[i * 2] = lx;
      pts[i * 2 + 1] = ly;
    } else {
      pts[i * 2] = x;
      pts[i * 2 + 1] = Math.sin(t * 5 - x * 2.2) * amp * (0.45 + mv * 0.55) * (0.3 + (0.7 * (n - i)) / n);
    }
  }
}

/** Where a part set at local x on a serpent lies: moved and turned to where x lies on its head's trail, so it stays on
 * the body as the body bends. [x, y, turn] in the creature's own space; without a rig, where it is. */
export function onBody(r: Rig | null, x: number): [number, number, number] {
  if (!r) return [x, 0, 0];
  const [wx, wy, a] = crumb(r, HEAD - x);
  const [px, py] = toLocal(r, wx, wy);
  return [px, py, a - r.a];
}

// ---- feet

const STEP_TIME = 0.14; // seconds a step takes

/** Where a planted foot is, in local units, and how high it is lifted (0 to 1): foot k of the rig, resting at ix, iy
 * of a frame set at bx (a serpent's onBody place: by, turn) on the body. It steps when its resting spot has moved more
 * than `reach` radii, unless a foot it waits on (`wait`, a bit mask of rig feet from `base`) is in the air. */
export function plant(r: Rig, k: number, ix: number, iy: number, reach: number, base: number, wait: number, body: [number, number, number] | null, bx: number, out: { x: number; y: number; lift: number }): void {
  const cos = body ? Math.cos(body[2]) : 1;
  const sin = body ? Math.sin(body[2]) : 0;
  const from = (x: number, y: number): [number, number] => (body ? [body[0] + (x - bx) * cos - y * sin, body[1] + (x - bx) * sin + y * cos] : [x, y]);
  const [wx, wy] = toWorld(r, ...from(ix, iy));
  let f = r.feet[k];
  if (!f) {
    f = { x: wx, y: wy, fromX: wx, fromY: wy, step: 1 };
    r.feet[k] = f;
  }
  const d = Math.hypot(wx - f.x, wy - f.y);
  let waiting = false;
  for (let j = 0; wait >> j; j++) if ((wait >> j) & 1 && (r.feet[base + j]?.step ?? 1) < 1) waiting = true;
  if (d > reach * r.r * 4) { // it jumped: stand where it is
    f.x = f.fromX = wx;
    f.y = f.fromY = wy;
    f.step = 1;
  } else if (f.step >= 1 && d > reach * r.r && !waiting) {
    f.fromX = f.x;
    f.fromY = f.y;
    f.step = 0;
  }
  if (f.step < 1) {
    f.step = Math.min(1, f.step + r.dt / STEP_TIME);
    // step to a little past the resting spot, ahead of where the body is going
    const e = 1 - (1 - f.step) * (1 - f.step);
    const [ax, ay] = toWorld(r, ...from(ix + 0.18, iy));
    f.x = f.fromX + (ax - f.fromX) * e;
    f.y = f.fromY + (ay - f.fromY) * e;
  }
  const [lx, ly] = toLocal(r, f.x, f.y);
  if (body) {
    const dx = lx - body[0];
    const dy = ly - body[1];
    out.x = bx + dx * cos + dy * sin;
    out.y = -dx * sin + dy * cos;
  } else {
    out.x = lx;
    out.y = ly;
  }
  out.lift = f.step < 1 ? Math.sin(f.step * Math.PI) : 0;
}

/** Whether a creature is blinking at t: a blink of about a tenth of a second every few seconds. */
export const blinking = (t: number): boolean => (t * 0.23) % 1 < 0.03;
