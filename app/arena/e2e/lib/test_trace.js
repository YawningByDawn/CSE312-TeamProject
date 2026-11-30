import test from 'node:test';
import assert from 'node:assert';
import trace from './trace.cjs';

const { spikesOf, UNATTRIBUTED, MACHINE } = trace;

// page ms 100 is trace µs 1,000,000; µs of a page ms
const us = (ms) => 1e6 + (ms - 100) * 1000;
const X = (pid, tid, name, a, b, args) => ({ ph: 'X', pid, tid, name, ts: us(a), dur: (b - a) * 1000, args });
const M = (pid, tid, name) => ({ ph: 'M', pid, tid, name: 'thread_name', args: { name } });

// the display compositor's begin-frame tick each vsync, `slow` ms long at 166.8
const ticks = (slow) => [100, 116.7, 133.4, 150.1, 166.8, 183.4].map((t) => X(2, 2, 'DelayBasedBeginFrameSource::OnTimerTick', t, t + (t === 166.8 ? slow : 0.05)));
const events = (slow) => [
  M(1, 1, 'CrRendererMain'), M(1, 2, 'Compositor'), M(2, 1, 'CrGpuMain'), M(2, 2, 'VizCompositorThread'), M(3, 1, 'CrRendererMain'),
  ...ticks(slow),
  { ph: 'R', pid: 1, tid: 1, name: 'gg-sync', ts: us(100) },
  X(1, 1, 'FireAnimationFrame', 100.5, 101), X(1, 1, 'FireAnimationFrame', 117, 123), X(1, 1, 'MinorGC', 118, 120),
  X(1, 1, 'FireAnimationFrame', 134, 135),
  // the late frame: a GC, then only the GPU process, then nothing
  X(1, 1, 'ThreadControllerImpl::RunTask', 150.1, 160.1), X(1, 1, 'MajorGC', 150.1, 160.1),
  X(2, 1, 'ThreadControllerImpl::RunTask', 155, 170.1), X(2, 1, 'RasterDecoderImpl::DoRasterCHROMIUM', 160.1, 170.1),
  X(1, 2, 'ThreadControllerImpl::RunTask', 165, 168),
];
const frames = { t: [100, 116.7, 133.4, 183.4], c0: [100.5, 117, 134, 184], cb: [0.5, 6, 1, 0.5] };

test('each instant of a long frame goes to the busy main-thread class, else the first busy thread, else unattributed', () => {
  const s = spikesOf(events(0.05), frames, 100);
  assert.deepStrictEqual(s.spikes.map((x) => x.kind), ['callback', 'interval']);
  const near = (a, b) => assert.ok(Math.abs(a - b) < 0.11, `${a} is not ${b}`);
  const [cb, iv] = s.spikes;
  near(cb.causes['script rAF'], 4); near(cb.causes.gc, 2);
  near(iv.ms, 33.3); near(iv.causes.gc, 10); near(iv.causes['gpu: canvas raster'], 10); near(iv.causes[UNATTRIBUTED], 13.3);
  assert.strictEqual(iv.causes['renderer compositor'], undefined);
  near(iv.busy.gpu, 15.1); near(iv.busy.compositor, 3);
  assert.deepStrictEqual(iv.top[0][0], 'main: MajorGC');
  near(s.attributed, (100 * (s.ms - 13.3)) / s.ms);
});

test('a long frame while the fixed begin-frame tick ran slow is a machine stall, whole', () => {
  const [cb, iv] = spikesOf(events(0.6), frames, 100).spikes;
  assert.ok(cb.stall < 3 && iv.stall >= 3);
  assert.deepStrictEqual(Object.keys(iv.causes), [MACHINE]);
  assert.ok(Math.abs(iv.causes[MACHINE] - 33.3) < 0.11 && iv.busy.gpu > 15);
});
