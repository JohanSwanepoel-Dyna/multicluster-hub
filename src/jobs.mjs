// The four collector jobs. One job = one data type, run as its own Workflow task for all clusters.
// Contract: job(cluster, token, ctx) -> { records, pulled, error? }
//   - throws (CollectError or any Error) when nothing could be collected: no records, job failed
//   - returns `error` together with records when it partly worked (e.g. inventory ok, metrics failed)
// Jobs never share state and never wait for each other.
import { CollectError, getJson, fetchPaged, withContext, MAX_PAGES } from './http.mjs';
import { linkFor, homeLink, gen3MonitorId } from './links.mjs';
import { normaliseProblem, deriveApp } from './normalise.mjs';
import { HEALTH_METRICS, MAX_ENTITIES, parseMetricSeries, buildHostRecords, buildServiceRecords } from './health.mjs';

const iso = (ctx) => new Date(ctx.now ?? Date.now()).toISOString();
const baseOf = (cluster) => cluster.api_url.replace(/\/+$/, '');

// ---------------------------------------------------------------- problems
const CATEGORY_TO_SEVERITY = {
  AVAILABILITY: 'AVAILABILITY', ERROR: 'ERROR', SLOWDOWN: 'PERFORMANCE',
  RESOURCE: 'RESOURCE_CONTENTION', RESOURCE_CONTENTION: 'RESOURCE_CONTENTION', CUSTOM: 'CUSTOM_ALERT', CUSTOM_ALERT: 'CUSTOM_ALERT',
};
const toMs = (v) => { const t = v ? Date.parse(String(v)) : NaN; return Number.isNaN(t) ? null : t; };
const idList = (v) => (Array.isArray(v) ? v : v ? [v] : []).map((x) => (typeof x === 'string' ? x : x?.id ?? x?.entityId?.id)).filter(Boolean);

// dt.davis.problems record -> the Problems API v2 shape normaliseProblem understands. Field names from the
// Dynatrace semantic dictionary; affected_entity_ids and root_cause_entity_id are deprecated in favour of the
// smartscape.* fields, so both are read.
export function davisRecordToRaw(r) {
  const affected = idList(r['smartscape.affected_entities'] ?? r.affected_entity_ids);
  const rootId = idList(r['root_cause.smartscape_entity'] ?? r.root_cause_entity_id)[0] ?? null;
  const end = toMs(r['event.end']);
  const tags = (Array.isArray(r.entity_tags) ? r.entity_tags : []).map((t) => {
    const str = String(t); const i = str.indexOf(':');
    return i > 0 ? { key: str.slice(0, i), value: str.slice(i + 1) } : { key: str, value: null };
  });
  return {
    problemId: r['event.id'],
    displayId: r.display_id ?? null,
    title: r['event.name'] ?? r['event.description'] ?? 'Problem',
    status: r['event.status'] === 'ACTIVE' ? 'OPEN' : 'CLOSED',
    severityLevel: CATEGORY_TO_SEVERITY[r['event.category']] ?? r['event.category'] ?? null,
    impactLevel: null,
    startTime: toMs(r['event.start']),
    endTime: end ?? -1,
    affectedEntities: affected.map((id) => ({ entityId: { id }, name: id })),
    rootCauseEntity: rootId ? { entityId: { id: rootId }, name: r.root_cause_entity_name ?? rootId } : undefined,
    managementZones: [],
    entityTags: tags,
  };
}

// ---- Which Kubernetes cluster does a problem belong to?
// Workloads, namespaces, nodes and so on point at their cluster through isClusterOf* relationships. An entityId(...)
// selector accepts only ONE entity type per request, so ids are grouped by type and chunked (verified on both
// clusters: mixed types give HTTP 400). Returns Map(entityId -> [Kubernetes cluster ids]).
const K8S_MEMBER_TYPES = ['CLOUD_APPLICATION', 'CLOUD_APPLICATION_NAMESPACE', 'CLOUD_APPLICATION_INSTANCE', 'KUBERNETES_NODE', 'KUBERNETES_SERVICE', 'CONTAINER_GROUP_INSTANCE'];
const CHUNK = 20;
const typeOf = (id) => String(id).replace(/-[0-9A-F]+$/i, '');

export async function resolveK8sClusters(base, token, ctx, ids) {
  const out = new Map();
  const byType = new Map();
  for (const id of new Set(ids)) {
    const t = typeOf(id);
    if (t === 'KUBERNETES_CLUSTER') out.set(id, [id]); // the problem is on the cluster itself
    else if (K8S_MEMBER_TYPES.includes(t)) byType.set(t, [...(byType.get(t) ?? []), id]);
  }
  const calls = [];
  for (const [t, list] of byType) {
    for (let i = 0; i < list.length; i += CHUNK) {
      const sel = `type("${t}"),entityId(${list.slice(i, i + CHUNK).map((x) => `"${x}"`).join(',')})`;
      calls.push(getJson(`${base}/entities?entitySelector=${encodeURIComponent(sel)}&pageSize=500&fields=${encodeURIComponent('+toRelationships')}`, token, ctx));
    }
  }
  for (const body of await Promise.all(calls)) {
    for (const e of body.entities ?? []) {
      const found = new Set();
      for (const rel of Object.values(e.toRelationships ?? {})) for (const x of rel) if (x.type === 'KUBERNETES_CLUSTER') found.add(x.id);
      out.set(e.entityId, [...found]);
    }
  }
  return out;
}

export async function problemsJob(cluster, token, ctx) {
  const lookback = cluster.overrides?.problem_lookback ?? '2h';
  let raws;
  if (cluster.self) {
    // The tenant the hub runs on: DQL with the Workflow's own access, no token, no API call.
    if (!ctx.queryFn) throw new CollectError('config_error', 'no DQL runner available for the local cluster');
    const rows = await ctx.queryFn(`fetch dt.davis.problems, from:now()-${lookback}\n| sort timestamp desc\n| dedup event.id`);
    raws = rows.map(davisRecordToRaw);
  } else {
    raws = await fetchPaged(baseOf(cluster), `/problems?from=now-${encodeURIComponent(lookback)}&pageSize=500`, 'problems', token, ctx);
  }
  const ts = iso(ctx);
  const records = raws.map((r) => normaliseProblem(cluster, r, ts));
  if (cluster.self) return { records: records.map((r) => ({ ...r, k8s_cluster_ids: [] })), pulled: records.length };

  // Attach the Kubernetes clusters each problem belongs to. If this lookup fails the problems are still written (with
  // k8s_cluster_ids null = unknown, never an empty list) and the job reports the failure, so the cluster reads partial.
  const entityIds = (r) => [...(r.affectedEntities ?? []), ...(r.impactedEntities ?? []), ...(r.rootCauseEntity ? [r.rootCauseEntity] : [])].map((x) => x.entityId?.id).filter(Boolean);
  try {
    const map = await resolveK8sClusters(baseOf(cluster), token, ctx, raws.flatMap(entityIds));
    const withK8s = records.map((rec, i) => ({ ...rec, k8s_cluster_ids: [...new Set(entityIds(raws[i]).flatMap((id) => map.get(id) ?? []))] }));
    return { records: withK8s, pulled: records.length };
  } catch (e) {
    return { records: records.map((r) => ({ ...r, k8s_cluster_ids: null })), pulled: records.length, error: withContext(e, 'kubernetes mapping') };
  }
}
problemsJob.supportsSelf = true;

// ---------------------------------------------------------------- synthetic monitors
// Verified on both real clusters (VERIFIED.md): the HTTP availability metric split by dt.entity.http_check works;
// browser monitors are supported but empty so far.
const SYNTHETIC_TYPES = [
  { type: 'HTTP_CHECK', kind: 'http', metric: 'builtin:synthetic.http.availability.location.total', dim: 'dt.entity.http_check' },
  { type: 'SYNTHETIC_TEST', kind: 'browser', metric: 'builtin:synthetic.browser.availability.location.total', dim: 'dt.entity.synthetic_test' },
];
const SYNTHETIC_THRESHOLDS = { synthetic_ok_pct: 99, synthetic_fail_pct: 50 };

export function syntheticState(availability, th = SYNTHETIC_THRESHOLDS) {
  if (availability === null || availability === undefined) return 'no_data';
  if (availability < th.synthetic_fail_pct) return 'failed';
  if (availability < th.synthetic_ok_pct) return 'degraded';
  return 'healthy';
}

export async function syntheticJob(cluster, token, ctx) {
  const base = baseOf(cluster);
  const th = { ...SYNTHETIC_THRESHOLDS, ...(cluster.overrides?.thresholds ?? {}) };
  const ts = iso(ctx);
  const records = [];
  for (const t of SYNTHETIC_TYPES) {
    const entities = await fetchPaged(base, `/entities?entitySelector=${encodeURIComponent(`type("${t.type}")`)}&pageSize=500&fields=${encodeURIComponent('+tags')}`, 'entities', token, ctx);
    if (!entities.length) continue; // none of this type: nothing to measure, not a failure
    const q = await getJson(`${base}/metrics/query?metricSelector=${encodeURIComponent(`${t.metric}:splitBy("${t.dim}"):avg`)}&from=now-1h&resolution=Inf`, token, ctx);
    const avail = parseMetricSeries(q);
    for (const e of entities) {
      const a = avail.has(e.entityId) ? Math.round(avail.get(e.entityId) * 10) / 10 : null;
      records.push({
        'event.type': 'hub.synthetic', 'event.provider': 'multicluster-hub', timestamp: ts,
        cluster: cluster.name, cluster_type: cluster.type,
        monitor_id: e.entityId, monitor_name: e.displayName, monitor_type: t.kind,
        availability_pct: a, state: syntheticState(a, th),
        tags: (e.tags ?? []).slice(0, 20).map((x) => (x.value ? `${x.key}:${x.value}` : x.key)),
        monitor_link: linkFor(cluster, 'synthetic', { entity_id: e.entityId, gen3_id: gen3MonitorId(e.entityId) }).url, // monitor page; the environment home if the template cannot be filled
        cluster_home_link: homeLink(cluster),
      });
    }
  }
  return { records, pulled: records.length };
}

// ---------------------------------------------------------------- hosts and services
// Inventory plus last-hour metrics. Inventory failing means no records at all (never fake data). Metrics failing
// alone still writes the inventory as no_data (never healthy) and reports the job as failed.
async function healthJob(cluster, token, ctx, { type, fields, entity, build }) {
  const base = baseOf(cluster);
  const metrics = HEALTH_METRICS.filter((m) => m.entity === entity);
  const metricUrl = (m) =>
    `${base}/metrics/query?metricSelector=${encodeURIComponent(`${m.sel}:splitBy("${m.dim}"):${m.agg}:limit(${MAX_ENTITIES})`)}&from=now-1h&resolution=Inf`;
  const path = `/entities?entitySelector=${encodeURIComponent(`type("${type}")`)}&pageSize=${MAX_ENTITIES}&fields=${encodeURIComponent(fields)}`;

  const [entR, ...metricRs] = await Promise.allSettled([
    fetchPaged(base, path, 'entities', token, ctx),
    ...metrics.map((m) => getJson(metricUrl(m), token, ctx)),
  ]);
  if (entR.status === 'rejected') throw withContext(entR.reason, 'inventory');
  const maps = {};
  metrics.forEach((m, i) => { maps[m.key] = metricRs[i].status === 'fulfilled' ? parseMetricSeries(metricRs[i].value) : new Map(); });
  const records = build(cluster, entR.value, maps, iso(ctx));
  const failed = metricRs.find((r) => r.status === 'rejected');
  return { records, pulled: records.length, error: failed ? withContext(failed.reason, 'metrics') : null };
}

// ---- The hub's own tenant (self): the same records, read with DQL from Grail instead of the classic API.
// Entities are keyed by host.name / service.name because OpenTelemetry data has no dt.entity.* id. One query per
// record type; a failed query means no records for that job (never made-up values).
const dqlHostsQuery = `timeseries cpu = avg(dt.host.cpu.usage), mem = avg(dt.host.memory.usage), disk = max(dt.host.disk.used.percent), by:{host.name}, from:now()-1h, interval:1h
| filter isNotNull(host.name)
| fieldsAdd cpu = arrayAvg(cpu), mem = arrayAvg(mem), disk = arrayMax(disk)
| fields host.name, cpu, mem, disk`;
// OneAgent services carry their name in dt.service.name, OpenTelemetry ones in service.name; both are read. p90 is the
// highest p90 of the series that share a name (an upper bound, not an exact percentile across them).
const dqlServicesQuery = `timeseries reqs = sum(dt.service.request.count), fails = sum(dt.service.request.failure_count), p90 = percentile(dt.service.request.response_time, 90), by:{service.name, dt.service.name}, from:now()-1h, interval:1h
| fieldsAdd name = coalesce(service.name, dt.service.name), reqs = arraySum(reqs), fails = arraySum(fails), p90 = arrayMax(p90)
| filter isNotNull(name)
| summarize reqs = sum(reqs), fails = sum(fails), p90 = max(p90), by:{name}
| fields name, reqs, fails, p90`;
const numOrNull = (v) => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v));

export async function selfHostsJob(cluster, ctx) {
  if (!ctx.queryFn) throw new CollectError('config_error', 'no DQL runner available for the local cluster');
  const rows = (await ctx.queryFn(dqlHostsQuery)).filter((r) => r['host.name']);
  const entities = rows.map((r) => ({ entityId: r['host.name'], displayName: r['host.name'], tags: [] }));
  const maps = { cpu: new Map(), mem: new Map(), disk: new Map(), avail: new Map() };
  for (const r of rows) for (const k of ['cpu', 'mem', 'disk']) { const v = numOrNull(r[k]); if (v !== null) maps[k].set(r['host.name'], v); }
  const records = buildHostRecords(cluster, entities, maps, iso(ctx));
  return { records, pulled: records.length };
}

export async function selfServicesJob(cluster, ctx) {
  if (!ctx.queryFn) throw new CollectError('config_error', 'no DQL runner available for the local cluster');
  const rows = (await ctx.queryFn(dqlServicesQuery)).filter((r) => r.name);
  const entities = rows.map((r) => ({ entityId: r.name, displayName: r.name, tags: [] }));
  const maps = { p90: new Map(), fail: new Map(), reqs: new Map() };
  for (const r of rows) {
    const id = r.name;
    const reqs = numOrNull(r.reqs), fails = numOrNull(r.fails), p90 = numOrNull(r.p90);
    if (reqs !== null) maps.reqs.set(id, reqs);
    if (reqs && fails !== null) maps.fail.set(id, (fails / reqs) * 100); // percent of requests
    if (p90 !== null) maps.p90.set(id, p90); // microseconds, as the classic metric (buildServiceRecords converts)
  }
  const records = buildServiceRecords(cluster, entities, maps, iso(ctx));
  return { records, pulled: records.length };
}

// hostGroupName is a HOST property only: asking for it on SERVICE returns HTTP 400 (found on a real run).
export const hostsJob = (cluster, token, ctx) =>
  cluster.self ? selfHostsJob(cluster, ctx)
    : healthJob(cluster, token, ctx, { type: 'HOST', fields: '+tags,+managementZones,+properties.hostGroupName', entity: 'host', build: buildHostRecords });
export const servicesJob = (cluster, token, ctx) =>
  cluster.self ? selfServicesJob(cluster, ctx)
    : healthJob(cluster, token, ctx, { type: 'SERVICE', fields: '+tags,+managementZones', entity: 'service', build: buildServiceRecords });
hostsJob.supportsSelf = true;
servicesJob.supportsSelf = true;

// ---------------------------------------------------------------- security findings (RVA)
// Open security problems (runtime vulnerability analytics) per environment: counts by risk level, plus the worst
// TOP_VULNERABILITIES for drill-down. Verified on the Managed cluster (354 open, levels CRITICAL/HIGH/MEDIUM/LOW/NONE); needs the
// securityProblems.read scope on the token. Muted findings are counted separately and left out of the levels.
export const RISK_LEVELS = ['CRITICAL', 'HIGH', 'MEDIUM', 'LOW', 'NONE'];
// Enough to see how findings spread across environments (the app groups them by package and CVE). The summary record
// always carries the true counts; if an environment has more open findings than this, the app says the list is partial.
export const TOP_VULNERABILITIES = 300;

// The hub's own tenant: open, unmuted findings from the latest state report of each vulnerability (security.events).
const dqlSecurityQuery = `fetch security.events, from:now()-2h
| filter event.type == "VULNERABILITY_STATE_REPORT_EVENT"
| sort timestamp desc
| dedup vulnerability.id
| filter vulnerability.resolution.status == "OPEN" and vulnerability.mute.status == "NOT_MUTED"
| fields vulnerability.id, vulnerability.display_id, event.description, vulnerability.risk.level, vulnerability.risk.score, vulnerability.references.cve, vulnerability.technology, affected_entities.vulnerable_components.names
| sort vulnerability.risk.score desc
| limit 5000`;

export function selfSecurityRecords(cluster, rows, ts) {
  const level = (r) => (RISK_LEVELS.includes(r['vulnerability.risk.level']) ? r['vulnerability.risk.level'] : 'NONE');
  const counts = Object.fromEntries(RISK_LEVELS.map((l) => [l.toLowerCase(), rows.filter((r) => level(r) === l).length]));
  const summary = {
    'event.type': 'hub.security', 'event.provider': 'multicluster-hub', timestamp: ts,
    cluster: cluster.name, cluster_type: cluster.type,
    open_total: rows.length, ...counts, muted: 0, capped: rows.length >= 5000,
    cluster_home_link: homeLink(cluster),
  };
  const top = rows.slice(0, TOP_VULNERABILITIES).map((r) => ({
    'event.type': 'hub.vulnerability', 'event.provider': 'multicluster-hub', timestamp: ts,
    cluster: cluster.name, cluster_type: cluster.type,
    security_problem_id: String(r['vulnerability.id']), display_id: r['vulnerability.display_id'] ?? null, title: r['event.description'] ?? null,
    risk_level: level(r), risk_score: numOrNull(r['vulnerability.risk.score']),
    technology: r['vulnerability.technology'] ?? null, package_name: (r['affected_entities.vulnerable_components.names'] ?? [])[0] ?? null,
    cve_ids: (r['vulnerability.references.cve'] ?? []).slice(0, 5).join(', '),
    link: linkFor(cluster, 'security', { problem_id: r['vulnerability.id'] }).url,
    cluster_home_link: homeLink(cluster),
  }));
  return [summary, ...top];
}

export async function securityJob(cluster, token, ctx) {
  if (cluster.self) {
    if (!ctx.queryFn) throw new CollectError('config_error', 'no DQL runner available for the local cluster');
    const rows = await ctx.queryFn(dqlSecurityQuery);
    return { records: selfSecurityRecords(cluster, rows, iso(ctx)), pulled: rows.length };
  }
  const base = baseOf(cluster);
  let url = `${base}/securityProblems?securityProblemSelector=${encodeURIComponent('status("OPEN")')}&pageSize=500&fields=${encodeURIComponent('+riskAssessment')}`;
  const list = [];
  let capped = false;
  for (let page = 0; url; page++) {
    if (page >= MAX_PAGES) { capped = true; break; } // counts are then a lower bound, flagged on the record
    const body = await getJson(url, token, ctx);
    list.push(...(body.securityProblems ?? []));
    url = body.nextPageKey ? `${base}/securityProblems?nextPageKey=${encodeURIComponent(body.nextPageKey)}` : null;
  }
  const ts = iso(ctx);
  const open = list.filter((x) => !x.muted);
  const level = (x) => (RISK_LEVELS.includes(x.riskAssessment?.riskLevel) ? x.riskAssessment.riskLevel : 'NONE');
  const counts = Object.fromEntries(RISK_LEVELS.map((l) => [l.toLowerCase(), open.filter((x) => level(x) === l).length]));
  const summary = {
    'event.type': 'hub.security', 'event.provider': 'multicluster-hub', timestamp: ts,
    cluster: cluster.name, cluster_type: cluster.type,
    open_total: open.length, ...counts, muted: list.length - open.length, capped,
    cluster_home_link: homeLink(cluster),
  };
  const top = open
    .slice()
    .sort((a, b) => (b.riskAssessment?.riskScore ?? 0) - (a.riskAssessment?.riskScore ?? 0))
    .slice(0, TOP_VULNERABILITIES)
    .map((x) => ({
      'event.type': 'hub.vulnerability', 'event.provider': 'multicluster-hub', timestamp: ts,
      cluster: cluster.name, cluster_type: cluster.type,
      security_problem_id: x.securityProblemId, display_id: x.displayId ?? null, title: x.title,
      risk_level: level(x), risk_score: x.riskAssessment?.riskScore ?? null,
      technology: x.technology ?? null, package_name: x.packageName ?? null,
      cve_ids: (x.cveIds ?? []).slice(0, 5).join(', '),
      link: linkFor(cluster, 'security', { problem_id: x.securityProblemId }).url, // the environment's vulnerabilities list
      cluster_home_link: homeLink(cluster),
    }));
  return { records: [summary, ...top], pulled: open.length };
}
securityJob.supportsSelf = true;

// ---------------------------------------------------------------- Kubernetes clusters and nodes
// Two separate questions, kept apart on purpose:
//   1. Is the cluster up and working?  -> reporting (seen within the stale window), its nodes up, no availability problem
//   2. Are there issues related to it? -> open problems on its workloads and nodes (joined at view time, see k8s_latest)
// This job only collects what answers question 1 and the inventory: one hub.k8s record per cluster and one hub.k8s_node
// record per node. Health is NOT decided here (jobs are independent). The classic builtin:cloud.kubernetes.* metrics
// return no data on the real clusters, so none are used; a node is up when it is reporting and its host is available.
// Clusters come from a 30-day window so one that stopped reporting still appears (it is down, not gone); the counts
// come from the current window so they do not include entities that left long ago.
const K8S_CLUSTER_FIELDS = '+properties,+tags,+managementZones,+lastSeenTms,+fromRelationships';
const entitiesPath = (type, fields, from) =>
  `/entities?entitySelector=${encodeURIComponent(`type("${type}")`)}&pageSize=500&fields=${encodeURIComponent(fields)}${from ? `&from=${from}` : ''}`;
const relIds = (rels, key, type) => (rels?.[key] ?? []).filter((x) => !type || x.type === type).map((x) => x.id);

export async function kubernetesJob(cluster, token, ctx) {
  const base = baseOf(cluster);
  const now = ctx.now ?? Date.now();
  const st = ctx.settings ?? {};
  const reportingMs = (st.schedule_interval_min ?? 15) * (st.stale_multiplier ?? 2) * 60000; // same window the views use
  const [all, current, nodes] = await Promise.all([
    fetchPaged(base, entitiesPath('KUBERNETES_CLUSTER', K8S_CLUSTER_FIELDS, 'now-30d'), 'entities', token, ctx),
    fetchPaged(base, entitiesPath('KUBERNETES_CLUSTER', '+lastSeenTms,+fromRelationships'), 'entities', token, ctx),
    fetchPaged(base, entitiesPath('KUBERNETES_NODE', '+lastSeenTms,+fromRelationships,+toRelationships'), 'entities', token, ctx),
  ]);
  const ts = iso(ctx);
  const currentById = new Map(current.map((e) => [e.entityId, e]));
  const reporting = (lastSeen) => (lastSeen ? now - lastSeen <= reportingMs : false);

  const clusterRecords = all.map((e) => {
    const counts = currentById.get(e.entityId) ?? e; // a cluster only in the 30-day list keeps its last known counts
    const n = (key) => (counts.fromRelationships?.[key] ?? []).length;
    return {
      'event.type': 'hub.k8s', 'event.provider': 'multicluster-hub', timestamp: ts,
      cluster: cluster.name, cluster_type: cluster.type,
      k8s_cluster_id: e.entityId, name: e.displayName,
      distribution: e.properties?.kubernetesDistribution ?? null,
      monitoring_mode: (e.properties?.kubernetesMonitoringModes ?? []).join(', '),
      nodes: n('isClusterOfNode'), namespaces: n('isClusterOfNamespace'), workloads: n('isClusterOfCa'), services: n('isClusterOfService'),
      last_seen: e.lastSeenTms ? new Date(e.lastSeenTms).toISOString() : null,
      reporting: reporting(e.lastSeenTms),
      app: deriveApp(cluster, { entityTags: e.tags, managementZones: e.managementZones }),
      entity_link: linkFor(cluster, 'kubernetes', { entity_id: e.entityId }).url, // home link until templates are verified
      cluster_home_link: homeLink(cluster),
    };
  });

  const nodeRecords = nodes
    .map((e) => ({ e, k8s: relIds(e.toRelationships, 'isClusterOfNode', 'KUBERNETES_CLUSTER')[0] }))
    .filter((x) => x.k8s) // a node we cannot place in a cluster cannot be counted for one
    .map(({ e, k8s }) => ({
      'event.type': 'hub.k8s_node', 'event.provider': 'multicluster-hub', timestamp: ts,
      cluster: cluster.name, cluster_type: cluster.type,
      k8s_cluster_id: k8s, node_id: e.entityId, node_name: e.displayName,
      host_id: relIds(e.fromRelationships, 'isNodeOfHost')[0] ?? null,
      last_seen: e.lastSeenTms ? new Date(e.lastSeenTms).toISOString() : null,
      reporting: reporting(e.lastSeenTms),
      cluster_home_link: homeLink(cluster),
    }));

  return { records: [...clusterRecords, ...nodeRecords], pulled: clusterRecords.length };
}
