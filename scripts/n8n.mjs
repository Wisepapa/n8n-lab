// Starts, stops and reports the lab's local n8n. One instance, tracked by PID (not by age), localhost only.
// Usage: node scripts/n8n.mjs start|stop|status
import { spawn, execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, rmSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT } from './env.mjs';

const RUN = join(ROOT, '.run');
const PID_FILE = join(RUN, 'n8n.pid');
const LOG = join(RUN, 'n8n.log');
const PORT = 5678;
const BASE = `http://127.0.0.1:${PORT}`;
const BIN = join(ROOT, 'tools/n8n/node_modules/n8n/bin/n8n');

const ENV = {
  N8N_USER_FOLDER: ROOT, // n8n keeps its data in <folder>/.n8n (gitignored)
  N8N_PORT: String(PORT),
  N8N_LISTEN_ADDRESS: '127.0.0.1', // never reachable from the network
  N8N_DIAGNOSTICS_ENABLED: 'false', // no telemetry to n8n
  N8N_VERSION_NOTIFICATIONS_ENABLED: 'false',
  N8N_PERSONALIZATION_ENABLED: 'false',
  N8N_HIRING_BANNER_ENABLED: 'false',
  N8N_SECURE_COOKIE: 'false', // plain http on localhost
  // Read/Write Files nodes may touch only this folder: the payables desk's mock bank (gitignored).
  N8N_RESTRICT_FILE_ACCESS_TO: join(ROOT, 'bank-mock'),
};

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const readPid = () => (existsSync(PID_FILE) ? Number(readFileSync(PID_FILE, 'utf8')) : null);
const healthy = async () => { try { return (await fetch(`${BASE}/healthz`, { signal: AbortSignal.timeout(2000) })).ok; } catch { return false; } };

async function start() {
  const pid = readPid();
  if (pid && alive(pid)) return console.log(`already running, pid ${pid}, ${BASE}`);
  if (await healthy()) return console.log(`something else already serves ${BASE}; not starting a second n8n`);
  mkdirSync(RUN, { recursive: true });
  const out = openSync(LOG, 'w'); // fresh log per start, so the ready line below can't come from an earlier run
  const child = spawn(process.execPath, [BIN, 'start'], { cwd: ROOT, env: { ...process.env, ...ENV }, detached: true, stdio: ['ignore', out, out], windowsHide: true });
  writeFileSync(PID_FILE, String(child.pid));
  child.unref();
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    if (!alive(child.pid)) { console.error(`n8n exited during start; see ${LOG}`); rmSync(PID_FILE, { force: true }); process.exit(1); }
    // /healthz answers before the API routes load (data tables and credentials 404 for a while), so wait for
    // n8n's own ready line as well.
    if ((await healthy()) && readFileSync(LOG, 'utf8').includes('Editor is now accessible')) return console.log(`n8n ready, pid ${child.pid}, ${BASE} (log ${LOG})`);
    await new Promise((r) => setTimeout(r, 1000));
  }
  console.error(`n8n not healthy after 180 s; stopping it. See ${LOG}`);
  stop();
  process.exit(1);
}

function stop() {
  const pid = readPid();
  if (!pid || !alive(pid)) { rmSync(PID_FILE, { force: true }); return console.log('not running'); }
  // /T kills the whole tree (task runners included), so nothing is orphaned.
  if (process.platform === 'win32') execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], { stdio: 'ignore' });
  else process.kill(-pid, 'SIGTERM');
  rmSync(PID_FILE, { force: true });
  console.log(`stopped pid ${pid}`);
}

async function status() {
  const pid = readPid();
  console.log(`pid ${pid ?? '-'} ${pid && alive(pid) ? 'alive' : 'not running'}; ${BASE}/healthz ${(await healthy()) ? 'ok' : 'down'}`);
}

const cmd = process.argv[2];
if (cmd === 'start') await start();
else if (cmd === 'stop') stop();
else if (cmd === 'status') await status();
else { console.error('usage: node scripts/n8n.mjs start|stop|status'); process.exit(2); }
