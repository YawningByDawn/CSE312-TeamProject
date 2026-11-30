import { canvases } from './canvas';
import { KINDS, LONG_CB, LONG_IV, N, SOURCES, SPIKES, count, frame, frames, heapExact, idle, nameOf, spikeCount, spikes, type Node, type Spike } from './probe';

// The report over the window's frames: times from the timed frames, bytes from the heap frames, counts from all.

/** The server's update: the probe whose subtree is one message from the arena (src/net.ts `Net.receive`). */
const TICK = 'Net.receive (';

export interface ProfRow {
  name: string; ms: number; worst: number; pct: number; calls: number; kb: number | null; draws: number;
}

export interface ProfReport {
  frames: number; timer: number; heapExact: boolean;
  frame: {
    cb: number; cbP95: number; cbWorst: number; interval: number; dropped: number; probes: number;
    unattributed: number; attributed: number; calls: number; draws: number; allocKB: number | null; gcs: number;
  };
  memory: { heapMB: number; domNodes: number; canvases: number; canvasMB: number; canvasSizes: string[] };
  /** Canvas calls a frame: all, the most in one frame, by kind, and by source (each by kind). */
  census: { calls: number; worst: number; kinds: Record<string, number>; sources: { src: string; calls: number; kinds: Record<string, number> }[] };
  tick: { perFrame: number; ms: number; rows: ProfRow[] };
  functions: ProfRow[];
  between: ProfRow[];
  tree: { depth: number; name: string; ms: number; calls: number }[];
  closed: number;
  spikes: Spikes;
}

/**
 * The long frames since the frame the report was asked from (LONG_CB, LONG_IV): each with its own causes, most first.
 * A long frame's time is its interval to the next frame when that is long, else its callback; `classes` splits it: the
 * callback's named functions, the callback outside every probe, the probes, the named work between it and the next
 * frame, and the rest of the interval, where no script of the page ran (the browser: GC, style, paint, the GPU, the
 * VM; e2e/perf.cjs's trace names it). `attributed`: the share of the long callbacks' own ms the functions name.
 */
export interface Spikes {
  /** `dropped`: the ring was full, so long frames older than its SPIKES were let go. */
  frames: number; long: number; dropped: boolean; gcs: number; ms: number; attributed: number;
  classes: Record<'named' | 'outside' | 'probes' | 'between' | 'browser', number>;
  functions: [string, number][]; between: [string, number][];
  list: Spike[];
}

function spikesSince(since: number): Spikes {
  const list: Spike[] = [];
  for (const s of spikes) if (s.frame >= since) list.push(s);
  list.sort((a, b) => a.frame - b.frame);
  const classes = { named: 0, outside: 0, probes: 0, between: 0, browser: 0 };
  const fns = new Map<string, number>(), btw = new Map<string, number>();
  let work = 0, named = 0;
  for (const s of list) {
    const n = s.fns.reduce((t, x) => t + x[1], 0), b = s.between.reduce((t, x) => t + x[1], 0);
    work += s.work; named += n;
    classes.named += n; classes.outside += s.outside;
    for (const [k, v] of s.fns) fns.set(k, (fns.get(k) ?? 0) + v);
    if (s.after <= LONG_IV) continue;
    classes.probes += s.probes; classes.between += b;
    classes.browser += Math.max(0, s.after - s.work - s.probes - b);
    for (const [k, v] of s.between) btw.set(k, (btw.get(k) ?? 0) + v);
  }
  const top = (m: Map<string, number>, n: number): [string, number][] => [...m].sort((a, b) => b[1] - a[1]).slice(0, n);
  return {
    frames: count - since, long: list.length, dropped: spikeCount > SPIKES && list.length === SPIKES,
    gcs: list.filter((s) => s.gc).length, ms: Object.values(classes).reduce((t, v) => t + v, 0),
    attributed: work > 0 ? (100 * named) / work : 100, classes, functions: top(fns, 20), between: top(btw, 10),
    list: list.map((s) => ({ ...s, fns: s.fns.slice(0, 6), between: s.between.slice(0, 4) })),
  };
}

interface Sum {
  /** ms and calls in timed frames; bytes and calls in heap frames; calls and draws in all. */
  self: number; callsT: number; alloc: number; callsA: number; calls: number; draws: number;
  /** self ms by ring slot, for the worst frame */
  worst: Float64Array;
}
const sum = (): Sum => ({ self: 0, callsT: 0, alloc: 0, callsA: 0, calls: 0, draws: 0, worst: new Float64Array(N) });
/** What a sum is divided by: timed frames (or ticks), heap frames, all. */
interface Per { t: number; a: number; all: number }

/** Add `n`'s own window (not its kids') to `into`. */
function add(into: Sum, n: Node, slots: number[]): Sum {
  for (const s of slots) {
    if (n.at[s] !== frames.at[s]) continue;
    const c = n.hCalls[s]!;
    into.calls += c; into.draws += n.hDraws[s]!;
    if (frames.heap[s]) { into.alloc += n.hAlloc[s]!; into.callsA += c; } else {
      into.self += n.hSelf[s]!;
      into.callsT += c;
      into.worst[s] = into.worst[s]! + n.hSelf[s]!;
    }
  }
  return into;
}

function merge(into: Sum, s: Sum): void {
  into.self += s.self; into.callsT += s.callsT; into.alloc += s.alloc; into.callsA += s.callsA; into.calls += s.calls;
  into.draws += s.draws;
  for (let i = 0; i < N; i++) into.worst[i] = into.worst[i]! + s.worst[i]!;
}

/** Every node under `root`, depth first. */
function each(root: Node, f: (n: Node) => void): void {
  for (const k of root.kids.values()) { f(k); each(k, f); }
}

/** The probed functions under `root`, by name, each path's window added. */
function group(root: Node, slots: number[]): Map<string, Sum> {
  const by = new Map<string, Sum>();
  each(root, (n) => {
    if (n.fn < 0) return;
    const k = nameOf(n);
    let s = by.get(k);
    if (!s) by.set(k, (s = sum()));
    add(s, n, slots);
  });
  return by;
}

function rows(by: Map<string, Sum>, per: Per, cb: number): ProfRow[] {
  const out: ProfRow[] = [];
  for (const [name, s] of by) {
    if (s.calls === 0) continue;
    const ms = per.t ? s.self / per.t : 0;
    out.push({
      name, ms, worst: Math.max(...s.worst), pct: cb > 0 ? (100 * ms) / cb : 0, calls: s.calls / per.all,
      kb: heapExact && per.a ? s.alloc / per.a / 1024 : null, draws: s.draws / per.all,
    });
  }
  return out.sort((a, b) => b.ms - a.ms || b.calls - a.calls);
}

/** Inclusive ms of `n` per timed frame. */
function inclusive(n: Node, slots: number[]): number {
  let t = add(sum(), n, slots).self;
  for (const k of n.kids.values()) t += inclusive(k, slots);
  return t;
}

/** The census over the window's frames: calls a frame by kind and by source; `redundant` and `offscreen` count others again. */
function censusOf(slots: number[]): ProfReport['census'] {
  const S = SOURCES.length, K = KINDS.length, n = Math.max(1, slots.length);
  const sum = new Float64Array(S * K);
  let worst = 0;
  for (const s of slots) {
    let calls = 0;
    for (let i = 0; i < S * K; i++) {
      const v = frames.census[s * S * K + i]!;
      sum[i] = sum[i]! + v;
      if (i % K < KINDS.indexOf('redundant')) calls += v;
    }
    worst = Math.max(worst, calls);
  }
  const kindsOf = (src: number | null): Record<string, number> => {
    const out: Record<string, number> = {};
    KINDS.forEach((k, j) => {
      let v = 0;
      for (let i = 0; i < S; i++) if (src === null || src === i) v += sum[i * K + j]!;
      out[k] = v / n;
    });
    return out;
  };
  const own = (k: Record<string, number>): number => KINDS.slice(0, KINDS.indexOf('redundant')).reduce((t, x) => t + k[x]!, 0);
  const kinds = kindsOf(null);
  const sources = SOURCES.map((src, i) => {
    const k = kindsOf(i);
    return { src, calls: own(k), kinds: k };
  }).filter((x) => x.calls > 0).sort((a, b) => b.calls - a.calls);
  return { calls: own(kinds), worst, kinds, sources };
}

let resolution = 0;
/** The clock's step, measured once at install. */
export const setResolution = (ms: number): void => { resolution = ms; };

/** The report; its `spikes` are the long frames from frame `since` (`closed` is the next frame's number). */
export function report(since = 0): ProfReport {
  const slots: number[] = [];
  for (let s = 0; s < N; s++) if (frames.at[s]! >= 0) slots.push(s);
  const timed = slots.filter((s) => !frames.heap[s]);
  const heaped = slots.filter((s) => frames.heap[s]);
  const per: Per = { t: timed.length, a: heaped.length, all: Math.max(1, slots.length) };
  const meanT = (a: Float32Array): number => (timed.length ? timed.reduce((t, s) => t + a[s]!, 0) / timed.length : 0);
  const cbs = timed.map((s) => frames.cb[s]!).sort((a, b) => a - b);
  // a timed frame's interval counts when the frame before it was timed too
  const ivs = timed.filter((s) => {
    const p = (s + N - 1) % N;
    return frames.at[p] === frames.at[s]! - 1 && !frames.heap[p] && frames.interval[s]! > 0;
  }).map((s) => frames.interval[s]!).sort((a, b) => a - b);
  const iv = ivs.length ? ivs[ivs.length >> 1]! : 0;
  const cb = meanT(frames.cb), probes = meanT(frames.probes);

  const unatt = sum();
  for (const seg of frame.kids.values()) add(unatt, seg, slots);
  const fns = group(frame, slots);
  const tot = sum();
  for (const s of fns.values()) merge(tot, s);
  merge(tot, unatt);

  // the server's updates: every `Net.receive` path's subtree, per message; they arrive between frames
  const tick = new Map<string, Sum>();
  const steps = sum();
  each(idle, (n) => {
    if (n.fn < 0 || !nameOf(n).startsWith(TICK)) return;
    const own = add(sum(), n, slots);
    merge(steps, own);
    const within = group(n, slots);
    within.set(nameOf(n), own);
    for (const [k, s] of within) {
      const t = tick.get(k) ?? sum();
      merge(t, s);
      tick.set(k, t);
    }
  });
  let tickMs = 0;
  for (const s of tick.values()) tickMs += s.self;

  const tree: ProfReport['tree'] = [];
  const walk = (n: Node, depth: number): void => {
    const kids = [...n.kids.values()].map((k) => ({ k, ms: inclusive(k, timed) / Math.max(1, per.t) })).sort((a, b) => b.ms - a.ms);
    for (const { k, ms } of kids) {
      if (ms < Math.max(0.005, cb * 0.005) || tree.length >= 80) continue;
      tree.push({ depth, name: nameOf(k), ms, calls: add(sum(), k, slots).calls / per.all });
      walk(k, depth + 1);
    }
  };
  walk(frame, 0);

  const work = cb - probes;
  const cvs = canvases();
  const last = (count - 1 + N) % N;
  return {
    frames: slots.length, timer: resolution, heapExact,
    frame: {
      cb, cbP95: cbs.length ? cbs[Math.floor(cbs.length * 0.95)]! : 0, cbWorst: cbs.length ? cbs[cbs.length - 1]! : 0,
      interval: iv, dropped: ivs.filter((v) => v > Math.max(20, iv * 1.5)).length, probes,
      unattributed: per.t ? unatt.self / per.t : 0,
      attributed: work > 0 && per.t ? (100 * (tot.self - unatt.self)) / per.t / work : 100,
      calls: tot.calls / per.all, draws: tot.draws / per.all,
      allocKB: heapExact && per.a ? tot.alloc / per.a / 1024 : null, gcs: heaped.reduce((t, s) => t + frames.gcs[s]!, 0),
    },
    memory: { heapMB: frames.heapMB[last]!, domNodes: document.getElementsByTagName('*').length, canvases: cvs.n, canvasMB: cvs.mb, canvasSizes: cvs.sizes },
    census: censusOf(slots),
    tick: {
      perFrame: steps.calls / per.all, ms: steps.callsT ? tickMs / steps.callsT : 0,
      rows: rows(tick, { t: steps.callsT, a: steps.callsA, all: Math.max(1, steps.calls) }, 0).map((r) => ({ ...r, worst: 0 })),
    },
    functions: rows(fns, per, cb),
    between: rows(group(idle, slots), per, cb),
    tree,
    closed: count,
    spikes: spikesSince(since),
  };
}

const f = (v: number, d = 2): string => v.toFixed(d);
const line = (r: ProfRow): string =>
  `  ${f(r.ms, 3).padStart(8)} ${f(r.pct, 1).padStart(5)}% ${f(r.worst, 2).padStart(7)} ${f(r.calls, 1).padStart(9)} ${(r.kb === null ? '-' : f(r.kb, 1)).padStart(8)} ${f(r.draws, 1).padStart(6)}  ${r.name}`;
const head = '        ms     %   worst  calls/f     KB/f  draws  function (file:line)';

/** The report as text: what Copy report gives. */
export function text(r: ProfReport = report()): string {
  const x = r.frame;
  return [
    `GOBBLE GROVE profiler - ${r.frames} frames, ${location.pathname}${location.search}, ${new Date().toISOString()}`,
    `clock step ${f(r.timer, 3)} ms; heap ${r.heapExact ? 'exact: every other 30 frames read it (bytes), the rest are timed' : 'not exact: allocation not measured'}`,
    `frame: callback ${f(x.cb)} ms (p95 ${f(x.cbP95)}, worst ${f(x.cbWorst)}), interval ${f(x.interval, 1)} ms, ${x.dropped} long intervals`,
    `  named functions ${f(x.attributed, 1)}% of the callback without probes; unattributed ${f(x.unattributed, 3)} ms; probes ${f(x.probes)} ms (the profiler's own cost)`,
    `  ${f(x.calls, 0)} calls/f, ${x.allocKB === null ? '-' : f(x.allocKB, 1)} KB/f allocated, ${x.gcs} GCs in the heap frames`,
    `canvas: ${f(x.draws, 1)} draw calls/f`,
    `memory: heap ${f(r.memory.heapMB, 1)} MB, ${r.memory.domNodes} DOM nodes, ${r.memory.canvases} canvases and bitmaps alive, ${f(r.memory.canvasMB, 1)} MB backing: ${r.memory.canvasSizes.join(', ')} (px, MB)`,
    `census: ${f(r.census.calls, 0)} canvas calls/f (worst frame ${r.census.worst}); `
      + KINDS.map((k) => `${k} ${f(r.census.kinds[k]!, 1)}`).join(', '),
    ...r.census.sources.map((x) => `  ${f(x.calls, 1).padStart(8)}  ${x.src.padEnd(10)} ` + KINDS.filter((k) => x.kinds[k]! > 0).map((k) => `${k} ${f(x.kinds[k]!, 1)}`).join(', ')),
    `net: ${f(r.tick.perFrame)} server messages/f, ${f(r.tick.ms, 3)} ms a message`,
    '', 'FUNCTIONS per frame, by self time', head, ...r.functions.map(line),
    '', 'SERVER MESSAGE per message', head, ...r.tick.rows.map(line),
    '', 'BETWEEN FRAMES per frame', head, ...r.between.map(line),
    '', 'CALL TREE inclusive ms per frame',
    ...r.tree.map((t) => `  ${f(t.ms, 3).padStart(8)} ${f(t.calls, 1).padStart(9)}  ${'  '.repeat(t.depth)}${t.name}`),
    '', ...spikesText(r.spikes),
  ].join('\n');
}

const fnList = (l: [string, number][]): string => l.map(([k, v]) => `${k.replace(/ \(.*\)$/, '')} ${f(v)}`).join(', ');

/** The SPIKES section: the long frames, their causes by class and by function, then each long frame. */
function spikesText(s: Spikes): string[] {
  const c = s.classes;
  return [
    `SPIKES ${s.long} long frames (callback over ${LONG_CB} ms or the interval after it over ${LONG_IV} ms) in ${s.frames} frames, the timed ones only${s.dropped ? ', the oldest dropped' : ''}; `
      + `${s.gcs} with a GC since the frame before; the functions name ${f(s.attributed, 1)}% of their callbacks`,
    `  ${f(s.ms, 1)} ms: callback named ${f(c.named, 1)}, callback outside probes ${f(c.outside, 1)}, probes ${f(c.probes, 1)}, `
      + `between frames named ${f(c.between, 1)}, no page script (browser, GPU, VM: the trace) ${f(c.browser, 1)}`,
    `  by function (callbacks): ${fnList(s.functions.slice(0, 10))}`,
    `  between frames: ${fnList(s.between)}`,
    '   frame    work   after  gc  calls draws  top functions | between frames',
    ...s.list.map((x) => `  ${String(x.frame).padStart(6)} ${f(x.work).padStart(7)} ${f(x.after, 1).padStart(7)}  ${x.gc ? 'gc' : '  '} `
      + `${String(x.calls).padStart(6)} ${String(x.draws).padStart(5)}  ${fnList(x.fns)}${x.between.length ? ' | ' + fnList(x.between) : ''}`),
  ];
}
