// A creature's outline: the creature is drawn once into a sprite, and the outline is that sprite's own silhouette,
// grown a few screen pixels and filled with the ring's colour, placed under it. So the outline follows the tail, the
// feet and the serpent's coils as drawn, and nothing is drawn twice (a second draw would step the rig's feet again).

type Ctx = CanvasRenderingContext2D;

const WIDTH = 3.5; // the outline, in CSS px
const REACH = 3.8; // how far a creature's drawing reaches from its centre, in its radii: the rig's tail is the longest
const TAU = Math.PI * 2;

const make = (): { cv: HTMLCanvasElement; g: Ctx } => {
  const cv = document.createElement('canvas');
  return { cv, g: cv.getContext('2d')! };
};
const body = make();
const halo = make();
let ox = 0; // where the sprite sits on the screen, in device px
let oy = 0;
let side = 0;

/** The context to draw a creature at x, y (world) into: the screen's transform, shifted to the sprite. */
export function beginSprite(c: Ctx, x: number, y: number, r: number, scale: number): Ctx {
  const m = c.getTransform();
  const pad = Math.ceil(WIDTH * (m.a / scale)) + 1;
  const half = Math.ceil(REACH * r * m.a) + pad;
  side = half * 2;
  if (body.cv.width < side) {
    const n = Math.ceil(side / 64) * 64;
    body.cv.width = body.cv.height = halo.cv.width = halo.cv.height = n;
  }
  ox = Math.round(m.a * x + m.e) - half;
  oy = Math.round(m.d * y + m.f) - half;
  const g = body.g;
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, side, side);
  g.setTransform(m.a, 0, 0, m.d, m.e - ox, m.f - oy);
  return g;
}

/** Places the sprite on the screen under `c`'s current alpha, in `ring`'s outline; `stone` is a filter for the body only. */
export function endSprite(c: Ctx, ring: string, scale: number, stone?: string): void {
  const m = c.getTransform();
  const w = WIDTH * (m.a / scale);
  const h = halo.g;
  h.setTransform(1, 0, 0, 1, 0, 0);
  h.globalCompositeOperation = 'source-over';
  h.clearRect(0, 0, side, side);
  for (let i = 0; i < 8; i++) h.drawImage(body.cv, 0, 0, side, side, Math.cos((i * TAU) / 8) * w, Math.sin((i * TAU) / 8) * w, side, side);
  h.globalCompositeOperation = 'source-in';
  h.fillStyle = ring;
  h.fillRect(0, 0, side, side);
  const alpha = c.globalAlpha;
  c.setTransform(1, 0, 0, 1, 0, 0);
  c.globalAlpha = alpha * 0.95;
  c.drawImage(halo.cv, 0, 0, side, side, ox, oy, side, side);
  c.globalAlpha = alpha;
  if (stone) c.filter = stone;
  c.drawImage(body.cv, 0, 0, side, side, ox, oy, side, side);
  if (stone) c.filter = 'none';
  c.setTransform(m);
}
