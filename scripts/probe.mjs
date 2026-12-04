// Read-only probe of the real clusters, for verifying API shapes (spec section 17).
// Reads tokens from .env, never prints them. Prints counts, names, status codes only.
// Usage: node scripts/probe.mjs
import { readFileSync, existsSync } from 'node:fs';
import { clusters, requireEnvironments } from '../config/clusters.mjs';

requireEnvironments();
import { parseEnv } from './lib/secrets.mjs';

const root = new URL('..', import.meta.url).pathname;
const env = existsSync(`${root}.env`) ? parseEnv(readFileSync(`${root}.env`, 'utf8')) : {};

async function get(c, path) {
  const token = env[c.token_ref];
  if (!token) return { status: 'no token in .env' };
  try {
    const r = await fetch(`${c.api_url}${path}`, { headers: { Authorization: `Api-Token ${token}` }, signal: AbortSignal.timeout(20000) });
    const text = await r.text();
    let body = null; try { body = JSON.parse(text); } catch { /* not json */ }
    return { status: r.status, body, errorMessage: body?.error?.message };
  } catch (e) { return { status: `network: ${e.cause?.code ?? e.message}` }; }
}

const enc = encodeURIComponent;
for (const c of clusters.filter((x) => !x.mock && x.enabled !== false)) {
  console.log(`\n=== ${c.name} (${c.type})`);
  for (const type of ['HTTP_CHECK', 'SYNTHETIC_TEST', 'EXTERNAL_SYNTHETIC_TEST']) {
    const r = await get(c, `/entities?entitySelector=${enc(`type("${type}")`)}&pageSize=100&fields=${enc('+tags')}`);
    const es = r.body?.entities ?? [];
    console.log(`${type}: HTTP ${r.status}${r.errorMessage ? ` (${r.errorMessage})` : ''} count=${es.length} total=${r.body?.totalCount ?? '?'} sample=${es.slice(0, 4).map((e) => e.displayName).join(' | ')}`);
  }
  const m = await get(c, `/metrics?metricSelector=${enc('builtin:synthetic.*availability*')}&pageSize=40`);
  console.log(`availability metrics: HTTP ${m.status} ${(m.body?.metrics ?? []).map((x) => x.metricId).join(', ')}`);
  for (const [sel, label] of [
    ['builtin:synthetic.http.availability.location.total:splitBy("dt.entity.http_check"):avg', 'http'],
    ['builtin:synthetic.browser.availability.location.total:splitBy("dt.entity.synthetic_test"):avg', 'browser'],
  ]) {
    const q = await get(c, `/metrics/query?metricSelector=${enc(sel)}&from=now-1h&resolution=Inf`);
    const data = q.body?.result?.[0]?.data ?? [];
    console.log(`query ${label}: HTTP ${q.status}${q.errorMessage ? ` (${q.errorMessage})` : ''} series=${data.length} sample=${JSON.stringify(data.slice(0, 3).map((d) => [d.dimensions, d.values?.map((v) => v == null ? null : Math.round(v * 10) / 10)]))}`);
  }
}
