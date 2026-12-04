import React, { useMemo } from "react";
import { useSearchParams } from "react-router-dom";
import Colors from "@dynatrace/strato-design-tokens/colors";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Heading, Paragraph, Strong, Text, ExternalLink } from "@dynatrace/strato-components/typography";
import { useHub } from "../HubData";
import { useFacets } from "../useFacets";
import { rank } from "../logic/model";
import { ago } from "../components/AttentionList";
import { AppLink, SourceLink } from "../components/links";

const cell: React.CSSProperties = { padding: "8px 12px", borderTop: `1px solid ${Colors.Border.Neutral.Default}`, textAlign: "left", verticalAlign: "top" };

/** The entities behind one ranked item. Reached from every item on the Control Tower. */
export const Issue = () => {
  const { snapshot, isLoading } = useHub();
  const { to } = useFacets();
  const [params] = useSearchParams();
  const key = params.get("key");
  const item = useMemo(() => (snapshot && key ? rank(snapshot).find((i) => i.key === key) ?? null : null), [snapshot, key]);

  return (
    <Flex flexDirection="column" gap={16}>
      <AppLink to={to("/")}>← Control Tower</AppLink>
      {!snapshot && isLoading && <Text>Loading…</Text>}
      {snapshot && !item && <Paragraph>This item is no longer in the data: it may have been resolved since the list was shown.</Paragraph>}
      {snapshot && item && (
        <>
          <Heading level={1}>{item.title}</Heading>
          <Text>{item.cluster} · score {item.score} ({item.severity}){item.sinceTs ? ` · since ${ago(item.sinceTs, snapshot.now)}` : ""}</Text>
          <Paragraph>{item.reason}</Paragraph>
          {item.link && <ExternalLink href={item.link}>{item.linkLabel}</ExternalLink>}
          <Heading level={2}>Affected{item.members.length ? ` (${item.members.length}${item.members.length < item.count ? ` of ${item.count}` : ""})` : ""}</Heading>
          {item.members.length > 0 && item.members.length < item.count && <Text>Only the worst {item.members.length} are collected; open the source environment for the rest.</Text>}
          {item.members.length === 0 ? (
            <Text>The collector does not keep individual entities for this kind of item{item.link ? ", so the link above opens the environment." : "."}</Text>
          ) : (
            <div style={{ overflowX: "auto" }}>
              <table style={{ borderCollapse: "collapse", width: "100%" }}>
                <thead><tr>{["Name", "Detail", "Since", ""].map((h) => <th key={h} style={{ ...cell, borderTop: 0 }}><Text>{h}</Text></th>)}</tr></thead>
                <tbody>
                  {item.members.map((m, i) => (
                    <tr key={`${m.name}-${i}`}>
                      <td style={cell}><Strong>{m.name}</Strong></td>
                      <td style={cell}><Text>{m.detail}</Text></td>
                      <td style={cell}><Text>{m.since ? ago(m.since, snapshot.now) : ""}</Text></td>
                      <td style={cell}><SourceLink url={m.link} cluster={item.cluster} what="entity" /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </Flex>
  );
};
