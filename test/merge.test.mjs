// Runs the cases shared with the Android app (merge-cases.json) through sync.js's merge.
// node test/merge.test.mjs
import { readFileSync } from 'node:fs';
import { merge } from '../sync.js';

const { now, cases } = JSON.parse(readFileSync(new URL('./merge-cases.json', import.meta.url)));
const doc = (o, legacy) => o && {
  title: o.title ?? '', paper: 'LINES', updated: 0,
  elements: o.els.map(([id, v]) => ({ id, v })),
  ...(legacy && o.del === null ? {} : { del: o.del ?? {} }),
};
let n = 1e6, failed = 0;
for (const c of cases) {
  const original = new Set(['base', 'ours', 'theirs'].flatMap(s => (c[s]?.els || []).map(e => e[0])));
  const r = merge(doc(c.base, true), doc(c.ours, false), doc(c.theirs, true), now, () => ++n);
  const got = r.elements.map(e => original.has(e.id) ? `${e.id}:${e.v}` : `new:${e.v}`);
  const del = Object.keys(r.del).map(Number).sort((a, b) => a - b);
  const ok = JSON.stringify(got) === JSON.stringify(c.els) && JSON.stringify(del) === JSON.stringify([...c.del].sort((a, b) => a - b))
    && (!('title' in c) || r.title === c.title);
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${c.name}${ok ? '' : ` got ${JSON.stringify(got)} del ${JSON.stringify(del)} title ${r.title}`}`);
}
console.log(failed ? `${failed} failed` : `all ${cases.length} passed`);
process.exit(failed ? 1 : 0);
