# Build brief: the multi-cluster hub app

You are a fresh Claude Code session. You have no memory of the conversation that produced this file. Read this whole file, then `README.md` and `VERIFIED.md`, before you touch anything. The user is Johannes; they decide trade-offs, so ask when a choice is theirs.

## 0. How to work (non-negotiable)

- **dtctl: one call at a time.** Never run two dtctl processes at once and never start a background poller. Parallel calls invalidate the OAuth refresh token and the user has to log in again. If a call says `invalid_grant`, stop and ask the user to run `dtctl auth login`. Plain HTTP with tokens from `.env` (see `scripts/probe*.mjs`) needs no dtctl login.
- **Secrets.** Never put a token in chat, in a command line you echo, or in a tracked file. `.env` is git-ignored. Print key names and lengths, never values.
- **The live dashboard belongs to the user.** They arranged it by hand (rows, colours). Never overwrite it. Use `node scripts/dash.mjs push|move|restore`, which merges, re-checks the version and backs up first.
- **The repository may be public.** Before committing anything check `git remote -v` and the repo visibility. Tracked files must not contain tenant ids, internal host names or personal addresses. Put such values in git-ignored local config.
- **You cannot see the UI.** Ask the user for screenshots, or take your own with the installed Chrome in headless mode. Test against real data in a real browser before saying something works.
- **Do not invent SDK APIs.** Read the page on developer.dynatrace.com first. If something is unverified, say so (section 7).
- **Style.** Short answers, plain words, facts before opinions, say plainly when something failed or was skipped. A document written for other people starts its hand-over message with one line naming the audience.
- **Commits.** Repo-local identity `Johannes Swanepoel` with the Dynatrace email (the global identity is personal; do not use it). End commit messages with the co-author line the harness gives you. Commit only when asked.

## 1. Goal

The hub already collects health data from several Dynatrace environments into business events and shows it on a dashboard. The dashboard is now unwieldy: it shows everything and leaves the judgement to the reader. Build a **Dynatrace app** that **tells you what to do next**: it ranks what is wrong across all environments, explains why, and links to the right place in the source.

**Default audience (change only if the user says so): the platform owner.** Question they ask: "Is anything on fire across my environments, and what do I look at first?" Service teams reuse the same screens through filters; admin features come later.

## 2. What already exists (do not rebuild it)

The collector is finished and tested (`node --test test/*.test.mjs`). The app reads what it writes.

- **Data:** business events with `event.provider == "multicluster-hub"`, rewritten every 15 minutes. Types: `hub.cluster.status` (one per environment per run, with `job_status_<job>`, `consecutive_failures`, `last_success_ts`), `hub.alert` (`firing` or `resolved`), `hub.problem`, `hub.host`, `hub.service`, `hub.synthetic`, `hub.security` (counts by risk level), `hub.vulnerability` (worst 25), `hub.k8s`, `hub.k8s_node`. Authoritative field lists: the "Business events" table in the README and the record builders in `src/` (`normalise.mjs`, `health.mjs`, `jobs.mjs`, `status.mjs`, `alerts.mjs`).
- **Views:** the DQL the dashboard uses is generated into `dql/` by `scripts/build.mjs` (git-ignored, because it embeds the environment list from `.env`; run the script first). Reuse these queries; do not re-derive the rules. Key ones: `cluster_status_latest`, `cluster_scorecard`, `problems_open_enriched`, `host_health_latest`, `service_health_latest`, `synthetic_latest`, `security_latest`, `vulnerabilities_top`, `k8s_latest`, `k8s_issues`, `alerts_recent`.
- **Rules that must carry over unchanged:**
  - **No data is never healthy.** A failed, missing or stale source shows `no_data`, never a green zero. Stale = latest record older than 2 x the schedule (30 min).
  - **Environment status:** `ok`, `partial` (names the failing job), the failure classes `unreachable`, `auth_failed`, `timeout`, `config_error`, plus `disabled`, `missing`, `stale` added by the views.
  - **Kubernetes has two questions:** "is the cluster up and working?" (reporting, nodes up, no availability problem) and "are there issues related to it?" (distinct affected workloads, split recent under 7 days and chronic). Issues never change the cluster's state.
  - **Chronic means a problem older than 7 days.** It is known, not new.
  - **Open problems per entity are joined at view time** from the problem records, so the numbers always match the problem list.
- **Gotchas already paid for:** nested arrays in business events are stored as JSON text, so queries split them (see `dql/open_problems_by_entity.dql`). An `entityId()` selector takes one entity type per request. The classic `builtin:cloud.kubernetes.*` metrics return no data on the real environments. Links to individual problems, hosts and services use guessed templates (section 7).
- **Tooling:** `scripts/wf.mjs` (workflow push/pull, tokens injected from `.env`), `scripts/dash.mjs` (dashboard), `scripts/diagrams.mjs` (README diagrams as SVG). `scripts/bootstrap.mjs` does the first deployment. Environments, their addresses, tokens and the hub tenant all come from the git-ignored `.env` (format in `.env.example`); the repository itself names no environment. Adding a kind of data is documented in the README.

## 3. Product definition

### Principles
1. Answer the first question in three seconds, on one screen.
2. **Trust first:** collection freshness is always visible, and anything stale looks stale.
3. **Drill, don't scroll:** each screen answers one question; details are one click away.
4. **Every state explains itself.** No colour without a "why".
5. Every row links to the right entity in the source environment, or says plainly that it cannot.
6. Empty is a designed state ("all clear"), never a blank table.

### Screens

**Home (the hero).**
- **Trust bar:** "3 of 3 environments fresh, last run 2 min ago". A stale or failed environment is visibly different and says how old its data is.
- **Environment cards:** name, type (Managed or SaaS), collection state, and four numbers: critical vulnerabilities, recent problems, hosts healthy, Kubernetes up. A click opens that environment.
- **Needs attention:** one ranked list across all environments and data types (below). Each item: what, where, since when, a one-line reason, a "why?" popover, "Open in <environment>", snooze. Chronic items sit in a collapsed "Known issues" group.

**Environment page.** Header with collection health per job (problems, synthetic, hosts, services, security, kubernetes) and the three things wrong. Tabs: Problems, Infrastructure (hosts, services), Kubernetes (up versus issues), Security, Synthetic. A "what changed since yesterday" strip (new and resolved problems, vulnerability change). Entity drawer with a 24-hour trend, related problems, tags and the "Open in" link.

**Later:** application and team lens across environments (needs standard tags, see section 6), trends, and the connect-an-environment wizard.

### Needs-attention ranking (propose, then agree the numbers with the user)
Score each candidate item 0 to 100 from a **transparent** formula whose parts show in the "why?" popover:
`score = base(kind) x recency(started) + reach bonus`.
- Base, as a starting proposal: environment down 100 · Kubernetes cluster failed 90 · critical vulnerabilities 85 · open availability or error problem 80 · failed synthetic monitor 75 · failed host or service 70 · environment `partial` 70 · resource or performance problem 60 · high vulnerabilities 50 · degraded host or service 40.
- Recency: x1.0 under 24 h, x0.9 under 7 days, x0.35 chronic (and moved to "Known issues").
- Reach: a small bonus for several affected entities.
- Snoozed items are hidden until the snooze ends or the item gets worse (higher severity, more affected entities).
- Group duplicates: a workload with three alerts is one item.
- This must be a **pure function with unit tests** (ties, chronic demotion, snooze, escalation, no-data handling).

### Details worth doing
Shareable URLs that hold the view and filters · "since you last looked" (stored per user) · keyboard navigation · copy a plain-text summary for an incident channel · light and dark theme · accessible colour use (never colour alone: keep text and the dot/icon).

## 4. Technical plan

- **A Dynatrace AppEngine app** (TypeScript, React, the Strato design system), scaffolded with `dt-app create`, deployed with `dt-app deploy`. Verify the exact commands and template on developer.dynatrace.com first.
- **Data:** the same business events through DQL with the SDK's query client. No change to the collector or the data model. Reuse `dql/` queries; if you need a new one, add it to `scripts/build.mjs` so the dashboard and the app stay in step.
- **Permissions:** an app's access is the intersection of its declared scopes and the viewer's permissions, so company-wide use means viewers need read access to the business events. Declare the least scopes (query and bucket read; app-settings read and write for slice 3 onward) and list them in the README.
- **State:** snoozes, "last visited" and (slice 3) the cluster list and thresholds go in app settings, not in the repo.
- **Secrets (slice 3):** tokens move to the credential vault through an app function, write-only; a "test connection" function calls the source API server-side and reports which scopes are missing. This also closes the "move to the vault" to-do in the README. Then the workflow reads its cluster list from app settings instead of `config/clusters.mjs`.
- **Layout:** new folder `app/` in this repo unless the user prefers another repo. Pure logic (ranking, state mapping) lives in plain modules with tests that run without a tenant.
- **Performance:** the views join and de-duplicate on every query. Fine at three environments. If it gets slow, have the workflow write a small summary per environment, not more joins in the app.

## 5. Build slices (each one shippable, in this order)

**Step 0, before any app code: a clickable mock-up.** A static HTML page with fictional data (generic names, no real ids) showing Home, one environment page, the "why?" popover and an all-clear state. Show it to the user and agree the look and the ranking numbers. Only then scaffold.

**Slice 1: Home.** Trust bar, environment cards, ranked needs-attention list with "why?", read-only, real data, deployed to the hub tenant.
*Done when:* it renders three environments from the data (no hard-coded names); a failed or stale environment is unmistakable and its numbers read `no data`; the ranking is a tested pure function; loading, error and empty states exist; works in light and dark; no secrets or tenant ids in tracked files; the user has seen it in their browser.

**Slice 2: Environment page.** Per-job collection health, tabs, "why?" on every state, the Kubernetes up-versus-issues split, the since-yesterday strip, entity drawer. Verify the deep-link formats against real clusters and fix the templates. *Done when:* every "Open in" opens the right entity on both a Managed and a SaaS environment, or the UI says it cannot.

**Slice 3: Connect-an-environment wizard.** URL, test connection with a scope checklist, token into the vault, cluster list in app settings, workflow reads it. *Done when:* a new environment can be added without editing code or `.env`, and a missing scope is named.

**Slice 4: Application and team lens, trends, snooze polish.**

## 6. Decisions to settle with the user first

1. **Audience:** confirm the platform owner as the default.
2. **Where does the hub live long term?** It runs on a sprint (pre-release) tenant today, which can change or reset. A company-wide app needs a stable home.
3. **Repository:** the environment-specific values now live in the git-ignored `.env` and the generated files are git-ignored. Check with the user whether the history was rewritten and whether the repo is public before committing app code.
4. **Tags:** is there, or will there be, a standard for application, team and environment tags? The team lens depends on it.
5. **Who can read the data?** A company-wide app needs a permission policy for the business events.

## 7. Unverified, check before relying on it

- The app-side API for intents and deep links (docs describe passing context to other apps, not the call).
- Strato components and the app template details.
- Using the query client inside an app.
- App-scoped credential vault entries from an app function.
- Per-entity link formats for Managed and Gen3 SaaS (`link_templates` in `config/clusters.mjs` are guesses; cluster home links are verified).
- The hub's own problems (field mapping follows the docs, no real example yet).

## 8. Quality bar

Pure logic has tests. Nothing fails silently: a failed query shows an error with what to do. Colour never stands alone. Every number comes from the collected data, not from a hard-coded value. The README gains an "App" section (what it is, scopes, how to deploy, how to add a screen), and `docs/diagrams/` is regenerated if the architecture picture changes.
