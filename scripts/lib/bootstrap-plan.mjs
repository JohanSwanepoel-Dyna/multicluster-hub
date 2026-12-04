// What bootstrap can tell from the configuration alone (pure, so it is unit-tested without a tenant). Whether the
// workflow and dashboard already exist is NOT decided here: that is asked of the tenant (see hubobjects.mjs).
//   clusters: the parsed environments
//   hasToken: (key) => boolean, true when .env or the process environment holds a non-empty value
export function planBootstrap({ clusters, hasToken }) {
  const viaApi = clusters.filter((c) => !c.self && c.enabled !== false);
  return {
    // environments that would report auth_failed until their token is added
    missingTokens: viaApi.filter((c) => !hasToken(c.token_ref)).map((c) => ({ name: c.name, key: c.token_ref })),
    // hosts the hub must be allowed to call (Settings > allowed outbound connections)
    outboundHosts: [...new Set(viaApi.map((c) => new URL(c.api_url).hostname))].sort(),
    environments: clusters.length,
  };
}
