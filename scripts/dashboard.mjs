// Builds dashboards/hub_overview.json from the generated DQL views.
// Usage: node scripts/dashboard.mjs   (run scripts/build.mjs first)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { clusters, localEnv, requireEnvironments } from '../config/clusters.mjs';
import { DASHBOARD_NAME } from './lib/hubobjects.mjs';

requireEnvironments();
import { JOB_NAMES } from '../src/status.mjs';

const root = new URL('..', import.meta.url).pathname;
const dql = (f) => readFileSync(`${root}dql/${f}`, 'utf8').trim();
const inList = `in(cluster, array(${clusters.map((c) => JSON.stringify(c.name)).join(', ')}))`;
const status = dql('cluster_status_latest.dql');
const open = dql('problems_open.dql');
const enriched = dql('problems_open_enriched.dql');
const synthetic = dql('synthetic_latest.dql');
const scorecard = dql('cluster_scorecard.dql');
const securityLatest = dql('security_latest.dql');
const k8sLatest = dql('k8s_latest.dql');
const k8sIssues = dql('k8s_issues.dql');
const vulnTop = dql('vulnerabilities_top.dql');
const alertsRecent = dql('alerts_recent.dql');
const hostLatest = dql('host_health_latest.dql');
const serviceLatest = dql('service_health_latest.dql');

// Scorecard indicator: a firing alert is red whatever the status says.
const emojiAlert = `| fieldsAdd indicator = if(alert == "firing", "🔴", else: if(status == "ok", "🟢",
    else: if(in(status, array("partial","stale")), "🟠",
    else: if(in(status, array("disabled","missing")), "⚪", else: "🔴"))))`;

const emoji = `| fieldsAdd indicator = if(status == "ok", "🟢",
    else: if(in(status, array("partial","stale")), "🟠",
    else: if(in(status, array("disabled","missing")), "⚪", else: "🔴")))`;

const stateEmoji = `| fieldsAdd indicator = if(state == "healthy", "🟢",
    else: if(state == "degraded", "🟠", else: if(state == "failed", "🔴", else: "⚪")))
| fieldsAdd rank = if(state == "failed", 0, else: if(state == "degraded", 1, else: if(state == "no_data", 2, else: 3)))`;

// Table cell colours (the schema the UI itself writes for tables: a colour object, real comparators, background target).
// Only columns whose own value carries the meaning get a rule. The KPI cells carry a leading red/amber/green/blue dot
// instead, because composite values such as "16 / 31" cannot be thresholded.
const CELL = {
  green: { Default: 'var(--dt-colors-charts-status-ideal-default, #2f6f3e)' },
  amber: { Default: 'var(--dt-colors-charts-status-warning-default, #c9820a)' },
  red: { Default: 'var(--dt-colors-charts-status-critical-default, #c62239)' },
  grey: { Default: 'var(--dt-colors-charts-categorical-color-neutral-default, #8b8b8b)' },
};
const cellRule = (field, comparator, value, color) => ({ field, comparator, value, colorMode: 'custom-color', customColor: CELL[color] });
const SCORECARD_RULES = [
  ...['ok'].map((v) => cellRule('status', '=', v, 'green')),
  ...['partial'].map((v) => cellRule('status', '=', v, 'amber')),
  ...['unreachable', 'auth_failed', 'timeout', 'config_error'].map((v) => cellRule('status', '=', v, 'red')),
  ...['disabled', 'missing', 'stale'].map((v) => cellRule('status', '=', v, 'grey')),
  cellRule('alert', '=', 'clear', 'green'),
  cellRule('alert', '=', 'failing (below threshold)', 'amber'),
  cellRule('alert', '=', 'firing', 'red'),
  cellRule('consecutive_failures', '=', 1, 'amber'),
  cellRule('consecutive_failures', '=', 2, 'amber'),
  cellRule('consecutive_failures', '\u2265', 3, 'red'),
];

const querySettings = { maxResultRecords: 1000, defaultScanLimitGbytes: 500, maxResultMegaBytes: 1, defaultSamplingRatio: 10, enableSampling: false };
// Tenant dashboards render clickable links via the 'markdown' column type and [text](url) values.
const linkCols = (...fields) => ({ columnTypeOverrides: fields.map((f, i) => ({ fields: [f], value: 'markdown', id: 1000 + i })) });

const mdLink = (field, url) => `concat("[", ${field}, "](", ${url}, ")")`;
const openLinked = `${open}
| parse affected_entity_links, "LD '\\"name\\":\\"' LD:affected_name '\\"'"
| fieldsAdd title = ${mdLink('title', 'problem_link')},
    root_cause = if(isNotNull(root_cause_entity_link), ${mdLink('root_cause_entity_name', 'root_cause_entity_link')}, else: coalesce(root_cause_entity_name, "none")),
    cluster = ${mdLink('cluster', 'cluster_home_link')},
    affected = coalesce(affected_name, "")
| fields title, cluster, cluster_type, severity_level, app, entity_category, affected, age, warn_cluster`;

const tiles = {};
const layouts = {};
let n = 0;
let shift = 0; // rows added above (the alerts row), applied to every tile placed after it
function add(tile, layout) {
  tiles[n] = tile;
  layouts[n] = { ...layout, y: layout.y + shift };
  n++;
}
const data = (title, query, visualization, extra = {}) => ({
  title, type: 'data', query, visualization,
  visualizationSettings: { autoSelectVisualization: false, ...extra },
  querySettings,
});

add({ type: 'markdown', content: '# Multi-cluster hub\nOne view across Managed and SaaS clusters. Every row links to its source cluster. A cluster that is not **ok** shows last known data, never healthy. The scorecard, host and service lists and synthetic monitors come from collected metrics; open problems are grouped by application, entity category and age.' },
  { x: 0, y: 0, w: 24, h: 3 });

add(data('Run summary: clusters ok / total',
  `${status}\n| summarize ok = countIf(status == "ok"), total = count()\n| fieldsAdd clusters_ok = concat(toString(ok), " / ", toString(total))\n| fields clusters_ok`,
  'singleValue'), { x: 0, y: 3, w: 6, h: 4 });

add(data('Cluster status strip', `${status}\n${emoji}\n| fieldsAdd cluster = ${mdLink('cluster', 'ui_url')}\n| fields indicator, cluster, cluster_type, status`, 'table',
  { table: { ...linkCols('cluster') } }), { x: 6, y: 3, w: 18, h: 4 });

add(data('Alert history (firing and resolved events; empty = none has fired)', `${alertsRecent}\n| fieldsAdd cluster = ${mdLink('cluster', 'cluster_home_link')}\n| fields timestamp, cluster, state, status, consecutive_failures`, 'table',
  { table: { ...linkCols('cluster') } }), { x: 0, y: 7, w: 24, h: 5 });
shift = 5;

add(data('Cluster health scorecard', `${scorecard}\n${emojiAlert}\n| fieldsAdd cluster = ${mdLink('cluster', 'ui_url')}\n| fields indicator, cluster, cluster_type, status, alert, consecutive_failures, open_problems, chronic_over_7d, critical_vulns, high_vulns, open_vulns, hosts_healthy, hosts_no_data, k8s_up, k8s_issues, services_failed, service_failure_rate, synthetic_failing`, 'table',
  { table: { ...linkCols('cluster'), colorThresholdTarget: 'background' }, coloring: { colorRules: SCORECARD_RULES } }), { x: 0, y: 7, w: 24, h: 6 });

add(data('Security findings per environment (open, not muted)', `${securityLatest}
| fieldsAdd indicator = if(stale, "⚪", else: if(critical > 0, "🔴", else: if(high > 0, "🟠", else: "🟢"))),
    cluster = ${mdLink('cluster', 'cluster_home_link')},
    data = if(stale, "stale: no data", else: "current")
| sort critical desc, high desc
| fields indicator, cluster, critical, high, medium, low, none, open_total, muted, capped, data`, 'table',
  { table: { ...linkCols('cluster') } }), { x: 0, y: 13, w: 12, h: 6 });

add(data('Open vulnerabilities by risk level', `${securityLatest}
| filter not stale
| fieldsAdd levels = array(record(level = "1 critical", n = critical), record(level = "2 high", n = high), record(level = "3 medium", n = medium), record(level = "4 low", n = low))
| expand levels
| fieldsAdd risk = levels[level], vulnerabilities = levels[n]
| fields cluster, risk, vulnerabilities
| sort risk asc`, 'categoricalBarChart'), { x: 12, y: 13, w: 12, h: 6 });
shift += 6;

add(data('Worst vulnerabilities (critical and high)', `${vulnTop}
| fieldsAdd cluster = ${mdLink('cluster', 'cluster_home_link')}
| fields cluster, risk_level, risk_score, title, cve_ids, technology, package_name
| limit 25`, 'table', { table: { ...linkCols('cluster') } }), { x: 0, y: 13, w: 24, h: 7 });
shift += 7;

// Honeycomb colouring uses the dashboard's colour rules on the "state" field (the schema the UI itself writes).
const STATE_COLORS = [['healthy', '#2f6f3e'], ['degraded', '#c9820a'], ['chronic', '#5b6fa6'], ['failed', '#ae132d'], ['no_data', '#8b8b8b']]
  .map(([value, customColor]) => ({ colorMode: 'custom-color', customColor, field: 'state', value, comparator: '=' }));
const perRow = clusters.length;
clusters.forEach((c, i) => {
  add(data(`Synthetic monitors: ${c.name} (${c.type})`,
    `${synthetic}\n| filter cluster == ${JSON.stringify(c.name)}\n| sort monitor_name asc\n| fieldsAdd name = monitor_name\n| fields name, state, availability_pct, monitor_type, open_problems`, 'honeycomb',
    { coloring: { colorRules: STATE_COLORS }, honeycomb: { dataMappings: { value: 'state' }, displayedFields: ['name'] } }),
    { x: Math.round((24 / perRow) * i), y: 13, w: Math.round(24 / perRow), h: 6 });
});

// Kubernetes, two questions kept apart. The honeycomb answers "is the cluster up and working?" (reporting, nodes up, no
// availability problem) and nothing else; issues on its workloads never change its colour. They get their own numbers,
// an overview table and a list.
clusters.filter((c) => !c.self).forEach((c, i, all) => {
  add(data(`Kubernetes clusters: ${c.name} (${c.type})`,
    `${k8sLatest}\n| filter cluster == ${JSON.stringify(c.name)}\n| sort name asc\n| fields name, state, nodes_up, nodes_total, issues_recent, issues_chronic, workloads, namespaces, last_seen, monitoring_mode`, 'honeycomb',
    { coloring: { colorRules: STATE_COLORS }, honeycomb: { dataMappings: { value: 'state' }, displayedFields: ['name'] } }),
    { x: Math.round((24 / all.length) * i), y: 25, w: Math.round(24 / all.length), h: 4 });
});

// Namespaces and workloads count only clusters that are reporting: a dead cluster's last-known counts are not part of today's estate.
add(data('Kubernetes overview: up and working, versus issues', `${k8sLatest}
| summarize {clusters = count(), clusters_up = countIf(state == "healthy"), nodes = sum(nodes_total), nodes_up = sum(nodes_up),
    namespaces = sum(if(reporting, namespaces)), workloads = sum(if(reporting, workloads)), workloads_with_issues = sum(if(reporting, workload_issues))}, by:{cluster}
| fieldsAdd clusters_up_of = concat(toString(clusters_up), " / ", toString(clusters)),
    nodes_up_of = concat(toString(toLong(nodes_up)), " / ", toString(toLong(nodes))),
    workloads_with_issues_of = concat(toString(toLong(workloads_with_issues)), " / ", toString(toLong(workloads)))
| sort cluster asc
| fields environment = cluster, clusters_up_of, nodes_up_of, namespaces, workloads_with_issues_of`, 'table'),
  { x: 0, y: 29, w: 12, h: 4 });

add(data('Kubernetes issues (open problems on workloads and nodes, newest first)', `${k8sIssues}
| fieldsAdd title = ${mdLink('title', 'problem_link')}, cluster = ${mdLink('cluster', 'cluster_home_link')}
| fields cluster, kubernetes, age_class, days_open, severity_level, title, affected`, 'table',
  { table: { ...linkCols('cluster', 'title') } }), { x: 12, y: 29, w: 12, h: 4 });

add(data('Open problems by application', `${enriched}\n| summarize open_problems = count(), by:{app, cluster}\n| sort open_problems desc`, 'categoricalBarChart'),
  { x: 0, y: 19, w: 10, h: 7 });

add(data('Open problems by category', `${enriched}\n| summarize open_problems = count(), by:{entity_category}\n| sort open_problems desc`, 'categoricalBarChart'),
  { x: 10, y: 19, w: 7, h: 7 });

add(data('Open problems by age', `${enriched}\n| summarize open_problems = count(), by:{age_bucket}\n| sort age_bucket asc`, 'categoricalBarChart'),
  { x: 17, y: 19, w: 7, h: 7 });

add(data('Unified problem list (open)', openLinked, 'table',
  { table: { ...linkCols('title', 'cluster', 'root_cause') } }),
  { x: 0, y: 26, w: 24, h: 9 });

add(data('Host health (worst first)', `${hostLatest}\n${stateEmoji}\n| fieldsAdd host = ${mdLink('name', 'entity_link')}, cluster = ${mdLink('cluster', 'cluster_home_link')}\n| sort rank asc, cpu_pct desc\n| fields indicator, host, cluster, host_group, app, cpu_pct, mem_pct, disk_used_pct, availability_pct, open_problems, state\n| limit 100`, 'table',
  { table: { ...linkCols('host', 'cluster') } }), { x: 0, y: 35, w: 24, h: 9 });

add(data('Service health (worst first)', `${serviceLatest}\n${stateEmoji}\n| fieldsAdd service = ${mdLink('name', 'entity_link')}, cluster = ${mdLink('cluster', 'cluster_home_link')}\n| sort rank asc, failure_rate_pct desc, p90_ms desc\n| fields indicator, service, cluster, app, p90_ms, failure_rate_pct, request_count, open_problems, state\n| limit 100`, 'table',
  { table: { ...linkCols('service', 'cluster') } }), { x: 0, y: 44, w: 24, h: 9 });

add(data('Cluster status, last run', `${status}\n${emoji}\n| fieldsAdd cluster = ${mdLink('cluster', 'ui_url')}\n| fields indicator, cluster, cluster_type, status, ${JOB_NAMES.map((j) => `jobs_${j}`).join(', ')}, pulled_problems, duration_ms, last_success, consecutive_failures, error`, 'table',
  { table: { ...linkCols('cluster') } }), { x: 0, y: 53, w: 24, h: 5 });

add(data('Collection history, last 24h', `fetch bizevents, from:now()-24h\n| filter event.type == "hub.cluster.status" and ${inList}\n| makeTimeseries runs = count(), by:{cluster, status}, interval:15m`, 'barChart'),
  { x: 0, y: 58, w: 24, h: 6 });

const dashboard = {
  ...(localEnv.HUB_DASHBOARD_ID ? { id: localEnv.HUB_DASHBOARD_ID } : {}), // set by scripts/bootstrap.mjs: apply then updates in place
  name: DASHBOARD_NAME,
  type: 'dashboard',
  content: { version: 21, variables: [], tiles, layouts, importedWithCode: false, settings: {}, annotations: [] },
};
mkdirSync(`${root}dashboards`, { recursive: true });
writeFileSync(`${root}dashboards/hub_overview.json`, JSON.stringify(dashboard, null, 2));
console.log(`tiles: ${n}`);
