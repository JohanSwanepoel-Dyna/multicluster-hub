// Read-only probe for Kubernetes cluster health signals. Reads tokens from .env, prints names, counts and numbers only.
import { readFileSync, existsSync } from 'node:fs';
import { clusters, requireEnvironments } from '../config/clusters.mjs';

requireEnvironments();
import { parseEnv } from './lib/secrets.mjs';
const root = new URL('..', import.meta.url).pathname;
const env = existsSync(`${root}.env`) ? parseEnv(readFileSync(`${root}.env`, 'utf8')) : {};
const enc = encodeURIComponent;
async function get(c, path) {
  const r = await fetch(`${c.api_url}${path}`, { headers: { Authorization: `Api-Token ${env[c.token_ref]}` }, signal: AbortSignal.timeout(30000) });
  const t = await r.text(); let body = null; try { body = JSON.parse(t); } catch { /* */ }
  return { status: r.status, body, err: body?.error?.message };
}
const M = ['cluster.cores', 'cluster.cpuAvailable', 'cluster.cpuRequested', 'cluster.cpuLimit', 'cluster.memoryAvailable', 'cluster.memoryRequested', 'cluster.memoryLimit', 'cluster.nodes', 'cluster.pods', 'cluster.podsAvailable', 'node.cpuRequested', 'node.cpuAvailable', 'node.pods', 'node.podsAvailable'];
for (const c of clusters.filter((x) => !x.self && !x.mock && x.enabled !== false)) {
  console.log(`\n=== ${c.name}`);
  const ids = await get(c, `/metrics?text=${enc('kubernetes')}&pageSize=200&fields=${enc('metricId')}`);
  const all = (ids.body?.metrics ?? []).map((m) => m.metricId);
  const pick = (re) => all.filter((x) => re.test(x));
  console.log('cluster-level:', pick(/cloud\.kubernetes\.cluster\.[a-zA-Z]+$/).map((x) => x.split('.').pop()).join(', '));
  console.log('node-level   :', pick(/cloud\.kubernetes\.node\.[a-zA-Z]+$/).map((x) => x.split('.').pop()).slice(0, 14).join(', '));
  const k = await get(c, `/entities?entitySelector=${enc('type("KUBERNETES_CLUSTER")')}&pageSize=20&fields=${enc('+tags,+properties,+managementZones,+fromRelationships,+toRelationships')}`);
  for (const e of k.body?.entities ?? []) {
    const rel = Object.fromEntries(Object.entries(e.toRelationships ?? {}).map(([k2, v]) => [k2, v.length]));
    console.log(` cluster ${e.displayName} id=${e.entityId} mz=${JSON.stringify((e.managementZones ?? []).map((z) => z.name))} tags=${(e.tags ?? []).length} toRel=${JSON.stringify(rel)}`);
  }
  for (const m of M) {
    const key = `builtin:cloud.kubernetes.${m}`;
    const q = await get(c, `/metrics/query?metricSelector=${enc(`${key}:splitBy("dt.entity.kubernetes_cluster"):avg`)}&from=now-1h&resolution=Inf`);
    const data = q.body?.result?.[0]?.data ?? [];
    if (q.status !== 200 || !data.length) { if (q.status !== 200) console.log(`  ${m.padEnd(22)} HTTP ${q.status} ${(q.err ?? '').slice(0, 70)}`); continue; }
    console.log(`  ${m.padEnd(22)} ${data.map((d) => `${d.dimensions[0].slice(-6)}=${Math.round((d.values?.find((v) => v != null) ?? NaN) * 100) / 100}`).join('  ')}`);
  }
}
