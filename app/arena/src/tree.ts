import { drawAnimal } from './animals';
import { BIOME_NAME } from './geo';
import { HABITAT_COLOR, HABITAT_LABEL } from './hud';
import { skillText } from './panels';
import type { Biome, Species, World } from './types';

// The evolution tree: tiers left to right, each species a disc tinted by the biome it lives in and ringed by where it
// moves well, with lines to what it can evolve into. The order down each tier is worked out so few lines cross (the
// barycentre method, then swapping neighbours), and each species is pulled level with those it comes from and leads to.
// In game, the player's own path so far is drawn in orange and what they can still become stays lit while the rest
// fades. Hovering a species (or tapping it) lights its whole line, back to the Millipede and on to the top, and shows
// its details.

const FONT = 'ui-rounded, "Nunito", "Segoe UI", system-ui, sans-serif';
const R = 27; // a disc's radius
const ROW = 90; // px between species down a tier
const HEAD = 72; // the tier headings above
const PAD = 16;
const MYTHIC = 7; // the first mythical tier, counting from 0
const ACCENT = '#f08a35';
const INK = '#233f27';
const SOFT = '#5b7a5a';
const CARD = '#fffaf0';

/** Each biome's disc: a light middle and a deeper rim. */
export const BIOME_TINT: Record<Biome, [string, string]> = {
  meadow: ['#f1fadf', '#bfe08f'],
  swamp: ['#eeeed6', '#b5bf85'],
  volcano: ['#fde9de', '#e59c80'],
  tundra: ['#fbfdff', '#c6d9ea'],
  ocean: ['#e6f5fd', '#86c6ec'],
  rift: ['#efe2ff', '#9a7ac8'],
};

const HABITAT_ORDER: Record<string, number> = { sea: 0, amph: 1, land: 2, air: 3 };

interface Layout {
  tiers: number;
  rows: number;
  cols: number[][];
  y: number[]; // each species' place down its tier, px from the first row
  parents: number[][];
}

/** Places a run of species, in order, as near the ys they want as they can be while at least `gap` apart and within
 * [lo, hi]: least squares, by pooling neighbours that would cross (pool adjacent violators). */
function spread(want: number[], gap: number, lo: number, hi: number): number[] {
  const blocks: { sum: number; n: number }[] = [];
  for (const [k, w] of want.entries()) {
    blocks.push({ sum: w - k * gap, n: 1 });
    while (blocks.length > 1 && blocks.at(-2)!.sum / blocks.at(-2)!.n > blocks.at(-1)!.sum / blocks.at(-1)!.n) {
      const b = blocks.pop()!;
      blocks.at(-1)!.sum += b.sum;
      blocks.at(-1)!.n += b.n;
    }
  }
  const top = hi - (want.length - 1) * gap;
  const out: number[] = [];
  for (const b of blocks) {
    const w = Math.min(top, Math.max(lo, b.sum / b.n));
    for (let j = 0; j < b.n; j++) out.push(w + out.length * gap);
  }
  return out;
}

function layout(species: Species[]): Layout {
  const tiers = Math.max(...species.map((s) => s.tier)) + 1;
  const parents: number[][] = species.map(() => []);
  for (const [i, s] of species.entries()) for (const n of s.next) parents[n]!.push(i);
  let cols: number[][] = Array.from({ length: tiers }, () => []);
  for (const [i, s] of species.entries()) cols[s.tier]!.push(i);
  for (const col of cols) col.sort((a, b) => HABITAT_ORDER[species[a]!.habitat]! - HABITAT_ORDER[species[b]!.habitat]! || a - b);

  // the order down each tier: few crossings
  const pos = new Float64Array(species.length);
  const place = (col: number[]): void => col.forEach((i, k) => (pos[i] = k - (col.length - 1) / 2));
  cols.forEach(place);
  const crossings = (): number => {
    let n = 0;
    for (let t = 0; t + 1 < tiers; t++) {
      const edges: [number, number][] = [];
      for (const i of cols[t]!) for (const j of species[i]!.next) edges.push([pos[i]!, pos[j]!]);
      for (let a = 0; a < edges.length; a++) {
        for (let b = a + 1; b < edges.length; b++) if ((edges[a]![0] - edges[b]![0]) * (edges[a]![1] - edges[b]![1]) < 0) n++;
      }
    }
    return n;
  };
  const mean = (of: number[], or: number): number => (of.length ? of.reduce((s, j) => s + pos[j]!, 0) / of.length : or);
  let best = cols.map((c) => [...c]);
  let fewest = crossings();
  for (let pass = 0; pass < 24; pass++) {
    const down = pass % 2 === 0;
    for (let k = 1; k < tiers; k++) {
      const col = cols[down ? k : tiers - 1 - k]!;
      const key = new Map(col.map((i) => [i, mean(down ? parents[i]! : species[i]!.next, pos[i]!)]));
      col.sort((a, b) => key.get(a)! - key.get(b)!);
      place(col);
    }
    // then swap neighbours while that crosses fewer
    let n = crossings();
    for (let improved = true; improved; ) {
      improved = false;
      for (const col of cols) {
        for (let k = 0; k + 1 < col.length; k++) {
          [col[k], col[k + 1]] = [col[k + 1]!, col[k]!];
          place(col);
          const m = crossings();
          if (m < n) {
            n = m;
            improved = true;
          } else {
            [col[k], col[k + 1]] = [col[k + 1]!, col[k]!];
            place(col);
          }
        }
      }
    }
    if (n < fewest) {
      fewest = n;
      best = cols.map((c) => [...c]);
    }
  }
  cols = best;

  // then how far down: level with what each comes from and leads to
  const rows = Math.max(...cols.map((c) => c.length));
  const y = new Array<number>(species.length).fill(0);
  for (const col of cols) col.forEach((i, k) => (y[i] = (k + (rows - col.length) / 2) * ROW));
  for (let pass = 0; pass < 40; pass++) {
    for (const col of pass % 2 === 0 ? cols : [...cols].reverse()) {
      const want = col.map((i) => {
        const near = [...parents[i]!, ...species[i]!.next];
        return near.length ? near.reduce((s, j) => s + y[j]!, 0) / near.length : y[i]!;
      });
      spread(want, ROW, 0, (rows - 1) * ROW).forEach((v, k) => (y[col[k]!] = v));
    }
  }
  return { tiers, rows, cols, y, parents };
}

/** All a species can become, or all that can become it. */
function reach(from: number, links: (i: number) => number[]): Set<number> {
  const seen = new Set<number>();
  const todo = [from];
  while (todo.length) {
    for (const j of links(todo.pop()!)) {
      if (!seen.has(j)) {
        seen.add(j);
        todo.push(j);
      }
    }
  }
  return seen;
}

/** A number in [0, 1) from k, the same each time: for the stars. */
function hash(k: number): number {
  const v = Math.sin(k * 127.1 + 311.7) * 43758.5453;
  return v - Math.floor(v);
}

function flame(c: CanvasRenderingContext2D, x: number, y: number, s: number): void {
  c.beginPath();
  c.arc(x, y, s, 0, Math.PI * 2);
  c.fillStyle = '#fff4e6';
  c.fill();
  c.lineWidth = 1.5;
  c.strokeStyle = '#e0602a';
  c.stroke();
  c.beginPath();
  c.moveTo(x, y - s * 0.72);
  c.bezierCurveTo(x + s * 0.62, y - s * 0.1, x + s * 0.5, y + s * 0.55, x, y + s * 0.6);
  c.bezierCurveTo(x - s * 0.5, y + s * 0.55, x - s * 0.62, y - s * 0.05, x - s * 0.12, y - s * 0.3);
  c.quadraticCurveTo(x - s * 0.05, y - s * 0.05, x, y - s * 0.72);
  c.fillStyle = '#f07a2a';
  c.fill();
}

function roundRect(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  c.beginPath();
  c.roundRect(x, y, w, h, r);
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export class Tree {
  /** Each species' spot on the canvas, in css px. */
  spots: { x: number; y: number }[] = [];
  private world: World | null = null;
  private plan: Layout | null = null;
  private current = -1;
  private path: number[] = [];
  private focus = -1; // the species hovered or tapped
  private pinned = false; // tapped: it stays until a tap elsewhere
  private colW = 120;
  private size = { w: 0, h: 0 };
  private portraits = new Map<number, HTMLCanvasElement>();
  private dpr = 1;
  private head = document.createElement('canvas'); // the tier headings, a copy of the tree's top that stays in view

  constructor(
    private canvas: HTMLCanvasElement,
    private scroller: HTMLElement,
    private tip: HTMLElement,
    legend: HTMLElement,
  ) {
    this.legend(legend);
    this.head.className = 'tree-sticky';
    this.head.style.marginBottom = `${-HEAD}px`;
    canvas.before(this.head);
    canvas.addEventListener('pointermove', (e) => {
      const i = this.hit(e);
      canvas.style.cursor = i >= 0 ? 'pointer' : '';
      if (e.pointerType === 'mouse' && !this.pinned) this.setFocus(i);
    });
    canvas.addEventListener('pointerleave', () => this.pinned || this.setFocus(-1));
    canvas.addEventListener('click', (e) => {
      const i = this.hit(e);
      this.pinned = i >= 0;
      this.setFocus(i);
    });
    window.addEventListener('resize', () => {
      if (this.world && this.canvas.offsetParent !== null) this.show(this.world, this.current, this.path);
    });
  }

  /** Draws the tree for `world`, with the player as `current` (-1 for nobody) having come along `path`. Call it with
   * the tree on screen, so it can fit the space it has. */
  show(world: World, current: number, path: number[]): void {
    if (world !== this.world) {
      this.world = world;
      this.plan = layout(world.species);
      this.portraits.clear();
    }
    const fresh = current !== this.current || path.join() !== this.path.join();
    this.current = current;
    this.path = current >= 0 && path.at(-1) === current ? path : current >= 0 ? [current] : [];
    if (fresh) {
      this.focus = -1;
      this.pinned = false;
    }
    const plan = this.plan!;
    const room = this.scroller.clientWidth || window.innerWidth;
    this.colW = Math.max(108, Math.min(150, Math.floor((room - PAD * 2) / plan.tiers)));
    this.size = { w: PAD * 2 + plan.tiers * this.colW, h: HEAD + 12 + R * 2 + (plan.rows - 1) * ROW + 34 + PAD };
    this.spots = world.species.map((s, i) => ({ x: PAD + (s.tier + 0.5) * this.colW, y: HEAD + 12 + R + plan.y[i]! }));
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    if (dpr !== this.dpr) this.portraits.clear();
    this.dpr = dpr;
    this.canvas.width = Math.round(this.size.w * dpr);
    this.canvas.height = Math.round(this.size.h * dpr);
    this.canvas.style.width = `${this.size.w}px`;
    this.canvas.style.height = `${this.size.h}px`;
    this.head.width = this.canvas.width;
    this.head.height = Math.round(HEAD * dpr);
    this.head.style.width = `${this.size.w}px`;
    this.head.style.height = `${HEAD}px`;
    this.draw();
    this.tipFor(this.focus);
    if (fresh && current >= 0) {
      const at = this.spots[current]!;
      this.scroller.scrollLeft = at.x - this.scroller.clientWidth / 2;
      this.scroller.scrollTop = at.y - HEAD - (this.scroller.clientHeight - HEAD) / 2;
    }
  }

  private legend(box: HTMLElement): void {
    const chip = (mark: HTMLElement, text: string): HTMLElement => {
      const c = el('span', 'chip');
      c.append(mark, text);
      return c;
    };
    const rings = el('div', 'legend-row');
    rings.append(el('span', 'legend-title', 'Ring'));
    for (const [h, label] of Object.entries(HABITAT_LABEL)) {
      const dot = el('i', 'ring');
      dot.style.setProperty('--c', HABITAT_COLOR[h] ?? '#ccc');
      rings.append(chip(dot, label));
    }
    const fire = document.createElement('canvas');
    fire.className = 'flame';
    fire.width = fire.height = 32;
    const fc = fire.getContext('2d')!;
    fc.scale(2, 2);
    flame(fc, 8, 8, 6.5);
    rings.append(chip(fire, 'Fireproof'));
    const homes = el('div', 'legend-row');
    homes.append(el('span', 'legend-title', 'Home'));
    for (const [b, [light, rim]] of Object.entries(BIOME_TINT)) {
      const sw = el('i', 'swatch');
      sw.style.background = `radial-gradient(circle at 40% 35%, ${light}, ${rim})`;
      homes.append(chip(sw, BIOME_NAME[b as Biome]));
    }
    box.replaceChildren(rings, homes);
  }

  private hit(e: MouseEvent): number {
    const box = this.canvas.getBoundingClientRect();
    const x = e.clientX - box.left;
    const y = e.clientY - box.top;
    let found = -1;
    for (const [i, p] of this.spots.entries()) {
      const onDisc = Math.hypot(x - p.x, y - p.y) < R + 5;
      const onName = Math.abs(x - p.x) < this.colW / 2 - 4 && y > p.y + R && y < p.y + R + 32;
      if (onDisc || onName) found = i;
    }
    return found;
  }

  private setFocus(i: number): void {
    if (i === this.focus) return;
    this.focus = i;
    this.draw();
    this.tipFor(i);
  }

  /** What stays lit: the focused species' whole line, or else the player's path and all they can still become. */
  private lit(): { nodes: Set<number> | null; edge: (a: number, b: number) => boolean } {
    const species = this.world!.species;
    const up = (i: number): number[] => this.plan!.parents[i]!;
    const down = (i: number): number[] => species[i]!.next;
    if (this.focus >= 0) {
      const before = reach(this.focus, up);
      const after = reach(this.focus, down);
      before.add(this.focus);
      after.add(this.focus);
      return { nodes: new Set([...before, ...after]), edge: (a, b) => (before.has(a) && before.has(b)) || (after.has(a) && after.has(b)) };
    }
    if (this.current >= 0) {
      const ahead = reach(this.current, down);
      ahead.add(this.current);
      return { nodes: new Set([...this.path, ...ahead]), edge: (a, b) => ahead.has(a) && ahead.has(b) };
    }
    return { nodes: null, edge: () => true };
  }

  private portrait(i: number): HTMLCanvasElement {
    let cv = this.portraits.get(i);
    if (cv) return cv;
    const s = this.world!.species[i]!;
    const size = R * 2 + 24; // room for wings and tails past the disc
    cv = document.createElement('canvas');
    cv.width = cv.height = Math.round(size * this.dpr);
    const c = cv.getContext('2d')!;
    c.scale(this.dpr, this.dpr);
    const m = size / 2;
    const [light, rim] = BIOME_TINT[s.home] ?? ['#fff', '#ddd'];
    const g = c.createRadialGradient(m - R * 0.3, m - R * 0.35, R * 0.1, m, m, R);
    g.addColorStop(0, light);
    g.addColorStop(1, rim);
    c.beginPath();
    c.arc(m, m, R, 0, Math.PI * 2);
    c.fillStyle = g;
    c.fill();
    drawAnimal(c, s.name, m - R * 0.06, m, R * 0.56, 0, 0.4, 0);
    this.portraits.set(i, cv);
    return cv;
  }

  private draw(): void {
    const world = this.world!;
    const plan = this.plan!;
    const species = world.species;
    const c = this.canvas.getContext('2d')!;
    const { w, h } = this.size;
    c.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    c.clearRect(0, 0, w, h);
    const { nodes, edge } = this.lit();
    const on = (i: number): boolean => nodes === null || nodes.has(i);

    // the two ages: prehistoric, then mythic, with a column a tier
    const colX = (t: number): number => PAD + t * this.colW;
    const ages: [string, number, number, string, string][] = [
      ['Prehistoric', 0, Math.min(MYTHIC, plan.tiers), '#f6edd3', '#a07a3c'],
      ['Mythic', MYTHIC, plan.tiers, '#ece3f6', '#7b5aa6'],
    ];
    for (const [name, from, to, fill, ink] of ages) {
      if (to <= from) continue;
      const x = colX(from) + 3;
      const bw = colX(to) - colX(from) - 6;
      c.save();
      roundRect(c, x, 4, bw, h - 8, 18);
      c.fillStyle = fill;
      c.fill();
      c.clip();
      c.fillStyle = 'rgba(255, 255, 255, 0.45)';
      for (let t = from + 1; t < to; t += 2) c.fillRect(colX(t), 30, this.colW, h);
      if (name === 'Mythic') {
        c.fillStyle = 'rgba(150, 110, 215, 0.35)';
        for (let k = 0; k < 44; k++) {
          c.beginPath();
          c.arc(x + 8 + hash(k) * (bw - 16), 30 + hash(k + 99) * (h - 40), k % 3 === 0 ? 1.8 : 1.1, 0, Math.PI * 2);
          c.fill();
        }
      }
      c.restore();
      c.font = `900 11px ${FONT}`;
      c.textAlign = 'center';
      c.fillStyle = ink;
      c.letterSpacing = '2px';
      c.fillText(name.toUpperCase(), x + bw / 2, 21);
      c.letterSpacing = '0px';
    }
    for (let t = 0; t < plan.tiers; t++) {
      const cx = colX(t) + this.colW / 2;
      c.fillStyle = INK;
      c.font = `800 13px ${FONT}`;
      c.fillText(`Tier ${t + 1}`, cx, 44);
      c.fillStyle = SOFT;
      c.font = `600 10px ${FONT}`;
      const need = world.needs[t];
      c.fillText(need === undefined ? 'the top' : `${need} xp to evolve`, cx, 58);
    }
    const hc = this.head.getContext('2d')!;
    hc.fillStyle = CARD;
    hc.fillRect(0, 0, this.head.width, this.head.height);
    hc.drawImage(this.canvas, 0, 0, this.head.width, this.head.height, 0, 0, this.head.width, this.head.height);

    // the lines: faded ones first, then lit ones, then the player's own path
    const path = new Set(this.path.slice(1).map((b, k) => `${this.path[k]}>${b}`));
    const line = (a: number, b: number): void => {
      const p = this.spots[a]!;
      const q = this.spots[b]!;
      const k = this.colW * 0.55;
      c.beginPath();
      c.moveTo(p.x, p.y);
      c.bezierCurveTo(p.x + k, p.y, q.x - k, q.y, q.x, q.y);
      c.stroke();
    };
    c.lineCap = 'round';
    for (const pass of [0, 1, 2]) {
      for (const [a, s] of species.entries()) {
        for (const b of s.next) {
          const mine = path.has(`${a}>${b}`);
          const bright = nodes !== null && edge(a, b);
          if ((mine ? 2 : bright ? 1 : 0) !== pass) continue;
          if (mine) {
            c.globalAlpha = 1;
            c.strokeStyle = '#fff';
            c.lineWidth = 9;
            line(a, b);
            c.strokeStyle = ACCENT;
            c.lineWidth = 5;
          } else {
            c.globalAlpha = nodes === null ? 0.5 : bright ? 0.95 : 0.12;
            c.strokeStyle = HABITAT_COLOR[species[b]!.habitat] ?? '#ccc';
            c.lineWidth = bright ? 3.5 : 2.5;
          }
          line(a, b);
        }
      }
    }
    c.globalAlpha = 1;

    // the species
    c.textAlign = 'center';
    c.lineJoin = 'round';
    for (const [i, s] of species.entries()) {
      const { x, y } = this.spots[i]!;
      const me = i === this.current;
      const focused = i === this.focus;
      c.globalAlpha = on(i) ? 1 : 0.28;
      c.save();
      if (me || focused) {
        c.shadowColor = me ? 'rgba(240, 138, 53, 0.8)' : 'rgba(35, 63, 39, 0.45)';
        c.shadowBlur = 18;
      } else if (s.tier >= MYTHIC) {
        c.shadowColor = 'rgba(140, 90, 210, 0.55)';
        c.shadowBlur = 12;
      } else {
        c.shadowColor = 'rgba(35, 63, 39, 0.25)';
        c.shadowBlur = 6;
        c.shadowOffsetY = 2;
      }
      c.beginPath();
      c.arc(x, y, R, 0, Math.PI * 2);
      c.fillStyle = CARD;
      c.fill();
      c.restore();
      const art = this.portrait(i);
      const size = art.width / this.dpr;
      c.drawImage(art, x - size / 2, y - size / 2, size, size);
      c.beginPath();
      c.arc(x, y, R, 0, Math.PI * 2);
      c.lineWidth = me ? 5 : focused ? 4.5 : 3.5;
      c.strokeStyle = me ? ACCENT : (HABITAT_COLOR[s.habitat] ?? '#fff');
      c.stroke();
      if (s.fireproof) flame(c, x + R * 0.74, y - R * 0.74, 7.5);
      if (me) {
        roundRect(c, x - 17, y - R - 8, 34, 15, 7.5);
        c.fillStyle = ACCENT;
        c.fill();
        c.fillStyle = '#fff';
        c.font = `900 10px ${FONT}`;
        c.fillText('YOU', x, y - R + 3.5);
      }
      c.font = `800 12px ${FONT}`;
      c.strokeStyle = CARD;
      c.lineWidth = 4;
      c.strokeText(s.name, x, y + R + 15);
      c.fillStyle = me ? '#c25e14' : INK;
      c.fillText(s.name, x, y + R + 15);
      c.font = `600 10px ${FONT}`;
      c.strokeText(s.ability.name, x, y + R + 28);
      c.fillStyle = SOFT;
      c.fillText(s.ability.name, x, y + R + 28);
    }
    c.globalAlpha = 1;
  }

  /** The details of species `i` beside it, or none for -1. */
  private tipFor(i: number): void {
    const world = this.world;
    if (i < 0 || !world) {
      this.tip.hidden = true;
      return;
    }
    const s = world.species[i]!;
    const tip = this.tip;
    const head = el('div', 'tip-head');
    head.append(el('b', '', s.name), el('span', s.tier >= MYTHIC ? 'tip-tier mythic' : 'tip-tier', `Tier ${s.tier + 1}${s.tier >= MYTHIC ? ' · mythic' : ''}`));
    const where = el('div', 'tip-where');
    const habitat = el('span', 'tip-habitat', HABITAT_LABEL[s.habitat] ?? s.habitat);
    habitat.style.color = HABITAT_COLOR[s.habitat] ?? '';
    where.append(habitat, ` · ${BIOME_NAME[s.home]}${s.tier >= world.mythicTier ? ` and ${BIOME_NAME.rift}` : ''}`);
    if (s.fireproof) where.append(' · fireproof');
    if (s.hides) where.append(' · hides in cover');
    const stats = el('div', 'tip-stats');
    for (const [label, v] of [['HP', s.hp], ['ATK', s.atk], ['Speed', Math.round(s.speed)]] as const) {
      const st = el('span', '');
      st.append(el('small', '', label), `${v}`);
      stats.append(st);
    }
    const skill = el('div', 'tip-skill');
    skill.append(el('b', '', s.ability.name), `: ${skillText(s.ability)}, every ${s.ability.cooldown}s`);
    const names = (of: number[]): string => of.map((j) => world.species[j]!.name).join(', ');
    const from = this.plan!.parents[i]!;
    const lines = el('div', 'tip-lines');
    if (from.length) lines.append(el('div', '', `From ${names(from)}`));
    lines.append(el('div', '', s.next.length ? `Becomes ${names(s.next)}` : 'The top of the chain'));
    const parts: HTMLElement[] = [head, where, stats, skill, lines];
    if (this.current >= 0 && i !== this.current) {
      const ahead = reach(this.current, (j) => world.species[j]!.next);
      const yours = this.path.includes(i);
      const say = yours ? 'You were this' : ahead.has(i) ? `${s.tier - world.species[this.current]!.tier} evolution${s.tier - world.species[this.current]!.tier === 1 ? '' : 's'} away` : 'Off your path';
      parts.push(el('div', ahead.has(i) || yours ? 'tip-reach yes' : 'tip-reach', say));
    } else if (i === this.current) {
      parts.push(el('div', 'tip-reach yes', 'You are here'));
    }
    tip.replaceChildren(...parts);
    tip.hidden = false;
    // beside the species, on whichever side has room in what the scroller shows
    const sc = this.scroller;
    const x = this.spots[i]!.x + this.canvas.offsetLeft;
    const y = this.spots[i]!.y + this.canvas.offsetTop;
    const tw = tip.offsetWidth;
    const th = tip.offsetHeight;
    const right = x + R + 14;
    const left = x - R - 14 - tw;
    const fits = right + tw <= sc.scrollLeft + sc.clientWidth - 6 || left < sc.scrollLeft + 6;
    tip.style.left = `${fits ? right : left}px`;
    tip.style.top = `${Math.max(sc.scrollTop + HEAD + 6, Math.min(sc.scrollTop + sc.clientHeight - th - 6, y - 34))}px`;
  }
}
