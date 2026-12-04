import test from 'node:test';
import assert from 'node:assert/strict';
import { decideAlerts, streakFor, isFailure } from '../src/alerts.mjs';
import { statusRecord } from '../src/status.mjs';
import { clusters, settings } from './fixtures.mjs';

const managed = clusters.find((c) => c.name === 'managed-a');
const saas = clusters.find((c) => c.name === 'saas-b');
const run = { now: Date.UTC(2026, 11, 4, 10, 0), id: 'run-202612041000' };
const ts = (min) => new Date(run.now - min * 60000).toISOString();

const status = (cluster, st, extra = {}) =>
  statusRecord({ runId: run.id, runTs: new Date(run.now).toISOString(), cluster, status: st, prev: null, ...extra });
// history entries, newest first: h(['unreachable','unreachable','ok']) for one cluster
const hist = (cluster, statuses) => statuses.map((s, i) => ({ cluster: cluster.name, status: s, timestamp: ts((i + 1) * 15) }));

test('failure means the cluster is down, unauthorised, timing out or misconfigured; ok, partial and disabled are not', () => {
  for (const s of ['unreachable', 'auth_failed', 'timeout', 'config_error']) assert.equal(isFailure(s), true, s);
  for (const s of ['ok', 'partial', 'disabled']) assert.equal(isFailure(s), false, s);
});

test('streakFor counts the failures that end at the newest record, and finds the last ok', () => {
  const h = hist(managed, ['timeout', 'unreachable', 'ok', 'timeout', 'ok']);
  const s = streakFor(h, 'managed-a');
  assert.equal(s.count, 2);
  assert.equal(s.since, ts(30));
  assert.equal(s.lastOk, ts(45));
  assert.equal(streakFor([], 'managed-a').count, 0);
  assert.equal(streakFor(hist(saas, ['unreachable']), 'managed-a').count, 0); // other clusters ignored
});

test('one failed run is a blip: no alert, but the streak is counted', () => {
  const { statuses, alerts } = decideAlerts({ statuses: [status(managed, 'unreachable')], history: hist(managed, ['ok', 'ok']), lastAlerts: [], settings, clusters });
  assert.equal(alerts.length, 0);
  assert.equal(statuses[0].consecutive_failures, 1);
});

test('the Nth failure in a row fires exactly one alert (default N = 3)', () => {
  const { statuses, alerts } = decideAlerts({ statuses: [status(managed, 'unreachable', { errorMessage: 'ECONNREFUSED' })], history: hist(managed, ['unreachable', 'unreachable', 'ok']), lastAlerts: [], settings, clusters });
  assert.equal(statuses[0].consecutive_failures, 3);
  assert.equal(alerts.length, 1);
  const a = alerts[0];
  assert.equal(a.state, 'firing');
  assert.equal(a.cluster, 'managed-a');
  assert.equal(a['event.type'], 'hub.alert');
  assert.equal(a.consecutive_failures, 3);
  assert.equal(a.threshold, 3);
  assert.equal(a.first_failure_ts, ts(30)); // the oldest failure of the streak (two earlier runs: 15 and 30 min back)
  assert.equal(a.last_success_ts, ts(45));
  assert.match(a.message, /failed 3 runs in a row with unreachable: ECONNREFUSED/);
  assert.equal(a.cluster_home_link, managed.ui_url);
});

test('no repeat while the outage continues (an alert is already firing)', () => {
  const { alerts, statuses } = decideAlerts({
    statuses: [status(managed, 'unreachable')], history: hist(managed, ['unreachable', 'unreachable', 'unreachable', 'unreachable']),
    lastAlerts: [{ cluster: 'managed-a', state: 'firing', timestamp: ts(30) }], settings, clusters });
  assert.equal(alerts.length, 0);
  assert.equal(statuses[0].consecutive_failures, 5);
});

test('recovery sends one resolved event and resets the count; after that nothing', () => {
  const lastAlerts = [{ cluster: 'managed-a', state: 'firing', timestamp: ts(30) }];
  const rec = decideAlerts({ statuses: [status(managed, 'ok')], history: hist(managed, ['unreachable', 'unreachable', 'unreachable', 'ok']), lastAlerts, settings, clusters });
  assert.equal(rec.alerts.length, 1);
  assert.equal(rec.alerts[0].state, 'resolved');
  assert.equal(rec.statuses[0].consecutive_failures, 0);
  assert.equal(rec.alerts[0].consecutive_failures, 3); // how long it had been failing
  const after = decideAlerts({ statuses: [status(managed, 'ok')], history: hist(managed, ['ok', 'unreachable']), lastAlerts: [{ cluster: 'managed-a', state: 'resolved', timestamp: ts(15) }], settings, clusters });
  assert.equal(after.alerts.length, 0);
});

test('partial breaks the streak (the cluster answered) and also resolves a firing alert', () => {
  const streak = decideAlerts({ statuses: [status(managed, 'unreachable')], history: hist(managed, ['partial', 'unreachable', 'unreachable']), lastAlerts: [], settings, clusters });
  assert.equal(streak.statuses[0].consecutive_failures, 1);
  assert.equal(streak.alerts.length, 0);
  const rec = decideAlerts({ statuses: [status(managed, 'partial')], history: hist(managed, ['unreachable', 'unreachable', 'unreachable']), lastAlerts: [{ cluster: 'managed-a', state: 'firing' }], settings, clusters });
  assert.equal(rec.alerts[0].state, 'resolved');
});

test('a disabled cluster never alerts and resolves a firing alert', () => {
  const off = { ...managed, enabled: false };
  const r = decideAlerts({ statuses: [status(off, 'disabled')], history: hist(off, ['unreachable', 'unreachable', 'unreachable']), lastAlerts: [{ cluster: 'managed-a', state: 'firing' }], settings, clusters });
  assert.equal(r.statuses[0].consecutive_failures, 0);
  assert.equal(r.alerts[0].state, 'resolved');
});

test('threshold: settings default, per-cluster override', () => {
  const failing = [status(managed, 'timeout')];
  const two = hist(managed, ['timeout', 'ok']); // this run is the 2nd failure
  assert.equal(decideAlerts({ statuses: failing, history: two, lastAlerts: [], settings, clusters }).alerts.length, 0);
  assert.equal(decideAlerts({ statuses: failing, history: two, lastAlerts: [], settings: { ...settings, consecutive_failure_alert: 2 }, clusters }).alerts.length, 1);
  const strict = clusters.map((c) => (c.name === 'managed-a' ? { ...c, overrides: { ...c.overrides, alert_after: 1 } } : c));
  assert.equal(decideAlerts({ statuses: [status(managed, 'timeout')], history: [], lastAlerts: [], settings, clusters: strict }).alerts.length, 1);
});

test('clusters are independent: one outage does not alert or affect the others', () => {
  const h = [...hist(managed, ['unreachable', 'unreachable', 'ok']), ...hist(saas, ['ok', 'ok', 'ok'])];
  const { alerts, statuses } = decideAlerts({ statuses: [status(managed, 'unreachable'), status(saas, 'ok')], history: h, lastAlerts: [], settings, clusters });
  assert.deepEqual(alerts.map((a) => a.cluster), ['managed-a']);
  assert.equal(statuses[1].consecutive_failures, 0);
});

test('last_success_ts: this run when ok, otherwise the last ok from history, otherwise null; error text stays redacted', () => {
  const ok = decideAlerts({ statuses: [status(managed, 'ok')], history: [], lastAlerts: [], settings, clusters }).statuses[0];
  assert.equal(ok.last_success_ts, new Date(run.now).toISOString());
  const bad = decideAlerts({ statuses: [status(managed, 'timeout')], history: hist(managed, ['ok']), lastAlerts: [], settings, clusters }).statuses[0];
  assert.equal(bad.last_success_ts, ts(15));
  assert.equal(decideAlerts({ statuses: [status(managed, 'timeout')], history: [], lastAlerts: [], settings, clusters }).statuses[0].last_success_ts, null);
  const leak = decideAlerts({ statuses: [status(managed, 'unreachable', { errorMessage: 'bad Api-Token dt0c01.ABCDEFGHIJKLMNOP.QRSTUV' })], history: hist(managed, ['unreachable', 'unreachable']), lastAlerts: [], settings, clusters });
  assert.ok(!JSON.stringify(leak.alerts).includes('ABCDEFGH'));
});
