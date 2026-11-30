// The world's painters, run offline by bake.cjs in a browser: every picture of the world that is the same on every map
// (the ground's tiles, ferns, kelp, food, the places food grows, effects, weather, the crown) painted once and packed
// into art/ (two sheets, art/world.png and art/over.png, their cells in art/world.json; each tile its own PNG). The game
// places these pictures and never paints them. The map the server lays out at random (the coast, the borders, the river
// and lake, ponds, tar, lava, ice and crags) is these tiles and cells placed where the map has them (src/ground.ts).
import creatures from '../../src/creatures/creatures.json';
import { STYLE_COLOR } from '../../src/palette';

/** Each species' main colour, from the creature bake: the sparks when it is eaten. */
const BODY_COLOR = Object.fromEntries(Object.entries(creatures.species as Record<string, { color: string }>).map(([k, v]) => [k, v.color]));

type Ctx = CanvasRenderingContext2D;
const TAU = Math.PI * 2;

/** A small seeded random, as the game's painters used it, so a picture comes out the same at every bake. */
function seeded(seed: number): () => number {
  let s = seed >>> 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) / 4294967296;
  };
}

// ---- the packer

interface Painted { name: string; cv: HTMLCanvasElement; k: number; ox: number; oy: number; page: number }
const painted: Painted[] = [];
/** The sheet the cells painted now go on: 0 the ground's (drawn before the creatures), 1 what is drawn with and over them.
 * A canvas plays what it has recorded to the GPU mid-frame whenever the images it has drawn pass 32 MiB (Chrome's
 * pinned-image limit), so sheet 1 and the creature atlas fit under that together, and sheet 0 is drawn before both. */
let page = 0;

/** A cell: painted in its own space over x0, y0 to x1, y1 at k px a unit, its origin at 0, 0 there, and trimmed to what
 * it drew. */
function cell(name: string, k: number, x0: number, y0: number, x1: number, y1: number, paint: (g: Ctx) => void): void {
  const cv = document.createElement('canvas');
  cv.width = Math.ceil((x1 - x0) * k);
  cv.height = Math.ceil((y1 - y0) * k);
  const g = cv.getContext('2d', { willReadFrequently: true })!;
  g.setTransform(k, 0, 0, k, -x0 * k, -y0 * k);
  paint(g);
  const { data, width, height } = g.getImageData(0, 0, cv.width, cv.height);
  let l = width, t = height, r = -1, b = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3]! === 0) continue;
      if (x < l) l = x;
      if (x > r) r = x;
      if (y < t) t = y;
      if (y > b) b = y;
    }
  }
  if (r < 0) throw new Error(`cell ${name} painted nothing`);
  if (l === 0 || t === 0 || r === width - 1 || b === height - 1) throw new Error(`cell ${name} reaches its box's edge: grow the box`);
  const out = document.createElement('canvas');
  out.width = r - l + 1;
  out.height = b - t + 1;
  out.getContext('2d')!.drawImage(cv, -l, -t);
  painted.push({ name, cv: out, k, ox: -x0 * k - l, oy: -y0 * k - t, page });
}

/** The cells of sheet `sheetNo`, tallest first along shelves, 2 px apart; and the manifest's entry for each:
 * [x, y, w, h, k, ox, oy, sheet] (its rect, k px a unit of its space, its origin in px from its corner). */
function pack(width: number, sheetNo: number): { png: string; cells: Record<string, number[]> } {
  const mine = painted.filter((p) => p.page === sheetNo);
  const order = [...mine].sort((p, q) => q.cv.height - p.cv.height || p.name.localeCompare(q.name));
  const at = new Map<Painted, [number, number]>();
  let x = 2, y = 2, shelf = 0;
  for (const p of order) {
    if (p.cv.width + 4 > width) throw new Error(`cell ${p.name} is wider than the sheet`);
    if (x + p.cv.width + 2 > width) {
      x = 2;
      y += shelf + 2;
      shelf = 0;
    }
    at.set(p, [x, y]);
    x += p.cv.width + 2;
    shelf = Math.max(shelf, p.cv.height);
  }
  const sheet = document.createElement('canvas');
  sheet.width = width;
  sheet.height = y + shelf + 2;
  const g = sheet.getContext('2d')!;
  const cells: Record<string, number[]> = {};
  for (const p of [...mine].sort((a, b) => a.name.localeCompare(b.name))) {
    const [px, py] = at.get(p)!;
    g.drawImage(p.cv, px, py);
    cells[p.name] = [px, py, p.cv.width, p.cv.height, p.k, +p.ox.toFixed(3), +p.oy.toFixed(3), sheetNo];
  }
  return { png: sheet.toDataURL('image/png'), cells };
}

// ---- the ground's tiles: 384 px, one a world unit, repeating

const TILE = 384;
const tiles: Record<string, string> = {};

function tile(name: string, base: string, seed: number, paint: (g: Ctx, rnd: () => number) => void): void {
  const cv = document.createElement('canvas');
  cv.width = cv.height = TILE;
  const g = cv.getContext('2d')!;
  g.fillStyle = base;
  g.fillRect(0, 0, TILE, TILE);
  for (const ox of [-TILE, 0, TILE]) { // painted again a tile over each way, so what crosses an edge comes in the other: the tile wraps
    for (const oy of [-TILE, 0, TILE]) {
      g.setTransform(1, 0, 0, 1, ox, oy);
      paint(g, seeded(seed));
    }
  }
  g.setTransform(1, 0, 0, 1, 0, 0);
  tiles[`tile-${name}`] = cv.toDataURL('image/png');
  tileCanvas[name] = cv;
}
const tileCanvas: Record<string, HTMLCanvasElement> = {};

function blotches(g: Ctx, rnd: () => number, colors: string[], n: number, size: number): void {
  for (let i = 0; i < n; i++) {
    g.fillStyle = colors[i % colors.length]!;
    g.beginPath();
    g.ellipse(rnd() * TILE, rnd() * TILE, size * (0.5 + rnd()), size * (0.35 + rnd() * 0.6), rnd() * TAU, 0, TAU);
    g.fill();
  }
}

/** A crack or vein: a few jagged steps from a random start. */
function jag(g: Ctx, rnd: () => number, steps: number, reach: number): void {
  let x = rnd() * TILE;
  let y = rnd() * TILE;
  g.beginPath();
  g.moveTo(x, y);
  for (let k = 0; k < steps; k++) {
    x += rnd() * reach * 2 - reach;
    y += rnd() * reach * 2 - reach;
    g.lineTo(x, y);
  }
  g.stroke();
}

function dots(g: Ctx, rnd: () => number, n: number, color: (rnd: () => number) => string, r0: number, dr: number): void {
  for (let i = 0; i < n; i++) {
    g.fillStyle = color(rnd);
    g.beginPath();
    g.arc(rnd() * TILE, rnd() * TILE, r0 + rnd() * dr, 0, TAU);
    g.fill();
  }
}

function groundTiles(): void {
  tile('grass', '#a5d17f', 7, (g, rnd) => {
    for (let i = 0; i < 26; i++) {
      g.fillStyle = rnd() < 0.5 ? 'rgba(140,196,104,0.5)' : 'rgba(185,224,146,0.5)';
      g.beginPath();
      g.ellipse(rnd() * TILE, rnd() * TILE, 20 + rnd() * 40, 14 + rnd() * 26, rnd() * TAU, 0, TAU);
      g.fill();
    }
    g.lineCap = 'round';
    g.lineWidth = 2;
    for (let i = 0; i < 140; i++) {
      const x = rnd() * TILE;
      const y = rnd() * TILE;
      g.strokeStyle = rnd() < 0.6 ? '#8cbf68' : '#bfe39b';
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x - 3 + rnd() * 2, y - 7 - rnd() * 4);
      g.moveTo(x + 2, y);
      g.lineTo(x + 4 + rnd() * 2, y - 6 - rnd() * 4);
      g.stroke();
    }
    for (let i = 0; i < 18; i++) {
      const x = rnd() * TILE;
      const y = rnd() * TILE;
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
  });
  tile('swamp', '#6b8550', 5 * 97 + 13, (g, rnd) => {
    blotches(g, rnd, ['rgba(80,108,62,0.6)', 'rgba(124,150,88,0.5)', 'rgba(70,96,72,0.55)'], 30, 40);
    g.strokeStyle = '#4e6a3a';
    g.lineWidth = 2;
    g.lineCap = 'round';
    for (let i = 0; i < 70; i++) { // reeds
      const x = rnd() * TILE;
      const y = rnd() * TILE;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + rnd() * 3 - 1.5, y - 9 - rnd() * 6);
      g.stroke();
    }
    dots(g, rnd, 10, () => 'rgba(160,190,90,0.7)', 2, 0);
  });
  tile('volcano', '#5c524a', 3 * 97 + 13, (g, rnd) => {
    blotches(g, rnd, ['rgba(70,62,56,0.6)', 'rgba(110,98,88,0.45)', 'rgba(60,52,48,0.5)'], 28, 42);
    g.lineCap = 'round';
    for (let i = 0; i < 9; i++) { // cracks, some glowing
      const hot = rnd() < 0.45;
      g.strokeStyle = hot ? 'rgba(230,100,40,0.75)' : '#3a322c';
      g.lineWidth = hot ? 2.5 : 2;
      jag(g, rnd, 4, 20);
    }
    dots(g, rnd, 16, (r) => (r() < 0.5 ? '#e0602a' : '#3a322c'), 1.5, 1.5);
  });
  tile('tundra', '#e9f0f4', 4 * 97 + 13, (g, rnd) => {
    blotches(g, rnd, ['rgba(208,222,232,0.6)', 'rgba(250,252,255,0.8)', 'rgba(196,212,226,0.45)'], 32, 40);
    dots(g, rnd, 40, (r) => (r() < 0.5 ? '#ffffff' : 'rgba(170,196,214,0.8)'), 1, 1.5);
  });
  // the Titan's Rift in each of its themes
  tile('rift-calm', '#3e3350', 4 * 97 + 13, (g, rnd) => {
    blotches(g, rnd, ['rgba(60,48,80,0.6)', 'rgba(92,74,120,0.45)', 'rgba(40,32,56,0.5)'], 30, 44);
    g.lineCap = 'round';
    for (let i = 0; i < 10; i++) { // golden veins
      g.strokeStyle = rnd() < 0.6 ? 'rgba(240,196,90,0.7)' : 'rgba(180,140,240,0.55)';
      g.lineWidth = 1.5 + rnd() * 1.5;
      jag(g, rnd, 5, 22);
    }
    dots(g, rnd, 26, (r) => (r() < 0.5 ? 'rgba(255,226,140,0.9)' : 'rgba(200,170,255,0.8)'), 1, 1.6);
  });
  tile('rift-inferno', '#2b1c18', 12 * 97 + 13, (g, rnd) => {
    blotches(g, rnd, ['rgba(60,30,24,0.7)', 'rgba(90,40,28,0.45)', 'rgba(30,18,16,0.6)'], 30, 44);
    g.lineCap = 'round';
    for (let i = 0; i < 14; i++) { // cracks glowing with fire
      const hot = rnd();
      g.strokeStyle = hot < 0.5 ? 'rgba(255,120,30,0.9)' : hot < 0.8 ? 'rgba(255,200,80,0.85)' : 'rgba(180,40,20,0.8)';
      g.lineWidth = 2 + rnd() * 2.5;
      jag(g, rnd, 5, 22);
    }
    dots(g, rnd, 30, (r) => (r() < 0.5 ? '#ffb040' : '#ff6a1a'), 1.2, 1.8);
  });
  tile('rift-blizzard', '#d4eaf5', 13 * 97 + 13, (g, rnd) => {
    blotches(g, rnd, ['rgba(255,255,255,0.75)', 'rgba(184,214,232,0.55)', 'rgba(230,244,252,0.7)'], 34, 46);
    g.lineCap = 'round';
    for (let i = 0; i < 12; i++) { // cracks in the ice
      g.strokeStyle = rnd() < 0.6 ? 'rgba(120,170,205,0.7)' : 'rgba(255,255,255,0.95)';
      g.lineWidth = 1.5 + rnd() * 1.5;
      jag(g, rnd, 4, 25);
    }
    dots(g, rnd, 40, () => 'rgba(255,255,255,0.95)', 1, 1.6);
  });
  tile('rift-flood', '#2f7fb4', 10 * 97 + 13, (g, rnd) => {
    blotches(g, rnd, ['rgba(60,150,200,0.5)', 'rgba(30,100,160,0.5)', 'rgba(90,170,215,0.35)'], 26, 50);
    g.lineCap = 'round';
    g.strokeStyle = 'rgba(220,245,255,0.45)';
    g.lineWidth = 2;
    for (let i = 0; i < 22; i++) { // wavelets
      const x = rnd() * TILE;
      const y = rnd() * TILE;
      g.beginPath();
      g.arc(x, y, 10 + rnd() * 12, Math.PI * 1.15, Math.PI * 1.85);
      g.stroke();
    }
  });
  tile('rift-bog', '#4a4628', 8 * 97 + 13, (g, rnd) => {
    blotches(g, rnd, ['rgba(70,62,32,0.65)', 'rgba(96,92,46,0.5)', 'rgba(52,50,30,0.6)'], 30, 46);
    g.strokeStyle = 'rgba(140,150,80,0.55)';
    g.lineWidth = 1.5;
    for (let i = 0; i < 26; i++) { // bubbles in the muck
      g.beginPath();
      g.arc(rnd() * TILE, rnd() * TILE, 2 + rnd() * 5, 0, TAU);
      g.stroke();
    }
    g.strokeStyle = '#5e6a30';
    g.lineWidth = 2;
    g.lineCap = 'round';
    for (let i = 0; i < 40; i++) { // reeds
      const x = rnd() * TILE;
      const y = rnd() * TILE;
      g.beginPath();
      g.moveTo(x, y);
      g.lineTo(x + rnd() * 4 - 2, y - 8 - rnd() * 6);
      g.stroke();
    }
  });
  tile('rift-storm', '#3a414c', 10 * 97 + 13, (g, rnd) => {
    blotches(g, rnd, ['rgba(54,62,74,0.7)', 'rgba(80,90,104,0.45)', 'rgba(40,46,56,0.6)'], 30, 46);
    for (let i = 0; i < 16; i++) { // puddles catching the light
      g.fillStyle = 'rgba(150,175,205,0.3)';
      g.beginPath();
      g.ellipse(rnd() * TILE, rnd() * TILE, 8 + rnd() * 16, 4 + rnd() * 8, rnd() * TAU, 0, TAU);
      g.fill();
    }
    g.strokeStyle = 'rgba(255,240,140,0.5)';
    g.lineWidth = 1.5;
    for (let i = 0; i < 5; i++) jag(g, rnd, 3, 15); // scorch marks of old strikes
  });
}

// ---- ferns, snowdrifts and charred shrubs: a few of each, at one size, placed scaled to each bush

const BUSH_R = 80;
const BUSH_K = 1.5;
const BUSHES = 4;

function fern(c: Ctx, r: number, rnd: () => number, dark: boolean): void {
  c.beginPath();
  c.ellipse(8, 12, r * 1.02, r * 0.95, 0, 0, TAU);
  c.fillStyle = 'rgba(20,50,20,0.22)';
  c.fill();
  c.beginPath();
  c.arc(0, 0, r * 0.82, 0, TAU);
  c.fillStyle = dark ? '#2a4a26' : '#356f31';
  c.fill();
  // fronds: long leaves from the middle, each with its leaflets
  const n = 9;
  const base = rnd() * TAU;
  const shades = dark ? ([['#365a2c', 1.02, 0], ['#4a7238', 0.85, 0.5]] as const) : ([['#3f8a3a', 1.02, 0], ['#5aa74b', 0.85, 0.5]] as const);
  for (const [shade, len, off] of shades) {
    for (let f = 0; f < n; f++) {
      const a = base + ((f + off) * TAU) / n + (rnd() - 0.5) * 0.2;
      const L = r * len;
      c.beginPath();
      c.ellipse(Math.cos(a) * L * 0.5, Math.sin(a) * L * 0.5, L * 0.52, r * 0.17, a, 0, TAU);
      c.fillStyle = shade;
      c.fill();
      c.strokeStyle = 'rgba(30,70,30,0.55)';
      c.lineWidth = 1.5;
      c.beginPath();
      c.moveTo(0, 0);
      c.lineTo(Math.cos(a) * L, Math.sin(a) * L);
      for (let k = 1; k < 5; k++) {
        const px = Math.cos(a) * L * (k / 5);
        const py = Math.sin(a) * L * (k / 5);
        for (const s of [-1, 1]) {
          c.moveTo(px, py);
          c.lineTo(px + Math.cos(a + s * 1.1) * r * 0.13, py + Math.sin(a + s * 1.1) * r * 0.13);
        }
      }
      c.stroke();
    }
  }
  c.beginPath();
  c.arc(0, 0, r * 0.16, 0, TAU);
  c.fillStyle = '#6fbf5a';
  c.fill();
}

/** A tundra bush: a white mound, shaded blue. */
function snowdrift(c: Ctx, r: number, rnd: () => number): void {
  c.beginPath();
  c.ellipse(8, 12, r * 1.02, r * 0.95, 0, 0, TAU);
  c.fillStyle = 'rgba(80,110,140,0.22)';
  c.fill();
  for (const [k, fill] of [[1, '#c8d8e6'], [0.8, '#e4eef6'], [0.5, '#fbfdff']] as const) {
    c.beginPath();
    for (let n = 0; n <= 14; n++) {
      const a = (n / 14) * TAU;
      const rr = r * k * (0.85 + rnd() * 0.2);
      c.lineTo(-(1 - k) * r * 0.2 + Math.cos(a) * rr, -(1 - k) * r * 0.25 + Math.sin(a) * rr);
    }
    c.closePath();
    c.fillStyle = fill;
    c.fill();
  }
}

/** A volcano bush: black twigs round a charred heart; its embers glow live over it, where `embers` says. */
function ashShrub(c: Ctx, r: number, rnd: () => number, embers: number[]): void {
  c.beginPath();
  c.ellipse(8, 12, r, r * 0.92, 0, 0, TAU);
  c.fillStyle = 'rgba(20,10,5,0.3)';
  c.fill();
  c.beginPath();
  c.arc(0, 0, r * 0.85, 0, TAU);
  c.fillStyle = '#2e2622';
  c.fill();
  c.lineCap = 'round';
  for (let n = 0; n < 14; n++) {
    const a = rnd() * TAU;
    const L = r * (0.6 + rnd() * 0.45);
    c.beginPath();
    c.moveTo(0, 0);
    c.quadraticCurveTo(Math.cos(a + 0.3) * L * 0.5, Math.sin(a + 0.3) * L * 0.5, Math.cos(a) * L, Math.sin(a) * L);
    c.strokeStyle = n % 2 ? '#4a3e36' : '#3a302a';
    c.lineWidth = 5;
    c.stroke();
  }
  for (let n = 0; n < 6; n++) {
    const a = rnd() * TAU;
    const d = rnd() * r * 0.7;
    embers.push(+(Math.cos(a) * d / r).toFixed(4), +(Math.sin(a) * d / r).toFixed(4));
  }
}

function bushes(data: Record<string, unknown>): void {
  const e = BUSH_R * 1.15 + 20;
  const embers: number[][] = [];
  for (let v = 0; v < BUSHES; v++) {
    const at = (name: string, paint: (g: Ctx) => void): void => cell(`bush:${name}:${v}`, BUSH_K, -e, -e, e + 12, e + 14, paint);
    at('meadow', (g) => fern(g, BUSH_R, seeded(50 + v), false));
    at('swamp', (g) => fern(g, BUSH_R, seeded(50 + v), true));
    at('tundra', (g) => snowdrift(g, BUSH_R, seeded(50 + v)));
    const mine: number[] = [];
    at('volcano', (g) => ashShrub(g, BUSH_R, seeded(50 + v), mine));
    embers.push(mine);
  }
  for (const [name, fill] of [['hot', '#ff8a2a'], ['cold', '#c84a1a']] as const) {
    cell(`ember:${name}`, 4, -5, -5, 5, 5, (g) => {
      g.beginPath();
      g.arc(0, 0, 3.5, 0, TAU);
      g.fillStyle = fill;
      g.fill();
    });
  }
  data.bush = { r: BUSH_R, variants: BUSHES, embers };
}

// ---- kelp: a frond in each colour at each bend, a clump's disc, and a few clumps' seed pods

const BENDS = 17; // frames of a frond's bend, from straight to the most its sway bends it
const FROND_W = 0.185; // a frond's width in its lengths
const FROND_L = 110 * 1.15; // the longest frond, in world units
const KELP_K = 1.5;
const KELP_R = 85;
const PODS = 4;

function kelp(data: Record<string, unknown>): void {
  const x0 = -FROND_W / 2 - 0.02;
  const x1 = 1 + FROND_W / 2 + 0.02;
  const y0 = -FROND_W / 2 - 0.02;
  const y1 = 0.3 * Math.sin(0.5) + FROND_W / 2 + 0.02;
  for (const [col, color] of ['#7f8f2e', '#5f8f34'].entries()) {
    for (let j = 0; j < BENDS; j++) {
      const bend = (j / (BENDS - 1)) * 0.5;
      cell(`frond:${col}:${j}`, KELP_K * FROND_L, x0, y0, x1, y1, (g) => {
        g.lineCap = 'round';
        g.lineWidth = FROND_W;
        g.strokeStyle = color;
        g.beginPath();
        g.moveTo(0, 0);
        g.quadraticCurveTo(0.6 * Math.cos(bend), 0.6 * Math.sin(bend), 1, 0);
        g.stroke();
      });
    }
  }
  const d = 110 * 0.85 + 2;
  cell('kelp:disc', KELP_K, -d, -d, d, d, (g) => {
    g.beginPath();
    g.arc(0, 0, 110 * 0.85, 0, TAU);
    g.fillStyle = 'rgba(28,78,58,0.96)';
    g.fill();
  });
  const p = KELP_R * 0.7 + 6;
  for (let v = 0; v < PODS; v++) {
    cell(`kelp:pods:${v}`, KELP_K * 2, -p, -p, p, p, (g) => {
      const rnd = seeded(900 + v);
      g.beginPath();
      for (let b = 0; b < 6; b++) {
        const a = rnd() * TAU;
        const dd = rnd() * KELP_R * 0.7;
        const x = Math.cos(a) * dd;
        const y = Math.sin(a) * dd;
        g.moveTo(x + 4, y);
        g.arc(x, y, 4, 0, TAU);
      }
      g.fillStyle = '#c9b84a';
      g.fill();
    });
  }
  data.kelp = { r: KELP_R, disc: 110, pods: PODS, bends: BENDS, frondW: FROND_W };
}

// ---- food: each kind at each of its turns, in its own space where its radius is 1

const FOOD_K = 24; // px a radius
const TURNS = 12; // a food lies turned by (id % 12) * 0.5
const STAR_TURNS = 24; // a starfruit turns as it lies: frames over a fifth of a turn, its symmetry
const TERMITE_TURNS = 16;

function paintFood(c: Ctx, name: string): void {
  c.lineWidth = 0.12;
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
      c.shadowBlur = 0.75 * FOOD_K;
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
    case 'ambrosia-glow': { // placed at the alpha its breath is at
      const halo = c.createRadialGradient(0, 0, 0.6, 0, 0, 1.7);
      halo.addColorStop(0, 'rgba(255,214,110,1)');
      halo.addColorStop(1, 'rgba(255,214,110,0)');
      c.beginPath();
      c.arc(0, 0, 1.7, 0, TAU);
      c.fillStyle = halo;
      c.fill();
      break;
    }
    case 'ambrosia': // the Rift's golden fruit (its glow is its own picture)
      blob(0, 0.08, 0.82, '#ffc83a', '#b8801a');
      blob(-0.24, -0.2, 0.3, '#fff0b0', '#fff0b0');
      c.beginPath(); // a violet leaf
      c.ellipse(0.3, -0.85, 0.32, 0.14, -0.6, 0, TAU);
      c.fillStyle = '#9a6ad8';
      c.fill();
      break;
    case 'starfruit': // rare, and it glows (and turns)
      c.save();
      c.shadowColor = '#ffe45a';
      c.shadowBlur = FOOD_K;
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
    case 'meat':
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
      break;
    default:
      throw new Error(`no painter for food ${name}`);
  }
}

const FOODS = ['berry', 'mushroom', 'egg', 'krill', 'clam', 'fish', 'meat', 'ginkgo', 'lily', 'shrimp', 'fernhead', 'emberberry', 'frostberry', 'pinecone', 'ambrosia'];

function food(data: Record<string, unknown>): void {
  const e = 2.6;
  const turned = (name: string, a: number, paint: string): void =>
    cell(name, FOOD_K, -e, -e, e, e, (g) => {
      g.rotate(a);
      paintFood(g, paint);
    });
  for (const name of FOODS) for (let j = 0; j < TURNS; j++) turned(`food:${name}:${j}`, j * 0.5, name);
  for (let j = 0; j < STAR_TURNS; j++) turned(`food:starfruit:${j}`, (j / STAR_TURNS) * (TAU / 5), 'starfruit');
  turned('food:ambrosia-glow', 0, 'ambrosia-glow');
  for (let j = 0; j < TERMITE_TURNS; j++) { // a termite, its body along its heading and its head before it
    cell(`food:termite:${j}`, FOOD_K * 2, -0.4, -0.4, 0.4, 0.4, (g) => {
      const a = (j / TERMITE_TURNS) * TAU;
      g.beginPath();
      g.ellipse(0, 0, 0.22, 0.13, a, 0, TAU);
      g.fillStyle = '#f0e2c4';
      g.fill();
      g.beginPath();
      g.arc(Math.cos(a) * 0.2, Math.sin(a) * 0.2, 0.11, 0, TAU);
      g.fillStyle = '#a8743c';
      g.fill();
    });
  }
  data.food = { turns: TURNS, starTurns: STAR_TURNS, termiteTurns: TERMITE_TURNS, pulse: 1.06 };
}

// ---- the places food grows: each still picture at one size, a ginkgo's leaves at each step of their sway, and the
// cells that move over them (a crystal's glow, the shine on bones, ripples, bubbles)

const SOURCE_K = 2;
const SOURCE_R: Record<string, number> = { tree: 52, crystal: 48, mound: 26, nest: 23, bones: 85, hole: 24, vent: 27 };
const TREE_FRAMES = 8;
const RIPPLE_FRAMES = 12;

function paintSource(c: Ctx, kind: string, r: number): void {
  switch (kind) {
    case 'crystal': // a cluster of crystals that ambrosia grows round
      for (let k = 0; k < 7; k++) {
        const a = (k / 7) * TAU + 0.3;
        const len = r * (0.7 + ((k * 37) % 10) / 20);
        const bx = Math.cos(a) * r * 0.25;
        const by = Math.sin(a) * r * 0.25;
        const tx = Math.cos(a) * len;
        const ty = Math.sin(a) * len;
        const nx = -Math.sin(a) * r * 0.16;
        const ny = Math.cos(a) * r * 0.16;
        c.beginPath();
        c.moveTo(bx + nx, by + ny);
        c.lineTo(tx + nx * 0.4, ty + ny * 0.4);
        c.lineTo(tx + Math.cos(a) * r * 0.18, ty + Math.sin(a) * r * 0.18);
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
      c.arc(0, 0, r * 0.3, 0, TAU);
      c.fillStyle = '#ffd86a';
      c.fill();
      break;
    case 'mound': // a termite mound: a lumpy cone of earth
      for (const [k, fill] of [[1, '#a8743c'], [0.7, '#bf8a4a'], [0.4, '#d4a060']] as const) {
        c.beginPath();
        for (let n = 0; n <= 12; n++) {
          const a = (n / 12) * TAU;
          const rr = r * k * (0.9 + Math.sin(a * 4) * 0.1);
          c.lineTo(Math.cos(a) * rr, Math.sin(a) * rr);
        }
        c.closePath();
        c.fillStyle = fill;
        c.fill();
      }
      for (let n = 0; n < 5; n++) {
        const a = n * 1.3;
        c.beginPath();
        c.arc(Math.cos(a) * r * 0.55, Math.sin(a) * r * 0.55, 2.5, 0, TAU);
        c.fillStyle = '#4a2e14';
        c.fill();
      }
      break;
    case 'nest': // a ring of twigs
      c.lineWidth = 6;
      c.lineCap = 'round';
      for (let n = 0; n < 14; n++) {
        const a = (n / 14) * TAU;
        c.beginPath();
        c.moveTo(Math.cos(a) * r * 0.65, Math.sin(a) * r * 0.65);
        c.lineTo(Math.cos(a + 0.6) * r * 1.05, Math.sin(a + 0.6) * r * 1.05);
        c.strokeStyle = n % 2 ? '#8a6438' : '#a87c48';
        c.stroke();
      }
      c.beginPath();
      c.arc(0, 0, r * 0.6, 0, TAU);
      c.fillStyle = '#6b4a28';
      c.fill();
      break;
    case 'bones': { // a fallen giant, still meaty: red flesh on the spine and between the ribs, bones over it
      const meat = (x: number, y: number, rx: number, ry: number, rot: number): void => {
        c.beginPath();
        c.ellipse(x, y, rx, ry, rot, 0, TAU);
        c.fillStyle = '#b5413a';
        c.fill();
        c.strokeStyle = '#7e2a24';
        c.lineWidth = r * 0.03;
        c.stroke();
        c.beginPath();
        c.ellipse(x - rx * 0.2, y - ry * 0.25, rx * 0.55, ry * 0.45, rot, 0, TAU);
        c.fillStyle = '#d9685c';
        c.fill();
        c.beginPath(); // a streak of fat
        c.ellipse(x + rx * 0.15, y + ry * 0.1, rx * 0.35, ry * 0.12, rot + 0.4, 0, TAU);
        c.fillStyle = 'rgba(255,235,220,0.75)';
        c.fill();
      };
      c.beginPath();
      c.ellipse(6, 8, r * 1.2, r * 0.85, 0, 0, TAU);
      c.fillStyle = 'rgba(60,20,15,0.18)';
      c.fill();
      meat(-r * 0.1, 0, r * 0.85, r * 0.26, 0);
      for (let n = 0; n < 6; n++) {
        if (n % 2 === 0) meat(-r * 0.65 + n * r * 0.26, -r * 0.42, r * 0.16, r * 0.24, 0.2);
        if (n % 2 === 1) meat(-r * 0.65 + n * r * 0.26, r * 0.42, r * 0.16, r * 0.24, -0.2);
      }
      c.strokeStyle = '#efe6d2';
      c.lineCap = 'round';
      c.lineWidth = r * 0.12;
      c.beginPath();
      c.moveTo(-r, 0);
      c.lineTo(r * 0.7, 0);
      c.stroke();
      c.lineWidth = r * 0.08;
      for (let n = 0; n < 6; n++) {
        const x = -r * 0.75 + n * r * 0.26;
        for (const side of [-1, 1]) {
          c.beginPath();
          c.moveTo(x, 0);
          c.quadraticCurveTo(x + r * 0.15, side * r * 0.55, x - r * 0.05, side * r * 0.8);
          c.stroke();
        }
      }
      for (let n = 0; n < 4; n++) meat(-r * 0.55 + n * r * 0.36, (n % 2 ? 1 : -1) * r * 0.18, r * 0.1, r * 0.08, n); // bits on the bone
      c.beginPath();
      c.ellipse(r * 0.95, 0, r * 0.32, r * 0.24, 0, 0, TAU);
      c.fillStyle = '#efe6d2';
      c.fill();
      for (const side of [-1, 1]) {
        c.beginPath();
        c.arc(r * 1.02, side * r * 0.1, r * 0.07, 0, TAU);
        c.fillStyle = '#5a4a3a';
        c.fill();
      }
      break;
    }
    case 'hole': // a fishing hole cut in the ice
      c.beginPath();
      c.arc(0, 0, r * 1.25, 0, TAU);
      c.fillStyle = '#e8f6ff';
      c.fill();
      c.beginPath();
      c.arc(0, 0, r, 0, TAU);
      c.fillStyle = '#1f4a6a';
      c.fill();
      break;
    case 'vent': // a smoking vent on the sea floor
      c.beginPath();
      c.arc(0, 0, r, 0, TAU);
      c.fillStyle = '#3a3a44';
      c.fill();
      c.beginPath();
      c.arc(0, 0, r * 0.45, 0, TAU);
      c.fillStyle = '#ff8a3a';
      c.fill();
      break;
  }
}

/** A ginkgo's crown at a step of its sway (`phase` of a turn): a fan of fan-shaped leaves, its middle and its trunk. */
function paintTree(c: Ctx, r: number, phase: number): void {
  for (const odd of [0, 1]) {
    c.beginPath();
    for (let k = odd; k < 9; k += 2) {
      const a = (k / 9) * TAU + Math.sin(phase * TAU + k) * 0.03;
      c.moveTo(0, 0);
      c.arc(0, 0, r * 1.05, a - 0.3, a + 0.3);
      c.closePath();
    }
    c.fillStyle = odd ? '#d8c03a' : '#c4b030';
    c.fill();
  }
  c.beginPath();
  c.arc(0, 0, r * 0.6, 0, TAU);
  c.fillStyle = '#b09a28';
  c.fill();
  c.beginPath();
  c.arc(0, 0, r * 0.22, 0, TAU);
  c.fillStyle = '#6b4a2a';
  c.fill();
}

function ring(name: string, k: number, r: number, width: number, color: string): void {
  const e = r + width;
  cell(name, k, -e - 1, -e - 1, e + 1, e + 1, (g) => {
    g.beginPath();
    g.arc(0, 0, r, 0, TAU);
    g.lineWidth = width;
    g.strokeStyle = color;
    g.stroke();
  });
}

function glow(name: string, k: number, r0: number, r1: number, from: string, to: string): void {
  cell(name, k, -r1 - 0.1, -r1 - 0.1, r1 + 0.1, r1 + 0.1, (g) => {
    const gr = g.createRadialGradient(0, 0, r0, 0, 0, r1);
    gr.addColorStop(0, from);
    gr.addColorStop(1, to);
    g.beginPath();
    g.arc(0, 0, r1, 0, TAU);
    g.fillStyle = gr;
    g.fill();
  });
}

function sources(data: Record<string, unknown>): void {
  for (const kind of ['crystal', 'mound', 'nest', 'bones', 'hole', 'vent']) {
    const r = SOURCE_R[kind]!;
    const e = r * 1.4 + 12;
    cell(`source:${kind}`, SOURCE_K, -e, -e, e, e, (g) => paintSource(g, kind, r));
  }
  const tr = SOURCE_R.tree!;
  for (let j = 0; j < TREE_FRAMES; j++) cell(`source:tree:${j}`, SOURCE_K, -tr * 1.1, -tr * 1.1, tr * 1.1, tr * 1.1, (g) => paintTree(g, tr, j / TREE_FRAMES));
  glow('source:crystal-glow', 32, 0.2, 1.8, 'rgba(255,220,130,1)', 'rgba(180,130,255,0)');
  cell('source:bones-glint', SOURCE_K, -0.6 * 85, -0.2 * 85, 0, 0.1 * 85, (g) => {
    g.beginPath();
    g.ellipse(-85 * 0.3, -85 * 0.06, 85 * 0.25, 85 * 0.05, 0, 0, TAU);
    g.fillStyle = '#ffffff';
    g.fill();
  });
  // ripples and bubbles at each step of their swell: radius, width and alpha as each phase has them
  for (let j = 0; j < RIPPLE_FRAMES; j++) {
    const p = (j + 0.5) / RIPPLE_FRAMES;
    ring(`ripple:hole:${j}`, SOURCE_K, SOURCE_R.hole! * (0.2 + p * 0.7), 2, `rgba(200,235,255,${0.6 * (1 - p)})`);
    ring(`ripple:lava:${j}`, SOURCE_K, 3 + p * 12, 2.5, `rgba(255,240,170,${0.8 * (1 - p)})`);
    ring(`ripple:tar:${j}`, SOURCE_K, 4 + p * 9, 2, `rgba(120,100,70,${0.6 * (1 - p)})`);
  }
  // a lava pool's middle as it brightens, over its dimmest, in its core's radii; a crust's floe
  glow('lava:hot', 64, 0.12, 0.6, 'rgba(255,240,120,1)', 'rgba(255,240,120,0)');
  data.source = { r: SOURCE_R, tree: TREE_FRAMES, ripple: RIPPLE_FRAMES };
}

// ---- what effects and statuses put on and round creatures, its radius a unit: rings (a stroke 0.06 wide), a pull's
// spiral arm, tints, a block of ice, cracks in stone, lightning, stars, the "!" of fear

const RING_K = 40;
const TINTS = ['255,40,30', '255,110,20', '110,220,60', '170,230,255', '255,240,120', '20,70,130', '38,18,58', '22,10,34'];

function statusCells(styled: Set<string>): void {
  for (const color of new Set([...styled, '#78e63c', '#c8f0ff'])) {
    ring(`ring:${color}`, RING_K, 1, 0.06, color);
    cell(`arm:${color}`, RING_K, -1.1, -1.1, 1.1, 1.1, (g) => { // from the rim in to the middle, 4.2 radians round
      g.beginPath();
      for (let s = 0; s <= 24; s++) g.lineTo(Math.cos((s / 24) * 4.2) * (1 - (s / 24) * 0.85), Math.sin((s / 24) * 4.2) * (1 - (s / 24) * 0.85));
      g.lineCap = 'round';
      g.lineJoin = 'round';
      g.lineWidth = 0.06;
      g.strokeStyle = color;
      g.stroke();
    });
  }
  for (const rgb of TINTS) cell(`tint:${rgb}`, 32, -1.05, -1.05, 1.05, 1.05, (g) => disc(g, 0, 0, 1, `rgb(${rgb})`));
  cell('ring:dash', RING_K, -1.1, -1.1, 1.1, 1.1, (g) => { // a hidden creature's own outline: 24 dashes
    g.setLineDash([TAU / 48, TAU / 48]);
    g.beginPath();
    g.arc(0, 0, 1, 0, TAU);
    g.lineWidth = 0.05;
    g.strokeStyle = '#ffffff';
    g.stroke();
  });
  cell('frozen', RING_K, -1.4, -1.3, 1.4, 1.3, (g) => { // a block of ice, facing along x
    g.beginPath();
    for (let k = 0; k < 6; k++) g.lineTo(Math.cos((k / 6) * TAU + Math.PI / 6) * 1.3, Math.sin((k / 6) * TAU + Math.PI / 6) * 1.15);
    g.closePath();
    g.fillStyle = 'rgba(200,240,255,0.5)';
    g.fill();
    g.lineWidth = 0.06;
    g.strokeStyle = 'rgba(255,255,255,0.9)';
    g.stroke();
    g.beginPath(); // glints
    g.moveTo(-0.7, -0.55);
    g.lineTo(-0.3, -0.8);
    g.moveTo(-0.75, -0.3);
    g.lineTo(-0.55, -0.42);
    g.stroke();
  });
  cell('cracks', RING_K, -0.9, -0.9, 0.9, 0.9, (g) => { // cracks in stone, the first along x
    g.strokeStyle = 'rgba(40,40,40,0.55)';
    g.lineWidth = 0.04;
    g.beginPath();
    for (let k = 0; k < 3; k++) {
      const a = k * 2.1;
      g.moveTo(Math.cos(a) * 0.1, Math.sin(a) * 0.1);
      g.lineTo(Math.cos(a + 0.3) * 0.45, Math.sin(a + 0.3) * 0.45);
      g.lineTo(Math.cos(a - 0.1) * 0.75, Math.sin(a - 0.1) * 0.75);
    }
    g.stroke();
  });
  for (let v = 0; v < 4; v++) { // lightning crawling a little way round a creature's rim, from angle 0
    const rnd = seeded(40 + v);
    cell(`shock:${v}`, RING_K, -1.3, -1.3, 1.3, 1.3, (g) => {
      g.beginPath();
      for (let s = 0; s <= 4; s++) g.lineTo(Math.cos(s * 0.45) * (0.9 + (rnd() - 0.5) * 0.4), Math.sin(s * 0.45) * (0.9 + (rnd() - 0.5) * 0.4));
      g.lineCap = 'round';
      g.lineJoin = 'round';
      g.strokeStyle = '#ffe84a';
      g.lineWidth = 0.08;
      g.stroke();
      g.strokeStyle = '#ffffff';
      g.lineWidth = 0.03;
      g.stroke();
    });
  }
  for (const color of ['#ffffff', '#ffe45a']) { // a star of radius 6 px, its rim 1 px
    cell(`star:${color}`, 4, -8, -8, 8, 8, (g) => {
      g.beginPath();
      for (let m = 0; m < 10; m++) g.lineTo(Math.cos((m / 10) * TAU - Math.PI / 2) * (m % 2 ? 2.5 : 6), Math.sin((m / 10) * TAU - Math.PI / 2) * (m % 2 ? 2.5 : 6));
      g.closePath();
      g.fillStyle = color;
      g.fill();
      g.lineWidth = 1;
      g.strokeStyle = 'rgba(60,40,10,0.5)';
      g.stroke();
    });
  }
  cell('fear', 4, -12, -12, 12, 12, (g) => { // a "!" in a purple disc 9 px round
    disc(g, 0, 0, 9, '#8a5ad8');
    g.lineWidth = 2;
    g.strokeStyle = '#ffffff';
    g.stroke();
    g.fillStyle = '#ffffff';
    g.font = '900 13px ui-rounded, "Nunito", system-ui, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('!', 0, 1);
  });
}

// ---- the map's pieces: a few of each feature at radius 1, placed scaled to each; the lake at its radius; the river's
// and the beach's cross-sections and the Rift rim's glowing dashes, placed stretched along each stretch of them; the
// Rift's stones; the border's dashes as two tiles

const MAP = { pond: 2, tar: 3, lava: 3, ice: 3, rock: 2, reef: 2, riverHalf: 150, rimDash: 270, current: 380 };
const ROCK_LOOK: Record<string, [string, string, string, string]> = {
  // fill, edge, top, cracks
  meadow: ['#9a958a', '#5e5a52', '#b5b0a4', '#7d786e'],
  swamp: ['#7a8a6a', '#4a5a3e', '#8e9e7c', '#5a7a3a'],
  volcano: ['#2e2834', '#15121a', '#463e50', '#8a7aa0'],
  tundra: ['#9aa4ac', '#5a646c', '#c8d0d6', '#7a848c'],
  rift: ['#4a3e5e', '#241c30', '#66587e', '#e8b84a'],
};

/** A lumpy outline round 0, 0: n + 1 points at (base + a sway of `sway` + up to `jitter` at random). */
function lumpy(c: Ctx, n: number, base: number, sway: number, jitter: number, i: number, rnd: () => number): void {
  c.beginPath();
  for (let k = 0; k <= n; k++) {
    const a = (k / n) * TAU;
    const r = base + Math.sin(a * 3 + i) * sway + rnd() * jitter;
    c.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  c.closePath();
}

const disc = (c: Ctx, x: number, y: number, r: number, fill: string | CanvasGradient | CanvasPattern): void => {
  c.beginPath();
  c.arc(x, y, r, 0, TAU);
  c.fillStyle = fill;
  c.fill();
};

function radial(c: Ctx, x0: number, y0: number, r0: number, r1: number, stops: [number, string][]): CanvasGradient {
  const g = c.createRadialGradient(x0, y0, r0, 0, 0, r1);
  for (const [at, color] of stops) g.addColorStop(at, color);
  return g;
}

/** A pond, its lily pads (some in flower) on it; sizes in units are of a pond of radius 200. */
function paintPond(g: Ctx, murky: boolean, v: number): void {
  const R = 200;
  disc(g, 0, 0, 1 + 12 / R, murky ? '#7a6e48' : '#d8c891');
  disc(g, 0, 0, 1, radial(g, -0.2, -0.2, 0.1, 1, [[0, murky ? '#7a9a6a' : '#79c3e0'], [1, murky ? '#3e5a40' : '#3f90bd']]));
  const rnd = seeded(1000 + v + (murky ? 7 : 0));
  for (let k = 0; k < 4; k++) {
    const a = rnd() * TAU;
    const d = 0.45 + rnd() * 0.4;
    const x = Math.cos(a) * d;
    const y = Math.sin(a) * d;
    const r = (12 + rnd() * 10) / R;
    const notch = rnd() * TAU;
    g.beginPath();
    g.moveTo(x, y);
    g.arc(x, y, r, notch + 0.5, notch + TAU - 0.1);
    g.closePath();
    g.fillStyle = '#5aa04a';
    g.fill();
    if (rnd() < 0.5) disc(g, x + 3 / R, y - 3 / R, 4 / R, '#f6c5dc');
  }
}

/** A crag on land in a biome's look, or a reef (look null): its shadow, a lumpy outline, a flat top, and cracks or
 * coral; sizes in units are of a crag of radius 85. */
function paintCrag(g: Ctx, look: string | null, v: number): void {
  const R = 85;
  const rnd = seeded((look ? 500 : 700) + v);
  g.beginPath();
  g.ellipse(10 / R, 14 / R, 1.02, 0.95, 0, 0, TAU);
  g.fillStyle = look ? 'rgba(20,40,20,0.25)' : 'rgba(10,40,70,0.25)';
  g.fill();
  g.beginPath();
  for (let n = 0; n <= 16; n++) {
    const a = (n / 16) * TAU;
    const r = 0.9 + rnd() * 0.12;
    g.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  g.closePath();
  const l = look ? ROCK_LOOK[look]! : ['#e07a6a', '#9a4038', '#f0a08a', ''];
  g.fillStyle = l[0]!;
  g.fill();
  g.strokeStyle = l[1]!;
  g.lineWidth = 4 / R;
  g.stroke();
  disc(g, -0.12, -0.12, 0.68, l[2]!);
  const oval = (x: number, y: number, rx: number, ry: number, a: number, fill: string): void => {
    g.beginPath();
    g.ellipse(x, y, rx, ry, a, 0, TAU);
    g.fillStyle = fill;
    g.fill();
  };
  if (look === 'tundra') oval(-0.2, -0.25, 0.5, 0.32, -0.3, '#f6fafc'); // a cap of snow
  if (look === 'volcano') oval(-0.25, -0.3, 0.28, 0.08, -0.5, 'rgba(200,180,255,0.45)'); // a glassy gleam
  if (!look) {
    for (let n = 0; n < 9; n++) {
      const a = rnd() * TAU;
      const d = rnd() * 0.7;
      disc(g, Math.cos(a) * d, Math.sin(a) * d, (5 + rnd() * 6) / R, ['#f6c26a', '#c86ad0', '#fff0e0'][n % 3]!);
    }
    return;
  }
  g.strokeStyle = l[3]!;
  g.lineWidth = 2.5 / R;
  for (let n = 0; n < 3; n++) {
    const a = rnd() * TAU;
    g.beginPath();
    g.moveTo(Math.cos(a) * 0.15, Math.sin(a) * 0.15);
    g.lineTo(Math.cos(a + 0.3) * 0.5, Math.sin(a + 0.3) * 0.5);
    g.lineTo(Math.cos(a) * 0.75, Math.sin(a) * 0.75);
    g.stroke();
  }
}

/** An ice sheet, pale and glassy, with shine and cracks; sizes in units are of a sheet of radius 240. */
function paintIce(g: Ctx, v: number): void {
  const R = 240;
  const rnd = seeded(1700 + v);
  g.beginPath();
  for (let k = 0; k <= 18; k++) {
    const a = (k / 18) * TAU;
    const r = 0.92 + rnd() * 0.1;
    g.lineTo(Math.cos(a) * r, Math.sin(a) * r);
  }
  g.closePath();
  g.fillStyle = 'rgba(196,232,250,0.9)';
  g.fill();
  g.strokeStyle = '#9ccae4';
  g.lineWidth = 5 / R;
  g.stroke();
  g.strokeStyle = 'rgba(255,255,255,0.8)';
  g.lineWidth = 6 / R;
  g.lineCap = 'round';
  for (let k = 0; k < 3; k++) {
    const x = -0.4 + rnd() * 0.5;
    const y = -0.4 + rnd() * 0.5;
    g.beginPath();
    g.moveTo(x, y);
    g.lineTo(x + 0.25, y - 0.12);
    g.stroke();
  }
  g.strokeStyle = '#a8d0e8';
  g.lineWidth = 2 / R;
  for (let k = 0; k < 4; k++) {
    let x = rnd() - 0.5;
    let y = rnd() - 0.5;
    g.beginPath();
    g.moveTo(x, y);
    for (let n = 0; n < 3; n++) {
      x += (rnd() - 0.5) * 0.4;
      y += (rnd() - 0.5) * 0.4;
      g.lineTo(x, y);
    }
    g.stroke();
  }
}

/** Dashes along x from 0 to `len`, `on` long every `period`, `width` wide, in `color`. */
function dashes(name: string, k: number, len: number, on: number, period: number, width: number, color: string): void {
  const m = 2 / k;
  cell(name, k, -m, -width / 2 - m, len + m, width / 2 + m, (g) => {
    g.fillStyle = color;
    for (let x = 0; x < len; x += period) g.fillRect(x, -width / 2, Math.min(on, len - x), width);
  });
}

/** A cross-section: bands from the middle out, [half width, colour] widest first, `len` long. */
function bands(name: string, k: number, len: number, list: [number, number, string][]): void {
  const x0 = Math.min(...list.map(([a]) => a));
  const x1 = Math.max(...list.map(([, b]) => b));
  const m = 2 / k;
  cell(name, k, x0 - m, -len / 2 - m, x1 + m, len / 2 + m, (g) => {
    for (const [a, b, color] of list) {
      g.fillStyle = color;
      g.fillRect(a, -len / 2, b - a, len);
    }
  });
}

function mapPieces(data: Record<string, unknown>): void {
  for (const murky of [false, true]) for (let v = 0; v < MAP.pond; v++) cell(`pond:${murky ? 'murky' : 'clear'}:${v}`, 160, -1.1, -1.1, 1.1, 1.1, (g) => paintPond(g, murky, v));
  for (let v = 0; v < MAP.tar; v++) {
    cell(`tar:${v}`, 120, -1.12, -1.12, 1.12, 1.12, (g) => {
      lumpy(g, 24, 0.92, 0.05, 0.04, v, seeded(300 + v));
      g.fillStyle = '#2a2018';
      g.fill();
      g.strokeStyle = '#6b5a3a';
      g.lineWidth = 8 / 150;
      g.stroke();
      g.beginPath();
      g.ellipse(-0.25, -0.3, 0.35, 0.12, -0.4, 0, TAU);
      g.fillStyle = 'rgba(255,255,255,0.08)';
      g.fill();
    });
  }
  for (let v = 0; v < MAP.lava; v++) {
    cell(`lava:${v}`, 110, -1.25, -1.25, 1.25, 1.25, (g) => { // its halo, its crust and its middle at its dimmest
      disc(g, 0, 0, 1.22, radial(g, 0, 0, 0.9, 1.22, [[0, 'rgba(255,110,30,0.55)'], [1, 'rgba(255,110,30,0)']]));
      lumpy(g, 22, 0.95, 0.04, 0.04, v, seeded(1500 + v));
      g.fillStyle = '#2a1a14';
      g.fill();
      disc(g, 0, 0, 0.84, radial(g, 0, 0, 0.1, 0.85, [[0, 'rgb(255,210,80)'], [0.55, '#ff7a1a'], [1, '#b8340e']]));
    });
  }
  cell('lava:crust', 200, -0.14, -0.1, 0.14, 0.1, (g) => {
    g.beginPath();
    g.ellipse(0, 0, 0.12, 0.07, 0, 0, TAU);
    g.fillStyle = 'rgba(60,30,20,0.7)';
    g.fill();
  });
  for (let v = 0; v < MAP.ice; v++) cell(`ice:${v}`, 120, -1.3, -1.3, 1.3, 1.3, (g) => paintIce(g, v));
  for (const look of Object.keys(ROCK_LOOK)) for (let v = 0; v < MAP.rock; v++) cell(`rock:${look}:${v}`, 90, -1.15, -1.15, 1.3, 1.3, (g) => paintCrag(g, look, v));
  for (let v = 0; v < MAP.reef; v++) cell(`reef:${v}`, 90, -1.15, -1.15, 1.3, 1.3, (g) => paintCrag(g, null, v));
  cell('shadow:tree', 60, -1.15, -1.15, 1.15, 1.15, (g) => disc(g, 0, 0, 1.1, 'rgba(20,50,20,0.2)'));
  cell('island', 180, -1.4, -1.4, 1.4, 1.4, (g) => { // foam, two bands of sand and grass; sizes in units of an island of 300
    for (const [grow, fill] of [[110, 'rgba(255,255,255,0.35)'], [70, '#e8d6a2'], [40, '#d8c287']] as const) disc(g, 0, 0, 1 + grow / 300, fill);
    const p = g.createPattern(tileCanvas.grass!, 'repeat')!;
    p.setTransform(new DOMMatrix().scale(1 / 300));
    disc(g, 0, 0, 1, p);
  });
  // the lake, its radius a unit: its shore of two sands, under the river, and its water, over it
  cell('lake:shore', 182, -1.07, -1.07, 1.07, 1.07, (g) => {
    disc(g, 0, 0, 1 + 28 / 520, '#e2cf98');
    disc(g, 0, 0, 1 + 12 / 520, '#cfb97c');
  });
  cell('lake:water', 260, -1.02, -1.02, 1.02, 1.02, (g) => disc(g, 0, 0, 1, radial(g, 0, 0, 0.2, 1, [[0, '#1d6a9e'], [1, '#3f9ccb']])));
  ring('ripple:lake', 190, 1, 3 / 312, 'rgb(220,245,255)'); // ripples on it and on ponds, in their radii, widths at their middle
  ring('ripple:pond', 100, 1, 3 / 70, '#ffffff');
  const h = MAP.riverHalf; // the river across, its middle at 0: two sands, its water and its light middle
  bands('river', 0.6, 8, [[-h - 28, h + 28, '#e2cf98'], [-h - 11, h + 11, '#cfb97c'], [-h, h, '#3f9ccb'], [-h * 0.55, h * 0.55, '#56b0dc']]);
  bands('beach', 1, 8, [[-130, -40, '#e8d6a2'], [-40, 0, '#d8c287'], [0, 4, 'rgba(255,255,255,0.75)']]); // west of the waterline
  dashes('current', 1, MAP.current, 50, 160, 4, 'rgba(235,250,255,0.45)');
  for (const [theme, rgb] of Object.entries(RIFT_GLOW)) dashes(`rim:${theme}`, 2, MAP.rimDash, 40, 64, 6, `rgb(${rgb})`);
  glow('rift:glow', 85, 0.2, 1, 'rgba(255,120,30,0.14)', 'rgba(255,60,20,0.05)'); // the inferno's, its radius a unit
  glow('rift:pulse', 85, 0.2, 1, 'rgba(255,120,30,0.16)', 'rgba(255,120,30,0)');
  const stone = (name: string, fill: string, stroke: string | null, rx: number, ry: number): void =>
    cell(name, 2, -rx - 3, -ry - 3, rx + 3, ry + 3, (g) => {
      g.beginPath();
      g.ellipse(0, 0, rx, ry, 0, 0, TAU);
      g.fillStyle = fill;
      g.fill();
      if (!stroke) return;
      g.strokeStyle = stroke;
      g.lineWidth = 3;
      g.stroke();
    });
  stone('stone:shadow', 'rgba(20,14,28,0.3)', null, 16, 11);
  ['#5a4e6e', '#6a5c80', '#c8dce8', '#e4f0f6'].forEach((fill, i) => stone(`stone:${i}`, fill, '#2a2236', 15, 10));
  // the world's dashed border, 18 wide, a dash of 26 every 44 from the corner at -9
  for (const across of [false, true]) {
    const cv = document.createElement('canvas');
    cv.width = across ? 18 : 44;
    cv.height = across ? 44 : 18;
    const g = cv.getContext('2d')!;
    g.fillStyle = '#3f6b37';
    for (let u = 0; u < 44; u++) if ((u + 9) % 44 < 26) g.fillRect(across ? 0 : u, across ? u : 0, across ? 18 : 1, across ? 1 : 18);
    tiles[across ? 'border-v' : 'border-h'] = cv.toDataURL('image/png');
  }
  data.map = MAP;
}

// ---- the Rift's runes, effects' particles, dents, a bog's mist, fireflies, the crown

const RIFT_GLOW: Record<string, string> = { calm: '240,200,90', inferno: '255,110,30', blizzard: '255,255,255', flood: '170,230,255', bog: '190,210,90', storm: '255,236,110' };
const DOT_K = 16; // px a radius
const SHARD_TURNS = 8; // a shard is the same turned by half a turn

function particles(data: Record<string, unknown>): void {
  for (const [theme, rgb] of Object.entries(RIFT_GLOW)) {
    cell(`rune:${theme}`, 4, -4, -4, 4, 4, (g) => {
      g.beginPath();
      g.arc(0, 0, 3, 0, TAU);
      g.fillStyle = `rgb(${rgb})`;
      g.fill();
    });
  }
  // a dot in every colour a particle comes in: each skill style's two, each creature's body, and the few the view adds;
  // the other shapes in the skill styles' colours (and white, a style the effects do not know)
  const styled = new Set<string>(['#fff', ...Object.values(STYLE_COLOR).flat()]);
  for (const color of new Set([...styled, '#ff5a3a', '#fff3a8', 'rgb(230,240,255)', ...Object.values(BODY_COLOR)])) {
    cell(`dot:${color}`, DOT_K, -1.1, -1.1, 1.1, 1.1, (g) => {
      g.beginPath();
      g.arc(0, 0, 1, 0, TAU);
      g.fillStyle = color;
      g.fill();
    });
  }
  for (const color of styled) {
    cell(`glow:${color}`, DOT_K, -3.2, -3.2, 3.2, 3.2, (g) => { // a dot in its own glow, as a blur 1.4 times its radius
      g.shadowColor = color;
      g.shadowBlur = 1.4 * DOT_K;
      g.beginPath();
      g.arc(0, 0, 1, 0, TAU);
      g.fillStyle = color;
      g.fill();
    });
    for (let j = 0; j < SHARD_TURNS; j++) {
      cell(`shard:${color}:${j}`, DOT_K, -1.1, -1.1, 1.1, 1.1, (g) => {
        g.rotate((j / SHARD_TURNS) * Math.PI);
        g.beginPath();
        g.moveTo(-1, 0);
        g.lineTo(0, -0.5);
        g.lineTo(1, 0);
        g.lineTo(0, 0.5);
        g.closePath();
        g.fillStyle = color;
        g.fill();
      });
    }
    cell(`streak:${color}`, DOT_K * 3, -0.2, -0.2, 1.2, 0.2, (g) => { // its tail at 0, 0 and its head at 1, 0, a third as wide
      g.lineCap = 'round';
      g.lineWidth = 1 / 3;
      g.strokeStyle = color;
      g.beginPath();
      g.moveTo(0, 0);
      g.lineTo(1, 0);
      g.stroke();
    });
    cell(`bubble:${color}`, DOT_K, -1.3, -1.3, 1.3, 1.3, (g) => { // as a bubble of radius 5 with its 1.5 px rim
      g.lineWidth = 0.3;
      g.strokeStyle = color;
      g.beginPath();
      g.arc(0, 0, 1, 0, TAU);
      g.stroke();
    });
    cell(`spark:${color}`, DOT_K, -1.5, -1.5, 1.5, 1.5, (g) => { // as a spark of radius 3 with its 2 px strokes
      g.lineWidth = 2 / 3;
      g.strokeStyle = color;
      g.beginPath();
      g.moveTo(-1, 0);
      g.lineTo(1, 0);
      g.moveTo(0, -1);
      g.lineTo(0, 1);
      g.stroke();
    });
  }
  for (const rgb of ['255,110,30', '220,245,255', '58,42,24']) { // a stomp's dent in the ground
    cell(`dent:${rgb}`, 32, -1.05, -1.05, 1.05, 1.05, (g) => {
      const gr = g.createRadialGradient(0, 0, 0, 0, 0, 1);
      gr.addColorStop(0, `rgba(${rgb},0.45)`);
      gr.addColorStop(0.7, `rgba(${rgb},0.25)`);
      gr.addColorStop(1, `rgba(${rgb},0)`);
      g.beginPath();
      g.arc(0, 0, 1, 0, TAU);
      g.fillStyle = gr;
      g.fill();
    });
  }
  cell('weather:mist', 0.5, -325, -95, 325, 95, (g) => {
    g.beginPath();
    g.ellipse(0, 0, 320, 90, 0, 0, TAU);
    g.fillStyle = 'rgba(210,220,170,0.08)';
    g.fill();
  });
  cell('weather:firefly', DOT_K, -3.2, -3.2, 3.2, 3.2, (g) => { // a soft dot in a fainter one, at its brightest
    g.beginPath();
    g.arc(0, 0, 3, 0, TAU);
    g.fillStyle = 'rgba(220,255,120,0.18)';
    g.fill();
    g.beginPath();
    g.arc(0, 0, 1, 0, TAU);
    g.fillStyle = 'rgba(230,255,150,0.9)';
    g.fill();
  });
  statusCells(styled);
  for (const color of ['#ffd23a', '#e070ff']) { // the HUD's arrow home, in px, pointing along x
    cell(`arrow:${color}`, 4, -11, -14, 17, 14, (g) => {
      g.beginPath();
      g.moveTo(14, 0);
      g.lineTo(-8, -11);
      g.lineTo(-3, 0);
      g.lineTo(-8, 11);
      g.closePath();
      g.fillStyle = color;
      g.fill();
      g.lineWidth = 2.5;
      g.lineJoin = 'round'; // its tips' mitres stay in its box
      g.strokeStyle = 'rgba(28,44,26,0.85)';
      g.stroke();
    });
  }
  cell('crown', 4, -18, -24, 18, 4, (g) => { // a gold crown 22 px wide, its foot's middle at 0, 0
    const s = 11;
    g.beginPath();
    g.moveTo(-s, 0);
    g.lineTo(-s, -s * 0.95);
    g.lineTo(-s * 0.5, -s * 0.45);
    g.lineTo(0, -s * 1.15);
    g.lineTo(s * 0.5, -s * 0.45);
    g.lineTo(s, -s * 0.95);
    g.lineTo(s, 0);
    g.closePath();
    g.fillStyle = '#ffd23a';
    g.fill();
    g.lineWidth = 2;
    g.strokeStyle = '#8a5a10';
    g.stroke();
    g.fillStyle = '#e0303a';
    g.beginPath();
    g.arc(0, -s * 0.35, s * 0.18, 0, TAU);
    g.fill();
  });
  data.particles = { shardTurns: SHARD_TURNS };
}

// ---- weather: tiles of screen-space flakes, streaks and drops, two layers each, that the view scrolls

/** How many of each weather the screen had, on a 1600 x 900 screen. */
const WEATHER_COUNT: Record<string, number> = { tundra: 110, blizzard: 170, storm: 130, flood: 90 };
const LAYERS = [{ size: 384, r0: 2, r1: 3.5 }, { size: 256, r0: 1, r1: 2 }] as const;

function weather(): void {
  for (const [kind, n] of Object.entries(WEATHER_COUNT)) {
    for (const [li, layer] of LAYERS.entries()) {
      const T = layer.size;
      const cv = document.createElement('canvas');
      cv.width = cv.height = T;
      const g = cv.getContext('2d')!;
      const rnd = seeded(31 + li * 7 + kind.length * 101);
      const count = Math.round((n / LAYERS.length) * ((T * T) / (1600 * 900)) * 1.6);
      g.lineCap = 'round';
      for (let i = 0; i < count; i++) {
        const x = rnd() * T;
        const y = rnd() * T;
        const r = layer.r0 + rnd() * (layer.r1 - layer.r0);
        for (const ox of [-T, 0, T]) {
          for (const oy of [-T, 0, T]) { // drawn again a tile over, so the tile repeats without a seam
            const px = x + ox;
            const py = y + oy;
            g.beginPath();
            if (kind === 'tundra') {
              g.arc(px, py, r, 0, TAU);
              g.fillStyle = 'rgba(255,255,255,0.85)';
              g.fill();
              continue;
            }
            if (kind === 'blizzard') { // driven snow: streaks
              g.moveTo(px, py);
              g.lineTo(px - 9 - r * 3, py - 7 - r * 2);
              g.strokeStyle = 'rgba(255,255,255,0.85)';
              g.lineWidth = 2;
            } else { // rain
              g.moveTo(px, py);
              g.lineTo(px + 7, py - 26);
              g.strokeStyle = kind === 'storm' ? 'rgba(200,215,235,0.55)' : 'rgba(220,240,255,0.45)';
              g.lineWidth = 1.5;
            }
            g.stroke();
          }
        }
      }
      tiles[`weather-${kind}-${li}`] = cv.toDataURL('image/png');
    }
  }
}

declare global {
  interface Window { __bake: () => Record<string, string> }
}

/** The bake: each file's contents, a PNG as a data URL and the manifest as JSON text. */
window.__bake = () => {
  const data: Record<string, unknown> = {};
  groundTiles();
  food(data);
  sources(data);
  mapPieces(data);
  weather();
  page = 1;
  bushes(data);
  kelp(data);
  particles(data);
  const sheets = ['world', 'over'].map((name, i) => ({ name: `${name}.png`, ...pack(2048, i) }));
  const cells = Object.assign({}, ...sheets.map((s) => s.cells)) as Record<string, number[]>;
  const files: Record<string, string> = Object.fromEntries([...sheets.map((s) => [s.name, s.png]), ...Object.entries(tiles).map(([k, v]) => [`${k}.png`, v])]);
  const rows = Object.entries(cells).map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`); // a cell a line
  files['world.json'] = `{"sheets": ${JSON.stringify(sheets.map((s) => s.name))}, "tiles": ${JSON.stringify(Object.keys(tiles))},\n"data": ${JSON.stringify(data)},\n"cells": {\n${rows.join(',\n')}\n}}\n`;
  return files;
};
