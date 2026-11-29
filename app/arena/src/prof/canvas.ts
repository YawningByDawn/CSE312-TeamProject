import { draw } from './probe';

// The canvas's draw calls, counted where the page makes them: every 2D call that puts pixels down goes to the function
// on top of the probe stack. The view needs no hook: whatever it draws reaches the canvas through these.

const DRAWS = ['fill', 'stroke', 'fillRect', 'strokeRect', 'clearRect', 'drawImage', 'fillText', 'strokeText', 'putImageData'];

export function wrapCanvas(): void {
  const P = CanvasRenderingContext2D.prototype as unknown as Record<string, (...a: unknown[]) => unknown>;
  for (const k of DRAWS) {
    const o = P[k]!;
    P[k] = function (this: unknown) {
      draw();
      return o.apply(this, arguments as unknown as unknown[]);
    };
  }
}
