import { test } from "node:test";
import assert from "node:assert/strict";
import { rank, numbersFor, reach, recency, severityOf, isChronic, type Snapshot, type ClusterRow } from "../ui/app/logic/model.ts";

const NOW = Date.UTC(2026, 11, 4, 12, 0, 0);
const MIN = 60000, H = 3600000, D = 24 * H;
const okJobs = { problems: "ok", synthetic: "ok", hosts: "ok", services: "ok", security: "ok", kubernetes: "ok" };
const cl = (name: string, over: Partial<ClusterRow> = {}): ClusterRow => ({
  cluster: name, homeLink: `https://${name}.example/`, clusterType: "saas", status: "ok", runTs: NOW - 2 * MIN, jobs: { ...okJobs }, ...over,
});
const empty = (clusters: ClusterRow[]): Snapshot => ({
  now: NOW, clusters, problems: [], security: [], vulns: [],
  hosts: { summary: [], rows: [] }, services: { summary: [], rows: [] }, synthetic: { summary: [], rows: [] }, k8s: { summary: [] },
});
const prob = (cluster: string, id: string, severity: string, ageMs: number, category = "Services") =>
  ({ cluster, id, title: `P ${id}`, severity, category, app: null, startTs: NOW - ageMs, link: `https://x/${id}` });

test("any number of environments is handled, none is named in the code", () => {
  for (const n of [0, 1, 7]) {
    const s = empty(Array.from({ length: n }, (_, i) => cl(`env-${i}`)));
    assert.equal(numbersFor(s).length, n);
    assert.deepEqual(rank(s), []);
  }
});

test("reach, recency and severity helpers", () => {
  assert.equal(reach(1), 0); assert.equal(reach(2), 2); assert.equal(reach(4), 4); assert.equal(reach(1000), 10); assert.equal(reach(0), 0);
  assert.equal(recency(NOW - H, NOW).factor, 1);
  assert.equal(recency(NOW - 2 * D, NOW).factor, 0.9);
  assert.equal(recency(NOW - 8 * D, NOW).factor, 0.35);
  assert.equal(recency(NOW - 8 * D, NOW).chronic, true);
  assert.equal(severityOf(80), "critical"); assert.equal(severityOf(79), "high"); assert.equal(severityOf(40), "medium"); assert.equal(severityOf(39), "low");
  assert.equal(isChronic(null, NOW), false);
});

test("problems group by category and severity: three alerts on one kind are one item", () => {
  const s = empty([cl("a")]);
  s.problems = [prob("a", "1", "AVAILABILITY", H), prob("a", "2", "AVAILABILITY", 2 * H), prob("a", "3", "AVAILABILITY", 3 * H), prob("a", "4", "PERFORMANCE", H)];
  const items = rank(s);
  assert.equal(items.length, 2);
  assert.equal(items[0].type, "problem");
  assert.equal(items[0].count, 3);
  assert.equal(items[0].score, 80 + reach(3)); // 80 x 1.0 + 3
  assert.equal(items[0].link, "https://a.example/"); // several problems: no single entity link, so the environment
  assert.equal(items[1].score, 60);
  assert.equal(items[1].link, "https://x/4"); // one problem links to itself
});

test("chronic problems are demoted to 0.35 and flagged", () => {
  const s = empty([cl("a")]);
  s.problems = [prob("a", "1", "AVAILABILITY", 10 * D)];
  const [i] = rank(s);
  assert.equal(i.chronic, true);
  assert.equal(i.score, Math.round(80 * 0.35));
});

test("a group is chronic only when every problem in it is older than 7 days", () => {
  const s = empty([cl("a")]);
  s.problems = [prob("a", "1", "ERROR", 10 * D), prob("a", "2", "ERROR", H)];
  assert.equal(rank(s)[0].chronic, false);
});

test("ties break on count, then on key, so the order is stable", () => {
  const s = empty([cl("b"), cl("a")]);
  s.problems = [prob("b", "1", "ERROR", H), prob("a", "2", "ERROR", H)];
  assert.deepEqual(rank(s).map((i) => i.cluster), ["a", "b"]);
});

test("a down or stale environment: one item, no numbers, nothing else trusted", () => {
  const s = empty([cl("down", { status: "unreachable" }), cl("old", { runTs: NOW - 47 * MIN }), cl("fine")]);
  s.problems = [prob("down", "1", "AVAILABILITY", H), prob("old", "2", "AVAILABILITY", H)];
  s.security = [{ cluster: "old", ts: NOW - 47 * MIN, openTotal: 0, critical: 9, high: 1, medium: 0, low: 0, link: null }];
  const items = rank(s);
  assert.equal(items.filter((i) => i.type === "environment").length, 2);
  assert.equal(items.filter((i) => i.type === "problem").length, 0);
  assert.equal(items[0].score, 100);
  const nums = numbersFor(s);
  for (const n of nums.filter((x) => x.cluster !== "fine")) {
    assert.equal(n.data, "down"); assert.equal(n.critical, null); assert.equal(n.problemsRecent, null); assert.equal(n.hostsBad, null);
  }
  const fine = nums.find((x) => x.cluster === "fine")!;
  assert.equal(fine.problemsRecent, 0); // fresh and ok with nothing found is a real zero
});

test("no data is never healthy: a failed job gives null, not zero, and no items", () => {
  const s = empty([cl("a", { jobs: { ...okJobs, security: "auth_failed" } })]);
  s.security = [{ cluster: "a", ts: NOW - MIN, openTotal: 0, critical: 5, high: 0, medium: 0, low: 0, link: null }];
  const n = numbersFor(s)[0];
  assert.equal(n.critical, null);
  assert.equal(n.high, null);
  assert.equal(rank(s).length, 0);
});

test("security record older than 30 minutes reads no data", () => {
  const s = empty([cl("a")]);
  s.security = [{ cluster: "a", ts: NOW - 40 * MIN, openTotal: 0, critical: 5, high: 0, medium: 0, low: 0, link: null }];
  assert.equal(numbersFor(s)[0].critical, null);
});

test("critical vulnerabilities rank above a performance problem; counts drive reach", () => {
  const s = empty([cl("a")]);
  s.security = [{ cluster: "a", ts: NOW - MIN, openTotal: 0, critical: 4, high: 12, medium: 0, low: 0, link: null }];
  s.vulns = [{ cluster: "a", id: "v", title: "RCE in logging library", risk: "CRITICAL", score: 9.8, cves: "CVE-2026-0001, CVE-2026-0002", pkg: "lib", link: "https://x/v" }];
  s.problems = [prob("a", "1", "PERFORMANCE", H)];
  const items = rank(s);
  const crit = items.find((i) => i.key === "vuln:a:critical")!;
  assert.equal(crit.count, 4);
  assert.equal(crit.score, 85 + reach(4));
  assert.match(crit.reason, /CVE-2026-0001/);
  assert.equal(items[0].key, "vuln:a:critical");
  assert.equal(items.find((i) => i.key === "vuln:a:high")!.score, 50 + reach(12));
});

test("hosts, services and synthetic: failed and degraded are separate items", () => {
  const s = empty([cl("a")]);
  const sum = { cluster: "a", total: 40, failed: 2, degraded: 5, noData: 0, newestTs: NOW - MIN };
  s.hosts = { summary: [sum], rows: [{ cluster: "a", id: "h1", name: "app-host-1", state: "failed", detail: "CPU 98%", values: {}, app: null, link: null }] };
  s.synthetic = { summary: [{ ...sum, total: 3, failed: 1, degraded: 0 }], rows: [] };
  const items = rank(s);
  const keys = items.map((i) => i.key);
  assert.ok(keys.includes("host:a:failed") && keys.includes("host:a:degraded") && keys.includes("synthetic:a:failed"));
  assert.equal(items.find((i) => i.key === "host:a:failed")!.reason, "app-host-1: CPU 98%, and 1 more");
  assert.equal(items.find((i) => i.key === "host:a:failed")!.score, 70 + reach(2));
  assert.equal(items.find((i) => i.key === "host:a:degraded")!.score, 40 + reach(5));
});

test("stale host records give no items and no counts", () => {
  const s = empty([cl("a")]);
  s.hosts = { summary: [{ cluster: "a", total: 4, failed: 4, degraded: 0, noData: 0, newestTs: NOW - 2 * H }], rows: [] };
  assert.equal(numbersFor(s)[0].hostsBad, null);
  assert.equal(rank(s).length, 0);
});

test("score never exceeds 100", () => {
  const s = empty([cl("a")]);
  s.problems = Array.from({ length: 500 }, (_, i) => prob("a", String(i), "AVAILABILITY", H));
  assert.equal(rank(s)[0].score, 90); // 80 + capped bonus 10
  s.security = [{ cluster: "a", ts: NOW - MIN, openTotal: 0, critical: 900, high: 0, medium: 0, low: 0, link: null }];
  assert.ok(rank(s).every((i) => i.score <= 100));
});

test("kubernetes: clusters up / total, not-reporting becomes a ranked item, failed job is no data", () => {
  const s = empty([cl("a"), cl("b", { jobs: { ...okJobs, kubernetes: "failed" } })]);
  const sum = (cluster: string) => ({ cluster, total: 3, failed: 1, degraded: 0, noData: 0, newestTs: NOW - MIN });
  s.k8s = { summary: [sum("a"), sum("b")] };
  const nums = numbersFor(s);
  assert.equal(nums[0].k8sUp, 2); assert.equal(nums[0].k8sTotal, 3);
  assert.equal(nums[1].k8sUp, null);
  const items = rank(s);
  assert.equal(items.filter((i) => i.type === "kubernetes").length, 1);
  assert.equal(items.find((i) => i.type === "kubernetes")!.score, 90);
});

test("kubernetes issues are the open Kubernetes-category problems, split recent and chronic", () => {
  const s = empty([cl("a")]);
  s.problems = [prob("a", "1", "ERROR", H, "Kubernetes"), prob("a", "2", "ERROR", 9 * D, "Kubernetes"), prob("a", "3", "ERROR", H, "Services")];
  const n = numbersFor(s)[0];
  assert.equal(n.k8sIssuesRecent, 1); assert.equal(n.k8sIssuesChronic, 1);
  assert.equal(n.problemsRecent, 2); assert.equal(n.problemsChronic, 1);
});

test("estate: scope and health sum only known numbers and count environments by type", async () => {
  const { estate, problemMatrix } = await import("../ui/app/logic/model.ts");
  const s = empty([cl("a", { clusterType: "managed" }), cl("down", { status: "unreachable" })]);
  s.problems = [{ ...prob("a", "1", "ERROR", H), app: "shop" }, prob("a", "2", "ERROR", 9 * D), prob("down", "3", "ERROR", H)];
  s.security = [{ cluster: "a", ts: NOW - MIN, openTotal: 7, critical: 2, high: 3, medium: 1, low: 1, link: null }];
  s.hosts = { summary: [{ cluster: "a", total: 10, failed: 1, degraded: 2, noData: 0, newestTs: NOW - MIN }], rows: [] };
  const e = estate(s, numbersFor(s));
  assert.equal(e.environments, 2); assert.equal(e.managed, 1); assert.equal(e.saas, 1); assert.equal(e.withData, 1);
  assert.equal(e.critical, 2); assert.equal(e.problemsRecent, 1); assert.equal(e.problemsChronic, 1);
  assert.deepEqual(e.hosts, { total: 10, failed: 1, degraded: 2 });
  assert.equal(e.apps, 1);
  assert.deepEqual(e.dark.map((d) => d.cluster), ["down"]);
  const m = problemMatrix(s); // the down environment's problem is not counted
  assert.equal(m.length, 1); assert.equal(m[0].count, 2); assert.equal(m[0].chronic, 1);
});

test("environments no longer collected drop out; a stopped collector keeps all of them, stale", async () => {
  const { activeClusters } = await import("../ui/app/logic/model.ts");
  const rows = [cl("real-a"), cl("real-failing", { status: "unreachable" }), cl("old-test", { runTs: NOW - 5 * H })];
  assert.deepEqual(activeClusters(rows).map((r) => r.cluster), ["real-a", "real-failing"]);
  const stopped = [cl("a", { runTs: NOW - 9 * H }), cl("b", { runTs: NOW - 9 * H - MIN })];
  assert.equal(activeClusters(stopped).length, 2);
  assert.equal(activeClusters([]).length, 0);
});

test("time window keeps only problems started inside it; items carry their members", async () => {
  const { withWindow } = await import("../ui/app/logic/model.ts");
  const s = empty([cl("a")]);
  s.problems = [prob("a", "1", "ERROR", H), prob("a", "2", "ERROR", 3 * D), prob("a", "3", "ERROR", 40 * D)];
  assert.equal(withWindow(s, null).problems.length, 3);
  assert.equal(withWindow(s, D).problems.length, 1);
  assert.equal(withWindow(s, 30 * D).problems.length, 2);
  assert.equal(numbersFor(withWindow(s, D))[0].problemsRecent, 1);
  const [item] = rank(s);
  assert.equal(item.members.length, 3);
});

test("facets narrow environments and problems; counts ignore a facet's own selection", async () => {
  const { applyFacets, facetOptions, NO_FACETS } = await import("../ui/app/logic/model.ts");
  const s = empty([cl("a"), cl("b")]);
  s.problems = [prob("a", "1", "ERROR", H, "Kubernetes"), prob("a", "2", "AVAILABILITY", H, "Services"), prob("b", "3", "ERROR", H, "Kubernetes")];
  assert.equal(applyFacets(s, NO_FACETS).problems.length, 3);
  const onlyA = applyFacets(s, { ...NO_FACETS, clusters: ["a"] });
  assert.equal(onlyA.clusters.length, 1); assert.equal(onlyA.problems.length, 2);
  assert.equal(applyFacets(s, { ...NO_FACETS, severities: ["ERROR"], categories: ["Kubernetes"] }).problems.length, 2);
  const o = facetOptions(s, { ...NO_FACETS, severities: ["ERROR"] });
  assert.equal(o.severities.find((x) => x.value === "AVAILABILITY")!.count, 1); // not narrowed by its own facet
  assert.equal(o.clusters.find((x) => x.value === "a")!.count, 1); // narrowed by severity
  assert.deepEqual(o.clusters.map((x) => x.value), ["a", "b"]);
});

test("application facet narrows problems, hosts and services and rebuilds their counts", async () => {
  const { applyFacets, facetOptions, NO_FACETS } = await import("../ui/app/logic/model.ts");
  const s = empty([cl("a")]);
  s.problems = [{ ...prob("a", "1", "ERROR", H), app: "shop" }, { ...prob("a", "2", "ERROR", H), app: "aem" }, prob("a", "3", "ERROR", H)];
  const row = (id: string, state: string, app: string | null) => ({ cluster: "a", id, name: id, state, detail: "", values: {}, app, link: null });
  s.hosts = { summary: [{ cluster: "a", total: 3, failed: 2, degraded: 0, noData: 0, newestTs: NOW - MIN }], rows: [row("h1", "failed", "shop"), row("h2", "failed", "aem"), row("h3", "healthy", "aem")] };
  const v = applyFacets(s, { ...NO_FACETS, apps: ["aem"] });
  assert.equal(v.problems.length, 1);
  assert.equal(v.hosts.summary[0].total, 2); assert.equal(v.hosts.summary[0].failed, 1);
  assert.equal(numbersFor(v)[0].hostsBad, 1);
  const unassigned = applyFacets(s, { ...NO_FACETS, apps: ["unassigned"] });
  assert.equal(unassigned.problems.length, 1);
  assert.deepEqual(facetOptions(s, NO_FACETS).apps.map((o) => o.value), ["aem", "shop", "unassigned"]);
});

test("vulnerabilities group by package or CVE; environments are a count; severity is the default order", async () => {
  const { groupVulns, sortGroups, vulnCoverage } = await import("../ui/app/logic/model.ts");
  const v = (cluster: string, id: string, pkg: string | null, risk: string, score: number, cves: string) => ({ cluster, id, title: id, risk, score, cves, pkg, link: null });
  const all = [
    v("a", "1", "urllib3", "HIGH", 8.9, "CVE-1, CVE-2"), v("a", "2", "urllib3", "HIGH", 8.1, "CVE-2"), v("b", "3", "urllib3", "HIGH", 7.5, "CVE-3"),
    v("a", "4", "activemq", "CRITICAL", 9.9, "CVE-9"), v("a", "5", null, "LOW", 2, ""), v("gone", "6", "x", "CRITICAL", 10, "CVE-X"),
  ];
  const pk = groupVulns(all, new Set(["a", "b"]), "package");
  assert.deepEqual(sortGroups(pk, "severity").map((r) => r.key), ["activemq", "urllib3", "unknown package"]); // critical first, the removed environment excluded
  const u = pk.find((r) => r.key === "urllib3")!;
  assert.deepEqual(u.envs, ["a", "b"]); assert.equal(u.findings.length, 3); assert.deepEqual(u.cves, ["CVE-1", "CVE-2", "CVE-3"]); assert.equal(u.worst, 8.9);
  assert.equal(sortGroups(pk, "environments")[0].key, "urllib3"); // most environments first, severity breaks ties
  assert.equal(sortGroups(pk, "findings")[0].key, "urllib3");
  assert.equal(sortGroups(pk, "name", false)[0].key, "activemq"); // names read A to Z unless flipped
  assert.equal(sortGroups(pk, "name", true)[0].key, "urllib3");
  const cv = groupVulns(all, new Set(["a", "b"]), "cve");
  assert.equal(cv.find((r) => r.key === "CVE-2")!.findings.length, 2); // a finding with two CVEs appears under both
  assert.ok(cv.some((r) => r.key === "no CVE id"));
  const many = groupVulns(Array.from({ length: 20 }, (_, i) => v(`env-${i}`, String(i), "libx", "HIGH", 8, "CVE-7")), new Set(Array.from({ length: 20 }, (_, i) => `env-${i}`)), "package");
  assert.equal(many[0].envs.length, 20); // 20 environments is one row and a number
  const s = empty([cl("a")]);
  s.security = [{ cluster: "a", ts: NOW - MIN, openTotal: 448, critical: 1, high: 1, medium: 0, low: 0, link: null }];
  s.vulns = [{ cluster: "a", id: "1", title: "t", risk: "HIGH", score: 8, cves: "", pkg: "p", link: null }];
  assert.deepEqual(vulnCoverage(s), [{ cluster: "a", listed: 1, open: 448 }]);
});

test("an item with no entity link falls back to the environment, so there is always somewhere to go", () => {
  const s = empty([cl("a"), cl("b", { homeLink: null })]);
  s.problems = [prob("a", "1", "ERROR", H), prob("a", "2", "ERROR", H)]; // two problems: no single entity link
  s.k8s = { summary: [{ cluster: "a", total: 2, failed: 1, degraded: 0, noData: 0, newestTs: NOW - MIN }] };
  const items = rank(s);
  assert.ok(items.length >= 2 && items.every((i) => i.link === "https://a.example/"));
  assert.equal(items.find((i) => i.type === "kubernetes")!.linkLabel, "Open a"); // the fallback is labelled as the environment
  const single = empty([cl("a")]); single.problems = [prob("a", "1", "ERROR", H)];
  assert.equal(rank(single)[0].link, "https://x/1"); // a real entity link still wins
  assert.equal(rank(single)[0].linkLabel, "Open in a");
  const none = empty([cl("b", { homeLink: null })]); none.problems = [prob("b", "1", "ERROR", H), prob("b", "2", "ERROR", H)];
  assert.equal(rank(none)[0].link, null); // no home link known: honest, not invented
});
