// The gate for the lab itself: proves Claude's loop works end to end through the MCP server.
// validate -> create -> publish -> run good and bad inputs -> read executions -> load burst -> export -> delete.
// Needs `node scripts/n8n.mjs start` and `node scripts/bootstrap.mjs` first. Exit code 1 on any failure.
import { readFileSync, existsSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { ROOT, apiUrl } from './env.mjs';
import { connect } from './mcp-client.mjs';

const wf = JSON.parse(readFileSync(join(ROOT, 'fixtures/lab-smoke/workflow.json'), 'utf8'));
let failed = 0;
const gate = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`); if (!ok) failed++; return ok; };

const c = await connect({ timeoutMs: 120_000 });
let id;

// n8n refuses to delete a published workflow, and unpublishing finishes asynchronously ("still being unpublished").
// So: unpublish, retry the delete, then prove it is gone. A tool call that doesn't throw is not proof.
async function cleanup(wid) {
  await c.call('n8n_update_partial_workflow', { id: wid, operations: [{ type: 'deactivateWorkflow' }] });
  let d;
  for (let i = 0; i < 20; i++) {
    d = await c.call('n8n_delete_workflow', { id: wid });
    if (d.json?.success) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const after = await c.call('n8n_get_workflow', { id: wid });
  gate(d.json?.success === true && !after.json?.success, 'cleanup: smoke workflow unpublished, deleted, confirmed gone', d.json?.success ? '' : d.text.slice(0, 150));
}

// A leftover from an interrupted run keeps the webhook path busy; clear it first.
const prior = await c.call('n8n_list_workflows', {});
for (const w of prior.json?.data?.workflows ?? []) if (w.name === wf.name) { console.log(`      removing leftover ${w.id}`); await cleanup(w.id); }
try {
  const tools = await c.listTools();
  gate(tools.some((t) => t.name === 'n8n_test_workflow'), 'management tools loaded', `${tools.length} tools`);

  const h = await c.call('n8n_health_check', {});
  gate(h.json?.data?.status === 'ok', 'n8n reachable from MCP', h.json?.data?.status ?? h.text.slice(0, 120));

  const v = await c.call('validate_workflow', { workflow: wf, options: { profile: 'strict' } });
  const errs = v.json?.errors ?? v.json?.result?.errors ?? [];
  const warns = v.json?.warnings ?? v.json?.result?.warnings ?? [];
  gate(v.json?.valid === true || (v.json?.result?.valid === true), 'validate_workflow (strict)', `${errs.length} errors, ${warns.length} warnings${errs.length ? ': ' + JSON.stringify(errs).slice(0, 300) : ''}`);
  for (const w of warns.slice(0, 5)) console.log(`      warning: ${w.message ?? JSON.stringify(w)}`.slice(0, 200));

  const cr = await c.call('n8n_create_workflow', wf);
  id = cr.json?.data?.id;
  gate(!!id, 'n8n_create_workflow', id ?? cr.text.slice(0, 200));

  const act = await c.call('n8n_update_partial_workflow', { id, operations: [{ type: 'activateWorkflow' }] });
  if (!gate(act.json?.success === true, 'published (activateWorkflow)', act.json?.success ? '' : act.text.slice(0, 200))) throw new Error('not published; later gates would test the wrong thing');

  const run = (data) => c.call('n8n_test_workflow', { workflowId: id, method: 'trigger', triggerType: 'webhook', httpMethod: 'POST', webhookPath: 'lab-smoke', data, waitForResponse: true });
  // Publishing returns before n8n registers the production webhook; a call in that gap gets 404 "not registered".
  // Wait for registration with a probe that executes nothing (wrong method), so the run count below stays exact.
  let ready = false;
  for (let i = 0; i < 20 && !ready; i++) {
    const p = await fetch(`${apiUrl()}/webhook/lab-smoke`, { method: 'GET', signal: AbortSignal.timeout(5000) });
    const t = await p.text();
    ready = !/not registered/.test(t) || /POST/.test(t);
    if (!ready) await new Promise((r) => setTimeout(r, 500));
  }
  gate(ready, 'production webhook registered after publish');
  const good = await run({ email: '  Lead@Example.COM ', source: 'smoke' });
  const goodBody = JSON.stringify(good.json ?? good.text);
  gate(goodBody.includes('lead@example.com') && !good.isError, 'good input -> accepted, email normalised', goodBody.slice(0, 160));
  const bad = await run({ name: 'no email' });
  const badBody = JSON.stringify(bad.json ?? bad.text);
  gate(badBody.includes('valid email is required') || badBody.includes('400'), 'bad input -> rejected with 400', badBody.slice(0, 160));

  await new Promise((r) => setTimeout(r, 1500));
  const ex = await c.call('n8n_executions', { action: 'list', workflowId: id, limit: 10 });
  const list = ex.json?.data?.executions ?? ex.json?.data?.data ?? ex.json?.data ?? [];
  gate(Array.isArray(list) && list.length >= 2, 'n8n_executions lists both runs', `${Array.isArray(list) ? list.length : '?'} found`);
  if (Array.isArray(list) && list[0]?.id) {
    const one = await c.call('n8n_executions', { action: 'get', id: String(list[0].id), mode: 'summary' });
    const t = one.text;
    gate(/executionTime|duration/i.test(t), 'execution detail carries per-node timings', (t.match(/"executionTime":\s*\d+/) ?? ['none'])[0]);
  }

  const out = execFileSync(process.execPath, [join(ROOT, 'scripts/load-test.mjs'), '--url', `${apiUrl()}/webhook/lab-smoke`, '--n', '60', '--c', '6', '--body', join(ROOT, 'fixtures/lab-smoke/good.json'), '--workflow', id], { encoding: 'utf8', timeout: 180_000 });
  console.log(out.trim().split('\n').map((l) => `      ${l}`).join('\n'));
  gate(/errors 0 /.test(out), 'load burst: 60 requests, 0 errors');

  execFileSync(process.execPath, [join(ROOT, 'scripts/export-workflows.mjs')], { encoding: 'utf8', timeout: 60_000 });
  const exported = join(ROOT, 'workflows/lab-smoke.json');
  gate(existsSync(exported) && JSON.parse(readFileSync(exported, 'utf8')).nodes.length === wf.nodes.length, 'exported to workflows/ for git');
  rmSync(exported, { force: true });
} catch (e) {
  gate(false, 'unexpected error', e.message.slice(0, 300));
} finally {
  if (id) await cleanup(id);
  c.close();
}
console.log(failed ? `\n${failed} gate(s) failed` : '\nall gates passed');
process.exit(failed ? 1 : 0);
