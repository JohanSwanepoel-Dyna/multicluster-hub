import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLink, linkFor } from '../src/links.mjs';
import { normaliseProblem } from '../src/normalise.mjs';
import { redact } from '../src/status.mjs';
import { mockClusters as clusters, settings } from './fixtures.mjs';
import { mockRun } from '../src/mock.mjs';

const managed = clusters.find((c) => c.type === 'managed');
const saas = clusters.find((c) => c.type === 'saas');

test('encodes ids, keeps ui_url raw and trims trailing slash', () => {
  const url = buildLink('{ui_url}/#problems/problemdetails;pid={problem_id}', {
    ui_url: 'https://x.example.com/e/abc/', problem_id: '-123_456V2/a b;c',
  });
  assert.equal(url, 'https://x.example.com/e/abc/#problems/problemdetails;pid=-123_456V2%2Fa%20b%3Bc');
});

test('missing variable gives null, never a broken url', () => {
  assert.equal(buildLink('{ui_url}/h/{entity_id}', { ui_url: 'https://x' }), null);
  assert.equal(buildLink(undefined, {}), null);
});

test('falls back to cluster home link when no template or id', () => {
  const r = linkFor({ ui_url: 'https://h/', link_templates: {} }, 'host', { entity_id: 'HOST-1' });
  assert.deepEqual(r, { url: 'https://h', fallback: true });
});

test('mock links use https://mock-<name>.example.com', () => {
  for (const c of clusters) assert.ok(c.ui_url.startsWith(`https://mock-${c.name}.example.com`));
});

test('managed and saas templates both produce links', () => {
  assert.match(linkFor(managed, 'problem', { problem_id: 'P1' }).url, /#problems\/problemdetails;pid=P1$/);
  assert.match(linkFor(saas, 'service', { entity_id: 'SERVICE-1' }).url, /SERVICE-1$/);
});

test('problem without root cause still normalises, empty root link', () => {
  const p = normaliseProblem(managed, { problemId: 'P9', displayId: 'P-9', title: 't', status: 'OPEN',
    startTime: 1000, endTime: -1, severityLevel: 'ERROR', impactLevel: 'SERVICES' });
  assert.equal(p.root_cause_entity_id, null);
  assert.equal(p.root_cause_entity_link, null);
  assert.ok(p.problem_link.includes('P9'));
  assert.equal(p.end_time, null);
});

test('redact strips tokens', () => {
  const s = redact('bad Api-Token dt0c01.ABCDEF.GHIJ and token=abc123');
  assert.ok(!s.includes('ABCDEF') && !s.includes('abc123'));
});

test('mock run: one status per cluster except missing; failures write no problems', () => {
  const { statusRecords, problemRecords } = mockRun(clusters, settings, Date.UTC(2026, 11, 4, 9, 0));
  const names = statusRecords.map((r) => r.cluster);
  assert.equal(new Set(names).size, names.length);
  assert.ok(!names.includes('new-saas-j'));
  assert.equal(statusRecords.length, clusters.length - 1);
  const withProblems = new Set(problemRecords.map((p) => p.cluster));
  assert.deepEqual([...withProblems].sort(), ['prod-managed-a', 'prod-managed-b', 'prod-saas-c']);
  const st = Object.fromEntries(statusRecords.map((r) => [r.cluster, r.status]));
  assert.equal(st['old-managed-h'], 'disabled');
  assert.equal(st['prod-managed-b'], 'partial');
});

test('no token-like strings in generated records', () => {
  const { statusRecords, problemRecords } = mockRun(clusters, settings);
  const all = JSON.stringify([...statusRecords, ...problemRecords]);
  assert.ok(!/dt0[a-z]\d{2}\./.test(all));
});

import { deriveApp, categoryOf } from '../src/normalise.mjs';

test('deriveApp: tag first, then plain management zone, then bracketed zone with prefix stripped', () => {
  const c = { app_rules: ['tag:app', 'mz'] };
  assert.equal(deriveApp(c, { entityTags: [{ key: 'app', value: 'shop' }], managementZones: [{ name: 'x' }] }), 'shop');
  assert.equal(deriveApp(c, { managementZones: [{ name: '[Kubernetes] aks-1' }, { name: 'stocks' }] }), 'stocks');
  assert.equal(deriveApp(c, { managementZones: [{ name: '[Kubernetes] aks-demo-live-x86' }] }), 'aks-demo-live-x86');
  assert.equal(deriveApp(c, { managementZones: [] }), null);
  assert.equal(deriveApp({ app_rules: ['tag:app'] }, { managementZones: [{ name: 'stocks' }] }), null);
});

test('categoryOf groups real entity types', () => {
  assert.equal(categoryOf('CLOUD_APPLICATION'), 'Kubernetes');
  assert.equal(categoryOf('CLOUD_APPLICATION_NAMESPACE'), 'Kubernetes');
  assert.equal(categoryOf('KUBERNETES_NODE'), 'Kubernetes');
  assert.equal(categoryOf('HOST'), 'Infrastructure');
  assert.equal(categoryOf('HTTP_CHECK'), 'Synthetic');
  assert.equal(categoryOf('SERVICE'), 'Services');
  assert.equal(categoryOf(null), 'Other');
});
