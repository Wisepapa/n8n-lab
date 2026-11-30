// Runs the pinned n8n-mcp server over stdio, in this same process (no child to orphan).
// Claude Code starts it from .mcp.json. Secrets come from .env, never from .mcp.json.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ROOT, loadEnv } from './env.mjs';

const env = loadEnv();
Object.assign(process.env, {
  MCP_MODE: 'stdio',
  LOG_LEVEL: 'error',
  DISABLE_CONSOLE_OUTPUT: 'true',
  N8N_MCP_TELEMETRY_DISABLED: 'true', // n8n-mcp telemetry is on by default (PRIVACY.md); keep it off
  // 'strict' (default) blocks localhost, so the lab's n8n is unreachable. 'moderate' allows localhost only and still
  // blocks private IPs and cloud metadata (dist/utils/ssrf-protection.js). Never 'permissive'.
  WEBHOOK_SECURITY_MODE: 'moderate',
  ...(env.N8N_API_URL && { N8N_API_URL: env.N8N_API_URL }),
  ...(env.N8N_API_KEY && { N8N_API_KEY: env.N8N_API_KEY }),
  ...(env.N8N_MCP_ACCESS_TOKEN && { N8N_MCP_ACCESS_TOKEN: env.N8N_MCP_ACCESS_TOKEN }), // for pinned/direct test runs
});
process.chdir(ROOT);
await import(pathToFileURL(join(ROOT, 'tools/mcp/node_modules/n8n-mcp/dist/mcp/stdio-wrapper.js')).href);
