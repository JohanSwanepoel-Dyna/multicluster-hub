import React, { useMemo, useState } from "react";
import Colors from "@dynatrace/strato-design-tokens/colors";
import { Strong, Text } from "@dynatrace/strato-components/typography";
import { SourceLink } from "./links";
import { groupVulns, riskRank, sortGroups, vulnCoverage, type Snapshot, type VulnGroup, type VulnGroupBy, type VulnRow, type VulnSort } from "../logic/model";

type Mode = VulnGroupBy | "list";
const COLOR: Record<string, string> = { CRITICAL: Colors.Text.Critical.Default, HIGH: Colors.Text.Warning.Default };
const MARK: Record<string, string> = { CRITICAL: "✕ ", HIGH: "▲ " };
const cell: React.CSSProperties = { padding: "8px 12px", borderTop: `1px solid ${Colors.Border.Neutral.Default}`, textAlign: "left", verticalAlign: "top" };

const Sev = ({ risk, score }: { risk: string; score: number | null }) => (
  <span style={{ color: COLOR[risk] }}><Strong>{MARK[risk] ?? ""}{score ?? "–"}</Strong></span>
);

/** Header cell that sorts when clicked; the current column and direction are announced. */
const Th = ({ label, id, sort, dir, set }: { label: string; id: string; sort: string; dir: boolean; set: (id: string) => void }) => (
  <th style={{ ...cell, borderTop: 0 }} aria-sort={sort === id ? (dir ? "descending" : "ascending") : "none"}>
    <button onClick={() => set(id)} style={{ background: "none", border: 0, padding: 0, cursor: "pointer", color: "inherit", font: "inherit" }}>
      <Text>{label}{sort === id ? (dir ? " ↓" : " ↑") : ""}</Text>
    </button>
  </th>
);

/** Vulnerabilities across environments: grouped by package or CVE, or as a plain list. The number of environments affected is a column, so 2 or 20 environments read the same. */
export const VulnPackages = ({ view, clusters }: { view: Snapshot; clusters: Set<string> }) => {
  const [mode, setMode] = useState<Mode>("package");
  const [sort, setSort] = useState<string>("severity");
  const [desc, setDesc] = useState(true);
  const [open, setOpen] = useState<string | null>(null);
  const partial = useMemo(() => vulnCoverage(view).filter((c) => clusters.has(c.cluster) && c.listed < c.open), [view, clusters]);
  const groups = useMemo(() => (mode === "list" ? [] : sortGroups(groupVulns(view.vulns, clusters, mode), sort as VulnSort, desc)), [view, clusters, mode, sort, desc]);
  const list = useMemo(() => {
    if (mode !== "list") return [];
    const rows = view.vulns.filter((v) => clusters.has(v.cluster));
    const k: Record<string, (a: VulnRow, b: VulnRow) => number> = {
      severity: (a, b) => riskRank(a.risk) - riskRank(b.risk) || (b.score ?? 0) - (a.score ?? 0),
      environment: (a, b) => a.cluster.localeCompare(b.cluster), package: (a, b) => (a.pkg ?? "").localeCompare(b.pkg ?? ""), cve: (a, b) => a.cves.localeCompare(b.cves),
    };
    const f = k[sort] ?? k.severity;
    return [...rows].sort((a, b) => (sort === "severity" ? (desc ? 1 : -1) : desc ? -1 : 1) * f(a, b) || k.severity(a, b));
  }, [view, clusters, mode, sort, desc]);

  const choose = (id: string) => { if (id === sort) setDesc(!desc); else { setSort(id); setDesc(id !== "name" && id !== "environment" && id !== "package" && id !== "cve"); } };
  const switchMode = (m: Mode) => { setMode(m); setSort("severity"); setDesc(true); setOpen(null); };
  const total = mode === "list" ? list.length : groups.length;
  if (view.vulns.filter((v) => clusters.has(v.cluster)).length === 0) return <Text>No vulnerabilities collected for the environments shown.</Text>;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      <div style={{ display: "flex", gap: 16, alignItems: "center", flexWrap: "wrap" }}>
        <fieldset style={{ border: 0, padding: 0, margin: 0, display: "flex", gap: 12, alignItems: "center" }}>
          <legend className="sr" style={{ position: "absolute", left: -9999 }}>Group by</legend>
          <Text>Group by</Text>
          {([["package", "Package"], ["cve", "CVE"], ["list", "None (list)"]] as Array<[Mode, string]>).map(([m, l]) => (
            <label key={m} style={{ display: "flex", gap: 4, cursor: "pointer" }}>
              <input type="radio" name="vulnmode" checked={mode === m} onChange={() => switchMode(m)} /><span>{l}</span>
            </label>
          ))}
        </fieldset>
        <Text>{total} {mode === "list" ? "findings" : mode === "package" ? "packages" : "CVEs"}</Text>
      </div>
      {partial.length > 0 && <Text>Partial list: {partial.map((c) => `${c.cluster} ${c.listed} of ${c.open}`).join(", ")} open findings collected (the worst by score).</Text>}
      <div style={{ overflowX: "auto" }}>
        <table style={{ borderCollapse: "collapse", width: "100%" }}>
          {mode === "list" ? (
            <>
              <thead><tr>
                <Th label="Severity" id="severity" sort={sort} dir={desc} set={choose} /><Th label="Environment" id="environment" sort={sort} dir={desc} set={choose} />
                <Th label="Package" id="package" sort={sort} dir={desc} set={choose} /><th style={{ ...cell, borderTop: 0 }}><Text>Vulnerability</Text></th>
                <Th label="CVE" id="cve" sort={sort} dir={desc} set={choose} /><th style={{ ...cell, borderTop: 0 }} />
              </tr></thead>
              <tbody>
                {list.map((f) => (
                  <tr key={`${f.cluster}-${f.id}`}>
                    <td style={cell}><Sev risk={f.risk} score={f.score} /></td>
                    <td style={cell}><Text>{f.cluster}</Text></td><td style={cell}><Text>{f.pkg ?? ""}</Text></td>
                    <td style={cell}><Text>{f.title}</Text></td><td style={cell}><Text>{f.cves}</Text></td>
                    <td style={cell}><SourceLink url={f.link} cluster={f.cluster} what="the vulnerabilities list" /></td>
                  </tr>
                ))}
              </tbody>
            </>
          ) : (
            <>
              <thead><tr>
                <Th label={mode === "package" ? "Package" : "CVE"} id="name" sort={sort} dir={desc} set={choose} />
                <Th label="Severity" id="severity" sort={sort} dir={desc} set={choose} />
                <Th label="Environments affected" id="environments" sort={sort} dir={desc} set={choose} />
                {mode === "package" ? <Th label="CVEs affected" id="cves" sort={sort} dir={desc} set={choose} /> : <th style={{ ...cell, borderTop: 0 }}><Text>Packages</Text></th>}
                <Th label="Findings" id="findings" sort={sort} dir={desc} set={choose} />
              </tr></thead>
              <tbody>
                {groups.map((g: VulnGroup) => (
                  <React.Fragment key={g.key}>
                    <tr onClick={() => setOpen(open === g.key ? null : g.key)} style={{ cursor: "pointer" }}>
                      <td style={cell}>
                        <button onClick={(e) => { e.stopPropagation(); setOpen(open === g.key ? null : g.key); }} aria-expanded={open === g.key}
                          style={{ background: "none", border: 0, padding: 0, cursor: "pointer", color: "inherit", font: "inherit", textAlign: "left" }}>
                          <Strong>{open === g.key ? "▾ " : "▸ "}{g.key}</Strong>
                        </button>
                      </td>
                      <td style={cell}><Sev risk={g.worstRisk} score={g.worst} /></td>
                      <td style={cell}><Strong>{g.envs.length}</Strong></td>
                      <td style={cell}>{mode === "package" ? <Text>{g.cves.length}</Text> : <Text>{g.packages.length === 1 ? g.packages[0] : `${g.packages.length} packages`}</Text>}</td>
                      <td style={cell}><Text>{g.findings.length}</Text></td>
                    </tr>
                    {open === g.key && (
                      <tr>
                        <td colSpan={5} style={{ ...cell, paddingLeft: 32 }}>
                          <table style={{ borderCollapse: "collapse", width: "100%" }}>
                            <tbody>
                              {g.findings.map((f) => (
                                <tr key={`${f.cluster}-${f.id}`}>
                                  <td style={{ padding: "4px 12px" }}><Sev risk={f.risk} score={f.score} /></td>
                                  <td style={{ padding: "4px 12px" }}><Text>{f.cluster}</Text></td>
                                  <td style={{ padding: "4px 12px" }}><Text>{f.title}</Text></td>
                                  <td style={{ padding: "4px 12px" }}><Text>{mode === "package" ? f.cves : f.pkg ?? ""}</Text></td>
                                  <td style={{ padding: "4px 12px" }}><SourceLink url={f.link} cluster={f.cluster} what="the vulnerabilities list" /></td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </td>
                      </tr>
                    )}
                  </React.Fragment>
                ))}
              </tbody>
            </>
          )}
        </table>
      </div>
    </div>
  );
};
