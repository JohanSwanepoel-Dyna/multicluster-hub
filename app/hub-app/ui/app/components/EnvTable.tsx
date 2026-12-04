import React from "react";
import { AppLink } from "./links";
import Colors from "@dynatrace/strato-design-tokens/colors";
import { Strong, Text } from "@dynatrace/strato-components/typography";
import type { ClusterNumbers, Num } from "../logic/model";

type Tone = "ok" | "warn" | "bad";
const tone: Record<Tone, string> = {
  ok: Colors.Text.Success.Default,
  warn: Colors.Text.Warning.Default,
  bad: Colors.Text.Critical.Default,
};
const mark: Record<Tone, string> = { ok: "●", warn: "▲", bad: "✕" }; // shape plus colour, never colour alone

/** `null` is "no data", never zero. */
const Cell = ({ v, of, t }: { v: Num; of?: Num; t: Tone }) =>
  v === null ? (
    <Text>no data</Text>
  ) : (
    <span style={{ color: tone[t] }}>
      <span aria-hidden="true">{mark[t]} </span>
      <Strong>{of !== undefined && of !== null ? `${v} / ${of}` : v}</Strong>
    </span>
  );

const kind = (t: string) => (t.toLowerCase() === "managed" ? "Managed" : t.toLowerCase() === "saas" ? "SaaS" : t || "?");
const th: React.CSSProperties = { textAlign: "left", padding: "6px 12px", whiteSpace: "nowrap" };
const td: React.CSSProperties = { padding: "8px 12px", whiteSpace: "nowrap", borderTop: `1px solid ${Colors.Border.Neutral.Default}` };

export const EnvTable = ({ rows, to }: { rows: ClusterNumbers[]; to: (cluster: string) => string }) => {
  const sorted = [...rows].sort((a, b) => Number(a.data === "down") - Number(b.data === "down") || a.cluster.localeCompare(b.cluster));
  return (
    <div style={{ overflowX: "auto" }}>
      <table style={{ borderCollapse: "collapse", width: "100%" }}>
        <thead>
          <tr>
            {["Environment", "Open problems", "Critical CVEs", "High CVEs", "Open CVEs", "Hosts flagged / total", "Services flagged / total", "Kubernetes up", "K8s issues", "Monitors failed"].map((h) => (
              <th key={h} style={th}>
                <Text>{h}</Text>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {sorted.map((n) => {
            const down = n.data === "down";
            return (
              <tr key={n.cluster}>
                <td style={td}>
                  <AppLink to={to(n.cluster)}>{n.cluster}</AppLink> <Text>({kind(n.clusterType)})</Text>
                  {down && (
                    <div>
                      <Text>No fresh data: {n.dataNote}</Text>
                    </div>
                  )}
                </td>
                <td style={td}>
                  <Cell v={n.problemsRecent} t={(n.problemsRecent ?? 0) > 0 ? "warn" : "ok"} />
                  {n.problemsChronic ? <Text> + {n.problemsChronic} chronic</Text> : null}
                </td>
                <td style={td}><Cell v={n.critical} t={(n.critical ?? 0) > 0 ? "bad" : "ok"} /></td>
                <td style={td}><Cell v={n.high} t={(n.high ?? 0) > 0 ? "warn" : "ok"} /></td>
                <td style={td}><Cell v={n.openVulns} t="ok" /></td>
                <td style={td}><Cell v={n.hostsBad} of={n.hostsTotal} t={(n.hostsBad ?? 0) > 0 ? "warn" : "ok"} /></td>
                <td style={td}><Cell v={n.servicesBad} of={n.servicesTotal} t={(n.servicesBad ?? 0) > 0 ? "warn" : "ok"} /></td>
                <td style={td}><Cell v={n.k8sUp} of={n.k8sTotal} t={n.k8sUp !== null && n.k8sTotal !== null && n.k8sUp < n.k8sTotal ? "bad" : "ok"} /></td>
                <td style={td}>
                  <Cell v={n.k8sIssuesRecent} t={(n.k8sIssuesRecent ?? 0) > 0 ? "warn" : "ok"} />
                  {n.k8sIssuesChronic ? <Text> + {n.k8sIssuesChronic} chronic</Text> : null}
                </td>
                <td style={td}><Cell v={n.syntheticFailed} t={(n.syntheticFailed ?? 0) > 0 ? "bad" : "ok"} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
};
