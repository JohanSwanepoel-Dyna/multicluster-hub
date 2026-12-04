import React from "react";
import { Link } from "react-router-dom";
import { AppLink } from "./links";
import Colors from "@dynatrace/strato-design-tokens/colors";
import { Container, Flex } from "@dynatrace/strato-components/layouts";
import { Strong, Text } from "@dynatrace/strato-components/typography";
import type { ClusterNumbers, Item, Num } from "../logic/model";

type Tone = "critical" | "warning" | "success" | "neutral";
type Level = "bad" | "warn" | undefined;

/** Health of what runs on the environment: separate from whether collection from it works. Grey means we have no data. */
export function envState(n: ClusterNumbers): { tone: Tone; word: string } {
  if (n.data === "down") return { tone: "neutral", word: "◌ No data" };
  const partial = [n.critical, n.problemsRecent, n.hostsBad, n.servicesBad, n.k8sUp, n.syntheticFailed].some((v) => v === null);
  if ((n.critical ?? 0) > 0 || (n.k8sTotal !== null && n.k8sUp !== null && n.k8sUp < n.k8sTotal) || (n.syntheticFailed ?? 0) > 0) return { tone: "critical", word: "✕ Critical issues" };
  if ((n.problemsRecent ?? 0) + (n.hostsBad ?? 0) + (n.servicesBad ?? 0) + (n.high ?? 0) > 0) return { tone: "warning", word: "▲ Needs attention" };
  return { tone: "success", word: partial ? "● No issues found, partial data" : "● Healthy" };
}

const COLOR = { bad: Colors.Text.Critical.Default, warn: Colors.Text.Warning.Default };
const MARK = { bad: "✕ ", warn: "▲ " };
const STATE_COLOR: Record<Tone, string | undefined> = {
  critical: Colors.Text.Critical.Default, warning: Colors.Text.Warning.Default, success: Colors.Text.Success.Default, neutral: undefined,
};
export const FILL = { bad: Colors.Text.Critical.Default, warn: Colors.Text.Warning.Default, info: Colors.Text.Primary.Default, ok: Colors.Border.Neutral.Default };

export interface Seg { n: number; fill: string; label: string }
/** Thin proportional bar. Only the flagged parts are coloured; a non-zero part is never thinner than 4 px, so one flagged host in 300 still shows. */
export const Bar = ({ segs }: { segs: Seg[] }) => {
  const total = segs.reduce((a, s) => a + s.n, 0);
  if (total === 0) return <div style={{ height: 8 }} />;
  return (
    <div role="img" aria-label={segs.filter((s) => s.n).map((s) => `${s.n} ${s.label}`).join(", ")} style={{ display: "flex", gap: 2, height: 8 }}>
      {segs.filter((s) => s.n > 0).map((s) => (
        <div key={s.label} title={`${s.n} ${s.label}`} style={{ flex: s.n, minWidth: 4, background: s.fill, borderRadius: 4 }} />
      ))}
    </div>
  );
};

const Chip = ({ label, value, level, bar, to }: { label: string; value: string; level?: Level; bar?: Seg[]; to: string }) => (
  <Link to={to} style={{ textDecoration: "none", color: "inherit", display: "block" }} aria-label={`${label}: ${value}`}>
    <Flex flexDirection="column" gap={6}>
      <Text>{label}</Text>
      <span style={{ color: level ? COLOR[level] : undefined }}><Strong>{level ? MARK[level] : ""}{value}</Strong></span>
      {bar ? <Bar segs={bar} /> : <div style={{ height: 8 }} />}
    </Flex>
  </Link>
);

const num = (v: Num) => v ?? 0;
const of = (v: Num, total: Num, word: string) => (v === null || total === null ? "no data" : `${v} of ${total} ${word}`);
const minutes = (ts: number, now: number) => {
  const m = Math.max(0, Math.round((now - ts) / 60000));
  return m < 120 ? `${m} min` : `${Math.round(m / 60)} h`;
};

/** What is wrong, in one sentence: the environment's top ranked current item, or an honest "nothing". */
function headline(n: ClusterNumbers, items: Item[]): string {
  if (n.data === "down") return `Cannot collect: ${n.dataNote}`;
  const top = items.find((i) => i.cluster === n.cluster && !i.chronic);
  if (top) return `${top.title}. ${top.reason}`;
  return "Nothing needs attention.";
}

export interface TileProps { rows: ClusterNumbers[]; items: Item[]; now: number; to: (cluster: string, tab: string) => string }

export const EnvTiles = ({ rows, items, now, to }: TileProps) => (
  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(460px, 1fr))", gap: 20 }}>
    {rows.map((n) => {
      const s = envState(n);
      const t = (tab: string) => to(n.cluster, tab);
      const hasData = n.data === "fresh";
      return (
        <Container key={n.cluster} variant="default" color="neutral">
          <Flex flexDirection="column" gap={20} style={{ padding: 8 }}>
            <Flex justifyContent="space-between" alignItems="baseline" gap={12} flexWrap="wrap">
              <AppLink to={t("problems")}><Strong>{n.cluster}</Strong></AppLink>
              <Text>{n.clusterType.toLowerCase() === "managed" ? "Managed" : n.clusterType.toLowerCase() === "saas" ? "SaaS" : n.clusterType} · {hasData ? `collected ${minutes(n.runTs, now)} ago` : "no fresh data"}</Text>
            </Flex>
            <span style={{ color: STATE_COLOR[s.tone] }}><Strong>{s.word}</Strong></span>
            <Text>{headline(n, items)}</Text>
            {hasData && (
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "24px 40px", paddingTop: 4 }}>
                <Chip label="Open problems" to={t("problems")} level={num(n.problemsRecent) > 0 ? "warn" : undefined}
                  value={n.problemsRecent === null ? "no data" : `${n.problemsRecent}${n.problemsChronic ? ` +${n.problemsChronic}` : ""}`} />
                <Chip label="Vulnerabilities" to={t("vulnerabilities")} level={num(n.critical) > 0 ? "bad" : num(n.high) > 0 ? "warn" : undefined}
                  value={n.critical === null ? "no data" : `${n.critical} crit / ${n.high} high`}
                  bar={n.critical === null ? undefined : [{ n: n.critical, fill: FILL.bad, label: "critical" }, { n: num(n.high), fill: FILL.warn, label: "high" }, { n: num(n.medium), fill: FILL.info, label: "medium" }, { n: num(n.low), fill: FILL.ok, label: "low" }]} />
                <Chip label="Hosts" to={t("hosts")} level={num(n.hostsBad) > 0 ? "warn" : undefined} value={of(n.hostsBad, n.hostsTotal, "flagged")}
                  bar={n.hostsTotal === null ? undefined : [{ n: num(n.hostsFailed), fill: FILL.bad, label: "failed" }, { n: num(n.hostsBad) - num(n.hostsFailed), fill: FILL.warn, label: "degraded" }, { n: n.hostsTotal - num(n.hostsBad), fill: FILL.ok, label: "healthy" }]} />
                <Chip label="Services" to={t("services")} level={num(n.servicesBad) > 0 ? "warn" : undefined} value={of(n.servicesBad, n.servicesTotal, "flagged")}
                  bar={n.servicesTotal === null ? undefined : [{ n: num(n.servicesFailed), fill: FILL.bad, label: "failed" }, { n: num(n.servicesBad) - num(n.servicesFailed), fill: FILL.warn, label: "degraded" }, { n: n.servicesTotal - num(n.servicesBad), fill: FILL.ok, label: "healthy" }]} />
                <Chip label="Kubernetes" to={t("problems")} level={n.k8sUp !== null && n.k8sTotal !== null && n.k8sUp < n.k8sTotal ? "bad" : undefined} value={of(n.k8sUp, n.k8sTotal, "reporting")}
                  bar={n.k8sTotal === null ? undefined : [{ n: n.k8sTotal - num(n.k8sUp), fill: FILL.bad, label: "not up" }, { n: num(n.k8sUp), fill: FILL.ok, label: "up" }]} />
                <Chip label="Monitors" to={t("synthetic")} level={num(n.syntheticFailed) > 0 ? "bad" : undefined} value={of(n.syntheticFailed, n.syntheticTotal, "failed")}
                  bar={n.syntheticTotal === null ? undefined : [{ n: num(n.syntheticFailed), fill: FILL.bad, label: "failed" }, { n: n.syntheticTotal - num(n.syntheticFailed), fill: FILL.ok, label: "ok" }]} />
              </div>
            )}
          </Flex>
        </Container>
      );
    })}
  </div>
);

/** With many environments cards get long: one dense row each, one coloured cell per area. */
export const EnvHeatmap = ({ rows, to }: { rows: ClusterNumbers[]; to: (cluster: string, tab: string) => string }) => {
  const cols: Array<{ h: string; tab: string; v: (n: ClusterNumbers) => { text: string; level: Level } }> = [
    { h: "Problems", tab: "problems", v: (n) => ({ text: n.problemsRecent === null ? "no data" : String(n.problemsRecent), level: num(n.problemsRecent) > 0 ? "warn" : undefined }) },
    { h: "Critical CVEs", tab: "vulnerabilities", v: (n) => ({ text: n.critical === null ? "no data" : String(n.critical), level: num(n.critical) > 0 ? "bad" : undefined }) },
    { h: "Hosts flagged", tab: "hosts", v: (n) => ({ text: n.hostsBad === null ? "no data" : String(n.hostsBad), level: num(n.hostsBad) > 0 ? "warn" : undefined }) },
    { h: "Services flagged", tab: "services", v: (n) => ({ text: n.servicesBad === null ? "no data" : String(n.servicesBad), level: num(n.servicesBad) > 0 ? "warn" : undefined }) },
    { h: "K8s not reporting", tab: "problems", v: (n) => ({ text: n.k8sUp === null || n.k8sTotal === null ? "no data" : String(n.k8sTotal - n.k8sUp), level: n.k8sUp !== null && n.k8sTotal !== null && n.k8sUp < n.k8sTotal ? "bad" : undefined }) },
    { h: "Monitors failed", tab: "synthetic", v: (n) => ({ text: n.syntheticFailed === null ? "no data" : String(n.syntheticFailed), level: num(n.syntheticFailed) > 0 ? "bad" : undefined }) },
  ];
  const bg = (l: Level) => (l === "bad" ? Colors.Background.Container.Critical.Default : l === "warn" ? Colors.Background.Container.Warning.Default : undefined);
  return (
    <div style={{ display: "grid", gridTemplateColumns: `minmax(160px, 1.4fr) repeat(${cols.length}, minmax(90px, 1fr))`, gap: 4, alignItems: "stretch" }}>
      <div />
      {cols.map((c) => <Text key={c.h}>{c.h}</Text>)}
      {rows.map((n) => (
        <React.Fragment key={n.cluster}>
          <AppLink to={to(n.cluster, "problems")}><Strong>{n.cluster}</Strong></AppLink>
          {cols.map((c) => {
            const { text, level } = c.v(n);
            return (
              <Link key={c.h} to={to(n.cluster, c.tab)} style={{ textDecoration: "none", color: level ? COLOR[level] : "inherit", background: bg(level), padding: "4px 8px", borderRadius: 4 }}>
                <Strong>{level ? MARK[level] : ""}{text}</Strong>
              </Link>
            );
          })}
        </React.Fragment>
      ))}
    </div>
  );
};
