// The world's bake: bundles scripts/bake/world.ts (the painters), runs it in the game VM's browser and writes what it
// paints to art/. Run from app/arena: python tools/browser_job.py node scripts/bake/bake.cjs
// The game never imports this folder; it reads art/ (src/art.ts).
const fs = require('node:fs');
const path = require('node:path');
const { launchBrowser } = require('../../e2e/lib/browser.cjs');

const ROOT = path.resolve(__dirname, '..', '..');
const OUT = path.join(ROOT, 'art');

async function main() {
  const { build } = await import('vite');
  const out = await build({
    configFile: false,
    root: ROOT,
    logLevel: 'warn',
    build: {
      write: false,
      target: 'es2022',
      minify: false,
      lib: { entry: path.join(__dirname, 'world.ts'), formats: ['iife'], name: 'bake', fileName: 'bake' },
    },
  });
  const code = (Array.isArray(out) ? out[0] : out).output[0].code;
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setContent('<!doctype html><html><body></body></html>');
    await page.addScriptTag({ content: code });
    const files = await page.evaluate(() => window.__bake());
    if (errors.length) throw new Error(`the bake page logged errors:\n${errors.join('\n')}`);
    fs.rmSync(OUT, { recursive: true, force: true });
    fs.mkdirSync(OUT, { recursive: true });
    let bytes = 0;
    for (const [name, body] of Object.entries(files)) {
      const buf = body.startsWith('data:') ? Buffer.from(body.slice(body.indexOf(',') + 1), 'base64') : Buffer.from(body);
      fs.writeFileSync(path.join(OUT, name), buf);
      bytes += buf.length;
    }
    const m = JSON.parse(files['world.json']);
    console.log(`bake: ${Object.keys(files).length} files, ${(bytes / 1024).toFixed(0)} KB, ${Object.keys(m.cells).length} cells`);
  } finally {
    await browser.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
