// Cluster failure alerting (spec section 4: "raise a notification after N consecutive failures, not on one blip").
// Pure functions. The state lives in the hub's own data: the status history (to count consecutive failures) and
// the last hub.alert event per cluster (to know whether an alert is already firing), so nothing extra is stored.
//
// Rules:
//   failure   = status in unreachable | auth_failed | timeout | config_error (the cluster is down, unauthorised or misconfigured).
//               ok and partial both mean the cluster answered, so they end a streak. disabled is not a failure.
//   firing    = N failures in a row (default 3) and no alert is firing for this cluster yet: ONE alert per outage.
//   resolved  = the cluster is no longer failing while an alert is firing: ONE resolved event.
import { FAILURE_STATUSES } from './status.mjs';
import { homeLink } from './links.mjs';

export const isFailure = (status) => FAILURE_STATUSES.includes(status);

// history: [{ cluster, status, timestamp }] newest first, all clusters mixed.
// Returns the failure streak that ends at the newest record, when it began, and the last time the cluster was ok.
export function streakFor(history, clusterName) {
  let count = 0;
  let since = null;
  let lastOk = null;
  let counting = true;
  for (const h of history) {
    if (h.cluster !== clusterName) continue;
    if (counting && isFailure(h.status)) {
      count++;
      since = h.timestamp;
    } else {
      counting = false;
    }
    if (lastOk === null && h.status === 'ok') lastOk = h.timestamp;
  }
  return { count, since, lastOk };
}

function alertRecord(state, cluster, status, { consecutive, threshold, since, lastOk, run }) {
  const failing = state === 'firing';
  return {
    'event.type': 'hub.alert',
    'event.provider': 'multicluster-hub',
    timestamp: status.timestamp,
    state,
    cluster: cluster.name,
    cluster_type: cluster.type,
    status: status.status,
    consecutive_failures: consecutive,
    threshold,
    first_failure_ts: since,
    last_success_ts: lastOk,
    error_message: status.error_message ?? null,
    run_id: run.id,
    cluster_home_link: homeLink(cluster),
    title: failing ? `Cluster ${cluster.name}: collection failing (${status.status})` : `Cluster ${cluster.name}: collection recovered`,
    message: failing
      ? `${cluster.name} (${cluster.type}) has failed ${consecutive} runs in a row with ${status.status}${status.error_message ? `: ${status.error_message}` : ''}. Last success: ${lastOk ?? 'unknown'}.`
      : `${cluster.name} is collecting again (status ${status.status}). It had been failing since ${since ?? 'an unknown time'}.`,
  };
}

// statuses: this run's status records (from derive). Returns the same records completed with
// consecutive_failures and last_success_ts, plus the alert events to ingest.
export function decideAlerts({ statuses, history, lastAlerts, settings, clusters }) {
  const byName = new Map(clusters.map((c) => [c.name, c]));
  const firingNow = new Set(lastAlerts.filter((a) => a.state === 'firing').map((a) => a.cluster));
  const alerts = [];
  const out = statuses.map((s) => {
    const cluster = byName.get(s.cluster);
    const threshold = cluster?.overrides?.alert_after ?? settings.consecutive_failure_alert ?? 3;
    const { count, since, lastOk } = streakFor(history, s.cluster);
    const failing = isFailure(s.status);
    const consecutive = failing ? count + 1 : 0;
    const ctx = { consecutive, threshold, since: failing ? (since ?? s.timestamp) : since, lastOk, run: { id: s.run_id } };
    if (failing && consecutive >= threshold && !firingNow.has(s.cluster)) {
      alerts.push(alertRecord('firing', cluster, s, ctx));
    } else if (!failing && firingNow.has(s.cluster)) {
      alerts.push(alertRecord('resolved', cluster, s, { ...ctx, consecutive: count }));
    }
    return { ...s, consecutive_failures: consecutive, last_success_ts: s.status === 'ok' ? s.timestamp : lastOk };
  });
  return { statuses: out, alerts };
}
