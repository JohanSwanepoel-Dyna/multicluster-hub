// Read-only probe: security problems (RVA) and Kubernetes entities on the real clusters.
// Reads tokens from .env; prints counts, status codes and names only. Usage: node scripts/probe-security.mjs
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
    const t = await r.text(); let body = null; try { body = JSON.parse(t); } catch { /* */ }
    return { status: r.status, body, err: body?.error?.message };
  } catch (e) { return { status: `network: ${e.cause?.code ?? e.message}` }; }
}
const tally = (arr, f) => arr.reduce((m, x) => ((m[f(x)] = (m[f(x)] ?? 0) + 1), m), {});

for (const c of clusters.filter((x) => !x.self && !x.mock && x.enabled !== false)) {
  console.log(`\n=== ${c.name}`);
  const sp = await get(c, `/securityProblems?securityProblemSelector=${enc('status("OPEN")')}&pageSize=500&fields=${enc('+riskAssessment')}`);
  const list = sp.body?.securityProblems ?? [];
  console.log(`securityProblems OPEN: HTTP ${sp.status}${sp.err ? ` (${sp.err.slice(0, 120)})` : ''} returned=${list.length} total=${sp.body?.totalCount ?? '?'} next=${Boolean(sp.body?.nextPageKey)}`);
  if (list.length) {
    console.log(' keys:', Object.keys(list[0]).join(','));
    console.log(' by riskLevel:', JSON.stringify(tally(list, (x) => x.riskAssessment?.riskLevel ?? 'n/a')));
    console.log(' by muted:', JSON.stringify(tally(list, (x) => String(x.muted))), ' by type:', JSON.stringify(tally(list, (x) => x.technology ?? x.vulnerabilityType ?? 'n/a')));
    const top = list.slice().sort((a, b) => (b.riskAssessment?.riskScore ?? 0) - (a.riskAssessment?.riskScore ?? 0))[0];
    console.log(' top:', JSON.stringify({ title: top.title, id: top.securityProblemId, score: top.riskAssessment?.riskScore, level: top.riskAssessment?.riskLevel, cves: (top.cveIds ?? []).slice(0, 2) }).slice(0, 260));
  }
  const k = await get(c, `/entities?entitySelector=${enc('type("KUBERNETES_CLUSTER")')}&pageSize=50&fields=${enc('+tags,+properties,+managementZones')}`);
  const ke = k.body?.entities ?? [];
  console.log(`KUBERNETES_CLUSTER: HTTP ${k.status}${k.err ? ` (${k.err.slice(0, 100)})` : ''} count=${ke.length} names=${ke.slice(0, 6).map((e) => e.displayName).join(' | ')}`);
  if (ke[0]) console.log(' props:', JSON.stringify(ke[0].properties ?? {}).slice(0, 240));
  const nodes = await get(c, `/entities?entitySelector=${enc('type("KUBERNETES_NODE")')}&pageSize=1`);
  console.log(`KUBERNETES_NODE total=${nodes.body?.totalCount ?? '?'} (HTTP ${nodes.status})`);
  const m = await get(c, `/metrics?text=${enc('kubernetes')}&pageSize=60&fields=${enc('metricId')}`);
  console.log(`k8s metrics (text search): HTTP ${m.status} ${(m.body?.metrics ?? []).map((x) => x.metricId).filter((id) => /node|cluster|pod|workload/.test(id)).slice(0, 14).join(', ')}`);
}
