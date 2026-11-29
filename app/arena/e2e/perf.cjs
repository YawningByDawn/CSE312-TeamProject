// The frame's cost while playing, on the site as it runs in production (the Go app serving the game's build, its arena
// and bots): a logged-in player joins, steers its creature around a circle with the pointer and plays again when it dies. First the
// game's own page (no probe in it): every rAF callback timed, the interval between frames and the heap's growth in the
// callbacks, over PLAY_MS; then the server's tick (`/api/tick`, the last 256 ticks, the client still live). Then the
// profiled page (`?prof=1`) played the same way, for where the frame goes by function (its probes add their own time and
// allocation) over its last 240 frames.
//   python tools/browser_job.py --build [OUT=<dir>] [TICK_RATE=n] node e2e/perf.cjs
// Writes <OUT, default screenshots>/perf.json ({ game, server, vm, ...the profiler's report }; server: `/api/tick`; vm: the VM's 1-minute load
// before the run) and perf.txt (the report's text); prints a line each; exits 1 on a console error. tools/perf_pairs.py
// prices a change with it.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { launchBrowser, startSite, joinArena, collectConsole, ROOT } = require('./lib/browser.cjs');

const OUT = path.join(ROOT, process.env.OUT || 'screenshots');
const W = 1600, H = 900;
const WARM_MS = 5000, PLAY_MS = 20000;
/** the pointer's circle round the screen's centre: its radius (px) and period (ms), so the creature keeps moving */
const R = 260, PERIOD_MS = 4000, STEP_MS = 50;
fs.mkdirSync(OUT, { recursive: true });

/** In the page before it boots: while `on`, each frame's rAF callback ms, its interval from the last and the heap's growth. */
function timeFrames() {
  const raf = window.requestAnimationFrame.bind(window), mem = performance.memory, MAX = 8192;
  const w = (window.__frames = { on: false, n: 0, last: -1, cb: new Float64Array(MAX), iv: new Float64Array(MAX), bytes: 0, gcs: 0 });
  window.requestAnimationFrame = (cb) => raf((t) => {
    if (!w.on || (t !== w.last && w.n === MAX)) return cb(t);
    if (t !== w.last) {
      w.iv[w.n] = w.last < 0 ? 0 : t - w.last;
      w.cb[w.n] = 0;
      w.last = t;
      w.n++;
    }
    const i = w.n - 1, h0 = mem.usedJSHeapSize, t0 = performance.now();
    try { cb(t); } finally {
      w.cb[i] += performance.now() - t0;
      const d = mem.usedJSHeapSize - h0;
      if (d >= 0) w.bytes += d; else w.gcs++;
    }
  });
}

/** The window's numbers: callback mean, p95 and worst; interval median, mean, p95 and how many ran over 20 ms. */
function frameStats() {
  const w = window.__frames;
  const sorted = (a) => Array.from(a).sort((x, y) => x - y);
  const cb = sorted(w.cb.subarray(0, w.n)), iv = sorted(w.iv.subarray(1, w.n));
  const mean = (a) => a.reduce((t, v) => t + v, 0) / a.length, pct = (a, p) => a[Math.min(a.length - 1, Math.floor(a.length * p))];
  return { frames: w.n, cb: mean(cb), cbP95: pct(cb, 0.95), cbWorst: cb[cb.length - 1], interval: pct(iv, 0.5),
    intervalMean: mean(iv), intervalP95: pct(iv, 0.95), long: iv.filter((v) => v > 20).length,
    allocKB: w.bytes / 1024 / w.n, gcs: w.gcs };
}

/** Steer for `ms`: the pointer round its circle every STEP_MS, Play again on a death. Returns the deaths. */
async function play(page, ms) {
  let deaths = 0;
  for (const t0 = Date.now(); Date.now() - t0 < ms;) {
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
  const errors = [];
  const open = async (url, init) => {
    const page = await browser.newPage({ viewport: { width: W, height: H } });
    if (init) await page.addInitScript(init);
    errors.push(collectConsole(page));
    await srv.login(page);
    await page.goto(`${srv.url}/${url}`, { timeout: 120000 });
    await page.waitForFunction(() => window.__gg, null, { timeout: 120000 });
    await joinArena(page);
    return page;
  };
  try {
    const plain = await open('', timeFrames);
    await play(plain, WARM_MS);
    await plain.evaluate(() => { window.__frames.on = true; });
    const deaths = await play(plain, PLAY_MS);
    await plain.evaluate(() => { window.__frames.on = false; });
    const game = { ...(await plain.evaluate(frameStats)), deaths };
    const res = await fetch(`${srv.url}/api/tick`);
    if (!res.ok) throw new Error(`/api/tick answered ${res.status}`);
    const server = await res.json();
    await plain.close();
    console.log(`game  ${game.frames} frames: cb ${game.cb.toFixed(3)} ms (p95 ${game.cbP95.toFixed(3)}, worst ${game.cbWorst.toFixed(2)}), `
      + `interval ${game.interval.toFixed(2)} ms (mean ${game.intervalMean.toFixed(2)}, p95 ${game.intervalP95.toFixed(2)}, ${game.long} over 20 ms), `
      + `alloc ${game.allocKB.toFixed(1)} KB/f, ${game.gcs} GCs, ${deaths} deaths`);
    const t = server.tick;
    console.log(`tick  ${server.ticks} ticks at ${server.rate} Hz: p50 ${t.p50.toFixed(3)} ms, p95 ${t.p95.toFixed(3)}, max ${t.max.toFixed(3)}; `
      + Object.entries(server.phases).map(([k, v]) => `${k} ${v.p50.toFixed(3)}`).join(', '));

    const prof = await open('?prof=1');
    await play(prof, WARM_MS + PLAY_MS);
    const r = await prof.evaluate(() => window.__gg.prof());
    const txt = await prof.evaluate(() => window.__gg.profText());
    await prof.close();
    fs.writeFileSync(path.join(OUT, 'perf.json'), JSON.stringify({ game, server, vm, ...r }, null, 1));
    fs.writeFileSync(path.join(OUT, 'perf.txt'), txt);
    const f = r.frame;
    console.log(`prof  ${r.frames} frames: cb ${f.cb.toFixed(2)} ms (p95 ${f.cbP95.toFixed(2)}, worst ${f.cbWorst.toFixed(2)}), `
      + `interval ${f.interval.toFixed(2)} ms, draws ${f.draws.toFixed(1)}/f, named ${f.attributed.toFixed(1)}%, probes ${f.probes.toFixed(2)} ms, `
      + `alloc ${f.allocKB === null ? '-' : f.allocKB.toFixed(1)} KB/f, heap ${r.memory.heapMB.toFixed(1)} MB; top: `
      + r.functions.slice(0, 3).map((x) => `${x.name} ${x.ms.toFixed(3)}`).join(', '));
  } finally {
    await browser.close();
    await srv.stop();
  }
  const bad = errors.flat();
  if (bad.length) {
    console.error(bad.join('\n'));
    process.exit(1);
  }
})().catch((e) => { console.error(e); process.exit(1); });
