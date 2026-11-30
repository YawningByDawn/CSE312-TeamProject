import type { World as Camera } from './animals';
import { bakeData, type Cell, cell, pattern, put, sheet, tiles } from './art';
import { STYLE_COLOR } from './palette';
import type { Biome, Theme } from './types';

/** What weather to draw: a biome's, or in the Titan's Rift its theme's; null for none. */
export type Weather = Biome | Theme | null;

/** How many embers or fireflies each weather drawn flake by flake has. */
const WEATHER_COUNT: Record<string, number> = { swamp: 26, inferno: 55, bog: 22 };

/** The weathers that are baked tiles scrolling over the screen, two layers each: each layer's speed, px a second. */
const SCROLL: Record<string, [vx0: number, vy0: number, vx1: number, vy1: number]> = {
  tundra: [0, 63, 0, 48],
  blizzard: [243, 189, 205, 158],
  storm: [-260, 1230, -260, 1080],
  flood: [-260, 1230, -260, 1080],
};

/** A wash of colour over the screen for each weather. */
const WEATHER_TINT: Record<string, string> = {
  blizzard: 'rgba(235,245,255,0.16)',
  inferno: 'rgba(255,90,20,0.07)',
  storm: 'rgba(12,16,26,0.2)',
  flood: 'rgba(40,90,140,0.06)',
  bog: 'rgba(90,96,40,0.08)',
};

// Effects: what skills look like going off, and the weather of each biome. Everything here grows with a skill's
// level (0 to 5): more particles, wider rings, longer trails. What happens on the ground (a stomp's shockwaves, cracks
// and dent, a pull's vortex) is drawn under the creatures, with drawGround; what flies (debris, sparks, bolts, splashes)
// over them, with draw. Particles, dents and shots are baked cells (art/, the world bake) placed; rings, cracks, vortices
// and bolts are strokes. Particles live in world units; weather in screen space.

const TAU = Math.PI * 2;

type Shape = 'dot' | 'glow' | 'shard' | 'streak' | 'bubble' | 'puff' | 'spark';

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  life: number;
  max: number;
  r: number;
  look: readonly Cell[]; // its cell; a shard's, one a turn
  shape: Shape;
  rise: number; // drift up (negative y) a second
  spin: number;
  rot: number;
}

interface Ring {
  x: number;
  y: number;
  r0: number;
  r1: number;
  t0: number;
  dur: number;
  color: string;
  width: number;
  follow?: number; // a creature's id to stay on
  ground?: boolean; // drawn under the creatures
}

/** Where a stomp struck: a dent in the ground that fades. */
interface Dent {
  x: number;
  y: number;
  r: number;
  t0: number;
  look: Cell;
}

interface Vortex {
  x: number;
  y: number;
  r: number;
  t0: number;
  dur: number;
  style: string;
  arms: number;
  follow: number;
}

interface Crack {
  x: number;
  y: number;
  angles: number[];
  len: number;
  t0: number;
  color: string;
}

interface Bolt {
  pts: [number, number][];
  t0: number;
  color: string;
}

interface Flake {
  x: number;
  y: number;
  vx: number;
  vy: number;
  r: number;
  phase: number;
}

/** How each style throws its particles: the shape, how fast they rise, how long they last. */
const STYLE_PARTICLE: Record<string, { shape: Shape; rise: number; life: number; size: number }> = {
  dust: { shape: 'puff', rise: 10, life: 0.6, size: 7 },
  quake: { shape: 'shard', rise: 0, life: 0.6, size: 5 },
  roar: { shape: 'streak', rise: 0, life: 0.35, size: 3 },
  wind: { shape: 'streak', rise: 0, life: 0.4, size: 2.5 },
  fire: { shape: 'glow', rise: 60, life: 0.7, size: 6 },
  venom: { shape: 'bubble', rise: 25, life: 0.8, size: 5 },
  ink: { shape: 'puff', rise: 0, life: 0.9, size: 11 },
  water: { shape: 'dot', rise: -40, life: 0.6, size: 4 },
  gaze: { shape: 'spark', rise: 0, life: 0.45, size: 3 },
  frost: { shape: 'shard', rise: 0, life: 0.8, size: 5 },
  storm: { shape: 'spark', rise: 0, life: 0.35, size: 3 },
  blood: { shape: 'dot', rise: -70, life: 0.6, size: 2.5 },
};

const SHARDS = bakeData.particles.shardTurns;
const looks = new Map<string, readonly Cell[]>();
/** The cells a shape in a colour is placed from: a puff is a dot, a shard has one a turn, a streak is its own and a dot
 * (a streak shorter than wide). */
function look(shape: Shape, color: string): readonly Cell[] {
  const key = shape + color;
  let l = looks.get(key);
  if (!l) {
    if (shape === 'shard') l = Array.from({ length: SHARDS }, (_, j) => cell(`shard:${color}:${j}`));
    else if (shape === 'streak') l = [cell(`streak:${color}`), cell(`dot:${color}`)];
    else l = [cell(`${shape === 'puff' ? 'dot' : shape}:${color}`)];
    looks.set(key, l);
  }
  return l;
}

const MIST = cell('weather:mist');
const FIREFLY = cell('weather:firefly');

/** Keeps the items of `a` that `f` keeps, in place: no new array a frame. */
function keep<T>(a: T[], f: (x: T) => boolean): void {
  let n = 0;
  for (let i = 0; i < a.length; i++) if (f(a[i]!)) a[n++] = a[i]!;
  a.length = n;
}

/** Places cell k in the frame whose x axis is (ax, ay) and y axis (bx, by), at x, y in the world, under the camera. */
function placeIn(c: CanvasRenderingContext2D, cam: Camera, k: Cell, ax: number, ay: number, bx: number, by: number, x: number, y: number): void {
  c.setTransform(cam.k * ax, cam.k * ay, cam.k * bx, cam.k * by, cam.k * x + cam.e, cam.k * y + cam.f);
  c.drawImage(sheet, k.sx, k.sy, k.sw, k.sh, k.x, k.y, k.w, k.h);
}

export class Fx {
  private parts: Particle[] = [];
  private rings: Ring[] = [];
  private vortices: Vortex[] = [];
  private cracks: Crack[] = [];
  private dents: Dent[] = [];
  private bolts: Bolt[] = [];
  private trails = new Map<number, { x: number; y: number }[]>();
  private flakes: Flake[] = [];
  private weatherKind: Weather = null;
  private flash = 0; // a lightning flash, fading
  private bolt: [number, number][] = [];
  private sheets = new Map<string, CanvasPattern>(); // the weather's tiles as patterns

  /** Throws n particles of a style out from x, y. */
  emit(style: string, x: number, y: number, n: number, speed: number, spread = TAU, dir = 0): void {
    const p = STYLE_PARTICLE[style] ?? STYLE_PARTICLE.dust!;
    const [main, light] = STYLE_COLOR[style] ?? ['#fff', '#fff'];
    for (let i = 0; i < n && this.parts.length < 900; i++) {
      const a = dir + (Math.random() - 0.5) * spread;
      const v = speed * (0.4 + Math.random() * 0.8);
      this.parts.push({
        x, y, vx: Math.cos(a) * v, vy: Math.sin(a) * v, life: 0, max: p.life * (0.7 + Math.random() * 0.6),
        r: p.size * (0.6 + Math.random() * 0.8), look: look(p.shape, Math.random() < 0.5 ? main : light), shape: p.shape, rise: p.rise,
        spin: (Math.random() - 0.5) * 8, rot: Math.random() * TAU,
      });
    }
  }

  /** A stomp: shockwaves out to its reach, cracks in the ground, and debris; more of each as the level grows. */
  stomp(x: number, y: number, r: number, reach: number, style: string, lv: number, t: number, follow: number): void {
    const [main, light] = STYLE_COLOR[style] ?? ['#fff', '#fff'];
    const waves = 1 + Math.ceil(lv / 2);
    for (let i = 0; i < waves; i++) {
      this.rings.push({ x, y, r0: r, r1: reach * (1 - i * 0.12), t0: t + i * 0.08, dur: 0.5, color: i % 2 ? light : main, width: 10 + lv * 2, follow, ground: true });
    }
    this.rings.push({ x, y, r0: r * 0.5, r1: r * 1.6, t0: t, dur: 0.25, color: '#ffffff', width: 6, ground: true }); // the flash
    if (style !== 'water' && style !== 'roar' && style !== 'wind') {
      const n = 6 + lv * 2;
      this.cracks.push({ x, y, angles: Array.from({ length: n }, (_, k) => (k / n) * TAU + Math.random() * 0.4), len: reach * 0.8, t0: t, color: style === 'fire' ? '#ff7a1a' : style === 'frost' ? '#bff0ff' : '#3a2a18' });
      this.dents.push({ x, y, r: r * 1.3 + reach * 0.25, t0: t, look: cell(`dent:${style === 'fire' ? '255,110,30' : style === 'frost' ? '220,245,255' : '58,42,24'}`) });
    }
    for (let k = 0; k < 2 + lv; k++) this.emit(style, x, y, 8, reach * 1.6);
    if (style === 'storm' || lv >= 4) this.lightning(x, y, reach, main, 2 + lv);
  }

  /** A pull: a vortex spinning in from its reach, and particles sucked along. */
  pull(x: number, y: number, reach: number, style: string, lv: number, t: number, follow: number): void {
    this.vortices.push({ x, y, r: reach, t0: t, dur: 0.6 + lv * 0.05, style, arms: 3 + Math.floor(lv / 2), follow });
    const n = 18 + lv * 8;
    const [main, light] = STYLE_COLOR[style] ?? ['#fff', '#fff'];
    for (let i = 0; i < n && this.parts.length < 900; i++) {
      const a = Math.random() * TAU;
      const d = reach * (0.6 + Math.random() * 0.4);
      const px = x + Math.cos(a) * d;
      const py = y + Math.sin(a) * d;
      const inward = d * 1.6;
      const swirl = a + Math.PI / 2;
      this.parts.push({
        x: px, y: py, vx: -Math.cos(a) * inward + Math.cos(swirl) * inward * 0.6, vy: -Math.sin(a) * inward + Math.sin(swirl) * inward * 0.6,
        life: 0, max: 0.55, r: 3 + Math.random() * 4, look: look('dot', i % 2 ? main : light), shape: 'dot', rise: 0, spin: 0, rot: 0,
      });
    }
  }

  /** A flash at the mouth as a creature spits, or at the start of a charge. */
  burst(x: number, y: number, style: string, lv: number, dir: number, spread = 1.2): void {
    this.emit(style, x, y, 6 + lv * 3, 160 + lv * 30, spread, dir);
  }

  /** A shot landing: a splash in its style, bigger with its level. */
  impact(x: number, y: number, style: string, lv: number, t: number): void {
    const [main] = STYLE_COLOR[style] ?? ['#fff'];
    this.rings.push({ x, y, r0: 4, r1: 30 + lv * 10, t0: t, dur: 0.3, color: main, width: 5 + lv });
    this.emit(style, x, y, 10 + lv * 5, 140 + lv * 30);
    if (style === 'storm') this.lightning(x, y, 50 + lv * 15, main, 2 + Math.floor(lv / 2));
  }

  /** Jagged bolts out from a point. */
  lightning(x: number, y: number, reach: number, color: string, n: number): void {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * TAU;
      const pts: [number, number][] = [[x, y]];
      let px = x;
      let py = y;
      for (let k = 1; k <= 6; k++) {
        px = x + Math.cos(a) * reach * (k / 6) + (Math.random() - 0.5) * reach * 0.18;
        py = y + Math.sin(a) * reach * (k / 6) + (Math.random() - 0.5) * reach * 0.18;
        pts.push([px, py]);
      }
      this.bolts.push({ pts, t0: performance.now() / 1000, color });
    }
  }

  /** A shot in flight: a glowing ball, longer than wide along its way, with a trail of dots behind it that thin out,
   * both bigger with its level. Leaves the context under the camera. */
  shot(c: CanvasRenderingContext2D, cam: Camera, id: number, x: number, y: number, ang: number, r: number, style: string, lv: number, t: number): void {
    const [main, light] = STYLE_COLOR[style] ?? ['#fff', '#fff'];
    const trail = this.trails.get(id) ?? [];
    const end = trail.length > 8 + lv * 3 ? trail.shift()! : { x: 0, y: 0 };
    end.x = x;
    end.y = y;
    trail.push(end);
    this.trails.set(id, trail);
    const dark = look('dot', main)[0]!;
    const pale = look('dot', light)[0]!;
    for (let i = 1; i < trail.length; i++) {
      const k = i / trail.length;
      c.globalAlpha = k * 0.7;
      put(c, i % 2 ? dark : pale, trail[i]!.x, trail[i]!.y, r * 0.8 * k);
    }
    c.globalAlpha = 1;
    const cos = Math.cos(ang);
    const sin = Math.sin(ang);
    placeIn(c, cam, look('glow', main)[0]!, cos * r * 1.5, sin * r * 1.5, -sin * r, cos * r, x, y);
    c.setTransform(cam.k, 0, 0, cam.k, cam.e, cam.f);
    put(c, pale, x + cos * r * 0.3, y + sin * r * 0.3, r * (0.55 + Math.sin(t * 20) * 0.08));
    if (Math.random() < 0.4 + lv * 0.1) this.emit(style, x, y, 1, 30); // sparks shed along the way
  }

  /** Forgets the trails of shots that are gone. */
  keepTrails(ids: Set<number>): void {
    for (const id of this.trails.keys()) if (!ids.has(id)) this.trails.delete(id);
  }

  /** What happens on the ground: dents, cracks, shockwaves and vortices, under the creatures. */
  drawGround(c: CanvasRenderingContext2D, t: number, at: (id: number) => { x: number; y: number } | undefined): void {
    keep(this.dents, (d) => {
      const p = (t - d.t0) / 1.1;
      if (p >= 1) return false;
      c.globalAlpha = 1 - p;
      put(c, d.look, d.x, d.y, d.r);
      return true;
    });
    c.globalAlpha = 1;
    keep(this.cracks, (k) => {
      const p = (t - k.t0) / 0.9;
      if (p >= 1) return false;
      c.globalAlpha = 1 - p;
      c.strokeStyle = k.color;
      c.lineWidth = 4 * (1 - p) + 1;
      c.lineCap = 'round';
      for (const a of k.angles) {
        const grow = Math.min(1, p * 5);
        c.beginPath();
        c.moveTo(k.x, k.y);
        let x = k.x;
        let y = k.y;
        for (let s = 1; s <= 4; s++) {
          const d = k.len * grow * (s / 4);
          x = k.x + Math.cos(a + Math.sin(s * 3 + a) * 0.18) * d;
          y = k.y + Math.sin(a + Math.sin(s * 3 + a) * 0.18) * d;
          c.lineTo(x, y);
        }
        c.stroke();
      }
      c.globalAlpha = 1;
      return true;
    });
    this.drawRings(c, t, at, true);
    keep(this.vortices, (v) => {
      const p = (t - v.t0) / v.dur;
      if (p >= 1) return false;
      const pos = at(v.follow);
      const x = pos?.x ?? v.x;
      const y = pos?.y ?? v.y;
      const [main, light] = STYLE_COLOR[v.style] ?? ['#fff', '#fff'];
      const r = v.r * (1 - p * 0.75);
      c.lineCap = 'round';
      for (let k = 0; k < v.arms; k++) {
        const start = (k / v.arms) * TAU + t * 7;
        c.globalAlpha = (1 - p) * 0.8;
        c.strokeStyle = k % 2 ? main : light;
        c.lineWidth = 6 * (1 - p) + 2;
        c.beginPath();
        for (let s = 0; s <= 24; s++) {
          const f = s / 24;
          const a = start + f * 4.2;
          const d = r * (1 - f * 0.85);
          c.lineTo(x + Math.cos(a) * d, y + Math.sin(a) * d);
        }
        c.stroke();
      }
      c.globalAlpha = (1 - p) * 0.25;
      c.beginPath();
      c.arc(x, y, r, 0, TAU);
      c.fillStyle = main;
      c.fill();
      c.globalAlpha = 1;
      return true;
    });
  }

  /** What flies: splashes, bolts and particles, over the creatures; leaves the context under the camera. */
  draw(c: CanvasRenderingContext2D, cam: Camera, t: number, dt: number, at: (id: number) => { x: number; y: number } | undefined): void {
    this.drawRings(c, t, at, false);
    const now = performance.now() / 1000;
    keep(this.bolts, (b) => {
      const p = (now - b.t0) / 0.25;
      if (p >= 1) return false;
      c.save();
      c.globalAlpha = 1 - p;
      c.shadowColor = b.color;
      c.shadowBlur = 12;
      for (const [w, color] of [[5, b.color], [2, '#ffffff']] as const) {
        c.strokeStyle = color;
        c.lineWidth = w;
        c.beginPath();
        for (const [x, y] of b.pts) c.lineTo(x, y);
        c.stroke();
      }
      c.restore();
      return true;
    });
    let turned = false; // a streak set its own transform
    const straight = (): void => {
      if (turned) c.setTransform(cam.k, 0, 0, cam.k, cam.e, cam.f);
      turned = false;
    };
    keep(this.parts, (q) => {
      q.life += dt;
      if (q.life >= q.max) return false;
      q.x += q.vx * dt;
      q.y += q.vy * dt - q.rise * dt;
      q.vx *= 1 - dt * 3;
      q.vy *= 1 - dt * 3;
      q.rot += q.spin * dt;
      const k = 1 - q.life / q.max;
      c.globalAlpha = q.shape === 'puff' ? k * 0.55 : k;
      if (q.shape === 'streak') { // from where it was 0.06 s ago to where it is, q.r wide; shorter than wide, a dot
        const vx = q.vx * 0.06;
        const vy = q.vy * 0.06;
        const len = Math.hypot(vx, vy);
        if (len >= q.r) {
          const w = (q.r * 3) / len;
          placeIn(c, cam, q.look[0]!, vx, vy, -vy * w, vx * w, q.x - vx, q.y - vy);
          turned = true;
          return true;
        }
      }
      straight();
      switch (q.shape) {
        case 'glow':
          put(c, q.look[0]!, q.x, q.y, q.r * (0.5 + k * 0.5));
          break;
        case 'shard': // a diamond is the same turned half a turn: the nearest of its turns
          put(c, q.look[Math.round((((q.rot % Math.PI) + Math.PI) % Math.PI) / (Math.PI / SHARDS)) % SHARDS]!, q.x, q.y, q.r);
          break;
        case 'streak':
          put(c, q.look[1]!, q.x, q.y, q.r / 2);
          break;
        case 'puff':
          put(c, q.look[0]!, q.x, q.y, q.r * (1.6 - k * 0.6));
          break;
        case 'dot':
          put(c, q.look[0]!, q.x, q.y, q.r * k + 0.5);
          break;
        default: // bubble, spark
          put(c, q.look[0]!, q.x, q.y, q.r);
      }
      return true;
    });
    straight();
    c.globalAlpha = 1;
  }

  /** The rings on the ground, or the ones in the air. */
  private drawRings(c: CanvasRenderingContext2D, t: number, at: (id: number) => { x: number; y: number } | undefined, ground: boolean): void {
    keep(this.rings, (g) => {
      if (!!g.ground !== ground) return true;
      const p = (t - g.t0) / g.dur;
      if (p >= 1) return false;
      if (p < 0) return true;
      const pos = g.follow !== undefined ? at(g.follow) : undefined;
      const x = pos?.x ?? g.x;
      const y = pos?.y ?? g.y;
      const ease = 1 - (1 - p) * (1 - p);
      c.globalAlpha = (1 - p) * 0.85;
      c.strokeStyle = g.color;
      c.lineWidth = g.width * (1 - p) + 1.5;
      c.beginPath();
      c.arc(x, y, Math.max(1, g.r0 + (g.r1 - g.r0) * ease), 0, TAU);
      c.stroke();
      c.globalAlpha = 1;
      return true;
    });
  }

  /** The weather where the camera is, over the whole screen: snow in Frostmarch, fireflies in Mirewood, and in the
   * Titan's Rift whatever its apex brings: a blizzard, rising embers, a thunderstorm, rain, or a misty bog. Snow, driven
   * snow and rain are baked tiles, two layers scrolling at their speeds; fireflies and mist are cells. */
  weather(c: CanvasRenderingContext2D, w: number, h: number, kind: Weather, t: number, dt: number): void {
    if (kind !== this.weatherKind) {
      this.weatherKind = kind;
      this.flakes = [];
    }
    const tint = WEATHER_TINT[kind ?? ''];
    if (tint) {
      c.fillStyle = tint;
      c.fillRect(0, 0, w, h);
    }
    const scroll = SCROLL[kind ?? ''];
    if (scroll) {
      for (let li = 0; li < 2; li++) {
        const name = `weather-${kind}-${li}`;
        let pat = this.sheets.get(name);
        if (!pat) this.sheets.set(name, (pat = pattern(c, name)));
        const T = tiles.get(name)!.width;
        const sway = kind === 'tundra' ? Math.sin(t + li * 2) * 15 : 0; // snow drifts side to side as it falls
        const ox = (((t * scroll[li * 2]! + sway) % T) + T) % T;
        const oy = (((t * scroll[li * 2 + 1]!) % T) + T) % T;
        c.translate(ox, oy);
        c.fillStyle = pat;
        c.fillRect(-ox, -oy, w, h);
        c.translate(-ox, -oy);
      }
    }
    if (kind === 'bog') { // slow banks of mist
      for (let k = 0; k < 5; k++) put(c, MIST, ((t * 14 + k * 397) % (w + 600)) - 300, h * (0.15 + 0.17 * k));
    }
    const want = WEATHER_COUNT[kind ?? ''] ?? 0;
    while (this.flakes.length < want) {
      this.flakes.push({ x: Math.random() * w, y: Math.random() * h, vx: (Math.random() - 0.5) * 20, vy: 0, r: 1 + Math.random() * 2.5, phase: Math.random() * TAU });
    }
    for (const f of this.flakes) {
      if (kind === 'inferno') {
        f.x += Math.sin(t * 2 + f.phase) * 18 * dt;
        f.y -= (40 + f.r * 22) * dt;
      } else { // fireflies
        f.x += Math.sin(t * 0.7 + f.phase) * 12 * dt;
        f.y += Math.cos(t * 0.9 + f.phase) * 12 * dt;
      }
      if (f.y > h + 20) f.y = -20;
      if (f.y < -20) f.y = h + 20;
      if (f.x > w + 20) f.x = -20;
      if (f.x < -20) f.x = w + 20;
    }
    if (kind === 'inferno') { // embers, flickering between two colours
      for (const [hot, color] of [[true, 'rgba(255,190,70,0.9)'], [false, 'rgba(255,100,30,0.85)']] as const) {
        c.fillStyle = color;
        for (const f of this.flakes) {
          if (Math.sin(t * 7 + f.phase) > 0 === hot) c.fillRect(f.x - f.r * 0.7, f.y - f.r * 0.7, f.r * 1.4, f.r * 1.4);
        }
      }
    } else if (want) { // fireflies: a soft dot in a fainter one, breathing
      for (const f of this.flakes) {
        c.globalAlpha = (Math.sin(t * 2 + f.phase) + 1) / 2;
        put(c, FIREFLY, f.x, f.y, f.r);
      }
      c.globalAlpha = 1;
    }
    if (kind === 'storm') { // now and then, lightning
      if (this.flash <= 0 && Math.random() < dt / 4) {
        this.flash = 1;
        let x = w * (0.15 + Math.random() * 0.7);
        this.bolt = [[x, -10]];
        for (let y = 0; y < h * 0.75; y += 40 + Math.random() * 40) this.bolt.push([(x += (Math.random() - 0.5) * 90), y]);
      }
      if (this.flash > 0) {
        c.fillStyle = `rgba(235,240,255,${0.32 * this.flash})`;
        c.fillRect(0, 0, w, h);
        if (this.flash > 0.6) {
          c.strokeStyle = 'rgba(255,250,210,0.95)';
          c.lineWidth = 4;
          c.lineCap = 'round';
          c.beginPath();
          for (const [x, y] of this.bolt) c.lineTo(x, y);
          c.stroke();
        }
        this.flash = Math.max(0, this.flash - dt * 2.5);
      }
    }
  }
}
