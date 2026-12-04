// The list of environments comes from the git-ignored .env, never from tracked code, so the repository holds no
// environment names, hosts or ids. This module turns the flat KEY=VALUE map into the cluster objects the rest of
// the code uses, and validates it. Errors name the key and the problem, never a value (values may be tokens).
//
// Format (see .env.example):
//   ENVIRONMENTS=MANAGED_A,SAAS_B,HUB_X        ids, in dashboard order. Upper case letters, digits, underscore.
//   MANAGED_A_NAME=prod-managed-a              required, lower case letters, digits, dashes; stored events carry it
//   MANAGED_A_TYPE=managed                     required: managed | saas
//   MANAGED_A_API_URL=https://.../api/v2       required unless SELF
//   MANAGED_A_UI_URL=https://...               required
//   TOKEN_MANAGED_A=...                        the API token (read by the workflow push, not by this module)
//   HUB_X_SELF=true                            the tenant the hub runs on: read with DQL, no token, no API URL
//   optional per environment: _ENABLED=false, _APP_RULES=tag:app,mz, _LOOKBACK=2h, _ALERT_AFTER=5, _THRESHOLDS={"cpu_pct":80}
import { linksFor } from '../config/links.mjs';

export const RESERVED_IDS = ['HUB', 'TOKEN', 'ENVIRONMENTS'];
const TYPES = ['managed', 'saas'];
const DEFAULT_APP_RULES = { managed: ['tag:app', 'mz'], saas: ['tag:app'] };

const csv = (v) => String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const flag = (v, fallback) => (v === undefined || v === '' ? fallback : !/^(false|0|no)$/i.test(String(v).trim()));
const httpUrl = (u) => { try { return ['http:', 'https:'].includes(new URL(u).protocol); } catch { return false; } };

export const tokenKey = (id) => `TOKEN_${id}`;

// Returns { clusters, errors }. Never throws; an empty list plus errors means "not configured yet".
export function parseEnvironments(env) {
  const errors = [];
  const ids = csv(env.ENVIRONMENTS);
  if (!ids.length) return { clusters: [], errors: ['ENVIRONMENTS is missing or empty: list the environment ids (see .env.example)'] };

  const clusters = [];
  const seenIds = new Set();
  const seenNames = new Set();
  for (const id of ids) {
    const bad = (msg) => errors.push(`${id}: ${msg}`);
    if (!/^[A-Z][A-Z0-9_]*$/.test(id)) { bad('the id must be upper case letters, digits and underscores, starting with a letter'); continue; }
    if (RESERVED_IDS.includes(id)) { bad(`"${id}" is a reserved word, choose another id`); continue; }
    if (seenIds.has(id)) { bad('listed twice in ENVIRONMENTS'); continue; }
    seenIds.add(id);

    const get = (k) => env[`${id}_${k}`];
    const name = get('NAME');
    const type = get('TYPE');
    const self = flag(get('SELF'), false);
    let ok = true;
    const need = (cond, msg) => { if (!cond) { bad(msg); ok = false; } };

    need(Boolean(name), `${id}_NAME is missing`);
    if (name) {
      need(/^[a-z0-9][a-z0-9-]*$/.test(name), `${id}_NAME must be lower case letters, digits and dashes`);
      need(!seenNames.has(name), `${id}_NAME is used by another environment`);
      seenNames.add(name);
    }
    need(TYPES.includes(type), `${id}_TYPE must be managed or saas`);
    need(httpUrl(get('UI_URL')), `${id}_UI_URL is missing or not a valid http(s) URL`);
    if (!self) need(httpUrl(get('API_URL')), `${id}_API_URL is missing or not a valid http(s) URL`);

    let thresholds = {};
    if (get('THRESHOLDS')) {
      try { thresholds = JSON.parse(get('THRESHOLDS')); } catch { bad(`${id}_THRESHOLDS is not valid JSON`); ok = false; }
    }
    const alertAfter = get('ALERT_AFTER');
    if (alertAfter) need(/^[1-9][0-9]*$/.test(alertAfter), `${id}_ALERT_AFTER must be a positive whole number`);
    if (!ok) continue;

    clusters.push({
      name,
      type,
      enabled: flag(get('ENABLED'), true),
      mock: false,
      ...(self ? { self: true } : { api_url: get('API_URL'), token_ref: tokenKey(id) }),
      ui_url: get('UI_URL'),
      app_rules: get('APP_RULES') ? csv(get('APP_RULES')) : DEFAULT_APP_RULES[type],
      link_templates: linksFor(type),
      overrides: {
        problem_lookback: get('LOOKBACK') || '2h',
        thresholds,
        ...(alertAfter ? { alert_after: Number(alertAfter) } : {}),
      },
    });
  }
  return { clusters, errors };
}
