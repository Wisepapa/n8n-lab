// Gate 5 for webhook flows: sends each fixture the way a real caller would and checks status and body.
// Usage: node scripts/run-cases.mjs fixtures/<slug>/<cases>.json
// Tokens in string values: {{today+N}} / {{today-N}} (ISO date), {{repeat:<char>:<count>}}.
import { readFileSync } from 'node:fs';
import { apiUrl, loadEnv } from './env.mjs';

const spec = JSON.parse(readFileSync(process.argv[2], 'utf8'));
const env = loadEnv();
const iso = (d) => d.toISOString().slice(0, 10);
const expand = (v) => {
  if (typeof v !== 'string') return v;
  return v
    .replace(/\{\{today([+-]\d+)\}\}/g, (_, n) => { const d = new Date(); d.setDate(d.getDate() + Number(n)); return iso(d); })
    .replace(/\{\{repeat:(.):(\d+)\}\}/g, (_, ch, n) => ch.repeat(Number(n)));
};
const build = (c) => {
  if (c.rawBody !== undefined) return c.rawBody;
  const merged = { ...spec.base, ...c.body };
  for (const k of Object.keys(merged)) if (merged[k] === null) delete merged[k];
  return JSON.stringify(Object.fromEntries(Object.entries(merged).map(([k, v]) => [k, expand(v)])));
};

// Optional reset so cases that expect a first-time request don't meet rows from earlier runs:
// "reset": { "table": "<data table name>", "filter": { "filters": [{ "columnName": "client", "condition": "eq", "value": "..." }] } }
if (spec.reset) {
  const { connect } = await import('./mcp-client.mjs');
  const mcp = await connect();
  const tables = (await mcp.call('n8n_manage_datatable', { action: 'listTables', limit: 100 })).json?.data?.tables ?? [];
  const tableId = tables.find((t) => t.name === spec.reset.table)?.id;
  if (!tableId) { console.log(`FAIL  reset: no data table named ${spec.reset.table} (run the flow's setup first)`); process.exit(1); }
  const r = await mcp.call('n8n_manage_datatable', { action: 'deleteRows', tableId, filter: spec.reset.filter });
  mcp.close();
  if (!r.json?.success) { console.log(`FAIL  reset: ${r.text.slice(0, 200)}`); process.exit(1); }
  console.log('      reset: earlier test rows removed');
}

let failed = 0;
for (const c of spec.cases) {
  const headers = { 'Content-Type': 'application/json' };
  if (spec.authHeader && c.auth !== 'none') headers[spec.authHeader.name] = c.auth === 'wrong' ? 'not-the-key' : env[spec.authHeader.env];
  const t0 = performance.now();
  const res = await fetch(`${apiUrl()}/webhook/${spec.path}`, { method: 'POST', headers, body: build(c), signal: AbortSignal.timeout(30_000) });
  const text = await res.text();
  const ms = Math.round(performance.now() - t0);
  const ok = res.status === c.expect.status && (!c.expect.includes || text.includes(c.expect.includes));
  if (!ok) failed++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${c.name}: ${res.status} in ${ms} ms${ok ? '' : `  (wanted ${c.expect.status}${c.expect.includes ? ` with ${c.expect.includes}` : ''}; got ${text.slice(0, 160)})`}`);
}
console.log(failed ? `\n${failed} case(s) failed` : `\nall ${spec.cases.length} cases passed`);
process.exit(failed ? 1 : 0);
