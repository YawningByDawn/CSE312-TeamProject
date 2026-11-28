import type { Biome, Circle, World } from './types';

// Where things are, from the map the hub sends: the coast, the biome borders, and which biome a point lies in. The
// same lines as the server's (app/websocket/biome.go), so both agree.

export const BIOME_NAME: Record<Biome, string> = {
  meadow: 'The Fernlands',
  swamp: 'Mirewood',
  volcano: 'Ashen Peaks',
  tundra: 'Frostmarch',
  ocean: 'The Deep Blue',
  rift: "Titan's Rift",
};

export const within = (set: Circle[], x: number, y: number): boolean => set.some((k) => Math.abs(x - k.x) < k.r && Math.hypot(x - k.x, y - k.y) < k.r);

export function coastX(w: World, y: number): number {
  const f = Math.max(0, Math.min(w.h, y)) / w.coastStep;
  const i = Math.min(Math.floor(f), w.coast.length - 2);
  return w.coast[i]! + (w.coast[i + 1]! - w.coast[i]!) * (f - i);
}

export function along(line: number[], step: number, v: number): number {
  const f = Math.max(0, v) / step;
  const i = Math.min(Math.floor(f), line.length - 2);
  return line[i]! + (line[i + 1]! - line[i]!) * (f - i);
}

/** How far x, y is from the river's middle. */
export function riverDist(w: World, x: number, y: number): number {
  const pts = w.river.pts;
  if (pts.length < 2) return Infinity;
  const step = pts[1]![0] - pts[0]![0];
  const i = Math.max(0, Math.min(pts.length - 2, Math.floor((x - pts[0]![0]) / step)));
  let best = Infinity;
  for (let j = Math.max(0, i - 2); j <= Math.min(pts.length - 2, i + 2); j++) {
    const [px, py] = pts[j]!;
    const [qx, qy] = pts[j + 1]!;
    const dx = qx - px;
    const dy = qy - py;
    const k = Math.max(0, Math.min(1, ((x - px) * dx + (y - py) * dy) / (dx * dx + dy * dy || 1)));
    best = Math.min(best, Math.hypot(x - px - k * dx, y - py - k * dy));
  }
  return best;
}

export function biomeAt(w: World, x: number, y: number): Biome {
  if (Math.hypot(x - w.rift.x, y - w.rift.y) < w.rift.r) return 'rift';
  if (riverDist(w, x, y) < w.river.half) return 'ocean'; // the river is the sea's
  if (x > coastX(w, y) && !within(w.islands, x, y)) return 'ocean';
  if (y < along(w.edges.volcano, w.edges.step, x)) return 'volcano';
  if (y > along(w.edges.tundra, w.edges.step, x)) return 'tundra';
  if (x < along(w.edges.swamp, w.edges.step, y)) return 'swamp';
  return 'meadow';
}

const homes = new WeakMap<World, Map<Biome, [number, number][]>>();

/** The nearest spot in `biome` to x, y, on a grid of 160 px: where a creature far from home should head. */
export function nearestIn(w: World, biome: Biome, x: number, y: number): [number, number] | null {
  let byBiome = homes.get(w);
  if (!byBiome) {
    byBiome = new Map();
    homes.set(w, byBiome);
  }
  let spots = byBiome.get(biome);
  if (!spots) {
    spots = [];
    for (let gx = 80; gx < w.w; gx += 160) for (let gy = 80; gy < w.h; gy += 160) if (biomeAt(w, gx, gy) === biome) spots.push([gx, gy]);
    byBiome.set(biome, spots);
  }
  let best: [number, number] | null = null;
  let bd = Infinity;
  for (const p of spots) {
    const d = (p[0] - x) ** 2 + (p[1] - y) ** 2;
    if (d < bd) {
      bd = d;
      best = p;
    }
  }
  return best;
}
