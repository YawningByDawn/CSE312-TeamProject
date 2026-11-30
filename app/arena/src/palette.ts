/** Each skill style: its main colour and a lighter one. The world bake (scripts/bake/world.ts) paints a particle cell in
 * each, and the effects (fx.ts) place them. */
export const STYLE_COLOR: Record<string, [string, string]> = {
  dust: ['#c9a66b', '#efdcb4'],
  quake: ['#8a6a3a', '#d8b878'],
  roar: ['#ffffff', '#fff3a8'],
  wind: ['#e8f4ff', '#ffffff'],
  fire: ['#ff7a1a', '#ffe27a'],
  venom: ['#7fd23a', '#d8ff8a'],
  ink: ['#3a2250', '#7a5a9a'],
  water: ['#5fc8f0', '#d8f6ff'],
  gaze: ['#ffd23a', '#fff8c8'],
  frost: ['#8adcff', '#f0fcff'],
  storm: ['#ffe84a', '#e8f4ff'],
  blood: ['#c8202a', '#ff5a4a'],
};
