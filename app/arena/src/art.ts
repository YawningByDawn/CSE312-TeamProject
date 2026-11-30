import manifest from '../art/world.json';

// The baked art (art/, painted offline by scripts/bake): one sheet of cells and the repeating tiles, fetched and decoded
// off the main thread before the game's first frame. A module that imports this one can name its cells at once.

/** A cell of the sheet: its rect in the sheet's px, and where it lies about its origin in the units it was painted in. */
export interface Cell {
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
  readonly x: number; // its left, from its origin
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** A baked picture by its url, fetched and decoded off the main thread: every atlas loads through this. */
export const bitmap = async (url: string): Promise<ImageBitmap> => createImageBitmap(await (await fetch(url)).blob());

const urls = import.meta.glob<string>('../art/*.png', { eager: true, query: '?url', import: 'default' });
const decode = (name: string): Promise<ImageBitmap> => {
  const url = urls[`../art/${name}`];
  if (!url) throw new Error(`art/${name} is not in the bundle`);
  return bitmap(url);
};

const [sheetImage, ...tileImages] = await Promise.all([decode(manifest.file), ...manifest.tiles.map((t) => decode(`${t}.png`))]);
export const sheet: ImageBitmap = sheetImage!;
/** A tile copied into a canvas of its own, which is what a pattern repeats: a pattern of an ImageBitmap drops the canvas it
 * fills out of GPU compositing, and Chrome then reads that whole canvas back on every paint. */
function asCanvas(b: ImageBitmap): HTMLCanvasElement {
  const cv = document.createElement('canvas');
  cv.width = b.width;
  cv.height = b.height;
  cv.getContext('2d')!.drawImage(b, 0, 0);
  b.close();
  return cv;
}
/** The repeating tiles by name (`tile-grass`, `weather-tundra-0`, ...). */
export const tiles = new Map(manifest.tiles.map((t, i) => [t, asCanvas(tileImages[i]!)]));
/** What the bake says of its cells (sizes they were painted at, frame counts). */
export const bakeData = manifest.data;

const cells = new Map<string, Cell>();
for (const [name, [sx, sy, sw, sh, k, ox, oy]] of Object.entries(manifest.cells as Record<string, number[]>)) {
  cells.set(name, { sx: sx!, sy: sy!, sw: sw!, sh: sh!, x: -ox! / k!, y: -oy! / k!, w: sw! / k!, h: sh! / k! });
}

/** The cell called `name`; a name the bake did not paint is a defect. */
export function cell(name: string): Cell {
  const c = cells.get(name);
  if (!c) throw new Error(`no baked cell ${name}`);
  return c;
}

/** The cell called `name`, or null when the bake has none by it. */
export const cellOrNull = (name: string): Cell | null => cells.get(name) ?? null;

/** Places a cell with its origin at x, y, `s` times the size it was painted at: one draw call. */
export function put(c: CanvasRenderingContext2D, k: Cell, x: number, y: number, s = 1): void {
  c.drawImage(sheet, k.sx, k.sy, k.sw, k.sh, x + k.x * s, y + k.y * s, k.w * s, k.h * s);
}

/** A tile, as a pattern repeating on `c`. */
export function pattern(c: CanvasRenderingContext2D, name: string): CanvasPattern {
  const t = tiles.get(name);
  if (!t) throw new Error(`no baked tile ${name}`);
  return c.createPattern(t, 'repeat')!;
}
