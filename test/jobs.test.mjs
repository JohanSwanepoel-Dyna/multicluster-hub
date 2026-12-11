import test from 'node:test';
import assert from 'node:assert/strict';
import { problemsJob, syntheticJob, hostsJob, servicesJob, securityJob, kubernetesJob, resolveK8sClusters, davisRecordToRaw, syntheticState } from '../src/jobs.mjs';
import { runJob, ingestRecords, makeRunId } from '../src/runner.mjs';
import { JOB_NAMES } from '../src/status.mjs';
import { clusters as realClusters, settings } from './fixtures.mjs';

const managed = realClusters.find((c) => c.name === 'managed-a');
const saas = realClusters.find((c) => c.name === 'saas-b');
const hub = realClusters.find((c) => c.name === 'hub');
const now = Date.UTC(2026, 11, 4, 10, 0);

const ctxFor = (fetchFn, tokens = { TOKEN_MANAGED_A: 'dt0c01.SECRETSECRET.VALUE', TOKEN_SAAS_B: 'x' }, extra = {}) =>
  ({ fetchFn, tokens, now, runId: makeRunId(now), settings, retries: 0, timeoutMs: 200, backoffMs: 1, ...extra });
const json = (status, body) => async () => ({ ok: status < 400, status, json: async () => body });
const routed = (routes) => async (url) => {
  for (const [needle, res] of Object.entries(routes)) {
    if (url.includes(needle)) return typeof res === 'function' ? res(url) : { ok: (res.status ?? 200) < 400, status: res.status ?? 200, json: async () => res.body ?? res };
  }
  return { ok: true, status: 200, json: async () => ({}) };
};
const apiProblem = (id, over = {}) => ({
  problemId: id, displayId: 'P-1', title: 'T', status: 'OPEN', severityLevel: 'ERROR', impactLevel: 'SERVICES',
  startTime: now - 60000, endTime: -1,
  rootCauseEntity: { entityId: { id: 'SERVICE-1' }, name: 'svc' }, affectedEntities: [], managementZones: [], entityTags: [], ...over,
});
const run1 = async (name, job, cluster, ctx) => {
  const { results, records } = await runJob({ name, job, clusters: [cluster], ctx });
  return { r: results[0], records };
};

// ------------------------------------------------------------------ problems
test('problems: pulls and normalises', async () => {
  const { r, records } = await run1('problems', problemsJob, managed, ctxFor(json(200, { problems: [apiProblem('A'), apiProblem('B')] })));
  assert.equal(r.state, 'ok');
  assert.equal(r.pulled, 2);
  assert.equal(records.length, 2);
  assert.ok(records[0].problem_link.startsWith(managed.ui_url));
});

test('problems: follows nextPageKey', async () => {
  const calls = [];
  const f = async (url) => {
    calls.push(url);
    return { ok: true, status: 200, json: async () => (calls.length === 1 ? { problems: [apiProblem('A')], nextPageKey: 'k/1' } : { problems: [apiProblem('B')] }) };
  };
  const { records } = await run1('problems', problemsJob, managed, ctxFor(f));
  assert.equal(records.length, 2);
  assert.match(calls[1], /nextPageKey=k%2F1$/);
});

test('failure classes: 401, 404, 5xx, network, hang; no data and no token in the result', async () => {
  const cases = [
    [json(401, {}), 'auth_failed', 401],
    [json(403, {}), 'auth_failed', 403],
    [json(404, {}), 'config_error', 404],
    [json(503, {}), 'unreachable', 503],
    [async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'ECONNREFUSED' } }); }, 'unreachable', null],
    [(url, { signal }) => new Promise((_, rej) => signal.addEventListener('abort', () => rej(Object.assign(new Error('aborted'), { name: 'AbortError' })))), 'timeout', null],
  ];
  for (const [f, status, code] of cases) {
    const { r, records } = await run1('problems', problemsJob, managed, ctxFor(f));
    assert.equal(r.state, 'failed');
    assert.equal(r.status, status);
    assert.equal(r.http_code, code);
    assert.equal(records.length, 0);
    assert.ok(!JSON.stringify(r).includes('SECRETSECRET'));
  }
});

test('missing token, placeholder token and bad url fail without calling the cluster', async () => {
  let called = 0;
  const f = async () => { called++; return { ok: true, status: 200, json: async () => ({}) }; };
  const none = (await run1('problems', problemsJob, managed, ctxFor(f, {}))).r;
  assert.equal(none.status, 'auth_failed');
  assert.match(none.error, /TOKEN_MANAGED_A/);
  const ph = (await run1('problems', problemsJob, managed, ctxFor(f, { TOKEN_MANAGED_A: '__TOKEN_MANAGED_A__' }))).r;
  assert.match(ph.error, /placeholder not replaced/);
  const bad = (await run1('problems', problemsJob, { ...managed, api_url: 'nope' }, ctxFor(f))).r;
  assert.equal(bad.status, 'config_error');
  assert.equal(called, 0);
});

test('retry recovers from one 503', async () => {
  let n = 0;
  const f = async () => (++n === 1 ? { ok: false, status: 503, json: async () => ({}) } : { ok: true, status: 200, json: async () => ({ problems: [apiProblem('A')] }) });
  const { r } = await run1('problems', problemsJob, managed, ctxFor(f, undefined, { retries: 1 }));
  assert.equal(r.state, 'ok');
});

test('disabled cluster: every job is skipped, nothing fetched', async () => {
  let called = false;
  for (const job of [problemsJob, syntheticJob, hostsJob, servicesJob, securityJob, kubernetesJob]) {
    const { r } = await run1('x', job, { ...managed, enabled: false }, ctxFor(async () => { called = true; }));
    assert.equal(r.state, 'skipped');
  }
  assert.equal(called, false);
});

test('one failing cluster never stops the others (acceptance 3)', async () => {
  const f = async (url) => {
    if (url.includes('saas-b')) throw new TypeError('fetch failed');
    return { ok: true, status: 200, json: async () => ({ problems: [apiProblem('A')] }) };
  };
  const { results, records } = await runJob({ name: 'problems', job: problemsJob, clusters: [managed, saas, { ...managed, name: 'off', enabled: false }], ctx: ctxFor(f) });
  const st = Object.fromEntries(results.map((r) => [r.cluster, r.state]));
  assert.deepEqual(st, { 'managed-a': 'ok', 'saas-b': 'failed', off: 'skipped' });
  assert.ok(records.every((p) => p.cluster === 'managed-a'));
});

// ------------------------------------------------------------------ local (self) cluster
const davis = (over = {}) => ({
  'event.id': 'abc-123', 'event.status': 'ACTIVE', 'event.name': 'Failure rate increase', 'event.category': 'ERROR',
  'event.start': '2026-12-01T10:00:00.000Z', 'event.end': null, display_id: 'P-2307288',
  affected_entity_ids: ['SERVICE-AAAA', 'HOST-BBBB'], root_cause_entity_id: 'SERVICE-AAAA', root_cause_entity_name: 'checkout',
  entity_tags: ['app:shop', 'owner:team-a', 'plain'], ...over,
});

test('davisRecordToRaw maps fields, status, category and tags', () => {
  const r = davisRecordToRaw(davis());
  assert.equal(r.problemId, 'abc-123');
  assert.equal(r.status, 'OPEN');
  assert.equal(r.severityLevel, 'ERROR');
  assert.equal(r.endTime, -1);
  assert.deepEqual(r.affectedEntities.map((e) => e.entityId.id), ['SERVICE-AAAA', 'HOST-BBBB']);
  assert.equal(r.rootCauseEntity.entityId.id, 'SERVICE-AAAA');
  assert.deepEqual(r.entityTags, [{ key: 'app', value: 'shop' }, { key: 'owner', value: 'team-a' }, { key: 'plain', value: null }]);
  const closed = davisRecordToRaw(davis({ 'event.status': 'CLOSED', 'event.end': '2026-12-02T10:00:00.000Z', 'event.category': 'SLOWDOWN' }));
  assert.equal(closed.status, 'CLOSED');
  assert.equal(closed.severityLevel, 'PERFORMANCE');
  const sm = davisRecordToRaw(davis({ 'smartscape.affected_entities': [{ id: 'HOST-NEW' }], 'root_cause.smartscape_entity': 'HOST-NEW', affected_entity_ids: undefined }));
  assert.deepEqual(sm.affectedEntities.map((e) => e.entityId.id), ['HOST-NEW']);
  assert.equal(davisRecordToRaw({ 'event.id': 'x', 'event.status': 'ACTIVE' }).rootCauseEntity, undefined);
});

test('local cluster: problems via DQL with no fetch and no token; other jobs skipped as not applicable', async () => {
  let fetched = false;
  const queries = [];
  const ctx = ctxFor(async () => { fetched = true; }, {}, { queryFn: async (q) => { queries.push(q); return [davis(), davis({ 'event.id': 'def-456' })]; } });
  const { r, records } = await run1('problems', problemsJob, hub, ctx);
  assert.equal(fetched, false);
  assert.match(queries[0], /fetch dt\.davis\.problems/);
  assert.equal(r.state, 'ok');
  assert.equal(records.length, 2);
  assert.equal(records[0].entity_category, 'Services');
  for (const job of [syntheticJob, kubernetesJob]) assert.equal((await run1('x', job, hub, ctx)).r.state, 'skipped');
});

test('local cluster: hosts, services and security are read with DQL, keyed by name, with no fetch', async () => {
  let fetched = false;
  const queryFn = async (q) => {
    if (q.includes('dt.host.cpu.usage')) return [{ 'host.name': 'vm-api', cpu: 4.2, mem: 33.8, disk: 22 }, { 'host.name': 'vm-hot', cpu: 95, mem: 40, disk: 10 }, { 'host.name': 'vm-none' }];
    if (q.includes('dt.service.request.count')) return [{ name: 'claims-api', reqs: 1000, fails: 100, p90: 465431 }, { name: 'idle', reqs: 0, fails: 0, p90: null }];
    if (q.includes('security.events')) return [
      { 'vulnerability.id': '1', 'event.description': 'A', 'vulnerability.risk.level': 'HIGH', 'vulnerability.risk.score': 8, 'vulnerability.references.cve': ['CVE-1'], 'affected_entities.vulnerable_components.names': ['a:b:1'] },
      { 'vulnerability.id': '2', 'event.description': 'B', 'vulnerability.risk.level': 'LOW', 'vulnerability.risk.score': 2 },
    ];
    return [];
  };
  const ctx = ctxFor(async () => { fetched = true; }, {}, { queryFn });
  const h = await run1('hosts', hostsJob, hub, ctx);
  const st = Object.fromEntries(h.records.map((r) => [r.name, r.state]));
  assert.deepEqual(st, { 'vm-api': 'healthy', 'vm-hot': 'degraded', 'vm-none': 'no_data' });
  assert.equal(h.records.find((r) => r.name === 'vm-api').cluster, hub.name);
  const s = await run1('services', servicesJob, hub, ctx);
  const claims = s.records.find((r) => r.name === 'claims-api');
  assert.equal(claims.failure_rate_pct, 10);
  assert.equal(claims.p90_ms, 465.4);
  assert.equal(claims.state, 'degraded');
  assert.equal(s.records.find((r) => r.name === 'idle').state, 'no_data');
  const sec = await run1('security', securityJob, hub, ctx);
  assert.equal(sec.r.state, 'ok');
  const sum = sec.records.find((r) => r['event.type'] === 'hub.security');
  assert.deepEqual([sum.open_total, sum.high, sum.low, sum.critical], [2, 1, 1, 0]);
  const v = sec.records.filter((r) => r['event.type'] === 'hub.vulnerability');
  assert.equal(v.length, 2);
  assert.equal(v[0].package_name, 'a:b:1');
  assert.equal(v[0].cve_ids, 'CVE-1');
  assert.equal(fetched, false);
});

test('local cluster: zero is ok, errors are classified, no runner is config_error', async () => {
  assert.equal((await run1('problems', problemsJob, hub, ctxFor(async () => {}, {}, { queryFn: async () => [] }))).r.state, 'ok');
  const denied = (await run1('problems', problemsJob, hub, ctxFor(async () => {}, {}, { queryFn: async () => { throw new Error('missing permission storage:events:read'); } }))).r;
  assert.equal(denied.status, 'auth_failed');
  assert.equal((await run1('problems', problemsJob, hub, ctxFor(async () => {}, {}))).r.status, 'config_error');
});

// ------------------------------------------------------------------ synthetic
const entitiesBody = { entities: [
  { entityId: 'HTTP_CHECK-1', displayName: 'checkout', tags: [{ key: 'owner', value: 'team-a' }] },
  { entityId: 'HTTP_CHECK-2', displayName: 'login' },
  { entityId: 'HTTP_CHECK-3', displayName: 'silent' },
] };
const metricsBody = { result: [{ data: [{ dimensions: ['HTTP_CHECK-1'], values: [100] }, { dimensions: ['HTTP_CHECK-2'], values: [0] }] }] };

test('syntheticState: thresholds and no data', () => {
  assert.equal(syntheticState(100), 'healthy');
  assert.equal(syntheticState(80), 'degraded');
  assert.equal(syntheticState(10), 'failed');
  assert.equal(syntheticState(null), 'no_data');
});

test('synthetic job: availability, state, no_data when the metric is missing', async () => {
  const f = routed({ 'type(%22HTTP_CHECK%22)': entitiesBody, 'SYNTHETIC_TEST': { entities: [] }, '/metrics/query': metricsBody });
  const { r, records } = await run1('synthetic', syntheticJob, managed, ctxFor(f));
  assert.equal(r.state, 'ok');
  const by = Object.fromEntries(records.map((s) => [s.monitor_name, s]));
  assert.equal(by.checkout.state, 'healthy');
  assert.equal(by.login.state, 'failed');
  assert.equal(by.silent.state, 'no_data');
  assert.equal(by.silent.availability_pct, null);
  assert.deepEqual(by.checkout.tags, ['owner:team-a']);
  assert.equal(by.checkout.monitor_link, `${managed.ui_url}/ui/http-monitor/HTTP_CHECK-1?gtf=-2h&gf=all`); // the monitor's own page
  assert.ok(!('has_open_problem' in by.checkout), 'open problems are joined at view time');
});

test('synthetic: no monitors is ok; entity API failing fails the job with no records', async () => {
  assert.equal((await run1('synthetic', syntheticJob, managed, ctxFor(routed({ '/entities': { entities: [] } })))).r.state, 'ok');
  const { r, records } = await run1('synthetic', syntheticJob, managed, ctxFor(routed({ '/entities': { status: 403, body: {} } })));
  assert.equal(r.state, 'failed');
  assert.equal(records.length, 0);
});

// ------------------------------------------------------------------ hosts and services
const hostEntities = { entities: [{ entityId: 'HOST-1', displayName: 'h1' }, { entityId: 'HOST-2', displayName: 'h2' }] };
const serviceEntities = { entities: [{ entityId: 'SERVICE-1', displayName: 's1' }] };
const metric = (id, v) => ({ result: [{ data: [{ dimensions: [id], values: [v] }] }] });

test('hosts job: inventory joined to metrics; missing metric is no_data', async () => {
  const f = routed({ 'type(%22HOST%22)': hostEntities, 'builtin%3Ahost.cpu.usage': metric('HOST-1', 12), 'builtin%3Ahost.availability': metric('HOST-1', 100) });
  const { r, records } = await run1('hosts', hostsJob, managed, ctxFor(f));
  assert.equal(r.state, 'ok');
  assert.equal(records.length, 2);
  const by = Object.fromEntries(records.map((h) => [h.name, h]));
  assert.equal(by.h1.state, 'healthy');
  assert.equal(by.h2.state, 'no_data');
});

test('services job: p90 in ms, failure state', async () => {
  const f = routed({ 'type(%22SERVICE%22)': serviceEntities, 'builtin%3Aservice.response.time': metric('SERVICE-1', 40924.6),
    'builtin%3Aservice.requestCount.total': metric('SERVICE-1', 50), 'builtin%3Aservice.errors.total.rate': metric('SERVICE-1', 100) });
  const { records } = await run1('services', servicesJob, managed, ctxFor(f));
  assert.equal(records[0].p90_ms, 40.9);
  assert.equal(records[0].state, 'failed');
});

test('metrics failing alone: records written as no_data (never healthy) and the job is failed, class kept', async () => {
  const f = routed({ 'type(%22HOST%22)': hostEntities, '/metrics/query': { status: 403, body: {} } });
  const { r, records } = await run1('hosts', hostsJob, managed, ctxFor(f));
  assert.equal(r.state, 'failed');
  assert.equal(r.status, 'auth_failed');
  assert.match(r.error, /^metrics:/);
  assert.equal(records.length, 2);
  assert.ok(records.every((h) => h.state === 'no_data'));
});

test('inventory failing: no records at all, job failed', async () => {
  const { r, records } = await run1('hosts', hostsJob, managed, ctxFor(routed({ 'type(%22HOST%22)': { status: 500, body: {} } })));
  assert.equal(r.state, 'failed');
  assert.match(r.error, /^inventory:/);
  assert.equal(records.length, 0);
});

test('entity requests use the right fields per type (regression: SERVICE with hostGroupName gave HTTP 400)', async () => {
  const urls = [];
  const f = async (url) => { urls.push(decodeURIComponent(url)); return { ok: true, status: 200, json: async () => ({}) }; };
  await run1('hosts', hostsJob, managed, ctxFor(f));
  await run1('services', servicesJob, managed, ctxFor(f));
  const host = urls.find((u) => u.includes('type("HOST")'));
  const svc = urls.find((u) => u.includes('type("SERVICE")'));
  assert.match(host, /properties\.hostGroupName/);
  assert.ok(!/hostGroupName/.test(svc), svc);
});

// ------------------------------------------------------------------ ingest
test('ingestRecords batches and throws when the hub rejects', async () => {
  const sizes = [];
  const ok = async (url, o) => { sizes.push(JSON.parse(o.body).length); return { ok: true, status: 202, text: async () => '' }; };
  assert.equal(await ingestRecords(ok, Array.from({ length: 1201 }, (_, i) => ({ i })), 500), 1201);
  assert.deepEqual(sizes, [500, 500, 201]);
  await assert.rejects(ingestRecords(async () => ({ ok: false, status: 403, text: async () => 'no scope' }), [{ a: 1 }]), /ingest failed: HTTP 403/);
});

test('JOB_NAMES covers exactly the six collectors', () => {
  assert.deepEqual(JOB_NAMES, ['problems', 'synthetic', 'hosts', 'services', 'security', 'kubernetes']);
});

// ------------------------------------------------------------------ security findings
const sp = (id, level, score, over = {}) => ({ securityProblemId: id, displayId: `S-${id}`, status: 'OPEN', muted: false, title: `vuln ${id}`,
  technology: 'JAVA', packageName: 'pkg', cveIds: ['CVE-1'], riskAssessment: { riskLevel: level, riskScore: score }, ...over });

test('security job: summary counts per risk level, muted kept out of the levels, worst vulnerabilities listed', async () => {
  const list = [sp('1', 'CRITICAL', 9.9), sp('2', 'HIGH', 8.1), sp('3', 'HIGH', 7.5), sp('4', 'MEDIUM', 5), sp('5', 'LOW', 2),
    sp('6', 'NONE', 0), sp('7', 'CRITICAL', 9.1, { muted: true }), sp('8', undefined, null, { riskAssessment: undefined })];
  const { r, records } = await run1('security', securityJob, managed, ctxFor(routed({ '/securityProblems': { securityProblems: list } })));
  assert.equal(r.state, 'ok');
  const sum = records.find((x) => x['event.type'] === 'hub.security');
  assert.deepEqual([sum.critical, sum.high, sum.medium, sum.low, sum.none], [1, 2, 1, 1, 2]);
  assert.equal(sum.open_total, 7);
  assert.equal(sum.muted, 1);
  assert.equal(sum.capped, false);
  const top = records.filter((x) => x['event.type'] === 'hub.vulnerability');
  assert.equal(top[0].security_problem_id, '1');           // highest score first
  assert.ok(top.every((t) => t.security_problem_id !== '7'), 'muted findings are not listed');
  assert.equal(top[0].cve_ids, 'CVE-1');
  assert.equal(top[0].link, `${managed.ui_url}/ui/security/vulnerabilities?gtf=-2h&gf=all`); // the vulnerabilities list
});

test('security job: zero findings is a real zero; counts are capped lists flagged, never silently cut', async () => {
  const none = await run1('security', securityJob, managed, ctxFor(routed({ '/securityProblems': { securityProblems: [] } })));
  assert.equal(none.r.state, 'ok');
  assert.equal(none.records[0].open_total, 0);
  const many = Array.from({ length: 350 }, (_, i) => sp(String(i), 'HIGH', i));
  const { records } = await run1('security', securityJob, managed, ctxFor(routed({ '/securityProblems': { securityProblems: many } })));
  assert.equal(records.filter((x) => x['event.type'] === 'hub.vulnerability').length, 300);
  assert.equal(records[0].high, 350);
});

test('security job: pages are followed; running out of pages flags the counts as a lower bound', async () => {
  let calls = 0;
  const endless = async () => { calls++; return { ok: true, status: 200, json: async () => ({ securityProblems: [sp(String(calls), 'LOW', 1)], nextPageKey: 'k' + calls }) }; };
  const { records } = await run1('security', securityJob, managed, ctxFor(endless));
  assert.equal(records[0].capped, true);
  assert.equal(records[0].low, 5);
});

test('security job: a token without the scope fails the job with auth_failed and writes no zero counts', async () => {
  const { r, records } = await run1('security', securityJob, saas, ctxFor(json(403, { error: { message: 'Token is missing required scope: securityProblems.read' } })));
  assert.equal(r.state, 'failed');
  assert.equal(r.status, 'auth_failed');
  assert.equal(records.length, 0);
});

// ------------------------------------------------------------------ Kubernetes: problem -> cluster mapping
const rel = (...ids) => ids.map((id) => ({ id, type: id.replace(/-[0-9A-F]+$/i, '') }));
const entityBody = (list) => ({ entities: list });

test('resolveK8sClusters: one request per entity type (mixed types give HTTP 400), chunked, cluster ids resolved', async () => {
  const urls = [];
  const f = async (url) => {
    const u = decodeURIComponent(url);
    urls.push(u);
    if (u.includes('type("CLOUD_APPLICATION")')) return { ok: true, status: 200, json: async () => entityBody([{ entityId: 'CLOUD_APPLICATION-AA', toRelationships: { isClusterOfCa: rel('KUBERNETES_CLUSTER-C1') } }]) };
    if (u.includes('type("KUBERNETES_NODE")')) return { ok: true, status: 200, json: async () => entityBody([{ entityId: 'KUBERNETES_NODE-BB', toRelationships: { isClusterOfNode: rel('KUBERNETES_CLUSTER-C2') } }]) };
    return { ok: true, status: 200, json: async () => ({}) };
  };
  const ids = ['CLOUD_APPLICATION-AA', 'KUBERNETES_NODE-BB', 'KUBERNETES_CLUSTER-C3', 'HOST-1', 'SERVICE-2'];
  const map = await resolveK8sClusters('https://x/api/v2', 't', ctxFor(f), ids);
  assert.deepEqual(map.get('CLOUD_APPLICATION-AA'), ['KUBERNETES_CLUSTER-C1']);
  assert.deepEqual(map.get('KUBERNETES_NODE-BB'), ['KUBERNETES_CLUSTER-C2']);
  assert.deepEqual(map.get('KUBERNETES_CLUSTER-C3'), ['KUBERNETES_CLUSTER-C3']); // a problem on the cluster itself needs no call
  assert.ok(!map.has('HOST-1') && !map.has('SERVICE-2'));                      // not Kubernetes: not looked up
  assert.equal(urls.length, 2);                                                 // one per type
  for (const u of urls) assert.ok(!/entityId\([^)]*\),.*entityId/.test(u) && (u.match(/type\(/g) ?? []).length === 1, u);
  const many = Array.from({ length: 45 }, (_, i) => `CLOUD_APPLICATION-${String(i).padStart(4, '0')}`);
  urls.length = 0;
  await resolveK8sClusters('https://x/api/v2', 't', ctxFor(f), many);
  assert.equal(urls.length, 3);                                                 // 45 ids in chunks of 20
});

test('problems job: each problem gets the Kubernetes clusters its affected entities belong to', async () => {
  const p1 = apiProblem('P1', { affectedEntities: [{ entityId: { id: 'CLOUD_APPLICATION-AA' } }], rootCauseEntity: undefined });
  const p2 = apiProblem('P2', { affectedEntities: [{ entityId: { id: 'HOST-9' } }], rootCauseEntity: undefined });
  const p3 = apiProblem('P3', { affectedEntities: [{ entityId: { id: 'KUBERNETES_CLUSTER-C9' } }], rootCauseEntity: undefined });
  const f = routed({ '/problems': { problems: [p1, p2, p3] }, 'type(%22CLOUD_APPLICATION%22)': entityBody([{ entityId: 'CLOUD_APPLICATION-AA', toRelationships: { isClusterOfCa: rel('KUBERNETES_CLUSTER-C1') } }]) });
  const { r, records } = await run1('problems', problemsJob, managed, ctxFor(f));
  assert.equal(r.state, 'ok');
  const by = Object.fromEntries(records.map((x) => [x.problem_id, x.k8s_cluster_ids]));
  assert.deepEqual(by.P1, ['KUBERNETES_CLUSTER-C1']);
  assert.deepEqual(by.P2, []);                         // known to be no Kubernetes cluster
  assert.deepEqual(by.P3, ['KUBERNETES_CLUSTER-C9']);
});

test('problems job: if the mapping lookup fails the problems are still written with null (unknown), and the job is failed', async () => {
  const p1 = apiProblem('P1', { affectedEntities: [{ entityId: { id: 'CLOUD_APPLICATION-AA' } }], rootCauseEntity: undefined });
  const f = routed({ '/problems': { problems: [p1] }, '/entities': { status: 500, body: {} } });
  const { r, records } = await run1('problems', problemsJob, managed, ctxFor(f));
  assert.equal(r.state, 'failed');
  assert.match(r.error, /^kubernetes mapping:/);
  assert.equal(records.length, 1);
  assert.equal(records[0].k8s_cluster_ids, null);        // unknown is not the same as none
});

test('problems job: the local cluster has no mapping and writes an empty list', async () => {
  const ctx = ctxFor(async () => {}, {}, { queryFn: async () => [davis()] });
  const { records } = await run1('problems', problemsJob, hub, ctx);
  assert.deepEqual(records[0].k8s_cluster_ids, []);
});

// ------------------------------------------------------------------ Kubernetes clusters and nodes
const MIN = 60000;
const k8sEntity = (id, name, over = {}) => ({ entityId: id, displayName: name, lastSeenTms: now - MIN,
  properties: { kubernetesDistribution: 'KUBERNETES', kubernetesMonitoringModes: ['Cloud native full stack'] },
  fromRelationships: { isClusterOfNode: rel('KUBERNETES_NODE-1', 'KUBERNETES_NODE-2'), isClusterOfNamespace: rel('CLOUD_APPLICATION_NAMESPACE-1'), isClusterOfCa: rel('CLOUD_APPLICATION-1', 'CLOUD_APPLICATION-2', 'CLOUD_APPLICATION-3') },
  ...over });
const nodeEntity = (id, name, clusterId, hostId, over = {}) => ({ entityId: id, displayName: name, lastSeenTms: now - MIN,
  toRelationships: { isClusterOfNode: rel(clusterId) }, fromRelationships: hostId ? { isNodeOfHost: rel(hostId) } : {}, ...over });
// routes by what is being asked for; a 30-day cluster request carries from=now-30d
const k8sApi = ({ clusters30 = [], clustersNow = clusters30, nodes = [] } = {}) => async (url) => {
  const u = decodeURIComponent(url);
  const body = u.includes('type("KUBERNETES_NODE")') ? nodes : u.includes('from=now-30d') ? clusters30 : clustersNow;
  return { ok: true, status: 200, json: async () => entityBody(body) };
};
const k8sCtx = (f, extra = {}) => ctxFor(f, undefined, { settings: { schedule_interval_min: 15, stale_multiplier: 2 }, ...extra });

test('kubernetes job: a record per cluster with counts, distribution, mode, last seen and reporting', async () => {
  const urls = [];
  const inner = k8sApi({ clusters30: [k8sEntity('KUBERNETES_CLUSTER-C1', 'aks-1')] });
  const { r, records } = await run1('kubernetes', kubernetesJob, managed, k8sCtx(async (u) => { urls.push(decodeURIComponent(u)); return inner(u); }));
  assert.equal(r.state, 'ok');
  assert.equal(r.pulled, 1);
  assert.ok(urls.some((u) => /from=now-30d/.test(u)));
  assert.ok(urls.every((u) => /\+lastSeenTms/.test(u)));
  const k = records.find((x) => x['event.type'] === 'hub.k8s');
  assert.equal(k.k8s_cluster_id, 'KUBERNETES_CLUSTER-C1');
  assert.deepEqual([k.nodes, k.namespaces, k.workloads, k.services], [2, 1, 3, 0]);
  assert.equal(k.monitoring_mode, 'Cloud native full stack');
  assert.equal(k.reporting, true);
  assert.equal(k.last_seen, new Date(now - MIN).toISOString());
  for (const field of ['state', 'open_problems', 'issues_recent']) assert.ok(!(field in k), `${field}: health and issues are joined at view time`);
});

test('kubernetes job: reporting means seen within the stale window (30 min), not within the entity API\'s 3 days', async () => {
  const fresh = k8sEntity('KUBERNETES_CLUSTER-A', 'fresh', { lastSeenTms: now - 5 * MIN });
  const slow = k8sEntity('KUBERNETES_CLUSTER-B', 'slow', { lastSeenTms: now - 45 * MIN });
  const days = k8sEntity('KUBERNETES_CLUSTER-C', 'gone', { lastSeenTms: now - 8 * 24 * 60 * MIN });
  const never = k8sEntity('KUBERNETES_CLUSTER-D', 'never', { lastSeenTms: undefined });
  const { records } = await run1('kubernetes', kubernetesJob, saas, k8sCtx(k8sApi({ clusters30: [fresh, slow, days, never], clustersNow: [fresh, slow] })));
  assert.deepEqual(records.map((x) => [x.name, x.reporting]), [['fresh', true], ['slow', false], ['gone', false], ['never', false]]);
  assert.equal(records[3].last_seen, null);
  assert.equal(records.length, 4); // never dropped
});

test('kubernetes job: counts come from the current window; a cluster only in the 30-day list keeps its last known counts', async () => {
  const wide = k8sEntity('KUBERNETES_CLUSTER-A', 'a', { fromRelationships: { isClusterOfCa: rel(...Array.from({ length: 45 }, (_, i) => `CLOUD_APPLICATION-${i}`)) } });
  const now3d = k8sEntity('KUBERNETES_CLUSTER-A', 'a', { fromRelationships: { isClusterOfCa: rel(...Array.from({ length: 33 }, (_, i) => `CLOUD_APPLICATION-${i}`)) } });
  const old = k8sEntity('KUBERNETES_CLUSTER-Z', 'z', { lastSeenTms: now - 9 * 24 * 60 * MIN, fromRelationships: { isClusterOfCa: rel('CLOUD_APPLICATION-1', 'CLOUD_APPLICATION-2') } });
  const { records } = await run1('kubernetes', kubernetesJob, saas, k8sCtx(k8sApi({ clusters30: [wide, old], clustersNow: [now3d] })));
  const by = Object.fromEntries(records.map((x) => [x.name, x.workloads]));
  assert.equal(by.a, 33);
  assert.equal(by.z, 2);
});

test('kubernetes job: a record per node, placed in its cluster, with its host, last seen and reporting', async () => {
  const c = k8sEntity('KUBERNETES_CLUSTER-C1', 'aks-1');
  const nodes = [
    nodeEntity('KUBERNETES_NODE-1', 'node-1', 'KUBERNETES_CLUSTER-C1', 'HOST-AA'),
    nodeEntity('KUBERNETES_NODE-2', 'node-2', 'KUBERNETES_CLUSTER-C1', 'HOST-BB', { lastSeenTms: now - 2 * 60 * MIN }),
    nodeEntity('KUBERNETES_NODE-3', 'orphan', 'KUBERNETES_CLUSTER-C1', null, { toRelationships: {} }), // no cluster: not counted for one
  ];
  const { records } = await run1('kubernetes', kubernetesJob, managed, k8sCtx(k8sApi({ clusters30: [c], nodes })));
  const n = records.filter((x) => x['event.type'] === 'hub.k8s_node');
  assert.deepEqual(n.map((x) => [x.node_name, x.k8s_cluster_id, x.host_id, x.reporting]), [
    ['node-1', 'KUBERNETES_CLUSTER-C1', 'HOST-AA', true],
    ['node-2', 'KUBERNETES_CLUSTER-C1', 'HOST-BB', false],
  ]);
});

test('kubernetes job: zero clusters is ok; a token without entities.read fails the job with no records', async () => {
  assert.equal((await run1('kubernetes', kubernetesJob, managed, k8sCtx(k8sApi()))).r.state, 'ok');
  const { r, records } = await run1('kubernetes', kubernetesJob, managed, ctxFor(json(403, {})));
  assert.equal(r.status, 'auth_failed');
  assert.equal(records.length, 0);
});

test('link templates: the working URL shapes for hosts, services, monitors and vulnerabilities, per environment type', async () => {
  const { linkFor, gen3MonitorId } = await import('../src/links.mjs');
  const { linksFor } = await import('../config/links.mjs');
  const mgd = { ui_url: 'https://m.example/e/abc/', link_templates: linksFor('managed') };
  const saas = { ui_url: 'https://t.example', link_templates: linksFor('saas') };
  assert.equal(linkFor(mgd, 'service', { entity_id: 'SERVICE-1' }).url, 'https://m.example/e/abc/ui/entity/SERVICE-1?gtf=-2h&gf=all');
  assert.equal(linkFor(mgd, 'synthetic', { entity_id: 'HTTP_CHECK-1' }).url, 'https://m.example/e/abc/ui/http-monitor/HTTP_CHECK-1?gtf=-2h&gf=all');
  assert.equal(linkFor(mgd, 'security', {}).url, 'https://m.example/e/abc/ui/security/vulnerabilities?gtf=-2h&gf=all');
  assert.equal(linkFor(saas, 'host', { entity_id: 'HOST-1' }).url,
    'https://t.example/ui/apps/dynatrace.infraops/explorer/Compute/Hosts?perspective=Health&sort=healthIndicators%3Adescending&fullPageId=HOST-1');
  assert.equal(gen3MonitorId('HTTP_CHECK-AB12'), 'HTTP_MONITOR-AB12');
  assert.equal(gen3MonitorId('SYNTHETIC_TEST-AB12'), 'SYNTHETIC_TEST-AB12'); // only HTTP monitors are mapped
  assert.equal(linkFor(saas, 'synthetic', { entity_id: 'HTTP_CHECK-1', gen3_id: gen3MonitorId('HTTP_CHECK-1') }).url,
    'https://t.example/ui/apps/dynatrace.synthetic/monitors?tf=now-2h%3Bnow&perspective=default&sort=healthIndicators%3Adescending&detailsId=HTTP_MONITOR-1&sidebarOpen=false');
  assert.equal(linkFor(saas, 'security', {}).url,
    'https://t.example/ui/apps/dynatrace.security.vulnerabilities/vulnerabilities?filter=&pageSize=20&pageIndex=0&sort=dynatraceSecurityScore%3Adesc&from=now-30m&to=now');
  assert.equal(linkFor(saas, 'synthetic', {}).fallback, true); // no id: the environment home, never a broken URL
});
