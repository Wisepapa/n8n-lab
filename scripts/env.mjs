// Reads the lab's .env (KEY=VALUE lines) and appends new keys. Secrets live only there; .env is gitignored.
import { readFileSync, existsSync, appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
export const ENV_FILE = join(ROOT, '.env');

export function loadEnv(file = ENV_FILE) {
  if (!existsSync(file)) return {};
  const out = {};
  for (const line of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
  return out;
}

export function appendEnv(key, value, file = ENV_FILE) {
  if (key in loadEnv(file)) throw new Error(`${key} already set in .env; edit it by hand`);
  appendFileSync(file, `${key}=${value}\n`);
}

export const apiUrl = () => (loadEnv().N8N_API_URL || 'http://127.0.0.1:5678').replace(/\/$/, '');

export async function api(path, { method = 'GET', body } = {}) {
  const key = loadEnv().N8N_API_KEY;
  if (!key) throw new Error('N8N_API_KEY missing in .env: run `node scripts/bootstrap.mjs`');
  const res = await fetch(`${apiUrl()}/api/v1${path}`, {
    method,
    headers: { 'X-N8N-API-KEY': key, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(30_000),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : null;
}
