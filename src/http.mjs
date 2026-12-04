// HTTP helpers shared by every collector job: timeout, retry, paging and error classification.
// Never puts a token in a message.

export class CollectError extends Error {
  constructor(status, message, httpCode = null) {
    super(message);
    this.hubStatus = status; // unreachable | auth_failed | timeout | config_error
    this.httpCode = httpCode;
  }
}

export function validApiUrl(u) {
  try {
    const p = new URL(u);
    return p.protocol === 'https:' || p.protocol === 'http:';
  } catch {
    return false;
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Any thrown value -> a CollectError class. Used by the runner for jobs that throw plain errors
// (for example the local DQL runner).
export function classifyError(e) {
  if (e instanceof CollectError) return e;
  const m = String(e?.message ?? e);
  if (e?.name === 'AbortError' || /time.?out|timed out/i.test(m)) return new CollectError('timeout', m);
  if (/permission|scope|forbidden|unauthori[sz]ed|403/i.test(m)) return new CollectError('auth_failed', m);
  return new CollectError('unreachable', m);
}

// Same error, with the failing step named ("metrics: ...") but the class and http code kept.
export function withContext(e, prefix) {
  const c = classifyError(e);
  return new CollectError(c.hubStatus, `${prefix}: ${c.message}`, c.httpCode);
}

// GET json with timeout and retry.
export async function getJson(url, token, { fetchFn, timeoutMs = 20000, retries = 1, backoffMs = 500 }) {
  let last;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await fetchFn(url, {
        headers: { Authorization: `Api-Token ${token}`, Accept: 'application/json' },
        signal: ctl.signal,
      });
      if (res.status === 401 || res.status === 403) {
        throw new CollectError('auth_failed', `HTTP ${res.status} from cluster (check token and scopes)`, res.status);
      }
      if (res.status === 404 || res.status === 400) {
        throw new CollectError('config_error', `HTTP ${res.status} from ${new URL(url).pathname} (check api_url)`, res.status);
      }
      if (!res.ok) throw new CollectError('unreachable', `HTTP ${res.status} from cluster`, res.status);
      return await res.json();
    } catch (e) {
      if (e instanceof CollectError) {
        last = e;
        if (e.hubStatus !== 'unreachable') throw e; // retrying auth/config errors is pointless
      } else if (e?.name === 'AbortError') {
        last = new CollectError('timeout', `request timed out after ${timeoutMs}ms`);
      } else {
        last = new CollectError('unreachable', `network error: ${e?.cause?.code ?? e?.message ?? 'unknown'}`);
      }
    } finally {
      clearTimeout(timer);
    }
    if (attempt < retries) await sleep(backoffMs * (attempt + 1));
  }
  throw last;
}

export const MAX_PAGES = 5;

// Follows nextPageKey (a follow-up request carries only the page key).
export async function fetchPaged(base, firstPath, listKey, token, ctx) {
  let url = `${base}${firstPath}`;
  const out = [];
  for (let page = 0; page < MAX_PAGES && url; page++) {
    const body = await getJson(url, token, ctx);
    out.push(...(body[listKey] ?? []));
    url = body.nextPageKey ? `${base}${firstPath.split('?')[0]}?nextPageKey=${encodeURIComponent(body.nextPageKey)}` : null;
  }
  return out;
}
