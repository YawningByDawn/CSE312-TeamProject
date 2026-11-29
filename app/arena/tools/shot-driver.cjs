// Drives headless Chromium over the game, on the game VM. Only tools/shot.py starts it (through tools/browser_job.py --build):
//   node tools/shot-driver.cjs '<job json>'     (cwd: the job's copy of app/arena)
// job: { shots: [{url, file}], width, height, settleMs, waitFor, waitForMs, play, result }. Serves the site (the Go app and
// the game's build), writes each shot's PNG at its folder-relative file and the result JSON at `result`:
// { shots: [{ url, file, errors: [...], ms: { boot, settle, capture } }] } (boot: load, the waits and the join; a phase that
// failed is absent). Always closes the browser and the server.
const fs = require('node:fs');
const path = require('node:path');
const { launchBrowser, startSite, joinArena } = require('../e2e/lib/browser.cjs');

async function main() {
  const job = JSON.parse(process.argv[2]);
  const srv = await startSite();
  const browser = await launchBrowser();
  const out = [];
  try {
    for (const s of job.shots) {
      const errors = [];
      const ms = {};
      let t = Date.now();
      const lap = (k) => { const now = Date.now(); ms[k] = now - t; t = now; };
      const page = await browser.newPage({ viewport: { width: job.width, height: job.height } });
      page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
      page.on('pageerror', (e) => errors.push('PAGEERR ' + e.message));
      try {
        if (job.play) await srv.login(page);
        await page.goto(srv.url + s.url, { timeout: 120000 });
        await page.waitForFunction(() => window.__gg, null, { timeout: job.waitForMs });
        if (job.waitFor) await page.waitForFunction(job.waitFor, null, { timeout: job.waitForMs });
        if (job.play) await joinArena(page, job.waitForMs);
        lap('boot');
        await page.waitForTimeout(job.settleMs);
        lap('settle');
        fs.mkdirSync(path.dirname(s.file), { recursive: true });
        await page.screenshot({ path: s.file });
        lap('capture');
      } catch (e) {
        errors.push('DRIVER ' + e.message);
      }
      await page.close();
      out.push({ url: s.url, file: s.file, errors, ms });
    }
  } finally {
    await browser.close();
    await srv.stop();
  }
  fs.mkdirSync(path.dirname(job.result), { recursive: true });
  fs.writeFileSync(job.result, JSON.stringify({ shots: out }) + '\n');
}

main().catch((e) => { process.stderr.write(String(e && e.stack || e) + '\n'); process.exit(2); });
