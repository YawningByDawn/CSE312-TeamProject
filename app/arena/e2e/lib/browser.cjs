// The one browser launch and the one server of a game VM job. Playwright is this folder's (package.json, pinned to the
// version whose Chromium the VM has).
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', '..');

/**
 * The one place a browser starts: headless chromium on the game VM's GPU (ANGLE on Vulkan: the VM's Virtio-GPU Venus), only
 * inside a job that tools/browser_job.py runs there (gamejob.py sets GAMEJOB_OUT); anywhere else it throws. The JS heap
 * reads exact (`performance.memory`: the profiler's allocation by function).
 */
async function launchBrowser() {
  if (!process.env.GAMEJOB_OUT) throw new Error('a browser runs only on the game VM: python tools/browser_job.py <command>');
  const { chromium } = require('playwright');
  return chromium.launch({
    headless: true,
    args: ['--use-angle=vulkan', '--enable-features=Vulkan', '--ignore-gpu-blocklist', '--enable-gpu', '--enable-precise-memory-info'],
  });
}

function ping(url) {
  return new Promise((resolve) => {
    const req = http.get(url, (res) => { res.resume(); resolve(res.statusCode === 200); });
    req.on('error', () => resolve(false));
    req.setTimeout(1000, () => { req.destroy(); resolve(false); });
  });
}

/** Resolves true if nothing is bound to 127.0.0.1:port. */
function portIsFree(port) {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.once('listening', () => srv.close(() => resolve(true)));
    srv.listen(port, '127.0.0.1');
  });
}

function groupAlive(pid) {
  try { process.kill(-pid, 0); return true; } catch { return false; }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * The port a job's server binds: GAMEJOB_PORT (a base unique among the running jobs; gamejob.py sets it) plus `offset`,
 * which is under GAMEJOB_PORTS (the job may bind that many ports from its base). Every server of every job binds through here.
 */
function jobPort(offset = 0) {
  const base = Number(process.env.GAMEJOB_PORT);
  const count = Number(process.env.GAMEJOB_PORTS);
  if (!Number.isInteger(base) || base <= 0 || !Number.isInteger(count) || count <= 0) {
    throw new Error(`GAMEJOB_PORT=${process.env.GAMEJOB_PORT} GAMEJOB_PORTS=${process.env.GAMEJOB_PORTS}: a server runs only in a game VM job (python tools/browser_job.py)`);
  }
  if (!Number.isInteger(offset) || offset < 0 || offset >= count) throw new Error(`port offset ${offset}: not an integer in 0..${count - 1} (GAMEJOB_PORTS)`);
  return base + offset;
}

/**
 * The app as it runs in production, on `jobPort(offset)`: the Go server of the job's site/ (tools/browser_job.py --build)
 * serving the game's build, its arena and its bots. Its login key is a fresh RSA key pair: the server reads the public
 * half, and `login(page, name)` signs an RS256 JWT with the private half, as the auth service does, and sets it as the
 * page's `authToken` cookie, so a page loaded after it plays logged in. The job's environment reaches it (TICK_RATE,
 * BOT_LEARNED). Throws if the port is taken (never talks to a foreign server) or the server exits before it answers
 * `/api/me`. Returns { url, log(), login(), stop() }; stop() resolves once its process group is gone (SIGKILL after 2 s),
 * safe to call twice.
 */
async function startSite(offset = 0) {
  const port = jobPort(offset);
  const url = `http://127.0.0.1:${port}`;
  const site = path.join(ROOT, 'site');
  if (!fs.existsSync(path.join(site, 'server'))) throw new Error(`startSite: no site at ${site} (a job that serves the game runs with --build)`);
  if (!(await portIsFree(port))) throw new Error(`startSite: port ${port} is already in use; refusing to use a foreign server`);
  const keys = fs.mkdtempSync(path.join(os.tmpdir(), 'gg-site-'));
  const key = path.join(keys, 'public.pem');
  const { publicKey, privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  fs.writeFileSync(key, publicKey.export({ type: 'spki', format: 'pem' }));
  const child = spawn('./server', [], {
    cwd: site,
    env: { ...process.env, PORT: String(port), PUBLIC_KEY: key },
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: true,
  });
  let out = '';
  child.stdout.on('data', (d) => { out += d; });
  child.stderr.on('data', (d) => { out += d; });
  let exited = false;
  child.on('exit', () => { exited = true; });
  child.on('error', (e) => { out += 'spawn error: ' + e.message + '\n'; exited = true; });
  const killGroup = (sig) => { try { process.kill(-child.pid, sig); } catch {} };
  const onExit = () => killGroup('SIGKILL');
  process.on('exit', onExit);

  let stopping = null;
  function stop() {
    if (stopping) return stopping;
    process.removeListener('exit', onExit);
    stopping = (async () => {
      killGroup('SIGTERM');
      const t0 = Date.now();
      while (groupAlive(child.pid) && Date.now() - t0 < 2000) await sleep(40);
      killGroup('SIGKILL');
      fs.rmSync(keys, { recursive: true, force: true });
    })();
    return stopping;
  }

  const deadline = Date.now() + 30000;
  while (!(await ping(`${url}/api/me`))) {
    if (exited || Date.now() > deadline) {
      await stop();
      throw new Error(`startSite: the server ${exited ? 'exited' : 'did not answer in 30 s'}:\n${out}`);
    }
    await sleep(150);
  }
  const login = (page, name = 'perf') => page.context().addCookies([{ name: 'authToken', value: jwt(privateKey, name), url }]);
  return { url, log: () => out, login, stop };
}

/** An RS256 JWT for `name`, an hour long. */
function jwt(privateKey, name) {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const body = `${part({ alg: 'RS256', typ: 'JWT' })}.${part({ sub: name, exp: Math.floor(Date.now() / 1000) + 3600 })}`;
  return `${body}.${crypto.sign('sha256', Buffer.from(body), privateKey).toString('base64url')}`;
}

/** Into the arena as a logged-in player does (after `login`): the socket opens on load and the first state comes; a
 * player whose creature still lives (the hub keeps it a grace period after a page goes) plays on with it, any other
 * presses Play until it lives. Play is pressed in the page, as the creature the hub kept can die while the page joins
 * and its death card then hides the menu; the hub ignores a spawn from a player already alive. */
async function joinArena(page, timeout = 30000) {
  await page.waitForFunction(() => window.__gg.net.snaps.length > 0, null, { timeout });
  await page.waitForFunction(() => window.__gg.net.snaps.at(-1).me?.alive || void document.getElementById('play').click(), null, { timeout, polling: 500 });
}

/** Record console errors and uncaught page errors. Returns the live array. */
function collectConsole(page) {
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push('console: ' + m.text()); });
  page.on('pageerror', (e) => errors.push('pageerror: ' + (e && e.message ? e.message : String(e))));
  return errors;
}

module.exports = { launchBrowser, jobPort, startSite, joinArena, collectConsole, ROOT };
