// Load-tests a webhook flow and reports latency from the caller's side plus n8n's own execution times.
// Usage: node scripts/load-test.mjs --url http://127.0.0.1:5678/webhook/<path> --n 200 --c 10 [--body fixtures/x.json] [--workflow <id>]
//        [--header X-Desk-Key:DESK_INTAKE_KEY]  (value read from .env by name)
// In the body file, {{i}} becomes the request number, {{run}} an id unique to this run, and {{today+N}} an ISO date,
// so requests are unique within a run and across runs.
import { readFileSync } from 'node:fs';
import { api, loadEnv } from './env.mjs';

const args = Object.fromEntries(process.argv.slice(2).reduce((a, v, i, all) => (v.startsWith('--') ? [...a, [v.slice(2), all[i + 1]]] : a), []));
if (!args.url) { console.error('need --url'); process.exit(2); }
const N = Number(args.n ?? 100);
const C = Number(args.c ?? 5);
const template = args.body ? readFileSync(args.body, 'utf8') : '{}';
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
const RUN = Date.now().toString(36);
const bodyFor = (i) => template.replaceAll('{{run}}', RUN).replaceAll('{{i}}', String(i)).replace(/\{\{today([+-]\d+)\}\}/g, (_, n) => day(Number(n)));
const headers = { 'Content-Type': 'application/json' };
if (args.header) { const [name, envKey] = args.header.split(':'); headers[name] = loadEnv()[envKey]; }
const statuses = {};
const pct = (xs, p) => (xs.length ? xs[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))] : NaN);

const lat = [];
const fails = {};
let sent = 0;
const t0 = performance.now();
async function worker() {
  while (sent < N) {
    const i = ++sent;
    const s = performance.now();
    try {
      const r = await fetch(args.url, { method: 'POST', headers, body: bodyFor(i), signal: AbortSignal.timeout(60_000) });
      await r.arrayBuffer();
      statuses[r.status] = (statuses[r.status] ?? 0) + 1;
      if (!r.ok) fails[r.status] = (fails[r.status] ?? 0) + 1;
    } catch (e) {
      fails[e.name] = (fails[e.name] ?? 0) + 1;
    }
    lat.push(performance.now() - s);
  }
}
await Promise.all(Array.from({ length: C }, worker));
const wall = (performance.now() - t0) / 1000;
lat.sort((a, b) => a - b);
const failed = Object.values(fails).reduce((a, b) => a + b, 0);
console.log(`requests ${N} at concurrency ${C} in ${wall.toFixed(1)} s = ${(N / wall).toFixed(1)} req/s`);
console.log(`caller latency ms: p50 ${pct(lat, 50).toFixed(0)}  p95 ${pct(lat, 95).toFixed(0)}  p99 ${pct(lat, 99).toFixed(0)}  max ${lat.at(-1).toFixed(0)}`);
console.log(`errors ${failed} (${((failed / N) * 100).toFixed(1)}%) ${failed ? JSON.stringify(fails) : ''}`);
console.log(`status codes ${JSON.stringify(statuses)}`);

if (args.workflow) {
  const res = await api(`/executions?workflowId=${args.workflow}&limit=${Math.min(N, 250)}`);
  const ex = res.data.filter((e) => e.stoppedAt);
  const d = ex.map((e) => new Date(e.stoppedAt) - new Date(e.startedAt)).sort((a, b) => a - b);
  const byStatus = ex.reduce((m, e) => ((m[e.status] = (m[e.status] ?? 0) + 1), m), {});
  console.log(`n8n executions read ${ex.length}: ${JSON.stringify(byStatus)}; duration ms p50 ${pct(d, 50)} p95 ${pct(d, 95)} max ${d.at(-1)}`);
}
