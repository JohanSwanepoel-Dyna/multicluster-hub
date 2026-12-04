// Host and service health records (spec sections 7, 10 views 7 and 8). Pure functions.
// One record per entity per run: inventory attributes plus last-hour metrics, so a view never has to join.
// An inventory entity with no recent metric is state "no_data", never healthy (spec rule).
import { linkFor, homeLink } from './links.mjs';
import { deriveApp } from './normalise.mjs';

// Source metrics, verified on both real clusters (VERIFIED.md). Resolution=Inf gives one value per entity.
export const HEALTH_METRICS = [
  { key: 'cpu', entity: 'host', dim: 'dt.entity.host', sel: 'builtin:host.cpu.usage', agg: 'avg' },
  { key: 'mem', entity: 'host', dim: 'dt.entity.host', sel: 'builtin:host.mem.usage', agg: 'avg' },
  { key: 'disk', entity: 'host', dim: 'dt.entity.host', sel: 'builtin:host.disk.usedPct', agg: 'max' },
  { key: 'avail', entity: 'host', dim: 'dt.entity.host', sel: 'builtin:host.availability', agg: 'avg' },
  { key: 'p90', entity: 'service', dim: 'dt.entity.service', sel: 'builtin:service.response.time', agg: 'percentile(90)' },
  { key: 'fail', entity: 'service', dim: 'dt.entity.service', sel: 'builtin:service.errors.total.rate', agg: 'avg' },
  { key: 'reqs', entity: 'service', dim: 'dt.entity.service', sel: 'builtin:service.requestCount.total', agg: 'sum' },
];

export const MAX_ENTITIES = 500; // cardinality cap per entity type per cluster

// Thresholds come from config (cluster.overrides.thresholds), never from DQL (spec section 10).
export const DEFAULT_HEALTH_THRESHOLDS = {
  cpu_pct: 90, mem_pct: 90, disk_pct: 90,
  failure_rate_pct: 2, failure_fail_pct: 50,
};

const round = (v, d = 1) => (v === null || v === undefined ? null : Math.round(v * 10 ** d) / 10 ** d);

// Open problems are NOT part of the collected state: jobs run in parallel and independently, and the views
// join the open-problem counts from the problem records so the numbers always match the problem list.
export function hostState(m, th) {
  if ([m.cpu, m.mem, m.disk, m.avail].every((v) => v === null || v === undefined)) return 'no_data';
  if (m.avail !== null && m.avail < 50) return 'failed';
  const hot = (v, limit) => v !== null && v !== undefined && v >= limit;
  if ((m.avail !== null && m.avail < 100) || hot(m.cpu, th.cpu_pct) || hot(m.mem, th.mem_pct) || hot(m.disk, th.disk_pct)) return 'degraded';
  return 'healthy';
}

export function serviceState(m, th) {
  // A service with no requests in the window has no health signal: no data, not healthy.
  if (m.reqs === null || m.reqs === undefined || m.reqs === 0) return 'no_data';
  if (m.fail !== null && m.fail >= th.failure_fail_pct) return 'failed';
  if (m.fail !== null && m.fail >= th.failure_rate_pct) return 'degraded';
  return 'healthy';
}

// body: Metrics API v2 query response. Returns Map(entityId -> first non-null value).
export function parseMetricSeries(body) {
  const out = new Map();
  for (const d of body?.result?.[0]?.data ?? []) {
    const v = d.values?.find((x) => x !== null && x !== undefined);
    if (d.dimensions?.[0] !== undefined && v !== undefined) out.set(d.dimensions[0], v);
  }
  return out;
}

const tagStrings = (e) => (e.tags ?? []).slice(0, 10).map((t) => (t.value ? `${t.key}:${t.value}` : t.key));
const tagValue = (e, key) => (e.tags ?? []).find((t) => t.key === key)?.value ?? null;

// maps: { cpu: Map, mem, disk, avail, p90, fail, reqs } (a missing or failed metric is just an empty Map).
export function buildHostRecords(cluster, entities, maps, ts) {
  const th = { ...DEFAULT_HEALTH_THRESHOLDS, ...(cluster.overrides?.thresholds ?? {}) };
  return entities.slice(0, MAX_ENTITIES).map((e) => {
    const get = (k) => (maps[k]?.has(e.entityId) ? maps[k].get(e.entityId) : null);
    const m = { cpu: round(get('cpu')), mem: round(get('mem')), disk: round(get('disk')), avail: round(get('avail')) };
    return {
      'event.type': 'hub.host', 'event.provider': 'multicluster-hub', timestamp: ts,
      cluster: cluster.name, cluster_type: cluster.type,
      entity_id: e.entityId, name: e.displayName, host_group: e.properties?.hostGroupName ?? null,
      app: deriveApp(cluster, { entityTags: e.tags, managementZones: e.managementZones }),
      team: tagValue(e, 'team') ?? tagValue(e, 'owner'), env: tagValue(e, 'env'),
      cpu_pct: m.cpu, mem_pct: m.mem, disk_used_pct: m.disk, availability_pct: m.avail,
      state: hostState(m, th),
      tags: tagStrings(e),
      entity_link: linkFor(cluster, 'host', { entity_id: e.entityId }).url,
      cluster_home_link: homeLink(cluster),
    };
  });
}

export function buildServiceRecords(cluster, entities, maps, ts) {
  const th = { ...DEFAULT_HEALTH_THRESHOLDS, ...(cluster.overrides?.thresholds ?? {}) };
  return entities.slice(0, MAX_ENTITIES).map((e) => {
    const get = (k) => (maps[k]?.has(e.entityId) ? maps[k].get(e.entityId) : null);
    const p90us = get('p90');
    const m = { p90: p90us === null ? null : round(p90us / 1000), fail: round(get('fail'), 2), reqs: round(get('reqs'), 0) };
    return {
      'event.type': 'hub.service', 'event.provider': 'multicluster-hub', timestamp: ts,
      cluster: cluster.name, cluster_type: cluster.type,
      entity_id: e.entityId, name: e.displayName,
      app: deriveApp(cluster, { entityTags: e.tags, managementZones: e.managementZones }),
      team: tagValue(e, 'team') ?? tagValue(e, 'owner'), env: tagValue(e, 'env'),
      p90_ms: m.p90, failure_rate_pct: m.fail, request_count: m.reqs,
      state: serviceState(m, th),
      tags: tagStrings(e),
      entity_link: linkFor(cluster, 'service', { entity_id: e.entityId }).url,
      cluster_home_link: homeLink(cluster),
    };
  });
}
