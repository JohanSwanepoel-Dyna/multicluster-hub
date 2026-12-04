# Dynatrace Multi-Cluster Hub: Demonstrator Spec (v4)

Status: draft. API paths, token scopes, Workflow syntax, DQL field names and deep-link URL formats come from general product knowledge and are NOT verified. Claude Code must verify them against current Dynatrace docs first (section 17).

## 1. Goal
A single pane of glass for system health plus one unified problem list across several Dynatrace clusters (a mix of SaaS and Managed). One SaaS tenant is the hub. Every record links back to its source cluster, and every view shows whether each cluster was collected successfully on the last run.

## 2. Design principles
- Store and aggregate in the hub. Never query source clusters live for list or health views.
- Source clusters keep their own topology (Smartscape). The hub holds an inventory snapshot only.
- Every record carries `cluster` and `cluster_type`. Tags are standardised (app, team, env, cost_center) so data joins on business attributes, not entity IDs.
- Curated, rolled-up metrics at 5-minute resolution. Keep cost low.
- Link out to the source cluster for RCA and deep dives. No row without a link.
- Fail gracefully. A missing or broken cluster never stops the others and never looks healthy.
- Workflow is the collector. The app is the optional front end and config UI.

## 3. Architecture
```
 [Managed A] [Managed B] [SaaS C] [SaaS D]      source clusters
      |          |          |         |
      |  Problems / Metrics / Entities API v2
      v          v          v         v
 +---------------------------------------------+
 | HUB: SaaS tenant                            |
 |  Workflow (scheduled collector)             |
 |   1 get_clusters (array)                    |
 |   2 per-cluster fetch (isolated)            |
 |   3 normalise + links                       |
 |   4 ingest + status records                 |
 |  Grail: problems, metrics, inventory, status|
 |  Dashboards / Notebooks (phases 1-4)        |
 |  App (phase 6): UI + cluster management     |
 |  Workflows: ITSM / Slack routing            |
 +---------------------------------------------+
```
Optional: a Python collector as a fallback for private Managed clusters the Workflow cannot reach (no EdgeConnect). It uses the same cluster array shape and the same schema.
Push alternative for problems: Managed problem notification webhook into the hub ingest endpoint (phase 5).

## 4. Workflow design (array-driven)

### Step 1: get_clusters (JavaScript task)
The only place clusters are defined. Adding a cluster means adding one object.
```javascript
export default async function () {
  return {
    clusters: [
      {
        name: "prod-managed-a",
        type: "managed",
        enabled: true,
        api_url: "https://mgd-a.example.com/e/<env_id>/api/v2",
        ui_url:  "https://mgd-a.example.com/e/<env_id>",
        token_ref: "cred_mgd_a",   // credential vault reference, NEVER the token
        link_templates: {
          problem: "{ui_url}/#problems/problemdetails;pid={problem_id}",
          host:    "{ui_url}/#newhosts/hostdetails;id={entity_id}",
          service: "{ui_url}/#services/servicedetails;id={entity_id}"
        },
        overrides: { metrics_interval: "5m", problem_lookback: "2h", thresholds: {} }
      },
      {
        name: "prod-saas-c",
        type: "saas",
        enabled: true,
        api_url: "https://<tenant>.live.dynatrace.com/api/v2",
        ui_url:  "https://<tenant>.apps.dynatrace.com",
        token_ref: "cred_saas_c",
        link_templates: { /* VERIFY current SaaS URL formats */ }
      }
    ]
  };
}
```

### Later tasks
- Run once per cluster using the "run for each item" option over the array.
- Order: fetch_problems, fetch_metrics, fetch_entities, normalise, ingest, write_status.
- `enabled: false` skips the cluster (status `disabled`).
- Optional: load the array from a Grail lookup table or an app setting instead of hard-coding. Keep the object shape unchanged.

### Graceful failure
- Wrap each cluster's fetch in try/catch with a timeout, 1-2 retries and backoff.
- One cluster failing never fails the run.
- Missing credential or token_ref: status `auth_failed` with a clear message, continue.
- Cluster URL missing or malformed: status `config_error`, continue.
- Never write fake or zero data on failure. The hub shows "no data" and a stale-since timestamp so an unreachable cluster cannot look healthy.
- Raise a hub event or notification after N consecutive failures (default 3), not on one blip.

### Tokens and secrets
- Tokens live in the credential vault. The array holds only `token_ref` names.
- Required scopes (verify): problems.read, metrics.read, entities.read.
- No token value may appear in the Workflow definition, logs, status records or ingested data.

### Sharing and packaging
- The `get_clusters` array is the only thing a recipient edits. Put a clear comment block above it.
- Recipients create their own credentials under the referenced `token_ref` names.
- Put setup notes in the Workflow description: scopes, credential names, hub ingest permissions.
- Ship as one bundle: Workflow, DQL files, dashboards and a short README.
- Keep logic generic. Cluster-specific values (URLs, thresholds, link templates) live in the array, not in task code.
- Recipients need Workflow, ingest and credential permissions in their own tenant. Check before the demo.
- Network: Workflows run in SaaS. Private Managed clusters need EdgeConnect or a reachable endpoint.

## 5. Common schema

Problem event (append one record per state change):
- `cluster`, `cluster_type`
- `problem_id`, `display_id`, `title`, `severity_level`, `impact_level`, `status` (OPEN | CLOSED)
- `start_time`, `end_time`, `duration_s`
- `root_cause_entity_id`, `root_cause_entity_name`, `affected_entities[]`
- `management_zones`, `app`, `team`, `env`
- Links: `problem_link`, `root_cause_entity_link`, `affected_entity_links[]` (top N), `cluster_home_link`
- `source_event_ts`, `ingested_ts`
- Dedupe key: cluster + problem_id + status. A "latest state" DQL view resolves current status.

Metric dimensions: `cluster, entity_id, entity_name, app, team, env, entity_link`

Inventory snapshot: `cluster, entity_type, entity_id, name, tags, mz, host_group, relations, entity_link, snapshot_ts`

Collector status record (one per cluster per run): see section 6.

## 6. Cluster status on last run

### Purpose
Show at a glance whether each cluster was collected successfully on the most recent run, so users can trust or discount every other number on the page.

### Data
`run_id, run_ts, cluster, cluster_type, status, http_code, error_message, duration_ms, records_pulled (problems, metrics, entities), job_status (problems, metrics, entities), last_success_ts, consecutive_failures`

Statuses: ok | partial | unreachable | auth_failed | timeout | config_error | disabled
- `partial` means some jobs succeeded and others failed (for example problems ok, metrics timed out). Record a sub-status per job.
- Derived statuses, computed in the view and not written by the collector: `missing` (cluster in the array with no record in the latest run, for example the run crashed first) and `stale` (latest `run_ts` older than 2x the schedule interval).

### Latest-run view
- Latest record per cluster by `run_ts`.
- Include every cluster in the array. Those without a record show `missing` (grey).
- `stale` overrides the recorded status when the run is too old.

### Dashboard tiles
1. Status strip: one tile per cluster, coloured by status (green ok, amber partial or stale, red failure, grey disabled or missing), with a Managed or SaaS badge. The cluster name links to the source cluster.
2. Last-run table: cluster, type, status, per-job status, records pulled, duration, last success (relative time), consecutive failures, error message. Failed rows sort first.
3. Run summary: last run time, run duration, clusters ok / total, next scheduled run.
4. History: status per cluster over the last 24h (heatmap or timeline) to spot flapping.

### App behaviour (phase 6)
- The status strip sits at the top of every page. A non-ok cluster shows a banner: "Data for <cluster> may be stale (last success <time>)".
- Row actions: "Test connection" (app function), "View run log" (link to the Workflow execution), "Open cluster".
- Problem, host and service views show a warning icon on rows from any cluster that is not ok. The data shown is last known, not live.

### Rules
- A failed, missing or stale cluster never reads as healthy in any view. Its health KPIs show "no data".
- Redact tokens and credentials from `error_message`.
- Stale multiplier and consecutive-failure alert count live in config.

## 7. Curated metric set
- Hosts: `hub.host.cpu.usage`, `hub.host.mem.usage`, `hub.host.disk.used_pct`, `hub.host.availability`
- Services: `hub.service.response_time.p90`, `hub.service.failure_rate`, `hub.service.request_count`
- Source keys (verify): builtin:host.cpu.usage, builtin:host.mem.usage, builtin:host.disk.usedPct, builtin:service.response.time, builtin:service.errors.total.rate, builtin:service.requestCount.total
- Roll up per service and per host group. No per-process or per-key-request metrics.
- 5-minute interval. Log series count per run and cap cardinality.

## 8. Smartscape and topology
- Do not merge Smartscape across clusters. Entity IDs are cluster-scoped, and Managed (classic) and Gen3 SaaS use different entity models.
- The hub holds a periodic inventory snapshot (hourly or daily) of HOST, SERVICE, PROCESS_GROUP and KUBERNETES_CLUSTER with tags, management zones and key relationships.
- Join on standard tags (app, team, env, cost_center, host_group).
- Link out to the source cluster for topology and RCA.

## 9. Deep-link requirements
- Links are generated in the normalise task from `link_templates`. Dashboards and the app never build URLs.
- Templates live in the cluster array, so formats can change without code changes.
- Managed and classic SaaS use hash-routed UI URLs. Gen3 SaaS uses apps and intents. VERIFY both.
- Open links in a new tab. Show a Managed or SaaS badge per row.
- Users need access to the target cluster. Tooltip: "Requires access to <cluster>". No proxying or embedding.
- If no template matches an entity type, show plain text plus the cluster home link.

## 10. Views (DQL over hub data)
1. Unified problem list: title links to the source problem, root cause link, cluster link and badge. Sort by severity, cluster, app, age.
2. Cluster health scorecard: per cluster open problems, % healthy hosts, service failure rate, last-run status. Cluster name and each KPI drill to the source cluster.
3. Trends: problems opened and closed per day per cluster, MTTR by cluster and app.
4. Top impacted apps and teams across clusters.
5. Inventory coverage and tag hygiene: counts by cluster and type, entities missing standard tags.
6. Cluster status (last run) and collector health: section 6 tiles.
7. Host health list: host (link), cluster (link) and badge, host group, app, team, env, CPU, memory, disk, availability, open problems (count, linked). Sort by availability then CPU.
8. Service health list: service (link), cluster (link) and badge, app, team, env, p90, failure rate, request count, open problems (linked). Sort by failure rate then p90.
9. Entity detail drawer: 24h trend, related problems, tags and relations, "Open in <cluster>" button.

Rules for 7 and 8:
- Join metrics to inventory on cluster + entity_id.
- The same logical service in two clusters shows as two rows. Optional grouping by app + env.
- Inventory entities with no recent metrics show "no data", never healthy.
- Thresholds (for example CPU > 90%, failure rate > 2%) come from config, not DQL.
- Scorecard KPIs drill into views 7 and 8 pre-filtered by cluster.

## 11. Workflow, dashboards or app
- Workflow (collector): runs on schedule with nobody logged in, easy to share, built-in run history.
- Dashboards: fastest for the demo, limited interactivity, no settings UI.
- App (phase 6): unified list, drawers, filters, badges, a cluster-management form (add or edit clusters without editing JSON), a "test connection" function and the status strip on every page. Store the array in Grail or app settings and have the Workflow read it. The Workflow and data model do not change.

## 12. Mock mode
- Synthetic data for 4+ clusters (2 Managed, 2 SaaS) so the demo works without real tokens.
- One mock cluster per status: ok, partial, unreachable, auth_failed, timeout, config_error, disabled, plus a stale and a missing case.
- Mock links use `https://mock-<name>.example.com`.

## 13. Constraints and risks
- Network reach from SaaS to private Managed clusters (EdgeConnect, reachable endpoint, or Python fallback).
- Secrets only in the vault.
- Metric ingest is the main cost driver. Keep the set small.
- If Managed is migrating to SaaS, treat Managed-sourced data as temporary and keep the build thin.

## 14. Build phases
1. Mock data, schema, link generation, ingest into the hub, status records.
2. Problem polling, unified problem list, scorecard, cluster status (last run) view.
3. Curated metrics, host and service views (7, 8).
4. Inventory snapshot, tag hygiene, drawer (9), tag joins.
5. ITSM or Slack routing Workflow (with source-cluster links in the message), failure alerting, optional push webhook.
6. Optional: AppEngine app with cluster-management UI and status strip.

## 15. Acceptance tests
1. Adding or removing an array entry changes which clusters are polled, with no other edits.
2. `enabled: false` skips the cluster with status `disabled`.
3. A bad token, bad URL or missing credential on one cluster yields an error status and the other clusters still ingest.
4. A failed cluster writes no data and shows "no data" and stale-since, never healthy.
5. Repeated failures (N in a row) raise one alert.
6. After a run, every cluster in the array has exactly one entry in the latest-run view.
7. A cluster the run never reached shows `missing`.
8. If the Workflow stops running, all clusters flip to `stale` within 2x the interval.
9. A partial failure shows `partial` with the failing job named.
10. The status strip and the scorecard agree on cluster status.
11. Every problem, host and service row has a working link for Managed, SaaS and mock clusters.
12. A problem with no root cause entity still renders, with an empty root cause link.
13. Open-problem counts per host and service match the unified problem list.
14. Filtering by app, team or env returns the same set across clusters.
15. A host that stopped reporting shows "no data".
16. Thresholds and link templates change in config with no code changes.
17. No token or credential appears in the Workflow, logs, status records or ingested data.
18. URL building unit tests, including encoding of IDs.

## 16. Out of scope
Merged Smartscape or topology, live cross-cluster queries, per-process metrics, full config sync.

## 17. Verify first (Claude Code)
- Hub ingest endpoints and token or OAuth scopes for events, bizevents and metrics.
- Workflow syntax: JavaScript task output, run-for-each over an array, credential vault access from HTTP and JS tasks, error handling and retries.
- Whether SaaS sources are best read via Problems API v2 or Grail DQL.
- Managed base URL format (https://{domain}/e/{env_id}/api/v2) and scopes.
- Current deep-link URL formats for Managed and Gen3 SaaS.
- Problem update semantics: append plus latest-state view (recommended) or upsert.
- Whether the Workflow can call private Managed clusters (EdgeConnect).
- How to link from the status view to a Workflow execution.
