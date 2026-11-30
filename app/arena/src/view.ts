import { BODY_COLOR, drawAnimal, drawShadow, type World as Placing } from './animals';
import { type Cell, cell, put } from './art';
import { Fx } from './fx';
import { STYLE_COLOR } from './palette';
import { type Rig, stepRig } from './rig';
import { biomeAt } from './geo';
import type { Net } from './net';
import type { Apex } from './types';
import { drawCover, drawFood, drawKelp, drawGround, drawPonds, drawTerrain, type Rect, setRiftTheme } from './scene';
import { BLEEDING, BLINDED, BOOSTING, BOT, BURNING, CHARGING, CHILLED, DAZED, DIVING, FEARED, FROZEN, GUARDED, HIDDEN, HURT, POISONED, SHOCKED, STONE, STUNNED, TAIL_BIT, USING, WET, type Biome, type BoardRow, type Creature, type MeAlive, type MeDead, type Snap, type Species, type World } from './types';

// The world as one frame sees it: a little in the past, between the two snapshots either side of that moment, so
// creatures glide at any tick rate. A snapshot's events play as the frame passes it: food and prey slide into
// whoever ate them, and abilities flash. Skills' marks on the ground go under the creatures; a creature's statuses
// (burning, poisoned, bleeding, blinded, chilled, frozen, stunned, frightened) show on it; and a blinded player's
// screen goes dark with ink but for a little round them.

const TAU = Math.PI * 2;
const SPECTATOR_VIEW = 1100;
const MAX_ASPECT = 2.4; // the hub sends a view up to this many times as wide as it is high
const LEAN = 2; // the render clock closes this share of its gap to where it should be, a second
const LEAP = 0.25; // s: a gap wider than this, the render clock jumps across

export interface Hooks {
  spawned(me: MeAlive): void;
  died(me: MeDead): void;
  evolved(sp: number): void;
  ate(name: string, sp: number): void;
}

/** What the HUD and the input need from a frame. */
export interface Frame {
  me: MeAlive | MeDead | null;
  board: BoardRow[];
  camX: number;
  camY: number;
  scale: number;
  mine: { x: number; y: number; r: number } | null; // my creature on screen, CSS px
  threat: number; // 0 to 1: how close something that could eat me is
  biome: Biome | null; // where the camera is
  apex: Apex | null; // the server's apex, and the Rift's theme
}

interface Ghost {
  food: boolean;
  kind: number; // food kind or species
  x: number;
  y: number;
  a: number;
  by: number;
  t0: number;
  dur: number;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  r: number;
  dot: Cell; // the baked dot of its colour
}

interface Float {
  text: string;
  x: number;
  y: number;
  t0: number;
  color: string;
}

const lerp = (a: number, b: number, k: number): number => a + (b - a) * k;

/** A gold crown, its foot's middle at x, y, `size` times 22 px wide: over the apex's name and in the leaderboard. */
export function crown(c: CanvasRenderingContext2D, x: number, y: number, size: number): void {
  put(c, CROWN, x, y, size);
}
const CROWN = cell('crown');

function lerpAngle(a: number, b: number, k: number): number {
  let d = (b - a) % TAU;
  if (d > Math.PI) d -= TAU;
  if (d < -Math.PI) d += TAU;
  return a + d * k;
}

interface Drawn extends Creature {
  mv: number; // 0 to 1, for the legs
  s: Species;
  rig: Rig | undefined; // its spine and planted feet
}

/** Smaller tiers first, and fliers over walkers of their tier. */
const drawOrder = (p: Drawn, q: Drawn): number => p.s.tier - q.s.tier || (p.s.habitat === 'air' ? 1 : 0) - (q.s.habitat === 'air' ? 1 : 0);

/** A name's colour by its look: mine, my tier's (or everyone's while I play none), what I can eat, what can eat me. */
const LABEL = ['#fff3a8', '#ffffff', '#c9ffb0', '#ffb3a6'];
const SHEET_W = 1024;
const ROWS = 16;

/** Creatures' names as pictures: each name in each look and slant painted once into one sheet of rows, and placed by one
 * draw call. A full sheet starts again empty. */
class Labels {
  private cv = document.createElement('canvas');
  private g = this.cv.getContext('2d')!;
  private slots: Map<string, [number, number, number]>[] = Array.from({ length: LABEL.length * 2 }, () => new Map()); // by look and slant: x, y, w
  private x = 0;
  private row = 0;
  private dpr = 0;

  /** Places `name` in its look, slanted for a bot, centred on x, y (CSS px; c in screen space). */
  place(c: CanvasRenderingContext2D, dpr: number, name: string, look: number, bot: boolean, x: number, y: number): void {
    const h = Math.ceil(20 * dpr);
    if (dpr !== this.dpr) {
      this.dpr = dpr;
      this.cv.width = SHEET_W;
      this.cv.height = h * ROWS;
      this.clear();
    }
    const by = this.slots[look * 2 + +bot]!;
    let s = by.get(name);
    if (!s) {
      const g = this.g;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.font = `${bot ? 'italic ' : ''}600 13px ui-rounded, "Nunito", "Segoe UI", system-ui, sans-serif`;
      const w = Math.min(SHEET_W, Math.ceil((g.measureText(name).width + 6) * dpr));
      if (this.x + w > SHEET_W && ++this.row >= ROWS) this.clear();
      if (this.x + w > SHEET_W) this.x = 0;
      s = [this.x, this.row * h, w];
      this.x += w;
      g.setTransform(dpr, 0, 0, dpr, s[0] + w / 2, s[1] + h / 2);
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.lineWidth = 3;
      g.strokeStyle = 'rgba(30,45,25,0.75)';
      g.strokeText(name, 0, 0);
      g.fillStyle = LABEL[look]!;
      g.fillText(name, 0, 0);
      by.set(name, s);
    }
    const X = Math.round(x * dpr - s[2] / 2) / dpr;
    const Y = Math.round(y * dpr - h / 2) / dpr;
    c.drawImage(this.cv, s[0], s[1], s[2], h, X, Y, s[2] / dpr, h / dpr);
  }

  private clear(): void {
    this.g.setTransform(1, 0, 0, 1, 0, 0);
    this.g.clearRect(0, 0, this.cv.width, this.cv.height);
    for (const m of this.slots) m.clear();
    this.x = 0;
    this.row = 0;
  }
}

export class View {
  private labels = new Labels();
  private viewH = SPECTATOR_VIEW;
  private camX = 2000;
  private camY = 3000;
  private ghosts: Ghost[] = [];
  private particles: Particle[] = [];
  private floats: Float[] = [];
  private fx = new Fx();
  private echoes = new Map<number, { x: number; y: number; a: number }[]>(); // where charging creatures just were
  private byId = new Map<number, Drawn>(); // the creatures in the frame's snapshot, each updated in place
  private drawn: Drawn[] = []; // the same, in drawing order
  private at = (id: number): Drawn | undefined => this.byId.get(id);
  private last: MeAlive | MeDead | null = null;
  private drift = 0; // the menu's slow pan with no server
  private rt = NaN; // the render clock: the server time the frame draws
  private world: Placing = { k: 1, e: 0, f: 0 }; // the frame's world transform, set in place(), for the creatures

  constructor(private hooks: Hooks) {}

  frame(c: CanvasRenderingContext2D, w: number, h: number, dpr: number, net: Net, now: number, dt: number): Frame {
    const world = net.world;
    const snaps = net.snaps;
    const t = now;
    if (!world || snaps.length === 0) {
      this.drift += dt * 30;
      this.place(c, w, h, dpr, 1000 + this.drift, 1000 + this.drift * 0.4, 1, world, t);
      return { me: null, board: [], camX: this.camX, camY: this.camY, scale: 1, mine: null, threat: 0, biome: null, apex: null };
    }

    // the render clock: steps with the frame and leans toward a little behind the server's now, so neither the frame's own
    // lateness nor the clock estimate's steps reach the motion; further out than LEAP (a join, a hidden tab) it jumps there
    const want = net.serverNow(t) - (1.2 / world.tick + 0.03);
    const gap = want - this.rt;
    this.rt = Math.abs(gap) <= LEAP ? this.rt + dt + gap * Math.min(1, dt * LEAN) : want;
    const rt = this.rt;
    let bi = snaps.findIndex((s) => s.t > rt);
    if (bi === -1) bi = snaps.length - 1;
    const A = snaps[Math.max(0, bi - 1)]!;
    const B = snaps[bi]!;
    const k = B === A ? 1 : Math.max(0, Math.min(1, (rt - A.t) / (B.t - A.t)));
    for (let i = 0; i < snaps.length; i++) {
      const s = snaps[i]!;
      if (s.t <= rt && !s.played) this.play(s, snaps[i - 1], t, world);
    }
    const cur = rt >= B.t ? B : A; // the latest snapshot the frame has passed
    const me = cur.me;
    const apex = cur.apex;
    setRiftTheme(apex.theme, t);

    // creatures, between A and B: each one's Drawn kept while it is in B, updated in place
    const byId = this.byId;
    const drawn = this.drawn;
    drawn.length = 0;
    for (const id of byId.keys()) if (!B.creatures.has(id)) byId.delete(id);
    const span = Math.max(0.001, B.t - A.t);
    for (const cb of B.creatures.values()) {
      const ca = A.creatures.get(cb.id);
      const s = world.species[cb.sp]!;
      let d = byId.get(cb.id);
      if (!d) byId.set(cb.id, (d = { ...cb, s, mv: 0, rig: undefined }));
      Object.assign(d, cb);
      d.s = s;
      if (ca) {
        d.x = lerp(ca.x, cb.x, k);
        d.y = lerp(ca.y, cb.y, k);
        d.a = lerpAngle(ca.a, cb.a, k);
        d.mv = Math.min(1, Math.hypot(cb.x - ca.x, cb.y - ca.y) / span / s.speed);
      } else d.mv = 0;
      d.rig = stepRig(d.rig, d.x, d.y, d.a, s.r, dt);
      d.a = d.rig.a; // drawn turning smoothly toward where it steers
      drawn.push(d);
    }
    drawn.sort(drawOrder);
    const myId = me?.alive ? me.id : -1;
    const mine = byId.get(myId);
    const mySpecies = me?.alive ? world.species[me.sp]! : null;

    // the camera: on my creature, else where the hub is looking
    const tx = mine ? mine.x : lerp(A.x, B.x, k);
    const ty = mine ? mine.y : lerp(A.y, B.y, k);
    if (mine) {
      this.camX = tx;
      this.camY = ty;
    } else {
      const ease = Math.min(1, dt * 4);
      this.camX += (tx - this.camX) * ease;
      this.camY += (ty - this.camY) * ease;
    }
    const wantH = mySpecies ? mySpecies.view : SPECTATOR_VIEW;
    this.viewH += (wantH - this.viewH) * Math.min(1, dt * 2.5);
    // a portrait screen sees a quarter more than the species' view up and down, so it is not too narrow; the hub's
    // view reaches that far
    const scale = Math.max(h / (this.viewH * (h > w ? 1.25 : 1)), w / (this.viewH * MAX_ASPECT));
    const v = this.place(c, w, h, dpr, this.camX, this.camY, scale, world, t);

    drawPonds(c, world, v, t);
    drawTerrain(c, world, v, t);
    for (const f of cur.food.values()) {
      const kind = world.foods[f.kind]!;
      if (f.x + kind.r > v.x0 && f.x - kind.r < v.x1 && f.y + kind.r > v.y0 && f.y - kind.r < v.y1) drawFood(c, kind, f.x, f.y, 1, t, f.id);
    }

    const visible = (d: Drawn): boolean => {
      const r = d.s.r * 2;
      return d.x + r > v.x0 && d.x - r < v.x1 && d.y + r > v.y0 && d.y - r < v.y1;
    };
    const meDiving = !!(mine && mine.flags & DIVING);
    // a diver is out of sight from the surface: others on it see only ripples
    const unseen = (d: Drawn): boolean => !!(d.flags & DIVING) && d !== mine && !meDiving;
    const wt = this.world;
    for (const d of drawn) {
      if (!visible(d) || d.flags & WET && d.s.habitat !== 'air') continue;
      const lift = d.s.habitat === 'air' ? 0.7 : 0; // fliers cast their shadow further off
      drawShadow(c, d.x + d.s.r * lift, d.y + d.s.r * lift * 1.3, d.s.r * (1 - lift * 0.25), wt);
    }
    c.setTransform(wt.k, 0, 0, wt.k, wt.e, wt.f);
    this.fx.drawGround(c, t, this.at); // shockwaves, cracks and vortices, under the creatures
    const myTier = mySpecies ? mySpecies.tier : -1;
    // rings while playing: red ('r') round what can eat you, green ('g') round what you can eat
    const ring = (d: Drawn): string => (myTier < 0 || d === mine || d.s.tier === myTier ? '' : d.s.tier > myTier ? 'r' : 'g');
    for (const d of drawn) {
      if (!visible(d) || d === mine && d.flags & HIDDEN) continue;
      if (unseen(d)) {
        this.ripples(c, d, t);
        continue;
      }
      if (d.flags & DIVING) { // under the water: dim and blue
        this.creature(c, d, t, 0.55, '', scale);
        c.beginPath();
        c.arc(d.x, d.y, d.s.r * 1.05, 0, TAU);
        c.fillStyle = 'rgba(20,70,130,0.35)';
        c.fill();
        if (Math.random() < 0.15) this.fx.emit('water', d.x + Math.cos(d.a) * d.s.r * 0.6, d.y + Math.sin(d.a) * d.s.r * 0.6, 1, 12);
        continue;
      }
      this.creature(c, d, t, d.flags & HIDDEN && d.flags & WET && d.s.habitat === 'amph' ? 0.3 : 1, d.flags & HIDDEN ? '' : ring(d), scale);
    }
    for (const id of this.echoes.keys()) if (!byId.get(id) || !(byId.get(id)!.flags & CHARGING)) this.echoes.delete(id);
    drawCover(c, world, v, t);
    drawKelp(c, world, v, t);
    if (mine && mine.flags & HIDDEN) {
      this.creature(c, mine, t, 0.6, '', scale);
      c.beginPath();
      c.arc(mine.x, mine.y, mine.s.r + 6, 0, TAU);
      c.setLineDash([6, 6]);
      c.strokeStyle = 'rgba(255,255,255,0.8)';
      c.lineWidth = 2;
      c.stroke();
      c.setLineDash([]);
    }
    this.shots(c, A, B, k, world, t);
    this.effects(c, world, t, dt);
    const biome = biomeAt(world, this.camX, this.camY);

    // the weather, then names and hp, in screen space
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.fx.weather(c, w, h, biome === 'rift' ? (apex.theme === 'calm' ? null : apex.theme) : biome, t, dt);
    let threat = 0;
    for (const d of drawn) {
      if (!visible(d) || (d.flags & HIDDEN && d !== mine) || unseen(d)) continue;
      const r = d.s.r;
      const sx = (d.x - this.camX) * scale + w / 2;
      const sy = (d.y - this.camY) * scale + h / 2;
      if (mine && d.s.tier > myTier) {
        const gap = Math.hypot(d.x - mine.x, d.y - mine.y) - r - mine.s.r;
        threat = Math.max(threat, Math.min(1, 1 - gap / 320));
      }
      const top = sy - r * scale - 12;
      // mine, my tier's (or all, playing none), what I can eat, what can eat me
      const look = d === mine ? 0 : myTier < 0 || d.s.tier === myTier ? 1 : d.s.tier < myTier ? 2 : 3;
      this.labels.place(c, dpr, d.name, look, !!(d.flags & BOT), sx, top);
      if (d.id === apex.id) crown(c, sx, top - 18, 1); // the apex
      if (d.hp < 100) {
        const bw = Math.max(30, r * scale * 1.4);
        const by = sy + r * scale + 9;
        c.fillStyle = 'rgba(30,45,25,0.6)';
        c.fillRect(sx - bw / 2 - 1, by - 1, bw + 2, 6);
        c.fillStyle = d.hp > 50 ? '#7bd65a' : d.hp > 25 ? '#f2c14e' : '#ef5b4c';
        c.fillRect(sx - bw / 2, by, (bw * d.hp) / 100, 4);
      }
    }
    const blind = me?.alive ? (me.status?.blind ?? 0) : 0;
    if (blind > 0 && mine) this.ink(c, (mine.x - this.camX) * scale + w / 2, (mine.y - this.camY) * scale + h / 2, mine.s.r * scale, w, h, Math.min(1, blind * 2), t);
    return {
      me,
      board: cur.board,
      camX: this.camX,
      camY: this.camY,
      scale,
      mine: mine ? { x: (mine.x - this.camX) * scale + w / 2, y: (mine.y - this.camY) * scale + h / 2, r: mine.s.r * scale } : null,
      threat: Math.max(0, threat),
      biome,
      apex,
    };
  }

  /** Sets the world transform for a camera and draws the ground; returns the world's visible rect. */
  private place(c: CanvasRenderingContext2D, w: number, h: number, dpr: number, cx: number, cy: number, scale: number, world: World | null, t: number): Rect {
    const wt = this.world;
    wt.k = dpr * scale;
    wt.e = dpr * (w / 2 - cx * scale);
    wt.f = dpr * (h / 2 - cy * scale);
    c.setTransform(wt.k, 0, 0, wt.k, wt.e, wt.f);
    const v = { x0: cx - w / 2 / scale, y0: cy - h / 2 / scale, x1: cx + w / 2 / scale, y1: cy + h / 2 / scale, k: dpr * scale };
    drawGround(c, world, v, t);
    return v;
  }

  /** Draws a creature, ringed by `ring` ('r' red: it can eat me; 'g' green: I can eat it) and flashing red when just hurt. */
  private creature(c: CanvasRenderingContext2D, d: Drawn, t: number, alpha: number, ring: string, scale: number): void {
    const r = d.s.r;
    if (alpha !== 1) c.globalAlpha = alpha; // it is 1 between creatures
    if (d.flags & CHARGING) { // afterimages: more, the higher the skill
      const trail = this.echoes.get(d.id) ?? [];
      trail.push({ x: d.x, y: d.y, a: d.a });
      while (trail.length > 3 + d.lv * 2) trail.shift();
      this.echoes.set(d.id, trail);
      for (const [i, e] of trail.slice(0, -1).entries()) {
        c.globalAlpha = alpha * 0.12 * (i + 1);
        drawAnimal(c, d.s.name, e.x, e.y, r, e.a, t + d.id, 1, 1.15, null, '', '', this.world);
      }
      c.globalAlpha = alpha;
      this.fx.emit(d.s.ability.style, d.x - Math.cos(d.a) * r, d.y - Math.sin(d.a) * r, 1 + Math.floor(d.lv / 2), 60 + d.lv * 15, 1, d.a + Math.PI);
    }
    if (d.flags & BURNING && Math.random() < 0.6) this.fx.emit('fire', d.x + (Math.random() - 0.5) * r, d.y + (Math.random() - 0.5) * r, 1, 30);
    if (d.flags & (BOOSTING | CHARGING)) {
      const [main] = STYLE_COLOR[d.flags & CHARGING ? d.s.ability.style : 'wind'] ?? ['#fff'];
      c.strokeStyle = d.flags & CHARGING ? main : 'rgba(255,255,255,0.6)';
      c.lineWidth = d.flags & CHARGING ? 5 : 3;
      c.lineCap = 'round';
      for (const s of [-0.5, 0, 0.5]) {
        const ox = Math.cos(d.a + Math.PI) * r;
        const oy = Math.sin(d.a + Math.PI) * r;
        const px = -Math.sin(d.a) * s * r;
        const py = Math.cos(d.a) * s * r;
        const len = d.flags & CHARGING ? 2.6 : 1.9;
        c.beginPath();
        c.moveTo(d.x + ox * 1.1 + px, d.y + oy * 1.1 + py);
        c.lineTo(d.x + ox * len + px, d.y + oy * len + py);
        c.stroke();
      }
    }
    if (d.flags & WET && !(d.flags & HIDDEN) && d.s.habitat !== 'sea' && d.s.habitat !== 'air') {
      c.strokeStyle = 'rgba(255,255,255,0.5)';
      c.lineWidth = 2;
      c.beginPath();
      c.arc(d.x, d.y, r * (1.15 + Math.sin(t * 4 + d.id) * 0.08), 0, TAU);
      c.stroke();
    }
    const still = d.flags & (STUNNED | FROZEN); // a stopped creature does not breathe or step
    const shake = d.flags & FEARED ? Math.sin(t * 55 + d.id) * r * 0.05 : 0; // a frightened one trembles
    const stone = d.flags & STONE ? 'grayscale(1) brightness(0.82) contrast(1.2)' : '';
    drawAnimal(c, d.s.name, d.x + shake, d.y, r, d.a, still ? d.id : t + d.id, still ? 0 : d.mv, d.flags & (BOOSTING | CHARGING) ? 1.1 : 1, d.rig, ring, stone, this.world);
    this.statuses(c, d, t, scale);
    if (d.flags & HURT) {
      c.beginPath();
      c.arc(d.x, d.y, r * 0.95, 0, TAU);
      c.fillStyle = 'rgba(255,40,30,0.38)';
      c.fill();
    }
    if (d.flags & BURNING) {
      c.beginPath();
      c.arc(d.x, d.y, r * 0.95, 0, TAU);
      c.fillStyle = `rgba(255,110,20,${0.25 + Math.sin(t * 12) * 0.1})`;
      c.fill();
    }
    if (d.flags & GUARDED) {
      c.strokeStyle = `rgba(255,255,255,${0.45 + Math.sin(t * 10) * 0.25})`;
      c.lineWidth = 3;
      c.beginPath();
      c.arc(d.x, d.y, r + 8, 0, TAU);
      c.stroke();
    }
    if (alpha !== 1) c.globalAlpha = 1;
  }

  /** What a creature suffers, drawn on it: fire, poison, bleeding, ink, frost, ice, stone, lightning, stars, fear. */
  private statuses(c: CanvasRenderingContext2D, d: Drawn, t: number, scale: number): void {
    const f = d.flags;
    const r = d.s.r;
    const px = 1 / scale;
    const tint = (color: string): void => {
      c.beginPath();
      c.arc(d.x, d.y, r * 0.95, 0, TAU);
      c.fillStyle = color;
      c.fill();
    };
    const somewhere = (): [number, number] => {
      const a = Math.random() * TAU;
      const k = Math.random() * r * 0.8;
      return [d.x + Math.cos(a) * k, d.y + Math.sin(a) * k];
    };
    const rim = (color: string): void => {
      c.beginPath();
      c.arc(d.x, d.y, r * 1.02, 0, TAU);
      c.lineWidth = Math.max(2.5 * px, r * 0.06);
      c.strokeStyle = color;
      c.stroke();
    };
    if (f & POISONED) {
      tint(`rgba(110,220,60,${0.28 + Math.sin(t * 6 + d.id) * 0.1})`);
      rim('rgba(120,230,60,0.85)');
      if (Math.random() < 0.5) this.fx.emit('venom', ...somewhere(), 1, 20);
    }
    if (f & BLEEDING) { // gashes, and drops falling
      c.strokeStyle = 'rgba(200,20,30,0.85)';
      c.lineWidth = Math.max(2.5 * px, r * 0.07);
      c.lineCap = 'round';
      c.beginPath();
      for (const k of [-0.25, 0.05, 0.35]) {
        c.moveTo(d.x + r * (k - 0.2), d.y - r * 0.35);
        c.lineTo(d.x + r * (k + 0.1), d.y + r * 0.2);
      }
      c.stroke();
      if (Math.random() < 0.6) this.fx.emit('blood', ...somewhere(), 1, 25);
    }
    if (f & CHILLED && !(f & FROZEN)) {
      tint('rgba(170,230,255,0.38)');
      rim('rgba(200,240,255,0.95)');
      if (Math.random() < 0.25) this.fx.emit('frost', ...somewhere(), 1, 15);
    }
    if (f & BLINDED) { // ink over its eyes
      const hx = d.x + Math.cos(d.a) * r * 0.5;
      const hy = d.y + Math.sin(d.a) * r * 0.5;
      c.fillStyle = 'rgba(38,18,58,0.85)';
      for (let k = 0; k < 5; k++) {
        const a = d.id + k * 1.7 + Math.sin(t * 2 + k) * 0.2;
        c.beginPath();
        c.arc(hx + Math.cos(a) * r * 0.22, hy + Math.sin(a) * r * 0.22, r * (0.2 + (k % 2) * 0.08), 0, TAU);
        c.fill();
      }
      if (Math.random() < 0.08) this.fx.emit('ink', hx, hy, 1, 15);
    }
    if (f & FROZEN) { // a block of ice
      c.save();
      c.translate(d.x, d.y);
      c.rotate(d.a);
      c.beginPath();
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * TAU + Math.PI / 6;
        c.lineTo(Math.cos(a) * r * 1.3, Math.sin(a) * r * 1.15);
      }
      c.closePath();
      c.fillStyle = 'rgba(200,240,255,0.5)';
      c.fill();
      c.lineWidth = Math.max(2 * px, r * 0.06);
      c.strokeStyle = 'rgba(255,255,255,0.9)';
      c.stroke();
      c.beginPath(); // glints
      c.moveTo(-r * 0.7, -r * 0.55);
      c.lineTo(-r * 0.3, -r * 0.8);
      c.moveTo(-r * 0.75, -r * 0.3);
      c.lineTo(-r * 0.55, -r * 0.42);
      c.stroke();
      c.restore();
    }
    if (f & STONE) { // cracks in the stone
      c.strokeStyle = 'rgba(40,40,40,0.55)';
      c.lineWidth = Math.max(1.5 * px, r * 0.04);
      c.beginPath();
      for (let k = 0; k < 3; k++) {
        const a = d.id + k * 2.1;
        c.moveTo(d.x + Math.cos(a) * r * 0.1, d.y + Math.sin(a) * r * 0.1);
        c.lineTo(d.x + Math.cos(a + 0.3) * r * 0.45, d.y + Math.sin(a + 0.3) * r * 0.45);
        c.lineTo(d.x + Math.cos(a - 0.1) * r * 0.75, d.y + Math.sin(a - 0.1) * r * 0.75);
      }
      c.stroke();
    } else if (f & SHOCKED) { // lightning crawling over it
      tint(`rgba(255,240,120,${0.15 + Math.random() * 0.15})`);
      c.save();
      c.lineCap = 'round';
      for (let k = 0; k < 3; k++) {
        const a = Math.random() * TAU;
        c.beginPath();
        for (let s = 0; s <= 4; s++) {
          const q = a + s * 0.45;
          const rr = r * (0.9 + (Math.random() - 0.5) * 0.4);
          c.lineTo(d.x + Math.cos(q) * rr, d.y + Math.sin(q) * rr);
        }
        c.strokeStyle = '#ffe84a';
        c.lineWidth = Math.max(3 * px, r * 0.08);
        c.stroke();
        c.strokeStyle = '#ffffff';
        c.lineWidth = Math.max(1.2 * px, r * 0.03);
        c.stroke();
      }
      c.restore();
    } else if (f & STUNNED) this.stars(c, d, t, '#ffffff', 4, scale); // squeezed breathless
    if (f & DAZED) this.stars(c, d, t, '#ffe45a', 3, scale);
    if (f & FEARED) { // a "!" over its head
      const bob = Math.sin(t * 8 + d.id) * 3 * px;
      const x = d.x;
      const y = d.y - r - 16 * px + bob;
      c.beginPath();
      c.arc(x, y, 9 * px, 0, TAU);
      c.fillStyle = '#8a5ad8';
      c.fill();
      c.lineWidth = 2 * px;
      c.strokeStyle = '#ffffff';
      c.stroke();
      c.fillStyle = '#ffffff';
      c.font = `900 ${13 * px}px ui-rounded, "Nunito", system-ui, sans-serif`;
      c.textAlign = 'center';
      c.textBaseline = 'middle';
      c.fillText('!', x, y + px);
      if (Math.random() < 0.1) this.fx.emit('water', d.x + Math.cos(d.a) * r * 0.5, d.y - r * 0.4, 1, 40, 1.2, -Math.PI / 2);
    }
  }

  /** Stars circling a creature's head. */
  private stars(c: CanvasRenderingContext2D, d: Drawn, t: number, color: string, n: number, scale: number): void {
    const r = d.s.r;
    const size = Math.max(1, r / 40, 1 / scale); // never smaller than a few pixels on screen
    for (let k = 0; k < n; k++) {
      const a = t * 5 + (k * TAU) / n;
      const sx = d.x + Math.cos(d.a) * r * 0.4 + Math.cos(a) * r * 0.55;
      const sy = d.y + Math.sin(d.a) * r * 0.4 + Math.sin(a) * r * 0.3;
      c.beginPath();
      for (let m = 0; m < 10; m++) {
        const sa = (m / 10) * TAU - Math.PI / 2;
        const sr = (m % 2 ? 2.5 : 6) * size;
        c.lineTo(sx + Math.cos(sa) * sr, sy + Math.sin(sa) * sr);
      }
      c.closePath();
      c.fillStyle = color;
      c.fill();
      c.lineWidth = 1;
      c.strokeStyle = 'rgba(60,40,10,0.5)';
      c.stroke();
    }
  }

  /** Ink over a blinded player's screen: dark, but for a ragged round about their creature at sx, sy. */
  private ink(c: CanvasRenderingContext2D, sx: number, sy: number, r: number, w: number, h: number, k: number, t: number): void {
    const clear = r * 1.8 + 60;
    const g = c.createRadialGradient(sx, sy, clear * 0.75, sx, sy, clear * 1.25);
    g.addColorStop(0, 'rgba(22,10,34,0)');
    g.addColorStop(1, `rgba(22,10,34,${0.97 * k})`);
    c.fillStyle = g;
    c.fillRect(0, 0, w, h);
    c.fillStyle = `rgba(22,10,34,${0.9 * k})`;
    for (let i = 0; i < 22; i++) { // a ragged edge of blots round what it can see
      const a = (i / 22) * TAU + Math.sin(t * 0.8 + i) * 0.05;
      const d = clear * (1.3 + Math.sin(i * 2.3) * 0.08);
      c.beginPath();
      c.arc(sx + Math.cos(a) * d, sy + Math.sin(a) * d, clear * (0.3 + (i % 3) * 0.05), 0, TAU);
      c.fill();
    }
  }

  /** Where a diver is, seen from the surface: rings spreading on the water and a few bubbles. */
  private ripples(c: CanvasRenderingContext2D, d: Drawn, t: number): void {
    const r = d.s.r;
    c.lineWidth = 2;
    for (let k = 0; k < 2; k++) {
      const p = (t * 0.6 + k * 0.5 + d.id * 0.37) % 1;
      c.beginPath();
      c.ellipse(d.x, d.y, r * (0.4 + p), r * (0.3 + p * 0.75), 0, 0, TAU);
      c.strokeStyle = `rgba(230,248,255,${0.35 * (1 - p)})`;
      c.stroke();
    }
    if (Math.random() < 0.05) this.fx.emit('water', d.x + (Math.random() - 0.5) * r, d.y + (Math.random() - 0.5) * r, 1, 8);
  }

  /** Shots in flight, between A and B: glowing, trailing balls in the colours of whoever spat them. */
  private shots(c: CanvasRenderingContext2D, A: Snap, B: Snap, k: number, world: World, t: number): void {
    const ids = new Set<number>();
    for (const sb of B.shots.values()) {
      ids.add(sb.id);
      const sa = A.shots.get(sb.id);
      const x = sa ? lerp(sa.x, sb.x, k) : sb.x;
      const y = sa ? lerp(sa.y, sb.y, k) : sb.y;
      const s = world.species[sb.sp]!;
      const ang = sa ? Math.atan2(sb.y - sa.y, sb.x - sa.x) : 0;
      this.fx.shot(c, this.world, sb.id, x, y, ang, (7 + 1.3 * s.tier) * (1 + 0.12 * sb.lv), s.ability.style, sb.lv, t);
    }
    this.fx.keepTrails(ids);
  }

  /** A snapshot's events, as the frame reaches it: what was eaten, abilities going off, and what changed for me. */
  private play(s: Snap, prev: Snap | undefined, t: number, world: World): void {
    s.played = true;
    const me = s.me;
    const was = this.last;
    this.last = me;
    for (const [isCreature, id, by] of s.eaten) {
      if (!isCreature) {
        const f = prev?.food.get(id);
        if (f) this.ghosts.push({ food: true, kind: f.kind, x: f.x, y: f.y, a: 0, by, t0: t, dur: 0.18 });
        continue;
      }
      const cr = prev?.creatures.get(id);
      if (!cr) continue;
      const sp = world.species[cr.sp]!;
      this.ghosts.push({ food: false, kind: cr.sp, x: cr.x, y: cr.y, a: cr.a, by, t0: t, dur: 0.3 });
      this.burst(cr.x, cr.y, sp.r, BODY_COLOR[sp.name] ?? '#fff', 14);
      if (was?.alive && by === was.id) this.hooks.ate(cr.name, cr.sp);
    }
    for (const cr of s.creatures.values()) {
      const before = prev?.creatures.get(cr.id);
      if (cr.flags & TAIL_BIT && !(before && before.flags & TAIL_BIT)) {
        const sp = world.species[cr.sp]!;
        this.burst(cr.x - Math.cos(cr.a) * sp.r * 0.9, cr.y - Math.sin(cr.a) * sp.r * 0.9, sp.r * 0.3, '#ff5a3a', 12);
      }
      if (!(cr.flags & USING) || (before && before.flags & USING)) continue;
      const sp = world.species[cr.sp]!;
      const { kind, style } = sp.ability;
      const grow = 1 + 0.12 * cr.lv; // skills reach further with their level, as on the server
      const mouthX = cr.x + Math.cos(cr.a) * sp.r;
      const mouthY = cr.y + Math.sin(cr.a) * sp.r;
      if (kind === 'stomp') this.fx.stomp(cr.x, cr.y, sp.r, (sp.r * 2.6 + 40) * grow, style, cr.lv, t, cr.id);
      else if (kind === 'pull') this.fx.pull(cr.x, cr.y, (sp.r * 4 + 60) * grow, style, cr.lv, t, cr.id);
      else this.fx.burst(mouthX, mouthY, style, cr.lv, cr.a);
    }
    for (const sh of prev?.shots.values() ?? []) { // shots that are gone burst where they were
      if (s.shots.has(sh.id)) continue;
      this.fx.impact(sh.x, sh.y, world.species[sh.sp]!.ability.style, sh.lv, t);
    }
    if (me?.alive && was?.alive && me.id === was.id) {
      const mine = s.creatures.get(me.id);
      const sp = world.species[me.sp]!;
      if (me.xp > was.xp && mine) this.floats.push({ text: `+${me.xp - was.xp}`, x: mine.x, y: mine.y - sp.r, t0: t, color: '#fff3a8' });
      if (me.sp !== was.sp) {
        this.hooks.evolved(me.sp);
        if (mine) this.burst(mine.x, mine.y, sp.r * 1.4, '#fff3a8', 26);
      }
    }
    if (me?.alive && !(was?.alive && was.id === me.id)) this.hooks.spawned(me);
    if (me && !me.alive && was?.alive) this.hooks.died(me);
  }

  private burst(x: number, y: number, r: number, color: string, n: number): void {
    const dot = cell(`dot:${color}`);
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU;
      const sp = 60 + Math.random() * 140;
      this.particles.push({ x: x + Math.cos(a) * r * 0.5, y: y + Math.sin(a) * r * 0.5, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp, life: 0, max: 0.4 + Math.random() * 0.3, r: 2 + Math.random() * 3, dot });
    }
  }

  private effects(c: CanvasRenderingContext2D, world: World, t: number, dt: number): void {
    const byId = this.byId;
    const wt = this.world;
    this.fx.draw(c, wt, t, dt, this.at);
    this.ghosts = this.ghosts.filter((g) => {
      const p = (t - g.t0) / g.dur;
      if (p >= 1) return false;
      const eater = byId.get(g.by);
      const e = p * p;
      const x = eater ? lerp(g.x, eater.x, e) : g.x;
      const y = eater ? lerp(g.y, eater.y, e) : g.y;
      c.globalAlpha = 1 - p * 0.6;
      if (g.food) {
        const kind = world.foods[g.kind]!;
        drawFood(c, kind, x, y, 1 - p * 0.7, t, 0);
      } else {
        const s = world.species[g.kind]!;
        drawAnimal(c, s.name, x, y, s.r * (1 - p * 0.75), g.a + p * 4, t, 0, 1, null, '', '', this.world);
      }
      c.globalAlpha = 1;
      return true;
    });
    const ps = this.particles;
    let n = 0;
    for (const q of ps) {
      q.life += dt;
      if (q.life >= q.max) continue;
      q.x += q.vx * dt;
      q.y += q.vy * dt;
      q.vx *= 1 - dt * 3;
      q.vy *= 1 - dt * 3;
      c.globalAlpha = 1 - q.life / q.max;
      put(c, q.dot, q.x, q.y, q.r);
      ps[n++] = q;
    }
    ps.length = n;
    c.globalAlpha = 1;
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    this.floats = this.floats.filter((f) => {
      const p = (t - f.t0) / 0.9;
      if (p >= 1) return false;
      c.globalAlpha = 1 - p;
      c.font = '700 18px ui-rounded, "Nunito", "Segoe UI", system-ui, sans-serif';
      c.lineWidth = 4;
      c.strokeStyle = 'rgba(30,45,25,0.7)';
      c.strokeText(f.text, f.x, f.y - 20 - p * 40);
      c.fillStyle = f.color;
      c.fillText(f.text, f.x, f.y - 20 - p * 40);
      c.globalAlpha = 1;
      return true;
    });
  }
}
