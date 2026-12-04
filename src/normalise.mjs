// Normalises raw Problems API v2 objects into the common problem schema (spec section 5).
import { linkFor, homeLink } from './links.mjs';

const TOP_N_AFFECTED = 5;

function tag(entityTags, key) {
  const t = (entityTags || []).find((x) => x.key === key);
  return t ? (t.value ?? null) : null;
}

function entityType(id) {
  return id ? String(id).split('-')[0] : null; // e.g. SERVICE-ABC123 -> SERVICE
}

// Coarse category of an entity type, for grouping problems across clusters.
export function categoryOf(type) {
  if (!type) return 'Other';
  if (/^(KUBERNETES_|CLOUD_APPLICATION)/.test(type)) return 'Kubernetes';
  if (/^(HOST|PROCESS_GROUP|DISK|NETWORK|VIRTUALMACHINE|AZURE_|AWS_|CLOUD_)/.test(type)) return 'Infrastructure';
  if (/^(HTTP_CHECK|SYNTHETIC_TEST|EXTERNAL_SYNTHETIC)/.test(type)) return 'Synthetic';
  if (/^(SERVICE)/.test(type)) return 'Services';
  if (/APPLICATION$/.test(type) || /^(MOBILE_|CUSTOM_APPLICATION)/.test(type)) return 'Applications';
  return 'Other';
}

// The "app" of a problem. Per-cluster ordered rules (cluster.app_rules), because real clusters do not
// share the spec's app tag: 'tag:<key>' uses an entity tag, 'mz' uses a management zone (plain names
// before bracketed system zones such as "[Kubernetes] cluster", whose prefix is stripped).
export function deriveApp(cluster, raw) {
  for (const rule of cluster.app_rules ?? ['tag:app', 'mz']) {
    if (rule.startsWith('tag:')) {
      const v = tag(raw.entityTags, rule.slice(4));
      if (v) return v;
    } else if (rule === 'mz') {
      const zones = (raw.managementZones || []).map((m) => m.name).filter(Boolean);
      const plain = zones.find((z) => !z.startsWith('['));
      if (plain) return plain;
      if (zones[0]) return zones[0].replace(/^\[[^\]]+\]\s*/, '');
    }
  }
  return null;
}

function kindFor(id) {
  const t = entityType(id);
  return t === 'HOST' ? 'host' : t === 'SERVICE' ? 'service' : null;
}

export function normaliseProblem(cluster, raw, ingestedTs = new Date().toISOString()) {
  const root = raw.rootCauseEntity || null;
  const rootId = root?.entityId?.id ?? null;
  const affected = raw.affectedEntities || [];
  const rootKind = kindFor(rootId);

  const start = raw.startTime ?? null;
  const end = raw.endTime && raw.endTime > 0 ? raw.endTime : null;
  const durationEnd = end ?? Date.now();

  const eventTs = new Date(end ?? start ?? Date.now()).toISOString();
  return {
    'event.type': 'hub.problem',
    'event.provider': 'multicluster-hub',
    // Latest-state views order by this. Ingest time guarantees a later CLOSED always beats an earlier OPEN.
    timestamp: ingestedTs,
    cluster: cluster.name,
    cluster_type: cluster.type,
    problem_id: raw.problemId,
    display_id: raw.displayId,
    title: raw.title,
    severity_level: raw.severityLevel,
    impact_level: raw.impactLevel,
    status: raw.status, // OPEN | CLOSED
    start_time: start ? new Date(start).toISOString() : null,
    end_time: end ? new Date(end).toISOString() : null,
    duration_s: start ? Math.max(0, Math.round((durationEnd - start) / 1000)) : null,
    root_cause_entity_id: rootId,
    root_cause_entity_name: root?.name ?? null,
    root_cause_entity_type: entityType(rootId),
    affected_entity_types: [...new Set(affected.map((e) => entityType(e.entityId?.id)).filter(Boolean))],
    entity_category: categoryOf(entityType(affected[0]?.entityId?.id ?? rootId)),
    // raw tags kept so views and rules can be refined without re-collecting (capped)
    entity_tags: (raw.entityTags || []).slice(0, 20).map((t) => (t.value ? `${t.key}:${t.value}` : t.key)),
    affected_entities: affected.map((e) => e.entityId?.id).filter(Boolean),
    management_zones: (raw.managementZones || []).map((m) => m.name),
    app: deriveApp(cluster, raw),
    team: tag(raw.entityTags, 'team') ?? tag(raw.entityTags, 'owner'),
    env: tag(raw.entityTags, 'env'),
    problem_link: linkFor(cluster, 'problem', { problem_id: raw.problemId }).url,
    root_cause_entity_link: rootKind ? linkFor(cluster, rootKind, { entity_id: rootId }).url : null,
    affected_entity_links: affected
      .slice(0, TOP_N_AFFECTED)
      .map((e) => ({
        id: e.entityId?.id,
        name: e.name,
        url: kindFor(e.entityId?.id)
          ? linkFor(cluster, kindFor(e.entityId.id), { entity_id: e.entityId.id }).url
          : homeLink(cluster),
      })),
    cluster_home_link: homeLink(cluster),
    source_event_ts: eventTs,
    ingested_ts: ingestedTs,
  };
}
