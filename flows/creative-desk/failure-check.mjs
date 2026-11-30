// Gate 5, failure paths: runs the worker for real (nothing pinned) while Claude, Notion and Slack have no credentials,
// so every outside call fails the way an outage or expired key would. Proves: attempts count up, the 3rd marks
// `failed` and tries the ops alert, and a row that already has a Notion card never calls Claude or Notion again.
import { connect } from '../../scripts/mcp-client.mjs';
import { api, apiUrl, loadEnv } from '../../scripts/env.mjs';

const c = await connect({ timeoutMs: 240_000 });
const TABLE = (await c.call('n8n_manage_datatable', { action: 'listTables', limit: 100 })).json.data.tables.find((t) => t.name === 'creative_requests').id;
const wid = (await c.call('n8n_list_workflows', {})).json.data.workflows.find((w) => w.name === 'creative-desk-worker').id;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const gate = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`); if (!ok) failed++; };
const rows = async () => (await c.call('n8n_manage_datatable', { action: 'getRows', tableId: TABLE, limit: 50 })).json.data.rows;

// Setup: park earlier rows, queue one fresh request through the real intake, and make one row look carded.
for (const r of await rows()) await c.call('n8n_manage_datatable', { action: 'updateRows', tableId: TABLE, filter: { filters: [{ columnName: 'id', condition: 'eq', value: r.id }] }, data: { status: 'parked' } });
const d = new Date(); d.setDate(d.getDate() + 1);
const body = { client: 'Outage Test Co', title: 'Failure path check', deliverable: 'email', deadline: d.toISOString().slice(0, 10), brief: 'A request that will hit missing credentials on purpose.', requested_by: 'ops@test.example' };
const res = await fetch(`${apiUrl()}/webhook/creative-request`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Desk-Key': loadEnv().DESK_INTAKE_KEY }, body: JSON.stringify(body) });
gate(res.status === 202, 'fresh request queued through intake', String(res.status));
const carded = (await rows()).find((r) => r.title === 'Winter launch: oat latte');
await c.call('n8n_manage_datatable', { action: 'updateRows', tableId: TABLE, filter: { filters: [{ columnName: 'id', condition: 'eq', value: carded.id }] }, data: { status: 'retry', attempts: 0, notion_url: 'https://www.notion.so/demo-oat-latte-card' } });

async function runWorker(n) {
  const before = (await api(`/executions?workflowId=${wid}&limit=1`)).data[0]?.id;
  const r = await c.call('n8n_test_workflow', { workflowId: wid, method: 'direct', timeoutMs: 120_000 });
  if (!r.json?.success) throw new Error(`run ${n}: ${r.text.slice(0, 300)}`);
  for (let i = 0; i < 120; i++) {
    const last = (await api(`/executions?workflowId=${wid}&limit=1`)).data[0];
    if (last && last.id !== before && last.stoppedAt) return api(`/executions/${last.id}?includeData=true`);
    await sleep(1000);
  }
  throw new Error(`run ${n} did not finish in 120 s`);
}

for (let n = 1; n <= 3; n++) {
  const ex = await runWorker(n);
  const ran = Object.keys(ex.data.resultData.runData);
  const now = await rows();
  const fresh = now.find((r) => r.client === 'Outage Test Co');
  const card = now.find((r) => r.id === carded.id);
  console.log(`      run ${n}: execution ${ex.id} ${ex.status}; nodes: ${ran.join(' > ')}`);
  const wantFresh = n < 3 ? 'retry' : 'failed';
  gate(fresh.status === wantFresh && fresh.attempts === n, `run ${n}: fresh request is ${wantFresh} after ${n} attempt(s)`, `${fresh.status}, attempts ${fresh.attempts}, last_error: ${String(fresh.last_error).slice(0, 90)}`);
  const cardWant = n < 3 ? 'retry' : 'failed';
  gate(card.status === cardWant && card.attempts === n && card.notion_url.includes('demo-oat-latte'), `run ${n}: carded row retried Slack only, kept its card`, `${card.status}, attempts ${card.attempts}`);
  const briefRuns = ex.data.resultData.runData['Write creative brief']?.[0]?.data;
  const briefItems = (briefRuns?.main?.[0]?.length ?? 0) + (briefRuns?.main?.[1]?.length ?? 0);
  gate(briefItems === 1, `run ${n}: Claude was called for the fresh request only`, `${briefItems} item(s) reached the brief step`);
  if (n === 3) gate(ran.includes('Alert ops: request failed'), 'run 3: gave-up alert attempted for both rows');
}

// Cleanup: remove the test row, restore the parked rows to briefed.
await c.call('n8n_manage_datatable', { action: 'deleteRows', tableId: TABLE, filter: { filters: [{ columnName: 'client', condition: 'eq', value: 'Outage Test Co' }] } });
await c.call('n8n_manage_datatable', { action: 'updateRows', tableId: TABLE, filter: { filters: [{ columnName: 'status', condition: 'eq', value: 'parked' }] }, data: { status: 'briefed' } });
await c.call('n8n_manage_datatable', { action: 'updateRows', tableId: TABLE, filter: { filters: [{ columnName: 'id', condition: 'eq', value: carded.id }] }, data: { status: 'briefed', attempts: 0, last_error: '' } });
c.close();
console.log(failed ? `\n${failed} check(s) failed` : '\nall failure-path checks passed');
process.exit(failed ? 1 : 0);
