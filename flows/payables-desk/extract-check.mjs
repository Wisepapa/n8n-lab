// Gate 5 for the two workflows that wait for real accounts (Claude, the mailbox, Slack). Run after scenarios.mjs.
// - extract, pinned: a pinned upload, PDF text and Claude reading go through the real HTTP call into the desk's checks.
// - extract, failure: Claude has no credential, so the reader fails 3 times and the clerk gets a message.
// - extract, scan: a PDF with no text layer goes to the clerk without calling Claude.
// - notifier, failure: Slack has no credential, so messages stay queued with attempts counted.
// - notifier, routing: a message for a person goes to #payables, an alert addressed to #ops-alerts goes there.
// - notifier, pinned: a pinned Slack answer marks the right rows sent (item pairing across 3 rows).
// Usage: node flows/payables-desk/extract-check.mjs
import { connect } from '../../scripts/mcp-client.mjs';
import { api } from '../../scripts/env.mjs';

const c = await connect({ timeoutMs: 300_000 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
const gate = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`); if (!ok) failed++; };
const tables = Object.fromEntries((await c.call('n8n_manage_datatable', { action: 'listTables', limit: 100 })).json.data.tables.map((t) => [t.name, t.id]));
const wfs = Object.fromEntries((await c.call('n8n_list_workflows', {})).json.data.workflows.map((w) => [w.name, w.id]));
const eq = (columnName, value) => ({ columnName, condition: 'eq', value });
const rows = async (t, filters) => (await c.call('n8n_manage_datatable', { action: 'getRows', tableId: tables[t], limit: 100, ...(filters ? { filter: { filters } } : {}) })).json.data.rows;
const setRows = (t, filters, data) => c.call('n8n_manage_datatable', { action: 'updateRows', tableId: tables[t], filter: { filters }, data });

async function run(name, args) {
  const wid = wfs[name];
  const before = (await api(`/executions?workflowId=${wid}&limit=1`)).data[0]?.id;
  const r = await c.call('n8n_test_workflow', { workflowId: wid, timeoutMs: 240_000, ...args });
  if (!r.json?.success) throw new Error(`${name}: ${r.text.slice(0, 300)}`);
  for (let i = 0; i < 180; i++) {
    const last = (await api(`/executions?workflowId=${wid}&limit=1`)).data[0];
    if (last && last.id !== before && last.stoppedAt) return api(`/executions/${last.id}?includeData=true`);
    await sleep(1000);
  }
  throw new Error(`${name}: no finished execution in 180 s`);
}
const ran = (ex) => Object.keys(ex.data.resultData.runData);

// Park the scenario's queued messages so the notifier checks see only their own; remove this script's earlier invoice.
await setRows('pd_outbox', [eq('status', 'queued')], { status: 'parked' });
await c.call('n8n_manage_datatable', { action: 'deleteRows', tableId: tables.pd_invoices, filter: { filters: [eq('invoice_number', 'S09-3001')] } });

const upload = { 'Upload an invoice': [{ json: { Invoice: { filename: 'S09-3001.pdf', mimetype: 'application/pdf' }, 'Your email': 'ap.clerk@halcyon.example', submittedAt: new Date().toISOString(), formMode: 'test' } }] };
const text = { 'Read PDF text (upload)': [{ json: { numpages: 1, text: 'Olive Grove Catering, VAT EL999000099. INVOICE S09-3001. Date 2026-11-28. Lunch for 12, staff meeting. Net 100.00, VAT 24% 24.00, Total EUR 124.00. Pay to IBAN GR6499900010000000000000009.' } }] };
const today = new Date().toISOString().slice(0, 10);
const extraction = { 'Read the invoice': [{ json: { output: { vat_id: 'EL999000099', supplier_name: 'Olive Grove Catering', invoice_number: 'S09-3001', doc_type: 'invoice', invoice_date: today, due_date: null, currency: 'EUR', subtotal: 100, vat: 24, vat_rate: 24, total: 124, deposit: null, amount_due: 124, iban: 'GR6499900010000000000000009', reference: null } } }] };

let ex = await run('payables-extract', { method: 'pinned', triggerNodeName: 'Upload an invoice', pinData: { ...upload, ...text, ...extraction } });
const inv = (await rows('pd_invoices', [eq('invoice_number', 'S09-3001')]))[0];
gate(ex.status === 'success' && ran(ex).includes('Send to the desk checks'), 'extract (pinned): the reading went through the invoice endpoint', `execution ${ex.id} ${ex.status}; ${ran(ex).join(' > ')}`);
gate(inv?.source === 'upload' && inv?.status === 'awaiting_approval' && inv?.reasons === 'no_agreement', 'the desk checked it like any other invoice', `${inv?.status} [${inv?.reasons}] from ${inv?.source}`);

ex = await run('payables-extract', { method: 'pinned', triggerNodeName: 'Upload an invoice', pinData: { ...upload, ...text } });
const readFailed = (await rows('pd_outbox')).filter((m) => m.ref.startsWith('read_failed|'));
gate(ran(ex).includes('Tell clerk: could not read') && !ran(ex).includes('Send to the desk checks'), 'extract (no Claude credential): fails, nothing reaches the desk', ran(ex).join(' > '));
gate(readFailed.length >= 1, 'the clerk is told Claude could not read it', (readFailed.at(-1)?.text ?? '').slice(0, 110));

ex = await run('payables-extract', { method: 'pinned', triggerNodeName: 'Upload an invoice', pinData: { ...upload, 'Read PDF text (upload)': [{ json: { numpages: 1, text: '' } }] } });
gate(ran(ex).includes('Tell clerk: no text layer') && !ran(ex).includes('Read the invoice'), 'extract (scan, no text layer): clerk told, Claude not called', ran(ex).join(' > '));

// Notifier: three fresh messages (two for people, one alert for a channel), with everything else parked (the extract
// checks above queued messages too).
await setRows('pd_outbox', [eq('status', 'queued')], { status: 'parked' });
const now = new Date().toISOString();
const fresh = [['ap.clerk@halcyon.example', 1], ['finance.manager@halcyon.example', 2], ['#ops-alerts', 3]];
await c.call('n8n_manage_datatable', { action: 'insertRows', tableId: tables.pd_outbox, data: fresh.map(([recipient, i]) => ({ recipient, text: `notifier check ${i}`, ref: `notifier-check|${i}`, status: 'queued', attempts: 0, created_at: now })) });
ex = await run('payables-notifier', { method: 'direct' });
let mine = (await rows('pd_outbox')).filter((m) => m.ref.startsWith('notifier-check|'));
gate(mine.length === 3 && mine.every((m) => m.status === 'queued' && m.attempts === 1 && m.last_error), 'notifier (no Slack credential): all three stay queued, attempt counted, error kept', mine.map((m) => `${m.status}/${m.attempts}: ${String(m.last_error).slice(0, 50)}`).join('; '));
const picked = (ex.data.resultData.runData['Pick the channel']?.[0]?.data?.main?.[0] ?? []).map((i) => i.json);
const to = (n) => picked.find((j) => j.ref === `notifier-check|${n}`);
gate(to(1)?.channel === '#payables' && to(1)?.slack_text.startsWith('*For ap.clerk@halcyon.example:*') && to(2)?.channel === '#payables' && to(3)?.channel === '#ops-alerts' && to(3)?.slack_text === 'notifier check 3',
  'notifier (routing): messages for people go to #payables naming them; the alert goes to #ops-alerts', picked.map((j) => `${j.ref} > ${j.channel}`).join('; '));
ex = await run('payables-notifier', { method: 'pinned', triggerNodeName: 'Every minute', pinData: { 'Every minute': [{ json: { timestamp: now } }], 'Post to Slack': [0, 1, 2].map((i) => ({ json: { ok: true, ts: String(i + 1) }, pairedItem: { item: i } })) } });
mine = (await rows('pd_outbox')).filter((m) => m.ref.startsWith('notifier-check|'));
gate(mine.length === 3 && mine.every((m) => m.status === 'sent' && m.sent_at), 'notifier (pinned Slack answer): all three rows marked sent, each its own', mine.map((m) => `${m.ref}: ${m.status}`).join('; '));

// Restore.
await c.call('n8n_manage_datatable', { action: 'deleteRows', tableId: tables.pd_outbox, filter: { filters: [{ columnName: 'ref', condition: 'like', value: 'notifier-check|%' }] } });
await setRows('pd_outbox', [eq('status', 'parked')], { status: 'queued' });
c.close();
console.log(failed ? `\n${failed} check(s) failed` : '\nall extract and notifier checks passed');
process.exit(failed ? 1 : 0);
