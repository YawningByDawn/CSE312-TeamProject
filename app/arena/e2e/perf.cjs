// The frame's cost while playing, on the site as it runs in production (the Go app serving the game's build, its arena
// and bots): a logged-in player joins, steers its creature around a circle with the pointer and plays again when it dies. First the
// game's own page (no probe in it): every rAF callback timed, the interval between frames, the heap's growth in the
// callbacks and the gap between the socket's messages, over PLAY_MS, under a Chrome trace of every process (what ran in
// each long frame on the main thread, the GPU process and the compositors: e2e/lib/trace.cjs); then the server's tick
// (`/api/tick`, the last 256 ticks, the client still live). Then the profiled page (`?prof=1`) played the same way, for
// where the frame goes by function (its probes add their own time and allocation) over its last 240 frames, and each
// long frame of its PLAY_MS by function.
//   python tools/browser_job.py --build [OUT=<dir>] [TICK_RATE=n] [CROWD=n] [VIEW=<w>x<h>] [DPR=n] node e2e/perf.cjs
// VIEW is the page's size in CSS px (default 1600x900), DPR its device pixel ratio (default 1), PLAY_S the measured
// window's seconds (default 20).
// CROWD=n has the server bring n bots of every tier round the player each time it spawns, so the screen is full of
// outlined creatures (websocket `crowdNear`).
// Writes <OUT, default screenshots>/perf.json ({ game, server, vm, traced, ...the profiler's report }; server:
// `/api/tick`; vm: the VM's 1-minute load before the run and its CPUs' busy share over the traced window; traced: the
// trace's long frames and each thread's busy ms a frame by class; processes: each process's memory and its allocators, MB,
// from a detailed memory dump at the end of the measured window; procMem: the browser's processes' memory from /proc
// each second from the game's first frame), memory.json.gz (the dump, every allocator), perf.txt (the report's text and the traced spikes) and trace.json.gz (the trace, for Perfetto);
// prints a line each; exits 1 on a console error. tools/perf_pairs.py prices a change with it.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { launchBrowser, startSite, joinArena, collectConsole, ROOT } = require('./lib/browser.cjs');
const { memoryDump, spikesOf, spikesText, startTrace } = require('./lib/trace.cjs');

/** Every step's bound: a healthy page takes a few seconds for any of them, and a swamped one fails here, not at the hang cap. */
const BOUND_MS = 30000;
const within = (what, p) =>
  Promise.race([p, new Promise((_, no) => setTimeout(() => no(new Error(`${what}: not done in ${BOUND_MS} ms`)), BOUND_MS).unref())]);

/** The trace's categories: every thread's tasks, the main thread's by kind (script, GC, style, layout, paint), the GPU process, the compositors, the sync mark. */
const TRACE = ['toplevel', 'devtools.timeline', 'blink.user_timing', 'gpu', 'viz', 'cc', 'disabled-by-default-gpu.service'];
/** The user-timing mark that puts the page's clock on the trace's. */
const SYNC = 'gg-sync';

/** The game VM's CPU ticks so far (Linux, where every job runs): all CPUs' busy, stolen by its host and total, and each process's (name, ticks). */
function cpuTimes() {
  const [, ...t] = fs.readFileSync('/proc/stat', 'utf8').split('\n')[0].trim().split(/\s+/).map(Number);
  // user nice system idle iowait irq softirq steal
  const cpu = { busy: t[0] + t[1] + t[2] + t[5] + t[6], steal: t[7], all: t.slice(0, 8).reduce((s, v) => s + v, 0) };
  const procs = new Map();
  for (const pid of fs.readdirSync('/proc')) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const s = fs.readFileSync(`/proc/${pid}/stat`, 'utf8'), close = s.lastIndexOf(')');
      const f = s.slice(close + 2).split(' ');
      procs.set(pid, { name: s.slice(s.indexOf('(') + 1, close), ticks: Number(f[11]) + Number(f[12]) });
    } catch { /* gone since the listing */ }
  }
  return { cpu, procs };
}
/** Between two readings: the share of the VM's CPU time busy and stolen, %, and the processes that ran most, CPU ms by name. */
function cpuUse(a, b) {
  const all = Math.max(1, b.cpu.all - a.cpu.all), pct = (v) => Math.round((1000 * v) / all) / 10;
  const by = new Map(), tick = 1000 / 100; // USER_HZ
  for (const [pid, p] of b.procs) {
    const d = p.ticks - (a.procs.get(pid)?.ticks ?? 0);
    if (d > 0) by.set(p.name, (by.get(p.name) ?? 0) + d * tick);
  }
  return { cpuBusy: pct(b.cpu.busy - a.cpu.busy), cpuSteal: pct(b.cpu.steal - a.cpu.steal), cpus: os.cpus().length,
    procs: [...by].sort((x, y) => y[1] - x[1]).slice(0, 10) };
}

const OUT = path.join(ROOT, process.env.OUT || 'screenshots');
const [W, H] = (process.env.VIEW || '1600x900').split('x').map(Number), DPR = Number(process.env.DPR || 1);
const WARM_MS = 5000, PLAY_MS = Number(process.env.PLAY_S || 20) * 1000;
/** the pointer's circle round the screen's centre: its radius (px) and period (ms), so the creature keeps moving */
const R = 260, PERIOD_MS = 4000, STEP_MS = 50;
fs.mkdirSync(OUT, { recursive: true });

/** In the page before it boots: while `on`, each frame's rAF stamp, callback start and ms, its interval from the last, the heap's growth and when each socket message came and its length. */
function timeFrames() {
  const raf = window.requestAnimationFrame.bind(window), mem = performance.memory, MAX = 8192;
  const w = (window.__frames = { on: false, n: 0, last: -1, t: new Float64Array(MAX), c0: new Float64Array(MAX), cb: new Float64Array(MAX), iv: new Float64Array(MAX), bytes: 0, gcs: 0, msgs: [], msgBytes: 0 });
  const Socket = window.WebSocket;
  window.WebSocket = class extends Socket {
    constructor(...a) {
      super(...a);
      this.addEventListener('message', (e) => {
        if (!w.on) return;
        w.msgs.push(performance.now());
        w.msgBytes += e.data.length; // the JSON text's characters: its bytes, as the arena sends ASCII but for a player's name
      });
    }
  };
  window.requestAnimationFrame = (cb) => raf((t) => {
    if (!w.on || (t !== w.last && w.n === MAX)) return cb(t);
    const h0 = mem.usedJSHeapSize, t0 = performance.now();
    if (t !== w.last) {
      w.iv[w.n] = w.last < 0 ? 0 : t - w.last;
      w.t[w.n] = t;
      w.c0[w.n] = t0;
      w.cb[w.n] = 0;
      w.last = t;
      w.n++;
    }
    const i = w.n - 1;
    try { cb(t); } finally {
      w.cb[i] += performance.now() - t0;
      const d = mem.usedJSHeapSize - h0;
      if (d >= 0) w.bytes += d; else w.gcs++;
    }
  });
}

/**
 * The window's numbers: callback mean, p95, p99, worst and how many ran over a 60 Hz frame (16.7 ms); interval median,
 * mean, p95, p99 and how many ran over 20 ms (a dropped frame); the gap between socket messages, median, p95 and worst,
 * and how many outran the view's snapshot buffer (`starveMs`: the view draws that far behind the server); the bytes a
 * message and a second.
 */
function frameStats(starveMs) {
  const w = window.__frames;
  const sorted = (a) => Array.from(a).sort((x, y) => x - y);
  const cb = sorted(w.cb.subarray(0, w.n)), iv = sorted(w.iv.subarray(1, w.n)), gap = sorted(w.msgs.slice(1).map((t, i) => t - w.msgs[i]));
  const mean = (a) => a.reduce((t, v) => t + v, 0) / a.length, pct = (a, p) => a[Math.min(a.length - 1, Math.floor(a.length * p))];
  return { frames: w.n, cb: mean(cb), cbP95: pct(cb, 0.95), cbP99: pct(cb, 0.99), cbWorst: cb[cb.length - 1], cbLong: cb.filter((v) => v > 16.7).length,
    interval: pct(iv, 0.5), intervalMean: mean(iv), intervalP95: pct(iv, 0.95), intervalP99: pct(iv, 0.99), long: iv.filter((v) => v > 20).length,
    allocKB: w.bytes / 1024 / w.n, gcs: w.gcs,
    msgs: w.msgs.length, gap: pct(gap, 0.5), gapP95: pct(gap, 0.95), gapWorst: gap[gap.length - 1], starved: gap.filter((v) => v > starveMs).length,
    msgBytes: w.msgBytes / w.msgs.length, msgBytesPerSec: w.msgBytes / ((w.msgs[w.msgs.length - 1] - w.msgs[0]) / 1000) };
}

/** Each of the browser's processes' memory now, from /proc, MB: [{ type, pid, rss, pss, anon, priv }]. */
async function rollups(cdp) {
  const { processInfo } = await cdp.send('SystemInfo.getProcessInfo'), out = [];
  for (const { type, id } of processInfo) {
    let t;
    try { t = fs.readFileSync(`/proc/${id}/smaps_rollup`, 'utf8'); } catch { continue; } // gone since the listing
    const kb = (k) => Number(new RegExp(`^${k}:\\s+(\\d+)`, 'm').exec(t)?.[1] ?? 0) / 1024;
    out.push({ type, pid: id, rss: kb('Rss'), pss: kb('Pss'), anon: kb('Anonymous'), priv: kb('Private_Clean') + kb('Private_Dirty') });
  }
  return out;
}
/** The browser's processes' resident and proportional memory now, MB, summed by type (browser, renderer, GPU, ...). */
async function procMem(cdp) {
  const out = {};
  for (const p of await rollups(cdp)) {
    const o = (out[p.type] ??= { rssMB: 0, pssMB: 0 });
    o.rssMB += p.rss;
    o.pssMB += p.pss;
  }
  return out;
}

/** A picture's name by its size in px: the view canvas, each baked sheet and tile (their PNGs' headers), else unnamed. */
function namer(w, h) {
  const lists = new Map();
  for (const f of [...fs.readdirSync(path.join(ROOT, 'art')).map((n) => `art/${n}`), 'src/creatures/creatures.png']) {
    if (!f.endsWith('.png')) continue;
    const b = fs.readFileSync(path.join(ROOT, f)), k = `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`;
    lists.set(k, [...(lists.get(k) ?? []), path.basename(f, '.png')]);
  }
  const names = new Map([...lists].map(([k, l]) => [k, l.length > 2 ? `${l.length} pictures of ${k} (${l[0]}, ...)` : l.join(', ')]));
  return names.set(`${w}x${h}`, 'the view canvas');
}

/**
 * Every MB and ms of the measured window named, the rest `unattributed`: RAM by process (RSS from /proc: anonymous
 * memory as Chrome's heaps, the rest as shared memory and code), the GPU process's GPU memory (each shared image by the
 * picture of its size, Skia's cache by what made each resource, a mipmapped copy by the picture of its base size, the
 * display compositor's resources) and the frame's ms by thread and class. Returns { ram, gpuMemory, gpuMs, cpuMs, text }.
 */
function attribution(processes, procs, traced, frameMs, names) {
  const f = (v) => v.toFixed(1), text = [];
  const ram = {};
  text.push('RAM MB (RSS = heaps + unattributed anonymous + shared memory + code and files):');
  for (const [name, p] of Object.entries(processes)) {
    const pr = procs.find((x) => x.pid === p.pid);
    if (!pr) continue;
    const heaps = Object.fromEntries(['malloc', 'partition_alloc', 'blink_gc', 'v8', 'discardable'].map((k) => [k, p.roots[k] ?? 0]));
    const named = Object.values(heaps).reduce((a, b) => a + b, 0), mapped = pr.rss - pr.anon, shm = Math.min(p.roots.shared_memory ?? 0, mapped);
    ram[name] = { rss: pr.rss, private: pr.priv, footprint: p.footprintMB, ...heaps, unattributed: pr.anon - named, sharedMemory: shm, code: mapped - shm };
    text.push(`  ${name}: RSS ${f(pr.rss)}, private ${f(pr.priv)}, footprint ${f(p.footprintMB)} = ${Object.entries(heaps).map(([k, v]) => `${k} ${f(v)}`).join(', ')}, `
      + `unattributed ${f(pr.anon - named)}, shared memory ${f(shm)}, code and files ${f(mapped - shm)}`);
  }
  const gpu = Object.values(processes).find((p) => Object.keys(processes).find((k) => processes[k] === p).startsWith('GPU'));
  const gpuMemory = {};
  if (gpu) {
    const byMB = new Map([...names].map(([k, n]) => { const [w, h] = k.split('x').map(Number); return [w * h * 4 / 1048576, n]; }));
    const near = (mb) => [...byMB].find(([m]) => Math.abs(m - mb) < 0.03 * m)?.[1] ?? null;
    const add = (k, mb) => { gpuMemory[k] = (gpuMemory[k] ?? 0) + mb; };
    for (const [dims, mb] of gpu.images) add(`shared image: ${names.get(dims) ?? `canvas ${dims}`}`, mb);
    for (const [k, [, mb]] of Object.entries(gpu.skia)) {
      const [label, each] = [k.slice(0, k.lastIndexOf(' ')), Number(k.slice(k.lastIndexOf(' ') + 1))];
      add(label === 'CopyBaseMipMapToView' ? `skia: mipmapped copy of ${near(each * 0.75) ?? `a ${f(each * 0.75)} MB picture`}` : `skia: ${label}`, mb);
    }
    add('display compositor resources (cc/resource_memory)', gpu.allocators['cc/resource_memory'] ?? 0);
    const total = (gpu.allocators['gpu/shared_images'] ?? 0) + (gpu.roots.skia ?? 0) + (gpu.allocators['cc/resource_memory'] ?? 0);
    gpuMemory.unattributed = total - Object.values(gpuMemory).reduce((a, b) => a + b, 0);
    text.push(`GPU memory MB, the GPU process (${f(total)}: shared images, Skia's cache, the display compositor's):`,
      ...Object.entries(gpuMemory).sort((a, b) => b[1] - a[1]).map(([k, v]) => `  ${f(v).padStart(7)}  ${k}`));
  }
  const per = (role) => traced.threads[role] ?? { busyMsPerFrame: 0, classes: {} };
  const gpuMs = { ...per('gpu').classes, 'viz compositor': per('viz').busyMsPerFrame };
  const cpuMs = { ...Object.fromEntries(Object.entries(per('main').classes).map(([k, v]) => [`main: ${k}`, v])),
    'renderer compositor': per('compositor').busyMsPerFrame, 'gpu process main': per('gpu').busyMsPerFrame,
    'viz compositor': per('viz').busyMsPerFrame, 'browser main': per('browser').busyMsPerFrame };
  const line = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v.toFixed(3)}`).join(', ');
  const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);
  text.push(`GPU ms a frame (${f(sum(gpuMs))} of a ${frameMs.toFixed(2)} ms frame; CrGpuMain's own class 'gpu main other' is its work no class names): ${line(gpuMs)}`,
    `CPU ms a frame, every traced thread (${f(sum(cpuMs))}; the main thread's script by function is the profiler's, above): ${line(cpuMs)}`);
  return { ram, gpuMemory, gpuMs, cpuMs, text };
}

/** Steer for `ms`: the pointer round its circle every STEP_MS, Play again on a death; `sample` once a second. Returns the deaths. */
async function play(page, ms, sample) {
  let deaths = 0, last = Date.now();
  for (const t0 = Date.now(); Date.now() - t0 < ms;) {
    if (sample && Date.now() - last >= 1000) {
      last = Date.now();
      await sample();
    }
    const a = (2 * Math.PI * (Date.now() - t0)) / PERIOD_MS;
    await page.mouse.move(W / 2 + R * Math.cos(a), H / 2 + R * Math.sin(a));
    if (await page.isVisible('#dead')) {
      deaths++;
      await page.click('#again');
    }
    await page.waitForTimeout(STEP_MS);
  }
  return deaths;
}

(async () => {
  const vm = { load1Start: Math.round(os.loadavg()[0] * 100) / 100 };
  const srv = await startSite();
  const browser = await launchBrowser();
  const cdp = await browser.newBrowserCDPSession(), names = namer(W * DPR, H * DPR);
  const errors = [];
  const open = async (url, init) => {
    const page = await within('opening a page', browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: DPR }));
    if (init) await page.addInitScript(init);
    errors.push(collectConsole(page));
    await within('logging in', srv.login(page));
    await page.goto(`${srv.url}/${url}`, { timeout: BOUND_MS });
    await page.waitForFunction(() => window.__gg, null, { timeout: BOUND_MS });
    await joinArena(page, BOUND_MS);
    return page;
  };
  try {
    const plain = await open('', timeFrames);
    const tLoad = Date.now(), mem = [];
    const sample = async () => mem.push({ s: Math.round((Date.now() - tLoad) / 1000), ...(await procMem(cdp)) });
    await sample();
    await play(plain, WARM_MS, sample);
    const stopTrace = await within('starting the trace', startTrace(browser, TRACE));
    const cpu0 = cpuTimes();
    // the mark's time on the page's clock and on the wall clock (a stall that keeps the wall clock's phase is not the page's)
    const [syncMs, wallMs] = await plain.evaluate((m) => {
      window.__frames.on = true;
      const t = performance.mark(m).startTime, wall = Date.now();
      performance.clearMarks(m);
      return [t, wall];
    }, SYNC);
    const deaths = await play(plain, PLAY_MS, sample);
    const frames = await plain.evaluate(() => {
      const w = window.__frames;
      w.on = false;
      return { t: Array.from(w.t.subarray(0, w.n)), c0: Array.from(w.c0.subarray(0, w.n)), cb: Array.from(w.cb.subarray(0, w.n)) };
    });
    Object.assign(vm, cpuUse(cpu0, cpuTimes()));
    const gz = await within('ending the trace', stopTrace());
    fs.writeFileSync(path.join(OUT, 'trace.json.gz'), gz);
    const { processes, gz: memGz } = await within('the memory dump', memoryDump(browser));
    fs.writeFileSync(path.join(OUT, 'memory.json.gz'), memGz);
    const procs = await rollups(cdp);
    const parsed = JSON.parse(zlib.gunzipSync(gz).toString());
    const traced = spikesOf(Array.isArray(parsed) ? parsed : parsed.traceEvents, frames, syncMs, { sync: SYNC, wallMs });
    const res = await fetch(`${srv.url}/api/tick`);
    if (!res.ok) throw new Error(`/api/tick answered ${res.status}`);
    const server = await res.json();
    // how far behind the server the view draws (src/view.ts, `rt`): a gap longer than that leaves it no snapshot ahead
    const game = { ...(await plain.evaluate(frameStats, (1.2 / server.rate + 0.03) * 1000)), deaths };
    const attributed = attribution(processes, procs, traced, game.intervalMean, names);
    console.log(attributed.text.join('\n'));
    await plain.close();
    console.log(`game  ${game.frames} frames: cb ${game.cb.toFixed(3)} ms (p95 ${game.cbP95.toFixed(3)}, p99 ${game.cbP99.toFixed(3)}, worst ${game.cbWorst.toFixed(2)}, `
      + `${game.cbLong} over 16.7 ms), interval ${game.interval.toFixed(2)} ms (mean ${game.intervalMean.toFixed(2)}, p95 ${game.intervalP95.toFixed(2)}, `
      + `p99 ${game.intervalP99.toFixed(2)}, ${game.long} over 20 ms), alloc ${game.allocKB.toFixed(1)} KB/f, ${game.gcs} GCs, ${deaths} deaths`);
    console.log(`net   ${game.msgs} messages: gap ${game.gap.toFixed(1)} ms (p95 ${game.gapP95.toFixed(1)}, worst ${game.gapWorst.toFixed(1)}), ${game.starved} outran the buffer, `
      + `${game.msgBytes.toFixed(0)} B a message, ${(game.msgBytesPerSec / 1024).toFixed(1)} KB/s`);
    const t = server.tick;
    console.log(`tick  ${server.ticks} ticks at ${server.rate} Hz: p50 ${t.p50.toFixed(3)} ms, p95 ${t.p95.toFixed(3)}, max ${t.max.toFixed(3)}; `
      + Object.entries(server.phases).map(([k, v]) => `${k} ${v.p50.toFixed(3)}`).join(', '));

    const s = traced;
    console.log(`spike ${s.spikes.length} long windows (callback over 4 ms, interval over 20 ms), ${s.ms.toFixed(1)} ms, ${s.attributed.toFixed(1)}% attributed: `
      + Object.entries(s.classes).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(', ')
      + `; busy ms/f ${Object.entries(s.threads).map(([k, v]) => `${k} ${v.busyMsPerFrame.toFixed(2)}`).join(', ')}; VM CPU busy ${vm.cpuBusy}% of ${vm.cpus}, stolen ${vm.cpuSteal}%; `
      + vm.procs.map(([k, v]) => `${k} ${Math.round(v)}`).join(', ') + ' CPU ms');
    const at = (s) => mem.reduce((b, m) => (Math.abs(m.s - s) < Math.abs(b.s - s) ? m : b));
    console.log(`proc  RSS (PSS) MB: ` + [0, 20, 60].map((s) => at(s)).map((m) => `at ${m.s} s `
      + Object.entries(m).filter(([k]) => k !== 's').map(([k, v]) => `${k} ${v.rssMB.toFixed(0)} (${v.pssMB.toFixed(0)})`).join(', ')).join('; '));
    console.log(`mem   ${W}x${H} at DPR ${DPR}: ` + Object.entries(processes).map(([k, v]) => `${k} ${v.footprintMB.toFixed(1)} MB footprint (`
      + Object.entries(v.allocators).filter(([a]) => !a.includes('/')).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([a, mb]) => `${a} ${mb.toFixed(1)}`).join(', ') + ')').join('; '));

    const prof = await open('?prof=1');
    await play(prof, WARM_MS);
    const since = await prof.evaluate(() => window.__gg.prof().closed);
    await play(prof, PLAY_MS);
    const r = await prof.evaluate((n) => window.__gg.prof(n), since);
    const txt = await prof.evaluate((n) => window.__gg.profText(n), since);
    await prof.close();
    fs.writeFileSync(path.join(OUT, 'perf.json'), JSON.stringify({ view: { w: W, h: H, dpr: DPR }, game, server, vm, traced, processes, procMem: mem, attributed: { ...attributed, text: undefined }, ...r }, null, 1));
    fs.writeFileSync(path.join(OUT, 'perf.txt'), `${attributed.text.join('\n')}\n\n${txt}\n\n${spikesText(traced).join('\n')}\n`);
    const p = r.spikes;
    console.log(`prof  ${p.long} long frames in ${p.frames}, ${p.ms.toFixed(1)} ms, functions name ${p.attributed.toFixed(1)}% of their callbacks, ${p.gcs} with a GC; `
      + Object.entries(p.classes).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(', ') + '; top: '
      + p.functions.slice(0, 4).map(([k, v]) => `${k} ${v.toFixed(1)}`).join(', '));
    const f = r.frame;
    console.log(`prof  ${r.frames} frames: cb ${f.cb.toFixed(2)} ms (p95 ${f.cbP95.toFixed(2)}, worst ${f.cbWorst.toFixed(2)}), `
      + `interval ${f.interval.toFixed(2)} ms, draws ${f.draws.toFixed(1)}/f, named ${f.attributed.toFixed(1)}%, probes ${f.probes.toFixed(2)} ms, `
      + `alloc ${f.allocKB === null ? '-' : f.allocKB.toFixed(1)} KB/f, heap ${r.memory.heapMB.toFixed(1)} MB; top: `
      + r.functions.slice(0, 3).map((x) => `${x.name} ${x.ms.toFixed(3)}`).join(', '));
  } finally {
    await within('closing the browser', browser.close()).finally(() => srv.stop());
  }
  const bad = errors.flat();
  if (bad.length) {
    console.error(bad.join('\n'));
    process.exit(1);
  }
})().catch((e) => { console.error(e); process.exit(1); });
