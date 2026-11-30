import { KINDS, census, draw, ownEnd, ownStart } from './probe';

// The canvas census, taken where the page makes its calls: every 2D call goes to the function on top of the probe
// stack, counted by kind (KINDS) and by the source that function draws (SOURCES); a call that puts pixels down is also
// a draw call. A state set that leaves the state as it was is counted `redundant`; a fill, stroke, rect or image whose
// box lies wholly off its canvas `offscreen` (a path's box is its points under the transform each was added with). The
// census's own work runs between ownStart and ownEnd, so no function's time or allocation carries it. The view needs no
// hook: whatever it draws reaches the canvas through these. It also keeps every canvas the page makes, for the count
// and backing memory of those alive.

type Ctx = CanvasRenderingContext2D;
type Kind = (typeof KINDS)[number];
const at = (k: Kind): number => KINDS.indexOf(k);
const PATH = at('path'), STATE = at('state'), REDUNDANT = at('redundant'), OFFSCREEN = at('offscreen');

const METHODS: Record<string, Kind> = {
  beginPath: 'path', closePath: 'path', moveTo: 'path', lineTo: 'path', arc: 'path', arcTo: 'path', ellipse: 'path',
  quadraticCurveTo: 'path', bezierCurveTo: 'path', rect: 'path', roundRect: 'path',
  fill: 'fill', fillRect: 'fill', stroke: 'stroke', strokeRect: 'stroke', drawImage: 'image', putImageData: 'image',
  fillText: 'text', strokeText: 'text', clearRect: 'clear', save: 'save', restore: 'save',
  setTransform: 'transform', resetTransform: 'transform', transform: 'transform', translate: 'transform', rotate: 'transform', scale: 'transform',
  clip: 'clip', setLineDash: 'state',
  createLinearGradient: 'make', createRadialGradient: 'make', createConicGradient: 'make', createPattern: 'make',
  measureText: 'read', getImageData: 'read', getTransform: 'read', getLineDash: 'read',
};
const DRAWS = new Set(['fill', 'stroke', 'fillRect', 'strokeRect', 'clearRect', 'drawImage', 'fillText', 'strokeText', 'putImageData']);
const STATES = ['fillStyle', 'strokeStyle', 'lineWidth', 'lineCap', 'lineJoin', 'miterLimit', 'globalAlpha', 'globalCompositeOperation', 'font',
  'textAlign', 'textBaseline', 'direction', 'filter', 'shadowBlur', 'shadowColor', 'shadowOffsetX', 'shadowOffsetY', 'lineDashOffset',
  'imageSmoothingEnabled', 'imageSmoothingQuality'];

const P = CanvasRenderingContext2D.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
const getTransform = CanvasRenderingContext2D.prototype.getTransform;
const getLineDash = CanvasRenderingContext2D.prototype.getLineDash;

/** Each context's path box, device px: x0, y0, x1, y1. */
const paths = new WeakMap<Ctx, Float64Array>();
const box = new Float64Array(4);
const open = (b: Float64Array): void => { b[0] = b[1] = Infinity; b[2] = b[3] = -Infinity; };

/** Grows b by the user-space box x0..x1, y0..y1 under g's transform. */
function grow(b: Float64Array, g: Ctx, x0: number, y0: number, x1: number, y1: number): void {
  const m = getTransform.call(g);
  for (const [x, y] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]] as const) {
    const dx = m.a * x + m.c * y + m.e;
    const dy = m.b * x + m.d * y + m.f;
    if (dx < b[0]!) b[0] = dx;
    if (dy < b[1]!) b[1] = dy;
    if (dx > b[2]!) b[2] = dx;
    if (dy > b[3]!) b[3] = dy;
  }
}

/** The path box of g, made on first use. */
function pathOf(g: Ctx): Float64Array {
  let b = paths.get(g);
  if (!b) {
    paths.set(g, (b = new Float64Array(4)));
    open(b);
  }
  return b;
}

/** A path op's points into g's path box. */
function addPath(g: Ctx, k: string, a: ArrayLike<number>): void {
  const b = pathOf(g);
  if (k === 'beginPath') return open(b);
  if (k === 'arc') return grow(b, g, a[0]! - a[2]!, a[1]! - a[2]!, a[0]! + a[2]!, a[1]! + a[2]!);
  if (k === 'ellipse') {
    const r = Math.max(a[2]!, a[3]!);
    return grow(b, g, a[0]! - r, a[1]! - r, a[0]! + r, a[1]! + r);
  }
  if (k === 'rect' || k === 'roundRect') return grow(b, g, a[0]!, a[1]!, a[0]! + a[2]!, a[1]! + a[3]!);
  const pts = k === 'arcTo' ? 4 : a.length & ~1;
  for (let i = 0; i < pts; i += 2) grow(b, g, a[i]!, a[i + 1]!, a[i]!, a[i + 1]!);
}

/** The device box a draw call covers, in `box`, or false when it cannot be told (text, a Path2D, pixels put down). */
function drawBox(g: Ctx, k: string, a: IArguments): boolean {
  open(box);
  if (k === 'fill' || k === 'stroke') {
    if (a[0] instanceof Path2D) return false;
    box.set(pathOf(g));
    if (k === 'stroke') {
      const m = getTransform.call(g);
      const w = (g.lineWidth / 2) * Math.hypot(m.a, m.b);
      box[0]! -= w; box[1]! -= w; box[2]! += w; box[3]! += w;
    }
    return true;
  }
  if (k === 'fillRect' || k === 'strokeRect' || k === 'clearRect') {
    grow(box, g, a[0], a[1], a[0] + a[2], a[1] + a[3]);
    return true;
  }
  if (k === 'drawImage') {
    const img = a[0] as { width: number; height: number };
    const [x, y, w, h] = a.length >= 9 ? [a[5], a[6], a[7], a[8]] : a.length >= 5 ? [a[1], a[2], a[3], a[4]] : [a[1], a[2], img.width, img.height];
    grow(box, g, x, y, x + w, y + h);
    return true;
  }
  return false;
}

/** Every canvas and image bitmap the page makes (a decoded atlas is one), and the page's own canvases. */
const made: WeakRef<HTMLCanvasElement | ImageBitmap>[] = [];

/** The canvases and bitmaps alive and their backing memory (width x height x 4 bytes each), MB, and each one's size, largest first. */
export function canvases(): { n: number; mb: number; sizes: string[] } {
  const all = new Set<HTMLCanvasElement | ImageBitmap>(document.querySelectorAll('canvas'));
  for (let i = made.length - 1; i >= 0; i--) {
    const cv = made[i]!.deref();
    if (cv) all.add(cv);
    else made.splice(i, 1);
  }
  const list = [...all].sort((p, q) => q.width * q.height - p.width * p.height);
  const mb = (cv: HTMLCanvasElement | ImageBitmap): number => (cv.width * cv.height * 4) / (1024 * 1024);
  return { n: all.size, mb: list.reduce((t, cv) => t + mb(cv), 0), sizes: list.map((cv) => `${cv.width}x${cv.height} ${mb(cv).toFixed(2)}`) };
}

export function wrapCanvas(): void {
  for (const [k, kind] of Object.entries(METHODS)) {
    const o = P[k];
    if (!o) continue;
    const ki = at(kind), isDraw = DRAWS.has(k);
    P[k] = function (this: Ctx) {
      ownStart();
      census(ki);
      if (isDraw) {
        draw();
        const cv = this.canvas;
        if (drawBox(this, k, arguments) && (box[2]! < 0 || box[3]! < 0 || box[0]! > cv.width || box[1]! > cv.height)) census(OFFSCREEN);
      } else if (ki === PATH) addPath(this, k, arguments as unknown as ArrayLike<number>);
      else if (k === 'setLineDash') {
        const was = getLineDash.call(this);
        const to = arguments[0] as number[];
        if (was.length === to.length && was.every((v, i) => v === to[i])) census(REDUNDANT);
      }
      ownEnd();
      return o.apply(this, arguments as unknown as unknown[]);
    };
  }
  for (const k of STATES) {
    const d = Object.getOwnPropertyDescriptor(P, k);
    if (!d?.get || !d.set) continue;
    const { get, set } = d;
    Object.defineProperty(P, k, {
      configurable: true, enumerable: d.enumerable, get,
      set(this: Ctx, v: unknown) {
        ownStart();
        const was = get.call(this);
        ownEnd();
        set.call(this, v);
        ownStart();
        census(STATE);
        if (get.call(this) === was) census(REDUNDANT);
        ownEnd();
      },
    });
  }
  const create = Document.prototype.createElement;
  Document.prototype.createElement = function (this: Document, tag: string, opts?: ElementCreationOptions) {
    const el = create.call(this, tag, opts);
    if (el instanceof HTMLCanvasElement) made.push(new WeakRef(el));
    return el;
  } as typeof create;
  const bitmap = window.createImageBitmap;
  window.createImageBitmap = (async (...a: Parameters<typeof bitmap>) => {
    const bm = await bitmap(...a);
    made.push(new WeakRef(bm));
    return bm;
  }) as typeof bitmap;
}
