// One-time setup for the payables desk on any n8n: the data tables, the desk's API key credential and the mock
// bank's folder. Safe to re-run: creates only what is missing. Run after scripts/bootstrap.mjs.
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { connect } from '../../scripts/mcp-client.mjs';
import { loadEnv, appendEnv, ROOT } from '../../scripts/env.mjs';

const S = 'string', N = 'number', D = 'date', B = 'boolean';
const cols = (spec) => spec.trim().split(/\s+/).map((c) => { const [name, t = 's'] = c.split(':'); return [name, { s: S, n: N, d: D, b: B }[t]]; });
export const TABLES = {
  pd_suppliers: cols('vat_id legal_name iban iban_verified_by iban_verified_at:d phone_on_file status payment_terms_days:n default_owner updated_at:d'),
  pd_agreements: cols('agreement_id vat_id kind description amount:n currency tolerance_pct:n cap_total:n valid_from valid_to budget_owner cost_centre status updated_at:d'),
  pd_changes: cols('change_id kind vat_id payload submitted_by status decided_by callback_confirmed:b reason submitted_at:d decided_at:d'),
  pd_invoices: cols('invoice_key vat_id supplier_name invoice_number doc_type invoice_date due_date currency subtotal:n vat:n total:n amount_due:n iban pay_iban reference agreement_id period status reasons terms_note approver decided_by run_id source received_at:d approval_requested_at:d escalated_at:d decided_at:d paid_at:d'),
  pd_runs: cols('run_id status prepared_by signed_by count:n total:n excluded problems file_name xml created_at:d signed_at:d'),
  pd_audit: cols('at:d entity entity_id event from_status to_status actor note'),
  pd_outbox: cols('recipient text ref status attempts:n last_error created_at:d sent_at:d'),
  pd_mock_bank_accounts: cols('iban holder_name'),
  ops_errors: cols('workflow node message execution_url at:d'),
};
const CREDENTIAL = 'Payables desk key';

if (import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const c = await connect();
  const existing = (await c.call('n8n_manage_datatable', { action: 'listTables', limit: 100 })).json?.data?.tables ?? [];
  for (const [name, columns] of Object.entries(TABLES)) {
    const found = existing.find((t) => t.name === name);
    if (found) { console.log(`table ${name}: exists (${found.id})`); continue; }
    const r = await c.call('n8n_manage_datatable', { action: 'createTable', name, columns: columns.map(([n, type]) => ({ name: n, type })) });
    if (!r.json?.success) throw new Error(`create ${name}: ${r.text.slice(0, 200)}`);
    console.log(`table ${name}: created (${r.json.data.id})`);
  }
  if (!loadEnv().PD_DESK_KEY) appendEnv('PD_DESK_KEY', randomBytes(24).toString('base64url'));
  const creds = (await c.call('n8n_manage_credentials', { action: 'list' })).json?.data?.credentials ?? [];
  const cred = creds.find((x) => x.name === CREDENTIAL);
  if (cred) console.log(`credential "${CREDENTIAL}": exists (${cred.id})`);
  else {
    const r = await c.call('n8n_manage_credentials', { action: 'create', name: CREDENTIAL, type: 'httpHeaderAuth', data: { name: 'X-Desk-Key', value: loadEnv().PD_DESK_KEY } });
    if (!r.json?.success) throw new Error(`create credential: ${r.text.slice(0, 200)}`);
    console.log(`credential "${CREDENTIAL}": created (${r.json.data.id}); the key is PD_DESK_KEY in .env`);
  }
  mkdirSync(join(ROOT, 'bank-mock', 'outbox'), { recursive: true });
  console.log('folder bank-mock/outbox: ready (the MOCK bank; gitignored)');
  c.close();
  console.log('\nnext: deploy error-alert, mock-bank, register, invoices, run, sweeper with --publish; extract and notifier without');
}
