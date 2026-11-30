// Gates 3 and 4 as one command: strict validation, deploy (create or replace by name), read back and compare wiring,
// optionally publish and wait for the webhook. Usage: node scripts/deploy.mjs flows/<slug>/<file>.json [--publish]
import { readFileSync } from 'node:fs';
import { apiUrl } from './env.mjs';
import { connect } from './mcp-client.mjs';

const file = process.argv[2];
const publish = process.argv.includes('--publish');
if (!file) { console.error('usage: node scripts/deploy.mjs <workflow.json> [--publish]'); process.exit(2); }
const c = await connect({ timeoutMs: 120_000 });
const fail = (msg) => { console.log(`FAIL  ${msg}`); c.close(); process.exit(1); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// "{{wf:<name>}}" in the file becomes that workflow's live id (e.g. settings.errorWorkflow), so files never hold ids.
const list = await c.call('n8n_list_workflows', {});
const all = list.json?.data?.workflows ?? [];
const byName = Object.fromEntries(all.map((w) => [w.name, w.id]));
// "{{cred:<name>}}" becomes that credential's id on this instance, so files work on any n8n.
const creds = (await c.call('n8n_manage_credentials', { action: 'list' })).json?.data?.credentials ?? [];
const raw = readFileSync(file, 'utf8')
  .replace(/\{\{wf:([^}]+)\}\}/g, (_, name) => byName[name] ?? fail(`no workflow named "${name}" to link; deploy it first`))
  .replace(/\{\{cred:([^}]+)\}\}/g, (_, name) => creds.find((x) => x.name === name)?.id ?? fail(`no credential named "${name}"; run the flow's setup first`));
const wf = JSON.parse(raw);
// n8n 2.x rejects a link to an unpublished error workflow on a published workflow, and an unpublished one never fires
// anyway. Leave the link out until it is published, and say so loudly.
const errWf = all.find((w) => w.id === wf.settings?.errorWorkflow);
if (errWf && !errWf.active) {
  delete wf.settings.errorWorkflow;
  console.log(`WARN  error workflow "${errWf.name}" is not published: this deploy does not set the link (n8n keeps any earlier link, which won't fire until it is published). Publish it (it needs its Slack credential), then deploy this file again.`);
}

// Gate 3: strict validation. Errors stop the deploy; warnings are printed for the README.
const v = await c.call('validate_workflow', { workflow: wf, options: { profile: 'strict' } });
const errors = v.json?.errors ?? [];
const warnings = v.json?.warnings ?? [];
console.log(`${v.json?.valid ? 'PASS' : 'FAIL'}  validate_workflow strict: ${errors.length} errors, ${warnings.length} warnings`);
for (const e of errors) console.log(`      error: ${e.nodeName ?? ''} ${e.message ?? JSON.stringify(e)}`.slice(0, 300));
for (const w of warnings) console.log(`      warning: ${w.nodeName ?? ''} ${w.message ?? JSON.stringify(w)}`.slice(0, 300));
if (!v.json?.valid) fail('fix the errors above');

// Gate 4: update in place when the name exists (keeps the id, so error-workflow links and webhook ids stay valid),
// otherwise create.
let id = byName[wf.name];
if (id) {
  const up = await c.call('n8n_update_full_workflow', { id, ...wf });
  if (up.json?.success !== true) fail(`update: ${up.text.slice(0, 300)}`);
  console.log(`PASS  updated ${wf.name} in place (${id})`);
} else {
  const created = await c.call('n8n_create_workflow', wf);
  id = created.json?.data?.id;
  if (!id) fail(`create: ${created.text.slice(0, 300)}`);
  console.log(`PASS  created ${wf.name} as ${id}`);
}

// Read back: validation can't see a dropped wire or an unwired error output, so compare connections edge by edge.
const back = await c.call('n8n_get_workflow', { id, mode: 'full' });
const live = back.json?.data ?? {};
const edges = (conns) => Object.entries(conns ?? {}).flatMap(([src, byType]) => Object.entries(byType).flatMap(([type, outs]) => outs.flatMap((targets, out) => (targets ?? []).map((t) => `${src}[${type}:${out}] -> ${t.node}`)))).sort();
const want = edges(wf.connections);
const got = edges(live.connections);
const missing = want.filter((e) => !got.includes(e));
const extra = got.filter((e) => !want.includes(e));
if (missing.length || extra.length) fail(`wiring differs after deploy. missing: ${missing.join('; ')} extra: ${extra.join('; ')}`);
console.log(`PASS  read back: ${got.length} connections match the file`);
const errOut = (live.nodes ?? []).filter((n) => n.onError === 'continueErrorOutput');
const unwired = errOut.filter((n) => !(live.connections?.[n.name]?.main?.[1] ?? []).length);
if (unwired.length) fail(`error output switched on but not wired: ${unwired.map((n) => n.name).join(', ')}`);
console.log(`PASS  ${errOut.length} error outputs, all wired`);

if (publish) {
  const act = await c.call('n8n_update_partial_workflow', { id, operations: [{ type: 'activateWorkflow' }] });
  if (act.json?.success !== true) fail(`publish: ${act.text.slice(0, 300)}`);
  const hook = (wf.nodes.find((n) => n.type === 'n8n-nodes-base.webhook') ?? {}).parameters;
  if (hook) {
    let ready = false;
    for (let i = 0; i < 20 && !ready; i++) {
      const t = await (await fetch(`${apiUrl()}/webhook/${hook.path}`, { method: 'GET' })).text();
      ready = !/not registered/.test(t) || new RegExp(hook.httpMethod ?? 'POST').test(t);
      if (!ready) await sleep(500);
    }
    if (!ready) fail('published, but the webhook never registered');
  }
  console.log(`PASS  published${hook ? `, webhook /webhook/${hook.path} live` : ''}`);
}
console.log(`\nworkflow id: ${id}`);
c.close();
