// write_status: combine the four collector tasks' per-cluster results into ONE status record per cluster.
// jobResults: { problems, synthetic, hosts, services }, each an array of runner results, or null when the
// whole task produced no result (it failed before returning). A missing result is a failed job, never a pass.
import { statusRecord, redact, JOB_NAMES } from './status.mjs';

// Which failure is reported first. Jobs not listed here (a data type added later) follow in JOB_NAMES order: they are
// NEVER skipped, because a job missing from this list used to mean its failure was silently ignored.
const PRIORITY = ['problems', 'hosts', 'services', 'synthetic', 'security', 'kubernetes'];
const orderOf = () => [...PRIORITY.filter((j) => JOB_NAMES.includes(j)), ...JOB_NAMES.filter((j) => !PRIORITY.includes(j))];

// Jobs that only make sense for clusters reached through their API. The local hub cluster only has problems,
// so a failed task for these jobs says nothing about it.
const SELF_JOBS = ['problems', 'hosts', 'services', 'security']; // jobs read with DQL on the hub's own environment; any other (including new) job does not apply

function resultFor(jobResults, job, cluster) {
  if (cluster.self && !SELF_JOBS.includes(job)) {
    return { state: 'skipped', status: null, http_code: null, error: 'not applicable to the local cluster', pulled: 0, duration_ms: 0 };
  }
  const arr = jobResults[job];
  if (!Array.isArray(arr)) {
    return { state: 'failed', status: 'config_error', http_code: null, error: `collect_${job} task produced no result`, pulled: 0, duration_ms: 0 };
  }
  return arr.find((r) => r.cluster === cluster.name)
    ?? { state: 'failed', status: 'config_error', http_code: null, error: `collect_${job} has no result for this cluster`, pulled: 0, duration_ms: 0 };
}

export function deriveStatuses(clusters, run, jobResults) {
  const runTs = new Date(run.now).toISOString();
  return clusters.map((cluster) => {
    const base = { runId: run.id, runTs, cluster, prev: null }; // previous-run state is not collected (see status.mjs)
    if (cluster.enabled === false) return statusRecord({ ...base, status: 'disabled' });

    const per = Object.fromEntries(JOB_NAMES.map((j) => [j, resultFor(jobResults, j, cluster)]));
    const jobs = Object.fromEntries(JOB_NAMES.map((j) => [j, per[j].state]));
    const pulled = Object.fromEntries(JOB_NAMES.map((j) => [j, per[j].pulled ?? 0]));
    const durationMs = Math.max(...JOB_NAMES.map((j) => per[j].duration_ms ?? 0));
    const active = orderOf().filter((j) => per[j].state !== 'skipped');
    const failed = active.filter((j) => per[j].state === 'failed');

    if (!failed.length) {
      return statusRecord({ ...base, status: 'ok', httpCode: cluster.self ? null : 200, durationMs, pulled, jobs });
    }
    const first = per[failed[0]];
    if (failed.length === active.length) {
      // Every job that ran failed: the cluster itself is down, unauthorised or misconfigured.
      return statusRecord({ ...base, status: first.status ?? 'unreachable', httpCode: first.http_code, errorMessage: redact(first.error), durationMs, pulled, jobs });
    }
    const more = failed.length > 1 ? ` (+${failed.length - 1} more failed: ${failed.slice(1).join(', ')})` : '';
    return statusRecord({
      ...base, status: 'partial', httpCode: first.http_code,
      errorMessage: redact(`${failed[0]} job: ${first.error}${more}`), durationMs, pulled, jobs,
    });
  });
}
