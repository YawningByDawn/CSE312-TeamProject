// What ran in each long frame, from a Chrome trace of the page (e2e/perf.cjs records it): the renderer's main thread by
// class (script by what invoked it, GC, style and layout, the canvas's flush to the GPU process, paint and commit, image
// decode), the renderer's compositor thread, the GPU process's main thread by class (pipeline compiles, texture
// uploads, the canvas's raster, the display frame; CrGpuMain busy is the CPU time it spends issuing the GPU's work, a
// proxy for the GPU, not the GPU's own execution time), the GPU process's display compositor (VizCompositorThread) and the browser's main
// thread. Every instant of a window goes to one cause: the main thread's class when it is busy, else the first busy
// thread in THREADS order, else `unattributed`: no traced thread ran then (the frame source waited, or the VM did not
// schedule the browser). A window in which the machine itself ran slow goes to MACHINE whole (REF, below).
// memoryDump: every process's memory and its allocators from one detailed memory dump.
const zlib = require('node:zlib');

/** The traced threads in the order an instant goes to them: [role, process's main-thread name, thread name]. */
const THREADS = [['main', 'CrRendererMain'], ['gpu', 'CrGpuMain'], ['viz', 'VizCompositorThread'], ['compositor', 'Compositor'], ['browser', 'CrBrowserMain']];
/** The cause classes of the threads without classes of their own. */
const THREAD_CLASS = { viz: 'viz compositor', compositor: 'renderer compositor', browser: 'browser main' };
const UNATTRIBUTED = 'unattributed (no traced thread busy)';
/**
 * The machine's own pace: the display compositor's begin-frame tick, the same small work every vsync in the GPU
 * process. A long window where it ran STALL times its median or more is a machine stall: work of fixed cost ran that
 * much slower on threads the frame does not touch, so the window goes to MACHINE whole (its threads' busy ms and
 * events are kept): the VM or its host ran slow, not the page's code.
 */
const REF = 'DelayBasedBeginFrameSource::OnTimerTick';
const STALL = 3;
const MACHINE = 'machine stall (VM or host: fixed work ran slow on every thread)';
/** A bin of a window, ms. */
const BIN = 0.05;

/** A thread's cause classes by event name, each with its rank: an event inside another takes the instant only at a higher rank. */
const CLASSES = {
  main: [
    [/GC|^ThreadState::|^CppGC/, 'gc', 5],
    [/^(UpdateLayoutTree|Layout|RecalculateStyles|InvalidateLayout|UpdateLayerTree|HitTest)$/, 'style/layout', 4],
    [/Decode|^ImageDecodeTask/, 'image decode', 4],
    // the 2D canvas's recorded calls sent to the GPU process
    [/^(RasterImplementation::|CommandBuffer::OrderingBarrier|CommandBufferProxyImpl::|GpuChannel::Flush|CommandBufferHelper::)/, 'canvas flush to the GPU process', 3],
    [/^(Paint|PrePaint|Layerize|ProxyMain::BeginMainFrame::commit|Commit|CompositeLayers|UpdateLayer|PaintImage|PaintSetup)/, 'paint/commit', 3],
    [/^FireAnimationFrame$/, 'script rAF', 2],
    [/^TimerFire$/, 'script timer', 2],
    [/^EventDispatch$/, 'script event', 2],
    [/^(FunctionCall|EvaluateScript|v8\.|V8\.|RunMicrotasks)/, 'script other', 1],
  ],
  gpu: [
    [/VulkanCreateGraphicsPipelines|GpuPersistentCache|ShaderCache|PipelineState|Compile/, 'gpu: pipeline compile', 4],
    [/TexSubImage|TexImage|WritePixels|Upload|CopySubTexture|CreateSharedImage|SharedImageStub::OnCreate|Mipmap/i, 'gpu: texture create/upload', 3],
    [/^RasterDecoderImpl::/, 'gpu: canvas raster', 2],
    [/SkiaOutputSurface|SkiaRenderer|Display::|DrawAndSwap|SwapBuffers/, 'gpu: display frame', 2],
  ],
};
const OTHER = { main: 'main other', gpu: 'gpu main other (CrGpuMain busy)' };

function classOf(role, e) {
  for (const [re, cls, rank] of CLASSES[role] ?? []) if (re.test(e.name)) return [cls === 'script event' && e.args?.data?.type === 'message' ? 'script message' : cls, rank];
  return [OTHER[role] ?? THREAD_CLASS[role], 0];
}

/** An event's name for the lists: a function call by its function. */
const label = (e) => (e.name === 'FunctionCall' && e.args?.data?.functionName ? `FunctionCall ${e.args.data.functionName}` : e.name);

/**
 * The traced threads' events: { role: [{ ts, end, name, cls, rank }] } in µs, each list by start then longest first (an
 * event before those inside it), and the time of the mark `sync` (µs). The page is the renderer whose main thread fired
 * the most animation frames; the other renderer threads are its process's.
 */
function threadsOf(events, sync) {
  const names = new Map(), byThread = new Map();
  for (const e of events) if (e.ph === 'M' && e.name === 'thread_name') names.set(`${e.pid}:${e.tid}`, e.args.name);
  const open = new Map();
  for (const e of events) {
    const k = `${e.pid}:${e.tid}`;
    if (!names.has(k)) continue;
    let ev = null;
    if (e.ph === 'X' && e.dur > 0) ev = { ts: e.ts, end: e.ts + e.dur, e };
    else if (e.ph === 'B') { if (!open.has(k)) open.set(k, []); open.get(k).push(e); } else if (e.ph === 'E') {
      const b = open.get(k)?.pop();
      if (b) ev = { ts: b.ts, end: e.ts, e: b };
    }
    if (!ev) continue;
    if (!byThread.has(k)) byThread.set(k, []);
    byThread.get(k).push(ev);
  }
  const fires = (k) => (byThread.get(k) ?? []).filter((x) => x.e.name === 'FireAnimationFrame').length;
  const mains = [...names].filter(([, n]) => n === 'CrRendererMain').map(([k]) => k).sort((a, b) => fires(b) - fires(a));
  if (!mains.length || !fires(mains[0])) throw new Error('trace: no renderer main thread fired an animation frame');
  const page = mains[0], pagePid = page.split(':')[0];
  const out = {};
  for (const [role, name] of THREADS) {
    const keys = [...names].filter(([k, n]) => n === name && (role !== 'compositor' || k.split(':')[0] === pagePid)).map(([k]) => k);
    const k = role === 'main' ? page : keys.sort((a, b) => (byThread.get(b)?.length ?? 0) - (byThread.get(a)?.length ?? 0))[0];
    out[role] = (byThread.get(k) ?? []).map((x) => {
      const [cls, rank] = classOf(role, x.e);
      return { ts: x.ts, end: x.end, name: label(x.e), cls, rank };
    }).sort((a, b) => a.ts - b.ts || b.end - a.end);
  }
  const mark = events.find((e) => e.name === sync && `${e.pid}:${e.tid}` === page) ?? events.find((e) => e.name === sync);
  if (!mark) throw new Error(`trace: no mark ${sync}`);
  return { threads: out, syncUs: mark.ts };
}

/** The first event of a sorted list that could reach `a` (µs): lists are short enough to scan from a bisected start. */
function from(list, a, longest) {
  let lo = 0, hi = list.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (list[m].ts < a - longest) lo = m + 1; else hi = m; }
  return lo;
}

/**
 * One window [a, b) (µs): each instant's cause (as the header says), ms by cause, each thread's busy ms, and the events
 * that held its instants most (the innermost event on the instant's thread), ms each.
 */
function windowOf(threads, longest, a, b) {
  const n = Math.max(1, Math.round((b - a) / 1000 / BIN)), step = (b - a) / n;
  const busy = {}, classes = {}, cause = new Array(n).fill(null), top = new Map();
  for (const [role] of THREADS) {
    const list = threads[role], cls = new Array(n).fill(null), rank = new Array(n).fill(-1), inner = new Array(n).fill(null);
    for (let i = from(list, a, longest[role]); i < list.length && list[i].ts < b; i++) {
      const e = list[i];
      if (e.end <= a) continue;
      const i0 = Math.max(0, Math.floor((e.ts - a) / step)), i1 = Math.min(n, Math.ceil((e.end - a) / step));
      for (let j = i0; j < i1; j++) {
        inner[j] = e.name;
        if (e.rank > rank[j]) { rank[j] = e.rank; cls[j] = e.cls; }
      }
    }
    let ms = 0;
    const own = (classes[role] = {});
    for (let j = 0; j < n; j++) {
      if (cls[j] === null) continue;
      ms += step / 1000;
      own[cls[j]] = (own[cls[j]] ?? 0) + step / 1000;
      if (cause[j] === null) {
        cause[j] = cls[j];
        const k = `${role}: ${inner[j]}`;
        top.set(k, (top.get(k) ?? 0) + step / 1000);
      }
    }
    busy[role] = ms;
  }
  const causes = {};
  for (const c of cause) { const k = c ?? UNATTRIBUTED; causes[k] = (causes[k] ?? 0) + step / 1000; }
  return { ms: (b - a) / 1000, causes, busy, classes, top: [...top].sort((x, y) => y[1] - x[1]).slice(0, 5) };
}

/**
 * The long frames of a timed window and what ran in them. `frames`: { t, c0, cb } arrays of the page's frames (rAF stamp,
 * callback start, callback ms; page ms); `syncMs`: the page's time of the mark named `sync` in the trace. A frame's
 * callback over `longCb` ms is its window; an interval over `longIv` ms has the window from when the next frame was due
 * (the last frame's stamp plus the median interval) to when it came: the frame's lateness. Returns { spikes: [...each
 * long window], classes: ms by cause over them all, ms, attributed: % not unattributed, threads: each traced thread's busy
 * ms a frame over the window, by its own class, and its events with the most time }.
 */
function spikesOf(events, frames, syncMs, { sync = 'gg-sync', longCb = 4, longIv = 20, wallMs = syncMs } = {}) {
  const { threads, syncUs } = threadsOf(events, sync);
  const us = (ms) => syncUs + (ms - syncMs) * 1000;
  const wall = (ms) => Math.round(wallMs + ms - syncMs) % 1000;
  const longest = {};
  for (const [role] of THREADS) longest[role] = threads[role].reduce((m, e) => Math.max(m, e.end - e.ts), 0);
  const { t, c0, cb } = frames, n = t.length;
  const ivs = [];
  for (let i = 1; i < n; i++) ivs.push(t[i] - t[i - 1]);
  const period = ivs.slice().sort((x, y) => x - y)[ivs.length >> 1] ?? 16.7;
  const ref = threads.viz.filter((e) => e.name === REF);
  const refMed = ref.map((e) => e.end - e.ts).sort((x, y) => x - y)[ref.length >> 1] ?? 0;
  /** The slowest the reference tick ran from a vsync before the window to just after it, times its median. */
  const pace = (a, b) => {
    let m = 0;
    for (let j = from(ref, a - 17000, longest.viz); j < ref.length && ref[j].ts < b + 5000; j++) if (ref[j].ts >= a - 17000) m = Math.max(m, ref[j].end - ref[j].ts);
    return refMed > 0 ? m / refMed : 0;
  };
  const spikes = [];
  const add = (kind, at, wallAt, frameMs, a, b) => {
    const w = windowOf(threads, longest, a, b), stall = pace(a, b);
    spikes.push({ kind, at, wall: wallAt, frameMs, stall, ...w, causes: stall >= STALL ? { [MACHINE]: w.ms } : w.causes });
  };
  for (let i = 0; i < n; i++) {
    const at = (t[i] - t[0]) / 1000;
    if (cb[i] > longCb) add('callback', at, wall(c0[i]), cb[i], us(c0[i]), us(c0[i] + cb[i]));
    if (i > 0 && t[i] - t[i - 1] > longIv) add('interval', at, wall(t[i - 1] + period), t[i] - t[i - 1], us(t[i - 1] + period), us(t[i]));
  }
  const classes = {};
  let ms = 0;
  for (const s of spikes) { ms += s.ms; for (const [k, v] of Object.entries(s.causes)) classes[k] = (classes[k] ?? 0) + v; }
  const all = windowOf(threads, longest, us(t[0]), us(t[n - 1]));
  const perThread = {};
  for (const [role] of THREADS) {
    const by = new Map();
    for (const e of threads[role]) if (e.ts >= us(t[0]) && e.ts < us(t[n - 1])) by.set(e.name, (by.get(e.name) ?? 0) + (e.end - e.ts) / 1000);
    const f = Math.max(1, n - 1);
    perThread[role] = { busyMsPerFrame: all.busy[role] / f, classes: Object.fromEntries(Object.entries(all.classes[role]).map(([k, v]) => [k, v / f])), top: [...by].sort((x, y) => y[1] - x[1]).slice(0, 8) };
  }
  return { period, spikes, classes, ms, attributed: ms > 0 ? (100 * (ms - (classes[UNATTRIBUTED] ?? 0))) / ms : 100, threads: perThread };
}

/** The spikes as text: totals by cause, each long frame's causes and the events that held it. */
function spikesText(s) {
  const f = (v, d = 1) => v.toFixed(d);
  const kv = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => `${k} ${f(v)}`).join(', ');
  return [
    `SPIKES TRACED the game's own page: ${s.spikes.length} long windows, ${f(s.ms)} ms, ${f(s.attributed)}% attributed (period ${f(s.period, 2)} ms)`,
    `  by cause ms: ${kv(s.classes)}`,
    ...Object.entries(s.threads).map(([k, v]) => `  ${k.padEnd(10)} busy ${f(v.busyMsPerFrame, 2)} ms/f; ${v.top.map(([n, ms]) => `${n} ${f(ms)}`).join(', ')}`),
    `   at s  wall ms  kind      frame ms  window ms  pace (${REF} times its median)  causes | held by`,
    ...s.spikes.map((x) => `  ${f(x.at, 2).padStart(6)}  ${String(x.wall).padStart(7)}  ${x.kind.padEnd(8)} ${f(x.frameMs).padStart(9)} ${f(x.ms).padStart(10)}  ${f(x.stall).padStart(5)}  ${kv(x.causes)} | ${x.top.map(([n, ms]) => `${n} ${f(ms)}`).join(', ')}`),
  ];
}

/** Starts a trace of every process of `browser` (a Playwright chromium) in `categories`; returns stop(), which resolves
 * to the trace as gzipped JSON. Chrome hands it over gzipped, so the stream is binary (base64) end to end: its text
 * stream (Playwright's stopTracing) has dropped a byte of the JSON. */
async function startTrace(browser, categories, { dump = false } = {}) {
  const cdp = await browser.newBrowserCDPSession();
  await cdp.send('Tracing.start', { traceConfig: { includedCategories: categories, ...(dump && { memoryDumpConfig: { triggers: [] } }) },
    transferMode: 'ReturnAsStream', streamFormat: 'json', streamCompression: 'gzip' });
  return async () => {
    if (dump && !(await cdp.send('Tracing.requestMemoryDump', { levelOfDetail: 'detailed' })).success) throw new Error('trace: the memory dump failed');
    const complete = new Promise((resolve) => cdp.once('Tracing.tracingComplete', resolve));
    await cdp.send('Tracing.end');
    const { stream } = await complete;
    const chunks = [];
    for (let eof = false; !eof;) {
      const r = await cdp.send('IO.read', { handle: stream });
      chunks.push(Buffer.from(r.data, r.base64Encoded ? 'base64' : 'utf8'));
      eof = r.eof;
    }
    await cdp.send('IO.close', { handle: stream });
    await cdp.detach();
    return Buffer.concat(chunks);
  };
}

/**
 * One detailed memory dump of every process of the browser: { processes: { '<process name> <pid>': { pid, footprintMB,
 * roots: { allocator: MB }, allocators: { name: MB }, images: [[dimensions, MB]], skia: { '<label> <MB>': [count, MB] } } },
 * gz }: each top-level allocator, each allocator of 0.5 MB or more by its full name (`gpu/shared_images/...`, `canvas/...`),
 * each GPU shared image and each kind of Skia GPU resource by the label Skia gives it and its size; gz is the dump's
 * trace, every allocator with every attribute.
 */
async function memoryDump(browser) {
  const stop = await startTrace(browser, ['disabled-by-default-memory-infra'], { dump: true });
  const gz = await stop(), parsed = JSON.parse(zlib.gunzipSync(gz).toString());
  const events = Array.isArray(parsed) ? parsed : parsed.traceEvents;
  const names = new Map(events.filter((e) => e.ph === 'M' && e.name === 'process_name').map((e) => [e.pid, e.args.name]));
  const mb = (hex) => parseInt(hex ?? '0', 16) / 1048576, out = {};
  for (const e of events) {
    const d = e.ph === 'v' && e.args?.dumps;
    if (!d) continue;
    const p = (out[`${names.get(e.pid) ?? 'process'} ${e.pid}`] ??= { pid: e.pid, footprintMB: 0, roots: {}, allocators: {}, images: [], skia: {} });
    if (d.process_totals) p.footprintMB = mb(d.process_totals.private_footprint_bytes);
    for (const [k, v] of Object.entries(d.allocators ?? {})) {
      const a = v.attrs ?? {}, size = mb(a.size?.value);
      if (!k.includes('/')) p.roots[k] = size;
      if (size >= 0.5) p.allocators[k] = size;
      if (/^gpu\/shared_images\/[^/]+\/[^/]+$/.test(k)) p.images.push([a.dimensions?.value ?? '?', size]);
      if (k.startsWith('skia/gpu_resources/') && size > 0) {
        const g = (p.skia[`${a.label?.value ?? a.type?.value ?? '?'} ${size.toFixed(2)}`] ??= [0, 0]);
        g[0]++;
        g[1] += size;
      }
    }
  }
  if (!Object.keys(out).length) throw new Error('trace: the memory dump has no process');
  return { processes: out, gz };
}

module.exports = { memoryDump, spikesOf, spikesText, startTrace, UNATTRIBUTED, MACHINE };
