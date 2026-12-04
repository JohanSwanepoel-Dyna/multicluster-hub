import React from "react";
import { Link } from "react-router-dom";
import Colors from "@dynatrace/strato-design-tokens/colors";
import { Container, Flex } from "@dynatrace/strato-components/layouts";
import { Heading, Text } from "@dynatrace/strato-components/typography";
import { Bar, FILL } from "./EnvTiles";
import type { Area, Estate } from "../logic/model";

const COLOR = { critical: Colors.Text.Critical.Default, warning: Colors.Text.Warning.Default };
const n = (v: number) => v.toLocaleString("en");

const Tile = ({ to, children }: { to: string; children: React.ReactNode }) => (
  <Link to={to} style={{ textDecoration: "none", color: "inherit", display: "flex" }}>
    <Container variant="default" color="neutral" style={{ flex: 1 }}>
      <Flex flexDirection="column" gap={6} style={{ padding: 2 }}>{children}</Flex>
    </Container>
  </Link>
);

/** Can I see all of my estate? The first thing to answer: an environment that went dark is named here, not only dimmed below. */
const Environments = ({ e, to }: { e: Estate; to: string }) => {
  const dark = e.dark.length;
  const types = [e.managed ? `${e.managed} Managed` : "", e.saas ? `${e.saas} SaaS` : ""].filter(Boolean).join(", ");
  return (
    <Tile to={to}>
      <Text>Environments{types ? ` · ${types}` : ""}</Text>
      <Heading level={3}>{n(e.withData)} of {n(e.environments)} reporting</Heading>
      <Bar segs={[{ n: dark, fill: FILL.warn, label: "dark" }, { n: e.withData, fill: FILL.ok, label: "reporting" }]} />
      <span style={{ color: dark ? COLOR.warning : undefined }}>
        <Text>{dark ? `◌ dark: ${e.dark.map((d) => `${d.cluster}${d.note ? ` (${d.note})` : ""}`).join(", ")}` : "all collected"}</Text>
      </span>
    </Tile>
  );
};

/** Healthy share of one area with a proportional bar. Only the flagged part is coloured. */
const Health = ({ title, a, flaggedWord, to }: { title: string; a: Area; flaggedWord: string; to: string }) => {
  const flagged = a.failed + a.degraded;
  return (
    <Tile to={to}>
      <Text>{title}</Text>
      <Heading level={3}>{n(a.total - flagged)} of {n(a.total)} healthy</Heading>
      <Bar segs={[{ n: a.failed, fill: FILL.bad, label: "failed" }, { n: a.degraded, fill: FILL.warn, label: "degraded" }, { n: a.total - flagged, fill: FILL.ok, label: "healthy" }]} />
      <span style={{ color: flagged ? COLOR.warning : undefined }}><Text>{flagged ? `▲ ${n(flagged)} ${flaggedWord}` : `none ${flaggedWord}`}</Text></span>
    </Tile>
  );
};

const Finding = ({ title, value, sub, level, to }: { title: string; value: number; sub: string; level: "critical" | "warning"; to: string }) => (
  <Tile to={to}>
    <Text>{title}</Text>
    <span style={{ color: value > 0 ? COLOR[level] : undefined }}><Heading level={3}>{value > 0 ? (level === "critical" ? "✕ " : "▲ ") : ""}{n(value)}</Heading></span>
    <Text>{sub}</Text>
  </Tile>
);

export const EstateOverview = ({ e, to }: { e: Estate; to: (tab: string) => string }) => (
  <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(230px, 1fr))", gap: 12 }}>
    <Environments e={e} to={to("scorecard")} />
    <Health title="Hosts" a={e.hosts} flaggedWord="flagged" to={to("hosts")} />
    <Health title={`Services · ${n(e.apps)} ${e.apps === 1 ? "application" : "applications"}`} a={e.services} flaggedWord="flagged" to={to("services")} />
    <Health title="Kubernetes clusters" a={e.k8s} flaggedWord="not reporting" to={to("problems")} />
    <Health title="Synthetic monitors" a={e.monitors} flaggedWord="failed" to={to("synthetic")} />
    <Finding title="Open problems" value={e.problemsRecent} sub={`${n(e.problemsChronic)} chronic`} level="warning" to={to("problems")} />
    <Finding title="Critical vulnerabilities" value={e.critical} sub={`${n(e.high)} high · ${n(e.openVulns)} open`} level="critical" to={to("vulnerabilities")} />
  </div>
);
