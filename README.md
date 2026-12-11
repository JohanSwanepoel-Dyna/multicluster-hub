# Multi-cluster hub

One dashboard for the health of several Dynatrace environments (Managed and SaaS), collected into a single SaaS tenant, the **hub**.

It answers three questions at a glance, for every environment you connect:

1. **Is the environment being collected, and can I trust the numbers?** (collection status, alerts)
2. **What is wrong?** (problems, security findings, synthetic monitors, hosts, services, Kubernetes)
3. **Where do I click to fix it?** (every row links back to the source environment)

> Status: working demonstrator. Two real environments plus the hub itself are collected every 15 minutes. A Dynatrace app, the **Control Tower**, reads the data (see [The app](#the-app-control-tower)); it runs in development and is not deployed yet.
> The spec it grew from is `dynatrace_multicluster_hub_spec_v4.md`; what was checked against reality is in `VERIFIED.md`.

---

## The idea in one picture

```
   SOURCE ENVIRONMENTS                    HUB TENANT (SaaS)
  ┌──────────────────┐        ┌──────────────────────────────────────────────────────┐
  │ Managed cluster  │  REST  │  Workflow, every 15 min                              │
  │  (API token)     ├───────▶│                                                      │
  ├──────────────────┤  API   │   get_clusters ─┬─▶ collect_problems  ──┐            │
  │ SaaS tenant      ├───────▶│                 ├─▶ collect_synthetic ──┤            │
  │  (API token)     │        │                 ├─▶ collect_hosts     ──┼─▶ write_   │
  ├──────────────────┤  DQL   │                 ├─▶ collect_services  ──┤   status   │
  │ The hub itself   ├───────▶│                 ├─▶ collect_security  ──┤     │      │
  │  (no token)      │        │                 └─▶ collect_kubernetes──┘     │      │
  └──────────────────┘        └───────────────────┬───────────────────────────┼──────┘
                                                  ▼                           ▼
                                   Grail: business events `hub.*`     alert after 3 failed
                                                  │                   runs ──▶ Davis problem
                                                  ▼
                                   DQL views (latest state, joins, "no data" rules)
                                                  │
                                                  ▼
                                   Dashboard: Overview · Problem View · Service Details · Sync Details
```

**Design rules that shape everything below**

| Rule | What it means in practice |
|---|---|
| **Store in the hub, never query live** | Views read collected data. A slow or broken source cannot make the dashboard slow. |
| **No data is never "healthy"** | A failed, stale or empty source shows "no data" (grey), never a green zero. |
| **One failure never stops the rest** | Each data type and each environment is collected in isolation. |
| **Jobs are independent** | The collectors run in parallel and do not wait for or depend on each other. Anything that combines their data is joined later, in the views. |
| **Every record links back** | Each row carries a link to its source environment. |
| **No hidden state** | Counting failures and "is an alert already firing" are answered from the hub's own history. |

---

## How it works

### The architecture

![How the data flows: source environments feed six parallel collectors in a workflow in the hub; records go to Grail as business events, DQL views read them and the dashboard reads the views; write_status raises alerts and a Davis problem.](docs/diagrams/architecture.svg)

### One run, step by step

![One run: a schedule triggers get_clusters, six collectors run in parallel, then write_status combines their results into a status per environment, alert events and a Davis problem.](docs/diagrams/one-run.svg)

Each collector task handles **one data type for all environments**. Inside a task, environments run in parallel with a 20 second timeout and one retry. `write_status` waits for all collectors, **even failed ones**, and treats a task that returned nothing as a failed job, never as a pass.

### Status and alerts

![Status and alerts. Left: how an environment's status is decided (disabled, ok, partial, or the failure class). Right: the alert states clear, failing, firing and resolved, with one alert per outage.](docs/diagrams/status-and-alerts.svg)

**Left half:** an environment's status. On top of that, the **views** add two states the collector cannot write: **missing** (an environment in the list with no record in the latest run) and **stale** (latest record older than twice the schedule, 30 minutes).

**Right half:** the alert. Only a failure class counts toward the streak. `ok` and `partial` both mean the environment answered, so they end it. The Davis problem stays open because the same event is re-sent every run, and it closes by itself within about 30 minutes of recovery.

---

## Reading the dashboard

The dashboard is **Multi-cluster hub: overview**. It has an always-visible overview and three collapsible groups.

| Section | What is in it |
|---|---|
| **Overview** (always visible) | Run summary, status strip, the **cluster health scorecard** (one row per environment: status, alert, problems, vulnerabilities, hosts, Kubernetes, services, synthetic), synthetic honeycombs, Kubernetes honeycombs, security findings. |
| **Problem View** | Open problems by application, by category and by age, and the unified problem list. |
| **Service Details** | Kubernetes overview and issues, worst vulnerabilities, host health, service health. |
| **Sync Details** | The last collection run per environment and 24 hours of collection history: *can I trust the rest?* |

### What the colours mean

| Where | State | Meaning |
|---|---|---|
| Environment status | `ok` | Every job that ran succeeded. |
| | `partial` | The environment answered, but a job failed. The failing job is named. |
| | `unreachable` `auth_failed` `timeout` `config_error` | Nothing could be collected. No data is written, so the numbers show "no data". |
| | `disabled` · `missing` · `stale` | Switched off · never reached by the last run · last run too old. |
| Host / service / monitor | `healthy` · `degraded` · `failed` | Judged against thresholds in config (CPU, memory and disk 90%, service failure 2% / 50%, availability 99% / 50%). An open problem on it also degrades it. |
| | `no_data` | No recent metric, or the collection is stale. **Never** shown as healthy. |
| Kubernetes cluster | `healthy` · `degraded` · `failed` | **Is it up and working?** Reporting now, nodes up, no availability problem. `degraded` = some nodes down. `failed` = not reporting, an availability problem on it, or all nodes down. |

### The scorecard

One row per environment. **Status**, **alert** and **consecutive failures** are coloured cells (green, amber, red, grey). Every KPI cell starts with a dot, then the numbers:

| Dot | Meaning |
|---|---|
| 🟢 | Fine. |
| 🟠 | Needs attention: recent problems, high vulnerabilities, degraded hosts or services, recent Kubernetes issues. |
| 🔴 | Failing: critical vulnerabilities, failed hosts or services, a Kubernetes cluster down, a failed monitor. |
| 🔵 | Chronic only: problems exist, but all are older than 7 days. |
| (no dot) `no data` / `none` | Nothing collected (failed or stale source) / nothing of that kind exists. |

The dot is a prefix, not a cell colour, because values such as "16 / 31" cannot be thresholded by the dashboard. If you would rather have coloured cells for the plain numbers, those columns can be made numeric, at the cost of the "no data" text.

### Kubernetes shows two separate things on purpose

A cluster can be perfectly healthy and still host a workload that is crash-looping. Mixing the two made every cluster look unhealthy, so they are kept apart, like the native Kubernetes overview:

1. **Up and working** is the honeycomb colour. It is only about the cluster and its nodes.
2. **Issues related to it** are separate numbers and a list: affected workloads and nodes, counted once each (a workload with three alerts counts as one), split into **recent** (under 7 days) and **chronic** (older). They never change the colour.

### Security findings

Per environment: open runtime vulnerabilities by risk level (critical, high, medium, low), muted findings counted separately and left out, plus the worst 300 per environment with CVE ids and the package. The summary record always carries the true counts, so a list shorter than the open total is known to be partial. A cluster whose token cannot read security problems shows "no data", not zero.

---

## The app (Control Tower)

A Dynatrace AppEngine app in `app/hub-app/` that reads the business events and answers "how healthy is my estate, and what needs attention?" across every environment. It changes nothing in the collector's data model; it only reads.

### What it shows

One page, **Control Tower**, with a filter sidebar on the left and tabs on the right.

| Part | What it is |
|---|---|
| **Top tiles** | Environments reporting (and which went dark and why), then hosts, services, Kubernetes clusters and synthetic monitors as "x of y healthy" with a proportional bar, then open problems and critical vulnerabilities. Each tile opens its tab. |
| **Environments** | One card per environment: state, how fresh the data is, the top ranked item as a sentence, and six chips (problems, vulnerabilities, hosts, services, Kubernetes, monitors) with bars. With more than 8 environments it becomes a dense heatmap. |
| **Needs attention** | A ranked list (see below). Select an item for the entities behind it; "Why?" shows how the score is made. |
| **Open problems** | Every open problem with severity, type, application, age and a link to the source. |
| **Hosts, Services** | Every entity, worst state first, with its numbers (CPU, memory, disk; failure rate, p90, requests) and application. |
| **Synthetic** | Monitors as a honeycomb of tiles grouped by environment, or as a table. |
| **Vulnerabilities** | Grouped by package, by CVE, or as a plain list; sortable, severity first. Shows how many environments and CVEs each package touches. |
| **Scorecard** | One row per environment with the same numbers as the dashboard scorecard. |
| **Filters** | Environment, severity, problem type, application, and when a problem started (all, 24 hours, 7 days, 30 days). They live in the URL, so a view can be shared. Environment narrows everything; application also narrows hosts and services; the others narrow problems only. |

### Rules it keeps

- **The list of environments comes from the data**, from the distinct `cluster` values in `hub.cluster.status`. Nothing in the app names an environment or assumes a count.
- **No data is never healthy.** An environment whose last run is older than 30 minutes, or whose status is a failure class, is *dark*: its numbers read `no data`, never zero, and the first tile names it. A failed collection job blanks only its own numbers.
- **Only environments that are still collected are listed:** one whose newest status record is more than 2 hours older than the newest run of all is treated as removed. A real environment that fails keeps being written every run, so it stays visible. If the whole collector stops, every environment shows as stale rather than disappearing.
- **Chronic means older than 7 days** and is moved to "Known issues".
- **Wording:** hosts and services are *flagged* (the collector marked them degraded or failed against thresholds). Colour is only ever used with a marker (✕ ▲ ● ◌) and a word.

### The ranking

`score = min(100, base(kind) x recency + reach)`, a pure function in `ui/app/logic/model.ts` (`rank`) with tests. One item per environment, type and severity, so a workload with three alerts is one item.

| Kind | Base | Kind | Base |
|---|---|---|---|
| Environment dark | 100 | Performance problem | 60 |
| Kubernetes cluster not reporting | 90 | Resource problem | 55 |
| Critical vulnerabilities | 85 | High vulnerabilities | 50 |
| Availability problem | 80 | Other problem | 45 |
| Error problem, failed monitor | 75 | Degraded host or service | 40 |
| Failed host or service | 70 | | |

Recency: x1.0 under 24 hours, x0.9 under 7 days, x0.35 chronic. Reach: +2 per doubling of affected items, capped at +10. The numbers are a proposal; change `BASE` in `model.ts` and the tests that name scores.

### Run it

You need Node 24 (the docs say 24; the CLI recommends a newer one) and a login to the hub tenant.

```bash
cd app/hub-app
npm install
npx dt-app dev --environment-url https://<hub tenant apps URL>/    # opens the app against the hub's data
node --test test/*.test.ts                                          # 22 tests, no tenant needed
npm run lint && npm run build
```

`app.config.json` holds a placeholder `environmentUrl`, so the real tenant never enters the repository; pass it with `--environment-url` (or `DT_APP_ENVIRONMENT_URL`, per the toolkit docs). Deploying is `npm run deploy` with the same URL; the toolkit requires the version in `app.config.json` to be raised for every redeploy. **Not deployed yet.**

### Scopes

Declared in `app.config.json`, the least needed to read business events. An app's access is the intersection of these and the viewer's own permissions, so everyone who uses it needs read access to the business events.

| Scope | Why |
|---|---|
| `storage:bizevents:read` | `fetch bizevents` (the missing scope was named by a failed query) |
| `storage:buckets:read` | read the bucket that holds them |

### Add a screen or a kind of data

1. Add the DQL to `ui/app/logic/queries.ts`. Reuse the rules of the dashboard views: latest record per entity, a stale record reads `no_data`.
2. Map the records in `ui/app/logic/mapRows.ts` (missing values become `null`, never invented).
3. Put the rule in `ui/app/logic/model.ts` as a pure function and test it in `test/model.test.ts`.
4. Run the query in `ui/app/useHubData.ts`, add a component under `ui/app/components/`, and add a `<Tab>` and its entry in the `TABS` list in `ui/app/pages/Home.tsx`.

A new collector job (see "Add another kind of data") needs steps 1 to 4 to show up.

### Links back to the source

Every row links to the source environment. Which links are entity-specific:

| Link | Status |
|---|---|
| SaaS host | given as a working URL |
| Managed service, Managed monitor, SaaS monitor | given as working URLs. The SaaS monitor uses `HTTP_MONITOR-<hex>`; the collector derives it from the classic `HTTP_CHECK-<hex>` id, **assuming the hex part is the same** |
| Vulnerabilities (both types) | given as working URLs, but they open the environment's vulnerability list, not one finding |
| Problems, Managed host, SaaS service | best guesses (`config/links.mjs`), not verified |
| Kubernetes | the environment home |

The app labels a link **Environment** when it only reaches the environment home, and **Open** when it reaches the entity.

### Not done yet

- A **Collection** tab with per-job health (the collector writes it; the dashboard's Sync Details shows it).
- The connect-an-environment wizard, snooze, and trends over time.
- Per-host and per-service open problem counts (the dashboard has them; the collector stores affected entities as JSON text, so it needs a join).
- A decision on how long an environment that stopped being collected should stay visible (today 2 hours).

---

## Business events (the data model)

Everything is stored as business events with `event.provider = multicluster-hub`. Each record carries `cluster` and `cluster_type`, and a link back to the source.

| Event type | One record per | Written by |
|---|---|---|
| `hub.problem` | problem state seen in a run | `collect_problems` |
| `hub.synthetic` | synthetic monitor | `collect_synthetic` |
| `hub.host` | host, with last-hour CPU, memory, disk, availability | `collect_hosts` |
| `hub.service` | service, with p90, failure rate, request count | `collect_services` |
| `hub.security` | environment (counts by risk level) | `collect_security` |
| `hub.vulnerability` | the 300 worst findings per environment (by risk score) | `collect_security` |
| `hub.k8s` | Kubernetes cluster | `collect_kubernetes` |
| `hub.k8s_node` | Kubernetes node | `collect_kubernetes` |
| `hub.cluster.status` | environment per run | `write_status` |
| `hub.alert` | alert firing or resolved | `write_status` |

Views take the **latest record** per entity and apply the freshness rule. Records are re-written every run: about 175 per run for three environments (mostly services and vulnerabilities), roughly 17,000 a day on the 15-minute schedule. The views take the latest and de-duplicate.

---

## Deploying it (including the tokens)

**You need:** Node 22; [`dtctl`](https://github.com/dynatrace-oss/dtctl) logged in to the hub tenant (`dtctl auth login`, then select the hub's context); permission in the hub to create workflows and dashboards and to ingest business events; and the API host of every source environment on the hub's allowed outbound connections.

**Everything specific to your setup lives in `.env`** (git-ignored): which environments to collect from, their addresses, their tokens, and the hub tenant. The repository itself holds no environment names, hosts or ids, which is what lets it be public. `.env.example` shows the format.

1. **Create the tokens.** One read-only API token per source environment, with the scopes `problems.read`, `metrics.read`, `entities.read` and `securityProblems.read`. The hub's own environment needs none.
2. **Describe your setup in `.env`.** `cp .env.example .env`, then fill in `HUB_TENANT`, the list `ENVIRONMENTS`, one block per environment (name, type, API URL, UI URL; the hub's own environment is marked `SELF=true` and has no API URL) and a `TOKEN_<ID>=` line for each environment that has one. The loader checks all of it and names any problem by its key, never by its value. Never commit `.env` and never paste a token into a chat or a tracked file.
3. **Preview.** `node scripts/bootstrap.mjs --dry-run` shows the environments it read, which tokens are missing, whether the workflow and dashboard already exist in the tenant, and what it would create. It changes nothing.
4. **Deploy.** `node scripts/bootstrap.mjs`. It creates the workflow and the dashboard if they do not exist (never a second copy), injects the tokens into every collector task, **reads the workflow back and fails if any placeholder is left**, and pins the new ids in `.env`. It is safe to run again.
5. **Allow the outbound connections.** Bootstrap prints the hosts to add to the tenant's allowed outbound connections.
6. **Run it once and check.** `dtctl exec workflow <workflow id> --wait`, then open **Sync Details** on the dashboard: every environment should read `ok`. `auth_failed` means a token is missing, wrong or lacks a scope; `unreachable` with "host not in allowlist" means the outbound connection is missing.
7. **Schedule.** It runs every 15 minutes (`schedule_active` in `config/settings.mjs`); every push keeps that setting.

**Routine changes afterwards:** edit `.env`, then `node scripts/wf.mjs push` (workflow and tokens) or `node scripts/dash.mjs push` (dashboard).

**The ids in `.env` are optional.** `HUB_WORKFLOW_ID` and `HUB_DASHBOARD_ID` only pin the exact objects. When they are empty the scripts find them by their exact title (`Multi-cluster hub: collector` and `Multi-cluster hub: overview`), and bootstrap fills them in when it creates something. If two objects share a title, the script stops and asks you to pin one. Pinning also protects against someone renaming the object in the UI.

**Changing or rotating a token:** edit `.env` and push again. A token that is not in `.env` is kept from the tenant, so a push never wipes one. `node scripts/wf.mjs pull --save-tokens` copies tokens typed into the workflow in the UI back into `.env`.

**Where the tokens live:** as plain constants inside the collector tasks of the hub workflow, which is private to its owner. Anyone who can open the workflow can read them. Downloads (`wf.mjs pull`) are redacted. This is a deliberate shortcut for the demo; see the to-do below.

---

## Connect another environment

1. **Add a block to `.env`:** put a new id in `ENVIRONMENTS` and describe it. Choose the `NAME` once: it is stored in every record, so renaming it later separates the new data from the old.
   ```
   ENVIRONMENTS=MANAGED_A,SAAS_B,HUB_X,PROD_MANAGED_B
   PROD_MANAGED_B_NAME=prod-managed-b
   PROD_MANAGED_B_TYPE=managed          # or saas
   PROD_MANAGED_B_API_URL=https://<host>/e/<environment-id>/api/v2    # saas: https://<tenant>.live.dynatrace.com/api/v2
   PROD_MANAGED_B_UI_URL=https://<host>/e/<environment-id>            # saas: https://<tenant>.apps.dynatrace.com
   TOKEN_PROD_MANAGED_B=...
   ```
   Optional per environment: `_ENABLED=false`, `_APP_RULES`, `_LOOKBACK`, `_ALERT_AFTER`, `_THRESHOLDS` (see `.env.example`).
2. **Create a read-only API token** in that environment with the four scopes from the deploy steps, and put it in the `TOKEN_<ID>` line.
3. **Allow the outbound connection** from the hub: add the environment's API host to the tenant's allowed outbound connections. Without it the status reads `unreachable` with a "host not in allowlist" message.
4. **Deploy:** `node scripts/wf.mjs push`, then `node scripts/dash.mjs push`. The cluster list and the token slots are generated from `.env`; new dashboard tiles land in the "New tiles (move me)" row.

The environment the hub runs in is the one marked `SELF=true`: it is read with DQL and the workflow's own access, so it needs no token, no API URL and no outbound connection. Its problems (`dt.davis.problems`), hosts and services (Grail metrics `dt.host.*` and `dt.service.request.*`, keyed by `host.name` / `service.name`) and security findings (`security.events`) are collected this way, with the same record shapes as the API-based environments. Synthetic monitors and Kubernetes are not collected for it: the tenant has no such data in Grail, so those jobs show as skipped.

---

## Add another kind of data (for example database health)

Each kind of data is one small **job**: given an environment, return records. The workflow runs every job as its own parallel task, and the status, alerting and last-run table pick a new job up automatically. Five steps:

| # | Where | What to do |
|---|---|---|
| 1 | `src/jobs.mjs` | Write `databasesJob(cluster, token, ctx)`. Call the source API with the helpers (`getJson`, `fetchPaged`) and return `{ records, pulled }`. Each record is a plain object: `'event.type': 'hub.database'`, `timestamp`, `cluster`, `cluster_type`, the entity id and name, its numbers, a `state` (`healthy`, `degraded`, `failed` or `no_data`, judged by thresholds from config) and a link back to the source. Throw if nothing could be collected; return an `error` next to the records if only part of it worked. `servicesJob` is the closest model to copy. |
| 2 | `src/status.mjs` | Add `'databases'` to `JOB_NAMES`. That one line adds the job's status and record count to every status record, makes `write_status` count it (a failure turns the environment `partial` and names the job) and puts it in the last-run table. |
| 3 | `scripts/workflow.mjs` | Add one line to the `collectors` list: `{ name: 'databases', jobFn: 'databasesJob', dql: false, x: 6 }`. It becomes its own parallel task, `collect_databases`. |
| 4 | `scripts/build.mjs`, `scripts/dashboard.mjs` | A view for the latest state (copy the host or service view: latest record per entity, stale means `no_data`) and a tile for it, plus a scorecard column if you want one. |
| 5 | `test/` | A test for the job with a fake API (copy a job test), and add the job to the lists in the derive and workflow tests. |

Then add the token scope the new API needs if it is not covered, and deploy: `node scripts/wf.mjs push`, then `node scripts/dash.mjs push` (the new tile lands in the "New tiles (move me)" row).

Three rules keep the new job consistent with the rest:
- **No data is never healthy.** If the source fails, write no records and fail the job; the views then show `no_data`.
- **Do not depend on another job.** Jobs run in parallel and cannot see each other. To combine data (for example open problems on a database), join it in the view.
- **Keep every record self-contained**, with its `cluster`, `cluster_type` and a link back.

---

## Operating it

Everything runs from `federation/` with Node 22 and [`dtctl`](https://github.com/dynatrace-oss/dtctl) logged in to the hub tenant.

```bash
node --test test/*.test.mjs                        # 151 tests, no tenant needed and no .env needed

node scripts/bootstrap.mjs [--dry-run]             # first deployment: create the workflow and dashboard if missing, inject tokens
node scripts/wf.mjs push [--dry-run]               # build the workflow, inject tokens from .env, apply, verify
node scripts/wf.mjs pull [--save-tokens]           # download, tokens redacted

node scripts/dash.mjs push [--dry-run]             # regenerate the dashboard and MERGE with the tenant copy
node scripts/dash.mjs pull                         # save the tenant copy to dashboards/pulled/
node scripts/dash.mjs restore <backup file>          # put a backup from dashboards/backups/ back
```

**Secrets.** Tokens live in `.env` (git-ignored). The generated workflow contains only placeholders (`__TOKEN_X__`); `push` replaces them, applies, **reads the workflow back, and fails if a placeholder is left**. It prints key names and lengths, never values. Demo decision: tokens sit as plain constants in the workflow tasks, not in the credential vault, so anyone who can open the workflow can read them.

**Your dashboard edits survive.** `dash.mjs push` keeps the tenant's layout, groups (rows), titles and settings. Matched tiles only get new queries; new tiles land in a "New tiles (move me)" row; tiles you delete stay deleted; and a rename or removal that I make is applied cleanly. It refuses to run against any tenant but the hub. Every change is protected twice: just before applying it re-reads the dashboard and **applies nothing if someone saved in the meantime**, and it first saves the live copy to `dashboards/backups/` so any change can be undone with `restore`.

**The schedule** is a setting (`schedule_active`, `schedule_interval_min`) in `config/settings.mjs`. Every push keeps it in that state. The "stale" window used by the views is twice the interval.

### Gotchas

- **Run dtctl one call at a time.** Two dtctl processes refreshing the login at once invalidate the refresh token and you must log in again. Never poll in the background.
- **Tokens are only as wide as you make them.** A token missing `securityProblems.read` makes that environment `partial` with "no data" for security, not a failure of the rest.
- **Entity selectors** accept one entity type per request. Anything that mixes types gets HTTP 400, so lookups are grouped by type.
- **Environment names are permanent.** A `NAME` is stored in every record and used as the join key, so renaming one separates its new data from its history.
- **Arrays are stored as text.** Business events keep nested arrays as JSON text, so views split them (see `dql/open_problems_by_entity.dql`).

---

## Decisions and deviations from the spec

| Spec says | What was built | Why |
|---|---|---|
| Credential vault for tokens | Plain workflow constants, injected from `.env` | Simplicity for the demo. Moving to the vault is on the [to-do list](#to-do); the cluster array does not change. |
| Workflow "run for each" over clusters | One parallel task **per data type**, all clusters inside | Per-type failure isolation, separate 120 s limits, and you can see which data type broke. |
| Metrics as a separate series | Metrics stored on the entity record | One record per entity keeps views simple. Less history. |
| Open problems per host collected with the host | Joined at view time from the problem records | Jobs run independently, and the counts always match the problem list. |
| Notify via ITSM or Slack | A Davis problem on the hub | Keeps alerting inside the platform. |
| Mock clusters | Mock engine kept for tests only | Real environments are connected. |

## Verified, and what is not

**Checked against the real environments:** the API paths and token scopes, the problem, entity, metric, synthetic, security and Kubernetes response shapes on both a Managed and a SaaS tenant, every query (syntax and results), the workflow running end to end on its schedule, alerting through simulated outages, and that `dash.mjs push` leaves a hand-grouped dashboard untouched.

**Not yet verified:**
- **Davis problem delivery on the tenant.** The code path is tested with simulated clusters. Whether the workflow can call the events API with its own access, and whether an entity-less custom alert opens a problem, needs a live test.
- **Deep links to entities.** The cluster links work. Hosts (SaaS), services and monitors (Managed), monitors (SaaS) and the vulnerability lists were taken from working URLs; the SaaS monitor id mapping and the problem, Managed host and SaaS service formats are best guesses (see "Links back to the source"). Kubernetes rows link to the environment home.
- **The hub's own problems.** The field mapping follows the documentation, but the hub currently has no problems to test it on.
- **Node readiness.** A node is "up" when it is reporting and its host is available. The proper Kubernetes node-conditions metric returns no data on these environments.

**Known limits:** if the whole workflow stops, nothing can alert on that (the dashboard shows stale; a separate watchdog would be needed). Problems are capped at the lookback window, entities at 500 per type per environment.

---

## Repository map

```
config/clusters.mjs        loads the environments from .env (the repository itself names none)
config/settings.mjs        schedule, stale window, alert threshold
config/links.mjs           deep-link templates per environment type
.env.example               the format of .env: hub, environments, tokens (copy to .env, which is git-ignored)
src/                       the collector: http, jobs (6 data types), runner, derive (status), alerts, davis,
                           health rules, normalising, links, status records
scripts/bootstrap.mjs      first deployment: creates what is missing, injects tokens, records the ids
scripts/workflow.mjs       generates the workflow (inlines src/ so the tests run the deployed code)
scripts/wf.mjs             push / pull the workflow with secrets handled
scripts/build.mjs          generates the DQL views into dql/
scripts/dashboard.mjs      generates the dashboard from the views
scripts/dash.mjs           push / pull / move the dashboard, merging with the tenant copy
scripts/diagrams.mjs       generates the README diagrams (docs/diagrams/*.svg); plain SVG, no renderer needed
scripts/probe*.mjs         read-only probes of the real environments (use tokens from .env, print no secrets)
docs/diagrams/             the README diagrams (generated, edit scripts/diagrams.mjs)
dql/ dashboards/ workflows/ generated from .env and git-ignored (they embed environment names); regenerate with build.mjs, dashboard.mjs, workflow.mjs
test/                      151 tests on generic fixtures (test/fixtures.mjs), including a full simulated run of the generated workflow
VERIFIED.md                what was verified against real environments, and the decisions taken
app/hub-app/               the Control Tower app (TypeScript, React, Strato): ui/ screens, ui/app/logic pure rules, test/ its tests
docs/APP_BUILD_PROMPT.md   the brief the app was built from
```

## Where this is going

The Control Tower exists and runs in development. Next: deploy it to the hub tenant for others to use, add the Collection tab, then the connect-an-environment wizard (cluster list and thresholds in app settings, tokens in the credential vault, the workflow reading them from there). The collector and the data model stay as they are.

---

## To do

- [ ] **Move the tokens to the credential vault.** Not started, and deliberately left as it is for now. Today the tokens are plain constants in the collector tasks (see "Where the tokens live"). Moving them would mean:
  - create one write-only vault entry per source environment (the value can then never be read back in the UI);
  - read the entry by name in the runner (`src/runner.mjs`, where `ctx.tokens[token_ref]` is read today) instead of from a `TOKENS` block;
  - give the workflow's user permission to read vault entries, and allow the entries to be used without an app context;
  - remove the `TOKENS` blocks and placeholder handling from `scripts/workflow.mjs`, `scripts/wf.mjs` and `scripts/lib/secrets.mjs`, so `push` stops handling secrets at all and `.env` is no longer needed for the workflow.
  Open points: the dtctl login has no credentials scopes, so entries have to be created in the UI or through the API with an extended login; and reading the vault from a workflow task has not been tried in this tenant.
- [ ] **Connection management in the app.** Add, edit, disable and remove environments from the Control Tower instead of editing `.env`: URL and type, a "test connection" that calls the source API server-side and lists the scopes that are missing, the token written to the credential vault (write-only), and the cluster list and thresholds kept in app settings. Needs an app function for the server-side calls and the settings scope (`app-settings:objects:read` and `write`).
- [ ] **Automatic workflow update.** When a connection is added, changed or removed, the collector picks it up without a manual `wf.mjs push`: the workflow reads its cluster list from app settings at the start of each run (replacing `config/clusters.mjs` and the generated token slots), so adding an environment never needs a redeploy. Depends on connection management and the vault item above.
- Other open items (live Davis alert test, per-entity deep links, node readiness) are listed under "Verified, and what is not".
