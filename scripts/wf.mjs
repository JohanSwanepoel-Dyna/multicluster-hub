#!/usr/bin/env node
// Push and pull the collector Workflow with secrets handled for you.
//
//   node scripts/wf.mjs push [--dry-run]      generate, inject tokens/config from .env, apply to the hub
//   node scripts/wf.mjs pull [--save-tokens]  download, redact, write workflows/hub_collector.pulled.json
//
// Secrets live in federation/.env (and optionally .secret), both git-ignored. See .env.example.
// Token values are never printed, written to workflows/*.json, or passed on a command line.
import { readFileSync, writeFileSync, existsSync, mkdtempSync, rmSync, appendFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { clusters, settings, localEnv, requireEnvironments } from '../config/clusters.mjs';
import { buildWorkflow } from './workflow.mjs';
import { WORKFLOW_TITLE, findWorkflow, resolveId } from './lib/hubobjects.mjs';
import {
  parseEnv, injectTokens, redactWorkflow, readTokenBlock, mergeTokens, hasTokenShape, isFilled, unfilledByTask, tokenTasks,
} from './lib/secrets.mjs';

const root = new URL('..', import.meta.url).pathname;
const DTCTL = process.env.DTCTL || (existsSync('/opt/homebrew/bin/dtctl') ? '/opt/homebrew/bin/dtctl' : 'dtctl');
const HUB_TENANT = localEnv.HUB_TENANT; // push/pull refuse to run against any other dtctl context
const WORKFLOW_ID = localEnv.HUB_WORKFLOW_ID; // written into .env by scripts/bootstrap.mjs
const PULLED = `${root}workflows/hub_collector.pulled.json`;

const [cmd, ...flags] = process.argv.slice(2);
const has = (f) => flags.includes(f);
const die = (m) => { console.error(`error: ${m}`); process.exit(1); };
if (!HUB_TENANT) die('HUB_TENANT is not set in .env. It is the hub tenant id and stops a push to the wrong tenant. See .env.example.');
let resolved;
function needWorkflowId() {
  if (resolved) return resolved;
  const r = resolveId(WORKFLOW_ID, findWorkflow, die);
  if (r.error === 'many') die(`${r.count} workflows are titled "${WORKFLOW_TITLE}". Set HUB_WORKFLOW_ID in .env to say which one.`);
  if (r.error === 'none') die(`no workflow titled "${WORKFLOW_TITLE}" exists in the hub tenant yet. Create it: node scripts/bootstrap.mjs`);
  if (r.how !== 'pinned in .env') console.log('workflow:  found by its title (HUB_WORKFLOW_ID in .env is optional)');
  resolved = r.id;
  return resolved;
}

function dtctl(args) {
  try {
    return execFileSync(DTCTL, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    die(`dtctl ${args[0]} ${args[1] ?? ''} failed: ${(e.stderr || e.message).toString().split('\n')[0]}`);
  }
}
const parseJson = (s) => { const j = JSON.parse(s); return j.result ?? j; };

function guardTenant() {
  const ctxs = parseJson(dtctl(['config', 'get-contexts', '-o', 'json']));
  const cur = ctxs.find((c) => c.Current === '*');
  if (!cur) die('no active dtctl context');
  if (!String(cur.Environment).includes(HUB_TENANT)) {
    die(`active dtctl context "${cur.Name}" is ${cur.Environment}, not the hub tenant (${HUB_TENANT}). Select the hub's context: dtctl ctx <context name>`);
  }
  return cur.Name;
}

function loadEnv() {
  const files = ['.env', '.secret'].map((f) => `${root}${f}`).filter(existsSync);
  const env = {};
  for (const f of files) Object.assign(env, parseEnv(readFileSync(f, 'utf8')));
  for (const [k, v] of Object.entries(process.env)) if (/^TOKEN_/.test(k) && v) env[k] = v;
  return { env, files: files.map((f) => f.replace(root, '')) };
}

const fetchTenant = () => parseJson(dtctl(['get', 'workflow', needWorkflowId(), '-o', 'json']));

function push() {
  requireEnvironments();
  const ctx = guardTenant();
  needWorkflowId();
  const { env, files } = loadEnv();
  const generated = buildWorkflow({ clusters, settings });

  // Tokens already in the tenant copy survive unless .env supplies a new value.
  let tenantTokens = {};
  try { tenantTokens = Object.fromEntries(Object.entries(readTokenBlock(fetchTenant())).filter(([, v]) => isFilled(v))); } catch { /* first push */ }
  const fromEnv = Object.fromEntries(Object.entries(env).filter(([k]) => k.startsWith('TOKEN_')));
  const merged = mergeTokens(fromEnv, tenantTokens);
  const { workflow, injected, unknown } = injectTokens({ ...generated, id: needWorkflowId() }, merged);
  // Visible proof of which push the tenant copy came from (helps spot a stale editor tab).
  const stamp = new Date().toISOString();
  workflow.tasks.get_clusters.input.script = `// pushed by wf.mjs at ${stamp}\n${workflow.tasks.get_clusters.input.script}`;

  const wanted = Object.keys(readTokenBlock(generated));
  const missing = wanted.filter((k) => !injected.includes(k));
  console.log(`context:   ${ctx}`);
  console.log(`stamp:     ${stamp}`);
  console.log(`secrets:   ${files.length ? files.join(', ') : '(no .env/.secret file found)'}`);
  console.log(`config:    ${clusters.length} environments from .env (${clusters.map((c) => c.name).join(', ')})`);
  console.log(`tokens:    injected ${injected.length ? injected.join(', ') : 'none'}` +
    `${injected.filter((k) => !fromEnv[k]).length ? ` (kept from tenant: ${injected.filter((k) => !fromEnv[k]).join(', ')})` : ''}`);
  if (missing.length) console.log(`           EMPTY (clusters will report auth_failed): ${missing.join(', ')}`);
  if (unknown.length) console.log(`           ignored, no such key in TOKENS block: ${unknown.join(', ')}`);

  if (has('--dry-run')) {
    console.log('dry run: nothing applied.');
    return;
  }
  // The temp file holds tokens: private dir, mode 0600, removed in finally.
  const dir = mkdtempSync(join(tmpdir(), 'hubwf-'));
  const file = join(dir, 'workflow.json');
  try {
    writeFileSync(file, JSON.stringify(workflow), { mode: 0o600 });
    const res = parseJson(dtctl(['apply', '-f', file, '-o', 'json']));
    console.log(`applied:   ${res.action ?? 'ok'} workflow ${res.id ?? WORKFLOW_ID}`);
    // Read it back: every injected key must be filled in EVERY collect task's block. Lengths only, never values.
    const back = fetchTenant();
    const bad = unfilledByTask(back, injected);
    if (Object.keys(bad).length) die(`verify failed, placeholder still in the tenant copy: ${Object.entries(bad).map(([t, k]) => `${t}: ${k.join(', ')}`).join('; ')}`);
    const lens = readTokenBlock(back);
    console.log(`verified:  ${injected.map((k) => `${k} (${lens[k].length} chars)`).join(', ') || 'nothing injected'} in ${tokenTasks(back).length} tasks`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function pull() {
  const ctx = guardTenant();
  const tenant = fetchTenant();
  const { workflow, found, scrubbed } = redactWorkflow(tenant);
  if (hasTokenShape(JSON.stringify(workflow))) die('redaction failed: token-shaped text remains. Nothing written.');
  mkdirSync(`${root}workflows`, { recursive: true });
  writeFileSync(PULLED, JSON.stringify(workflow, null, 2));
  console.log(`context:   ${ctx}`);
  console.log(`wrote:     ${PULLED.replace(root, '')} (tokens emptied; ${scrubbed} stray token-shaped string(s) scrubbed)`);
  console.log(`tenant TOKENS block: ${Object.keys(found).length ? `filled ${Object.keys(found).join(', ')}` : 'all empty'}`);

  if (has('--save-tokens')) {
    const envPath = `${root}.env`;
    const existing = existsSync(envPath) ? parseEnv(readFileSync(envPath, 'utf8')) : {};
    const added = Object.keys(found).filter((k) => !existing[k]);
    if (added.length) {
      appendFileSync(envPath, `${existsSync(envPath) ? '\n' : ''}${added.map((k) => `${k}=${found[k]}`).join('\n')}\n`, { mode: 0o600 });
    }
    console.log(`.env:      ${added.length ? `saved ${added.join(', ')}` : 'nothing new to save'}`);
  }
}

if (cmd === 'push') push();
else if (cmd === 'pull') pull();
else die('usage: node scripts/wf.mjs push [--dry-run] | pull [--save-tokens]');
