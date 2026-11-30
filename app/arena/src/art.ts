import manifest from '../art/world.json';

// The baked art (art/, painted offline by scripts/bake): the sheets of cells and the repeating tiles, fetched and decoded
// off the main thread before the game's first frame. A module that imports this one can name its cells at once.

/** A cell of a sheet: the sheet, its rect in the sheet's px, and where it lies about its origin in the units it was
 * painted in. */
export interface Cell {
  readonly img: HTMLImageElement;
  readonly sx: number;
  readonly sy: number;
  readonly sw: number;
  readonly sh: number;
  readonly x: number; // its left, from its origin
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** A baked sheet by its url, decoded: Chrome's image cache uploads it once with its mipmaps, where a canvas drawn shrunk
 * gets a fresh mipmapped copy a frame. */
export async function image(url: string): Promise<HTMLImageElement> {
  const i = new Image();
  i.src = url;
  await i.decode();
  return i;
}

/** A tile by its url, in a GPU canvas, the one copy anywhere: its pixels are written in (putImageData) rather than drawn
 * from a decoded bitmap, which would leave the bitmap's own upload in the GPU's cache and its pixels in the page's. A
 * pattern of anything but a GPU canvas takes the view off the GPU. */
async function bitmap(url: string): Promise<HTMLCanvasElement> {
  const b = await createImageBitmap(await (await fetch(url)).blob());
  const { width: w, height: h } = b;
  const cpu = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true })!;
  cpu.drawImage(b, 0, 0);
  b.close();
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  cv.getContext('2d')!.putImageData(cpu.getImageData(0, 0, w, h), 0, 0);
  return cv;
}

const urls = import.meta.glob<string>('../art/*.png', { eager: true, query: '?url', import: 'default' });
const urlOf = (name: string): string => {
  const url = urls[`../art/${name}`];
  if (!url) throw new Error(`art/${name} is not in the bundle`);
  return url;
};

const [sheets, tileList] = await Promise.all([
  Promise.all(manifest.sheets.map((s) => image(urlOf(s)))),
  Promise.all(manifest.tiles.map((t) => bitmap(urlOf(`${t}.png`)))),
]);
/** The repeating tiles by name (`tile-grass`, `weather-tundra-0`, ...). */
export const tiles = new Map(manifest.tiles.map((t, i) => [t, tileList[i]!]));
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
/** Fills with the tile `name` repeating (its pattern made once: a pattern is the same on every context) as `fill` draws.
 * Smoothing is low for it: a canvas pattern sampled with mipmaps gets a fresh mipmapped copy a frame, and a tile is
 * shrunk at most twice (the widest view on the shortest screen), where plain smoothing looks the same. */
export function fillTile(c: CanvasRenderingContext2D, name: string, fill: () => void): void {
  let p = patterns.get(name);
  if (!p) patterns.set(name, (p = c.createPattern(tile(name), 'repeat')!));
  const q = c.imageSmoothingQuality;
  c.imageSmoothingQuality = 'low';
  c.fillStyle = p;
  fill();
  c.imageSmoothingQuality = q;
}

/** The tile called `name`. */
export function tile(name: string): HTMLCanvasElement {
  const t = tiles.get(name);
  if (!t) throw new Error(`no baked tile ${name}`);
  return t;
}
