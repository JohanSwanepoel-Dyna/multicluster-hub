import test from 'node:test';
import assert from 'node:assert/strict';
import { davisEventsFor, sendDavisEvents } from '../src/davis.mjs';
import { statusRecord } from '../src/status.mjs';
import { clusters, settings } from './fixtures.mjs';

const managed = clusters.find((c) => c.name === 'managed-a');
const saas = clusters.find((c) => c.name === 'saas-b');
const run = { now: Date.UTC(2026, 11, 4, 10, 0), id: 'r1' };
const st = (cluster, status, consecutive, extra = {}) => ({
  ...statusRecord({ runId: run.id, runTs: new Date(run.now).toISOString(), cluster, status, prev: null, ...extra }),
  consecutive_failures: consecutive,
});

test('a CUSTOM_ALERT is raised for a cluster failing at or above its threshold, and refreshed every run after', () => {
  for (const n of [3, 4, 10]) {
    const ev = davisEventsFor([st(managed, 'unreachable', n, { errorMessage: 'ECONNREFUSED' })], clusters, settings);
    assert.equal(ev.length, 1, `consecutive ${n}`);
    assert.equal(ev[0].eventType, 'CUSTOM_ALERT');
    assert.equal(ev[0].properties['hub.cluster'], 'managed-a');
    assert.equal(ev[0].properties['hub.status'], 'unreachable');
    assert.equal(ev[0].properties['hub.last_error'], 'ECONNREFUSED');
  }
});

test('nothing is raised for a blip, a healthy or partial cluster, or a disabled one', () => {
  assert.equal(davisEventsFor([st(managed, 'unreachable', 2)], clusters, settings).length, 0);
  assert.equal(davisEventsFor([st(managed, 'ok', 0), st(saas, 'partial', 0)], clusters, settings).length, 0);
  assert.equal(davisEventsFor([st({ ...managed, enabled: false }, 'disabled', 0)], clusters, settings).length, 0);
});

test('the title is stable (so a refresh hits the same problem) while the failure class may change', () => {
  const a = davisEventsFor([st(managed, 'unreachable', 3)], clusters, settings)[0];
  const b = davisEventsFor([st(managed, 'timeout', 9)], clusters, settings)[0];
  assert.equal(a.title, b.title);
  assert.ok(!/\d/.test(a.title.replace('managed-a', '')), 'no counts in the title');
});

test('timeout is twice the interval (one missed run keeps the problem open), capped at 360 minutes', () => {
  assert.equal(davisEventsFor([st(managed, 'timeout', 3)], clusters, { ...settings, schedule_interval_min: 15 })[0].timeout, 30);
  assert.equal(davisEventsFor([st(managed, 'timeout', 3)], clusters, { ...settings, schedule_interval_min: 500 })[0].timeout, 360);
});

test('per-cluster alert_after and the global switch are respected', () => {
  const strict = clusters.map((c) => (c.name === 'managed-a' ? { ...c, overrides: { ...c.overrides, alert_after: 1 } } : c));
  assert.equal(davisEventsFor([st(managed, 'timeout', 1)], strict, settings).length, 1);
  assert.equal(davisEventsFor([st(managed, 'timeout', 9)], clusters, { ...settings, alert_davis_problem: false }).length, 0);
});

test('sendDavisEvents: success, HTTP error, rejected event and network error are all reported, never thrown', async () => {
  const ev = (t) => ({ eventType: 'CUSTOM_ALERT', title: t, timeout: 30, properties: {} });
  const resp = (status, body) => async () => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });
  assert.deepEqual(await sendDavisEvents(resp(201, { eventIngestResults: [{ status: 'OK' }] }), [ev('a')]), { sent: 1, failures: [] });
  const http = await sendDavisEvents(resp(403, { error: 'scope' }), [ev('a')]);
  assert.equal(http.sent, 0);
  assert.match(http.failures[0].reason, /HTTP 403/);
  const rej = await sendDavisEvents(resp(201, { eventIngestResults: [{ status: 'INVALID_ENTITY_TYPE' }] }), [ev('a')]);
  assert.match(rej.failures[0].reason, /INVALID_ENTITY_TYPE/);
  const net = await sendDavisEvents(async () => { throw new Error('socket hang up'); }, [ev('a')]);
  assert.match(net.failures[0].reason, /socket hang up/);
  assert.deepEqual(await sendDavisEvents(resp(201, {}), []), { sent: 0, failures: [] });
});
