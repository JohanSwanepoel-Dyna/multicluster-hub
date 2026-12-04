// Mock mode: synthetic raw API-shaped data per cluster scenario (spec section 12).
import { statusRecord } from './status.mjs';
import { normaliseProblem } from './normalise.mjs';

const MIN = 60_000;

const SCENARIOS = {
  ok: { httpCode: 200, durationMs: 2400, pulled: { problems: 4, hosts: 120, services: 300 } },
  partial: {
    httpCode: 200, durationMs: 30000,
    pulled: { problems: 4, hosts: 0, services: 280 },
    jobs: { problems: 'ok', hosts: 'failed', services: 'ok', synthetic: 'ok' },
    errorMessage: 'hosts job: timeout after 30000ms',
  },
  unreachable: { httpCode: null, durationMs: 5000, errorMessage: 'connect ECONNREFUSED 10.0.0.5:443' },
  auth_failed: { httpCode: 401, durationMs: 300, errorMessage: 'HTTP 401 Unauthorized (token for TOKEN_DEV_SAAS_F rejected)' },
  timeout: { httpCode: null, durationMs: 30000, errorMessage: 'request timed out after 30000ms (2 retries)' },
  config_error: { httpCode: null, durationMs: 1, errorMessage: 'api_url is not a valid URL' },
  disabled: { durationMs: 0 },
  stale: { httpCode: 200, durationMs: 2000, pulled: { problems: 2, metrics: 80, entities: 150 } },
};

// Small deterministic hash so ids are stable between runs.
function h(s) {
  let x = 2166136261;
  for (const c of s) x = Math.imul(x ^ c.charCodeAt(0), 16777619);
  return (x >>> 0).toString(16).toUpperCase().padStart(8, '0');
}

function rawProblems(cluster, now) {
  const n = cluster.name;
  const mk = (i, over) => ({
    problemId: `-${h(n + i)}${h(i + n)}_${now - i * 60 * MIN}V2`,
    displayId: `P-${24000 + parseInt(h(n + i).slice(0, 3), 16)}`,
    title: ['Response time degradation', 'Failure rate increase', 'CPU saturation', 'Host unavailable'][i % 4],
    severityLevel: ['PERFORMANCE', 'ERROR', 'RESOURCE_CONTENTION', 'AVAILABILITY'][i % 4],
    impactLevel: i % 2 ? 'SERVICES' : 'INFRASTRUCTURE',
    status: 'OPEN',
    startTime: now - (i + 1) * 45 * MIN,
    endTime: -1,
    rootCauseEntity: { entityId: { id: `${i % 4 === 3 || i % 4 === 2 ? 'HOST' : 'SERVICE'}-${h(n + 'rc' + i)}${h('rc' + i)}`, type: 'X' }, name: `entity-${i}` },
    affectedEntities: [{ entityId: { id: `SERVICE-${h(n + 'af' + i)}${h('af' + i)}` }, name: `affected-${i}` }],
    managementZones: [{ name: `${n}-mz` }],
    entityTags: [{ key: 'app', value: ['shop', 'billing', 'search', 'portal'][i % 4] }, { key: 'team', value: `team-${i % 2}` }, { key: 'env', value: 'prod' }],
    ...over,
  });
  return [
    mk(0),
    mk(1),
    mk(2, { status: 'CLOSED', endTime: now - 10 * MIN }),
    mk(3, { rootCauseEntity: undefined }), // problem with no root cause entity (acceptance test 12)
  ];
}

// Returns { statusRecords, problemRecords } for one run at time `now` (ms).
export function mockRun(clusters, settings, now = Date.now()) {
  const runId = `run-${new Date(now).toISOString().slice(0, 16).replace(/[-:T]/g, '')}`;
  const statusRecords = [];
  const problemRecords = [];
  for (const c of clusters) {
    const scenario = c.mock_status;
    if (scenario === 'missing') continue; // run never reached this cluster: no record at all
    const sc = SCENARIOS[scenario];
    const runTs = scenario === 'stale'
      ? new Date(now - settings.schedule_interval_min * settings.stale_multiplier * MIN - 90 * MIN).toISOString()
      : new Date(now).toISOString();
    const prev = FAILING_HISTORY[scenario] ?? {};
    statusRecords.push(statusRecord({ runId, runTs, cluster: c, status: scenario === 'stale' ? 'ok' : scenario, ...sc, prev }));
    // Only clusters whose problems job succeeded write problem data. Failures write nothing.
    const problemsOk = sc.pulled?.problems && (sc.jobs?.problems ?? 'ok') === 'ok';
    if (problemsOk && scenario !== 'stale') {
      for (const raw of rawProblems(c, now)) {
        problemRecords.push(normaliseProblem(c, raw, new Date(now).toISOString()));
      }
    }
  }
  return { runId, statusRecords, problemRecords };
}

// Pretend history so failing clusters show non-zero consecutive_failures.
const FAILING_HISTORY = {
  unreachable: { consecutive_failures: 4, last_success_ts: '2026-12-03T22:00:00.000Z' },
  auth_failed: { consecutive_failures: 1, last_success_ts: '2026-12-04T06:00:00.000Z' },
  timeout: { consecutive_failures: 2, last_success_ts: '2026-12-04T07:00:00.000Z' },
  partial: { consecutive_failures: 0, last_success_ts: '2026-12-04T07:30:00.000Z' },
  config_error: { consecutive_failures: 0, last_success_ts: null },
};
