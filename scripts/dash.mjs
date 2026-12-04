#!/usr/bin/env node
// Push and pull the overview dashboard without losing edits made in the UI.
//
//   node scripts/dash.mjs pull              save the tenant copy to dashboards/pulled/ and show how it differs
//   node scripts/dash.mjs push [--dry-run]  regenerate, merge with the tenant copy (your layout and look win), apply
//   node scripts/dash.mjs restore <backup file>   put a backup (dashboards/backups/) back on the tenant
//   node scripts/dash.mjs move "<below tile>" "<tile>" ["<tile>" ...]   place tiles directly below another tile's row
//
// Rules (scripts/lib/dashmerge.mjs): matched tiles keep the tenant layout, title and settings and take the new query;
// new tiles are added at the bottom; tiles you added yourself are kept. dtctl is called strictly one call at a time.
import { readFileSync, writeFileSync, mkdirSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { mergeDashboard, moveBelow, assertUnchanged } from './lib/dashmerge.mjs';
import { localEnv, requireEnvironments } from '../config/clusters.mjs';
import { DASHBOARD_NAME, findDashboard, resolveId } from './lib/hubobjects.mjs';

const root = new URL('..', import.meta.url).pathname;
const DTCTL = process.env.DTCTL || (existsSync('/opt/homebrew/bin/dtctl') ? '/opt/homebrew/bin/dtctl' : 'dtctl');
const HUB_TENANT = localEnv.HUB_TENANT; // from .env; a push to any other tenant is refused
const GENERATED = `${root}dashboards/hub_overview.json`;
const PULLED_DIR = `${root}dashboards/pulled`;
const BACKUP_DIR = `${root}dashboards/backups`;
const [cmd, ...flags] = process.argv.slice(2);
// Tiles I renamed: the tenant still carries the old title, so the merge must still recognise them.
const ALIASES = {
  'Alert history (firing and resolved events; empty = none has fired)': ['Recent alert events'],
};
// Tiles I replaced: the alert columns now live in the scorecard, so the separate alerts tables are gone.
const RETIRED = ['Cluster alerts: firing or clear', 'Active cluster alerts (no rows = all clear)'];
// Titles I have pushed before. A known tile that is missing on the tenant was deleted by you and is not re-added.
const KNOWN_FILE = `${root}dashboards/known-tiles.json`;
const readKnown = () => (existsSync(KNOWN_FILE) ? new Set(JSON.parse(readFileSync(KNOWN_FILE, 'utf8')).titles) : null);
const writeKnown = (titles) => writeFileSync(KNOWN_FILE, JSON.stringify({ note: 'Tiles pushed by scripts/dash.mjs. A tile listed here but absent on the tenant counts as deleted by the user.', titles: [...titles].sort() }, null, 2));
const titlesOf = (d) => Object.values(d.content.tiles).map((t) => t.title).filter(Boolean);
const die = (m) => { console.error(`error: ${m}`); process.exit(1); };
if (!HUB_TENANT) die('HUB_TENANT is not set in .env. It is the hub tenant id and stops a push to the wrong tenant. See .env.example.');
// The dashboard id is an optional pin in .env; without it the dashboard is found by its exact name.
function dashboardId(pinned) {
  const r = resolveId(pinned, findDashboard, die);
  if (r.error === 'many') die(`${r.count} dashboards are named "${DASHBOARD_NAME}". Set HUB_DASHBOARD_ID in .env to say which one.`);
  if (r.error === 'none') die(`no dashboard named "${DASHBOARD_NAME}" exists in the hub tenant yet. Create it: node scripts/bootstrap.mjs`);
  if (r.how !== 'pinned in .env') console.log('dashboard: found by its name (HUB_DASHBOARD_ID in .env is optional)');
  return r.id;
}

function dtctl(args) {
  try {
    return execFileSync(DTCTL, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    const out = `${e.stdout ?? ''}${e.stderr ?? ''}`;
    if (/invalid_grant|refresh token/i.test(out)) die('dtctl login expired. Run: dtctl auth login (then retry; never run dtctl in parallel)');
    die(`dtctl ${args[0]} ${args[1] ?? ''} failed: ${out.split('\n').find((l) => l.trim()) ?? e.message}`);
  }
}
const parseJson = (s) => { const j = JSON.parse(s); return j.result ?? j; };

function guardTenant() {
  const ctxs = parseJson(dtctl(['config', 'get-contexts', '-o', 'json']));
  const cur = ctxs.find((c) => c.Current === '*');
  if (!cur) die('no active dtctl context');
  if (!String(cur.Environment).includes(HUB_TENANT)) die(`active dtctl context "${cur.Name}" is ${cur.Environment}, not the hub tenant (${HUB_TENANT}). Select the hub's context: dtctl ctx <context name>`);
  return cur.Name;
}

function generate() {
  // Rebuild the views and the generated dashboard so the merge always uses current queries.
  for (const script of ['build.mjs', 'dashboard.mjs']) execFileSync(process.execPath, [`${root}scripts/${script}`], { stdio: 'ignore' });
  return JSON.parse(readFileSync(GENERATED, 'utf8'));
}

function fetchTenant(id) {
  const t = parseJson(dtctl(['get', 'dashboard', id, '-o', 'json']));
  mkdirSync(PULLED_DIR, { recursive: true });
  writeFileSync(`${PULLED_DIR}/hub_overview.tenant.json`, JSON.stringify(t, null, 2));
  return t;
}

// Every apply goes through here. Before replacing the dashboard: (1) read it again and refuse if its version moved since
// the copy this change was built from (someone saved in between), (2) save that copy to dashboards/backups/.
function safeApply(dashboard, readCopy, id) {
  const fresh = parseJson(dtctl(['get', 'dashboard', id, '-o', 'json']));
  try { assertUnchanged(readCopy.version, fresh.version); } catch (e) { die(e.message); }
  mkdirSync(BACKUP_DIR, { recursive: true });
  const file = `${BACKUP_DIR}/v${fresh.version}-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  writeFileSync(file, JSON.stringify(fresh, null, 2));
  console.log(`backup:    ${file.replace(root, '')} (restore: node scripts/dash.mjs restore <file>)`);
  const dir = mkdtempSync(join(tmpdir(), 'hubdash-'));
  try {
    const f = join(dir, 'dashboard.json');
    writeFileSync(f, JSON.stringify(dashboard));
    return parseJson(dtctl(['apply', '-f', f, '-o', 'json']));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function show(report) {
  const list = (label, a) => console.log(`${label.padEnd(24)} ${a.length ? a.join(' | ') : '-'}`);
  list('kept your layout:', report.matched);
  list('query updated:', report.queryChanged);
  list('added at the bottom:', report.added);
  list('your own tiles kept:', report.kept);
  list('retired (replaced):', report.retired);
  list('your deletions kept:', report.respectedRemovals);
}

function run() {
  requireEnvironments();
  const ctx = guardTenant();
  const generated = generate();
  generated.id = dashboardId(generated.id);
  const tenant = fetchTenant(generated.id);
  // First run with no registry: whatever is on the tenant now plus everything generated counts as known, so a tile
  // already missing from the tenant is treated as deleted, never silently re-added.
  const known = readKnown() ?? new Set([...titlesOf(tenant), ...titlesOf(generated), ...RETIRED]);
  const { dashboard, report } = mergeDashboard(generated, tenant, { aliases: ALIASES, retired: RETIRED, known });
  console.log(`context:   ${ctx}`);
  console.log(`tenant:    version ${tenant.version}, ${Object.keys(tenant.content.tiles).length} tiles (saved to dashboards/pulled/hub_overview.tenant.json)`);
  show(report);
  if (cmd === 'pull') return;
  writeFileSync(`${PULLED_DIR}/hub_overview.merged.json`, JSON.stringify(dashboard, null, 2));
  if (flags.includes('--dry-run')) { console.log('dry run: nothing applied (merged copy in dashboards/pulled/hub_overview.merged.json).'); return; }
  const res = safeApply(dashboard, tenant, generated.id);
  console.log(`applied:   ${res.action ?? 'ok'} dashboard ${res.id ?? generated.id}`);
  writeKnown(new Set([...known, ...titlesOf(generated)]));
}

function move() {
  const [below, ...titles] = flags;
  if (!below || !titles.length) die('usage: node scripts/dash.mjs move "<below tile>" "<tile>" ["<tile>" ...]');
  requireEnvironments();
  const ctx = guardTenant();
  const generated = JSON.parse(readFileSync(GENERATED, 'utf8'));
  generated.id = dashboardId(generated.id);
  const tenant = fetchTenant(generated.id);
  let moved;
  try { moved = moveBelow(tenant, below, titles); } catch (e) { die(e.message); }
  console.log(`context:   ${ctx}`);
  console.log(`moved:     ${titles.join(' | ')}  ->  below "${below}"`);
  const res = safeApply(moved, tenant, generated.id);
  console.log(`applied:   ${res.action ?? 'ok'} dashboard ${res.id ?? generated.id}`);
}

function restore() {
  const [file] = flags;
  if (!file || !existsSync(file)) die('usage: node scripts/dash.mjs restore <backup file from dashboards/backups/>');
  const ctx = guardTenant();
  const backup = JSON.parse(readFileSync(file, 'utf8'));
  const id = backup.id;
  const current = fetchTenant(id);
  console.log(`context:   ${ctx}`);
  console.log(`restoring: ${file.replace(root, '')} (was version ${backup.version}) over the live version ${current.version}`);
  const res = safeApply(backup, current, id);
  console.log(`applied:   ${res.action ?? 'ok'} dashboard ${res.id ?? id}`);
}

if (cmd === 'pull' || cmd === 'push') run();
else if (cmd === 'move') move();
else if (cmd === 'restore') restore();
else die('usage: node scripts/dash.mjs pull | push [--dry-run] | move "<below>" "<tile>" ... | restore <backup file>');
