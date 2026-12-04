// Read-only probe for the curated host/service metric set (spec section 7). Reads tokens from .env,
// prints counts, status codes and a few numbers only. Usage: node scripts/probe-metrics.mjs
import { readFileSync, existsSync } from 'node:fs';
import { clusters, requireEnvironments } from '../config/clusters.mjs';

requireEnvironments();
import { parseEnv } from './lib/secrets.mjs';

const root = new URL('..', import.meta.url).pathname;
const env = existsSync(`${root}.env`) ? parseEnv(readFileSync(`${root}.env`, 'utf8')) : {};
const enc = encodeURIComponent;

async function get(c, path) {
  const token = env[c.token_ref];
  if (!token) return { status: 'no token' };
  try {
    const r = await fetch(`${c.api_url}${path}`, { headers: { Authorization: `Api-Token ${token}` }, signal: AbortSignal.timeout(30000) });
    const text = await r.text(); let body = null; try { body = JSON.parse(text); } catch { /* */ }
    return { status: r.status, body, err: body?.error?.message };
  } catch (e) { return { status: `network: ${e.cause?.code ?? e.message}` }; }
}

const metrics = [
  ['host cpu', 'builtin:host.cpu.usage:splitBy("dt.entity.host"):avg:sort(value(avg,descending)):limit(5)'],
  ['host mem', 'builtin:host.mem.usage:splitBy("dt.entity.host"):avg:sort(value(avg,descending)):limit(5)'],
  ['host disk', 'builtin:host.disk.usedPct:splitBy("dt.entity.host"):max:sort(value(max,descending)):limit(5)'],
  ['host avail', 'builtin:host.availability:splitBy("dt.entity.host"):avg:limit(5)'],
  ['svc p90', 'builtin:service.response.time:splitBy("dt.entity.service"):percentile(90):sort(value(percentile(90),descending)):limit(5)'],
  ['svc fail', 'builtin:service.errors.total.rate:splitBy("dt.entity.service"):avg:sort(value(avg,descending)):limit(5)'],
  ['svc reqs', 'builtin:service.requestCount.total:splitBy("dt.entity.service"):sum:sort(value(sum,descending)):limit(5)'],
];

for (const c of clusters.filter((x) => !x.mock && !x.self && x.enabled !== false)) {
  console.log(`\n=== ${c.name}`);
  for (const type of ['HOST', 'SERVICE', 'KUBERNETES_NODE']) {
    const r = await get(c, `/entities?entitySelector=${enc(`type("${type}")`)}&pageSize=1`);
    console.log(`${type}: HTTP ${r.status}${r.err ? ` (${r.err})` : ''} total=${r.body?.totalCount ?? '?'}`);
  }
  for (const [label, sel] of metrics) {
    const q = await get(c, `/metrics/query?metricSelector=${enc(sel)}&from=now-1h&resolution=Inf`);
    const res = q.body?.result?.[0];
    const data = res?.data ?? [];
    console.log(`${label.padEnd(10)} HTTP ${q.status}${q.err ? ` (${q.err.slice(0, 90)})` : ''} series=${data.length} unit=${res?.unit ?? res?.dataPointCountRatio ?? ''} sample=${JSON.stringify(data.slice(0, 3).map((d) => d.values?.map((v) => v == null ? null : Math.round(v * 100) / 100)))}`);
  }
}
