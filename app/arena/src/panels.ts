import { drawAnimal } from './animals';
import { BIOME_NAME } from './geo';
import { HABITAT_COLOR, HABITAT_LABEL } from './hud';
import type { Ability, Effect, MeAlive, Species, World } from './types';

// The game's clickable panels: the evolution choice (each species the player's own leads to, or, once a tier, staying
// as it is for a stat point) and the stat buttons that spend points on bite, skill, max health, regeneration or speed.
// Keys work too: 1, 2, 3... pick an evolution, the last number stays; Z, X, C and V raise bite, skill, health, speed.

const KIND_TEXT: Record<string, string> = {
  charge: 'charges, hurting what it hits',
  stomp: 'hurts and throws back all around',
  spit: 'spits a shot that hurts what it hits',
  pull: 'hurts and drags in all around',
};

/** What each effect does to what a skill hits. */
const EFFECT_TEXT: Record<Effect, string> = {
  '': '',
  burn: 'and sets it alight',
  poison: 'and poisons it',
  bleed: 'and makes it bleed',
  blind: 'and blinds it with ink',
  chill: 'and chills it (from level 3 it freezes)',
  stone: 'and turns it to stone for a moment',
  shock: 'and shocks it still',
  squeeze: 'and squeezes it still',
  fear: 'and frightens it: it bites half as hard',
  daze: 'and dazes it',
};

/** What a skill does, in words. */
export function skillText(ab: Ability): string {
  const effect = EFFECT_TEXT[ab.effect] ?? '';
  return `${KIND_TEXT[ab.kind] ?? ''}${effect ? `, ${effect}` : ''}`;
}

function icon(sp: Species, size: number): HTMLCanvasElement {
  const cv = document.createElement('canvas');
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  cv.width = cv.height = size * dpr;
  cv.style.width = cv.style.height = `${size}px`;
  const c = cv.getContext('2d')!;
  c.scale(dpr, dpr);
  c.beginPath();
  c.arc(size / 2, size / 2, size / 2 - 2, 0, Math.PI * 2);
  c.fillStyle = '#f6efd9';
  c.fill();
  c.lineWidth = 3;
  c.strokeStyle = HABITAT_COLOR[sp.habitat] ?? '#fff';
  c.stroke();
  drawAnimal(c, sp.name, size / 2 - size * 0.05, size / 2, size * 0.27, 0, 0.4, 0);
  return cv;
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

export type Stat = 'bite' | 'ability' | 'health' | 'regen' | 'speed';

/** Each stat: its name, key, what a level adds (given the share the world says), and its colour on the bars. */
const STATS: [Stat, string, string, (k: number) => string, string][] = [
  ['bite', 'Bite', 'KeyZ', (k) => `+${Math.round(k * 100)}% bite damage`, '#ff7a5c'],
  ['ability', 'Skill', 'KeyX', (k) => `+${Math.round(k * 100)}% skill damage`, '#ffb84a'],
  ['health', 'Max HP', 'KeyC', (k) => `+${Math.round(k * 100)}% max health`, '#6cd46a'],
  ['regen', 'Regen', 'KeyB', (k) => `+${Math.round(k * 100)}% healing, and it starts sooner after a hurt`, '#e06ad8'],
  ['speed', 'Speed', 'KeyV', (k) => `+${Math.round(k * 100)}% speed`, '#5ab8ff'],
];

export interface Actions {
  evolve(to: number): void;
  upgrade(stat: Stat): void;
}

export class Panels {
  private shownOffer = '';
  private shownStats = '';
  private choices: number[] = [];

  constructor(
    private evolvePanel: HTMLElement,
    private statsPanel: HTMLElement,
    private actions: Actions,
  ) {
    window.addEventListener('keydown', (e) => {
      if (e.target instanceof HTMLInputElement || e.repeat) return;
      const n = Number(e.key);
      if (!this.evolvePanel.hidden && n >= 1 && n <= this.choices.length) this.actions.evolve(this.choices[n - 1]!);
      const stat = STATS.find(([, , code]) => code === e.code);
      if (!this.statsPanel.hidden && this.statsPanel.classList.contains('has-points') && stat) this.actions.upgrade(stat[0]);
    });
  }

  /** Shows the panels that fit the player's numbers now; `me` is null while they are not playing. */
  update(me: MeAlive | null, world: World | null): void {
    const offerKey = me?.offer && world ? `${me.sp}:${me.offer.join(',')}:${me.stay}` : '';
    if (offerKey !== this.shownOffer) {
      this.shownOffer = offerKey;
      this.evolvePanel.hidden = !offerKey;
      if (offerKey) this.renderOffer(me!, world!);
    }
    // the stat bars show the whole time the player plays; they light up while there are points to spend
    const statsKey = me && world ? `${me.sp}:${me.stay}:${me.points}:${me.bite}:${me.ability}:${me.health}:${me.regen}:${me.speed}:${world.maxLevel}` : '';
    if (statsKey !== this.shownStats) {
      this.shownStats = statsKey;
      this.statsPanel.hidden = !statsKey;
      if (statsKey) this.renderStats(me!, world!);
    }
    this.statsPanel.classList.toggle('has-points', (me?.points ?? 0) > 0);
    this.statsPanel.classList.toggle('offering', !!offerKey);
  }

  private renderOffer(me: MeAlive, world: World): void {
    const here = world.species[me.sp]!;
    this.choices = me.stay ? [...me.offer!, -1] : [...me.offer!];
    const box = el('div', 'evolve-box');
    box.append(el('p', 'evolve-title', 'Ready to evolve! Pick a path'));
    const row = el('div', 'evolve-row');
    for (const [i, to] of this.choices.entries()) {
      const b = el('button', 'evolve-opt');
      b.type = 'button';
      if (to < 0) {
        b.classList.add('stay');
        b.append(icon(here, 52), el('b', '', `Stay ${here.name}`), el('small', '', '+1 stat point: bite, skill, max HP, regen or speed'), el('small', 'once', 'Once a tier'));
      } else {
        const sp = world.species[to]!;
        const habitat = el('small', 'habitat', `${HABITAT_LABEL[sp.habitat] ?? ''}${sp.fireproof ? ' · fireproof' : ''} · ${BIOME_NAME[sp.home]}${sp.tier >= world.mythicTier ? ` & ${BIOME_NAME.rift}` : ''}`);
        habitat.style.color = HABITAT_COLOR[sp.habitat] ?? '';
        b.append(icon(sp, 52), el('b', '', sp.name), habitat, el('small', 'hpatk', `HP ${sp.hp} · ATK ${sp.atk}`), el('small', '', `${sp.ability.name}: ${skillText(sp.ability)}`));
      }
      b.append(el('kbd', '', `${i + 1}`));
      b.addEventListener('click', () => {
        b.blur(); // so Space boosts rather than pressing it again
        this.actions.evolve(to);
      });
      row.append(b);
    }
    box.append(row);
    this.evolvePanel.replaceChildren(box);
  }

  /** The stat bars: a row a stat, its levels as lit segments, its key and a plus to spend a point on it. */
  private renderStats(me: MeAlive, world: World): void {
    const box = el('div', 'statbox');
    const head = el('div', 'stat-head');
    const earn = me.points > 0 ? `×${me.points}` : me.stay ? 'stay a tier to earn' : world.species[me.sp]!.next.length > 0 ? 'evolve to earn more' : 'none at the top';
    head.append(el('span', '', 'Upgrades'), el('span', 'pts', earn));
    box.append(head);
    for (const [stat, label, code, what, color] of STATS) {
      const lv = me[stat];
      const maxed = lv >= world.maxLevel;
      const row = el('button', 'stat-row');
      row.type = 'button';
      row.title = `${label}: ${what(world.bonus?.[stat] ?? 0)} a level`;
      row.style.setProperty('--c', color);
      row.disabled = maxed || me.points === 0;
      const bar = el('span', 'stat-bar');
      const segs = el('span', 'segs');
      for (let i = 0; i < world.maxLevel; i++) segs.append(el('i', i < lv ? 'on' : ''));
      bar.append(segs, el('span', 'stat-name', maxed ? `${label} · max` : label));
      row.append(bar, el('kbd', '', code.slice(3)), el('span', maxed ? 'stat-plus gone' : 'stat-plus', '+'));
      row.addEventListener('click', () => {
        row.blur();
        this.actions.upgrade(stat);
      });
      box.append(row);
    }
    this.statsPanel.replaceChildren(box);
  }
}
