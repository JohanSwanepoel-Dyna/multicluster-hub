import test from 'node:test';
import assert from 'node:assert/strict';
import { pickUnique, resolveId, WORKFLOW_TITLE, DASHBOARD_NAME } from '../scripts/lib/hubobjects.mjs';
import { planBootstrap } from '../scripts/lib/bootstrap-plan.mjs';
import { clusters } from './fixtures.mjs';

test('pickUnique: exactly one exact match gives its id; none and several are reported, never guessed', () => {
  const items = [{ id: 'a', title: 'Other' }, { id: 'b', title: WORKFLOW_TITLE }];
  assert.deepEqual(pickUnique(items, 'title', WORKFLOW_TITLE), { id: 'b' });
  assert.deepEqual(pickUnique([], 'title', WORKFLOW_TITLE), { error: 'none', count: 0 });
  assert.deepEqual(pickUnique([...items, { id: 'c', title: WORKFLOW_TITLE }], 'title', WORKFLOW_TITLE), { error: 'many', count: 2 });
});

test('pickUnique matches the exact title only: no case folding, no partial match, no odd input', () => {
  assert.equal(pickUnique([{ id: 'x', title: WORKFLOW_TITLE.toLowerCase() }], 'title', WORKFLOW_TITLE).error, 'none');
  assert.equal(pickUnique([{ id: 'x', title: `${WORKFLOW_TITLE} (copy)` }], 'title', WORKFLOW_TITLE).error, 'none');
  assert.equal(pickUnique([{ id: 'x', title: ` ${WORKFLOW_TITLE}` }], 'title', WORKFLOW_TITLE).error, 'none');
  for (const bad of [null, undefined, 'str', {}, [null, 1, { title: 5 }]]) assert.equal(pickUnique(bad, 'title', WORKFLOW_TITLE).error, 'none');
});

test('resolveId: a pinned id wins and nothing is looked up; otherwise the lookup decides', () => {
  let looked = 0;
  const find = () => { looked++; return { id: 'found-1' }; };
  assert.deepEqual(resolveId('pinned-9', find, () => {}), { id: 'pinned-9', how: 'pinned in .env' });
  assert.equal(looked, 0);
  assert.deepEqual(resolveId('', find, () => {}), { id: 'found-1', how: 'found by its title' });
  assert.equal(looked, 1);
  assert.deepEqual(resolveId(undefined, () => ({ error: 'none', count: 0 }), () => {}), { error: 'none', count: 0 });
  assert.deepEqual(resolveId(undefined, () => ({ error: 'many', count: 3 }), () => {}), { error: 'many', count: 3 });
});

test('the titles used to find the objects are the ones they are created with', () => {
  assert.equal(WORKFLOW_TITLE, 'Multi-cluster hub: collector');
  assert.equal(DASHBOARD_NAME, 'Multi-cluster hub: overview');
});

test('bootstrap plan: missing tokens, outbound hosts (unique, sorted), the local environment needs neither', () => {
  const have = new Set(['TOKEN_MANAGED_A']);
  const plan = planBootstrap({ clusters, hasToken: (k) => have.has(k) });
  assert.deepEqual(plan.missingTokens, [{ name: 'saas-b', key: 'TOKEN_SAAS_B' }]);
  assert.deepEqual(plan.outboundHosts, ['managed-a.example.com', 'saas-b.live.example.com']);
  assert.equal(plan.environments, 3);
  assert.deepEqual(planBootstrap({ clusters, hasToken: () => true }).missingTokens, []);
  // a disabled environment is not called, so it needs neither a token nor an outbound connection
  const off = clusters.map((c) => (c.name === 'saas-b' ? { ...c, enabled: false } : c));
  const p2 = planBootstrap({ clusters: off, hasToken: () => false });
  assert.deepEqual(p2.missingTokens.map((m) => m.name), ['managed-a']);
  assert.deepEqual(p2.outboundHosts, ['managed-a.example.com']);
});
