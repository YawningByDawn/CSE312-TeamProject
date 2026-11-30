// Creatures' outlines, a frame's at once. Each outlined creature is drawn once into its own cell of the frame's body
// sheet; then one pass grows every silhouette a few screen pixels into the halo sheet and fills each cell with its ring's
// colour; each creature is then placed as two pictures, its halo under its body. So the outline follows the tail, the
// feet and the serpent's coils as drawn, nothing is drawn twice (a second draw would step the rig's feet again), and
// each sheet is read back once a frame however many creatures are outlined.

type Ctx = CanvasRenderingContext2D;

const WIDTH = 3.5; // the outline, in CSS px
const REACH = 3.8; // how far a creature's drawing reaches from its centre, in its radii: the rig's tail is the longest
const SHEET_W = 2048; // a row of cells, device px, unless one cell is wider
const STEP = 256; // the sheets grow in steps of this
const TAU = Math.PI * 2;

const make = (w: number, h: number): { cv: HTMLCanvasElement; g: Ctx } => {
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  return { cv, g: cv.getContext('2d')! };
};
let body = make(SHEET_W, STEP);
const halo = make(SHEET_W, STEP);

interface Cell {
  x: number; // in the sheets
  y: number;
  side: number;
  ox: number; // where it goes on the screen, device px
  oy: number;
  ring: string;
}
const cells: Cell[] = [];
let n = 0; // cells this frame
let rowX = 0;
let rowY = 0;
let rowH = 0;
let usedW = 0;
let grow = 0; // the outline's width this frame, device px

/** Grows the sheets to hold w x h, keeping the cells the body sheet has drawn this frame. */
function fit(w: number, h: number): void {
  const cw = Math.max(body.cv.width, Math.ceil(w / STEP) * STEP);
  const ch = Math.max(body.cv.height, Math.ceil(h / STEP) * STEP);
  if (cw === body.cv.width && ch === body.cv.height) return;
  const old = body.cv;
  body = make(cw, ch);
  body.g.drawImage(old, 0, 0);
  halo.cv.width = cw;
  halo.cv.height = ch;
}

/** Starts a frame's outlines: no cells. */
export function startOutlines(): void {
  n = rowX = rowY = rowH = usedW = 0;
}

/**
 * A cell for a creature of radius r at x, y (world, under `c`'s transform), outlined in `ring`: its index, and the
 * context to draw the creature into, clipped to the cell, which the caller restores once it is drawn.
 */
export function outlineCell(c: Ctx, x: number, y: number, r: number, scale: number, ring: string): [number, Ctx] {
  const m = c.getTransform();
  grow = WIDTH * (m.a / scale);
  const pad = Math.ceil(grow) + 1;
  const half = Math.ceil(REACH * r * m.a) + pad;
  const side = half * 2;
  if (rowX > 0 && rowX + side > SHEET_W) {
    rowX = 0;
    rowY += rowH;
    rowH = 0;
  }
  fit(rowX + side, rowY + side);
  const cell = (cells[n] ??= { x: 0, y: 0, side: 0, ox: 0, oy: 0, ring });
  cell.x = rowX;
  cell.y = rowY;
  cell.side = side;
  cell.ox = Math.round(m.a * x + m.e) - half;
  cell.oy = Math.round(m.d * y + m.f) - half;
  cell.ring = ring;
  rowX += side;
  rowH = Math.max(rowH, side);
  usedW = Math.max(usedW, rowX);
  const g = body.g;
  g.save();
  g.setTransform(1, 0, 0, 1, 0, 0);
  if (n === 0) g.clearRect(0, 0, body.cv.width, body.cv.height);
  g.beginPath();
  g.rect(cell.x + pad, cell.y + pad, side - pad * 2, side - pad * 2); // inside its pad, so its grown silhouette stays in the cell
  g.clip();
  g.setTransform(m.a, 0, 0, m.d, m.e - cell.ox + cell.x, m.f - cell.oy + cell.y);
  return [n++, g];
}

/** Grows every cell's silhouette into the halo sheet, in its ring's colour: once a frame, after the cells are drawn. */
export function bakeOutlines(): void {
  if (n === 0) return;
  const h = halo.g;
  const usedH = rowY + rowH;
  h.globalCompositeOperation = 'source-over';
  h.clearRect(0, 0, halo.cv.width, halo.cv.height);
  for (let i = 0; i < 8; i++) h.drawImage(body.cv, 0, 0, usedW, usedH, Math.cos((i * TAU) / 8) * grow, Math.sin((i * TAU) / 8) * grow, usedW, usedH);
  h.globalCompositeOperation = 'source-atop'; // the ring's colour at the silhouette's alpha, touching nothing outside the cell
  for (let i = 0; i < n; i++) {
    const cell = cells[i]!;
    h.fillStyle = cell.ring;
    h.fillRect(cell.x, cell.y, cell.side, cell.side);
  }
}

/** Places cell i on the screen under `c`'s current alpha, its outline under it; `stone` is a filter for the body only. */
export function placeOutlined(c: Ctx, i: number, stone?: string): void {
  const { x, y, side, ox, oy } = cells[i]!;
  const m = c.getTransform();
  const alpha = c.globalAlpha;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.globalAlpha = alpha * 0.95;
  c.drawImage(halo.cv, x, y, side, side, ox, oy, side, side);
  c.globalAlpha = alpha;
  if (stone) c.filter = stone;
  c.drawImage(body.cv, x, y, side, side, ox, oy, side, side);
  if (stone) c.filter = 'none';
  c.setTransform(m);
}
