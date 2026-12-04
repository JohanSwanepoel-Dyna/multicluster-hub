import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import { AppLink } from "./links";
import { Container, Flex } from "@dynatrace/strato-components/layouts";
import { Heading, Paragraph, Strong, Text, ExternalLink } from "@dynatrace/strato-components/typography";
import { Button } from "@dynatrace/strato-components/buttons";
import { useFacets } from "../useFacets";
import type { Item, Severity } from "../logic/model";

const color: Record<Severity, "critical" | "warning" | "primary" | "neutral"> = { critical: "critical", high: "warning", medium: "primary", low: "neutral" };
const TYPE: Record<string, string> = { environment: "Environment", problem: "Problem", vulnerability: "Vulnerability", host: "Host", service: "Service", synthetic: "Synthetic", kubernetes: "Kubernetes" };

export const ago = (ts: number | null, now: number) => {
  if (ts === null) return null;
  const m = Math.max(0, Math.round((now - ts) / 60000));
  return m < 60 ? `${m} min` : m < 2880 ? `${Math.round(m / 60)} h` : `${Math.round(m / 1440)} days`;
};

const Row = ({ it, now }: { it: Item; now: number }) => {
  const [open, setOpen] = useState(false);
  const nav = useNavigate();
  const { to } = useFacets();
  const detail = to("/issue", { key: it.key });
  const since = ago(it.sinceTs, now);
  // The whole row opens the detail page; real links and buttons inside keep their own behaviour.
  const onRow = (e: React.MouseEvent) => {
    if (!(e.target as HTMLElement).closest("a,button,summary")) void nav(detail);
  };
  return (
    <div onClick={onRow} style={{ cursor: "pointer" }}>
      <Container variant="minimal" color={color[it.severity]}>
        <Flex gap={16} alignItems="flex-start" flexWrap="wrap">
          <Flex flexDirection="column" alignItems="center" style={{ minWidth: 64 }} aria-label={`score ${it.score} of 100, ${it.severity}`}>
            <Heading level={2}>{it.score}</Heading>
            <Strong>{it.severity}</Strong>
          </Flex>
          <Flex flexDirection="column" gap={4} style={{ flex: 1, minWidth: 240 }}>
            <AppLink to={detail}><Strong>{it.title}</Strong></AppLink>
            <Text>
              {it.cluster} · {TYPE[it.type]}
              {it.type !== "environment" && it.count > 1 ? ` · ${it.count} affected` : ""}
              {since ? ` · since ${since}` : ""}
            </Text>
            <Paragraph>{it.reason}</Paragraph>
            {open && (
              <Container variant="default" color="neutral">
                <Flex flexDirection="column" gap={2}>
                  <Text>Base ({it.why.baseLabel}): {it.why.base}</Text>
                  <Text>Recency ({it.why.recencyLabel}): × {it.why.recency}</Text>
                  <Text>Reach ({it.why.n} affected): + {it.why.reach}</Text>
                  <Strong>Score (capped at 100): {it.score}</Strong>
                </Flex>
              </Container>
            )}
          </Flex>
          <Flex gap={8} alignItems="center" flexWrap="wrap">
            <Button onClick={() => setOpen(!open)} aria-expanded={open}>Why?</Button>
            {it.link && <ExternalLink href={it.link}>{it.linkLabel}</ExternalLink>}
          </Flex>
        </Flex>
      </Container>
    </div>
  );
};

export const AttentionList = ({ items, now, limit }: { items: Item[]; now: number; limit?: number }) => {
  const [all, setAll] = useState(false);
  const everything = items.filter((i) => !i.chronic);
  const current = limit && !all ? everything.slice(0, limit) : everything;
  const known = items.filter((i) => i.chronic);
  return (
    <Flex flexDirection="column" gap={8}>
      {current.length === 0 ? (
        <Container variant="emphasized" color="success">
          <Heading level={3}>All clear</Heading>
          <Paragraph>Nothing matches the current filters and needs attention.</Paragraph>
        </Container>
      ) : (
        current.map((i) => <Row key={i.key} it={i} now={now} />)
      )}
      {limit && everything.length > limit && (
        <div><Button onClick={() => setAll(!all)}>{all ? `Show top ${limit} only` : `Show all ${everything.length}`}</Button></div>
      )}
      {known.length > 0 && (
        <details>
          <summary><Strong>Known issues ({known.length}), older than 7 days</Strong></summary>
          <Flex flexDirection="column" gap={8} style={{ marginTop: 8 }}>
            {known.map((i) => <Row key={i.key} it={i} now={now} />)}
          </Flex>
        </details>
      )}
    </Flex>
  );
};
