// What every bake shares: a cell's picture, trimmed to what it painted, and the packer that lays pictures on a sheet.

export type Ctx = CanvasRenderingContext2D;

/** A cell's picture before it is packed: its canvas, the rect of it in use, px a unit and its origin in the canvas. */
export interface Pic {
  cv: HTMLCanvasElement;
  x: number;
  y: number;
  w: number;
  h: number;
  k: number;
  ox: number;
  oy: number;
}

export const canvas = (w: number, h: number): HTMLCanvasElement => {
  const cv = document.createElement('canvas');
  cv.width = Math.max(1, Math.ceil(w));
  cv.height = Math.max(1, Math.ceil(h));
  return cv;
};
export const ctx = (cv: HTMLCanvasElement): Ctx => cv.getContext('2d', { willReadFrequently: true })!;

/** The rect of cv's pixels that are not clear, or null. */
export function bounds(cv: HTMLCanvasElement): { x: number; y: number; w: number; h: number } | null {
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

const PAD = 2; // px of air round each cell on a sheet: no neighbour bleeds into a cell drawn small

/** A picture's content key: its size and a hash of its pixels. */
function key(p: Pic): string {
  const d = new Uint32Array(ctx(p.cv).getImageData(p.x, p.y, p.w, p.h).data.buffer);
  let h = 2166136261;
  for (let i = 0; i < d.length; i++) h = Math.imul(h ^ d[i]!, 16777619);
  return `${p.w}x${p.h}:${h >>> 0}`;
}

/** Packs the pictures onto one sheet `width` px wide, each distinct picture once (cells with the same pixels share it),
 * tallest first, each where it sits highest on the skyline of those placed before it. A cell is [x, y, w, h, k, ox, oy]:
 * its rect on the sheet, px a unit, and its origin in px from its corner. */
export function pack(pics: Map<string, Pic>, width: number): { cv: HTMLCanvasElement; cells: Record<string, number[]> } {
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
    if (w > width) throw new Error(`a cell ${p.w} px wide does not fit a sheet ${width} px wide`);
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
  const cells: Record<string, number[]> = {};
  const r = (v: number): number => Math.round(v * 100) / 100;
  for (const [name, p] of pics) {
    const [cx, cy] = at.get(of.get(name)!)!;
    cells[name] = [cx, cy, p.w, p.h, r(p.k), r(p.ox - p.x), r(p.oy - p.y)];
  }
  return { cv, cells };
}

/** Strokes the current path in `style`, `width` wide when given. */
export function ink(c: Ctx, style: string | CanvasGradient, width?: number): void {
  c.strokeStyle = style;
  if (width !== undefined) c.lineWidth = width;
  c.stroke();
}

/** A new path from x, y through quadratic curves, four numbers each (control x, y, end x, y). */
export function curve(c: Ctx, x: number, y: number, ...quads: number[]): void {
  c.beginPath();
  c.moveTo(x, y);
  for (let i = 0; i < quads.length; i += 4) c.quadraticCurveTo(quads[i]!, quads[i + 1]!, quads[i + 2]!, quads[i + 3]!);
}

/** Fills the current path with `style`. */
export function fillWith(c: Ctx, style: string | CanvasGradient | CanvasPattern): void {
  c.fillStyle = style;
  c.fill();
}
