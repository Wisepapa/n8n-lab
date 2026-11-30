// Gate 5 for the payables desk, end to end through the published flows: resets the desk's tables, builds the register
// through the API (four eyes), sends every fixture invoice, walks the approvals, the IBAN change, the escalation, three
// payment runs and the audit trail, then reports the four AP metrics. Claude, Slack and the mailbox are not used
// (no credentials yet): extraction and notifications have their own checks (extract-check.mjs).
// Usage: node flows/payables-desk/scenarios.mjs   (n8n running, desk deployed)
import { readFileSync, readdirSync, existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { connect } from '../../scripts/mcp-client.mjs';
import { api, apiUrl, loadEnv, ROOT } from '../../scripts/env.mjs';
import { TABLES } from './setup.mjs';

const fx = JSON.parse(readFileSync(join(ROOT, 'fixtures/payables-desk/desk.json'), 'utf8'));
const R = fx.roles;
const KEY = loadEnv().PD_DESK_KEY;
const OUTBOX = join(ROOT, 'bank-mock', 'outbox');
// The EPC schema stays where invoice-to-iso20022's setup downloaded it (a sibling checkout); it is read, never copied.
const XSD = process.env.PD_PAIN001_XSD ?? join(ROOT, '..', 'invoice-to-iso20022', 'vendor', 'epc', 'c2psp', 'EPC132-08_2025_V1.0_pain.001.001.09.xsd');
const c = await connect({ timeoutMs: 240_000 });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0, passed = 0;
const gate = (ok, label, detail = '') => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`); if (ok) passed++; else failed++; return ok; };
const section = (t) => console.log(`\n== ${t}`);
const post = async (path, body, key = KEY) => {
  const t0 = performance.now();
  const r = await fetch(`${apiUrl()}/webhook/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Desk-Key': key }, body: JSON.stringify(body) });
  const text = await r.text();
  let json; try { json = JSON.parse(text); } catch { json = { raw: text.slice(0, 300) }; }
  return { status: r.status, json, ms: performance.now() - t0 };
};

// ---- data table helpers ----
const tables = Object.fromEntries((await c.call('n8n_manage_datatable', { action: 'listTables', limit: 100 })).json.data.tables.map((t) => [t.name, t.id]));
const eq = (columnName, value) => ({ columnName, condition: 'eq', value });
async function rows(name, filters) {
  const out = []; let cursor;
  for (let page = 0; page < 50; page++) {
    const r = await c.call('n8n_manage_datatable', { action: 'getRows', tableId: tables[name], limit: 100, ...(cursor ? { cursor } : {}), ...(filters ? { filter: { filters } } : {}) });
    const d = r.json?.data ?? {};
    const got = d.rows ?? d.data ?? [];
    out.push(...got);
    cursor = d.nextCursor ?? d.cursor ?? null;
    if (!cursor || got.length < 100) break;
  }
  return out;
}
const update = async (name, filters, data) => { const r = await c.call('n8n_manage_datatable', { action: 'updateRows', tableId: tables[name], filter: { filters }, data }); if (!r.json?.success) throw new Error(`update ${name}: ${r.text.slice(0, 200)}`); };
async function waitFor(label, fn, ms = 30_000) { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(500); } return gate(false, `timed out waiting: ${label}`); }

// ---- dates ----
const today = new Date();
const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const addDays = (s, n) => { const [y, m, d] = s.split('-').map(Number); return ymd(new Date(y, m - 1, d + n)); };
const tok = (v) => (typeof v !== 'string' ? v : v
  .replace(/\{\{day:(\d+)\}\}/, (_, D) => ymd(new Date(today.getFullYear(), today.getMonth(), Math.min(Number(D), today.getDate()))))
  .replace(/\{\{monthstart:(-?\d+)\}\}/, (_, k) => ymd(new Date(today.getFullYear(), today.getMonth() + Number(k), 1)))
  .replace(/\{\{monthend:(-?\d+)\}\}/, (_, k) => ymd(new Date(today.getFullYear(), today.getMonth() + Number(k) + 1, 0))));
const resolve = (o) => {
  const out = JSON.parse(JSON.stringify(o), (k, v) => tok(v));
  if (typeof out.due_date === 'string' && out.due_date.startsWith('{{plus:')) out.due_date = addDays(out.invoice_date, Number(out.due_date.match(/-?\d+/)[0]));
  return out;
};
const month = ymd(today).slice(0, 7);

async function runWorkflow(name, triggerNodeName) {
  const wid = (await c.call('n8n_list_workflows', {})).json.data.workflows.find((w) => w.name === name).id;
  const before = (await api(`/executions?workflowId=${wid}&limit=1`)).data[0]?.id;
  const r = await c.call('n8n_test_workflow', { workflowId: wid, method: 'direct', timeoutMs: 120_000, ...(triggerNodeName ? { triggerNodeName } : {}) });
  if (!r.json?.success) throw new Error(`run ${name}: ${r.text.slice(0, 300)}`);
  for (let i = 0; i < 120; i++) {
    const last = (await api(`/executions?workflowId=${wid}&limit=1`)).data[0];
    if (last && last.id !== before && last.stoppedAt) return api(`/executions/${last.id}?includeData=true`);
    await sleep(1000);
  }
  throw new Error(`${name} did not finish in 120 s`);
}

// =================================================================================================================
section('0. reset the desk (test data only)');
for (const name of Object.keys(TABLES).filter((t) => t.startsWith('pd_'))) {
  await c.call('n8n_manage_datatable', { action: 'deleteRows', tableId: tables[name], filter: { filters: [{ columnName: 'id', condition: 'gte', value: 0 }] } });
}
for (const f of existsSync(OUTBOX) ? readdirSync(OUTBOX) : []) rmSync(join(OUTBOX, f));
const left = (await Promise.all(Object.keys(TABLES).filter((t) => t.startsWith('pd_')).map((t) => rows(t)))).reduce((s, r) => s + r.length, 0);
gate(left === 0, 'all desk tables empty, mock bank outbox empty', `${left} rows left`);

// =================================================================================================================
section('1. the register: suppliers and agreements, four eyes');
const supplierChange = (s) => ({ kind: 'new_supplier', submitted_by: R.clerk, vat_id: s.vat_id, legal_name: s.legal_name, iban: s.iban, phone_on_file: s.phone_on_file, payment_terms_days: s.payment_terms_days, default_owner: s.default_owner });
const agreementChange = (s) => ({ kind: 'agreement', submitted_by: R.clerk, vat_id: s.vat_id, ...resolve(s.agreement) });
const s01 = fx.suppliers[0];
const ch = await post('pd-register-change', supplierChange(s01));
gate(ch.status === 202 && ch.json.status === 'pending', 'new supplier is pending, not yet trusted', `${ch.status} ${ch.json.status}`);
gate((await rows('pd_suppliers', [eq('vat_id', s01.vat_id)])).length === 0, 'a pending supplier is not in the register');
const resent = await post('pd-register-change', supplierChange(s01));
gate(resent.status === 200 && resent.json.status === 'already_submitted', 'the same change sent twice is stored once', `${resent.status}`);
const self = await post('pd-register-decision', { change_id: ch.json.change_id, decision: 'approve', decided_by: R.clerk.toUpperCase() });
gate(self.status === 403 && self.json.error === 'four_eyes', 'the submitter cannot approve their own change (even in capitals)', `${self.status} ${self.json.error}`);
const approved = await post('pd-register-decision', { change_id: ch.json.change_id, decision: 'approve', decided_by: R.fm });
gate(approved.status === 200 && approved.json.status === 'applied', 'a second person approves: applied', `${approved.status}`);
const sup01 = (await rows('pd_suppliers', [eq('vat_id', s01.vat_id)]))[0];
gate(sup01?.status === 'trusted' && sup01.iban === s01.iban && sup01.iban_verified_by === R.fm, 'supplier is trusted, IBAN verified by the approver', `${sup01?.status}, verified by ${sup01?.iban_verified_by}`);
const twice = await post('pd-register-decision', { change_id: ch.json.change_id, decision: 'approve', decided_by: R.fm });
gate(twice.status === 409, 'deciding an applied change again: 409', `${twice.status}`);
const badIban = await post('pd-register-change', { ...supplierChange(fx.suppliers[1]), iban: fx.suppliers[1].iban.replace(/.$/, (d) => String((Number(d) + 1) % 10)) });
gate(badIban.status === 400, 'a new supplier with a bad IBAN check digit is refused (400)', `${badIban.status}`);
const wrongKey = await post('pd-register-change', supplierChange(fx.suppliers[1]), 'wrong-key');
gate(wrongKey.status === 403, 'wrong API key: 403', `${wrongKey.status}`);

let applied = 1;
for (const s of fx.suppliers.slice(1)) {
  const a = await post('pd-register-change', supplierChange(s));
  const b = await post('pd-register-decision', { change_id: a.json.change_id, decision: 'approve', decided_by: R.fm });
  if (a.status === 202 && b.status === 200) applied++;
}
let agreements = 0;
for (const s of fx.suppliers.filter((x) => x.agreement)) {
  const a = await post('pd-register-change', agreementChange(s));
  const b = await post('pd-register-decision', { change_id: a.json.change_id, decision: 'approve', decided_by: R.fm });
  if (a.status === 202 && b.status === 200) agreements++;
}
const bogus = await post('pd-register-change', { ...agreementChange(fx.suppliers[14]), agreement_id: 'AG-S15-BOGUS', amount: 9999 });
const refused = await post('pd-register-decision', { change_id: bogus.json.change_id, decision: 'refuse', decided_by: R.fm, reason: 'No such contract' });
gate(refused.status === 200 && refused.json.status === 'refused', 'a refused agreement change is not applied', `${refused.status}`);
const supRows = await rows('pd_suppliers');
const agRows = await rows('pd_agreements');
gate(applied === 15 && supRows.length === 15 && supRows.every((s) => s.status === 'trusted'), '15 suppliers trusted through four eyes', `${supRows.length}`);
gate(agreements === 13 && agRows.length === 13 && !agRows.some((a) => a.agreement_id === 'AG-S15-BOGUS'), '13 agreements active; the refused one is absent', `${agRows.length}`);
const ins = await c.call('n8n_manage_datatable', { action: 'insertRows', tableId: tables.pd_mock_bank_accounts, data: fx.bank });
gate(ins.json?.success === true, `mock bank: ${fx.bank.length} account records loaded (the bank's data, not the desk's)`);

// =================================================================================================================
section('2. invoices: every fixture through the checks');
const results = {};
const intakeMs = [];
for (const inv of fx.invoices) {
  const body = resolve(inv.body);
  const r = await post('pd-invoice', body);
  results[inv.ref] = { ...r, body };
  const e = inv.expect;
  if (e.status === 'already_received') { gate(r.status === 200 && r.json.status === 'already_received', `${inv.case}: answered already_received, no second row`, `${r.status}`); continue; }
  intakeMs.push(r.ms);
  const reasons = r.json.reasons ?? [];
  let ok = r.status === 202 && r.json.status === e.status && e.reasons.every((x) => reasons.includes(x)) && (!e.exact || reasons.length === 0);
  if (e.approver) ok = ok && r.json.approver === e.approver;
  if (e.due_plus) ok = ok && r.json.due_date === addDays(body.invoice_date, e.due_plus) && !!r.json.terms_note;
  gate(ok, `${inv.case}: ${e.status}${e.reasons.length ? ` (${e.reasons.join(', ')})` : ''}`, `${r.status} ${r.json.status} [${reasons.join(', ')}]${r.json.approver ? ` -> ${r.json.approver}` : ''}, ${Math.round(r.ms)} ms`);
  if (e.supplier_after) gate((await rows('pd_suppliers', [eq('vat_id', body.vat_id)]))[0]?.status === e.supplier_after, `the supplier went ${e.supplier_after} (its other invoices are held too)`);
}
const invRows = await rows('pd_invoices');
gate(invRows.length === fx.invoices.length - 1, `${fx.invoices.length - 1} invoice rows: the resent duplicate made none`, `${invRows.length}`);
const bad = await post('pd-invoice', { vat_id: 'EL999000011', supplier_name: 'x' });
gate(bad.status === 400 && bad.json.error === 'validation_error', 'a malformed invoice: 400 with the expected shape', `${bad.status}`);
const held = invRows.filter((r) => r.status !== 'approved');
const told = await rows('pd_outbox');
gate(held.every((r) => told.some((m) => m.ref === `invoice|${r.invoice_key}`)), `every held or approval invoice queued a message (${held.length})`);
const ibanMsg = told.find((m) => m.ref === `invoice|${results['S12-new-iban'].json.invoice_key}`);
gate(/number on file \(\+30/.test(ibanMsg?.text ?? ''), 'the IBAN-change message tells the clerk to call the number on file', (ibanMsg?.text ?? '').slice(0, 90));

// =================================================================================================================
section('3. approvals');
const key = (ref) => results[ref].json.invoice_key;
const decide = (ref, decision, by, reason) => post('pd-approval', { invoice_key: key(ref), decision, decided_by: by, ...(reason ? { reason } : {}) });
let r = await decide('S13-A', 'approve', R.marketing);
gate(r.status === 403 && r.json.error === 'not_the_approver', 'someone other than the budget owner: 403', `${r.status}`);
r = await decide('S07-over', 'reject', R.it);
gate(r.status === 400, 'a rejection without a reason: 400 (the supplier must be told why)', `${r.status}`);
r = await decide('S13-A', 'approve', R.ops);
gate(r.status === 200 && r.json.status === 'approved', 'the budget owner approves', `${r.status}`);
r = await decide('S13-A', 'approve', R.ops);
gate(r.status === 409, 'deciding twice: 409', `${r.status}`);
for (const [ref, by] of [['S09-no-agreement', R.ops], ['S05-missing-po', R.ops], ['S06-cap', R.marketing]]) {
  r = await decide(ref, 'approve', by);
  gate(r.status === 200, `${ref}: approved by ${by}`, `${r.status}`);
}
r = await decide('S07-over', 'reject', R.it, 'Overbilled: the plan is EUR 210 a month');
gate(r.status === 200 && r.json.status === 'rejected', 'over-tolerance invoice rejected by its owner', `${r.status}`);
gate((await rows('pd_outbox', [eq('ref', `rejected|${key('S07-over')}`)])).length === 1, 'the clerk is asked to tell the supplier why');

// =================================================================================================================
section('4. IBAN change for the supplier that emailed new bank details');
const s12 = fx.suppliers.find((s) => s.id === 'S12');
const chg = await post('pd-register-change', { kind: 'iban_change', submitted_by: R.clerk, vat_id: s12.vat_id, iban: s12.new_iban });
gate(chg.status === 202, 'IBAN change submitted: pending', `${chg.status}`);
r = await post('pd-register-decision', { change_id: chg.json.change_id, decision: 'approve', decided_by: R.clerk, callback_confirmed: true });
gate(r.status === 403, 'the clerk who submitted it cannot approve it', `${r.status}`);
r = await post('pd-register-decision', { change_id: chg.json.change_id, decision: 'approve', decided_by: R.fm });
gate(r.status === 422 && r.json.error === 'callback_required', 'approval without the call-back: 422', `${r.status}`);
r = await post('pd-register-decision', { change_id: chg.json.change_id, decision: 'approve', decided_by: R.fm, callback_confirmed: true });
const s12row = (await rows('pd_suppliers', [eq('vat_id', s12.vat_id)]))[0];
gate(r.status === 200 && s12row.status === 'trusted' && s12row.iban === s12.new_iban, 'after the call-back, the new IBAN is verified and the supplier trusted again', `${r.status}, ${s12row.status}`);

// =================================================================================================================
section('5. hourly sweeper: escalation after 48 h, nudge for a missing expected invoice');
await update('pd_invoices', [eq('invoice_key', key('S13-B'))], { approval_requested_at: new Date(Date.now() - 49 * 3600e3).toISOString() });
let ex = await runWorkflow('payables-sweeper', 'Every hour');
gate(ex.status === 'success', 'sweeper run', `execution ${ex.id} ${ex.status}`);
let b13 = (await rows('pd_invoices', [eq('invoice_key', key('S13-B'))]))[0];
gate(b13.approver === R.fm && !!b13.escalated_at, 'unanswered for 49 h: escalated to the finance manager', `${b13.approver}`);
const nudges = (await rows('pd_outbox')).filter((m) => m.ref.startsWith('nudge|'));
if (today.getDate() >= 10) gate(nudges.length === 1 && nudges[0].ref === `nudge|AG-S15-MEDIA|${month}`, 'one nudge: the fixed agreement with no invoice this month', nudges.map((m) => m.ref).join(', '));
else console.log('SKIP  nudge check: before day 10 of the month');
ex = await runWorkflow('payables-sweeper', 'Every hour');
const after2 = await rows('pd_outbox');
gate(after2.filter((m) => m.ref.startsWith('nudge|')).length === nudges.length && after2.filter((m) => m.ref.startsWith('escalated|')).length === 1, 'a second sweep sends nothing twice');
r = await decide('S13-B', 'approve', R.ops);
gate(r.status === 403, 'the original approver can no longer decide it', `${r.status}`);
r = await decide('S13-B', 'approve', R.fm);
gate(r.status === 200, 'the finance manager approves the escalated invoice', `${r.status}`);

// =================================================================================================================
section('6. payment run 1: one invalid payment blocks the whole run');
const victim = (await rows('pd_invoices', [eq('invoice_key', key('inv7'))]))[0];
await update('pd_invoices', [eq('invoice_key', victim.invoice_key)], { amount_due: 95.005 }); // an edit made outside the desk
const approvedBefore = (await rows('pd_invoices', [eq('status', 'approved')])).length;
r = await post('pd-run-prepare', { prepared_by: R.clerk });
gate(r.status === 422 && r.json.status === 'blocked' && r.json.problems.some((p) => p.includes(victim.invoice_number)), 'run blocked, naming the bad payment', `${r.status} ${JSON.stringify(r.json.problems ?? r.json).slice(0, 120)}`);
gate(!existsSync(OUTBOX) || readdirSync(OUTBOX).length === 0, 'no file reached the bank');
gate((await rows('pd_invoices', [eq('status', 'approved')])).length === approvedBefore, 'every invoice is still approved, ready for the next run');
await update('pd_invoices', [eq('invoice_key', victim.invoice_key)], { amount_due: 95 });

// =================================================================================================================
section('7. payment run 2: payee-name check, four eyes, sign-off, file');
const toPay = await rows('pd_invoices', [eq('status', 'approved')]);
r = await post('pd-run-prepare', { prepared_by: R.clerk });
const run2 = r.json;
const ex2 = Object.fromEntries((run2.excluded ?? []).map((e) => [e.invoice_key, e.reason]));
gate(r.status === 200 && run2.status === 'awaiting_signoff', 'run prepared, waiting for sign-off', `${r.status} ${run2.count} payments, EUR ${run2.total}`);
gate(ex2[key('S11-close-match')] === 'vop_close_match', 'bank says Close Match: left out');
gate(ex2[key('S14-no-match')] === 'vop_no_match', 'bank says No Match: left out');
gate(ex2[key('S12-before-change')] === 'supplier_changed_since_approval', 'approved before its IBAN changed: left out for a re-check');
gate(run2.count === toPay.length - 3, `${toPay.length - 3} of ${toPay.length} approved invoices in the run`, `${run2.count}`);
await waitFor('included invoices marked in_run', async () => (await rows('pd_invoices', [eq('status', 'in_run')])).length === run2.count);
r = await post('pd-run-prepare', { prepared_by: R.clerk });
gate(r.status === 409, 'a second run while one waits: 409', `${r.status}`);
r = await post('pd-run-signoff', { run_id: run2.run_id, signed_by: R.clerk, decision: 'sign' });
gate(r.status === 403, 'the preparer cannot sign their own run', `${r.status}`);
r = await post('pd-run-signoff', { run_id: run2.run_id, signed_by: R.fm, decision: 'sign' });
gate(r.status === 200 && r.json.status === 'sent', 'the finance manager signs: sent', `${r.status} ${r.json.file ?? JSON.stringify(r.json)}`);
const file = join(ROOT, r.json.file ?? 'missing');
gate(existsSync(file), 'the pain.001 file is in the mock bank folder', r.json.file);
const xml = existsSync(file) ? readFileSync(file, 'utf8') : '';
const nb = Number(xml.match(/<GrpHdr>.*?<NbOfTxs>(\d+)</s)?.[1]);
const sum = xml.match(/<GrpHdr>.*?<CtrlSum>([\d.]+)</s)?.[1];
gate(nb === run2.count && sum === run2.total, 'file header: payment count and control sum match the run', `${nb}, ${sum}`);
let xsd = 'not run';
const PYTHON = process.env.PYTHON ?? (process.platform === 'win32' ? 'python' : 'python3'); // needs lxml
try { xsd = execFileSync(PYTHON, ['-I', '-c', 'import sys\nfrom lxml import etree\ns=etree.XMLSchema(etree.parse(sys.argv[1]))\nok=s.validate(etree.parse(sys.argv[2]))\nprint("valid" if ok else "invalid: " + "; ".join(str(e) for e in s.error_log)[:400])', XSD, file], { encoding: 'utf8' }).trim(); } catch (e) { xsd = `error: ${e.message.slice(0, 200)}`; }
gate(xsd === 'valid', 'the file validates against the EPC pain.001.001.09 schema (read from invoice-to-iso20022/vendor, not copied)', xsd);
gate(fx.suppliers.filter((s) => ['S11', 'S14'].includes(s.id)).every((s) => !xml.includes(s.iban)) && !xml.includes(s12.iban), 'no left-out IBAN appears in the file');
const s12inv = (await rows('pd_invoices', [eq('invoice_key', key('S12-before-change'))]))[0];
gate(s12inv.status === 'exception', 'left-out invoices are back with the clerk as exceptions', s12inv.reasons);
await waitFor('invoices marked sent', async () => (await rows('pd_invoices', [eq('status', 'sent_to_bank')])).length === run2.count);
gate((await rows('pd_invoices', [eq('status', 'sent_to_bank')])).length === run2.count, `${run2.count} invoices sent_to_bank`);

// =================================================================================================================
section('8. payment run 3: a change between preparing and signing blocks the run');
const fresh = resolve({ ...fx.invoices[3].body, invoice_number: 'S04-2001', subtotal: 100, vat: 24, total: 124, amount_due: 124 });
r = await post('pd-invoice', fresh);
gate(r.json.status === 'approved', 'a new clean invoice, approved by rule', `${r.json.status}`);
const run3 = (await post('pd-run-prepare', { prepared_by: R.clerk })).json;
gate(run3.status === 'awaiting_signoff' && run3.count === 1, 'run 3 prepared with 1 payment', `${run3.status} ${run3.count}`);
await waitFor('run 3 invoice in_run', async () => (await rows('pd_invoices', [eq('run_id', run3.run_id)])).length === 1);
const s04 = fx.suppliers.find((s) => s.id === 'S04');
r = await post('pd-invoice', { ...fresh, invoice_number: 'S04-2002', iban: fx.suppliers.find((s) => s.id === 'S09').iban });
gate(r.json.reasons?.includes('iban_changed'), 'meanwhile an invoice asks for a different IBAN: the supplier goes on hold', `${r.json.reasons}`);
r = await post('pd-run-signoff', { run_id: run3.run_id, signed_by: R.fm, decision: 'sign' });
gate(r.status === 409 && r.json.status === 'blocked', 'sign-off re-checks and blocks the run', `${r.status} ${JSON.stringify(r.json.problems ?? r.json).slice(0, 120)}`);
gate(!existsSync(join(OUTBOX, `${run3.run_id}.xml`)), 'no file for run 3');
await waitFor('run 3 invoice released', async () => (await rows('pd_invoices', [eq('invoice_number', 'S04-2001')]))[0]?.status === 'approved');
gate((await rows('pd_invoices', [eq('invoice_number', 'S04-2001')]))[0]?.status === 'approved', 'its invoice is back to approved for the next run');
gate((await rows('pd_suppliers', [eq('vat_id', s04.vat_id)]))[0]?.status === 'on_hold', 'and the supplier stays on hold until a call-back');

// =================================================================================================================
section('8b. payment run 4: cancelled by the signer');
r = await post('pd-invoice', { ...fresh, vat_id: s12.vat_id, supplier_name: s12.legal_name, invoice_number: 'S12-2001', iban: s12.new_iban, subtotal: 100, vat: 0, vat_rate: 0, total: 100, amount_due: 100 });
gate(r.json.status === 'approved', 'an invoice to the newly verified IBAN, approved by rule', `${r.json.status} ${r.json.reasons}`);
const run4 = (await post('pd-run-prepare', { prepared_by: R.clerk })).json;
gate(run4.status === 'awaiting_signoff' && run4.count === 1, 'run 4 prepared: the held supplier is left out, the verified one is in', `${run4.status} ${run4.count}, left out: ${(run4.excluded ?? []).map((e) => e.reason)}`);
await waitFor('run 4 invoice in_run', async () => (await rows('pd_invoices', [eq('run_id', run4.run_id)])).length === 1);
r = await post('pd-run-signoff', { run_id: run4.run_id, signed_by: R.fm, decision: 'cancel' });
gate(r.status === 200 && r.json.status === 'cancelled', 'cancelled', `${r.status}`);
await waitFor('run 4 invoice released', async () => (await rows('pd_invoices', [eq('invoice_number', 'S12-2001')]))[0]?.status === 'approved');
gate(!existsSync(join(OUTBOX, `${run4.run_id}.xml`)), 'no file for a cancelled run');
await sleep(1500);

// =================================================================================================================
section('9. audit trail: every invoice state is recorded');
const audit = await rows('pd_audit');
const finalInv = await rows('pd_invoices');
const lastFor = (k) => audit.filter((a) => a.entity === 'invoice' && a.entity_id === k).sort((a, b) => new Date(a.at) - new Date(b.at) || a.id - b.id).at(-1);
const mismatched = finalInv.filter((i) => lastFor(i.invoice_key)?.to_status !== i.status);
gate(mismatched.length === 0, `each invoice's last audit row matches its status (${finalInv.length} invoices, ${audit.length} audit rows)`, mismatched.map((i) => `${i.invoice_number}: ${lastFor(i.invoice_key)?.to_status} vs ${i.status}`).join('; ').slice(0, 300));
const changes = await rows('pd_changes');
gate(changes.every((ch2) => audit.some((a) => a.entity === 'register_change' && a.entity_id === ch2.change_id && a.to_status === ch2.status)), `each register change's state is in the audit trail (${changes.length})`);

// =================================================================================================================
section('10. the four AP metrics on this fixture set');
const intake = fx.invoices.filter((i) => i.expect.status !== 'already_received').map((i) => ({ ref: i.ref, status: results[i.ref].json.status }));
const total = intake.length;
const excIntake = intake.filter((i) => i.status === 'exception').length;
const leftOut = Object.keys(ex2).length;
const autoSent = finalInv.filter((i) => i.decided_by === 'desk (rule)' && i.status === 'sent_to_bank').length;
const approvalsByPeople = audit.filter((a) => a.entity === 'invoice' && a.event === 'decided').length;
const runsSigned = 1;
const m = {
  invoices: total,
  exception_rate_intake: excIntake / total,
  exception_rate_incl_run: (excIntake + leftOut) / total,
  straight_through_rate: autoSent / total,
  approvals_by_people: approvalsByPeople,
  exceptions_for_clerk: excIntake + leftOut,
  intake_ms_p50: [...intakeMs].sort((a, b) => a - b)[Math.floor(intakeMs.length / 2)],
  intake_ms_max: Math.max(...intakeMs),
};
console.log(JSON.stringify(m, null, 2));
writeFileSync(join(ROOT, 'flows/payables-desk/results.json'), `${JSON.stringify({ at: new Date().toISOString(), passed, failed, metrics: m, run: { run_id: run2.run_id, count: run2.count, total: run2.total, excluded: run2.excluded }, xsd }, null, 2)}\n`);

c.close();
console.log(`\n${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
