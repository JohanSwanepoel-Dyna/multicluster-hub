// Davis problem for a failing cluster (spec section 4: raise a notification after N consecutive failures).
// The documented path is the Events API v2: a CUSTOM_ALERT opens a problem, the same payload re-sent keeps it open,
// and it closes by itself once the timeout passes without a refresh. No explicit close is documented, so none is used:
//   - while a cluster is failing at or above its alert threshold, EVERY run re-sends the event (a refresh)
//   - on recovery nothing is sent and the problem closes within one timeout
// Timeout = 2 x the schedule interval, so one missed run does not close it. The title does not change with the
// failure class or count, so refreshes always hit the same problem.
import { isFailure } from './alerts.mjs';
import { homeLink } from './links.mjs';

const MAX_TIMEOUT_MIN = 360;

export function davisEventsFor(statuses, clusters, settings) {
  if (settings.alert_davis_problem === false) return [];
  const byName = new Map(clusters.map((c) => [c.name, c]));
  const timeout = Math.min(MAX_TIMEOUT_MIN, (settings.schedule_interval_min ?? 15) * 2);
  const events = [];
  for (const s of statuses) {
    const cluster = byName.get(s.cluster);
    const threshold = cluster?.overrides?.alert_after ?? settings.consecutive_failure_alert ?? 3;
    if (!cluster || !isFailure(s.status) || (s.consecutive_failures ?? 0) < threshold) continue;
    events.push({
      eventType: 'CUSTOM_ALERT',
      title: `Cluster ${cluster.name}: data collection failing`,
      timeout,
      properties: {
        'hub.cluster': cluster.name,
        'hub.cluster.type': cluster.type,
        'hub.status': s.status,
        'hub.alert.threshold': String(threshold),
        'hub.cluster.link': homeLink(cluster) ?? '',
        'hub.last_error': String(s.error_message ?? '').slice(0, 500),
      },
    });
  }
  return events;
}

// Sends the events and checks the per-event result. Returns { sent, failures: [{ title, reason }] }, never throws,
// so the caller can write everything else first and then fail the task visibly.
export async function sendDavisEvents(fetchFn, events) {
  const failures = [];
  let sent = 0;
  for (const ev of events) {
    try {
      const r = await fetchFn('/platform/classic/environment-api/v2/events/ingest', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(ev),
      });
      if (!r.ok) {
        failures.push({ title: ev.title, reason: `HTTP ${r.status} ${(await r.text()).slice(0, 160)}` });
        continue;
      }
      const body = await r.json().catch(() => ({}));
      const bad = (body.eventIngestResults ?? []).find((x) => x.status && x.status !== 'OK');
      if (bad) failures.push({ title: ev.title, reason: `event rejected: ${bad.status}` });
      else sent++;
    } catch (e) {
      failures.push({ title: ev.title, reason: String(e?.message ?? e) });
    }
  }
  return { sent, failures };
}
