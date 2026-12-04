// The environments. They are NOT written in this file: they come from the git-ignored .env (see .env.example and
// src/environments.mjs), so the repository holds no environment names, hosts or ids and can be published.
// This module only loads and validates them. It never throws: an empty list plus `environmentErrors` means "not
// configured yet", and each script says so in plain words (see requireEnvironments).
import { readFileSync, existsSync } from 'node:fs';
import { parseEnv } from '../scripts/lib/secrets.mjs';
import { parseEnvironments } from '../src/environments.mjs';
import { settings } from './settings.mjs';

const root = new URL('..', import.meta.url).pathname;
// Variables that may also be supplied through the process environment (for example in a pipeline). Tokens are
// deliberately not listed: they are read where they are used.
const LOCAL_KEYS = /^(ENVIRONMENTS|HUB_[A-Z_]+|[A-Z][A-Z0-9_]*_(NAME|TYPE|API_URL|UI_URL|SELF|ENABLED|APP_RULES|LOOKBACK|ALERT_AFTER|THRESHOLDS))$/;

export function loadLocalEnv() {
  const env = {};
  for (const f of ['.env', '.secret']) {
    const p = `${root}${f}`;
    if (existsSync(p)) Object.assign(env, parseEnv(readFileSync(p, 'utf8')));
  }
  for (const [k, v] of Object.entries(process.env)) if (LOCAL_KEYS.test(k) && v) env[k] = v;
  return env;
}

export const localEnv = loadLocalEnv();
const parsed = parseEnvironments(localEnv);
export const clusters = parsed.clusters;
export const environmentErrors = parsed.errors;
export { settings };

// For scripts that need environments: stop with a clear message instead of working on an empty list.
export function requireEnvironments() {
  if (clusters.length && !environmentErrors.length) return;
  console.error('error: the environments in .env are not usable yet:');
  for (const e of environmentErrors.length ? environmentErrors : ['no environments defined']) console.error(`  - ${e}`);
  console.error('Copy .env.example to .env and fill in the environments (README: "Connect another environment").');
  process.exit(1);
}
