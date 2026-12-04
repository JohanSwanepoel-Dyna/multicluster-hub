// Shared dtctl helpers for the scripts. dtctl is always called ONE call at a time (sequentially): two processes
// refreshing the login at once invalidate the refresh token and the user has to log in again.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';

export const DTCTL = process.env.DTCTL || (existsSync('/opt/homebrew/bin/dtctl') ? '/opt/homebrew/bin/dtctl' : 'dtctl');

export function dtctl(args, die) {
  try {
    return execFileSync(DTCTL, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  } catch (e) {
    const out = `${e.stdout ?? ''}${e.stderr ?? ''}`;
    if (/invalid_grant|refresh token/i.test(out)) die('dtctl login expired. Run: dtctl auth login (then retry; never run dtctl in parallel)');
    die(`dtctl ${args[0]} ${args[1] ?? ''} failed: ${out.split('\n').find((l) => l.trim()) ?? e.message}`);
  }
}

export const parseJson = (s) => { const j = JSON.parse(s); return j.result ?? j; };

// The active dtctl context must be the hub tenant (HUB_TENANT in .env); a push to another tenant is refused.
export function guardTenant(tenant, die) {
  const ctxs = parseJson(dtctl(['config', 'get-contexts', '-o', 'json'], die));
  const cur = ctxs.find((c) => c.Current === '*');
  if (!cur) die('no active dtctl context');
  if (!String(cur.Environment).includes(tenant)) {
    die(`active dtctl context "${cur.Name}" is ${cur.Environment}, not the hub tenant (${tenant}). Select the hub's context: dtctl ctx <context name>`);
  }
  return cur.Name;
}
