// The hub's own objects, found by their exact title. HUB_WORKFLOW_ID and HUB_DASHBOARD_ID in .env are OPTIONAL pins:
// without them the scripts look the objects up by title, and bootstrap never creates one that already exists.
import { dtctl, parseJson } from './dtctl.mjs';

export const WORKFLOW_TITLE = 'Multi-cluster hub: collector';
export const DASHBOARD_NAME = 'Multi-cluster hub: overview';

// Exactly one item must match, and only on the exact value (no case folding, no partial match).
export function pickUnique(items, field, value) {
  const hits = (Array.isArray(items) ? items : []).filter((x) => typeof x?.[field] === 'string' && x[field] === value);
  if (hits.length === 1) return { id: hits[0].id };
  return { error: hits.length === 0 ? 'none' : 'many', count: hits.length };
}

export const findWorkflow = (die) => pickUnique(parseJson(dtctl(['get', 'workflows', '-o', 'json'], die)), 'title', WORKFLOW_TITLE);
export const findDashboard = (die) => pickUnique(parseJson(dtctl(['get', 'dashboards', '-o', 'json'], die)), 'name', DASHBOARD_NAME);

// A pinned id wins. Otherwise look the object up by title. Returns { id, how } or { error, count }.
export function resolveId(pinned, find, die) {
  if (pinned) return { id: pinned, how: 'pinned in .env' };
  const r = find(die);
  return r.id ? { id: r.id, how: 'found by its title' } : r;
}
