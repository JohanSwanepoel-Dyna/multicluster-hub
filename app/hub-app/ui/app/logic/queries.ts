// DQL for the hub's business events. Same rules as the dashboard views in ../../../../dql (latest record per entity,
// open problems de-duplicated by the newest record). No environment is named: clusters come from the data.
const HUB = `event.provider == "multicluster-hub"`;
const latest = (type: string, from: string, ...keys: string[]) =>
  `fetch bizevents, from:now()-${from}
| filter ${HUB} and event.type == "${type}"
| sort timestamp desc
| dedup ${keys.join(", ")}`;

export const Q_CLUSTERS = `${latest("hub.cluster.status", "7d", "cluster")}
| fields cluster, cluster_type, status, run_ts = timestamp, job_status_problems, job_status_synthetic, job_status_hosts, job_status_services, job_status_security, job_status_kubernetes
| sort cluster`;

/** The home link of each environment, from the newest record of any type that carries one. */
export const Q_HOMES = `fetch bizevents, from:now()-24h
| filter ${HUB} and isNotNull(cluster_home_link)
| sort timestamp desc
| dedup cluster
| fields cluster, cluster_home_link`;

export const Q_PROBLEMS = `${latest("hub.problem", "7d", "cluster", "problem_id")}
| filter status == "OPEN"
| fields cluster, problem_id, title, severity_level, entity_category, app, start_time, problem_link
| limit 2000`;

export const Q_SECURITY = `${latest("hub.security", "24h", "cluster")}
| fields cluster, ts = timestamp, open_total, critical, high, medium, low, cluster_home_link`;

export const Q_VULNS = `${latest("hub.vulnerability", "2h", "cluster", "security_problem_id")}
| fields cluster, security_problem_id, title, risk_level, risk_score, cve_ids, package_name, link
| sort risk_score desc
| limit 5000`;

const summary = (type: string, key: string) => `${latest(type, "2h", "cluster", key)}
| summarize total = count(), failed = countIf(state == "failed"), degraded = countIf(state == "degraded"),
            no_data = countIf(state == "no_data"), newest = max(timestamp), by:{cluster}`;
const list = (type: string, key: string, fields: string, order: string) => `${latest(type, "2h", "cluster", key)}
| sort ${order}
| fields cluster, id = ${key}, state, ${fields}
| limit 2000`;

export const Q_HOSTS_SUMMARY = summary("hub.host", "entity_id");
export const Q_HOSTS_LIST = list("hub.host", "entity_id", "name, app, cpu_pct, mem_pct, disk_used_pct, link = entity_link", "cpu_pct desc");
export const Q_SERVICES_SUMMARY = summary("hub.service", "entity_id");
export const Q_SERVICES_LIST = list("hub.service", "entity_id", "name, app, failure_rate_pct, p90_ms, request_count, link = entity_link", "failure_rate_pct desc");
export const Q_SYNTHETIC_SUMMARY = summary("hub.synthetic", "monitor_id");
export const Q_SYNTHETIC_LIST = list("hub.synthetic", "monitor_id", "name = monitor_name, availability_pct, link = monitor_link", "availability_pct asc");

export const Q_K8S_SUMMARY = `${latest("hub.k8s", "2h", "cluster", "k8s_cluster_id")}
| summarize total = count(), failed = countIf(reporting == false), newest = max(timestamp), by:{cluster}`;
