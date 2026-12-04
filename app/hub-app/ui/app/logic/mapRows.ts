// Turns raw DQL records into the typed rows of model.ts. Missing or odd values become null, never a made-up number.
import type { ClusterRow, HealthBadRow, HealthSummaryRow, ProblemRow, SecurityRow, VulnRow } from "./model";

type Rec = Record<string, unknown> | null | undefined;
const str = (v: unknown): string => (typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : "");
const num = (v: unknown): number | null => {
  const n = typeof v === "number" ? v : v === null || v === undefined || v === "" ? NaN : Number(v);
  return Number.isFinite(n) ? n : null;
};
const ts = (v: unknown): number | null => {
  if (v === null || v === undefined) return null;
  const t = Date.parse(str(v));
  return Number.isFinite(t) ? t : null;
};
/** Only https links are rendered, whatever the data says. */
export const safeUrl = (v: unknown): string | null => {
  const s = str(v);
  return /^https:\/\//i.test(s) ? s : null;
};
const rows = (recs: Rec[] | undefined): Record<string, unknown>[] => (recs ?? []).filter((r): r is Record<string, unknown> => !!r);

const JOBS = ["problems", "synthetic", "hosts", "services", "security", "kubernetes"];

export const toClusters = (r?: Rec[], homes?: Rec[]): ClusterRow[] =>
  rows(r).map((x) => ({
    homeLink: safeUrl(rows(homes).find((h) => str(h.cluster) === str(x.cluster))?.cluster_home_link),
    cluster: str(x.cluster), clusterType: str(x.cluster_type), status: str(x.status), runTs: ts(x.run_ts) ?? 0,
    jobs: Object.fromEntries(JOBS.map((j) => [j, str(x[`job_status_${j}`])])),
  }));

export const toProblems = (r?: Rec[]): ProblemRow[] =>
  rows(r).map((x) => ({
    cluster: str(x.cluster), id: str(x.problem_id), title: str(x.title), severity: str(x.severity_level) || "UNKNOWN",
    category: str(x.entity_category) || "Other", app: str(x.app) || null, startTs: ts(x.start_time), link: safeUrl(x.problem_link),
  }));

export const toSecurity = (r?: Rec[]): SecurityRow[] =>
  rows(r).map((x) => ({
    cluster: str(x.cluster), ts: ts(x.ts) ?? 0, openTotal: num(x.open_total) ?? 0, critical: num(x.critical) ?? 0, high: num(x.high) ?? 0,
    medium: num(x.medium) ?? 0, low: num(x.low) ?? 0, link: safeUrl(x.cluster_home_link),
  }));

export const toVulns = (r?: Rec[]): VulnRow[] =>
  rows(r).map((x) => ({
    cluster: str(x.cluster), id: str(x.security_problem_id), title: str(x.title), risk: str(x.risk_level),
    score: num(x.risk_score), cves: str(x.cve_ids), pkg: str(x.package_name) || null, link: safeUrl(x.link),
  }));

export const toSummary = (r?: Rec[]): HealthSummaryRow[] =>
  rows(r).map((x) => ({
    cluster: str(x.cluster), total: num(x.total) ?? 0, failed: num(x.failed) ?? 0, degraded: num(x.degraded) ?? 0,
    noData: num(x.no_data) ?? 0, newestTs: ts(x.newest),
  }));

const pct = (label: string, v: unknown) => (num(v) === null ? null : `${label} ${Math.round(num(v)!)}%`);
const health = (detail: (x: Record<string, unknown>) => string, keys: Record<string, string>) => (r?: Rec[]): HealthBadRow[] =>
  rows(r).map((x) => ({
    cluster: str(x.cluster), id: str(x.id), name: str(x.name) || str(x.id), state: str(x.state), detail: detail(x), link: safeUrl(x.link), app: str(x.app) || null,
    values: Object.fromEntries(Object.entries(keys).map(([k, f]) => [k, num(x[f])])),
  }));

export const toHosts = health((x) => [pct("CPU", x.cpu_pct), pct("memory", x.mem_pct), pct("disk", x.disk_used_pct)].filter(Boolean).join(", "), { cpu: "cpu_pct", mem: "mem_pct", disk: "disk_used_pct" });
export const toServices = health((x) => [pct("failure rate", x.failure_rate_pct), num(x.p90_ms) === null ? null : `p90 ${Math.round(num(x.p90_ms)!)} ms`].filter(Boolean).join(", "), { failure: "failure_rate_pct", p90: "p90_ms", requests: "request_count" });
export const toSynthetic = health((x) => pct("availability", x.availability_pct) ?? "", { availability: "availability_pct" });
