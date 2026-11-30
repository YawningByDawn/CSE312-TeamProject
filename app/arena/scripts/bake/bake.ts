// The creature bake, run in a browser page (creatures.cjs): every species' painter is recorded into its part tree and
// its cells, and the cells packed into one atlas (src/animals.ts reads both). For each cell it also makes:
// - its light: LIGHTS overlays at a quarter of its resolution, one for each direction the light can come from in its
//   frame: white toward the light and dark away from it over its solid fills (what a lit fill was), and a soft gloss on
//   its big round parts, each overlay hidden under what was painted over it;
// - its silhouettes for the rings, grown by RING css px at the view scale RING_AT, red and green, at RING_RES of its
//   resolution;
// - its blink: the painter run again with its eyes shut; where a cell differs, that part of it shut.
// A species is baked at its radius times PX device px a unit (src/rig.ts units are radii): sharp up to a view scale of
// PX, the smallest tier's view on a 1080 px tall screen; closer (up to 1.8, that view on a 1440 px screen) it is scaled
// up. Cells with the same pixels (a serpent's segments' silhouettes) share one picture in the atlas.

import { BODY_COLOR, DRAWS } from './animals';
import type { Cell, Manifest, Node } from '../../src/animals';
import { bake, type Ctx, type Recorder } from './shapes';
import { LIGHTS, TAU } from '../../src/rig';

const PX = 1.35;
const REACH = 3.8; // how far a part reaches from the creature's centre, radii: the cell canvases' half side
const LIGHT_RES = 0.25;
const RING = 3.5;
const RING_AT = 0.8;
const RING_RES = 0.35;
const COLORS: Record<string, string> = { r: '#ff3b30', g: '#3ddc57' };
const PAD = 2; // px of air round each cell in the atlas: no neighbour bleeds into a cell drawn small

/** A cell's picture before it is packed: its canvas, the rect of it in use, px a unit and its origin in the canvas. */
interface Pic {
  cv: HTMLCanvasElement;
  x: number;
  y: number;
  w: number;
  h: number;
  k: number;
  ox: number;
  oy: number;
}

const canvas = (w: number, h: number): HTMLCanvasElement => {
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.ceil(w));
  cv.height = Math.max(1, Math.ceil(h));
  return cv;
};
const ctx = (cv: HTMLCanvasElement): Ctx => cv.getContext('2d', { willReadFrequently: true })!;

/** The rect of cv's pixels that are not clear, or null. */
function bounds(cv: HTMLCanvasElement): { x: number; y: number; w: number; h: number } | null {
  const d = ctx(cv).getImageData(0, 0, cv.width, cv.height).data;
  let x0 = cv.width, y0 = cv.height, x1 = -1, y1 = -1;
  for (let y = 0; y < cv.height; y++) {
    for (let x = 0; x < cv.width; x++) {
      if (d[(y * cv.width + x) * 4 + 3]! > 2) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

/** The rect where a and b (the same size) differ, or null. */
function differ(a: HTMLCanvasElement, b: HTMLCanvasElement): { x: number; y: number; w: number; h: number } | null {
  const da = ctx(a).getImageData(0, 0, a.width, a.height).data;
  const db = ctx(b).getImageData(0, 0, b.width, b.height).data;
  let x0 = a.width, y0 = a.height, x1 = -1, y1 = -1;
  for (let i = 0; i < da.length; i += 4) {
    if (Math.abs(da[i]! - db[i]!) + Math.abs(da[i + 1]! - db[i + 1]!) + Math.abs(da[i + 2]! - db[i + 2]!) + Math.abs(da[i + 3]! - db[i + 3]!) > 6) {
      const p = i / 4;
      const x = p % a.width;
      const y = (p - x) / a.width;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;
    }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
}

const pic = (cv: HTMLCanvasElement, k: number, ox: number, oy: number): Pic | null => {
  const b = bounds(cv);
  return b && { cv, ...b, k, ox, oy };
};

const SOLID = /^#[0-9a-f]{6}$/i;

interface State {
  m: DOMMatrix;
  fillStyle: string | CanvasGradient | CanvasPattern;
  strokeStyle: string | CanvasGradient | CanvasPattern;
  lineWidth: number;
  lineCap: CanvasLineCap;
  lineJoin: CanvasLineJoin;
  globalAlpha: number;
  shadowColor: string;
  shadowBlur: number;
  dash: number[];
}

/** A sink: a canvas the painter's calls go to, with the transform its unit space has. */
interface Sink {
  g: Ctx;
  base: DOMMatrix;
  role: 'cell' | 'mask' | 'gloss';
}

/** One cell being recorded: its picture and, when lit, its mask of solid fills and its glosses, one per light. */
interface Open {
  name: string;
  cell: HTMLCanvasElement;
  mask: HTMLCanvasElement | null;
  gloss: HTMLCanvasElement[];
  sinks: Sink[];
  depth: number; // the save depth it opened at
  ox: number; // its origin's local x in the creature's frame
  own: boolean;
}

/** One species' bake: its tree and every cell's pictures by name. */
class Species implements Recorder {
  readonly pics = new Map<string, Pic>();
  readonly canvases = new Map<string, HTMLCanvasElement>(); // every cell's whole canvas, for the blink's diff
  private lists: Node[][] = [];
  private open: Open | null = null;
  private seq = 0;
  private own = false; // the frame the open list's cells are in
  private states: State[] = [];
  private st: State;
  readonly k: number;
  private readonly side: number;
  readonly proxy: Ctx;

  constructor(readonly name: string, r: number, readonly shut: boolean, readonly glosses: Map<string, number>) {
    this.k = r * PX;
    this.side = Math.ceil(REACH * 2 * this.k);
    this.st = {
      m: new DOMMatrix(), fillStyle: '#000', strokeStyle: '#000', lineWidth: 0.06, lineCap: 'butt', lineJoin: 'round',
      globalAlpha: 1, shadowColor: 'rgba(0,0,0,0)', shadowBlur: 0, dash: [],
    };
    this.proxy = this.makeProxy();
  }

  /** The root list of the species, recorded from its painter. */
  record(draw: (c: Ctx) => void): Node[] {
    return this.into(() => draw(this.proxy));
  }

  // ---- Recorder

  cut(): void {
    const o = this.open;
    if (!o) return;
    this.open = null;
    this.canvases.set(o.name, o.cell);
    const node: Node = { c: o.name };
    if (!this.shut) {
      const half = o.cell.width / 2;
      const p = pic(o.cell, this.k, half - o.ox * this.k, half);
      if (!p) return;
      this.pics.set(o.name, p);
      if (o.mask && this.light(o)) node.l = 1;
    }
    this.lists.at(-1)!.push(node);
  }

  into(draw: () => void, own = false): Node[] {
    this.cut();
    const list: Node[] = [];
    this.lists.push(list);
    const wasOwn = this.own;
    const wasM = this.st.m;
    this.own = own;
    if (own) this.st.m = new DOMMatrix();
    draw();
    this.cut();
    this.own = wasOwn;
    this.st.m = wasM;
    this.lists.pop();
    return list;
  }

  add(node: Node): void {
    this.cut();
    this.lists.at(-1)!.push(node);
  }

  gloss(x: number, y: number, rx: number, ry: number, rot: number): void {
    const o = this.open;
    if (!o || !o.mask) return;
    const m = this.st.m;
    const turned = Math.atan2(m.b, m.a);
    for (const [d, s] of o.sinks.filter((s) => s.role === 'gloss').entries()) {
      const g = s.g;
      g.save();
      g.setTransform(s.base.multiply(m));
      g.translate(x, y);
      g.rotate(rot);
      g.scale(rx, ry);
      const a = (d / LIGHTS) * TAU - rot - turned;
      const gx = Math.cos(a) * 0.42;
      const gy = Math.sin(a) * 0.42;
      const grad = g.createRadialGradient(gx, gy, 0, gx, gy, 0.85);
      grad.addColorStop(0, 'rgba(255,255,255,0.32)');
      grad.addColorStop(0.5, 'rgba(255,255,255,0.08)');
      grad.addColorStop(1, 'rgba(255,255,255,0)');
      g.globalCompositeOperation = 'source-over';
      g.globalAlpha = 1;
      g.shadowBlur = 0;
      g.beginPath();
      g.arc(0, 0, 1, 0, TAU);
      g.fillStyle = grad;
      g.fill();
      g.restore();
    }
  }

  cell(draw: () => void, ox = 0): string {
    this.cut();
    const list: Node[] = [];
    this.lists.push(list);
    this.begin(false, ox);
    draw();
    const name = this.open!.name;
    this.cut();
    this.lists.pop();
    return name;
  }

  // ---- recording

  /** Opens a cell: lit unless `flat`, its origin at local x = ox. */
  private begin(lit: boolean, ox = 0): void {
    const name = `${this.name}:${this.seq++}`;
    const cell = canvas(this.side, this.side);
    const half = this.side / 2;
    const base = new DOMMatrix().translate(half - ox * this.k, half).scale(this.k);
    const sinks: Sink[] = [{ g: ctx(cell), base, role: 'cell' }];
    let mask: HTMLCanvasElement | null = null;
    const gloss: HTMLCanvasElement[] = [];
    if (lit && !this.shut) {
      const kl = this.k * LIGHT_RES;
      const sl = Math.ceil(REACH * 2 * kl);
      const bl = new DOMMatrix().translate(sl / 2, sl / 2).scale(kl);
      mask = canvas(sl, sl);
      sinks.push({ g: ctx(mask), base: bl, role: 'mask' });
      for (let d = 0; d < LIGHTS; d++) {
        const cv = canvas(sl, sl);
        gloss.push(cv);
        sinks.push({ g: ctx(cv), base: bl, role: 'gloss' });
      }
    }
    this.open = { name, cell, mask, gloss, sinks, depth: this.states.length, ox, own: this.own };
    for (const s of sinks) this.apply(s);
  }

  /** The open cell, opened (lit) if none is. */
  private sinks(): Sink[] {
    if (!this.open) this.begin(true);
    return this.open!.sinks;
  }

  private apply(s: Sink): void {
    const g = s.g;
    const st = this.st;
    g.setTransform(s.base.multiply(st.m));
    g.lineWidth = st.lineWidth;
    g.lineCap = st.lineCap;
    g.lineJoin = st.lineJoin;
    g.setLineDash(st.dash);
    if (s.role === 'cell') {
      g.fillStyle = st.fillStyle;
      g.strokeStyle = st.strokeStyle;
      g.globalAlpha = st.globalAlpha;
      g.shadowColor = st.shadowColor;
      g.shadowBlur = st.shadowBlur * (this.k / 60); // the painters' glows were px at a creature of about 60 px a unit
    }
  }

  private transform(m: DOMMatrix): void {
    this.st.m = m;
    if (this.open) for (const s of this.open.sinks) s.g.setTransform(s.base.multiply(m));
  }

  private fill(): void {
    const st = this.st;
    const solid = typeof st.fillStyle === 'string' && SOLID.test(st.fillStyle) && st.globalAlpha === 1;
    for (const s of this.sinks()) {
      const g = s.g;
      if (s.role === 'cell') {
        g.fill();
        continue;
      }
      g.globalAlpha = st.globalAlpha;
      g.globalCompositeOperation = s.role === 'mask' && solid ? 'source-over' : 'destination-out';
      g.fillStyle = '#fff';
      g.fill();
      g.globalCompositeOperation = 'source-over';
    }
  }

  private stroke(): void {
    for (const s of this.sinks()) {
      const g = s.g;
      if (s.role === 'cell') {
        g.stroke();
        continue;
      }
      g.globalAlpha = this.st.globalAlpha;
      g.globalCompositeOperation = 'destination-out';
      g.strokeStyle = '#fff';
      g.stroke();
      g.globalCompositeOperation = 'source-over';
    }
  }

  /** The cell's overlays: false when it has no solid fill to light. */
  private light(o: Open): boolean {
    if (!bounds(o.mask!)) return false;
    const kl = this.k * LIGHT_RES;
    const sl = o.mask!.width;
    for (let d = 0; d < LIGHTS; d++) {
      const cv = canvas(sl, sl);
      const g = ctx(cv);
      g.setTransform(kl, 0, 0, kl, sl / 2, sl / 2);
      const lx = Math.cos((d / LIGHTS) * TAU);
      const ly = Math.sin((d / LIGHTS) * TAU);
      const grad = g.createLinearGradient(lx * 1.15, ly * 1.15, -lx * 1.15, -ly * 1.15);
      grad.addColorStop(0, 'rgba(255,255,255,0.28)');
      grad.addColorStop(0.45, 'rgba(255,255,255,0)');
      grad.addColorStop(0.45, 'rgba(0,0,0,0)');
      grad.addColorStop(1, 'rgba(0,0,0,0.3)');
      g.fillStyle = grad;
      g.fillRect(-REACH, -REACH, REACH * 2, REACH * 2);
      g.setTransform(1, 0, 0, 1, 0, 0);
      g.globalCompositeOperation = 'destination-in';
      g.drawImage(o.mask!, 0, 0);
      g.globalCompositeOperation = 'source-over';
      g.drawImage(o.gloss[d]!, 0, 0);
      const p = pic(cv, kl, sl / 2, sl / 2);
      if (p) this.pics.set(`${o.name}/l${d}`, p);
    }
    return true;
  }

  private makeProxy(): Ctx {
    const self = this;
    const st = (): State => self.st;
    const path = (k: string) => (...a: unknown[]): void => {
      for (const s of self.sinks()) (s.g as unknown as Record<string, (...a: unknown[]) => void>)[k]!(...a);
    };
    const p = {
      beginPath: path('beginPath'), closePath: path('closePath'), moveTo: path('moveTo'), lineTo: path('lineTo'),
      quadraticCurveTo: path('quadraticCurveTo'), bezierCurveTo: path('bezierCurveTo'), arc: path('arc'), ellipse: path('ellipse'),
      rect: path('rect'), clip: path('clip'),
      fill: () => self.fill(),
      stroke: () => self.stroke(),
      save: () => {
        self.states.push({ ...self.st, dash: [...self.st.dash] });
        if (self.open) for (const s of self.open.sinks) s.g.save();
      },
      restore: () => {
        const was = self.states.pop()!;
        if (self.open && self.open.depth < self.states.length + 1) for (const s of self.open.sinks) s.g.restore();
        self.st = was;
        if (self.open) for (const s of self.open.sinks) self.apply(s);
      },
      translate: (x: number, y: number) => self.transform(st().m.translate(x, y)),
      rotate: (a: number) => self.transform(st().m.rotate((a * 180) / Math.PI)),
      scale: (x: number, y: number) => self.transform(st().m.scale(x, y)),
      setLineDash: (d: number[]) => {
        st().dash = [...d];
        if (self.open) for (const s of self.open.sinks) s.g.setLineDash(d);
      },
    };
    const styles = ['fillStyle', 'strokeStyle', 'lineWidth', 'lineCap', 'lineJoin', 'globalAlpha', 'shadowColor', 'shadowBlur'] as const;
    for (const k of styles) {
      Object.defineProperty(p, k, {
        get: () => st()[k],
        set: (v: never) => {
          (st() as unknown as Record<string, unknown>)[k] = v;
          if (self.open) for (const s of self.open.sinks) self.apply(s);
        },
      });
    }
    return p as unknown as Ctx;
  }
}

/** The silhouette of a cell for a ring: grown by `grow` units, at RING_RES of its resolution, in `color`. */
function silhouette(p: Pic, grow: number, color: string): Pic {
  const k = Math.max(6, p.k * RING_RES);
  const s = k / p.k;
  const g = grow * k;
  const pad = Math.ceil(g) + 2;
  const cv = canvas(p.w * s + pad * 2, p.h * s + pad * 2);
  const c = ctx(cv);
  for (let i = 0; i <= 16; i++) {
    const a = (i / 16) * TAU;
    const r = i === 16 ? 0 : g;
    c.drawImage(p.cv, p.x, p.y, p.w, p.h, pad + Math.cos(a) * r, pad + Math.sin(a) * r, p.w * s, p.h * s);
  }
  c.globalCompositeOperation = 'source-in';
  c.fillStyle = color;
  c.fillRect(0, 0, cv.width, cv.height);
  return { cv, x: 0, y: 0, w: cv.width, h: cv.height, k, ox: pad + (p.ox - p.x) * s, oy: pad + (p.oy - p.y) * s };
}

/** A picture's content key: its size and a hash of its pixels. */
function key(p: Pic): string {
  const d = new Uint32Array(ctx(p.cv).getImageData(p.x, p.y, p.w, p.h).data.buffer);
  let h = 2166136261;
  for (let i = 0; i < d.length; i++) h = Math.imul(h ^ d[i]!, 16777619);
  return `${p.w}x${p.h}:${h >>> 0}`;
}

/** Packs the pictures into one atlas, each distinct picture once (cells with the same pixels share it), tallest first,
 * each where it sits highest on the skyline of those placed before it. */
function pack(pics: Map<string, Pic>, width: number): { cv: HTMLCanvasElement; cells: Record<string, Cell> } {
  const unique = new Map<string, Pic>();
  const of = new Map<string, string>();
  for (const [name, p] of pics) {
    const k = key(p);
    if (!unique.has(k)) unique.set(k, p);
    of.set(name, k);
  }
  const order = [...unique.entries()].sort((a, b) => b[1].h - a[1].h || b[1].w - a[1].w);
  const sky: [x: number, y: number][] = [[0, 0]]; // the skyline: from each x to the next, its top
  const at = new Map<string, [number, number]>();
  let height = 0;
  for (const [k, p] of order) {
    const w = p.w + PAD * 2;
    let best = -1, bestY = Infinity;
    for (let i = 0; i < sky.length; i++) {
      const x = sky[i]![0];
      if (x + w > width) break;
      let y = 0;
      for (let j = i; j < sky.length && sky[j]![0] < x + w; j++) y = Math.max(y, sky[j]![1]);
      if (y < bestY) [best, bestY] = [i, y];
    }
    const x = sky[best]![0];
    const top = bestY + p.h + PAD * 2;
    at.set(k, [x + PAD, bestY + PAD]);
    height = Math.max(height, top);
    // the skyline under [x, x + w) rises to top; what it covered past x + w keeps its own top
    let j = best;
    while (j + 1 < sky.length && sky[j + 1]![0] < x + w) j++;
    const end = j + 1 < sky.length ? sky[j + 1]![0] : width;
    const rest: [number, number][] = x + w < end ? [[x + w, sky[j]![1]]] : [];
    sky.splice(best, j - best + 1, [x, top], ...rest);
  }
  const cv = canvas(width, height);
  const g = ctx(cv);
  for (const [k, p] of order) {
    const [cx, cy] = at.get(k)!;
    g.drawImage(p.cv, p.x, p.y, p.w, p.h, cx, cy, p.w, p.h);
  }
  const cells: Record<string, Cell> = {};
  const r = (v: number): number => Math.round(v * 100) / 100;
  for (const [name, p] of pics) {
    const [cx, cy] = at.get(of.get(name)!)!;
    cells[name] = [cx, cy, p.w, p.h, r(p.k), r(p.ox - p.x), r(p.oy - p.y)];
  }
  return { cv, cells };
}

/** Bakes the species named, each at its radius (world px): the atlas as a PNG data URL, and its manifest. */
export async function bakeAll(radii: Record<string, number>): Promise<{ png: string; manifest: Manifest; stats: Record<string, unknown> }> {
  const pics = new Map<string, Pic>();
  const species: Manifest['species'] = {};
  const t0 = performance.now();
  for (const [name, r] of Object.entries(radii)) {
    const draw = DRAWS[name];
    if (!draw) throw new Error(`no painter for ${name}`);
    const glosses = new Map<string, number>();
    const open = new Species(name, r, false, glosses);
    bake.rec = open;
    bake.shut = false;
    const parts = open.record(draw);
    const shut = new Species(name, r, true, glosses);
    bake.rec = shut;
    bake.shut = true;
    shut.record(draw);
    bake.rec = null;
    bake.shut = false;
    // where a cell differs with its eyes shut, that part of it shut is laid over it in a blink
    const patch = (nodes: Node[]): void => {
      for (const n of nodes) {
        if ('c' in n && !('feet' in n)) {
          const a = open.canvases.get(n.c);
          const b = shut.canvases.get(n.c);
          const d = a && b && differ(a, b);
          const p = open.pics.get(n.c);
          if (d && p) {
            open.pics.set(`${n.c}/b`, { cv: b, ...d, k: p.k, ox: p.ox, oy: p.oy });
            n.b = `${n.c}/b`;
          }
        } else if ('n' in n) for (const l of n.n) patch(Array.isArray(l) ? l : [l]);
        else if ('head' in n) patch(n.head);
      }
    };
    patch(parts);
    const grow = RING / (r * RING_AT);
    for (const [cell, p] of [...open.pics.entries()]) {
      if (cell.includes('/')) continue;
      for (const [key, color] of Object.entries(COLORS)) open.pics.set(`${cell}/${key}`, silhouette(p, grow, color));
    }
    for (const [cell, p] of open.pics) pics.set(cell, p);
    species[name] = { color: BODY_COLOR[name] ?? '#888', parts };
  }
  // the shadow under every creature: a unit disc
  const sh = canvas(68, 68);
  const g = ctx(sh);
  g.beginPath();
  g.arc(34, 34, 32, 0, TAU);
  g.fillStyle = 'rgba(20,50,20,0.18)';
  g.fill();
  pics.set('shadow', { cv: sh, x: 0, y: 0, w: 68, h: 68, k: 32, ox: 34, oy: 34 });
  const { cv, cells } = pack(pics, 4096);
  // px by kind of cell (its name's suffix: l lights, r and g rings, b blinks) and by species
  const px: Record<string, number> = {};
  const big: Record<string, number> = {};
  for (const [name, p] of pics) {
    const kind = name.split('/')[1]?.[0] ?? 'base';
    px[kind] = (px[kind] ?? 0) + p.w * p.h;
    const sp = name.split(':')[0]!;
    big[sp] = (big[sp] ?? 0) + p.w * p.h;
  }
  return {
    png: cv.toDataURL('image/png'),
    manifest: { file: 'creatures.png', cells, species, shadow: 'shadow' },
    stats: { ms: Math.round(performance.now() - t0), cells: pics.size, px, top: Object.entries(big).sort((a, b) => b[1] - a[1]).slice(0, 8), atlas: [cv.width, cv.height] },
  };
}
