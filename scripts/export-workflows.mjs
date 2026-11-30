// Exports every workflow on the lab instance to workflows/<name>.json, without volatile fields, so git diffs mean something.
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, api } from './env.mjs';

const KEEP = ['name', 'nodes', 'connections', 'settings', 'pinData'];
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'unnamed';
const sortKeys = (v) => (Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortKeys(v[k])])) : v);

const dir = join(ROOT, 'workflows');
mkdirSync(dir, { recursive: true });
let cursor;
let count = 0;
do {
  const page = await api(`/workflows?limit=100${cursor ? `&cursor=${cursor}` : ''}`);
  for (const wf of page.data) {
    const out = Object.fromEntries(KEEP.filter((k) => wf[k] !== undefined).map((k) => [k, wf[k]]));
    out.id = wf.id;
    writeFileSync(join(dir, `${slug(wf.name)}.json`), JSON.stringify(sortKeys(out), null, 2) + '\n');
    count++;
  }
  cursor = page.nextCursor;
} while (cursor);
console.log(`exported ${count} workflow(s) to workflows/`);
