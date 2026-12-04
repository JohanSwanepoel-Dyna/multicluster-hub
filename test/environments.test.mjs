import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEnvironments, tokenKey } from '../src/environments.mjs';
import { managedLinks, saasLinks } from '../config/links.mjs';

const good = () => ({
  ENVIRONMENTS: 'MANAGED_A,SAAS_B,HUB_X',
  MANAGED_A_NAME: 'prod-managed-a', MANAGED_A_TYPE: 'managed',
  MANAGED_A_API_URL: 'https://managed-a.example.com/e/abc/api/v2', MANAGED_A_UI_URL: 'https://managed-a.example.com/e/abc',
  SAAS_B_NAME: 'prod-saas-b', SAAS_B_TYPE: 'saas',
  SAAS_B_API_URL: 'https://saas-b.live.example.com/api/v2', SAAS_B_UI_URL: 'https://saas-b.apps.example.com',
  HUB_X_NAME: 'hub', HUB_X_TYPE: 'saas', HUB_X_SELF: 'true', HUB_X_UI_URL: 'https://hub.apps.example.com',
  TOKEN_MANAGED_A: 'secret-value-1', TOKEN_SAAS_B: 'secret-value-2',
});

test('builds the cluster objects the collector uses, in the order given, with defaults per type', () => {
  const { clusters, errors } = parseEnvironments(good());
  assert.deepEqual(errors, []);
  assert.deepEqual(clusters.map((c) => c.name), ['prod-managed-a', 'prod-saas-b', 'hub']);
  const [m, s, h] = clusters;
  assert.equal(m.type, 'managed');
  assert.equal(m.token_ref, 'TOKEN_MANAGED_A');
  assert.equal(m.api_url, 'https://managed-a.example.com/e/abc/api/v2');
  assert.deepEqual(m.app_rules, ['tag:app', 'mz']);
  assert.deepEqual(s.app_rules, ['tag:app']);
  assert.equal(m.link_templates, managedLinks);
  assert.equal(s.link_templates, saasLinks);
  assert.deepEqual(m.overrides, { problem_lookback: '2h', thresholds: {} });
  assert.equal(m.enabled, true);
  assert.equal(m.mock, false);
});

test('the local environment needs no token and no API URL, and is marked self', () => {
  const [, , h] = parseEnvironments(good()).clusters;
  assert.equal(h.self, true);
  assert.ok(!('token_ref' in h));
  assert.ok(!('api_url' in h));
  assert.equal(h.ui_url, 'https://hub.apps.example.com');
});

test('optional settings: disabled, app rules, lookback, alert threshold, thresholds JSON', () => {
  const env = { ...good(), MANAGED_A_ENABLED: 'false', MANAGED_A_APP_RULES: 'tag:team, mz ', MANAGED_A_LOOKBACK: '6h', MANAGED_A_ALERT_AFTER: '5', MANAGED_A_THRESHOLDS: '{"cpu_pct":80}' };
  const m = parseEnvironments(env).clusters[0];
  assert.equal(m.enabled, false);
  assert.deepEqual(m.app_rules, ['tag:team', 'mz']);
  assert.deepEqual(m.overrides, { problem_lookback: '6h', thresholds: { cpu_pct: 80 }, alert_after: 5 });
});

test('not configured: a missing or empty ENVIRONMENTS gives an empty list and one clear error, never an exception', () => {
  for (const env of [{}, { ENVIRONMENTS: '' }, { ENVIRONMENTS: ' , ' }]) {
    const r = parseEnvironments(env);
    assert.deepEqual(r.clusters, []);
    assert.match(r.errors[0], /ENVIRONMENTS is missing or empty/);
  }
});

test('every problem is reported with the key name, and a broken environment does not hide the good ones', () => {
  const env = { ...good(), SAAS_B_TYPE: 'cloud', MANAGED_A_API_URL: 'not a url', ENVIRONMENTS: 'MANAGED_A,SAAS_B,HUB_X' };
  const { clusters, errors } = parseEnvironments(env);
  assert.deepEqual(clusters.map((c) => c.name), ['hub']);
  assert.ok(errors.some((e) => /^MANAGED_A: MANAGED_A_API_URL is missing or not a valid/.test(e)));
  assert.ok(errors.some((e) => /^SAAS_B: SAAS_B_TYPE must be managed or saas/.test(e)));
});

test('ids and names are validated: format, reserved words, duplicates', () => {
  const env = {
    ENVIRONMENTS: 'lower,HUB,TOKEN,DUP,DUP,OTHER,THIRD',
    lower_NAME: 'x',
    DUP_NAME: 'same', DUP_TYPE: 'saas', DUP_UI_URL: 'https://a.example.com', DUP_API_URL: 'https://a.example.com/api/v2',
    OTHER_NAME: 'same', OTHER_TYPE: 'saas', OTHER_UI_URL: 'https://b.example.com', OTHER_API_URL: 'https://b.example.com/api/v2',
    THIRD_NAME: 'Bad Name', THIRD_TYPE: 'saas', THIRD_UI_URL: 'https://c.example.com', THIRD_API_URL: 'https://c.example.com/api/v2',
  };
  const { errors } = parseEnvironments(env);
  const text = errors.join('\n');
  assert.match(text, /lower: the id must be upper case/);
  assert.match(text, /HUB: "HUB" is a reserved word/);
  assert.match(text, /TOKEN: "TOKEN" is a reserved word/);
  assert.match(text, /DUP: listed twice/);
  assert.match(text, /OTHER: OTHER_NAME is used by another environment/);
  assert.match(text, /THIRD: THIRD_NAME must be lower case letters, digits and dashes/);
});

test('invalid optional values are rejected', () => {
  const { errors } = parseEnvironments({ ...good(), MANAGED_A_THRESHOLDS: '{oops', MANAGED_A_ALERT_AFTER: '0' });
  assert.ok(errors.some((e) => /MANAGED_A_THRESHOLDS is not valid JSON/.test(e)));
  assert.ok(errors.some((e) => /MANAGED_A_ALERT_AFTER must be a positive whole number/.test(e)));
});

test('error messages never contain a value, only key names (values may be tokens)', () => {
  const env = { ...good(), MANAGED_A_API_URL: 'https://leaky.example.com/token=SUPERSECRET', MANAGED_A_THRESHOLDS: 'SUPERSECRET{', SAAS_B_TYPE: 'SUPERSECRET' };
  const text = parseEnvironments(env).errors.join('\n');
  assert.ok(!text.includes('SUPERSECRET'));
  assert.ok(!text.includes('leaky.example.com'));
  assert.ok(!text.includes('secret-value'));
});

test('the token key for an environment is TOKEN_<ID>', () => {
  assert.equal(tokenKey('MANAGED_A'), 'TOKEN_MANAGED_A');
  assert.deepEqual(parseEnvironments(good()).clusters.map((c) => c.token_ref).filter(Boolean), ['TOKEN_MANAGED_A', 'TOKEN_SAAS_B']);
});
