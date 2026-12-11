import test from 'node:test';
import assert from 'node:assert/strict';
import { deriveStatuses } from '../src/derive.mjs';
import { clusters } from './fixtures.mjs';
import { JOB_NAMES } from '../src/status.mjs';

const managed = clusters.find((c) => c.name === 'managed-a');
const hub = clusters.find((c) => c.name === 'hub');
const run = { now: Date.UTC(2026, 11, 4, 10, 0), id: 'run-202612041000' };

const res = (cluster, job, state, extra = {}) => ({ cluster: cluster.name, job, state, status: null, http_code: null, error: null, pulled: 0, duration_ms: 100, ...extra });
const allOk = (c) => ({
  problems: [res(c, 'problems', 'ok', { pulled: 7 })], synthetic: [res(c, 'synthetic', 'ok', { pulled: 1 })],
  hosts: [res(c, 'hosts', 'ok', { pulled: 31 })], services: [res(c, 'services', 'ok', { pulled: 66 })],
  security: [res(c, 'security', 'ok', { pulled: 354 })], kubernetes: [res(c, 'kubernetes', 'ok', { pulled: 2 })],
});
const one = (cluster, jobResults) => deriveStatuses([cluster], run, jobResults)[0];

test('all jobs ok -> ok, with pulled counts and per-job states', () => {
  const s = one(managed, allOk(managed));
  assert.equal(s.status, 'ok');
  assert.equal(s.http_code, 200);
  assert.equal(s.records_pulled_hosts, 31);
  assert.equal(s.job_status_services, 'ok');
  assert.equal(s.job_status_security, 'ok');
  assert.equal(s.records_pulled_security, 354);
  assert.equal(s.job_status_kubernetes, 'ok');
  assert.equal(s.records_pulled_kubernetes, 2);
  assert.equal(s.error_message, null);
  assert.equal(s.run_id, run.id);
  assert.equal(s.timestamp, new Date(run.now).toISOString());
});

test('every job failed -> the cluster failure class from the first failed job (problems first), http code kept', () => {
  const jr = {
    problems: [res(managed, 'problems', 'failed', { status: 'auth_failed', http_code: 401, error: 'HTTP 401 from cluster' })],
    synthetic: [res(managed, 'synthetic', 'failed', { status: 'unreachable', error: 'x' })],
    hosts: [res(managed, 'hosts', 'failed', { status: 'unreachable', error: 'y' })],
    services: [res(managed, 'services', 'failed', { status: 'unreachable', error: 'z' })],
    security: [res(managed, 'security', 'failed', { status: 'unreachable', error: 'w' })],
    kubernetes: [res(managed, 'kubernetes', 'failed', { status: 'unreachable', error: 'v' })],
  };
  const s = one(managed, jr);
  assert.equal(s.status, 'auth_failed');
  assert.equal(s.http_code, 401);
  assert.equal(s.job_status_problems, 'failed');
});

test('some jobs failed -> partial, first failing job named, others counted', () => {
  const jr = allOk(managed);
  jr.hosts = [res(managed, 'hosts', 'failed', { status: 'timeout', error: 'metrics: request timed out after 20000ms' })];
  jr.synthetic = [res(managed, 'synthetic', 'failed', { status: 'auth_failed', http_code: 403, error: 'HTTP 403' })];
  const s = one(managed, jr);
  assert.equal(s.status, 'partial');
  assert.match(s.error_message, /^hosts job: metrics: request timed out/);
  assert.match(s.error_message, /\+1 more failed: synthetic/);
  assert.equal(s.job_status_problems, 'ok');
  assert.equal(s.job_status_hosts, 'failed');
});

test('security failing alone (for example a token without the scope) is partial and names the job', () => {
  const jr = allOk(managed);
  jr.security = [res(managed, 'security', 'failed', { status: 'auth_failed', http_code: 403, error: 'HTTP 403 from cluster (check token and scopes)' })];
  const s = one(managed, jr);
  assert.equal(s.status, 'partial');
  assert.match(s.error_message, /^security job: HTTP 403/);
  assert.equal(s.job_status_security, 'failed');
});

test('a collector task with no result is a failed job, never a pass', () => {
  const jr = { ...allOk(managed), services: null };
  const s = one(managed, jr);
  assert.equal(s.status, 'partial');
  assert.match(s.error_message, /services job: collect_services task produced no result/);
  const dead = one(managed, { problems: null, synthetic: null, hosts: null, services: null, security: null, kubernetes: null });
  assert.equal(dead.status, 'config_error'); // every job failed
});

test('a collector that returned results but none for this cluster is a failed job', () => {
  const jr = { ...allOk(managed), hosts: [res({ name: 'someone-else' }, 'hosts', 'ok')] };
  assert.match(one(managed, jr).error_message, /collect_hosts has no result for this cluster/);
});

test('disabled cluster -> disabled', () => {
  const s = one({ ...managed, enabled: false }, { problems: null, synthetic: null, hosts: null, services: null, security: null, kubernetes: null });
  assert.equal(s.status, 'disabled');
  assert.equal(s.job_status_hosts, 'skipped');
});

test('local cluster: problems, hosts, services and security count; a dead synthetic or kubernetes task does not touch it', () => {
  const jr = { problems: [res(hub, 'problems', 'ok')], hosts: [res(hub, 'hosts', 'ok')], services: [res(hub, 'services', 'ok')], security: [res(hub, 'security', 'ok')], synthetic: null, kubernetes: null };
  const s = one(hub, jr);
  assert.equal(s.status, 'ok');
  assert.equal(s.http_code, null);
  assert.equal(s.job_status_hosts, 'ok');
  assert.equal(s.job_status_synthetic, 'skipped');
  assert.equal(one(hub, { ...jr, hosts: null }).status, 'partial'); // a dead hosts task is a failed job for it too
  const bad = (job) => [res(hub, job, 'failed', { status: 'auth_failed', error: 'missing permission' })];
  assert.equal(one(hub, { ...jr, problems: bad('problems') }).status, 'partial');
  const down = one(hub, { ...jr, problems: bad('problems'), hosts: bad('hosts'), services: bad('services'), security: bad('security') });
  assert.equal(down.status, 'auth_failed'); // every job that applies failed
});

test('status error messages are redacted', () => {
  const jr = allOk(managed);
  jr.problems = [res(managed, 'problems', 'failed', { status: 'unreachable', error: 'bad Api-Token dt0c01.ABCDEFGHIJKLMNOP.QRSTUV' })];
  jr.synthetic = [res(managed, 'synthetic', 'failed', { status: 'unreachable', error: 'x' })];
  jr.hosts = [res(managed, 'hosts', 'failed', { status: 'unreachable', error: 'x' })];
  jr.services = [res(managed, 'services', 'failed', { status: 'unreachable', error: 'x' })];
  jr.security = [res(managed, 'security', 'failed', { status: 'unreachable', error: 'x' })];
  jr.kubernetes = [res(managed, 'kubernetes', 'failed', { status: 'unreachable', error: 'x' })];
  assert.ok(!one(managed, jr).error_message.includes('ABCDEFGH'));
});

test('one status record per cluster, in array order', () => {
  const out = deriveStatuses(clusters, run, { problems: [], synthetic: [], hosts: [], services: [], security: [], kubernetes: [] });
  assert.deepEqual(out.map((s) => s.cluster), clusters.map((c) => c.name));
});

// ---- extensibility: a data type added later must be honoured without touching derive
test('a newly added job is never silently ignored: its failure makes the environment partial and names it', () => {
  JOB_NAMES.push('databases');
  try {
    const jr = { ...allOk(managed), databases: [res(managed, 'databases', 'failed', { status: 'auth_failed', http_code: 403, error: 'HTTP 403 from cluster' })] };
    const s = one(managed, jr);
    assert.equal(s.status, 'partial');
    assert.match(s.error_message, /^databases job: HTTP 403/);
    assert.equal(s.job_status_databases, 'failed');
    assert.equal(s.job_status_problems, 'ok');
    // and it passes cleanly when it works
    assert.equal(one(managed, { ...allOk(managed), databases: [res(managed, 'databases', 'ok', { pulled: 4 })] }).status, 'ok');
    // a dead collector task for the new job is a failed job too, never a pass
    assert.match(one(managed, { ...allOk(managed), databases: null }).error_message, /databases job: collect_databases task produced no result/);
    // it does not apply to the hub's own environment
    const hubStatus = one(hub, { problems: [res(hub, 'problems', 'ok')], hosts: [res(hub, 'hosts', 'ok')], services: [res(hub, 'services', 'ok')], security: [res(hub, 'security', 'ok')], databases: null, synthetic: null, kubernetes: null });
    assert.equal(hubStatus.status, 'ok');
    assert.equal(hubStatus.job_status_databases, 'skipped');
  } finally {
    JOB_NAMES.pop();
  }
});
