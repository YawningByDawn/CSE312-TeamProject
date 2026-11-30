// The bakes: runs a bake's painters in a browser on the game VM and writes the files they return. The game never imports
// this folder; it reads what the bakes write. Run from app/arena:
//   python tools/browser_job.py node scripts/bake/bake.cjs world     the world's sheets and tiles, art/ (world.ts)
//   python tools/browser_job.py SPECIES="$(node scripts/bake/species.cjs)" node scripts/bake/bake.cjs creatures
//                                                                     the creature atlas, src/creatures/ (creatures.ts),
// each species the server has (SPECIES: species.cjs's name -> radius) at its tier's radius.
const fs = require('node:fs');
const path = require('node:path');
const { launchBrowser, jobPort, ROOT } = require('../../e2e/lib/browser.cjs');

const OUT = { world: path.join(ROOT, 'art'), creatures: path.join(ROOT, 'src', 'creatures') };

async function main() {
  const name = process.argv[2];
  if (!OUT[name]) throw new Error(`bake what? ${Object.keys(OUT).join(' or ')}`);
  const arg = name === 'creatures' ? JSON.parse(process.env.SPECIES || 'null') : null;
  if (name === 'creatures' && !arg) throw new Error('no SPECIES: run it as its usage says');
  const { createServer } = await import('vite');
  const port = jobPort(0);
  const server = await createServer({ root: ROOT, configFile: false, logLevel: 'error', server: { port, host: '127.0.0.1', strictPort: true } });
  await server.listen();
  const browser = await launchBrowser();
  try {
    const page = await browser.newPage();
    const errors = [];
    page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(`http://127.0.0.1:${port}/scripts/bake/index.html`);
    const files = await page.evaluate(async ([n, a]) => (await import(`/scripts/bake/${n}.ts`)).files(a), [name, arg]);
    if (errors.length) throw new Error(`the bake page logged errors:\n${errors.join('\n')}`);
    fs.rmSync(OUT[name], { recursive: true, force: true });
    fs.mkdirSync(OUT[name], { recursive: true });
    let bytes = 0;
    for (const [file, body] of Object.entries(files)) {
      const buf = body.startsWith('data:') ? Buffer.from(body.slice(body.indexOf(',') + 1), 'base64') : Buffer.from(body);
      fs.writeFileSync(path.join(OUT[name], file), buf);
      bytes += buf.length;
    }
    console.log(`bake ${name}: ${Object.keys(files).length} files, ${(bytes / 1024).toFixed(0)} KB`);
  } finally {
    await browser.close();
    await server.close();
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
