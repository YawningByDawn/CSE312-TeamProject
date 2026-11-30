// The creature bake: runs the painters (scripts/bake) in a browser on the game VM and writes the atlas the game places
// its creatures from, src/creatures/creatures.png and creatures.json (src/animals.ts).
//   python tools/browser_job.py SPECIES="$(node scripts/bake/species.cjs)" node scripts/bake/creatures.cjs
// Bakes each species the server has (SPECIES: species.cjs's name -> radius), at its tier's radius. Prints what it made
// and how long each species took.
const fs = require('node:fs');
const path = require('node:path');
const { launchBrowser, jobPort, ROOT } = require('../../e2e/lib/browser.cjs');

const OUT = path.join(ROOT, 'src', 'creatures');

async function main() {
  const radii = JSON.parse(process.env.SPECIES || 'null');
  if (!radii) throw new Error('no SPECIES: run it as its usage says');
  const { createServer } = await import('vite');
  const port = jobPort(0);
  const server = await createServer({ root: ROOT, configFile: false, logLevel: 'error', server: { port, host: '127.0.0.1', strictPort: true } });
  await server.listen();
  const browser = await launchBrowser();
  const errors = [];
  try {
    const page = await browser.newPage();
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(`PAGEERR ${e.message}`));
    await page.goto(`http://127.0.0.1:${port}/scripts/bake/index.html`);
    const out = await page.evaluate(async (r) => (await import('/scripts/bake/bake.ts')).bakeAll(r), radii);
    fs.mkdirSync(OUT, { recursive: true });
    fs.writeFileSync(path.join(OUT, 'creatures.png'), Buffer.from(out.png.split(',')[1], 'base64'));
    fs.writeFileSync(path.join(OUT, 'creatures.json'), JSON.stringify(out.manifest) + '\n');
    const png = fs.statSync(path.join(OUT, 'creatures.png')).size;
    console.log(JSON.stringify({ ...out.stats, pngKB: Math.round(png / 1024), decodedMB: +(out.stats.atlas[0] * out.stats.atlas[1] * 4 / 1048576).toFixed(1) }));
  } finally {
    await browser.close();
    await server.close();
  }
  if (errors.length) {
    console.error(errors.join('\n'));
    process.exit(1);
  }
}

main().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
