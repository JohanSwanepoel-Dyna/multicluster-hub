// Runs the GENERATED task scripts (the exact code deployed to the tenant) against a fake platform and fake
// cluster APIs: get_clusters -> four collectors in parallel -> write_status.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildWorkflow as buildForReal } from '../scripts/workflow.mjs';
import { clusters, settings as baseSettings } from './fixtures.mjs';
import { injectTokens } from '../scripts/lib/secrets.mjs';
// always build from the generic fixtures, never from a developer's local .env
const buildWorkflow = (o = {}) => buildForReal({ clusters, settings: baseSettings, ...o });

const FAKE_TOKEN = 'dt0c01.ABCDEFGHIJKLMNOP.QRSTUVWXYZ012345';
const COLLECTORS = ['collect_problems', 'collect_synthetic', 'collect_hosts', 'collect_services', 'collect_security', 'collect_kubernetes'];

let counter = 0;
async function loadTask(dir, name, script) {
  // The tenant provides this SDK module at runtime; stub it here.
  const patched = script.replace("import { queryExecutionClient } from '@dynatrace-sdk/client-query';", 'const queryExecutionClient = globalThis.__qec;');
  const file = join(dir, `${name}-${counter++}.mjs`);
  writeFileSync(file, patched);
  return import(pathToFileURL(file).href);
}

const apiProblem = { problemId: 'P1', displayId: 'P-1', title: 'T', status: 'OPEN', severityLevel: 'ERROR', impactLevel: 'SERVICES',
  startTime: Date.now() - 60000, endTime: -1, affectedEntities: [{ entityId: { id: 'HOST-1' } }], managementZones: [], entityTags: [] };

function clusterApi(url, { down }) {
  const ok = (b) => ({ ok: true, status: 200, json: async () => b, text: async () => JSON.stringify(b) });
  if (down?.some((h) => url.includes(h))) throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } });
  const u = decodeURIComponent(url);
  if (u.includes('/securityProblems')) return ok({ securityProblems: [{ securityProblemId: '1', status: 'OPEN', muted: false, title: 'v', riskAssessment: { riskLevel: 'CRITICAL', riskScore: 9.9 } }, { securityProblemId: '2', status: 'OPEN', muted: false, title: 'w', riskAssessment: { riskLevel: 'HIGH', riskScore: 7 } }] });
  if (u.includes('/problems')) return ok({ problems: [apiProblem] });
  if (u.includes('/entities')) {
    if (u.includes('type("KUBERNETES_NODE")')) return ok({ entities: [{ entityId: 'KUBERNETES_NODE-1', displayName: 'n1', lastSeenTms: Date.now(), toRelationships: { isClusterOfNode: [{ id: 'KUBERNETES_CLUSTER-C1', type: 'KUBERNETES_CLUSTER' }] }, fromRelationships: { isNodeOfHost: [{ id: 'HOST-1', type: 'HOST' }] } }] });
    if (u.includes('type("KUBERNETES_CLUSTER")')) return ok({ entities: [{ entityId: 'KUBERNETES_CLUSTER-C1', displayName: 'k1', lastSeenTms: Date.now(), properties: {}, fromRelationships: {} }] });
    if (u.includes('type("HTTP_CHECK")')) return ok({ entities: [{ entityId: 'HTTP_CHECK-1', displayName: 'check' }] });
    if (u.includes('type("HOST")')) return ok({ entities: [{ entityId: 'HOST-1', displayName: 'h1' }] });
    if (u.includes('type("SERVICE")')) return ok({ entities: [{ entityId: 'SERVICE-1', displayName: 's1' }] });
    return ok({ entities: [] });
  }
  if (u.includes('/metrics/query')) return ok({ result: [{ data: [{ dimensions: ['HOST-1'], values: [10] }, { dimensions: ['SERVICE-1'], values: [10] }, { dimensions: ['HTTP_CHECK-1'], values: [100] }] }] });
  return ok({});
}

// Runs the whole workflow once. Returns what was ingested and each task's outcome.
async function simulate({ tokens = true, down = [], failIngestFor = null, history = [], lastAlerts = [], dqlFailsFor = null, davisFails = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'wf-sim-'));
  const realFetch = globalThis.fetch;
  try {
    let wf = buildWorkflow();
    if (tokens) wf = injectTokens(wf, { TOKEN_MANAGED_A: FAKE_TOKEN, TOKEN_SAAS_B: FAKE_TOKEN }).workflow;
    // the stub is read when each script is imported, so it must exist first
    globalThis.__qec = {
      queryExecute: async ({ body }) => {
        const q = body.query;
        if (dqlFailsFor && q.includes(dqlFailsFor)) throw new Error('missing permission storage:events:read');
        return { result: { records: q.includes('hub.cluster.status') ? history : q.includes('hub.alert') ? lastAlerts : [] } };
      },
    };
    const mods = {};
    for (const [name, t] of Object.entries(wf.tasks)) mods[name] = await loadTask(dir, name, t.input.script);

    const outputs = {};          // task name -> returned value (what the platform stores as its result)
    const failedTasks = new Set();
    const ingested = [];
    const clusterCalls = [];
    const davisEvents = [];
    globalThis.fetch = async (url, opts = {}) => {
      url = String(url);
      const m = url.match(/\/tasks\/([a-z_]+)\/result$/);
      if (m) {
        if (failedTasks.has(m[1]) || !(m[1] in outputs)) return { ok: false, status: 404, json: async () => ({}) };
        return { ok: true, status: 200, json: async () => outputs[m[1]] };
      }
      if (url.includes('/events/ingest')) {
        if (davisFails) return { ok: false, status: 403, text: async () => 'missing scope events.ingest', json: async () => ({}) };
        davisEvents.push(JSON.parse(opts.body));
        return { ok: true, status: 201, text: async () => '', json: async () => ({ eventIngestResults: [{ status: 'OK' }] }) };
      }
      if (url.includes('bizevents/ingest')) {
        const recs = JSON.parse(opts.body);
        if (failIngestFor && recs.some((r) => r['event.type'] === failIngestFor)) return { ok: false, status: 403, text: async () => 'missing scope' };
        ingested.push(...recs);
        return { ok: true, status: 202, text: async () => '' };
      }
      clusterCalls.push(url);
      return clusterApi(url, { down });
    };
    const exec = async (name) => {
      try { outputs[name] = await mods[name].default({ execution_id: 'e1' }); } catch (e) { failedTasks.add(name); outputs[name] = { error: String(e.message) }; }
    };
    await exec('get_clusters');
    await Promise.all(COLLECTORS.map(exec));   // parallel, like the platform runs them
    await exec('write_status');
    const statuses = Object.fromEntries((outputs.write_status.clusters ?? []).map((c) => [c.cluster, c]));
    return { statuses, ingested, outputs, failedTasks, clusterCalls, davisEvents };
  } finally {
    globalThis.fetch = realFetch;
    delete globalThis.__qec;
    rmSync(dir, { recursive: true, force: true });
  }
}

const count = (recs, type) => recs.filter((r) => r['event.type'] === type).length;

test('workflow structure: collectors run in parallel after get_clusters; write_status waits for all, even failed', () => {
  const w = buildWorkflow();
  assert.deepEqual(Object.keys(w.tasks), ['get_clusters', ...COLLECTORS, 'write_status']);
  for (const c of COLLECTORS) assert.deepEqual(w.tasks[c].predecessors, ['get_clusters']);
  assert.deepEqual(w.tasks.write_status.predecessors, COLLECTORS);
  assert.deepEqual(Object.values(w.tasks.write_status.conditions.states), ['ANY', 'ANY', 'ANY', 'ANY', 'ANY', 'ANY']);
  // no collector depends on another collector
  for (const c of COLLECTORS) assert.ok(!w.tasks[c].predecessors.some((p) => COLLECTORS.includes(p)));
});

test('task positions are whole numbers (the tenant rejects anything else with HTTP 400)', () => {
  for (const [name, t] of Object.entries(buildWorkflow().tasks)) {
    assert.ok(Number.isInteger(t.position.x) && Number.isInteger(t.position.y), `${name}: ${JSON.stringify(t.position)}`);
  }
});

test('schedule: interval and active flag come from settings, and a push cannot silently switch it off', () => {
  const on = buildWorkflow({ settings: { schedule_interval_min: 15, schedule_active: true } }).trigger.schedule;
  assert.equal(on.isActive, true);
  assert.deepEqual(on.trigger, { type: 'interval', intervalMinutes: 15 });
  assert.equal(buildWorkflow({ settings: { schedule_interval_min: 15 } }).trigger.schedule.isActive, false);
});

test('healthy run: every data type ingested by its own task, one status per cluster, all ok', async () => {
  const r = await simulate();
  assert.deepEqual(Object.fromEntries(Object.entries(r.statuses).map(([k, v]) => [k, v.status])), { 'managed-a': 'ok', 'saas-b': 'ok', 'hub': 'ok' });
  assert.equal(count(r.ingested, 'hub.problem'), 2);   // one per real cluster, none from the hub
  assert.equal(count(r.ingested, 'hub.synthetic'), 2);
  assert.equal(count(r.ingested, 'hub.host'), 2);
  assert.equal(count(r.ingested, 'hub.service'), 2);
  assert.equal(count(r.ingested, 'hub.security'), 3);       // one summary per environment, the hub's own too (read with DQL, zero findings here)
  assert.equal(count(r.ingested, 'hub.vulnerability'), 4);  // the two worst of each
  assert.equal(count(r.ingested, 'hub.k8s'), 2);           // one Kubernetes cluster per real environment
  assert.equal(count(r.ingested, 'hub.k8s_node'), 2);      // and its node
  assert.equal(count(r.ingested, 'hub.cluster.status'), 3);
  assert.equal(r.outputs.collect_hosts.job, 'hosts');
  assert.equal(r.outputs.collect_problems.run_id, r.outputs.write_status.run_id); // one shared run id
  assert.ok(r.ingested.every((x) => !x.run_id || x.run_id === r.outputs.get_clusters.run.id));
});

test('no token appears in anything ingested or returned', async () => {
  const r = await simulate();
  const blob = JSON.stringify([r.ingested, r.outputs]);
  assert.ok(!blob.includes('ABCDEFGHIJKLMNOP'));
});

test('a cluster that is down fails every job for it, the rest are untouched (acceptance 3 and 4)', async () => {
  const r = await simulate({ down: ['saas-b'] });
  assert.equal(r.statuses['saas-b'].status, 'unreachable');
  assert.equal(r.statuses['managed-a'].status, 'ok');
  assert.equal(r.statuses['hub'].status, 'ok');
  assert.ok(!r.ingested.some((x) => x.cluster === 'saas-b' && x['event.type'] !== 'hub.cluster.status'), 'a failed cluster writes no data');
});

test('a collector task that dies shows up as a failed job for every API cluster, not as healthy', async () => {
  const r = await simulate({ failIngestFor: 'hub.host' });
  assert.ok(r.failedTasks.has('collect_hosts'));
  assert.equal(r.statuses['managed-a'].status, 'partial');
  assert.match(r.statuses['managed-a'].error, /hosts job: collect_hosts task produced no result/);
  assert.equal(r.statuses['saas-b'].status, 'partial');
  assert.equal(r.statuses['hub'].status, 'partial');      // hosts are read for the local cluster too, so its host job failed as well
  assert.equal(count(r.ingested, 'hub.problem'), 2);             // the other tasks were not affected
  assert.equal(count(r.ingested, 'hub.service'), 2);
});

test('placeholders never replaced: the clusters report auth_failed and no cluster API is called', async () => {
  const r = await simulate({ tokens: false });
  assert.equal(r.statuses['managed-a'].status, 'auth_failed');
  assert.match(r.statuses['managed-a'].error, /placeholder not replaced/);
  assert.equal(r.statuses['hub'].status, 'ok');
  assert.equal(r.clusterCalls.length, 0);
});

// ---------------------------------------------------------------- alerting through the generated write_status
const tsAgo = (min) => new Date(Date.now() - min * 60000).toISOString();
const failedRuns = (cluster, n) => Array.from({ length: n }, (_, i) => ({ cluster, status: 'unreachable', timestamp: tsAgo((i + 1) * 15) }));

test('alerting: healthy run raises nothing and counts zero failures', async () => {
  const r = await simulate();
  assert.equal(count(r.ingested, 'hub.alert'), 0);
  assert.ok(Object.values(r.statuses).every((s) => s.consecutive_failures === 0));
});

test('alerting: the 3rd failed run in a row fires one alert, and the status record carries the count', async () => {
  const r = await simulate({ down: ['saas-b'], history: failedRuns('saas-b', 2) });
  const alerts = r.ingested.filter((x) => x['event.type'] === 'hub.alert');
  assert.equal(alerts.length, 1);
  assert.equal(alerts[0].cluster, 'saas-b');
  assert.equal(alerts[0].state, 'firing');
  assert.equal(r.statuses['saas-b'].consecutive_failures, 3);
  assert.deepEqual(r.outputs.write_status.alerts, [{ cluster: 'saas-b', state: 'firing' }]);
});

test('alerting: the 2nd failed run is a blip, and an outage already alerted does not alert again', async () => {
  const blip = await simulate({ down: ['saas-b'], history: failedRuns('saas-b', 1) });
  assert.equal(count(blip.ingested, 'hub.alert'), 0);
  const again = await simulate({ down: ['saas-b'], history: failedRuns('saas-b', 5), lastAlerts: [{ cluster: 'saas-b', state: 'firing', timestamp: tsAgo(60) }] });
  assert.equal(count(again.ingested, 'hub.alert'), 0);
  assert.equal(again.statuses['saas-b'].consecutive_failures, 6);
});

test('alerting: recovery sends one resolved event', async () => {
  const r = await simulate({ history: failedRuns('saas-b', 4), lastAlerts: [{ cluster: 'saas-b', state: 'firing', timestamp: tsAgo(45) }] });
  const alerts = r.ingested.filter((x) => x['event.type'] === 'hub.alert');
  assert.deepEqual(alerts.map((a) => [a.cluster, a.state]), [['saas-b', 'resolved']]);
  assert.equal(r.statuses['saas-b'].status, 'ok');
});

test('alerting: if the alert check itself fails, statuses are still written and the task fails visibly', async () => {
  const r = await simulate({ dqlFailsFor: 'hub.alert' });
  assert.ok(r.failedTasks.has('write_status'));
  assert.match(r.outputs.write_status.error, /alert check failed/);
  assert.equal(count(r.ingested, 'hub.cluster.status'), 3);
  assert.equal(count(r.ingested, 'hub.alert'), 0);
});

// ---------------------------------------------------------------- Davis problem through the generated write_status
test('Davis problem: raised when the alert fires and refreshed on every run while the outage lasts', async () => {
  const fires = await simulate({ down: ['saas-b'], history: failedRuns('saas-b', 2) });
  assert.equal(fires.davisEvents.length, 1);
  assert.equal(fires.davisEvents[0].eventType, 'CUSTOM_ALERT');
  assert.equal(fires.davisEvents[0].properties['hub.cluster'], 'saas-b');
  assert.equal(fires.outputs.write_status.davis_events_sent, 1);
  // next run: the alert is already firing (no new hub.alert) but the Davis problem is refreshed
  const ongoing = await simulate({ down: ['saas-b'], history: failedRuns('saas-b', 5), lastAlerts: [{ cluster: 'saas-b', state: 'firing', timestamp: tsAgo(60) }] });
  assert.equal(count(ongoing.ingested, 'hub.alert'), 0);
  assert.equal(ongoing.davisEvents.length, 1);
  assert.equal(ongoing.davisEvents[0].title, fires.davisEvents[0].title);
});

test('Davis problem: nothing sent for a blip, a healthy run or a recovery (the problem then closes on its own timeout)', async () => {
  assert.equal((await simulate({ down: ['saas-b'], history: failedRuns('saas-b', 1) })).davisEvents.length, 0);
  assert.equal((await simulate()).davisEvents.length, 0);
  const rec = await simulate({ history: failedRuns('saas-b', 4), lastAlerts: [{ cluster: 'saas-b', state: 'firing', timestamp: tsAgo(45) }] });
  assert.equal(rec.davisEvents.length, 0);
  assert.equal(count(rec.ingested, 'hub.alert'), 1); // resolved
});

test('Davis problem: if it cannot be raised the task fails visibly, after statuses and alerts are written', async () => {
  const r = await simulate({ down: ['saas-b'], history: failedRuns('saas-b', 2), davisFails: true });
  assert.ok(r.failedTasks.has('write_status'));
  assert.match(r.outputs.write_status.error, /Davis problem not raised: Cluster saas-b: data collection failing \(HTTP 403/);
  assert.equal(count(r.ingested, 'hub.cluster.status'), 3);
  assert.equal(count(r.ingested, 'hub.alert'), 1);
});
