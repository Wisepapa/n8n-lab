// One-time setup for the creative desk on any n8n: the two data tables and the intake key credential.
// Safe to re-run: finds what exists and creates only what's missing. Run after scripts/bootstrap.mjs.
import { randomBytes } from 'node:crypto';
import { connect } from '../../scripts/mcp-client.mjs';
import { loadEnv, appendEnv } from '../../scripts/env.mjs';

const S = 'string';
const TABLES = {
  creative_requests: [
    ['request_key', S], ['client', S], ['title', S], ['deliverable', S], ['deadline', S], ['brief', S], ['requested_by', S],
    ['status', S], ['attempts', 'number'], ['priority', S], ['notion_url', S], ['last_error', S], ['brief_summary', S],
    ['received_at', 'date'], ['briefed_at', 'date'],
  ],
  ops_errors: [['workflow', S], ['node', S], ['message', S], ['execution_url', S], ['at', 'date']],
};
const CREDENTIAL = 'Creative desk intake key';

const c = await connect();
const existing = (await c.call('n8n_manage_datatable', { action: 'listTables', limit: 100 })).json?.data?.tables ?? [];
for (const [name, cols] of Object.entries(TABLES)) {
  const found = existing.find((t) => t.name === name);
  if (found) { console.log(`table ${name}: exists (${found.id})`); continue; }
  const r = await c.call('n8n_manage_datatable', { action: 'createTable', name, columns: cols.map(([n, type]) => ({ name: n, type })) });
  if (!r.json?.success) throw new Error(`create ${name}: ${r.text.slice(0, 200)}`);
  console.log(`table ${name}: created (${r.json.data.id})`);
}

if (!loadEnv().DESK_INTAKE_KEY) appendEnv('DESK_INTAKE_KEY', randomBytes(24).toString('base64url'));
const creds = (await c.call('n8n_manage_credentials', { action: 'list' })).json?.data?.credentials ?? [];
const cred = creds.find((x) => x.name === CREDENTIAL);
if (cred) console.log(`credential "${CREDENTIAL}": exists (${cred.id})`);
else {
  const r = await c.call('n8n_manage_credentials', { action: 'create', name: CREDENTIAL, type: 'httpHeaderAuth', data: { name: 'X-Desk-Key', value: loadEnv().DESK_INTAKE_KEY } });
  if (!r.json?.success) throw new Error(`create credential: ${r.text.slice(0, 200)}`);
  console.log(`credential "${CREDENTIAL}": created (${r.json.data.id}); the key is DESK_INTAKE_KEY in .env`);
}
c.close();
console.log('\nnext: node scripts/deploy.mjs flows/creative-desk/error-alert.json, then worker.json, then intake.json --publish');
