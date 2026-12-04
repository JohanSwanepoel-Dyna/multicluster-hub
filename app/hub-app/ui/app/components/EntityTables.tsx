import React, { useMemo, useState } from "react";
import Colors from "@dynatrace/strato-design-tokens/colors";
import { Container, Flex } from "@dynatrace/strato-components/layouts";
import { Strong, Text } from "@dynatrace/strato-components/typography";
import { DataTable, type DataTableColumnDef } from "@dynatrace/strato-components/tables";
import type { HealthBadRow, Num } from "../logic/model";
import { SourceLink } from "./links";
import { useHomes } from "../HubData";

const ORDER: Record<string, number> = { failed: 0, degraded: 1, no_data: 2, healthy: 3 };
const MARK: Record<string, string> = { failed: "✕ failed", degraded: "▲ degraded", no_data: "◌ no data", healthy: "● healthy" };

/** Custom cells are anchored to the top of the row while plain text cells are centred; this centres them too. */
export const Centered = ({ children }: { children: React.ReactNode }) => <div style={{ display: "flex", alignItems: "center", minHeight: 32, height: "100%" }}>{children}</div>;

const WHAT: Record<string, string> = { host: "host", service: "service", synthetic: "monitor" };

const pct = (v: Num) => (v === null ? "no data" : `${Math.round(v * 10) / 10}%`);

type Kind = "host" | "service" | "synthetic";
const METRICS: Record<Kind, Array<{ id: string; header: string; key: string; fmt: (v: Num) => string }>> = {
  host: [
    { id: "cpu", header: "CPU", key: "cpu", fmt: pct },
    { id: "mem", header: "Memory", key: "mem", fmt: pct },
    { id: "disk", header: "Disk used", key: "disk", fmt: pct },
  ],
  service: [
    { id: "failure", header: "Failure rate", key: "failure", fmt: (v) => (v === null ? "no data" : `${v}%`) },
    { id: "p90", header: "p90", key: "p90", fmt: (v) => (v === null ? "no data" : `${Math.round(v)} ms`) },
    { id: "requests", header: "Requests", key: "requests", fmt: (v) => (v === null ? "no data" : String(Math.round(v))) },
  ],
  synthetic: [{ id: "availability", header: "Availability", key: "availability", fmt: pct }],
};

/** Every host, service or monitor of the environments that have fresh data, worst state first. */
export const HealthTable = ({ kind, rows, clusters }: { kind: Kind; rows: HealthBadRow[]; clusters: Set<string> }) => {
  const data = useMemo(() => rows.filter((r) => clusters.has(r.cluster)).sort((a, b) => (ORDER[a.state] ?? 9) - (ORDER[b.state] ?? 9)), [rows, clusters]);
  const columns: DataTableColumnDef<HealthBadRow>[] = [
    { id: "state", header: "State", accessor: (r) => MARK[r.state] ?? r.state, width: 130 },
    { id: "cluster", header: "Environment", accessor: "cluster", width: 140 },
    { id: "name", header: kind === "synthetic" ? "Monitor" : kind === "host" ? "Host" : "Service", accessor: "name", width: "1fr" },
    ...(kind === "synthetic" ? [] : [{ id: "app", header: "Application", accessor: (r: HealthBadRow) => r.app ?? "unassigned", width: 150 } as DataTableColumnDef<HealthBadRow>]),
    ...METRICS[kind].map((m) => ({ id: m.id, header: m.header, accessor: (r: HealthBadRow) => r.values[m.key] ?? -1, width: 120, cell: ({ rowData }: { rowData: HealthBadRow }) => <Centered><Text>{m.fmt(rowData.values[m.key] ?? null)}</Text></Centered> })),
    { id: "link", header: "Source", accessor: "link", width: 120, cell: ({ rowData }) => <Centered><SourceLink url={rowData.link} cluster={rowData.cluster} what={WHAT[kind]} /></Centered> },
  ];
  if (data.length === 0) return <Text>Nothing collected for the environments shown.</Text>;
  return <DataTable data={data} columns={columns} sortable fullWidth />;
};

const HEX = "polygon(25% 3%, 75% 3%, 100% 50%, 75% 97%, 25% 97%, 0% 50%)";
// Text colours made for each accent fill, so contrast holds in light and dark mode.
const TONE: Record<string, { bg: string; fg: string }> = {
  failed: { bg: Colors.Background.Container.Critical.Accent, fg: Colors.Text.Critical.OnAccent.Default },
  degraded: { bg: Colors.Background.Container.Warning.Accent, fg: Colors.Text.Warning.OnAccent.Default },
  healthy: { bg: Colors.Background.Container.Success.Accent, fg: Colors.Text.Success.OnAccent.Default },
  no_data: { bg: Colors.Background.Container.Neutral.Emphasized, fg: Colors.Text.Neutral.Default },
};

/** One hexagonal tile per monitor, grouped by environment, worst first. The state is a word and marker as well as a colour. */
const Honeycomb = ({ rows, clusters }: { rows: HealthBadRow[]; clusters: Set<string> }) => {
  const homes = useHomes();
  const groups = useMemo(() => {
    const by = new Map<string, HealthBadRow[]>();
    for (const r of rows.filter((x) => clusters.has(x.cluster))) by.set(r.cluster, [...(by.get(r.cluster) ?? []), r]);
    return [...by.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([cluster, list]) => ({
      cluster, list: [...list].sort((a, b) => (ORDER[a.state] ?? 9) - (ORDER[b.state] ?? 9) || a.name.localeCompare(b.name)),
    }));
  }, [rows, clusters]);
  if (groups.length === 0) return <Text>Nothing collected for the environments shown.</Text>;
  return (
    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(420px, 1fr))", gap: 16, alignItems: "start" }}>
      {groups.map(({ cluster, list }) => {
        const failed = list.filter((r) => r.state === "failed").length;
        const healthy = list.filter((r) => r.state === "healthy").length;
        return (
          <Container key={cluster} variant="default" color="neutral" as="section" aria-label={cluster}>
            <Flex flexDirection="column" gap={16} style={{ padding: 4 }}>
              <Flex justifyContent="space-between" alignItems="baseline" gap={12} flexWrap="wrap">
                <Strong>{cluster}</Strong>
                <Text>{healthy} of {list.length} healthy{failed ? ` · ✕ ${failed} failed` : ""}</Text>
              </Flex>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 4, justifyContent: "flex-start" }}>
                {list.map((m) => {
                  const t = TONE[m.state] ?? TONE.no_data;
                  const body = (
                    <div title={`${m.name}: ${MARK[m.state] ?? m.state}${m.link === homes[cluster] ? " (opens the environment)" : ""}${m.values.availability !== null && m.values.availability !== undefined ? `, ${pct(m.values.availability)}` : ""}`}
                      style={{ width: 140, height: 122, clipPath: HEX, background: t.bg, color: t.fg, display: "flex", flexDirection: "column", alignItems: "center", justifyContent: "center", textAlign: "center", padding: "0 24px", boxSizing: "border-box" }}>
                      <Strong>{MARK[m.state] ?? m.state}</Strong>
                      <Text>{pct(m.values.availability ?? null)}</Text>
                      <div style={{ fontSize: 11, lineHeight: 1.2, maxHeight: 40, overflow: "hidden", wordBreak: "break-word" }}>{m.name}</div>
                    </div>
                  );
                  return m.link ? (
                    <a key={m.id} href={m.link} target="_blank" rel="noopener noreferrer" aria-label={`${m.name}, ${MARK[m.state] ?? m.state}, opens ${m.link === homes[cluster] ? `environment ${cluster}` : `the monitor in ${cluster}`}`} style={{ textDecoration: "none", color: "inherit" }}>{body}</a>
                  ) : <div key={m.id}>{body}</div>;
                })}
              </div>
            </Flex>
          </Container>
        );
      })}
    </div>
  );
};

/** Synthetic monitors as a table or as a honeycomb of tiles grouped by environment. */
export const SyntheticView = ({ rows, clusters }: { rows: HealthBadRow[]; clusters: Set<string> }) => {
  const [mode, setMode] = useState<"table" | "honeycomb">("honeycomb");
  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <fieldset style={{ border: 0, padding: 0, margin: 0, display: "flex", gap: 12, alignItems: "center" }}>
        <legend style={{ position: "absolute", left: -9999 }}>View as</legend>
        <Text>View as</Text>
        {([["honeycomb", "Honeycomb"], ["table", "Table"]] as const).map(([m, l]) => (
          <label key={m} style={{ display: "flex", gap: 4, cursor: "pointer" }}>
            <input type="radio" name="synthview" checked={mode === m} onChange={() => setMode(m)} /><span>{l}</span>
          </label>
        ))}
      </fieldset>
      {mode === "table" ? <HealthTable kind="synthetic" rows={rows} clusters={clusters} /> : <Honeycomb rows={rows} clusters={clusters} />}
    </div>
  );
};
