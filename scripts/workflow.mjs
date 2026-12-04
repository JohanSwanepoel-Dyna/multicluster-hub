// Generates workflows/hub_collector.json.
//
//   get_clusters ──┬─ collect_problems ──┐
//                  ├─ collect_synthetic ─┤
//                  ├─ collect_hosts ─────┼─ write_status
//                  ├─ collect_services ──┤
//                  ├─ collect_security ──┤
//                  └─ collect_kubernetes ┘
//
// get_clusters       the cluster array, plus a run id and timestamp every task shares
// collect_<type>     one data type for ALL clusters, in parallel, isolated per cluster; ingests its own records
// write_status       waits for all four (even failed ones), writes one status record per cluster
//
// Workflow tasks cannot import local files, so the modules are inlined and the unit tests run the same code.
// Usage: node scripts/workflow.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { clusters as defaultClusters, settings as defaultSettings, requireEnvironments } from '../config/clusters.mjs';
import { WORKFLOW_TITLE } from './lib/hubobjects.mjs';

const root = new URL('..', import.meta.url).pathname;

const inline = (f) =>
  readFileSync(`${root}src/${f}`, 'utf8')
    .split('\n')
    .filter((l) => !/^import .*;\s*$/.test(l)) // single-line imports only (checked below)
    .join('\n')
    .replace(/^export (async function|function|const|class) /gm, '$1 ');

function libs(files) {
  return files.map((f) => {
    const code = inline(f);
    if (/^\s*import\s|^\s*export\s/m.test(code)) throw new Error(`${f}: multi-line import/export not supported by inliner`);
    return `// ---- src/${f} ----\n${code}`;
  }).join('\n');
}

// Strip the common leading indent of a template so the generated script is not indented.
function dedent(text) {
  const lines = text.replace(/^\n/, '').split('\n');
  const indent = Math.min(...lines.filter((l) => l.trim()).map((l) => l.match(/^ */)[0].length));
  return lines.map((l) => l.slice(indent)).join('\n');
}

const COLLECTOR_LIBS = ['http.mjs', 'links.mjs', 'status.mjs', 'normalise.mjs', 'health.mjs', 'jobs.mjs', 'runner.mjs'];
const STATUS_LIBS = ['http.mjs', 'links.mjs', 'status.mjs', 'runner.mjs', 'derive.mjs', 'alerts.mjs', 'davis.mjs'];

const LOAD_RUN = dedent(`
  // Shared by every task: the cluster array and run id written by get_clusters.
  async function loadRun(execution_id) {
    const res = await fetch(\`/platform/automation/v1/executions/\${execution_id}/tasks/get_clusters/result\`);
    return res.json();
  }
`);

const RUN_DQL = dedent(`
  import { queryExecutionClient } from '@dynatrace-sdk/client-query';

  // Runs DQL against this tenant (the local cluster), with the Workflow actor's own access.
  async function runDql(query) {
    let res = await queryExecutionClient.queryExecute({ body: { query, requestTimeoutMilliseconds: 20000, fetchTimeoutSeconds: 20, maxResultRecords: 10000 } });
    for (let i = 0; i < 30 && !res.result && res.requestToken; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      res = await queryExecutionClient.queryPoll({ requestToken: res.requestToken });
    }
    if (!res.result) throw new Error(\`DQL did not finish (state \${res.state})\`);
    return res.result.records;
  }
`);

function tokensBlock(clusters) {
  const keys = [...new Set(clusters.filter((c) => !c.mock && !c.self).map((c) => c.token_ref))];
  return `// ================================================================================
// TOKENS. The values are PLACEHOLDERS (__TOKEN_X__) in the file. "node scripts/wf.mjs push"
// replaces them from the local .env, so nobody pastes or sees a token in a file or chat.
// Demo decision: plain variables, not the credential vault. This block is repeated in each
// collect task and filled in all of them by push.
// A placeholder still in place gives that cluster's job the status auth_failed; the others are unaffected.
// Scopes per token: problems.read, metrics.read, entities.read, securityProblems.read.
// ================================================================================
const TOKENS = {
${keys.map((t) => `  ${t}: "__${t}__",`).join('\n')}
};
`;
}

function getClustersScript(clusters, settings) {
  const data = JSON.stringify({ clusters, settings }, null, 2).replace(/\n/g, '\n  ');
  return dedent(`
    // ================================================================================
    // THE CLUSTER ARRAY. Add a cluster by adding one object. Nothing else needs editing here.
    // Generated from the environments in .env: edit .env and run node scripts/wf.mjs push,
    // or edit the array below directly in the Workflow UI.
    // token_ref is the NAME of a key in the TOKENS block of the collect tasks. No tokens here.
    // "run" is the shared run id and timestamp that every task and the status records use.
    // ================================================================================
    export default async function () {
      const now = Date.now();
      const id = 'run-' + new Date(now).toISOString().slice(0, 16).replace(/[-:T]/g, '');
      return { ...${data}, run: { now, id } };
    }
  `) + '\n';
}

function collectorScript(clusters, { name, jobFn, dql }) {
  const glue = dedent(`
    export default async function ({ execution_id }) {
      const { clusters, settings, run } = await loadRun(execution_id);
      const { results, records } = await runJob({
        name: '${name}', job: ${jobFn}, clusters,
        ctx: { fetchFn: fetch, ${dql ? 'queryFn: runDql, ' : ''}tokens: TOKENS, now: run.now, settings, retries: 1, timeoutMs: 20000, backoffMs: 500 },
      });
      await ingestRecords(fetch, records); // throws if the hub rejects them, so the task fails visibly
      return { job: '${name}', run_id: run.id, results, ingested: records.length };
    }
  `);
  return [tokensBlock(clusters), libs(COLLECTOR_LIBS), dql ? RUN_DQL : '', LOAD_RUN, glue].filter(Boolean).join('\n') + '\n';
}

// State for alerting comes from the hub's own data: recent statuses (to count consecutive failures) and the
// newest alert event per cluster (to know whether one is already firing).
const HISTORY_DQL = JSON.stringify('fetch bizevents, from:now()-6h\n| filter event.type == "hub.cluster.status"\n| sort timestamp desc\n| fields cluster, status, timestamp\n| limit 10000');
const LAST_ALERTS_DQL = JSON.stringify('fetch bizevents, from:now()-30d\n| filter event.type == "hub.alert"\n| sort timestamp desc\n| dedup cluster\n| fields cluster, state, timestamp');

function statusScript() {
  const glue = dedent(`
    // Reads each collector's per-cluster results. A task that failed has no result: null, which
    // derive turns into a failed job for every cluster (never silently healthy).
    async function loadJob(execution_id, name) {
      try {
        const r = await fetch(\`/platform/automation/v1/executions/\${execution_id}/tasks/collect_\${name}/result\`);
        if (!r.ok) return null;
        const body = await r.json();
        return Array.isArray(body?.results) ? body.results : null;
      } catch {
        return null;
      }
    }

    export default async function ({ execution_id }) {
      const { clusters, settings, run } = await loadRun(execution_id);
      const jobResults = {};
      for (const name of JOB_NAMES) jobResults[name] = await loadJob(execution_id, name);

      let statuses = deriveStatuses(clusters, run, jobResults);
      let alerts = [];
      let alertingError = null;
      try {
        const history = await runDql(${HISTORY_DQL});
        const lastAlerts = await runDql(${LAST_ALERTS_DQL});
        ({ statuses, alerts } = decideAlerts({ statuses, history, lastAlerts, settings, clusters }));
      } catch (e) {
        alertingError = e; // statuses are still written, with unknown consecutive failures
      }
      await ingestRecords(fetch, [...statuses, ...alerts]);
      // Davis problem for every cluster failing at or above its threshold (re-sent each run to keep it open).
      const davis = await sendDavisEvents(fetch, davisEventsFor(statuses, clusters, settings));
      // Everything is written first; then fail the task visibly rather than run without alerting.
      const problems = [];
      if (alertingError) problems.push(\`alert check failed: \${alertingError.message}\`);
      if (davis.failures.length) problems.push(\`Davis problem not raised: \${davis.failures.map((f) => f.title + ' (' + f.reason + ')').join('; ')}\`);
      if (problems.length) throw new Error(\`statuses written, but \${problems.join(' | ')}\`);
      return {
        run_id: run.id,
        clusters: statuses.map((s) => ({ cluster: s.cluster, status: s.status, consecutive_failures: s.consecutive_failures, error: s.error_message })),
        alerts: alerts.map((a) => ({ cluster: a.cluster, state: a.state })),
        davis_events_sent: davis.sent,
      };
    }
  `);
  return [libs(STATUS_LIBS), RUN_DQL, LOAD_RUN, glue].join('\n') + '\n';
}

export function buildWorkflow({ clusters = defaultClusters, settings = defaultSettings } = {}) {
  const collectors = [
    { name: 'problems', jobFn: 'problemsJob', dql: true, x: 0 },
    { name: 'synthetic', jobFn: 'syntheticJob', dql: false, x: 1 },
    { name: 'hosts', jobFn: 'hostsJob', dql: false, x: 2 },
    { name: 'services', jobFn: 'servicesJob', dql: false, x: 3 },
    { name: 'security', jobFn: 'securityJob', dql: false, x: 4 },
    { name: 'kubernetes', jobFn: 'kubernetesJob', dql: false, x: 5 },
  ];
  const tasks = {
    get_clusters: {
      name: 'get_clusters',
      action: 'dynatrace.automations:run-javascript',
      description: 'The cluster array and the shared run id. The only place clusters are defined.',
      input: { script: getClustersScript(clusters, settings) },
      position: { x: 2, y: 1 },
      predecessors: [],
    },
  };
  for (const c of collectors) {
    tasks[`collect_${c.name}`] = {
      name: `collect_${c.name}`,
      action: 'dynatrace.automations:run-javascript',
      description: `Collect ${c.name} for every cluster in parallel, isolated per cluster; ingest the records.`,
      input: { script: collectorScript(clusters, c) },
      position: { x: c.x, y: 2 },
      predecessors: ['get_clusters'],
      conditions: { states: { get_clusters: 'SUCCESS' } },
    };
  }
  tasks.write_status = {
    name: 'write_status',
    action: 'dynatrace.automations:run-javascript',
    description: 'Wait for all collectors (even failed ones) and write one status record per cluster.',
    input: { script: statusScript() },
    position: { x: 2, y: 3 },
    predecessors: collectors.map((c) => `collect_${c.name}`),
    conditions: { states: Object.fromEntries(collectors.map((c) => [`collect_${c.name}`, 'ANY'])) },
  };

  return {
    title: WORKFLOW_TITLE,
    description:
      'Collects problems, synthetic monitors, host health, service health, security findings and Kubernetes clusters from several Dynatrace clusters into this tenant as bizevents, ' +
      'one parallel task per data type, then writes one status record per cluster. ' +
      'Setup: (1) tokens come from the local .env via "node scripts/wf.mjs push" (one read-only token per cluster, scopes problems.read, metrics.read, entities.read, securityProblems.read); ' +
      '(2) allow the cluster hostnames in Settings > external requests; (3) the run needs bizevents ingest permission. ' +
      'Cluster list: the get_clusters task. The schedule is controlled by settings.schedule_active in config/settings.mjs.',
    isPrivate: true,
    tasks,
    trigger: {
      schedule: {
        isActive: settings.schedule_active === true,
        isFaulty: false,
        rule: null,
        timezone: 'UTC',
        trigger: { type: 'interval', intervalMinutes: settings.schedule_interval_min },
        filterParameters: {},
        inputs: {},
      },
    },
  };
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  requireEnvironments();
  const workflow = buildWorkflow();
  // Safety: the generated file must never contain a token-like value.
  if (/dt0[a-z]\d{2}\.[A-Za-z0-9]{10,}/.test(JSON.stringify(workflow))) throw new Error('token-like string found in workflow');
  mkdirSync(`${root}workflows`, { recursive: true });
  writeFileSync(`${root}workflows/hub_collector.json`, JSON.stringify(workflow, null, 2));
  console.log(`workflow written: ${defaultClusters.length} clusters, ${Object.keys(workflow.tasks).length} tasks`);
}
