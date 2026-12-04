#!/usr/bin/env node
// First deployment of the hub into a tenant, and a safe way to repeat it. Everything it needs comes from .env.
//
//   node scripts/bootstrap.mjs [--dry-run]
//
// 1. checks the active dtctl context is the hub tenant (HUB_TENANT)
// 2. creates the collector workflow ONLY if none with that exact title exists, and pins its id in .env
// 3. injects the tokens and verifies them (the same as `node scripts/wf.mjs push`)
// 4. creates the dashboard ONLY if none with that exact name exists, and pins its id in .env
// 5. tells you what is left to do by hand (outbound connections, first run)
// It never creates something twice: an existing object (pinned id, or found by its exact title) is reused. HUB_WORKFLOW_ID
// and HUB_DASHBOARD_ID in .env are optional pins. It only ever sets those two lines in .env, never touching a token. dtctl is called one call at a time.
import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync, unlinkSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clusters, settings, localEnv, requireEnvironments } from '../config/clusters.mjs';
import { buildWorkflow } from './workflow.mjs';
import { setEnvKey } from './lib/envfile.mjs';
import { dtctl, parseJson, guardTenant } from './lib/dtctl.mjs';
import { parseEnv } from './lib/secrets.mjs';
import { planBootstrap } from './lib/bootstrap-plan.mjs';
import { WORKFLOW_TITLE, DASHBOARD_NAME, findWorkflow, findDashboard, resolveId } from './lib/hubobjects.mjs';

const root = new URL('..', import.meta.url).pathname;
const ENV_FILE = `${root}.env`;
const dry = process.argv.includes('--dry-run');
const die = (m) => { console.error(`error: ${m}`); process.exit(1); };
const node = (script, args = []) => execFileSync(process.execPath, [`${root}scripts/${script}`, ...args], { stdio: 'inherit' });

requireEnvironments();
if (!localEnv.HUB_TENANT) die('HUB_TENANT is not set in .env. It is the hub tenant id. See .env.example.');

const fileEnv = existsSync(ENV_FILE) ? parseEnv(readFileSync(ENV_FILE, 'utf8')) : {};
const hasToken = (k) => Boolean((process.env[k] ?? fileEnv[k] ?? '').trim());
const plan = planBootstrap({ clusters, hasToken });

console.log(`environments: ${plan.environments} (${clusters.map((c) => c.name).join(', ')})`);
console.log(`tokens:       ${plan.missingTokens.length ? `MISSING for ${plan.missingTokens.map((m) => m.key).join(', ')} (those environments report auth_failed until set)` : 'present for every environment'}`);
const ctx = guardTenant(localEnv.HUB_TENANT, die);
console.log(`context:      ${ctx}`);

// Decide create-or-skip from what really exists in the tenant, never from .env alone: a missing id line must not cause a
// second copy. A pinned id counts as existing; otherwise the exact title decides; several matches stop us.
function existing(label, pinned, find, name) {
  const r = resolveId(pinned, find, die);
  if (r.error === 'many') die(`${r.count} ${label}s are already named "${name}". Set the pin in .env to say which one, then run this again.`);
  return r.error === 'none' ? null : r;
}
const wf = existing('workflow', localEnv.HUB_WORKFLOW_ID, findWorkflow, WORKFLOW_TITLE);
const db = existing('dashboard', localEnv.HUB_DASHBOARD_ID, findDashboard, DASHBOARD_NAME);
console.log(`workflow:     ${wf ? `exists (${wf.how}), will be updated, not created` : 'does not exist yet, will be CREATED'}`);
console.log(`dashboard:    ${db ? `exists (${db.how}), will be left alone, not created` : 'does not exist yet, will be CREATED'}`);
if (dry) { console.log('dry run: nothing created.'); process.exit(0); }

// ---- workflow
if (!wf) {
  const dir = mkdtempSync(join(tmpdir(), 'hubboot-'));
  try {
    const file = join(dir, 'workflow.json');
    writeFileSync(file, JSON.stringify(buildWorkflow({ clusters, settings }))); // placeholders only, no tokens
    const res = parseJson(dtctl(['apply', '-f', file, '-o', 'json'], die));
    if (!res.id) die('dtctl did not return the new workflow id');
    setEnvKey(ENV_FILE, 'HUB_WORKFLOW_ID', res.id);
    console.log('workflow:     created; its id is saved to .env as HUB_WORKFLOW_ID (an optional pin)');
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
// ---- tokens and the real workflow content (a normal push: injects tokens and verifies every task)
node('wf.mjs', ['push']);

// ---- dashboard
if (!db) {
  node('build.mjs');
  node('dashboard.mjs'); // no HUB_DASHBOARD_ID yet, so the generated file has no id and apply creates it
  const file = `${root}dashboards/hub_overview.json`;
  if (JSON.parse(readFileSync(file, 'utf8')).id) die('the generated dashboard already has an id; refusing to create a second one');
  const res = parseJson(dtctl(['apply', '-f', file, '-o', 'json'], die));
  if (!res.id) die('dtctl did not return the new dashboard id');
  setEnvKey(ENV_FILE, 'HUB_DASHBOARD_ID', res.id);
  const known = `${root}dashboards/known-tiles.json`; // local state of an earlier tenant; a new dashboard starts clean
  if (existsSync(known)) { unlinkSync(known); console.log('dashboard:    removed the old dashboards/known-tiles.json (local state)'); }
  console.log('dashboard:    created; its id is saved to .env as HUB_DASHBOARD_ID (an optional pin)');
}

console.log('\nStill to do by hand:');
if (plan.missingTokens.length) console.log(`  - add the missing tokens to .env (${plan.missingTokens.map((m) => m.key).join(', ')}), then: node scripts/wf.mjs push`);
if (plan.outboundHosts.length) console.log(`  - allow these hosts under the tenant's allowed outbound connections: ${plan.outboundHosts.join(', ')}`);
console.log('  - run the workflow once and open Sync Details on the dashboard: every environment should read ok');
