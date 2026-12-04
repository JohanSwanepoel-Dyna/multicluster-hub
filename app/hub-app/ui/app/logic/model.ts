// Pure logic: no React, no SDK, no imports at runtime. Runs under `node --test` without a tenant.
// Environments are never listed here: they come from the data (distinct `cluster` values).

export const STALE_MS = 30 * 60 * 1000; // 2 x the 15 minute schedule
export const DAY_MS = 24 * 60 * 60 * 1000;
export const CHRONIC_MS = 7 * DAY_MS;

export type Num = number | null;
export type Health = "healthy" | "degraded" | "failed" | "no_data";

export interface ClusterRow {
  cluster: string;
  homeLink: string | null; // the environment itself, the worst-case link target
  clusterType: string; // "managed" | "saas"
  status: string; // as recorded by the last run
  runTs: number; // epoch ms
  jobs: Record<string, string>; // problems, synthetic, hosts, services, security, kubernetes
}
export interface ProblemRow {
  cluster: string;
  id: string;
  title: string;
  severity: string; // AVAILABILITY | ERROR | PERFORMANCE | RESOURCE_CONTENTION | CUSTOM_ALERT
  category: string; // Infrastructure | Services | Kubernetes | ...
  app: string | null; // the application, when the environment tags one
  startTs: number | null;
  link: string | null;
}
export interface SecurityRow {
  cluster: string;
  ts: number;
  openTotal: number;
  critical: number;
  high: number;
  medium: number;
  low: number;
  link: string | null;
}
export interface VulnRow {
  cluster: string;
  id: string;
  title: string;
  risk: string; // CRITICAL | HIGH | ...
  score: Num;
  cves: string;
  pkg: string | null;
  link: string | null;
}
export interface HealthSummaryRow {
  cluster: string;
  total: number;
  failed: number;
  degraded: number;
  noData: number;
  newestTs: number | null;
}
export interface HealthBadRow {
  cluster: string;
  id: string;
  name: string;
  state: string;
  detail: string; // for example "CPU 97%" built by the caller
  values: Record<string, Num>; // the raw numbers, for the tables
  app: string | null;
  link: string | null;
}

export interface Snapshot {
  now: number;
  clusters: ClusterRow[];
  problems: ProblemRow[];
  security: SecurityRow[];
  vulns: VulnRow[];
  hosts: { summary: HealthSummaryRow[]; rows: HealthBadRow[] };
  services: { summary: HealthSummaryRow[]; rows: HealthBadRow[] };
  synthetic: { summary: HealthSummaryRow[]; rows: HealthBadRow[] };
  k8s: { summary: HealthSummaryRow[] }; // failed = clusters not reporting
}

// ------------------------------------------------------------------ per cluster numbers
/** A number that may be unknown. `null` means "no data", never zero. */
export interface ClusterNumbers {
  cluster: string;
  clusterType: string;
  /** fresh: answered within 30 min. down: failure class, stale or the like. */
  data: "fresh" | "down";
  dataNote: string | null; // why it is down, one line
  status: string; // as recorded by the last collection run
  runTs: number; // when that run wrote it
  critical: Num;
  high: Num;
  openVulns: Num;
  k8sUp: Num;
  k8sTotal: Num;
  k8sIssuesRecent: Num;
  k8sIssuesChronic: Num;
  problemsRecent: Num;
  problemsChronic: Num;
  hostsBad: Num; // failed + degraded
  hostsTotal: Num;
  hostsFailed: Num;
  servicesBad: Num;
  servicesTotal: Num;
  servicesFailed: Num;
  syntheticFailed: Num;
  syntheticTotal: Num;
  medium: Num;
  low: Num;
}

export const ACTIVE_WINDOW_MS = 2 * 60 * 60 * 1000;
/** Environments the collector still writes a status record for. A run writes one record per environment, failures included,
 *  so one whose newest record is hours older than the newest run of all is no longer collected (removed, or test data).
 *  Measured against the newest run, not the clock, so a stopped collector shows every environment as stale instead of none. */
export function activeClusters(rows: ClusterRow[]): ClusterRow[] {
  const newest = Math.max(0, ...rows.map((r) => r.runTs));
  return rows.filter((r) => newest - r.runTs <= ACTIVE_WINDOW_MS);
}

const FAILURES = ["unreachable", "auth_failed", "timeout", "config_error"];

export function clusterData(c: ClusterRow, now: number): { data: "fresh" | "down"; note: string | null } {
  if (FAILURES.includes(c.status)) return { data: "down", note: `status ${c.status.replace("_", " ")}` };
  if (c.status === "disabled") return { data: "down", note: "collection disabled" };
  if (now - c.runTs > STALE_MS) {
    const min = Math.round((now - c.runTs) / 60000);
    return { data: "down", note: `last data ${min < 120 ? `${min} min` : `${Math.round(min / 60)} h`} ago` };
  }
  return { data: "fresh", note: null };
}

const jobOk = (c: ClusterRow, job: string) => c.jobs[job] === "ok";

function healthCount(
  c: ClusterRow, job: string, rows: HealthSummaryRow[], now: number, pick: (r: HealthSummaryRow) => number,
): { bad: Num; total: Num; failed: Num } {
  if (clusterData(c, now).data === "down" || !jobOk(c, job)) return { bad: null, total: null, failed: null };
  const r = rows.find((x) => x.cluster === c.cluster);
  if (!r) return { bad: 0, total: 0, failed: 0 }; // job ok and nothing collected: none exist
  if (r.newestTs !== null && now - r.newestTs > STALE_MS) return { bad: null, total: null, failed: null };
  return { bad: pick(r), total: r.total, failed: r.failed };
}

export function numbersFor(s: Snapshot): ClusterNumbers[] {
  return s.clusters.map((c) => {
    const d = clusterData(c, s.now);
    const down = d.data === "down";
    const sec = s.security.find((x) => x.cluster === c.cluster);
    const secKnown = !down && jobOk(c, "security") && !!sec && s.now - sec.ts <= STALE_MS;
    const probKnown = !down && jobOk(c, "problems");
    const mine = s.problems.filter((p) => p.cluster === c.cluster);
    const chronic = mine.filter((p) => isChronic(p.startTs, s.now)).length;
    const h = healthCount(c, "hosts", s.hosts.summary, s.now, (r) => r.failed + r.degraded);
    const v = healthCount(c, "services", s.services.summary, s.now, (r) => r.failed + r.degraded);
    const k = healthCount(c, "kubernetes", s.k8s.summary, s.now, (r) => r.failed);
    const kp = mine.filter((p) => p.category === "Kubernetes");
    const kChronic = kp.filter((p) => isChronic(p.startTs, s.now)).length;
    const y = healthCount(c, "synthetic", s.synthetic.summary, s.now, (r) => r.failed);
    return {
      cluster: c.cluster, clusterType: c.clusterType, data: d.data, dataNote: d.note, status: c.status, runTs: c.runTs,
      critical: secKnown ? sec.critical : null, high: secKnown ? sec.high : null, openVulns: secKnown ? sec.openTotal : null,
      k8sUp: k.total === null || k.bad === null ? null : k.total - k.bad, k8sTotal: k.total,
      k8sIssuesRecent: probKnown ? kp.length - kChronic : null, k8sIssuesChronic: probKnown ? kChronic : null,
      problemsRecent: probKnown ? mine.length - chronic : null, problemsChronic: probKnown ? chronic : null,
      hostsBad: h.bad, hostsTotal: h.total, hostsFailed: h.failed, servicesBad: v.bad, servicesTotal: v.total, servicesFailed: v.failed,
      syntheticFailed: y.bad, syntheticTotal: y.total, medium: secKnown ? sec.medium : null, low: secKnown ? sec.low : null,
    };
  });
}

export function isChronic(startTs: number | null, now: number): boolean {
  return startTs !== null && now - startTs > CHRONIC_MS;
}

// ------------------------------------------------------------------ ranking
export type ItemType = "environment" | "kubernetes" | "problem" | "vulnerability" | "host" | "service" | "synthetic";
export type Severity = "critical" | "high" | "medium" | "low";

export const BASE: Record<string, number> = {
  env_down: 100,
  vuln_critical: 85,
  problem_AVAILABILITY: 80,
  problem_ERROR: 75,
  synthetic_failed: 75,
  kubernetes_failed: 90,
  host_failed: 70,
  service_failed: 70,
  problem_PERFORMANCE: 60,
  problem_RESOURCE_CONTENTION: 55,
  vuln_high: 50,
  problem_CUSTOM_ALERT: 45,
  host_degraded: 40,
  service_degraded: 40,
};
export const DEFAULT_BASE = 50; // an unknown problem severity

/** Bonus for reach: 0 for one, +2 per doubling, capped at +10. */
export function reach(n: number): number {
  return Math.min(10, Math.round(2 * Math.log2(Math.max(1, n))));
}
export function recency(newestStart: number | null, now: number): { factor: number; label: string; chronic: boolean } {
  if (newestStart === null) return { factor: 1, label: "no start time", chronic: false };
  const age = now - newestStart;
  if (age > CHRONIC_MS) return { factor: 0.35, label: "chronic, over 7 days", chronic: true };
  if (age > DAY_MS) return { factor: 0.9, label: "under 7 days", chronic: false };
  return { factor: 1, label: "under 24 hours", chronic: false };
}
export function severityOf(score: number): Severity {
  return score >= 80 ? "critical" : score >= 60 ? "high" : score >= 40 ? "medium" : "low";
}

export interface Member { name: string; detail: string; since: number | null; link: string | null }

export interface Item {
  key: string;
  members: Member[]; // the entities behind the item, shown on its detail page
  cluster: string;
  type: ItemType;
  severity: Severity;
  score: number;
  chronic: boolean;
  title: string;
  reason: string;
  count: number;
  sinceTs: number | null;
  link: string | null;
  linkLabel: string;
  why: { baseLabel: string; base: number; recencyLabel: string; recency: number; reach: number; n: number };
}

function make(p: {
  key: string; cluster: string; type: ItemType; baseKey: string; baseLabel: string; n: number; newestStart: number | null;
  title: string; reason: string; sinceTs: number | null; link: string | null; now: number; members?: Member[]; home: string | null;
}): Item {
  const base = BASE[p.baseKey] ?? DEFAULT_BASE;
  const rec = recency(p.newestStart, p.now);
  const r = reach(p.n);
  const score = Math.min(100, Math.round(base * rec.factor + r));
  return {
    key: p.key, members: p.members ?? [], cluster: p.cluster, type: p.type, severity: severityOf(score), score, chronic: rec.chronic,
    title: p.title, reason: p.reason, count: p.n, sinceTs: p.sinceTs, link: p.link ?? p.home,
    linkLabel: p.link ? `Open in ${p.cluster}` : `Open ${p.cluster}`,
    why: { baseLabel: p.baseLabel, base, recencyLabel: rec.label, recency: rec.factor, reach: r, n: p.n },
  };
}
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const nice = (s: string) => s.toLowerCase().replace(/_/g, " ");

function vulnMembers(s: Snapshot, cluster: string, risk: string, home: string | null): Member[] {
  return s.vulns.filter((v) => v.cluster === cluster && v.risk === risk).sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
    .map((v) => ({ name: v.title, detail: [v.cves.split(",")[0]?.trim(), v.pkg].filter(Boolean).join(" · "), since: null, link: v.link ?? home }));
}

export const WINDOWS: Record<string, { label: string; ms: number | null }> = {
  all: { label: "All open", ms: null },
  "24h": { label: "Started in the last 24 hours", ms: DAY_MS },
  "7d": { label: "Started in the last 7 days", ms: CHRONIC_MS },
  "30d": { label: "Started in the last 30 days", ms: 30 * DAY_MS },
};
/** Keeps only problems that started inside the window. Everything downstream (counts, ranking, tables) then agrees. */
export function withWindow(s: Snapshot, ms: number | null): Snapshot {
  if (ms === null) return s;
  return { ...s, problems: s.problems.filter((p) => p.startTs !== null && s.now - p.startTs <= ms) };
}

export function rank(s: Snapshot): Item[] {
  const items: Item[] = [];
  const nums = numbersFor(s);
  for (const c of s.clusters) {
    const n = nums.find((x) => x.cluster === c.cluster)!;
    if (n.data === "down") {
      items.push(make({
        key: `env:${c.cluster}`, cluster: c.cluster, home: c.homeLink, type: "environment", baseKey: "env_down", baseLabel: "Environment down or stale",
        n: 1, newestStart: null, title: `${c.cluster} has no fresh data`, sinceTs: c.runTs, link: null, now: s.now,
        reason: `${n.dataNote}. Its numbers read "no data" until collection recovers.`,
      }));
      continue; // nothing else about this environment can be trusted
    }

    // problems: one item per category and severity
    const groups = new Map<string, ProblemRow[]>();
    for (const p of s.problems.filter((x) => x.cluster === c.cluster)) {
      const k = `${p.category}|${p.severity}`;
      groups.set(k, [...(groups.get(k) ?? []), p]);
    }
    if (jobOk(c, "problems")) {
      for (const [k, rows] of groups) {
        const [category, severity] = k.split("|");
        const starts = rows.map((r) => r.startTs).filter((t): t is number => t !== null);
        const newest = starts.length ? Math.max(...starts) : null;
        const oldest = starts.length ? Math.min(...starts) : null;
        const first = rows[0];
        items.push(make({
          key: `problem:${c.cluster}:${k}`, members: rows.map((r) => ({ name: r.title, detail: `${r.category} · ${nice(r.severity)}`, since: r.startTs, link: r.link ?? c.homeLink })), cluster: c.cluster, home: c.homeLink, type: "problem", baseKey: `problem_${severity}`,
          baseLabel: `Problem, ${nice(severity)}`, n: rows.length, newestStart: newest,
          title: `${plural(rows.length, "open problem")}: ${nice(severity)} (${category.toLowerCase()})`,
          reason: rows.length === 1 ? first.title : `${first.title}, and ${rows.length - 1} more`,
          sinceTs: oldest, link: rows.length === 1 ? first.link : null, now: s.now,
        }));
      }
    }

    // vulnerabilities
    if (n.critical !== null && n.critical > 0) {
      const worst = s.vulns.filter((v) => v.cluster === c.cluster && v.risk === "CRITICAL").sort((a, b) => (b.score ?? 0) - (a.score ?? 0))[0];
      items.push(make({
        key: `vuln:${c.cluster}:critical`, members: vulnMembers(s, c.cluster, "CRITICAL", c.homeLink), cluster: c.cluster, home: c.homeLink, type: "vulnerability", baseKey: "vuln_critical", baseLabel: "Critical vulnerabilities",
        n: n.critical, newestStart: null, title: `${plural(n.critical, "critical vulnerability", "critical vulnerabilities")}`,
        reason: worst ? `Worst: ${worst.title}${worst.cves ? ` (${worst.cves.split(",")[0].trim()})` : ""}.` : "Open critical runtime findings.",
        sinceTs: null, link: worst?.link ?? null, now: s.now,
      }));
    }
    if (n.high !== null && n.high > 0) {
      items.push(make({
        key: `vuln:${c.cluster}:high`, members: vulnMembers(s, c.cluster, "HIGH", c.homeLink), cluster: c.cluster, home: c.homeLink, type: "vulnerability", baseKey: "vuln_high", baseLabel: "High vulnerabilities",
        n: n.high, newestStart: null, title: `${plural(n.high, "high vulnerability", "high vulnerabilities")}`,
        reason: "Open high-risk runtime findings.", sinceTs: null, link: null, now: s.now,
      }));
    }

    // hosts, services, synthetic: one item per kind and state
    const kinds: Array<[ItemType, string, { summary: HealthSummaryRow[]; rows: HealthBadRow[] }, string[]]> = [
      ["host", "job:hosts", s.hosts, ["failed", "degraded"]],
      ["service", "job:services", s.services, ["failed", "degraded"]],
      ["synthetic", "job:synthetic", s.synthetic, ["failed"]],
      ["kubernetes", "job:kubernetes", { summary: s.k8s.summary, rows: [] }, ["failed"]],
    ];
    for (const [type, job, set, states] of kinds) {
      if (!jobOk(c, job.slice(4))) continue;
      const sum = set.summary.find((x) => x.cluster === c.cluster);
      if (!sum || (sum.newestTs !== null && s.now - sum.newestTs > STALE_MS)) continue;
      for (const state of states) {
        const count = state === "failed" ? sum.failed : sum.degraded;
        if (count <= 0) continue;
        const bad = set.rows.filter((b) => b.cluster === c.cluster && b.state === state);
        const eg = bad[0];
        const label = type === "synthetic" ? "monitor" : type === "kubernetes" ? "Kubernetes cluster" : type;
        items.push(make({
          key: `${type}:${c.cluster}:${state}`, members: bad.map((b) => ({ name: b.name, detail: b.detail, since: null, link: b.link ?? c.homeLink })), cluster: c.cluster, home: c.homeLink, type, baseKey: `${type}_${state}`,
          baseLabel: `${label[0].toUpperCase()}${label.slice(1)} ${state === "failed" && type === "kubernetes" ? "not reporting" : state}`, n: count, newestStart: null,
          title: `${plural(count, label)} ${type === "kubernetes" ? "not reporting" : state}`,
          reason: eg ? `${eg.name}${eg.detail ? `: ${eg.detail}` : ""}${count > 1 ? `, and ${count - 1} more` : ""}` : "See the source environment.",
          sinceTs: null, link: count === 1 ? eg?.link ?? null : null, now: s.now,
        }));
      }
    }
  }
  // highest score first; ties: more entities first, then a stable name order
  return items.sort((a, b) => b.score - a.score || b.count - a.count || a.key.localeCompare(b.key));
}

// ------------------------------------------------------------------ overview summaries
export interface Area { total: number; failed: number; degraded: number }
export interface Estate {
  environments: number; managed: number; saas: number; withData: number; apps: number;
  dark: Array<{ cluster: string; note: string | null }>; // environments with no fresh data, and why
  hosts: Area; services: Area; k8s: Area; monitors: Area;
  problemsRecent: number; problemsChronic: number; critical: number; high: number; openVulns: number;
}
const add = (a: number, b: Num) => a + (b ?? 0);
/** The scope and health of everything in view. Sums only what is known: `withData` of `environments` tells the reader how complete that is. */
export function estate(s: Snapshot, nums: ClusterNumbers[]): Estate {
  const sum = (f: (n: ClusterNumbers) => Num) => nums.reduce((a, n) => add(a, f(n)), 0);
  const apps = new Set([...s.hosts.rows, ...s.services.rows, ...s.problems].map((r) => r.app).filter((a): a is string => !!a));
  const type = (t: string) => s.clusters.filter((c) => c.clusterType.toLowerCase() === t).length;
  return {
    environments: nums.length, managed: type("managed"), saas: type("saas"), withData: nums.filter((n) => n.data === "fresh").length, apps: apps.size,
    dark: nums.filter((n) => n.data === "down").map((n) => ({ cluster: n.cluster, note: n.dataNote })),
    hosts: { total: sum((n) => n.hostsTotal), failed: sum((n) => n.hostsFailed), degraded: sum((n) => n.hostsBad) - sum((n) => n.hostsFailed) },
    services: { total: sum((n) => n.servicesTotal), failed: sum((n) => n.servicesFailed), degraded: sum((n) => n.servicesBad) - sum((n) => n.servicesFailed) },
    k8s: { total: sum((n) => n.k8sTotal), failed: sum((n) => (n.k8sTotal !== null && n.k8sUp !== null ? n.k8sTotal - n.k8sUp : 0)), degraded: 0 },
    monitors: { total: sum((n) => n.syntheticTotal), failed: sum((n) => n.syntheticFailed), degraded: 0 },
    problemsRecent: sum((n) => n.problemsRecent), problemsChronic: sum((n) => n.problemsChronic),
    critical: sum((n) => n.critical), high: sum((n) => n.high), openVulns: sum((n) => n.openVulns),
  };
}

export interface MatrixCell { category: string; severity: string; count: number; chronic: number }
/** Open problems counted by category and severity, only for environments with fresh problem data. */
export function problemMatrix(s: Snapshot): MatrixCell[] {
  const nums = numbersFor(s);
  const known = new Set(nums.filter((n) => n.problemsRecent !== null).map((n) => n.cluster));
  const m = new Map<string, MatrixCell>();
  for (const p of s.problems.filter((x) => known.has(x.cluster))) {
    const k = `${p.category}|${p.severity}`;
    const c = m.get(k) ?? { category: p.category, severity: p.severity, count: 0, chronic: 0 };
    c.count += 1;
    if (isChronic(p.startTs, s.now)) c.chronic += 1;
    m.set(k, c);
  }
  return [...m.values()];
}

// ------------------------------------------------------------------ facets (drill-down filters)
export interface Facets { clusters: string[]; severities: string[]; categories: string[]; apps: string[]; window: string }
export const NO_FACETS: Facets = { clusters: [], severities: [], categories: [], apps: [], window: "all" };
export const UNASSIGNED = "unassigned";
const appOf = (x: { app: string | null }) => x.app ?? UNASSIGNED;

const keep = (sel: string[], v: string) => sel.length === 0 || sel.includes(v);
/** Counts per cluster rebuilt from a filtered entity list, keeping the original freshness stamp. */
function resummarise(orig: HealthSummaryRow[], rows: HealthBadRow[]): HealthSummaryRow[] {
  return orig.map((o) => {
    const mine = rows.filter((r) => r.cluster === o.cluster);
    return { ...o, total: mine.length, failed: mine.filter((r) => r.state === "failed").length, degraded: mine.filter((r) => r.state === "degraded").length, noData: mine.filter((r) => r.state === "no_data").length };
  });
}

/** Environment narrows everything. Application narrows problems, hosts and services (their counts are rebuilt).
 *  Severity, type and time narrow problems only. */
export function applyFacets(s: Snapshot, f: Facets): Snapshot {
  const ms = WINDOWS[f.window]?.ms ?? null;
  const base = { ...s, clusters: s.clusters.filter((c) => keep(f.clusters, c.cluster)) };
  const shown = new Set(base.clusters.map((c) => c.cluster));
  const byApp = (r: { cluster: string; app: string | null }) => shown.has(r.cluster) && keep(f.apps, appOf(r));
  const hostRows = s.hosts.rows.filter(byApp);
  const serviceRows = s.services.rows.filter(byApp);
  const appsOn = f.apps.length > 0;
  return withWindow(
    {
      ...base,
      problems: s.problems.filter((p) => byApp(p) && keep(f.severities, p.severity) && keep(f.categories, p.category)),
      hosts: { rows: hostRows, summary: appsOn ? resummarise(s.hosts.summary, hostRows) : s.hosts.summary },
      services: { rows: serviceRows, summary: appsOn ? resummarise(s.services.summary, serviceRows) : s.services.summary },
    },
    ms,
  );
}

export interface FacetOption { value: string; count: number }
export interface FacetOptions { clusters: FacetOption[]; severities: FacetOption[]; categories: FacetOption[]; apps: FacetOption[] }
/** Options with counts. Each facet is counted with the other facets applied but not its own, so choices never read 0 just because they are picked. */
export function facetOptions(s: Snapshot, f: Facets): FacetOptions {
  const fresh = new Set(s.clusters.filter((c) => clusterData(c, s.now).data === "fresh").map((c) => c.cluster));
  const ms = WINDOWS[f.window]?.ms ?? null;
  const base = s.problems.filter((p) => fresh.has(p.cluster) && (ms === null || (p.startTs !== null && s.now - p.startTs <= ms)));
  const count = (rows: ProblemRow[], pick: (p: ProblemRow) => string, selected: string[], all: string[]): FacetOption[] =>
    [...new Set([...all, ...selected])].sort().map((value) => ({ value, count: rows.filter((p) => pick(p) === value).length }));
  const SEVS = ["AVAILABILITY", "ERROR", "PERFORMANCE", "RESOURCE_CONTENTION", "CUSTOM_ALERT"];
  const sevAll = [...new Set([...SEVS.filter((x) => s.problems.some((p) => p.severity === x)), ...s.problems.map((p) => p.severity)])];
  const allApps = [...s.problems, ...s.hosts.rows, ...s.services.rows].map(appOf);
  const ok = (p: ProblemRow, skip: "clusters" | "severities" | "categories" | "apps") =>
    (skip === "clusters" || keep(f.clusters, p.cluster)) && (skip === "severities" || keep(f.severities, p.severity)) &&
    (skip === "categories" || keep(f.categories, p.category)) && (skip === "apps" || keep(f.apps, appOf(p)));
  return {
    clusters: count(base.filter((p) => ok(p, "clusters")), (p) => p.cluster, f.clusters, s.clusters.map((c) => c.cluster)),
    severities: count(base.filter((p) => ok(p, "severities")), (p) => p.severity, f.severities, sevAll),
    categories: count(base.filter((p) => ok(p, "categories")), (p) => p.category, f.categories, s.problems.map((p) => p.category)),
    apps: count(base.filter((p) => ok(p, "apps")), appOf, f.apps, allApps),
  };
}

// ------------------------------------------------------------------ vulnerabilities, grouped across environments
export type VulnGroupBy = "package" | "cve";
export interface VulnGroup {
  key: string;
  findings: VulnRow[];
  cves: string[];
  packages: string[];
  envs: string[]; // environments that have it, in a stable order
  worst: number | null;
  worstRisk: string;
}
const RISK_RANK: Record<string, number> = { CRITICAL: 0, HIGH: 1, MEDIUM: 2, LOW: 3 };
export const riskRank = (r: string) => RISK_RANK[r] ?? 9;
const cveList = (v: VulnRow) => v.cves.split(",").map((c) => c.trim()).filter(Boolean);

/** Groups findings by package or by CVE. Environment count is a number, never a column per environment, so 20 clusters read the same as 2. */
export function groupVulns(vulns: VulnRow[], clusters: Set<string>, by: VulnGroupBy): VulnGroup[] {
  const by_ = new Map<string, VulnRow[]>();
  for (const v of vulns.filter((x) => clusters.has(x.cluster))) {
    const keys = by === "package" ? [v.pkg ?? "unknown package"] : cveList(v).length ? cveList(v) : ["no CVE id"];
    for (const k of keys) by_.set(k, [...(by_.get(k) ?? []), v]);
  }
  return [...by_.entries()].map(([key, findings]) => {
    const sorted = [...findings].sort((a, b) => riskRank(a.risk) - riskRank(b.risk) || (b.score ?? 0) - (a.score ?? 0));
    return {
      key, findings: sorted,
      cves: [...new Set(findings.flatMap(cveList))].sort(),
      packages: [...new Set(findings.map((f) => f.pkg ?? "unknown package"))].sort(),
      envs: [...new Set(findings.map((f) => f.cluster))].sort(),
      worst: sorted[0]?.score ?? null, worstRisk: sorted[0]?.risk ?? "",
    };
  });
}

export type VulnSort = "severity" | "environments" | "cves" | "findings" | "name";
/** Severity is the default and the tie-break for every other sort. */
export function sortGroups(rows: VulnGroup[], by: VulnSort, desc = true): VulnGroup[] {
  const sev = (a: VulnGroup, b: VulnGroup) => riskRank(a.worstRisk) - riskRank(b.worstRisk) || (b.worst ?? 0) - (a.worst ?? 0);
  const main: Record<VulnSort, (a: VulnGroup, b: VulnGroup) => number> = {
    severity: sev, // already most severe first
    environments: (a, b) => b.envs.length - a.envs.length,
    cves: (a, b) => b.cves.length - a.cves.length,
    findings: (a, b) => b.findings.length - a.findings.length,
    name: (a, b) => a.key.localeCompare(b.key),
  };
  const flip = by === "name" ? !desc : desc; // "desc" means largest or most severe first; names read A to Z by default
  return [...rows].sort((a, b) => (flip ? 1 : -1) * main[by](a, b) || sev(a, b) || a.key.localeCompare(b.key));
}

/** Per environment: findings we hold against the open total, so a partial list is never mistaken for the whole. */
export function vulnCoverage(s: Snapshot): Array<{ cluster: string; listed: number; open: number }> {
  return s.security.filter((x) => s.clusters.some((c) => c.cluster === x.cluster)).map((x) => ({
    cluster: x.cluster, open: x.openTotal, listed: s.vulns.filter((v) => v.cluster === x.cluster).length,
  }));
}
