// Evaluates the worker's Notion title, Notion markdown and Slack text with n8n's own expression engine.
// Pinned nodes never evaluate their parameters, and a JS error inside {{ }} silently yields null, so this reads the
// actual rendered strings. Copies the expressions verbatim from worker.json; deletes its temporary workflow after.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, apiUrl, api } from '../../scripts/env.mjs';
import { connect } from '../../scripts/mcp-client.mjs';

const worker = JSON.parse(readFileSync(join(ROOT, 'flows/creative-desk/worker.json'), 'utf8'));
const p = (name) => worker.nodes.find((n) => n.name === name).parameters;
const notion = p('Create Notion card');
const slack = p('Post Slack handoff');
const row = { id: 1, client: 'Northwind Coffee', title: 'Winter launch: oat latte', deliverable: 'social_post', deadline: '2026-12-03',
  brief: 'Three Instagram posts for the launch.\nWarm, cosy, not twee.', requested_by: 'maya@northwind.example', attempts: 0, notion_url: '', brief_summary: '', days_left: 3, priority: 'P2' };
const output = { objective: 'Drive launch-day visits.', audience: 'Students in Toronto.', key_message: 'Two for one on 5 December.',
  deliverables: ['3 Instagram feed posts, 1080x1350', '1 story, 1080x1920'], tone: 'warm, cosy', open_questions: ['Which stores?'] };
const saved = { ...row, notion_url: 'https://www.notion.so/demo-card', brief_summary: 'Two for one on 5 December. | Open questions: 1' };
const setNode = (name, pos, fields) => ({ id: `rc-${name}`, name, type: 'n8n-nodes-base.set', typeVersion: 3.5, position: pos,
  parameters: { options: {}, assignments: { assignments: Object.entries(fields).map(([k, v], i) => ({ id: `rc-${name}-${i}`, name: k, type: typeof v === 'string' ? 'string' : 'object', value: typeof v === 'string' ? v : `={{ ${JSON.stringify(v)} }}` })) } } });

const wf = {
  name: 'tmp-render-check',
  nodes: [
    { id: 'rc-hook', name: 'Hook', type: 'n8n-nodes-base.webhook', typeVersion: 2.2, position: [0, 0], webhookId: 'a0e5c1d2-0000-4000-8000-00000000rc01'.replace('rc01', '0c01'), parameters: { httpMethod: 'POST', path: 'tmp-render-check', responseMode: 'lastNode', options: {} } },
    { ...setNode('Set priority', [200, 0], {}), parameters: { mode: 'raw', jsonOutput: JSON.stringify(row), options: {} } },
    { ...setNode('Write creative brief', [400, 0], {}), parameters: { mode: 'raw', jsonOutput: JSON.stringify({ output }), options: {} } },
    setNode('Render Notion', [600, 0], { title: notion.title, markdown: notion.markdown }),
    { ...setNode('Row after save', [800, 0], {}), parameters: { mode: 'raw', jsonOutput: JSON.stringify(saved), options: {} } },
    setNode('Render Slack', [1000, 0], { text: slack.text, notion_title: "={{ $('Render Notion').item.json.title }}", notion_markdown: "={{ $('Render Notion').item.json.markdown }}" }),
  ],
  connections: Object.fromEntries([['Hook', 'Set priority'], ['Set priority', 'Write creative brief'], ['Write creative brief', 'Render Notion'], ['Render Notion', 'Row after save'], ['Row after save', 'Render Slack']].map(([a, b]) => [a, { main: [[{ node: b, type: 'main', index: 0 }]] }])),
  settings: { executionOrder: 'v1' },
};

const c = await connect({ timeoutMs: 120_000 });
const created = await c.call('n8n_create_workflow', wf);
const id = created.json?.data?.id;
if (!id) { console.log('create failed:', created.text.slice(0, 400)); process.exit(1); }
try {
  await c.call('n8n_update_partial_workflow', { id, operations: [{ type: 'activateWorkflow' }] });
  let out;
  for (let i = 0; i < 20; i++) {
    const res = await fetch(`${apiUrl()}/webhook/tmp-render-check`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    out = await res.text();
    if (!/not registered/.test(out)) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const j = JSON.parse(out);
  if (j.message === 'Error in workflow') {
    const ex = (await api(`/executions?workflowId=${id}&limit=1&includeData=true`)).data[0];
    const err = ex?.data?.resultData?.error;
    console.log(`FAIL  render workflow errored at ${ex?.data?.resultData?.lastNodeExecuted}: ${err?.message} ${err?.description ?? ''}`.slice(0, 600));
  }
  const checks = [
    ['Notion title', j.notion_title, (s) => s === '[P2] Northwind Coffee: Winter launch: oat latte'],
    ['Notion markdown has every section', j.notion_markdown, (s) => ['## Objective', '## Audience', '## Key message', '## Deliverables', '## Tone', '## Open questions', '## Original request', '- 3 Instagram feed posts', '- Which stores?', '> Warm, cosy'].every((x) => s?.includes(x))],
    ['Slack text has priority, link and summary', j.text, (s) => s?.includes('*[P2] Northwind Coffee: Winter launch: oat latte*') && s.includes('<https://www.notion.so/demo-card|Open the brief in Notion>') && s.includes('Open questions: 1')],
  ];
  let failed = 0;
  for (const [label, val, ok] of checks) { const pass = typeof val === 'string' && ok(val); if (!pass) failed++; console.log(`${pass ? 'PASS' : 'FAIL'}  ${label}`); }
  console.log('\n--- Slack message as rendered ---\n' + j.text + '\n\n--- Notion page as rendered ---\n# ' + j.notion_title + '\n\n' + j.notion_markdown);
  process.exitCode = failed ? 1 : 0;
} finally {
  await c.call('n8n_update_partial_workflow', { id, operations: [{ type: 'deactivateWorkflow' }] });
  for (let i = 0; i < 20; i++) { if ((await c.call('n8n_delete_workflow', { id })).json?.success) break; await new Promise((r) => setTimeout(r, 500)); }
  c.close();
}
