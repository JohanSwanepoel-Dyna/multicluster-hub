// Generic fixtures for the tests. Nothing here is a real environment: names are made up and hosts are example.com,
// so the tests never depend on your .env and the repository stays publishable.
import { managedLinks, saasLinks } from '../config/links.mjs';
export { settings } from '../config/settings.mjs';
export { managedLinks, saasLinks };

const overrides = { problem_lookback: '2h', thresholds: {} };

export const clusters = [
  {
    name: 'managed-a', type: 'managed', enabled: true, mock: false,
    api_url: 'https://managed-a.example.com/e/00000000-0000-0000-0000-000000000000/api/v2',
    ui_url: 'https://managed-a.example.com/e/00000000-0000-0000-0000-000000000000',
    token_ref: 'TOKEN_MANAGED_A', app_rules: ['tag:app', 'mz'], link_templates: managedLinks, overrides,
  },
  {
    name: 'saas-b', type: 'saas', enabled: true, mock: false,
    api_url: 'https://saas-b.live.example.com/api/v2', ui_url: 'https://saas-b.apps.example.com',
    token_ref: 'TOKEN_SAAS_B', app_rules: ['tag:app'], link_templates: saasLinks, overrides,
  },
  {
    // the tenant the hub runs on: read with DQL, no token and no API URL
    name: 'hub', type: 'saas', enabled: true, mock: false, self: true,
    ui_url: 'https://hub.apps.example.com', app_rules: ['tag:app'], link_templates: saasLinks, overrides,
  },
];

// ---- mock environments (one per status) for the mock engine tests
function mock(name, type, mockStatus, extra = {}) {
  return {
    name,
    type,
    enabled: true,
    api_url: `https://mock-${name}.example.com/api/v2`,
    ui_url: `https://mock-${name}.example.com`,
    token_ref: `TOKEN_${name.toUpperCase().replace(/-/g, '_')}`,
    link_templates: type === 'managed' ? managedLinks : saasLinks,
    overrides: { metrics_interval: '5m', problem_lookback: '2h', thresholds: {} },
    mock: true,
    mock_status: mockStatus, // mock mode only: which scenario to simulate
    ...extra,
  };
}

export const mockClusters = [
  mock('prod-managed-a', 'managed', 'ok'),
  mock('prod-managed-b', 'managed', 'partial'),
  mock('prod-saas-c', 'saas', 'ok'),
  mock('prod-saas-d', 'saas', 'timeout'),
  mock('dr-managed-e', 'managed', 'unreachable'),
  mock('dev-saas-f', 'saas', 'auth_failed'),
  mock('lab-managed-g', 'managed', 'config_error', { api_url: 'not a url' }),
  mock('old-managed-h', 'managed', 'disabled', { enabled: false }),
  mock('edge-saas-i', 'saas', 'stale'), // last run too old
  mock('new-saas-j', 'saas', 'missing'), // in the array, never reached by the run
];
