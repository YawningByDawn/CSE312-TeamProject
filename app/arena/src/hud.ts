import { drawAnimal } from './animals';
import { cell, put, sheet } from './art';
import type { Frame } from './view';
import { BIOME_NAME, nearestIn } from './geo';
import { crown } from './view';
import type { Biome, MeAlive, Status, Theme, World } from './types';

// The heads-up display, drawn on the canvas over the world in CSS pixels: what the player is, the leaderboard, the
// minimap, the bars and dials, and the messages that come and go. The evolution choice and the stat buttons are DOM
// (main.ts), since they are clicked.

const FONT = 'ui-rounded, "Nunito", "Segoe UI", system-ui, sans-serif';
const TAU = Math.PI * 2;
const ARROW = cell('arrow:#ffd23a'); // the way home, by the player's creature; turning purple as it wastes away
const ARROW_WASTING = cell('arrow:#e070ff');
const ME_DOT = cell('dot:#fff3a8');

export const HABITAT_LABEL: Record<string, string> = { land: 'Land', sea: 'Sea', amph: 'Land & water', air: 'Flies' };
export const HABITAT_COLOR: Record<string, string> = { land: '#8fcf6a', sea: '#6cc2f0', amph: '#6adcc0', air: '#f2c45a' };

/** The Rift on the minimap, in each theme. */
const RIFT_MAP: Record<Theme, string> = {
  calm: 'rgba(110,70,160,0.9)',
  inferno: 'rgba(200,70,30,0.95)',
  blizzard: 'rgba(220,238,250,0.95)',
  flood: 'rgba(50,120,190,0.95)',
  bog: 'rgba(100,100,50,0.95)',
  storm: 'rgba(60,66,80,0.95)',
};

/** Each status: what the player's chip says, and its colour. */
const STATUS_LOOK: Record<Status, [string, string]> = {
  burn: ['Burning', '#ff7a1a'],
  poison: ['Poisoned', '#7fd23a'],
  bleed: ['Bleeding', '#ff4a4a'],
  blind: ['Blinded', '#a07ad0'],
  chill: ['Chilled', '#8adcff'],
  freeze: ['Frozen', '#d8f6ff'],
  stun: ['Stunned', '#ffe45a'],
  fear: ['Frightened', '#b08aff'],
  daze: ['Dazed', '#ffd23a'],
};

interface Toast {
  text: string;
  color: string;
  t0: number;
  panel: Panel;
}

function rounded(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  c.beginPath();
  c.roundRect(x, y, w, h, r);
}

function bar(c: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, share: number, fill: string, label: string): void {
  rounded(c, x, y, w, h, h / 2);
  c.fillStyle = 'rgba(28,44,26,0.62)';
  c.fill();
  if (share > 0) {
    rounded(c, x + 2, y + 2, Math.max(h - 4, (w - 4) * Math.min(1, share)), h - 4, (h - 4) / 2);
    c.fillStyle = fill;
    c.fill();
  }
  c.font = `700 ${Math.round(h * 0.6)}px ${FONT}`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.lineWidth = 3;
  c.strokeStyle = 'rgba(28,44,26,0.8)';
  c.strokeText(label, x + w / 2, y + h / 2 + 1);
  c.fillStyle = '#fff';
  c.fillText(label, x + w / 2, y + h / 2 + 1);
}

/** A part of the HUD painted into a canvas of its own while its key (and the object it reads) hold, and placed with one
 * draw call. Its box is x, y, w, h in CSS px, on whole device pixels; the painter draws in screen space. */
class Panel {
  private key: string | number = '';
  private of: unknown = null;
  private cv = document.createElement('canvas');
  private x = 0;
  private y = 0;

  /** Its context, cleared and in screen space, when its key, the object it reads or its box changed: paint it, then
   * `put` it. Null while what it shows holds. */
  stale(dpr: number, of: unknown, key: string | number, x: number, y: number, w: number, h: number): CanvasRenderingContext2D | null {
    const X = Math.floor(x * dpr);
    const Y = Math.floor(y * dpr);
    const W = Math.ceil((x + w) * dpr) - X;
    const H = Math.ceil((y + h) * dpr) - Y;
    if (key === this.key && of === this.of && X === this.x && Y === this.y && W === this.cv.width && H === this.cv.height) return null;
    this.key = key;
    this.of = of;
    this.x = X;
    this.y = Y;
    this.cv.width = W; // clears it and its state
    this.cv.height = H;
    const g = this.cv.getContext('2d')!;
    g.setTransform(dpr, 0, 0, dpr, -X, -Y);
    return g;
  }

  /** Places it: one draw call. */
  put(c: CanvasRenderingContext2D, dpr: number): void {
    c.drawImage(this.cv, this.x / dpr, this.y / dpr, this.cv.width / dpr, this.cv.height / dpr);
  }
}

const DIAL_STEPS = 48; // a dial's fill is painted again at most this many times as it fills

/** A dial in its panel, painted again when its fill crosses a step or it turns on or off. */
function dialIn(p: Panel, c: CanvasRenderingContext2D, dpr: number, x: number, y: number, ready: number, color: string, label: string, key: string, on = ready >= 1): void {
  const q = Math.round(Math.max(0, Math.min(1, ready)) * DIAL_STEPS);
  const g = p.stale(dpr, color, q * 2 + (on ? 1 : 0), x - 22, y - 22, 44, 44);
  if (g) dial(g, x, y, q / DIAL_STEPS, color, label, key, on);
  p.put(c, dpr);
}

/** A round dial that fills as something cools down. */
function dial(c: CanvasRenderingContext2D, x: number, y: number, ready: number, color: string, label: string, key: string, on = ready >= 1): void {
  c.beginPath();
  c.arc(x, y, 21, 0, TAU);
  c.fillStyle = 'rgba(28,44,26,0.62)';
  c.fill();
  c.beginPath();
  c.moveTo(x, y);
  c.arc(x, y, 18, -Math.PI / 2, -Math.PI / 2 + TAU * Math.max(0, Math.min(1, ready)));
  c.closePath();
  c.globalAlpha = on ? 1 : 0.45;
  c.fillStyle = color;
  c.fill();
  c.globalAlpha = 1;
  c.font = `800 10px ${FONT}`;
  c.textAlign = 'center';
  c.textBaseline = 'middle';
  c.fillStyle = '#1a2a1a';
  c.fillText(label, x, y - 2);
  c.font = `700 9px ${FONT}`;
  c.fillText(key, x, y + 8);
}

/** The minimap's map: biomes, the Rift, water and terrain, mw by mh at the top left of c, k px a world px. */
function paintMap(c: CanvasRenderingContext2D, world: World, mw: number, mh: number, k: number): void {
  const x = 0;
  const y = 0;
  rounded(c, x, y, mw, mh, 10);
  c.fillStyle = 'rgba(40,70,36,0.6)';
  c.fill();
  c.save();
  c.clip();
  // the biomes: swamp to the west, volcano north, tundra south
  const e = world.edges;
  for (const [which, fill] of [['swamp', 'rgba(70,96,52,0.85)'], ['volcano', 'rgba(80,62,54,0.9)'], ['tundra', 'rgba(225,236,244,0.85)']] as const) {
    c.beginPath();
    if (which === 'swamp') {
      c.moveTo(x, y);
      e.swamp.forEach((sx, i) => c.lineTo(x + sx * k, y + i * e.step * k));
      c.lineTo(x, y + mh);
    } else {
      const line = which === 'volcano' ? e.volcano : e.tundra;
      const far = which === 'volcano' ? y : y + mh;
      c.moveTo(x, far);
      line.forEach((sy, i) => c.lineTo(x + i * e.step * k, y + sy * k));
      c.lineTo(x + mw, far);
    }
    c.closePath();
    c.fillStyle = fill;
    c.fill();
  }
  c.beginPath(); // the Titan's Rift
  c.arc(x + world.rift.x * k, y + world.rift.y * k, world.rift.r * k, 0, TAU);
  c.fillStyle = 'rgba(110,70,160,0.9)';
  c.fill();
  c.lineWidth = 1.5;
  c.strokeStyle = 'rgba(240,200,90,0.9)';
  c.stroke();
  c.beginPath(); // the river, and the lake it runs from
  for (const [px, py] of world.river.pts) c.lineTo(x + px * k, y + py * k);
  c.lineWidth = Math.max(1.5, world.river.half * 2 * k);
  c.lineCap = 'round';
  c.strokeStyle = 'rgba(60,140,200,0.95)';
  c.stroke();
  c.beginPath();
  c.arc(x + world.lake.x * k, y + world.lake.y * k, Math.max(2, world.lake.r * k), 0, TAU);
  c.fillStyle = 'rgba(60,140,200,0.95)';
  c.fill();
  c.fillStyle = 'rgba(255,120,30,0.95)';
  for (const p of world.lava) {
    c.beginPath();
    c.arc(x + p.x * k, y + p.y * k, Math.max(1.5, p.r * k), 0, TAU);
    c.fill();
  }
  c.fillStyle = 'rgba(170,220,245,0.95)';
  for (const p of world.ice) {
    c.beginPath();
    c.arc(x + p.x * k, y + p.y * k, Math.max(1.5, p.r * k), 0, TAU);
    c.fill();
  }
  c.beginPath();
  for (const [i, cx] of world.coast.entries()) c.lineTo(x + cx * k, y + i * world.coastStep * k);
  c.lineTo(x + mw, y + mh + 10);
  c.lineTo(x + mw, y);
  c.closePath();
  c.fillStyle = 'rgba(60,140,200,0.75)';
  c.fill();
  c.fillStyle = 'rgba(120,190,230,0.75)';
  for (const p of world.ponds) {
    c.beginPath();
    c.arc(x + p.x * k, y + p.y * k, Math.max(2, p.r * k), 0, TAU);
    c.fill();
  }
  c.fillStyle = 'rgba(110,180,90,0.7)';
  for (const b of world.bushes) {
    c.beginPath();
    c.arc(x + b.x * k, y + b.y * k, Math.max(1.2, b.r * k), 0, TAU);
    c.fill();
  }
  c.fillStyle = 'rgba(150,200,110,0.95)';
  for (const b of world.islands) {
    c.beginPath();
    c.arc(x + b.x * k, y + b.y * k, Math.max(2, b.r * k), 0, TAU);
    c.fill();
  }
  c.fillStyle = 'rgba(30,22,15,0.9)';
  for (const b of world.tar) {
    c.beginPath();
    c.arc(x + b.x * k, y + b.y * k, Math.max(1.5, b.r * k), 0, TAU);
    c.fill();
  }
  c.fillStyle = 'rgba(200,196,186,0.95)';
  for (const b of world.rocks) {
    c.beginPath();
    c.arc(x + b.x * k, y + b.y * k, Math.max(1.2, b.r * k), 0, TAU);
    c.fill();
  }
  c.fillStyle = 'rgba(240,140,120,0.95)';
  for (const b of world.reefs) {
    c.beginPath();
    c.arc(x + b.x * k, y + b.y * k, Math.max(1.2, b.r * k), 0, TAU);
    c.fill();
  }
  c.fillStyle = 'rgba(60,120,70,0.8)';
  for (const b of world.kelp) {
    c.beginPath();
    c.arc(x + b.x * k, y + b.y * k, Math.max(1.2, b.r * k), 0, TAU);
    c.fill();
  }
  c.restore();
}

export class Hud {
  private toasts: Toast[] = [];
  private banner: { title: string; sub: string; t0: number } | null = null;
  private vignette: { w: number; h: number; g: CanvasGradient } | null = null;
  private bars: [Panel, Panel, Panel] = [new Panel(), new Panel(), new Panel()];
  private dials: [Panel, Panel, Panel] = [new Panel(), new Panel(), new Panel()];
  private chips = new Panel();
  private warning = new Panel();

  toast(text: string, color = '#ffffff'): void {
    this.toasts.push({ text, color, t0: performance.now() / 1000, panel: new Panel() });
    if (this.toasts.length > 4) this.toasts.shift();
  }

  announce(title: string, sub: string): void {
    this.banner = { title, sub, t0: performance.now() / 1000 };
  }

  /** `bottom` is how much of the screen's foot the DOM panels take, so the bars sit above them. */
  draw(c: CanvasRenderingContext2D, w: number, h: number, dpr: number, f: Frame, world: World | null, myName: string | null, playing: boolean, bottom: number): void {
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
    const t = performance.now() / 1000;
    const small = w < 700;
    const narrow = w < 560;
    const me = f.me?.alive ? f.me : null;

    if (me && f.threat > 0.05) { // a red edge, as strong as the threat: one gradient a screen size
      let v = this.vignette;
      if (v?.w !== w || v.h !== h) {
        const g = c.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.35, w / 2, h / 2, Math.max(w, h) * 0.75);
        g.addColorStop(0, 'rgba(200,40,30,0)');
        g.addColorStop(1, 'rgba(200,40,30,0.32)');
        v = this.vignette = { w, h, g };
      }
      c.globalAlpha = Math.min(1, f.threat);
      c.fillStyle = v.g;
      c.fillRect(0, 0, w, h);
      c.globalAlpha = 1;
    }
    if (!world) return;

    if (me && playing) {
      const sp = world.species[me.sp]!;
      this.card(c, dpr, world, me.sp, me.bite, me.ability, me.health, me.regen, me.speed, small);
      const need = world.needs[sp.tier];
      const bw = Math.min(560, w - 32);
      const x = (w - bw) / 2;
      const y = h - 44 - bottom;
      // each bar in its panel, keyed by the numbers its label and fill come from
      const [xpBar, hungerBar, healthBar] = this.bars;
      let g = xpBar.stale(dpr, sp, need === undefined ? me.xp : me.offer ? -1 : me.progress, x, y, bw, 26);
      if (g && need === undefined) bar(g, x, y, bw, 26, 1, '#c79bff', `${sp.name}  ·  the top of the chain  ·  ${me.xp} XP`);
      else if (g) bar(g, x, y, bw, 26, me.offer ? 1 : me.progress / need!, me.offer ? '#8fe05a' : '#f2b84b', me.offer ? `${sp.name}  ·  ready to evolve!` : `${sp.name}  ·  ${me.progress} / ${need} XP  →  evolve`);
      xpBar.put(c, dpr);
      const half = (bw - 8) / 2;
      g = hungerBar.stale(dpr, null, me.hunger, x, y - 26, half, 20);
      if (g) bar(g, x, y - 26, half, 20, me.hunger / 100, '#e98a3c', `Hunger ${me.hunger}`);
      hungerBar.put(c, dpr);
      const wasting = me.away > me.grace;
      g = healthBar.stale(dpr, null, (me.hp * 65536 + me.maxHp) * 2 + (wasting ? 1 : 0), x + half + 8, y - 26, half, 20);
      if (g) bar(g, x + half + 8, y - 26, half, 20, me.hp / me.maxHp, wasting ? '#b06ad8' : me.hp > me.maxHp * 0.35 ? '#6cc24a' : '#e2533f', wasting ? `Health ${me.hp} · wasting away` : `Health ${me.hp}`);
      healthBar.put(c, dpr);
      this.statuses(c, dpr, x, y - 58, bw - (sp.habitat === 'sea' || sp.habitat === 'amph' ? 150 : 100), me);
      if (me.away > 0) this.homeward(c, dpr, world, f, me, sp.home, sp.tier >= world.mythicTier, w, small, t);
      const [boost, skill, dive] = this.dials;
      dialIn(boost, c, dpr, x + bw - 22, y - 58, 1 - me.cooldown / world.boost, '#8fd3ff', 'BOOST', small ? '' : 'Space');
      dialIn(skill, c, dpr, x + bw - 72, y - 58, 1 - me.abilityCd / sp.ability.cooldown, '#ffb14a', 'SKILL', small ? '' : 'E');
      if (sp.habitat === 'sea' || sp.habitat === 'amph') { // under: the breath left; up: the wait to dive again
        const ready = me.diving ? me.oxygen / 100 : Math.min(me.oxygen / 100, 1 - me.diveCd / world.diveCooldown);
        dialIn(dive, c, dpr, x + bw - 122, y - 58, ready, me.diving ? '#2f8ae0' : '#5ab8ff', me.diving ? 'UP' : 'DIVE', small ? '' : 'Q', me.diving || me.canDive);
      }
    }

    this.leaderboard(c, dpr, w, narrow && me && playing ? 80 : 12, f, myName, small);
    if (!narrow) this.minimap(c, w, h, world, f, small, dpr);

    // toasts, top middle
    this.toasts = this.toasts.filter((m) => t - m.t0 < 3.2);
    for (const [i, m] of this.toasts.entries()) { // each in its panel, painted again only when it moves up
      const age = t - m.t0;
      const y = (small ? 140 : 70) + i * 28;
      const tw = Math.min(w, 600);
      const g = m.panel.stale(dpr, null, 0, w / 2 - tw / 2, y - 13, tw, 26);
      if (g) {
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.font = `700 16px ${FONT}`;
        const mw = g.measureText(m.text).width + 28;
        rounded(g, w / 2 - mw / 2, y - 13, mw, 26, 13);
        g.fillStyle = 'rgba(28,44,26,0.62)';
        g.fill();
        g.fillStyle = m.color;
        g.fillText(m.text, w / 2, y + 1);
      }
      c.globalAlpha = Math.min(1, age * 6, (3.2 - age) * 2);
      m.panel.put(c, dpr);
      c.globalAlpha = 1;
    }
    if (this.banner) {
      const age = t - this.banner.t0;
      if (age > 3) this.banner = null;
      else {
        const pop = Math.min(1, age * 5);
        c.globalAlpha = Math.min(1, (3 - age) * 2);
        c.save();
        c.translate(w / 2, h * 0.3);
        c.scale(0.7 + pop * 0.3, 0.7 + pop * 0.3);
        c.font = `800 ${small ? 30 : 42}px ${FONT}`;
        c.lineWidth = 7;
        c.strokeStyle = 'rgba(28,44,26,0.85)';
        c.strokeText(this.banner.title, 0, 0);
        c.fillStyle = '#fff3a8';
        c.fillText(this.banner.title, 0, 0);
        c.font = `600 ${small ? 15 : 18}px ${FONT}`;
        c.lineWidth = 4;
        c.strokeText(this.banner.sub, 0, small ? 32 : 40);
        c.fillStyle = '#ffffff';
        c.fillText(this.banner.sub, 0, small ? 32 : 40);
        c.restore();
        c.globalAlpha = 1;
      }
    }
  }

  /** The player's statuses, as chips with the seconds left, in a row from x, y (their middle), at most w wide. */
  private statuses(c: CanvasRenderingContext2D, dpr: number, x: number, y: number, w: number, me: MeAlive): void {
    if (!me.status) return;
    let key = '';
    for (const s in me.status) key += `${s}${me.status[s as Status]!.toFixed(1)}`;
    if (!key) return;
    const g = this.chips.stale(dpr, null, key, x - 2, y - 13, w + 4, 26);
    if (g) {
      g.font = `800 12px ${FONT}`;
      g.textBaseline = 'middle';
      let cx = x;
      for (const [s, left] of Object.entries(me.status) as [Status, number][]) {
        const [label, color] = STATUS_LOOK[s] ?? [s, '#fff'];
        const text = `${label} ${left.toFixed(1)}s`;
        const cw = g.measureText(text).width + 30;
        if (cx + cw > x + w) break;
        rounded(g, cx, y - 11, cw, 22, 11);
        g.fillStyle = 'rgba(28,44,26,0.75)';
        g.fill();
        g.lineWidth = 2;
        g.strokeStyle = color;
        g.stroke();
        g.beginPath();
        g.arc(cx + 12, y, 5, 0, TAU);
        g.fillStyle = color;
        g.fill();
        g.textAlign = 'left';
        g.fillStyle = '#fff';
        g.fillText(text, cx + 21, y + 1);
        cx += cw + 6;
      }
    }
    this.chips.put(c, dpr);
  }

  /** Out of its home biome: a warning at the top, and an arrow by the player's creature pointing the way home. */
  private homeward(c: CanvasRenderingContext2D, dpr: number, world: World, f: Frame, me: MeAlive, home: Biome, mythic: boolean, w: number, small: boolean, t: number): void {
    const wasting = me.away > me.grace;
    // a mythical creature's home is the Rift too: point to whichever is nearer
    let spot = nearestIn(world, home, f.camX, f.camY);
    let where = BIOME_NAME[home];
    if (mythic) {
      const rift = nearestIn(world, 'rift', f.camX, f.camY);
      const d = (p: [number, number] | null): number => (p ? Math.hypot(p[0] - f.camX, p[1] - f.camY) : Infinity);
      if (d(rift) < d(spot)) [spot, where] = [rift, BIOME_NAME.rift];
    }
    const left = wasting ? -1 : Math.ceil(me.grace - me.away);
    const y = small ? 136 : 48;
    const g = this.warning.stale(dpr, where, left * 2 + (small ? 1 : 0), 12, y, w - 24, 26);
    if (g) { // the warning in its panel, painted again as its seconds count down
      const text = wasting ? `Wasting away! Get back to ${where}` : `Away from home: back to ${where} in ${left}s`;
      g.font = `800 ${small ? 12 : 14}px ${FONT}`;
      const tw = Math.min(w - 24, g.measureText(text).width + 30);
      rounded(g, (w - tw) / 2, y, tw, 26, 13);
      g.fillStyle = wasting ? 'rgba(140,40,120,0.9)' : 'rgba(28,44,26,0.75)';
      g.fill();
      g.fillStyle = wasting ? '#ffffff' : '#ffd88a';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(text, w / 2, y + 14);
    }
    if (wasting) c.globalAlpha = 0.89 + Math.sin(t * 6) * 0.11; // it throbs
    this.warning.put(c, dpr);
    c.globalAlpha = 1;
    if (!spot || !f.mine) return;
    const a = Math.atan2(spot[1] - f.camY, spot[0] - f.camX);
    const d = f.mine.r + 30 + Math.sin(t * 5) * 4;
    const cos = Math.cos(a) * dpr;
    const sin = Math.sin(a) * dpr;
    c.setTransform(cos, sin, -sin, cos, (f.mine.x + Math.cos(a) * d) * dpr, (f.mine.y + Math.sin(a) * d) * dpr);
    const k = wasting ? ARROW_WASTING : ARROW;
    c.drawImage(sheet, k.sx, k.sy, k.sw, k.sh, k.x, k.y, k.w, k.h);
    c.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  private cardPanel = new Panel();
  private boardPanel = new Panel();

  /** What the player is, top left: painted again only when what it shows changes. Its lines may run past its box. */
  private card(c: CanvasRenderingContext2D, dpr: number, world: World, spIndex: number, bite: number, ability: number, health: number, regen: number, speed: number, small: boolean): void {
    const key = ((((spIndex * 64 + bite) * 64 + ability) * 64 + health) * 64 + regen) * 128 + speed * 2 + (small ? 1 : 0);
    const g = this.cardPanel.stale(dpr, world, key, 8, 8, 420, (small ? 46 : 56) + 50);
    if (g) this.paintCard(g, world, spIndex, bite, ability, health, regen, speed, small);
    this.cardPanel.put(c, dpr);
  }

  /** The card: its picture, name, home and ability, and the levels bought with stat points. */
  private paintCard(c: CanvasRenderingContext2D, world: World, spIndex: number, bite: number, ability: number, health: number, regen: number, speed: number, small: boolean): void {
    const sp = world.species[spIndex]!;
    const x = 12;
    const y = 12;
    const size = small ? 46 : 56;
    const bw = small ? 190 : 260;
    rounded(c, x, y, bw, size + 12, 14);
    c.fillStyle = 'rgba(28,44,26,0.55)';
    c.fill();
    c.beginPath();
    c.arc(x + 6 + size / 2, y + 6 + size / 2, size / 2, 0, TAU);
    c.fillStyle = 'rgba(255,243,168,0.9)';
    c.fill();
    c.strokeStyle = HABITAT_COLOR[sp.habitat] ?? '#fff';
    c.lineWidth = 3;
    c.stroke();
    drawAnimal(c, sp.name, x + 6 + size / 2 - size * 0.06, y + 6 + size / 2, size * 0.3, 0, 0, 0);
    const tx = x + size + 16;
    c.textAlign = 'left';
    c.textBaseline = 'alphabetic';
    c.fillStyle = '#fff';
    c.font = `800 ${small ? 15 : 17}px ${FONT}`;
    c.fillText(sp.name, tx, y + (small ? 24 : 26));
    c.font = `600 ${small ? 11 : 12}px ${FONT}`;
    c.fillStyle = HABITAT_COLOR[sp.habitat] ?? '#fff';
    c.fillText(`Tier ${sp.tier + 1} · ${HABITAT_LABEL[sp.habitat] ?? ''}${sp.fireproof ? ' · fireproof' : ''}${small ? '' : ` · ${BIOME_NAME[sp.home]}${sp.tier >= world.mythicTier ? ' & Rift' : ''}`}`, tx, y + (small ? 39 : 43));
    c.fillStyle = 'rgba(255,255,255,0.9)';
    const atk = Math.round(sp.atk * (1 + world.bonus.bite * bite));
    const hp = Math.round(sp.hp * (1 + world.bonus.health * health));
    const levels = [['Bite', bite], ['Skill', ability], ['HP', health], ['Rgn', regen], ['Spd', speed]].filter(([, lv]) => lv).map(([n, lv]) => `${n}+${lv}`).join(' ');
    c.fillText(small ? `HP ${hp} · ATK ${atk}` : `HP ${hp} · ATK ${atk} · ${levels || sp.ability.name}`, tx, y + (small ? 53 : 60));
    if (!small) {
      // what the outlines mean
      rounded(c, x, y + size + 16, 196, 22, 11);
      c.fillStyle = 'rgba(28,44,26,0.55)';
      c.fill();
      c.font = `700 12px ${FONT}`;
      c.fillStyle = '#7dff8f';
      c.fillText('● green: prey', x + 10, y + size + 31);
      c.fillStyle = '#ff8a80';
      c.fillText('● red: predator', x + 98, y + size + 31);
    }
  }

  /** The leaderboard, top right: painted again only when a row, the apex or the player's name changes. */
  private leaderboard(c: CanvasRenderingContext2D, dpr: number, w: number, y: number, f: Frame, myName: string | null, small: boolean): void {
    const n = Math.min(f.board.length, small ? 5 : 10);
    if (n === 0) return;
    const bw = small ? 150 : 200;
    const x = w - bw - 12;
    let key = `${myName}|${f.apex?.name}|${f.apex?.sp}`;
    for (let i = 0; i < n; i++) {
      const r = f.board[i]!;
      key += `|${r.name},${r.xp},${r.sp},${r.bot}`;
    }
    const g = this.boardPanel.stale(dpr, null, key, x - 4, y - 4, bw + 8, 38 + n * (small ? 17 : 20));
    if (g) this.paintBoard(g, x, y, bw, f, myName, small);
    this.boardPanel.put(c, dpr);
  }

  private paintBoard(c: CanvasRenderingContext2D, x: number, y: number, bw: number, f: Frame, myName: string | null, small: boolean): void {
    const rows = f.board.slice(0, small ? 5 : 10);
    const lh = small ? 17 : 20;
    rounded(c, x, y, bw, 30 + rows.length * lh, 12);
    c.fillStyle = 'rgba(28,44,26,0.5)';
    c.fill();
    c.textBaseline = 'middle';
    c.font = `800 ${small ? 12 : 14}px ${FONT}`;
    c.textAlign = 'center';
    c.fillStyle = '#fff3a8';
    c.fillText('Biggest appetites', x + bw / 2, y + 15);
    c.font = `600 ${small ? 11 : 13}px ${FONT}`;
    for (const [i, r] of rows.entries()) {
      const ry = y + 32 + i * lh;
      const mine = !r.bot && r.name === myName;
      const isApex = f.apex?.name === r.name && f.apex.sp === r.sp;
      c.fillStyle = isApex ? '#ffd23a' : mine ? '#fff3a8' : r.bot ? 'rgba(255,255,255,0.7)' : '#ffffff';
      c.textAlign = 'left';
      const name = r.name.length > 13 ? `${r.name.slice(0, 12)}…` : r.name;
      c.fillText(`${i + 1}. ${name}`, x + 10, ry);
      if (isApex) crown(c, x + 18 + c.measureText(`${i + 1}. ${name}`).width, ry + 5, 0.55);
      c.textAlign = 'right';
      c.fillText(`${r.xp}`, x + bw - 10, ry);
    }
  }

  private mapCache: { world: World; mw: number; dpr: number; theme: Theme; cv: HTMLCanvasElement } | null = null;

  /** The minimap, bottom right: the map drawn once into a canvas of its own, then the view and the player over it. */
  private minimap(c: CanvasRenderingContext2D, w: number, h: number, world: World, f: Frame, small: boolean, dpr: number): void {
    const mw = small ? 110 : 168;
    const k = mw / world.w;
    const mh = world.h * k;
    const x = w - mw - 12;
    const y = h - mh - 12;
    const theme = f.apex?.theme ?? 'calm';
    let cache = this.mapCache;
    if (!cache || cache.world !== world || cache.mw !== mw || cache.dpr !== dpr || cache.theme !== theme) {
      const cv = cache?.cv ?? document.createElement('canvas');
      cv.width = Math.ceil(mw * dpr);
      cv.height = Math.ceil(mh * dpr);
      const g = cv.getContext('2d')!;
      g.scale(dpr, dpr);
      paintMap(g, world, mw, mh, k);
      if (theme !== 'calm') { // the Rift in its apex's colour
        g.beginPath();
        g.arc(world.rift.x * k, world.rift.y * k, world.rift.r * k, 0, TAU);
        g.fillStyle = RIFT_MAP[theme];
        g.fill();
        g.beginPath();
        g.arc(world.lake.x * k, world.lake.y * k, Math.max(2, world.lake.r * k), 0, TAU);
        g.fillStyle = 'rgba(60,140,200,0.95)';
        g.fill();
      }
      cache = this.mapCache = { world, mw, dpr, theme, cv };
    }
    c.drawImage(cache.cv, x, y, mw, mh);
    const vw = (w / f.scale) * k;
    const vh = (h / f.scale) * k;
    c.strokeStyle = 'rgba(255,255,255,0.5)';
    c.lineWidth = 1;
    c.strokeRect(x + f.camX * k - vw / 2, y + f.camY * k - vh / 2, vw, vh);
    if (f.me?.alive) put(c, ME_DOT, x + f.camX * k, y + f.camY * k, 3.5);
  }
}
