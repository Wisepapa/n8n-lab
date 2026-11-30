// Minimal MCP stdio client: talks to scripts/mcp.mjs the way Claude Code does, so the gate runs without Claude.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { ROOT } from './env.mjs';

export async function connect({ timeoutMs = 60_000 } = {}) {
  const child = spawn(process.execPath, [join(ROOT, 'scripts/mcp.mjs')], { cwd: ROOT, stdio: ['pipe', 'pipe', 'pipe'] });
  let buf = '';
  let nextId = 1;
  const pending = new Map();
  let stderr = '';
  child.stderr.on('data', (d) => (stderr += d));
  child.stdout.on('data', (d) => {
    buf += d;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let msg;
      try { msg = JSON.parse(line); } catch { continue; }
      const p = pending.get(msg.id);
      if (p) { pending.delete(msg.id); msg.error ? p.reject(new Error(JSON.stringify(msg.error))) : p.resolve(msg.result); }
    }
  });
  const send = (method, params, notify = false) => {
    const msg = { jsonrpc: '2.0', method, ...(params && { params }) };
    if (notify) { child.stdin.write(JSON.stringify(msg) + '\n'); return Promise.resolve(); }
    const id = nextId++;
    child.stdin.write(JSON.stringify({ ...msg, id }) + '\n');
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => { pending.delete(id); reject(new Error(`${method} timed out; stderr: ${stderr.slice(-500)}`)); }, timeoutMs);
      pending.set(id, { resolve: (r) => { clearTimeout(t); resolve(r); }, reject: (e) => { clearTimeout(t); reject(e); } });
    });
  };
  await send('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'n8n-lab-gate', version: '1' } });
  await send('notifications/initialized', undefined, true);
  return {
    listTools: async () => (await send('tools/list', {})).tools,
    call: async (name, args = {}) => {
      const r = await send('tools/call', { name, arguments: args });
      const text = (r.content || []).map((c) => c.text ?? '').join('\n');
      let json = null;
      try { json = JSON.parse(text); } catch {}
      return { isError: !!r.isError, text, json };
    },
    close: () => { child.stdin.end(); child.kill(); },
  };
}
