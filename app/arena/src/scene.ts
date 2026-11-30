import { biomeAt, riverDist } from './geo';
import type { Biome, Circle, FoodKind, Theme, World } from './types';

// The world: grass, the beach, the sea and its islands, ponds and tar pits, rocks and reefs, ferns and kelp, the
// places food grows, and food. All in world units, on a context the view has moved.

type Ctx = CanvasRenderingContext2D;
const TAU = Math.PI * 2;

/** A small seeded random, so each bush and pond looks the same every frame and for everyone. */
function seeded(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

let grass: CanvasPattern | null = null;

function grassPattern(c: Ctx): CanvasPattern {
  if (grass) return grass;
  const tile = document.createElement('canvas');
  tile.width = tile.height = 384;
  const g = tile.getContext('2d')!;
  g.fillStyle = '#a5d17f';
  g.fillRect(0, 0, 384, 384);
  const rnd = seeded(7);
  for (let i = 0; i < 26; i++) {
    g.fillStyle = rnd() < 0.5 ? 'rgba(140,196,104,0.5)' : 'rgba(185,224,146,0.5)';
    g.beginPath();
    g.ellipse(rnd() * 384, rnd() * 384, 20 + rnd() * 40, 14 + rnd() * 26, rnd() * TAU, 0, TAU);
    g.fill();
  }
  g.lineCap = 'round';
  g.lineWidth = 2;
  for (let i = 0; i < 140; i++) {
    const x = rnd() * 384;
    const y = rnd() * 384;
    g.strokeStyle = rnd() < 0.6 ? '#8cbf68' : '#bfe39b';
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x - 3 + rnd() * 2, y - 7 - rnd() * 4);
    g.moveTo(x + 2, y);
    g.lineTo(x + 4 + rnd() * 2, y - 6 - rnd() * 4);
    g.stroke();
  }
  for (let i = 0; i < 18; i++) {
    const x = rnd() * 384;
    const y = rnd() * 384;
    const col = ['#fff8e6', '#ffe27a', '#f7b6d2', '#c9b8ff'][Math.floor(rnd() * 4)]!;
    for (let p = 0; p < 5; p++) {
      g.fillStyle = col;
      g.beginPath();
      g.arc(x + Math.cos((p * TAU) / 5) * 2.6, y + Math.sin((p * TAU) / 5) * 2.6, 2, 0, TAU);
      g.fill();
    }
    g.fillStyle = '#f2a93b';
    g.beginPath();
    g.arc(x, y, 1.6, 0, TAU);
    g.fill();
  }
  return (grass = c.createPattern(tile, 'repeat')!);
}

const tiles = new Map<string, CanvasPattern>();

/** A repeating tile for a biome's ground, drawn once. */
function tile(c: Ctx, key: string, base: string, paint: (g: CanvasRenderingContext2D, rnd: () => number) => void): CanvasPattern {
  const kept = tiles.get(key);
  if (kept) return kept;
  const cv = document.createElement('canvas');
  cv.width = cv.height = 384;
  const g = cv.getContext('2d')!;
  g.fillStyle = base;
  g.fillRect(0, 0, 384, 384);
  paint(g, seeded(key.length * 97 + 13));
  const p = c.createPattern(cv, 'repeat')!;
  tiles.set(key, p);
  return p;
}

function blotches(g: CanvasRenderingContext2D, rnd: () => number, colors: string[], n: number, size: number): void {
  for (let i = 0; i < n; i++) {
    g.fillStyle = colors[i % colors.length]!;
    g.beginPath();
    g.ellipse(rnd() * 384, rnd() * 384, size * (0.5 + rnd()), size * (0.35 + rnd() * 0.6), rnd() * TAU, 0, TAU);
    g.fill();
  }
}

const swampTile = (c: Ctx): CanvasPattern =>
  tile(c, 'swamp', '#6b8550', (g, rnd) => {
    blotches(g, rnd, ['rgba(80,108,62,0.6)', 'rgba(124,150,88,0.5)', 'rgba(70,96,72,0.55)'], 30, 40);
    g.strokeStyle = '#4e6a3a';
    g.lineWidth = 2;
    g.lineCap = 'round';
    for (let i = 0; i < 70; i++) { // reeds
      const x = rnd() * 384;
      const y = rnd() * 384;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + rnd() * 3 - 1.5, y - 9 - rnd() * 6);
      g.stroke();
    }
    for (let i = 0; i < 10; i++) {
      g.fillStyle = 'rgba(160,190,90,0.7)';
      g.beginPath();
      g.arc(rnd() * 384, rnd() * 384, 2, 0, TAU);
      g.fill();
    }
  });

const ashTile = (c: Ctx): CanvasPattern =>
  tile(c, 'ash', '#5c524a', (g, rnd) => {
    blotches(g, rnd, ['rgba(70,62,56,0.6)', 'rgba(110,98,88,0.45)', 'rgba(60,52,48,0.5)'], 28, 42);
    g.lineCap = 'round';
    for (let i = 0; i < 9; i++) { // cracks, some glowing
      let x = rnd() * 384;
      let y = rnd() * 384;
      const hot = rnd() < 0.45;
      g.strokeStyle = hot ? 'rgba(230,100,40,0.75)' : '#3a322c';
      g.lineWidth = hot ? 2.5 : 2;
      g.beginPath();
      g.moveTo(x, y);
      for (let k = 0; k < 4; k++) {
        x += rnd() * 40 - 20;
        y += rnd() * 40 - 20;
        g.lineTo(x, y);
      }
      g.stroke();
    }
    for (let i = 0; i < 16; i++) {
      g.fillStyle = rnd() < 0.5 ? '#e0602a' : '#3a322c';
      g.beginPath();
      g.arc(rnd() * 384, rnd() * 384, 1.5 + rnd() * 1.5, 0, TAU);
      g.fill();
    }
  });

const snowTile = (c: Ctx): CanvasPattern =>
  tile(c, 'snow', '#e9f0f4', (g, rnd) => {
    blotches(g, rnd, ['rgba(208,222,232,0.6)', 'rgba(250,252,255,0.8)', 'rgba(196,212,226,0.45)'], 32, 40);
    for (let i = 0; i < 40; i++) {
      g.fillStyle = rnd() < 0.5 ? '#ffffff' : 'rgba(170,196,214,0.8)';
      g.beginPath();
      g.arc(rnd() * 384, rnd() * 384, 1 + rnd() * 1.5, 0, TAU);
      g.fill();
    }
  });

/** The Titan's Rift: dark violet stone, veined with gold, glinting. */
const riftTile = (c: Ctx): CanvasPattern =>
  tile(c, 'rift', '#3e3350', (g, rnd) => {
    blotches(g, rnd, ['rgba(60,48,80,0.6)', 'rgba(92,74,120,0.45)', 'rgba(40,32,56,0.5)'], 30, 44);
    g.lineCap = 'round';
    for (let i = 0; i < 10; i++) { // golden veins
      let x = rnd() * 384;
      let y = rnd() * 384;
      g.strokeStyle = rnd() < 0.6 ? 'rgba(240,196,90,0.7)' : 'rgba(180,140,240,0.55)';
      g.lineWidth = 1.5 + rnd() * 1.5;
      g.beginPath();
      g.moveTo(x, y);
      for (let k = 0; k < 5; k++) {
        x += rnd() * 44 - 22;
        y += rnd() * 44 - 22;
        g.lineTo(x, y);
      }
      g.stroke();
    }
    for (let i = 0; i < 26; i++) {
      g.fillStyle = rnd() < 0.5 ? 'rgba(255,226,140,0.9)' : 'rgba(200,170,255,0.8)';
      g.beginPath();
      g.arc(rnd() * 384, rnd() * 384, 1 + rnd() * 1.6, 0, TAU);
      g.fill();
    }
  });

const biomeTile: Record<string, (c: Ctx) => CanvasPattern> = { swamp: swampTile, volcano: ashTile, tundra: snowTile };

/** The Rift's ground for each theme: drawn once into a tile. */
const riftTiles: Record<Theme, (c: Ctx) => CanvasPattern> = {
  calm: riftTile,
  inferno: (c) =>
    tile(c, 'rift-inferno', '#2b1c18', (g, rnd) => {
      blotches(g, rnd, ['rgba(60,30,24,0.7)', 'rgba(90,40,28,0.45)', 'rgba(30,18,16,0.6)'], 30, 44);
      g.lineCap = 'round';
      for (let i = 0; i < 14; i++) { // cracks glowing with fire
        let x = rnd() * 384;
        let y = rnd() * 384;
        const hot = rnd();
        g.strokeStyle = hot < 0.5 ? 'rgba(255,120,30,0.9)' : hot < 0.8 ? 'rgba(255,200,80,0.85)' : 'rgba(180,40,20,0.8)';
        g.lineWidth = 2 + rnd() * 2.5;
        g.beginPath();
        g.moveTo(x, y);
        for (let k = 0; k < 5; k++) {
          x += rnd() * 44 - 22;
          y += rnd() * 44 - 22;
          g.lineTo(x, y);
        }
        g.stroke();
      }
      for (let i = 0; i < 30; i++) {
        g.fillStyle = rnd() < 0.5 ? '#ffb040' : '#ff6a1a';
        g.beginPath();
        g.arc(rnd() * 384, rnd() * 384, 1.2 + rnd() * 1.8, 0, TAU);
        g.fill();
      }
    }),
  blizzard: (c) =>
    tile(c, 'rift-blizzard', '#d4eaf5', (g, rnd) => {
      blotches(g, rnd, ['rgba(255,255,255,0.75)', 'rgba(184,214,232,0.55)', 'rgba(230,244,252,0.7)'], 34, 46);
      g.lineCap = 'round';
      for (let i = 0; i < 12; i++) { // cracks in the ice
        let x = rnd() * 384;
        let y = rnd() * 384;
        g.strokeStyle = rnd() < 0.6 ? 'rgba(120,170,205,0.7)' : 'rgba(255,255,255,0.95)';
        g.lineWidth = 1.5 + rnd() * 1.5;
        g.beginPath();
        g.moveTo(x, y);
        for (let k = 0; k < 4; k++) {
          x += rnd() * 50 - 25;
          y += rnd() * 50 - 25;
          g.lineTo(x, y);
        }
        g.stroke();
      }
      for (let i = 0; i < 40; i++) {
        g.fillStyle = 'rgba(255,255,255,0.95)';
        g.beginPath();
        g.arc(rnd() * 384, rnd() * 384, 1 + rnd() * 1.6, 0, TAU);
        g.fill();
      }
    }),
  flood: (c) =>
    tile(c, 'rift-flood', '#2f7fb4', (g, rnd) => {
      blotches(g, rnd, ['rgba(60,150,200,0.5)', 'rgba(30,100,160,0.5)', 'rgba(90,170,215,0.35)'], 26, 50);
      g.lineCap = 'round';
      g.strokeStyle = 'rgba(220,245,255,0.45)';
      g.lineWidth = 2;
      for (let i = 0; i < 22; i++) { // wavelets
        const x = rnd() * 384;
        const y = rnd() * 384;
        g.beginPath();
        g.arc(x, y, 10 + rnd() * 12, Math.PI * 1.15, Math.PI * 1.85);
        g.stroke();
      }
    }),
  bog: (c) =>
    tile(c, 'rift-bog', '#4a4628', (g, rnd) => {
      blotches(g, rnd, ['rgba(70,62,32,0.65)', 'rgba(96,92,46,0.5)', 'rgba(52,50,30,0.6)'], 30, 46);
      g.strokeStyle = 'rgba(140,150,80,0.55)';
      g.lineWidth = 1.5;
      for (let i = 0; i < 26; i++) { // bubbles in the muck
        g.beginPath();
        g.arc(rnd() * 384, rnd() * 384, 2 + rnd() * 5, 0, TAU);
        g.stroke();
      }
      g.strokeStyle = '#5e6a30';
      g.lineWidth = 2;
      g.lineCap = 'round';
      for (let i = 0; i < 40; i++) { // reeds
        const x = rnd() * 384;
        const y = rnd() * 384;
        g.beginPath();
        g.moveTo(x, y);
        g.lineTo(x + rnd() * 4 - 2, y - 8 - rnd() * 6);
        g.stroke();
      }
    }),
  storm: (c) =>
    tile(c, 'rift-storm', '#3a414c', (g, rnd) => {
      blotches(g, rnd, ['rgba(54,62,74,0.7)', 'rgba(80,90,104,0.45)', 'rgba(40,46,56,0.6)'], 30, 46);
      for (let i = 0; i < 16; i++) { // puddles catching the light
        g.fillStyle = 'rgba(150,175,205,0.3)';
        g.beginPath();
        g.ellipse(rnd() * 384, rnd() * 384, 8 + rnd() * 16, 4 + rnd() * 8, rnd() * TAU, 0, TAU);
        g.fill();
      }
      g.strokeStyle = 'rgba(255,240,140,0.5)';
      g.lineWidth = 1.5;
      for (let i = 0; i < 5; i++) { // scorch marks of old strikes
        let x = rnd() * 384;
        let y = rnd() * 384;
        g.beginPath();
        g.moveTo(x, y);
        for (let k = 0; k < 3; k++) {
          x += rnd() * 30 - 15;
          y += rnd() * 30 - 15;
          g.lineTo(x, y);
        }
        g.stroke();
      }
    }),
};

/** Each theme's rim: the trench's colour and the glowing ring's. */
const RIFT_RIM: Record<Theme, [string, string]> = {
  calm: ['rgba(30,22,40,0.55)', '240,200,90'],
  inferno: ['rgba(60,16,8,0.6)', '255,110,30'],
  blizzard: ['rgba(150,190,215,0.6)', '255,255,255'],
  flood: ['rgba(20,60,100,0.55)', '170,230,255'],
  bog: ['rgba(40,40,20,0.6)', '190,210,90'],
  storm: ['rgba(20,24,32,0.65)', '255,236,110'],
};

/** The Rift's theme as drawn: the last one, the one it is turning into, and when it began to turn. */
const riftMood: { from: Theme; to: Theme; t0: number } = { from: 'calm', to: 'calm', t0: -10 };

/** Tells the scene the Rift's theme; a change fades in over a couple of seconds. */
export function setRiftTheme(theme: Theme, t: number): void {
  if (theme === riftMood.to) return;
  const k = Math.min(1, (t - riftMood.t0) / 2);
  riftMood.from = k < 0.5 ? riftMood.from : riftMood.to;
  riftMood.to = theme;
  riftMood.t0 = t;
}

/** One theme's ground over the Rift, at alpha k. */
function riftGround(c: Ctx, w: World, v: Rect, t: number, theme: Theme, k: number): void {
  const r = w.rift;
  c.save();
  c.globalAlpha = k;
  c.beginPath();
  c.arc(r.x, r.y, r.r, 0, TAU);
  c.clip();
  c.fillStyle = riftTiles[theme](c);
  c.fillRect(v.x0, v.y0, v.x1 - v.x0, v.y1 - v.y0);
  if (theme === 'inferno') { // a glow from below (the storm's gloom is its weather's)
    const g = c.createRadialGradient(r.x, r.y, r.r * 0.2, r.x, r.y, r.r);
    g.addColorStop(0, `rgba(255,120,30,${0.22 + Math.sin(t * 1.6) * 0.08})`);
    g.addColorStop(1, 'rgba(255,60,20,0.05)');
    c.fillStyle = g;
    c.fillRect(Math.max(v.x0, r.x - r.r), Math.max(v.y0, r.y - r.r), Math.min(v.x1, r.x + r.r) - Math.max(v.x0, r.x - r.r), Math.min(v.y1, r.y + r.r) - Math.max(v.y0, r.y - r.r));
  }
  c.restore();
}

/** The Titan's Rift on the ground, in its apex's theme: its ground inside, a trench round it and a ring of standing
 * stones (but where the river runs out). */
function drawRift(c: Ctx, w: World, v: Rect, t: number): void {
  const r = w.rift;
  if (!touches(r, v, 60)) return;
  const k = Math.min(1, (t - riftMood.t0) / 2);
  if (k < 1) riftGround(c, w, v, t, riftMood.from, 1);
  riftGround(c, w, v, t, riftMood.to, k);
  const [trench, glow] = RIFT_RIM[riftMood.to];
  c.beginPath();
  c.arc(r.x, r.y, r.r, 0, TAU);
  c.lineWidth = 34;
  c.strokeStyle = trench;
  c.stroke();
  c.lineWidth = 6;
  c.setLineDash([40, 24]);
  c.lineDashOffset = -t * 12;
  c.strokeStyle = `rgba(${glow},${0.55 + Math.sin(t * 2) * 0.15})`;
  c.stroke();
  c.setLineDash([]);
  const n = 64;
  for (let s = 0; s < n; s++) { // standing stones round the rim
    const a = (s / n) * TAU;
    const x = r.x + Math.cos(a) * (r.r + 30);
    const y = r.y + Math.sin(a) * (r.r + 30);
    if (x < v.x0 - 40 || x > v.x1 + 40 || y < v.y0 - 40 || y > v.y1 + 40 || riverDist(w, x, y) < w.river.half + 30) continue;
    c.beginPath();
    c.ellipse(x + 5, y + 7, 16, 11, a, 0, TAU);
    c.fillStyle = 'rgba(20,14,28,0.3)';
    c.fill();
    c.beginPath();
    c.ellipse(x, y, 15, 10, a, 0, TAU);
    c.fillStyle = riftMood.to === 'blizzard' ? (s % 2 ? '#c8dce8' : '#e4f0f6') : s % 2 ? '#5a4e6e' : '#6a5c80';
    c.fill();
    c.strokeStyle = '#2a2236';
    c.lineWidth = 3;
    c.stroke();
    c.beginPath();
    c.arc(x, y, 3, 0, TAU);
    c.fillStyle = `rgba(${glow},${0.5 + Math.sin(t * 3 + s) * 0.35})`; // a rune
    c.fill();
  }
}

/** The river from the Rift's lake to the sea, sandy banks either side and its water flowing east, and the lake. Drawn
 * over the land and clipped to it, so it runs into the sea at the shore; the lake's shore goes under the river and its
 * water over it, so the two are one body of water. */
function drawRiver(c: Ctx, w: World, v: Rect, t: number, first: number, last: number): void {
  const { pts, half } = w.river;
  if (pts.length < 2) return;
  const lake = w.lake;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const [, y] of pts) {
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const box = { x0: Math.min(pts[0]![0], lake.x - lake.r), x1: pts.at(-1)![0], y0: Math.min(minY, lake.y - lake.r), y1: Math.max(maxY, lake.y + lake.r) };
  if (box.x1 + half < v.x0 || box.x0 - half > v.x1 || box.y1 + half < v.y0 || box.y0 - half > v.y1) return;
  const lakeInView = touches(lake, v, 60);
  if (lakeInView) { // the lake's shore first, so the river's water runs over it into the lake
    for (const [grow, fill] of [[28, '#e2cf98'], [12, '#cfb97c']] as const) {
      c.beginPath();
      c.arc(lake.x, lake.y, lake.r + grow, 0, TAU);
      c.fillStyle = fill;
      c.fill();
    }
  }
  c.save();
  c.beginPath(); // the land in view: west of the coast
  for (let i = first; i <= last; i++) c.lineTo(w.coast[i]!, i * w.coastStep);
  c.lineTo(v.x0 - 100, last * w.coastStep);
  c.lineTo(v.x0 - 100, first * w.coastStep);
  c.closePath();
  c.clip();
  const course = (): void => {
    c.beginPath();
    c.moveTo(pts[0]![0], pts[0]![1]);
    for (let i = 1; i < pts.length - 1; i++) {
      const [x, y] = pts[i]!;
      const [nx, ny] = pts[i + 1]!;
      c.quadraticCurveTo(x, y, (x + nx) / 2, (y + ny) / 2);
    }
    c.lineTo(pts.at(-1)![0], pts.at(-1)![1]);
  };
  c.lineCap = 'round';
  c.lineJoin = 'round';
  course();
  for (const [width, color] of [[half * 2 + 56, '#e2cf98'], [half * 2 + 22, '#cfb97c'], [half * 2, '#3f9ccb'], [half * 1.1, '#56b0dc']] as const) {
    c.lineWidth = width;
    c.strokeStyle = color;
    c.stroke();
  }
  c.setLineDash([50, 110]); // the current, running to the sea
  c.lineDashOffset = -t * 70;
  c.lineWidth = 4;
  c.strokeStyle = 'rgba(235,250,255,0.45)';
  c.stroke();
  c.setLineDash([]);
  c.restore();
  if (lakeInView) {
    const g = c.createRadialGradient(lake.x, lake.y, lake.r * 0.2, lake.x, lake.y, lake.r);
    g.addColorStop(0, '#1d6a9e');
    g.addColorStop(1, '#3f9ccb');
    c.beginPath();
    c.arc(lake.x, lake.y, lake.r, 0, TAU);
    c.fillStyle = g;
    c.fill();
    c.lineWidth = 3;
    for (let k = 0; k < 3; k++) { // ripples
      const p = (t * 0.25 + k / 3) % 1;
      c.beginPath();
      c.arc(lake.x, lake.y, lake.r * (0.25 + p * 0.7), 0, TAU);
      c.strokeStyle = `rgba(220,245,255,${0.3 * (1 - p)})`;
      c.stroke();
    }
  }
}

const biomes = new WeakMap<Circle, Biome>();
/** The biome a feature of the map is in, worked out once. */
function biomeOf(w: World, k: Circle): Biome {
  let b = biomes.get(k);
  if (!b) {
    b = biomeAt(w, k.x, k.y);
    biomes.set(k, b);
  }
  return b;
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

export interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  k: number; // device pixels per world unit
}

const touches = (o: Circle, v: Rect, pad = 0): boolean => o.x + o.r + pad > v.x0 && o.x - o.r - pad < v.x1 && o.y + o.r + pad > v.y0 && o.y - o.r - pad < v.y1;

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

/** The indices of a list's items whose radius times `grow`, plus `pad`, touches the view, in list order (so overlaps
 * draw as they always have), from a grid built once per list. The array is the list's own, reused by its next call. */
function inView(list: readonly Circle[], v: Rect, pad: number, grow = 1): readonly number[] {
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

/** A picture painted once into its own canvas, `px` canvas pixels to a unit of the space it was painted in, whose
 * corner is at x0, y0 there. */
interface Baked {
  cv: HTMLCanvasElement;
  px: number;
  x0: number;
  y0: number;
}

/** The baking scale for k device pixels a unit: k rounded up to an eighth of an octave, so a zoom re-bakes a few times
 * and a pan never. */
const bucket = (k: number): number => 2 ** (Math.ceil(Math.log2(k) * 8) / 8);

/** A blank picture over x0, y0 to x1, y1, its context set to paint there. */
function bake(px: number, x0: number, y0: number, x1: number, y1: number): Baked {
  const cv = document.createElement('canvas');
  cv.width = Math.ceil((x1 - x0) * px);
  cv.height = Math.ceil((y1 - y0) * px);
  cv.getContext('2d')!.setTransform(px, 0, 0, px, -x0 * px, -y0 * px);
  return { cv, px, x0, y0 };
}

/** One draw call: a baked picture where it was painted, in the context's current space. */
const place = (c: Ctx, b: Baked): void => c.drawImage(b.cv, b.x0, b.y0, b.cv.width / b.px, b.cv.height / b.px);

/** The baked pictures of the world's still features (bushes, rocks, reefs, ice), keyed by the feature and the frame's
 * bucket. Each pass keeps only what it placed, so memory follows the view, not the world. */
class Stills {
  private kept = new Map<Circle, Baked>();
  private next = new Map<Circle, Baked>();

  /** Places `list[i]`'s picture, painted in world units over its circle grown by `ext`, baked on first sight or a new
   * bucket. */
  draw(c: Ctx, v: Rect, w: World, list: readonly Circle[], i: number, ext: number, paint: (g: Ctx, w: World, i: number) => void): void {
    const o = list[i]!;
    const px = bucket(v.k);
    let b = this.kept.get(o);
    if (b?.px !== px) {
      const e = o.r + ext;
      b = bake(px, o.x - e, o.y - e, o.x + e, o.y + e);
      paint(b.cv.getContext('2d')!, w, i);
    }
    this.next.set(o, b);
    place(c, b);
  }

  /** The end of a pass: what it did not place goes. */
  done(): void {
    const gone = this.kept;
    this.kept = this.next;
    this.next = gone;
    gone.clear();
  }
}
const terrainStills = new Stills();
const coverStills = new Stills();

/** The ground in view: grass, the swamp, volcano and tundra over it, the Rift, then the beach and the sea. Each is
 * painted only where it can show (land up to the coast, the sea from it), since every full-screen fill costs a frame
 * dearly on a big or high-density screen. */
export function drawGround(c: Ctx, w: World | null, v: Rect, t: number): void {
  const W = w?.w ?? 1e6;
  const H = w?.h ?? 1e6;
  // past the world's edge, only where the view reaches it
  c.fillStyle = '#4f7d45';
  if (v.x0 < 0) c.fillRect(v.x0, v.y0, -v.x0, v.y1 - v.y0);
  if (v.x1 > W) c.fillRect(W, v.y0, v.x1 - W, v.y1 - v.y0);
  if (v.y0 < 0) c.fillRect(v.x0, v.y0, v.x1 - v.x0, -v.y0);
  if (v.y1 > H) c.fillRect(v.x0, H, v.x1 - v.x0, v.y1 - H);
  const x0 = Math.max(0, v.x0);
  const y0 = Math.max(0, v.y0);
  const y1 = Math.min(H, v.y1);
  if (!w) {
    c.fillStyle = grassPattern(c);
    c.fillRect(x0, y0, Math.min(W, v.x1) - x0, y1 - y0);
    return;
  }
  // the coast along the rows in view: land reaches `east` at most, and the sea starts at `west` or further east
  const first = Math.max(0, Math.floor(v.y0 / w.coastStep) - 1);
  const last = Math.min(w.coast.length - 1, Math.ceil(v.y1 / w.coastStep) + 1);
  let west = Infinity;
  let east = -Infinity;
  for (let i = first; i <= last; i++) {
    west = Math.min(west, w.coast[i]!);
    east = Math.max(east, w.coast[i]!);
  }
  const landX1 = Math.min(v.x1, W, east + 4);
  if (landX1 > x0) {
    const e = w.edges;
    // a view wholly inside the swamp, volcano or tundra needs neither the grass under it nor a clip
    const within = v.x1 < Math.min(...e.swamp) ? 'swamp' : v.y1 < Math.min(...e.volcano) ? 'volcano' : v.y0 > Math.max(...e.tundra) ? 'tundra' : null;
    if (!within) {
      c.fillStyle = grassPattern(c);
      c.fillRect(x0, y0, landX1 - x0, y1 - y0);
    }
    for (const which of ['swamp', 'volcano', 'tundra'] as const) {
      const near =
        which === 'swamp' ? v.x0 < Math.max(...e.swamp) : which === 'volcano' ? v.y0 < Math.max(...e.volcano) : v.y1 > Math.min(...e.tundra);
      if (!near) continue;
      c.save();
      if (which !== within) {
        region(c, w, which);
        c.clip();
      }
      c.fillStyle = biomeTile[which]!(c);
      c.fillRect(x0, y0, landX1 - x0, y1 - y0);
      c.restore();
      region(c, w, which); // a soft border
      c.strokeStyle = which === 'tundra' ? 'rgba(255,255,255,0.55)' : which === 'volcano' ? 'rgba(40,30,25,0.35)' : 'rgba(50,70,40,0.35)';
      c.lineWidth = 16;
      c.stroke();
    }
    drawRift(c, w, v, t);
  }
  if (west - 160 < v.x1) {
    // the beach, two bands of sand west of the waterline, then the sea east of it: each only along the rows in view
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
          c.fillStyle = grassPattern(c);
          c.fillRect(isl.x - isl.r, isl.y - isl.r, isl.r * 2, isl.r * 2);
          c.restore();
        }
      }
    }
    // surf: lines that roll in to the shore
    c.lineWidth = 5;
    c.lineCap = 'round';
    for (let k = 0; k < 3; k++) {
      const phase = (t * 0.22 + k / 3) % 1;
      c.strokeStyle = `rgba(255,255,255,${0.55 * (1 - phase)})`;
      c.beginPath();
      for (let i = first; i <= last; i++) {
        const y = i * w.coastStep;
        c.lineTo(w.coast[i]! + 18 + (1 - phase) * 70 + Math.sin(y / 80 + t) * 6, y);
      }
      c.stroke();
    }
    c.strokeStyle = 'rgba(255,255,255,0.75)';
    c.lineWidth = 4;
    c.beginPath();
    for (let i = first; i <= last; i++) c.lineTo(w.coast[i]! + 2, i * w.coastStep);
    c.stroke();
  }
  drawRiver(c, w, v, t, first, last);
  c.strokeStyle = '#3f6b37';
  c.lineWidth = 18;
  c.setLineDash([26, 18]);
  c.strokeRect(-9, -9, W + 18, H + 18);
  c.setLineDash([]);
}

export function drawPonds(c: Ctx, w: World, v: Rect, t: number): void {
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
    c.strokeStyle = 'rgba(255,255,255,0.35)';
    c.lineWidth = 3;
    for (let k = 0; k < 2; k++) {
      const phase = (t * 0.25 + k * 0.5 + i * 0.13) % 1;
      c.globalAlpha = 1 - phase;
      c.beginPath();
      c.arc(p.x + p.r * 0.2, p.y - p.r * 0.15, p.r * (0.15 + phase * 0.4), 0, TAU);
      c.stroke();
    }
    c.globalAlpha = 1;
    const rnd = seeded(1000 + i);
    for (let k = 0; k < 4; k++) {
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

/** Lava pools: a crust round a glowing, bubbling middle. */
function drawLava(c: Ctx, w: World, v: Rect, t: number): void {
  for (const i of inView(w.lava, v, 40)) {
    const p = w.lava[i]!;
    const rnd = seeded(1500 + i);
    // the glow round it: a gradient, far cheaper than a shadow blur this big
    const halo = c.createRadialGradient(p.x, p.y, p.r * 0.9, p.x, p.y, p.r * 1.22);
    halo.addColorStop(0, 'rgba(255,110,30,0.55)');
    halo.addColorStop(1, 'rgba(255,110,30,0)');
    c.beginPath();
    c.arc(p.x, p.y, p.r * 1.22, 0, TAU);
    c.fillStyle = halo;
    c.fill();
    c.beginPath();
    for (let k = 0; k <= 22; k++) {
      const a = (k / 22) * TAU;
      const r = p.r * (0.95 + Math.sin(a * 3 + i) * 0.04 + rnd() * 0.04);
      c.lineTo(p.x + Math.cos(a) * r, p.y + Math.sin(a) * r);
    }
    c.closePath();
    c.fillStyle = '#2a1a14';
    c.fill();
    const g = c.createRadialGradient(p.x, p.y, p.r * 0.1, p.x, p.y, p.r * 0.85);
    const pulse = (Math.sin(t * 1.5 + i) + 1) / 2;
    g.addColorStop(0, `rgb(255,${210 + pulse * 30},${80 + pulse * 40})`);
    g.addColorStop(0.55, '#ff7a1a');
    g.addColorStop(1, '#b8340e');
    c.beginPath();
    c.arc(p.x, p.y, p.r * 0.84, 0, TAU);
    c.fillStyle = g;
    c.fill();
    for (let k = 0; k < 5; k++) { // drifting crust
      const a = rnd() * TAU + t * 0.05 * (k % 2 ? 1 : -1);
      const d = p.r * (0.25 + rnd() * 0.45);
      c.beginPath();
      c.ellipse(p.x + Math.cos(a) * d, p.y + Math.sin(a) * d, p.r * 0.12, p.r * 0.07, a, 0, TAU);
      c.fillStyle = 'rgba(60,30,20,0.7)';
      c.fill();
    }
    for (let b = 0; b < 4; b++) { // bubbles that swell and pop
      const phase = (t * 0.7 + b * 0.25 + i * 0.13) % 1;
      const a = rnd() * TAU;
      const d = rnd() * p.r * 0.6;
      c.beginPath();
      c.arc(p.x + Math.cos(a) * d, p.y + Math.sin(a) * d, 3 + phase * 12, 0, TAU);
      c.strokeStyle = `rgba(255,240,170,${0.8 * (1 - phase)})`;
      c.lineWidth = 2.5;
      c.stroke();
    }
  }
}

/** Ice sheets: pale and glassy, with cracks. */
function paintIce(c: Ctx, w: World, i: number): void {
  const p = w.ice[i]!;
  {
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
}

function drawIce(c: Ctx, w: World, v: Rect): void {
  for (const i of inView(w.ice, v, 20)) terrainStills.draw(c, v, w, w.ice, i, w.ice[i]!.r * 0.1 + 8, paintIce);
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

/** Tar pits, lava and ice, rocks and reefs, and the places food grows: all under the creatures, which walk on them. */
export function drawTerrain(c: Ctx, w: World, v: Rect, t: number): void {
  drawLava(c, w, v, t);
  drawIce(c, w, v);
  for (const i of inView(w.tar, v, 20)) {
    const p = w.tar[i]!;
    const rnd = seeded(300 + i);
    c.beginPath();
    for (let k = 0; k <= 24; k++) {
      const a = (k / 24) * TAU;
      const r = p.r * (0.92 + Math.sin(a * 3 + i) * 0.05 + rnd() * 0.04);
      c.lineTo(p.x + Math.cos(a) * r, p.y + Math.sin(a) * r);
    }
    c.closePath();
    c.fillStyle = '#2a2018';
    c.fill();
    c.strokeStyle = '#6b5a3a';
    c.lineWidth = 8;
    c.stroke();
    c.beginPath();
    c.ellipse(p.x - p.r * 0.25, p.y - p.r * 0.3, p.r * 0.35, p.r * 0.12, -0.4, 0, TAU);
    c.fillStyle = 'rgba(255,255,255,0.08)';
    c.fill();
    for (let b = 0; b < 4; b++) {
      const phase = (t * 0.5 + b * 0.27 + i * 0.1) % 1;
      const a = rnd() * TAU;
      const d = rnd() * p.r * 0.7;
      c.beginPath();
      c.arc(p.x + Math.cos(a) * d, p.y + Math.sin(a) * d, 4 + phase * 9, 0, TAU);
      c.strokeStyle = `rgba(120,100,70,${0.6 * (1 - phase)})`;
      c.lineWidth = 2;
      c.stroke();
    }
  }
  for (const i of inView(w.rocks, v, 20)) terrainStills.draw(c, v, w, w.rocks, i, w.rocks[i]!.r * 0.1 + 16, paintRock);
  for (const i of inView(w.reefs, v, 20)) terrainStills.draw(c, v, w, w.reefs, i, w.reefs[i]!.r * 0.1 + 16, paintReef);
  for (const i of inView(w.sources, v, 0, 2)) { // a source shows out to twice its radius
    if (w.sources[i]!.kind !== 'lilies') drawSource(c, w, v, i, t);
  }
  terrainStills.done();
}

/** A crag on land or a reef at sea: a lumpy outline, a flat top, and cracks or coral. */
function paintCrag(c: Ctx, w: World, i: number, sea: boolean): void {
  const k = (sea ? w.reefs : w.rocks)[i]!;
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
  const look = ROCK_LOOK[biomeOf(w, k)] ?? ROCK_LOOK.meadow!;
  c.fillStyle = sea ? '#e07a6a' : look[0];
  c.fill();
  c.strokeStyle = sea ? '#9a4038' : look[1];
  c.lineWidth = 4;
  c.stroke();
  c.beginPath();
  c.arc(k.x - k.r * 0.12, k.y - k.r * 0.12, k.r * 0.68, 0, TAU);
  c.fillStyle = sea ? '#f0a08a' : look[2];
  c.fill();
  if (!sea && biomeOf(w, k) === 'tundra') { // a cap of snow
    c.beginPath();
    c.ellipse(k.x - k.r * 0.2, k.y - k.r * 0.25, k.r * 0.5, k.r * 0.32, -0.3, 0, TAU);
    c.fillStyle = '#f6fafc';
    c.fill();
  }
  if (!sea && biomeOf(w, k) === 'volcano') { // a glassy gleam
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
const paintRock = (c: Ctx, w: World, i: number): void => paintCrag(c, w, i, false);
const paintReef = (c: Ctx, w: World, i: number): void => paintCrag(c, w, i, true);

/** A place food grows: its still picture baked, what moves (a crystal's glow, a ginkgo's leaves, the shine on bones, a
 * hole's ripple, a vent's smoke) drawn live with it. */
function drawSource(c: Ctx, w: World, v: Rect, i: number, t: number): void {
  const s = w.sources[i]!;
  if (s.kind === 'tree') { // a ginkgo: a fan of fan-shaped leaves round a trunk, swaying (they never meet, so a colour is one fill)
    c.beginPath();
    c.arc(s.x + 8, s.y + 10, s.r * 1.1, 0, TAU);
    c.fillStyle = 'rgba(20,50,20,0.2)';
    c.fill();
    for (const odd of [0, 1]) {
      c.beginPath();
      for (let k = odd; k < 9; k += 2) {
        const a = (k / 9) * TAU + Math.sin(t * 0.8 + k) * 0.03;
        c.moveTo(s.x, s.y);
        c.arc(s.x, s.y, s.r * 1.05, a - 0.3, a + 0.3);
        c.closePath();
      }
      c.fillStyle = odd ? '#d8c03a' : '#c4b030';
      c.fill();
    }
    c.beginPath();
    c.arc(s.x, s.y, s.r * 0.6, 0, TAU);
    c.fillStyle = '#b09a28';
    c.fill();
    c.beginPath();
    c.arc(s.x, s.y, s.r * 0.22, 0, TAU);
    c.fillStyle = '#6b4a2a';
    c.fill();
    return;
  }
  if (s.kind === 'crystal') { // the glow under the crystals
    const glow = c.createRadialGradient(s.x, s.y, s.r * 0.2, s.x, s.y, s.r * 1.8);
    glow.addColorStop(0, `rgba(255,220,130,${0.45 + Math.sin(t * 2 + s.x) * 0.12})`);
    glow.addColorStop(1, 'rgba(180,130,255,0)');
    c.beginPath();
    c.arc(s.x, s.y, s.r * 1.8, 0, TAU);
    c.fillStyle = glow;
    c.fill();
  }
  terrainStills.draw(c, v, w, w.sources, i, s.r * 0.5 + 12, paintSource);
  if (s.kind === 'bones') { // a slow shine, so it catches the eye as food does
    const glint = (Math.sin(t * 2 + s.x) + 1) / 2;
    c.beginPath();
    c.ellipse(s.x - s.r * 0.3, s.y - s.r * 0.06, s.r * 0.25, s.r * 0.05, 0, 0, TAU);
    c.fillStyle = `rgba(255,255,255,${0.15 + glint * 0.35})`;
    c.fill();
  } else if (s.kind === 'hole') {
    const phase = (t * 0.5 + s.x) % 1;
    c.beginPath();
    c.arc(s.x, s.y, s.r * (0.2 + phase * 0.7), 0, TAU);
    c.strokeStyle = `rgba(200,235,255,${0.6 * (1 - phase)})`;
    c.lineWidth = 2;
    c.stroke();
  } else if (s.kind === 'vent') {
    for (let b = 0; b < 3; b++) {
      const phase = (t * 0.6 + b / 3) % 1;
      c.beginPath();
      c.arc(s.x + Math.sin(t + b) * 6, s.y - phase * s.r * 2.2, s.r * (0.25 + phase * 0.5), 0, TAU);
      c.fillStyle = `rgba(230,240,255,${0.35 * (1 - phase)})`;
      c.fill();
    }
  }
}

/** A source's still picture: crystals, a mound, a nest, a fallen giant's bones, a hole in the ice, a vent. */
function paintSource(c: Ctx, w: World, i: number): void {
  const s = w.sources[i]!;
  const TAU2 = TAU;
  switch (s.kind) {
    case 'crystal': { // a cluster of crystals that ambrosia grows round
      for (let k = 0; k < 7; k++) {
        const a = (k / 7) * TAU2 + 0.3;
        const len = s.r * (0.7 + ((k * 37) % 10) / 20);
        const bx = s.x + Math.cos(a) * s.r * 0.25;
        const by = s.y + Math.sin(a) * s.r * 0.25;
        const tx = s.x + Math.cos(a) * len;
        const ty = s.y + Math.sin(a) * len;
        const nx = -Math.sin(a) * s.r * 0.16;
        const ny = Math.cos(a) * s.r * 0.16;
        c.beginPath();
        c.moveTo(bx + nx, by + ny);
        c.lineTo(tx + nx * 0.4, ty + ny * 0.4);
        c.lineTo(tx + Math.cos(a) * s.r * 0.18, ty + Math.sin(a) * s.r * 0.18);
        c.lineTo(tx - nx * 0.4, ty - ny * 0.4);
        c.lineTo(bx - nx, by - ny);
        c.closePath();
        c.fillStyle = k % 2 ? '#b48ae8' : '#d8b4ff';
        c.fill();
        c.strokeStyle = '#5a3a8a';
        c.lineWidth = 2;
        c.stroke();
        c.beginPath(); // a glint down its middle
        c.moveTo(bx, by);
        c.lineTo(tx, ty);
        c.strokeStyle = 'rgba(255,240,200,0.7)';
        c.lineWidth = 1.5;
        c.stroke();
      }
      c.beginPath();
      c.arc(s.x, s.y, s.r * 0.3, 0, TAU2);
      c.fillStyle = '#ffd86a';
      c.fill();
      break;
    }
    case 'mound': // a termite mound: a lumpy cone of earth
      for (const [k, fill] of [[1, '#a8743c'], [0.7, '#bf8a4a'], [0.4, '#d4a060']] as const) {
        c.beginPath();
        for (let n = 0; n <= 12; n++) {
          const a = (n / 12) * TAU2;
          const r = s.r * k * (0.9 + Math.sin(a * 4 + s.x) * 0.1);
          c.lineTo(s.x + Math.cos(a) * r, s.y + Math.sin(a) * r);
        }
        c.closePath();
        c.fillStyle = fill;
        c.fill();
      }
      for (let n = 0; n < 5; n++) {
        const a = n * 1.3;
        c.beginPath();
        c.arc(s.x + Math.cos(a) * s.r * 0.55, s.y + Math.sin(a) * s.r * 0.55, 2.5, 0, TAU2);
        c.fillStyle = '#4a2e14';
        c.fill();
      }
      break;
    case 'nest': // a ring of twigs
      c.lineWidth = 6;
      c.lineCap = 'round';
      for (let n = 0; n < 14; n++) {
        const a = (n / 14) * TAU2;
        c.beginPath();
        c.moveTo(s.x + Math.cos(a) * s.r * 0.65, s.y + Math.sin(a) * s.r * 0.65);
        c.lineTo(s.x + Math.cos(a + 0.6) * s.r * 1.05, s.y + Math.sin(a + 0.6) * s.r * 1.05);
        c.strokeStyle = n % 2 ? '#8a6438' : '#a87c48';
        c.stroke();
      }
      c.beginPath();
      c.arc(s.x, s.y, s.r * 0.6, 0, TAU2);
      c.fillStyle = '#6b4a28';
      c.fill();
      break;
    case 'bones': { // a fallen giant, still meaty: red flesh on the spine and between the ribs, bones over it
      const meat = (x: number, y: number, rx: number, ry: number, rot: number): void => {
        c.beginPath();
        c.ellipse(x, y, rx, ry, rot, 0, TAU2);
        c.fillStyle = '#b5413a';
        c.fill();
        c.strokeStyle = '#7e2a24';
        c.lineWidth = s.r * 0.03;
        c.stroke();
        c.beginPath();
        c.ellipse(x - rx * 0.2, y - ry * 0.25, rx * 0.55, ry * 0.45, rot, 0, TAU2);
        c.fillStyle = '#d9685c';
        c.fill();
        c.beginPath(); // a streak of fat
        c.ellipse(x + rx * 0.15, y + ry * 0.1, rx * 0.35, ry * 0.12, rot + 0.4, 0, TAU2);
        c.fillStyle = 'rgba(255,235,220,0.75)';
        c.fill();
      };
      c.beginPath();
      c.ellipse(s.x + 6, s.y + 8, s.r * 1.2, s.r * 0.85, 0, 0, TAU2);
      c.fillStyle = 'rgba(60,20,15,0.18)';
      c.fill();
      meat(s.x - s.r * 0.1, s.y, s.r * 0.85, s.r * 0.26, 0);
      for (let n = 0; n < 6; n++) {
        if (n % 2 === 0) meat(s.x - s.r * 0.65 + n * s.r * 0.26, s.y - s.r * 0.42, s.r * 0.16, s.r * 0.24, 0.2);
        if (n % 2 === 1) meat(s.x - s.r * 0.65 + n * s.r * 0.26, s.y + s.r * 0.42, s.r * 0.16, s.r * 0.24, -0.2);
      }
      c.strokeStyle = '#efe6d2';
      c.lineCap = 'round';
      c.lineWidth = s.r * 0.12;
      c.beginPath();
      c.moveTo(s.x - s.r, s.y);
      c.lineTo(s.x + s.r * 0.7, s.y);
      c.stroke();
      c.lineWidth = s.r * 0.08;
      for (let n = 0; n < 6; n++) {
        const x = s.x - s.r * 0.75 + n * s.r * 0.26;
        for (const side of [-1, 1]) {
          c.beginPath();
          c.moveTo(x, s.y);
          c.quadraticCurveTo(x + s.r * 0.15, s.y + side * s.r * 0.55, x - s.r * 0.05, s.y + side * s.r * 0.8);
          c.stroke();
        }
      }
      for (let n = 0; n < 4; n++) meat(s.x - s.r * 0.55 + n * s.r * 0.36, s.y + (n % 2 ? 1 : -1) * s.r * 0.18, s.r * 0.1, s.r * 0.08, n); // bits on the bone
      c.beginPath();
      c.ellipse(s.x + s.r * 0.95, s.y, s.r * 0.32, s.r * 0.24, 0, 0, TAU2);
      c.fillStyle = '#efe6d2';
      c.fill();
      for (const side of [-1, 1]) {
        c.beginPath();
        c.arc(s.x + s.r * 1.02, s.y + side * s.r * 0.1, s.r * 0.07, 0, TAU2);
        c.fillStyle = '#5a4a3a';
        c.fill();
      }
      break;
    }
    case 'hole': // a fishing hole cut in the ice
      c.beginPath();
      c.arc(s.x, s.y, s.r * 1.25, 0, TAU2);
      c.fillStyle = '#e8f6ff';
      c.fill();
      c.beginPath();
      c.arc(s.x, s.y, s.r, 0, TAU2);
      c.fillStyle = '#1f4a6a';
      c.fill();
      break;
    case 'vent': // a smoking vent on the sea floor
      c.beginPath();
      c.arc(s.x, s.y, s.r, 0, TAU2);
      c.fillStyle = '#3a3a44';
      c.fill();
      c.beginPath();
      c.arc(s.x, s.y, s.r * 0.45, 0, TAU2);
      c.fillStyle = '#ff8a3a';
      c.fill();
      break;
  }
}

/** Ferns and kelp go over the creatures, so whatever hides in them is out of sight. */
/** A tundra bush is a snowdrift: a white mound, shaded blue. */
function snowdrift(c: Ctx, b: Circle, rnd: () => number): void {
  c.beginPath();
  c.ellipse(b.x + 8, b.y + 12, b.r * 1.02, b.r * 0.95, 0, 0, TAU);
  c.fillStyle = 'rgba(80,110,140,0.22)';
  c.fill();
  for (const [k, fill] of [[1, '#c8d8e6'], [0.8, '#e4eef6'], [0.5, '#fbfdff']] as const) {
    c.beginPath();
    for (let n = 0; n <= 14; n++) {
      const a = (n / 14) * TAU;
      const r = b.r * k * (0.85 + rnd() * 0.2);
      c.lineTo(b.x - (1 - k) * b.r * 0.2 + Math.cos(a) * r, b.y - (1 - k) * b.r * 0.25 + Math.sin(a) * r);
    }
    c.closePath();
    c.fillStyle = fill;
    c.fill();
  }
}

/** Where each charred shrub's embers are, x and y in turn: found as its picture is painted, drawn live over it. */
const embers = new WeakMap<Circle, number[]>();

/** A volcano bush is a charred shrub: black twigs, and a few embers (drawn live, as they glow). */
function ashShrub(c: Ctx, b: Circle, rnd: () => number): void {
  c.beginPath();
  c.ellipse(b.x + 8, b.y + 12, b.r, b.r * 0.92, 0, 0, TAU);
  c.fillStyle = 'rgba(20,10,5,0.3)';
  c.fill();
  c.beginPath();
  c.arc(b.x, b.y, b.r * 0.85, 0, TAU);
  c.fillStyle = '#2e2622';
  c.fill();
  c.lineCap = 'round';
  for (let n = 0; n < 14; n++) {
    const a = rnd() * TAU;
    const L = b.r * (0.6 + rnd() * 0.45);
    c.beginPath();
    c.moveTo(b.x, b.y);
    c.quadraticCurveTo(b.x + Math.cos(a + 0.3) * L * 0.5, b.y + Math.sin(a + 0.3) * L * 0.5, b.x + Math.cos(a) * L, b.y + Math.sin(a) * L);
    c.strokeStyle = n % 2 ? '#4a3e36' : '#3a302a';
    c.lineWidth = 5;
    c.stroke();
  }
  const at: number[] = [];
  for (let n = 0; n < 6; n++) {
    const a = rnd() * TAU;
    const d = rnd() * b.r * 0.7;
    at.push(b.x + Math.cos(a) * d, b.y + Math.sin(a) * d);
  }
  embers.set(b, at);
}

function drawEmbers(c: Ctx, b: Circle, at: readonly number[], t: number): void {
  for (let n = 0; n < 6; n++) {
    c.beginPath();
    c.arc(at[n * 2]!, at[n * 2 + 1]!, 3.5, 0, TAU);
    c.fillStyle = Math.sin(t * 3 + n + b.x) > 0 ? '#ff8a2a' : '#c84a1a';
    c.fill();
  }
}

/** A bush as the biome it grows in has it: a snowdrift, a charred shrub, or a fern (dark in the swamp). */
function paintBush(c: Ctx, w: World, i: number): void {
  const b = w.bushes[i]!;
  const rnd = seeded(50 + i);
  const biome = biomeOf(w, b);
  if (biome === 'tundra') {
    snowdrift(c, b, rnd);
    return;
  }
  if (biome === 'volcano') {
    ashShrub(c, b, rnd);
    return;
  }
  const dark = biome === 'swamp';
  c.beginPath();
  c.ellipse(b.x + 8, b.y + 12, b.r * 1.02, b.r * 0.95, 0, 0, TAU);
  c.fillStyle = 'rgba(20,50,20,0.22)';
  c.fill();
  c.beginPath();
  c.arc(b.x, b.y, b.r * 0.82, 0, TAU);
  c.fillStyle = dark ? '#2a4a26' : '#356f31';
  c.fill();
  // fronds: long leaves from the middle, each with its leaflets
  const n = 9;
  const base = rnd() * TAU;
  const shades = dark ? [['#365a2c', 1.02, 0], ['#4a7238', 0.85, 0.5]] as const : [['#3f8a3a', 1.02, 0], ['#5aa74b', 0.85, 0.5]] as const;
  for (const [shade, len, off] of shades) {
    for (let f = 0; f < n; f++) {
      const a = base + ((f + off) * TAU) / n + (rnd() - 0.5) * 0.2;
      const L = b.r * len;
      const cx = b.x + Math.cos(a) * L * 0.5;
      const cy = b.y + Math.sin(a) * L * 0.5;
      c.beginPath();
      c.ellipse(cx, cy, L * 0.52, b.r * 0.17, a, 0, TAU);
      c.fillStyle = shade;
      c.fill();
      c.strokeStyle = 'rgba(30,70,30,0.55)';
      c.lineWidth = 1.5;
      c.beginPath();
      c.moveTo(b.x, b.y);
      c.lineTo(b.x + Math.cos(a) * L, b.y + Math.sin(a) * L);
      for (let k = 1; k < 5; k++) {
        const px = b.x + Math.cos(a) * L * (k / 5);
        const py = b.y + Math.sin(a) * L * (k / 5);
        for (const s of [-1, 1]) {
          c.moveTo(px, py);
          c.lineTo(px + Math.cos(a + s * 1.1) * b.r * 0.13, py + Math.sin(a + s * 1.1) * b.r * 0.13);
        }
      }
      c.stroke();
    }
  }
  c.beginPath();
  c.arc(b.x, b.y, b.r * 0.16, 0, TAU);
  c.fillStyle = '#6fbf5a';
  c.fill();
}

const FRONDS = 18; // a kelp clump's
const BENDS = 17; // frames of a frond's bend, from straight to the most its sway bends it
const FROND_W = 0.185; // a frond's width in its lengths, as baked: placing it scales its width to the clump's
const FROND_COLORS = ['#7f8f2e', '#5f8f34'];
// a frond's box in its lengths: from its root at 0, 0 to its tip at 1, 0, bent toward +y by up to 0.3 sin(0.5)
const FROND_X0 = -FROND_W / 2 - 0.02;
const FROND_X1 = 1 + FROND_W / 2 + 0.02;
const FROND_Y0 = -FROND_W / 2 - 0.02;
const FROND_Y1 = 0.3 * Math.sin(0.5) + FROND_W / 2 + 0.02;

interface FrondSheet { cv: HTMLCanvasElement; px: number; w: World; fw: number; fh: number }
let frondSheetNow: FrondSheet | null = null;

/** Every frond frame, a column a colour and a row a bend, at the frame's bucket and the size of the world's longest
 * frond: baked again only when the bucket or the world moves. */
function frondSheet(w: World, k: number): FrondSheet {
  const px = bucket(k);
  const s = frondSheetNow;
  if (s && s.px === px && s.w === w) return s;
  let len = 0;
  for (const o of w.kelp) len = Math.max(len, o.r * 1.15);
  const fw = Math.ceil((FROND_X1 - FROND_X0) * px * len);
  const fh = Math.ceil((FROND_Y1 - FROND_Y0) * px * len);
  const cv = document.createElement('canvas');
  cv.width = fw * FROND_COLORS.length;
  cv.height = fh * BENDS;
  const g = cv.getContext('2d')!;
  g.lineCap = 'round';
  g.lineWidth = FROND_W;
  for (const [col, color] of FROND_COLORS.entries()) {
    g.strokeStyle = color;
    for (let j = 0; j < BENDS; j++) {
      const bend = (j / (BENDS - 1)) * 0.5;
      const sx = fw / (FROND_X1 - FROND_X0);
      const sy = fh / (FROND_Y1 - FROND_Y0);
      g.setTransform(sx, 0, 0, sy, col * fw - FROND_X0 * sx, j * fh - FROND_Y0 * sy);
      g.beginPath();
      g.moveTo(0, 0);
      g.quadraticCurveTo(0.6 * Math.cos(bend), 0.6 * Math.sin(bend), 1, 0);
      g.stroke();
    }
  }
  return (frondSheetNow = { cv, px, w, fw, fh });
}

/** A kelp clump's fronds (angle and length each) and its six seed pods (x and y each), found once. */
const kelpLayouts = new WeakMap<Circle, Float64Array>();
function kelpLayout(k: Circle, i: number): Float64Array {
  let at = kelpLayouts.get(k);
  if (at) return at;
  at = new Float64Array(FRONDS * 2 + 12);
  const rnd = seeded(900 + i);
  for (let f = 0; f < FRONDS; f++) {
    at[f * 2] = (f / FRONDS) * TAU + rnd() * 0.5;
    at[f * 2 + 1] = k.r * (0.8 + rnd() * 0.35);
  }
  for (let b = 0; b < 6; b++) {
    const a = rnd() * TAU;
    const d = rnd() * k.r * 0.7;
    at[FRONDS * 2 + b * 2] = k.x + Math.cos(a) * d;
    at[FRONDS * 2 + b * 2 + 1] = k.y + Math.sin(a) * d;
  }
  kelpLayouts.set(k, at);
  return at;
}

export function drawCover(c: Ctx, w: World, v: Rect, t: number): void {
  for (const i of inView(w.bushes, v, 20)) {
    const b = w.bushes[i]!;
    coverStills.draw(c, v, w, w.bushes, i, b.r * 0.15 + 16, paintBush);
    const at = embers.get(b);
    if (at) drawEmbers(c, b, at, t);
  }
  coverStills.done();
}

/** Kelp clumps: over the creatures, as ferns are, so whatever hides in them is out of sight. */
export function drawKelp(c: Ctx, w: World, v: Rect, t: number): void {
  const kelp = inView(w.kelp, v, 30);
  if (kelp.length === 0) return; // no frond sheet baked, or rebaked on a zoom, while no kelp shows
  const fronds = frondSheet(w, v.k);
  const m = c.getTransform(); // the world's: a scale and a shift, no turn
  for (const i of kelp) {
    const k = w.kelp[i]!;
    const at = kelpLayout(k, i);
    c.beginPath();
    c.arc(k.x, k.y, k.r * 0.85, 0, TAU);
    c.fillStyle = 'rgba(28,78,58,0.96)';
    c.fill();
    // each frond is a quadratic from the middle, its control 0.6 of the way out at a + sway, its tip at a - sway: turned
    // to its tip, it is the sheet's frond bent by twice the sway, mirrored when the sway is negative
    for (let f = 0; f < FRONDS; f++) {
      const a = at[f * 2]!;
      const L = at[f * 2 + 1]!;
      const sway = Math.sin(t * 1.6 + f + i) * 0.25;
      const j = Math.round((Math.abs(sway) / 0.25) * (BENDS - 1));
      const ux = Math.cos(a - sway) * L;
      const uy = Math.sin(a - sway) * L;
      const across = ((k.r * 0.18) / (FROND_W * L)) * (sway < 0 ? -1 : 1); // the frond's width, and its mirror
      c.setTransform(m.a * ux, m.d * uy, -m.a * uy * across, m.d * ux * across, m.a * k.x + m.e, m.d * k.y + m.f);
      c.drawImage(fronds.cv, (f % 2) * fronds.fw, j * fronds.fh, fronds.fw, fronds.fh, FROND_X0, FROND_Y0, FROND_X1 - FROND_X0, FROND_Y1 - FROND_Y0);
    }
    c.setTransform(m);
    c.beginPath();
    for (let b = 0; b < 6; b++) {
      const x = at[FRONDS * 2 + b * 2]!;
      const y = at[FRONDS * 2 + b * 2 + 1]!;
      c.moveTo(x + 4, y);
      c.arc(x, y, 4, 0, TAU);
    }
    c.fillStyle = '#c9b84a';
    c.fill();
  }
}

/** How far a food's picture reaches from its middle, in its radii, and the device pixels its glow blurs out. */
const FOOD_REACH = 1.8;
const FOOD_BLUR = 20;
const foods = new Map<string, Baked>(); // a food kind's picture (the ambrosia's glow as its own), at one bucket

/** A food's picture, at the frame's bucket: baked again only when the bucket moves. */
function foodPicture(name: string, r: number, k: number): Baked {
  const px = bucket(k) * r * 1.06; // the pulse's biggest
  let b = foods.get(name);
  if (b?.px !== px) {
    const e = FOOD_REACH + FOOD_BLUR / px;
    b = bake(px, -e, -e, e, e);
    const g = b.cv.getContext('2d')!;
    g.lineWidth = 0.12;
    paintFood(g, name);
    foods.set(name, b);
  }
  return b;
}

/** A food of `kind`, `size` times its radius, at x, y: one baked picture turned and pulsing, but for the termites,
 * which swarm. `k` is the frame's device pixels a world unit. */
export function drawFood(c: Ctx, kind: FoodKind, x: number, y: number, size: number, t: number, id: number, k: number): void {
  const name = kind.name;
  const s = kind.r * size * (1 + Math.sin(t * 3 + id) * 0.06);
  c.save();
  c.translate(x, y);
  c.scale(s, s);
  c.rotate((id % 12) * 0.5 + (name === 'starfruit' ? t * 0.8 : 0));
  if (name === 'termites') { // a little swarm: their bodies, then their heads
    c.beginPath();
    for (let n = 0; n < 6; n++) {
      const a = t * 3 + n * 1.05;
      const x = Math.cos(a) * 0.6;
      const y = Math.sin(a * 1.3) * 0.6;
      c.moveTo(x + Math.cos(a) * 0.22, y + Math.sin(a) * 0.22); // where the ellipse starts, so no line joins them
      c.ellipse(x, y, 0.22, 0.13, a, 0, TAU);
    }
    c.fillStyle = '#f0e2c4';
    c.fill();
    c.beginPath();
    for (let n = 0; n < 6; n++) {
      const a = t * 3 + n * 1.05;
      const x = Math.cos(a) * 0.6 + Math.cos(a) * 0.2;
      const y = Math.sin(a * 1.3) * 0.6 + Math.sin(a) * 0.2;
      c.moveTo(x + 0.11, y);
      c.arc(x, y, 0.11, 0, TAU);
    }
    c.fillStyle = '#a8743c';
    c.fill();
  } else {
    if (name === 'ambrosia') { // its glow breathes
      const alpha = c.globalAlpha;
      c.globalAlpha = alpha * (0.5 + Math.sin(t * 4 + id) * 0.15);
      place(c, foodPicture('ambrosia-glow', kind.r, k));
      c.globalAlpha = alpha;
    }
    place(c, foodPicture(name, kind.r, k));
  }
  c.restore();
}

/** A food's picture in its own space: its radius is 1. */
function paintFood(c: Ctx, name: string): void {
  const blob = (bx: number, by: number, br: number, fill: string, stroke: string): void => {
    c.beginPath();
    c.arc(bx, by, br, 0, TAU);
    c.fillStyle = fill;
    c.fill();
    c.strokeStyle = stroke;
    c.stroke();
  };
  switch (name) {
    case 'berry':
      for (const [bx, by] of [[-0.35, 0.25], [0.4, 0.2], [0, -0.4]] as const) {
        blob(bx, by, 0.58, '#6f4bc4', '#4a2f8a');
        c.beginPath();
        c.arc(bx - 0.2, by - 0.2, 0.16, 0, TAU);
        c.fillStyle = 'rgba(255,255,255,0.7)';
        c.fill();
      }
      break;
    case 'mushroom':
      blob(0, 0, 1, '#df5a40', '#9c3423');
      for (const [mx, my, mr] of [[-0.35, -0.3, 0.2], [0.35, -0.1, 0.16], [0, 0.4, 0.18], [-0.45, 0.3, 0.12], [0.3, 0.5, 0.1]] as const) {
        c.beginPath();
        c.arc(mx, my, mr, 0, TAU);
        c.fillStyle = '#fff6e8';
        c.fill();
      }
      break;
    case 'egg':
      c.beginPath();
      c.ellipse(0, 0, 0.8, 1, 0, 0, TAU);
      c.fillStyle = '#f4ead2';
      c.fill();
      c.strokeStyle = '#b8a67a';
      c.stroke();
      for (const [ex, ey, er] of [[-0.3, -0.3, 0.12], [0.25, 0.1, 0.1], [-0.1, 0.45, 0.13], [0.35, -0.5, 0.08]] as const) {
        c.beginPath();
        c.arc(ex, ey, er, 0, TAU);
        c.fillStyle = '#8fae6a';
        c.fill();
      }
      break;
    case 'krill':
      c.beginPath();
      c.arc(0, 0, 0.8, -2.4, 1.2);
      c.lineWidth = 0.55;
      c.lineCap = 'round';
      c.strokeStyle = '#f08f7a';
      c.stroke();
      c.lineWidth = 0.12;
      c.strokeStyle = '#ffd0c0';
      c.beginPath();
      c.moveTo(0.4, 0.75);
      c.lineTo(0.9, 1.2);
      c.moveTo(0.2, 0.8);
      c.lineTo(0.5, 1.35);
      c.stroke();
      break;
    case 'clam':
      c.beginPath();
      c.moveTo(0, 0.7);
      c.arc(0, 0.3, 1, Math.PI * 1.15, Math.PI * 1.85);
      c.closePath();
      c.fillStyle = '#e8dccb';
      c.fill();
      c.strokeStyle = '#9a8a72';
      c.stroke();
      c.beginPath();
      for (let k = -2; k <= 2; k++) {
        c.moveTo(0, 0.7);
        c.lineTo(Math.cos(Math.PI * 1.5 + k * 0.28) * 0.95, 0.3 + Math.sin(Math.PI * 1.5 + k * 0.28) * 0.95);
      }
      c.stroke();
      break;
    case 'fish':
      c.beginPath();
      c.moveTo(1, 0);
      c.quadraticCurveTo(0.2, -0.65, -0.55, 0);
      c.quadraticCurveTo(0.2, 0.65, 1, 0);
      c.fillStyle = '#f0a83a';
      c.fill();
      c.strokeStyle = '#a8681a';
      c.stroke();
      c.beginPath();
      c.moveTo(-0.45, 0);
      c.lineTo(-1, -0.45);
      c.lineTo(-1, 0.45);
      c.closePath();
      c.fill();
      c.stroke();
      c.beginPath();
      c.arc(0.55, -0.12, 0.1, 0, TAU);
      c.fillStyle = '#1a1208';
      c.fill();
      break;
    case 'ginkgo': // a ginkgo nut, yellow and plump
      blob(0, 0, 0.85, '#e8c84a', '#a8861c');
      c.beginPath();
      c.ellipse(-0.25, -0.25, 0.25, 0.15, -0.6, 0, TAU);
      c.fillStyle = 'rgba(255,255,255,0.5)';
      c.fill();
      c.beginPath();
      c.moveTo(0, -0.8);
      c.lineTo(0.25, -1.25);
      c.strokeStyle = '#7a5a1a';
      c.lineWidth = 0.15;
      c.stroke();
      break;
    case 'lily': // a lily pad with its flower
      c.beginPath();
      c.moveTo(0, 0);
      c.arc(0, 0, 1, 0.4, TAU - 0.1);
      c.closePath();
      c.fillStyle = '#5aa04a';
      c.fill();
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * TAU;
        c.beginPath();
        c.ellipse(Math.cos(a) * 0.25, Math.sin(a) * 0.25, 0.32, 0.15, a, 0, TAU);
        c.fillStyle = '#f6b8d8';
        c.fill();
      }
      c.beginPath();
      c.arc(0, 0, 0.15, 0, TAU);
      c.fillStyle = '#ffe27a';
      c.fill();
      break;
    case 'shrimp':
      c.beginPath();
      c.arc(0, 0, 0.75, -2.6, 1.3);
      c.lineWidth = 0.5;
      c.lineCap = 'round';
      c.strokeStyle = '#ff6a5a';
      c.stroke();
      c.lineWidth = 0.1;
      c.strokeStyle = '#ffc0a8';
      c.beginPath();
      c.moveTo(0.5, 0.65);
      c.lineTo(1.1, 1);
      c.moveTo(0.35, 0.75);
      c.lineTo(0.7, 1.3);
      c.stroke();
      break;
    case 'fernhead': // a curled young fern
      c.beginPath();
      for (let a = 0; a < TAU * 1.6; a += 0.2) {
        const r = 0.95 * Math.exp(-0.28 * a);
        c.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      c.lineWidth = 0.32;
      c.lineCap = 'round';
      c.strokeStyle = '#6aa83a';
      c.stroke();
      c.lineWidth = 0.12;
      c.strokeStyle = '#a8d870';
      c.stroke();
      break;
    case 'emberberry': // warm, and faintly glowing
      c.save();
      c.shadowColor = '#ff6a1a';
      c.shadowBlur = 8;
      for (const [bx, by] of [[-0.3, 0.25], [0.35, 0.2], [0, -0.35]] as const) blob(bx, by, 0.55, '#e8501e', '#8a2410');
      c.restore();
      for (const [bx, by] of [[-0.3, 0.25], [0.35, 0.2], [0, -0.35]] as const) {
        c.beginPath();
        c.arc(bx - 0.15, by - 0.15, 0.15, 0, TAU);
        c.fillStyle = '#ffd08a';
        c.fill();
      }
      break;
    case 'frostberry': // pale blue, frosted
      for (const [bx, by] of [[-0.32, 0.22], [0.35, 0.22], [0, -0.38]] as const) {
        blob(bx, by, 0.55, '#8ac8f0', '#3a7aa8');
        c.beginPath();
        c.arc(bx - 0.18, by - 0.18, 0.18, 0, TAU);
        c.fillStyle = 'rgba(255,255,255,0.9)';
        c.fill();
      }
      break;
    case 'pinecone':
      c.beginPath();
      c.ellipse(0, 0, 0.7, 1, 0, 0, TAU);
      c.fillStyle = '#8a5a30';
      c.fill();
      c.strokeStyle = '#4a2e14';
      c.stroke();
      c.strokeStyle = '#b8844a';
      c.lineWidth = 0.1;
      for (let k = -2; k <= 2; k++) {
        c.beginPath();
        c.moveTo(-0.6, k * 0.32);
        c.lineTo(0, k * 0.32 + 0.2);
        c.lineTo(0.6, k * 0.32);
        c.stroke();
      }
      break;
    case 'ambrosia-glow': { // drawn at the alpha its breath is at: cheaper than a blur
      const halo = c.createRadialGradient(0, 0, 0.6, 0, 0, 1.7);
      halo.addColorStop(0, 'rgba(255,214,110,1)');
      halo.addColorStop(1, 'rgba(255,214,110,0)');
      c.beginPath();
      c.arc(0, 0, 1.7, 0, TAU);
      c.fillStyle = halo;
      c.fill();
      break;
    }
    case 'ambrosia': { // the Rift's golden fruit (its glow is its own picture)
      blob(0, 0.08, 0.82, '#ffc83a', '#b8801a');
      blob(-0.24, -0.2, 0.3, '#fff0b0', '#fff0b0');
      c.beginPath(); // a violet leaf
      c.ellipse(0.3, -0.85, 0.32, 0.14, -0.6, 0, TAU);
      c.fillStyle = '#9a6ad8';
      c.fill();
      break;
    }
    case 'starfruit': { // rare, and it glows (and turns)
      c.save();
      c.shadowColor = '#ffe45a';
      c.shadowBlur = 18;
      c.beginPath();
      for (let k = 0; k < 10; k++) {
        const a = (k / 10) * TAU - Math.PI / 2;
        const r = k % 2 ? 0.45 : 1;
        c.lineTo(Math.cos(a) * r, Math.sin(a) * r);
      }
      c.closePath();
      c.fillStyle = '#ffd23a';
      c.fill();
      c.strokeStyle = '#c8901a';
      c.lineWidth = 0.1;
      c.stroke();
      c.restore();
      break;
    }
    default: // meat
      c.beginPath();
      c.ellipse(0, 0, 1, 0.72, 0, 0, TAU);
      c.fillStyle = '#c4544a';
      c.fill();
      c.strokeStyle = '#86302a';
      c.stroke();
      c.beginPath();
      c.ellipse(-0.1, -0.1, 0.5, 0.3, 0, 0, TAU);
      c.fillStyle = '#e07a6c';
      c.fill();
      for (const s of [-1, 1]) {
        c.beginPath();
        c.arc(s * 1.05, 0, 0.26, 0, TAU);
        c.fillStyle = '#f4ecdc';
        c.fill();
      }
  }
}
