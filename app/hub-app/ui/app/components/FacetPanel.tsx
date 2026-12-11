import React, { useMemo } from "react";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Heading, Strong, Text } from "@dynatrace/strato-components/typography";
import { Button } from "@dynatrace/strato-components/buttons";
import { useHub } from "../HubData";
import { useFacets } from "../useFacets";
import { WINDOWS, facetOptions, type FacetOption } from "../logic/model";

const nice = (s: string) => s.toLowerCase().replace(/_/g, " ");

const Group = ({ title, options, selected, onToggle, label = (v: string) => v }: {
  title: string; options: FacetOption[]; selected: string[]; onToggle: (v: string) => void; label?: (v: string) => string;
}) => (
  <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
    <legend style={{ padding: 0, marginBottom: 6 }}><Strong>{title}</Strong></legend>
    {options.length === 0 && <Text>none</Text>}
    {options.map((o) => (
      <label key={o.value} style={{ display: "flex", alignItems: "center", gap: 8, padding: "3px 0", cursor: "pointer" }}>
        <input type="checkbox" checked={selected.includes(o.value)} onChange={() => onToggle(o.value)} />
        <span style={{ flex: 1 }}>{label(o.value)}</span>
        <Text>{o.count}</Text>
      </label>
    ))}
  </fieldset>
);

/** Left-hand drill-down. Counts are open problems per option with the other facets applied. */
export const FacetPanel = () => {
  const { snapshot } = useHub();
  const { facets, toggle, setWindow, clear, active } = useFacets();
  const opts = useMemo(() => (snapshot ? facetOptions(snapshot, facets) : null), [snapshot, facets]);
  return (
    <Flex flexDirection="column" gap={20} as="nav" aria-label="Filters">
      <Flex justifyContent="space-between" alignItems="center">
        <Heading level={3}>Filter</Heading>
        <Button onClick={clear} disabled={active === 0}>Clear{active ? ` (${active})` : ""}</Button>
      </Flex>
      {!opts ? (
        <Text>Loading…</Text>
      ) : (
        <>
          <Text>Numbers show open problems.</Text>
          <Group title="Environment" options={opts.clusters} selected={facets.clusters} onToggle={(v) => toggle("clusters", v)} />
          <Group title="Severity" options={opts.severities} selected={facets.severities} onToggle={(v) => toggle("severities", v)} label={nice} />
          <Group title="Application" options={opts.apps} selected={facets.apps} onToggle={(v) => toggle("apps", v)} />
          <Group title="Problem type" options={opts.categories} selected={facets.categories} onToggle={(v) => toggle("categories", v)} />
        </>
      )}
      <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
        <legend style={{ padding: 0, marginBottom: 6 }}><Strong>Problem started</Strong></legend>
        {Object.entries(WINDOWS).map(([k, w]) => (
          <label key={k} style={{ display: "flex", gap: 8, padding: "3px 0", cursor: "pointer" }}>
            <input type="radio" name="window" checked={facets.window === k} onChange={() => setWindow(k)} />
            <span>{w.label.replace("Started in the last ", "Last ")}</span>
          </label>
        ))}
      </fieldset>
      <Text>Environment filters everything. Application also narrows hosts and services. Severity, type and time narrow problems only; vulnerabilities and monitors carry no application.</Text>
    </Flex>
  );
};
