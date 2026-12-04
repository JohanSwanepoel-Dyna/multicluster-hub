import test from 'node:test';
import assert from 'node:assert/strict';
import { hostState, serviceState, parseMetricSeries, buildHostRecords, buildServiceRecords, DEFAULT_HEALTH_THRESHOLDS as th } from '../src/health.mjs';
import { clusters } from './fixtures.mjs';

const real = clusters.find((c) => c.name === 'managed-a');
const ts = '2026-12-04T10:00:00.000Z';

test('hostState: no data is never healthy; thresholds and availability drive state', () => {
  assert.equal(hostState({ cpu: null, mem: null, disk: null, avail: null }, th), 'no_data');
  assert.equal(hostState({ cpu: 10, mem: 20, disk: 30, avail: 100 }, th), 'healthy');
  assert.equal(hostState({ cpu: 95, mem: 20, disk: 30, avail: 100 }, th), 'degraded');
  assert.equal(hostState({ cpu: 10, mem: 20, disk: 100, avail: 100 }, th), 'degraded');
  assert.equal(hostState({ cpu: 10, mem: 20, disk: 30, avail: 80 }, th), 'degraded');
  assert.equal(hostState({ cpu: 10, mem: 20, disk: 30, avail: 10 }, th), 'failed');
});

test('serviceState: no traffic is no data; failure thresholds', () => {
  assert.equal(serviceState({ reqs: null, fail: null }, th), 'no_data');
  assert.equal(serviceState({ reqs: 0, fail: 0 }, th), 'no_data');
  assert.equal(serviceState({ reqs: 100, fail: 0 }, th), 'healthy');
  assert.equal(serviceState({ reqs: 100, fail: 3 }, th), 'degraded');
  assert.equal(serviceState({ reqs: 100, fail: 100 }, th), 'failed');
});

test('parseMetricSeries: first non-null value per entity, tolerates empty and junk', () => {
  const m = parseMetricSeries({ result: [{ data: [{ dimensions: ['A'], values: [null, 5] }, { dimensions: ['B'], values: [null] }, { dimensions: ['C'], values: [7] }] }] });
  assert.deepEqual([...m], [['A', 5], ['C', 7]]);
  assert.equal(parseMetricSeries({}).size, 0);
  assert.equal(parseMetricSeries(null).size, 0);
});

test('host records: join metrics to inventory, absent metric gives no_data, config thresholds apply', () => {
  const entities = [
    { entityId: 'HOST-1', displayName: 'a', tags: [{ key: 'env', value: 'prod' }], managementZones: [{ name: 'stocks' }], properties: { hostGroupName: 'g1' } },
    { entityId: 'HOST-2', displayName: 'silent' },
  ];
  const maps = { cpu: new Map([['HOST-1', 42.123]]), mem: new Map([['HOST-1', 50]]), disk: new Map(), avail: new Map([['HOST-1', 100]]) };
  const recs = buildHostRecords(real, entities, maps, ts);
  assert.equal(recs[0].cpu_pct, 42.1);
  assert.equal(recs[0].state, 'healthy');
  assert.equal(recs[0].app, 'stocks');
  assert.equal(recs[0].env, 'prod');
  assert.equal(recs[0].host_group, 'g1');
  assert.equal(recs[1].state, 'no_data');
  assert.equal(recs[1].cpu_pct, null);
  const strict = { ...real, overrides: { thresholds: { cpu_pct: 40 } } };
  assert.equal(buildHostRecords(strict, entities, maps, ts)[0].state, 'degraded');
  assert.ok(recs[0].entity_link.startsWith(real.ui_url));
});

test('service records: p90 converted from microseconds to ms', () => {
  const entities = [{ entityId: 'SERVICE-1', displayName: 'checkout' }];
  const maps = { p90: new Map([['SERVICE-1', 40924.6]]), fail: new Map([['SERVICE-1', 0]]), reqs: new Map([['SERVICE-1', 490]]) };
  const [r] = buildServiceRecords(real, entities, maps, ts);
  assert.equal(r.p90_ms, 40.9);
  assert.equal(r.request_count, 490);
  assert.equal(r.state, 'healthy');
  assert.ok(!('open_problems' in r), 'open problems are joined at view time, not collected');
});

test('entity cap: never more than 500 records per type', () => {
  const many = Array.from({ length: 700 }, (_, i) => ({ entityId: `HOST-${i}`, displayName: `h${i}` }));
  assert.equal(buildHostRecords(real, many, {}, ts).length, 500);
});

