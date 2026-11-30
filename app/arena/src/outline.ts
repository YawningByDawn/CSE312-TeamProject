// Creatures drawn as pictures, a frame's at once: the outlined ones and the ones turned to stone. Every cell is planned
// first, so the sheets are fitted to the frame's cells once; then each creature is drawn once into its own cell of the
// body sheet; then one pass turns the stone cells grey and grows every silhouette a few screen pixels into the halo
// sheet, filling each outlined cell with its ring's colour; each creature is then placed as its halo (if outlined) under
// its body. So the outline follows the tail, the feet and the serpent's coils as drawn, nothing is drawn twice (a second
// draw would step the rig's feet again), no canvas filter runs, and each sheet is read back once a frame (three times
// when something is stone) however many creatures there are.

type Ctx = CanvasRenderingContext2D;

const WIDTH = 3.5; // the outline, in CSS px
const REACH = 3.8; // how far a creature's drawing reaches from its centre, in its radii: the rig's tail is the longest
const SHEET_W = 2048; // a row of cells, device px, unless one cell is wider
const STEP = 256; // the sheets grow in steps of this
const STONE_DARK = 'rgba(0,0,0,0.15)'; // stone is grey at the body's own luminosity, a little darker
const TAU = Math.PI * 2;

const make = (): { cv: HTMLCanvasElement; g: Ctx } => {
  const cv = document.createElement('canvas');
  cv.width = SHEET_W;
  cv.height = STEP;
  return { cv, g: cv.getContext('2d')! };
};
// two sets of sheets, a frame each in turn: a frame never writes the sheets the last frame's screen still reads, which
// would copy them whole
let body = make();
let halo = make();
let bodyLast = make();
let haloLast = make();

interface Cell {
  x: number; // in the sheets
  y: number;
  side: number;
  ox: number; // where it goes on the screen, device px
  oy: number;
  ring: string | null; // its outline's colour, or none
  stone: boolean;
}
let cells: Cell[] = [];
let cellsLast: Cell[] = [];
const order: number[] = []; // this frame's cells, biggest first, as the sheets pack them
let n = 0; // cells this frame
let nLast = 0;
let stones = 0; // of them stone
let rings = 0; // of them outlined
let packed = false; // this frame's cells placed on the sheets
let grow = 0; // the outline's width this frame, device px
let pad = 0; // round each cell's drawing, device px: room for its outline to grow
let world: DOMMatrix | null = null; // the world's transform this frame

const bigger = (p: number, q: number): number => cells[q]!.side - cells[p]!.side;

/** Starts a frame's cells on the other set of sheets: none, the cells the frame before last drew there cleared cell by
 * cell (all either sheet drew stays in its cells). */
export function startCells(): void {
  const sb = body;
  const sh = halo;
  const sc = cells;
  const sn = n;
  body = bodyLast;
  halo = haloLast;
  cells = cellsLast;
  n = nLast;
  bodyLast = sb;
  haloLast = sh;
  cellsLast = sc;
  nLast = sn;
  const b = body.g;
  const h = halo.g;
  b.setTransform(1, 0, 0, 1, 0, 0);
  h.setTransform(1, 0, 0, 1, 0, 0);
  for (let i = 0; i < n; i++) {
    const { x, y, side } = cells[i]!;
    b.clearRect(x, y, side, side);
    h.clearRect(x, y, side, side);
  }
  n = stones = rings = 0;
  packed = false;
}

/** Plans a cell for a creature of radius r at x, y (world, under `c`'s transform), outlined in `ring` or not, stone or not: its index. */
export function cell(c: Ctx, x: number, y: number, r: number, scale: number, ring: string | null, stone: boolean): number {
  const m = (world = c.getTransform());
  grow = WIDTH * (m.a / scale);
  pad = Math.ceil(grow) + 1;
  const half = Math.ceil(REACH * r * m.a) + pad;
  const at = (cells[n] ??= { x: 0, y: 0, side: 0, ox: 0, oy: 0, ring, stone });
  at.side = half * 2;
  at.ox = Math.round(m.a * x + m.e) - half;
  at.oy = Math.round(m.d * y + m.f) - half;
  at.ring = ring;
  at.stone = stone;
  if (stone) stones++;
  if (ring) rings++;
  return n++;
}

/** Packs the frame's cells in rows, biggest first so a row's cells are near its height, and grows the sheets (in steps,
 * never shrinking, a resize clearing them) to hold them. */
function pack(): void {
  order.length = 0;
  for (let i = 0; i < n; i++) order.push(i);
  order.sort(bigger);
  let rowX = 0;
  let rowY = 0;
  let rowH = 0;
  let usedW = 0;
  for (const i of order) {
    const at = cells[i]!;
    if (rowX > 0 && rowX + at.side > SHEET_W) {
      rowX = 0;
      rowY += rowH;
      rowH = 0;
    }
    at.x = rowX;
    at.y = rowY;
    rowX += at.side;
    rowH = Math.max(rowH, at.side);
    usedW = Math.max(usedW, rowX);
  }
  const w = Math.max(body.cv.width, Math.ceil(usedW / STEP) * STEP);
  const h = Math.max(body.cv.height, Math.ceil((rowY + rowH) / STEP) * STEP);
  if (w === body.cv.width && h === body.cv.height) return;
  body.cv.width = halo.cv.width = w;
  body.cv.height = halo.cv.height = h;
}

/**
 * The context to draw cell i's creature into, clipped to the cell, which the caller restores once it is drawn; the
 * frame's first call packs every planned cell.
 */
export function cellContext(i: number): Ctx {
  if (!packed) {
    packed = true;
    pack();
  }
  const g = body.g;
  const at = cells[i]!;
  const m = world!;
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.beginPath();
  g.rect(at.x + pad, at.y + pad, at.side - pad * 2, at.side - pad * 2); // inside its pad, so its grown silhouette stays in the cell
  g.clip();
  g.setTransform(m.a, 0, 0, m.d, m.e - at.ox + at.x, m.f - at.oy + at.y);
  return g;
}

/**
 * Turns the stone cells grey at their own luminosity, a little darker, keeping each silhouette: the halo sheet holds the
 * cells' inverse silhouettes while the body sheet's are painted over. Only bounded compositing, so no other cell is touched.
 */
function petrify(): void {
  const b = body.g;
  const h = halo.g;
  for (let i = 0; i < n; i++) {
    const { x, y, side, stone } = cells[i]!;
    if (!stone) continue;
    h.globalCompositeOperation = 'source-over';
    h.fillStyle = '#000';
    h.fillRect(x, y, side, side);
    h.globalCompositeOperation = 'destination-out';
    h.drawImage(body.cv, x, y, side, side, x, y, side, side);
  }
  for (let i = 0; i < n; i++) {
    const { x, y, side, stone } = cells[i]!;
    if (!stone) continue;
    b.globalCompositeOperation = 'saturation';
    b.fillStyle = '#808080';
    b.fillRect(x, y, side, side);
    b.globalCompositeOperation = 'source-over';
    b.fillStyle = STONE_DARK;
    b.fillRect(x, y, side, side);
    b.globalCompositeOperation = 'destination-out';
    b.drawImage(halo.cv, x, y, side, side, x, y, side, side);
    h.clearRect(x, y, side, side);
  }
  b.globalCompositeOperation = 'source-over';
  h.globalCompositeOperation = 'source-over';
}

/** Turns the stone cells grey and grows every outlined cell's silhouette into the halo sheet in its ring's colour: once a frame, after the cells are drawn. */
export function bakeCells(): void {
  if (n === 0) return;
  const h = halo.g;
  h.globalCompositeOperation = 'source-over';
  if (stones) petrify();
  if (rings === 0) return;
  // each outlined cell alone, so no pixel between cells or past a short row is grown
  for (let i = 0; i < n; i++) {
    const { x, y, side, ring } = cells[i]!;
    if (!ring) continue;
    for (let k = 0; k < 8; k++) h.drawImage(body.cv, x, y, side, side, x + Math.cos((k * TAU) / 8) * grow, y + Math.sin((k * TAU) / 8) * grow, side, side);
  }
  h.globalCompositeOperation = 'source-atop'; // the ring's colour at the silhouette's alpha, touching nothing outside the cell
  for (let i = 0; i < n; i++) {
    const { x, y, side, ring } = cells[i]!;
    if (!ring) continue;
    h.fillStyle = ring;
    h.fillRect(x, y, side, side);
  }
}

/** Places cell i on the screen under `c`'s current alpha, its outline (if it has one) under it. */
export function placeCell(c: Ctx, i: number): void {
  const { x, y, side, ox, oy, ring } = cells[i]!;
  const m = c.getTransform();
  const alpha = c.globalAlpha;
  c.setTransform(1, 0, 0, 1, 0, 0);
  if (ring) {
    c.globalAlpha = alpha * 0.95;
    c.drawImage(halo.cv, x, y, side, side, ox, oy, side, side);
    c.globalAlpha = alpha;
  }
  c.drawImage(body.cv, x, y, side, side, ox, oy, side, side);
  c.setTransform(m);
}
