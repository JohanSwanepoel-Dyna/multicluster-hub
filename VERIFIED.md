# Section 17 verification log (2026-12-04)

Legend: VERIFIED (docs or live tenant), PARTIAL, OPEN.

| # | Item | Status | Finding |
|---|---|---|---|
| 1 | Hub ingest endpoints and scopes | VERIFIED (docs) | Bizevents: `POST /api/v2/bizevents/ingest`; platform token/OAuth scope `openpipeline:bizevents:ingest` (legacy `storage:events:write`). Generic events: `POST /platform/ingest/v1/events`, scope `openpipeline:events:ingest` (classic token: `openpipeline.events`). No `events.bizevents` path exists. Metrics ingest scope still to confirm. |
| 2a | HTTP task syntax | VERIFIED (live) | Action `dynatrace.automations:http-function`; input `url, method, headers, payload, failOnResponseCodes: "400-599"`. Jinja `{{ result("task") }}`. Seen in tenant workflow "Astroshop - Order Shipped". |
| 2b | Credential vault | VERIFIED (docs) | HTTP action can use vault Basic/Token credentials. JS tasks use `credentialVaultEntriesClient` from `@dynatrace-sdk/client-credential-vault`. Needs `credential-vault:entries:read`, and the credential must allow access without app context. Do not put the token in task results. |
| 2c | Run-for-each | VERIFIED (live) | Task field `withItems: "pod in {{ result(\"prepare_patch\") }}"` plus `concurrency`. Seen in tenant workflow "Auto-Annotate K8s Pods". Item is `{{ _.pod }}`. |
| 2d | Retry, limits | PARTIAL | Retry is a task option. JS runtime timeout is 120 s and is fixed. Per-cluster fetches must fit in 120 s. Exact retry field names to capture from a live workflow. |
| 3 | SaaS source: Problems API v2 vs DQL | OPEN | Not yet decided. |
| 4 | Managed base URL and scope | PARTIAL | `problems.read` confirmed. `https://{domain}/e/{env_id}/api/v2` consistent with AGENTS.md demo URLs. |
| 5 | Deep-link formats | OPEN | Must test against a real Managed cluster and a real SaaS tenant. |
| 6 | Append plus latest-state | OPEN | Decide at schema build. Bizevents are append-only, so append is the natural fit. |
| 7 | EdgeConnect to private Managed | OPEN | Docs search returned nothing. The Managed environment used for the demo was reachable from the public internet, so this was not a blocker. |
| 8 | Link from status view to Workflow execution | OPEN | Likely `/ui/apps/dynatrace.automations/executions/{id}`; confirm. |

## Decisions
- 2026-12-04: no credential vault for now. Cluster tokens are plain workflow variables, to keep the demo simple.
  - This overrides spec section 4 ("Tokens and secrets") and acceptance test 17 for the demo only.
  - `token_ref` in the cluster array now names a workflow variable, not a vault entry. Array shape is unchanged, so switching back to the vault later is a one-task change.
  - Mitigations: use read-only, minimum-scope tokens (problems.read, metrics.read, entities.read) and keep the workflow private. Never log tokens or write them to status records or `error_message`.
  - Commit no real token values to the files in `federation/`.

## Real clusters
- Managed (real source): base `https://<host>/e/<environment-id>` (api: `/api/v2`).
  - Public: unauthenticated `GET /api/v2/problems` returns 401 in 0.5 s, so the API is reachable from the internet. No EdgeConnect needed (item 7 resolved for this cluster).
  - Token needed: scopes `problems.read`, `metrics.read`, `entities.read`. Create at `<base>/ui/personal-access-tokens/create`.
- SaaS (real source): a tenant separate from the hub.
  - UI: `https://<tenant>.apps.dynatrace.com`. Problems app lives at `/ui/apps/dynatrace.davis.problems/` (confirms the root of the Gen3 problem link template; the per-problem path is still to verify).
  - API: both `https://<tenant>.live.dynatrace.com/api/v2/problems` and `https://<tenant>.apps.dynatrace.com/platform/classic/environment-api/v2/problems` answer 401 without credentials, so both are reachable. Classic `live` host with an API token (`problems.read`) matches the Managed code path, so use that.

## Synthetic monitors (verified 2026-12-04 with scripts/probe.mjs on both real clusters)
- Entities: `GET /entities?entitySelector=type("HTTP_CHECK")` returns monitors on both clusters (Managed 1, SaaS 4). `SYNTHETIC_TEST` (browser) returns 0 on both; the collector handles it anyway.
- Metric: `builtin:synthetic.http.availability.location.total:splitBy("dt.entity.http_check"):avg` with `from=now-1h&resolution=Inf` works on Managed and SaaS (one value per monitor). Metric-key listing by wildcard returned nothing, but querying works.
- Hub tenant: 0 problems and 0 events in 30 days, no host or service entities, no metrics. Its API host answers 401 unauthenticated, so it is reachable like any other cluster.
- Managed MCP server (`dt-managed-demo`) reports its environment invalid; not used.

## Security and Kubernetes (probed 2026-12-04 with scripts/probe-security.mjs)
- Managed: `GET /securityProblems?securityProblemSelector=status("OPEN")&pageSize=500&fields=+riskAssessment` returns all 354 in one page; fields include riskAssessment.riskLevel (CRITICAL, HIGH, MEDIUM, LOW, NONE) and riskScore, muted, technology, packageName, cveIds.
- SaaS source: same call returns HTTP 403 "Token is missing required scope: securityProblems.read".
- Kubernetes: `type("KUBERNETES_CLUSTER")` Managed 2 (aks-demo-live-x86, aks-demo-live-arm), SaaS 2 (dev-rancher-k8s, kubevirt-test); nodes 8 and 2. Cluster metrics under `builtin:cloud.kubernetes.cluster.*`.
- Davis problem delivery: Events API v2 per the docs (CUSTOM_ALERT, optional entitySelector, timeout up to 360 min, same payload refreshes, closes on timeout, no documented explicit close). Not yet tested on the tenant.

## Spec corrections so far
- Section 4: JS task cannot exceed 120 s. Keep each per-cluster task small.
- Section 17.1: use `/api/v2/bizevents/ingest`, not a bizevents path under `/platform/ingest`.

## Tenant notes
- dtctl is at `/opt/homebrew/bin/dtctl` (not on shell PATH), the active context is the hub tenant's.
- Raw workflow dump saved in `research/workflows.json`.

Sources: docs.dynatrace.com pages for the HTTP request action, Run JavaScript action, bizevents ingest API and Problems API v2.
