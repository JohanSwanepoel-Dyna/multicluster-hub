// Runs one job for every cluster (in parallel, isolated) and ingests the records.
// Each Workflow collector task is just: load the run, runJob(), ingestRecords(). Nothing here knows about the other jobs.
import { CollectError, classifyError, validApiUrl } from './http.mjs';
import { redact, JOB_NAMES } from './status.mjs';

export function makeRunId(now) {
  return `run-${new Date(now).toISOString().slice(0, 16).replace(/[-:T]/g, '')}`;
}

const TOKEN_PLACEHOLDER = /^__TOKEN_\w+__$/;

// One cluster, one job -> a result object. Never throws.
//   state: ok | failed | skipped. On failed, status is the error class (unreachable, auth_failed, timeout, config_error).
async function runOne(name, job, cluster, ctx) {
  const started = Date.now();
  const result = (state, extra = {}) => ({ cluster: cluster.name, job: name, state, status: null, http_code: null, error: null, pulled: 0, duration_ms: Date.now() - started, ...extra });
  const failed = (e) => {
    const c = classifyError(e);
    return result('failed', { status: c.hubStatus, http_code: c.httpCode, error: redact(c.message) });
  };

  if (cluster.enabled === false) return { r: result('skipped', { error: 'disabled' }), records: [] };
  if (cluster.self && !job.supportsSelf) return { r: result('skipped', { error: 'not applicable to the local cluster' }), records: [] };

  let token = null;
  if (!cluster.self) {
    if (!validApiUrl(cluster.api_url)) return { r: failed(new CollectError('config_error', 'api_url is missing or not a valid URL')), records: [] };
    token = ctx.tokens?.[cluster.token_ref];
    if (!token || TOKEN_PLACEHOLDER.test(token)) {
      const why = token ? 'placeholder not replaced (run: node scripts/wf.mjs push)' : 'not set in the TOKENS block';
      return { r: failed(new CollectError('auth_failed', `token for ${cluster.token_ref} ${why}`)), records: [] };
    }
  }
  try {
    const out = await job(cluster, token, ctx);
    if (out.error) return { r: { ...failed(out.error), pulled: out.pulled ?? 0 }, records: out.records ?? [] }; // partial: keep what worked
    return { r: result('ok', { pulled: out.pulled ?? out.records.length }), records: out.records };
  } catch (e) {
    return { r: failed(e), records: [] };
  }
}

export async function runJob({ name, job, clusters, ctx }) {
  const outs = await Promise.all(clusters.map((c) => runOne(name, job, c, ctx)));
  return { results: outs.map((o) => o.r), records: outs.flatMap((o) => o.records) };
}

// Bizevents ingest in batches. Throws when the hub rejects them, so the Workflow task fails visibly.
export async function ingestRecords(fetchFn, records, batch = 500) {
  for (let i = 0; i < records.length; i += batch) {
    const r = await fetchFn('/platform/classic/environment-api/v2/bizevents/ingest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(records.slice(i, i + batch)),
    });
    if (!r.ok) throw new Error(`bizevent ingest failed: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
  }
  return records.length;
}
