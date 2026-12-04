// Collector status records (spec section 6). One per cluster per run.
// Derived statuses (missing, stale) are NOT written here; the DQL view computes them.

const MAX_ERR = 300;

// Redact anything that looks like a token or credential from error text.
export function redact(msg) {
  return String(msg ?? '')
    .replace(/dt0[a-z]\d{2}\.[A-Za-z0-9._-]+/g, '[redacted]') // Dynatrace token shapes
    .replace(/(Api-Token|Bearer|Authorization:?)\s+\S+/gi, '$1 [redacted]')
    .replace(/(token|secret|password)=\S+/gi, '$1=[redacted]')
    .slice(0, MAX_ERR);
}

// The collector jobs, one parallel Workflow task each. Adding a job means adding its name here.
export const JOB_NAMES = ['problems', 'synthetic', 'hosts', 'services', 'security', 'kubernetes'];

export const FAILURE_STATUSES = ['unreachable', 'auth_failed', 'timeout', 'config_error'];

export function statusRecord({ runId, runTs, cluster, status, httpCode = null, errorMessage = null,
  durationMs = 0, pulled = {}, jobs = {}, prev = {} }) {
  // prev === null means previous-run state is unknown: write null, never a made-up count.
  const known = prev !== null;
  const failed = FAILURE_STATUSES.includes(status) || status === 'partial';
  const ok = status === 'ok';
  return {
    'event.type': 'hub.cluster.status',
    'event.provider': 'multicluster-hub',
    timestamp: runTs,
    run_id: runId,
    cluster: cluster.name,
    cluster_type: cluster.type,
    status,
    http_code: httpCode,
    error_message: errorMessage ? redact(errorMessage) : null,
    duration_ms: durationMs,
    ...Object.fromEntries(JOB_NAMES.flatMap((j) => [
      [`records_pulled_${j}`, pulled[j] ?? 0],
      [`job_status_${j}`, jobs[j] ?? (ok ? 'ok' : status === 'disabled' ? 'skipped' : 'failed')],
    ])),
    last_success_ts: ok ? runTs : prev?.last_success_ts ?? null,
    consecutive_failures: !known ? null : ok ? 0 : status === 'disabled' ? 0 : failed ? (prev.consecutive_failures ?? 0) + 1 : 0,
  };
}
