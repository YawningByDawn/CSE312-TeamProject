import test from 'node:test';
import assert from 'node:assert';
import { instrument } from './probes.ts';

test('the callbacks the browser calls later are probed under the function that set them, others are left in it', () => {
  const code = `class Net {
  connect() {
    s.onmessage = (e) => this.receive(e);
    setTimeout(() => this.connect(), 1000);
    window.addEventListener('keydown', (e) => go(e));
    [1, 2].map((x) => x * 2);
  }
}`;
  const { names } = instrument(code, 'net.ts', 0);
  assert.deepStrictEqual(names, ['Net.connect (net.ts:2)', 'Net.connect.onmessage (net.ts:3)', 'Net.connect.setTimeout (net.ts:4)',
    'Net.connect.addEventListener(keydown) (net.ts:5)']);
});
