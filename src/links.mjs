// Deep-link builder. Templates live in the cluster array (spec section 9).
// Template placeholders: {ui_url} (inserted raw, trailing slashes trimmed) and any
// other {name} (URI-encoded). A missing variable yields null, never a broken URL.

export function buildLink(template, vars) {
  if (!template) return null;
  let missing = false;
  const out = template.replace(/\{(\w+)\}/g, (_, key) => {
    const v = vars[key];
    if (v === undefined || v === null || v === '') {
      missing = true;
      return '';
    }
    return key === 'ui_url' ? String(v).replace(/\/+$/, '') : encodeURIComponent(String(v));
  });
  return missing ? null : out;
}

// kind: 'problem' | 'host' | 'service' | ...
// Returns { url, fallback }. With no matching template or id, falls back to the
// cluster home link (spec: plain text plus cluster home link).
export function linkFor(cluster, kind, ids = {}) {
  const vars = { ui_url: cluster.ui_url, ...ids };
  const url = buildLink(cluster.link_templates?.[kind], vars);
  if (url) return { url, fallback: false };
  return { url: homeLink(cluster), fallback: true };
}

// The Gen3 synthetic app names HTTP monitors HTTP_MONITOR-<hex>; the classic entities API says HTTP_CHECK-<hex>.
export const gen3MonitorId = (id) => String(id).replace(/^HTTP_CHECK-/, 'HTTP_MONITOR-');

export function homeLink(cluster) {
  return cluster.ui_url ? String(cluster.ui_url).replace(/\/+$/, '') : null;
}
