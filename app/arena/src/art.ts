import manifest from '../art/world.json';

// The baked art (art/, painted offline by scripts/bake): the sheets of cells and the repeating tiles, fetched and decoded
// off the main thread before the game's first frame. A module that imports this one can name its cells at once.

/** A cell of a sheet: the sheet, its rect in the sheet's px, and where it lies about its origin in the units it was
 * painted in. */
export interface Cell {
  readonly img: HTMLCanvasElement;
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
  readonly x: number; // its left, from its origin
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** A baked picture by its url, decoded off the main thread and put on the GPU at load, in a canvas of its own: every
 * atlas, sheet and tile loads through this. An ImageBitmap is uploaded on the main thread by the first frame that draws
 * it (10 ms for a sheet), and a pattern of one makes Chrome read the canvas it fills back on every paint. */
export async function bitmap(url: string): Promise<HTMLCanvasElement> {
  const b = await createImageBitmap(await (await fetch(url)).blob());
  const cv = document.createElement('canvas');
  cv.width = b.width;
  cv.height = b.height;
  const g = cv.getContext('2d')!;
  g.drawImage(b, 0, 0);
  g.getImageData(0, 0, 1, 1); // a pixel read back plays the copy to the GPU now, not in the frame that first draws it
  b.close();
  return cv;
}

const urls = import.meta.glob<string>('../art/*.png', { eager: true, query: '?url', import: 'default' });
const decode = (name: string): Promise<HTMLCanvasElement> => {
  const url = urls[`../art/${name}`];
  if (!url) throw new Error(`art/${name} is not in the bundle`);
  return bitmap(url);
};

const images = await Promise.all([...manifest.sheets, ...manifest.tiles.map((t) => `${t}.png`)].map(decode));
const sheets = images.slice(0, manifest.sheets.length);
/** The repeating tiles by name (`tile-grass`, `weather-tundra-0`, ...). */
export const tiles = new Map(manifest.tiles.map((t, i) => [t, images[manifest.sheets.length + i]!]));
/** What the bake says of its cells (sizes they were painted at, frame counts). */
export const bakeData = manifest.data;

const cells = new Map<string, Cell>();
for (const [name, [sx, sy, sw, sh, k, ox, oy, s]] of Object.entries(manifest.cells as Record<string, number[]>)) {
  cells.set(name, { img: sheets[s!]!, sx: sx!, sy: sy!, sw: sw!, sh: sh!, x: -ox! / k!, y: -oy! / k!, w: sw! / k!, h: sh! / k! });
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
export function put(c: CanvasRenderingContext2D, k: Cell, x = 0, y = 0, s = 1): void {
  c.drawImage(k.img, k.sx, k.sy, k.sw, k.sh, x + k.x * s, y + k.y * s, k.w * s, k.h * s);
}

const patterns = new Map<string, CanvasPattern>();
/** A tile as a pattern repeating, made once: a pattern is the same on every context. */
export function pattern(c: CanvasRenderingContext2D, name: string): CanvasPattern {
  let p = patterns.get(name);
  if (!p) patterns.set(name, (p = c.createPattern(tile(name), 'repeat')!));
  return p;
}

/** The tile called `name`. */
export function tile(name: string): HTMLCanvasElement {
  const t = tiles.get(name);
  if (!t) throw new Error(`no baked tile ${name}`);
  return t;
}
