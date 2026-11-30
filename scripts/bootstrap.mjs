// One-time lab setup against the running local n8n: owner account, public API key, instance-level MCP on, MCP token.
// Writes everything to .env. Safe to re-run: skips what already exists.
// Routes and payloads read from n8n 2.49.9's own controllers (owner, auth, api-keys, mcp.settings).
import { randomBytes } from 'node:crypto';
import { loadEnv, appendEnv, apiUrl } from './env.mjs';

const BASE = apiUrl();
const BROWSER_ID = 'n8n-lab-bootstrap'; // n8n binds the auth cookie to this header
let cookie = '';

async function rest(path, { method = 'GET', body } = {}) {
  const res = await fetch(`${BASE}/rest${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'browser-id': BROWSER_ID, ...(cookie && { cookie }) },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const set = res.headers.getSetCookie?.() ?? [];
  const auth = set.find((c) => c.startsWith('n8n-auth='));
  if (auth) cookie = auth.split(';')[0];
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} /rest${path} -> ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text).data : null;
}

let env = loadEnv();
if (!env.N8N_API_URL) appendEnv('N8N_API_URL', BASE);
if (!env.N8N_OWNER_EMAIL) {
  appendEnv('N8N_OWNER_EMAIL', 'owner@n8n-lab.example.com');
  appendEnv('N8N_OWNER_PASSWORD', `Lab-${randomBytes(12).toString('base64url')}9`);
}
env = loadEnv();

const settings = await (await fetch(`${BASE}/rest/settings`)).json();
if (settings.data?.userManagement?.showSetupOnFirstLoad) {
  await rest('/owner/setup', { method: 'POST', body: { email: env.N8N_OWNER_EMAIL, firstName: 'Lab', lastName: 'Owner', password: env.N8N_OWNER_PASSWORD } });
  console.log('owner account created');
} else {
  await rest('/login', { method: 'POST', body: { emailOrLdapLoginId: env.N8N_OWNER_EMAIL, password: env.N8N_OWNER_PASSWORD } });
  console.log('logged in as existing owner');
}

if (!env.N8N_API_KEY) {
  const scopes = await rest('/api-keys/scopes');
  const key = await rest('/api-keys', { method: 'POST', body: { label: 'claude-n8n-mcp', scopes, expiresAt: null } });
  appendEnv('N8N_API_KEY', key.rawApiKey);
  console.log(`public API key created with ${scopes.length} scopes`);
} else console.log('public API key already in .env');

const mcp = await rest('/mcp/settings', { method: 'PATCH', body: { mcpAccessEnabled: true, autoExposeNewWorkflows: true } });
console.log(`instance-level MCP: ${JSON.stringify(mcp)}`);
if (!env.N8N_MCP_ACCESS_TOKEN) {
  const t = await rest('/mcp/api-key');
  const token = t?.apiKey ?? t?.rawApiKey ?? t?.key;
  if (!token) throw new Error(`unexpected /mcp/api-key shape: ${JSON.stringify(Object.keys(t ?? {}))}`);
  appendEnv('N8N_MCP_ACCESS_TOKEN', token);
  console.log('MCP access token written');
} else console.log('MCP access token already in .env');

const check = await fetch(`${BASE}/api/v1/workflows?limit=1`, { headers: { 'X-N8N-API-KEY': loadEnv().N8N_API_KEY } });
console.log(`public API check: ${check.status}`);
