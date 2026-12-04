import React, { useMemo } from "react";
import { Flex } from "@dynatrace/strato-components/layouts";
import { Heading } from "@dynatrace/strato-components/typography";
import { Button } from "@dynatrace/strato-components/buttons";
import { MessageContainer, Skeleton } from "@dynatrace/strato-components/content";
import { useHub } from "../HubData";
import { useSearchParams } from "react-router-dom";
import { Tabs, Tab } from "@dynatrace/strato-components/navigation";
import { useFacets } from "../useFacets";
import { applyFacets, estate, numbersFor, rank } from "../logic/model";
import { EstateOverview } from "../components/EstateOverview";
import { EnvHeatmap, EnvTiles } from "../components/EnvTiles";
import { HealthTable, SyntheticView } from "../components/EntityTables";
import { VulnPackages } from "../components/VulnPackages";
import { ProblemTable } from "../components/ProblemTable";
import { EnvTable } from "../components/EnvTable";
import { AttentionList } from "../components/AttentionList";

export const Home = () => {
  const { snapshot, isLoading, failed, refetch } = useHub();
  const { facets, to } = useFacets();
  const [params, setParams] = useSearchParams();
  const TABS = ["environments", "attention", "problems", "hosts", "services", "synthetic", "vulnerabilities", "scorecard"];
  const tabIndex = Math.max(0, TABS.indexOf(params.get("tab") ?? "environments"));
  const setTab = (i: number) => {
    const p = new URLSearchParams(params);
    if (i === 0) p.delete("tab");
    else p.set("tab", TABS[i]);
    setParams(p, { replace: true });
  };
  const view = useMemo(() => (snapshot ? applyFacets(snapshot, facets) : null), [snapshot, facets]);
  const nums = useMemo(() => (view ? numbersFor(view) : []), [view]);
  const items = useMemo(() => (view ? rank(view) : []), [view]);
  const est = useMemo(() => (view ? estate(view, nums) : null), [view, nums]);
  const withData = (pick: (n: (typeof nums)[number]) => number | null) => new Set(nums.filter((n) => pick(n) !== null).map((n) => n.cluster));
  const sumFlagged = (pick: (n: (typeof nums)[number]) => number | null) => nums.reduce((a, n) => a + (pick(n) ?? 0), 0);
  const fresh = useMemo(() => new Set(nums.filter((n) => n.problemsRecent !== null).map((n) => n.cluster)), [nums]);

  return (
    <Flex flexDirection="column" gap={16} style={{ height: "100%" }}>
      <Flex justifyContent="space-between" alignItems="center" flexWrap="wrap" gap={8} style={{ flexShrink: 0 }}>
        <Heading level={2}>Control Tower</Heading>
        <Button onClick={refetch} disabled={isLoading}>{isLoading ? "Loading…" : "Refresh"}</Button>
      </Flex>

      {failed.length > 0 && (
        <MessageContainer variant="critical">
          <MessageContainer.Title>Cannot read the collected data</MessageContainer.Title>
          <MessageContainer.Description>
            {failed.length} of the queries failed ({failed.map((f) => f.name).join(", ")}): {failed[0].message}. Numbers from the failed queries are not shown.
          </MessageContainer.Description>
        </MessageContainer>
      )}
      {!view && isLoading && <Flex flexDirection="column" gap={8} aria-busy="true"><Skeleton height={120} /><Skeleton height={240} /></Flex>}

      {view && view.clusters.length === 0 && (
        <MessageContainer variant="primary">
          <MessageContainer.Title>No environments</MessageContainer.Title>
          <MessageContainer.Description>
            {snapshot && snapshot.clusters.length > 0 ? "The environment filter excludes everything. Clear the filter." : "No collection run has written data yet."}
          </MessageContainer.Description>
        </MessageContainer>
      )}

      {view && view.clusters.length > 0 && (
        <>
          {est && <div style={{ flexShrink: 0 }}><EstateOverview e={est} to={(tab) => to("/", { tab })} /></div>}
          <div style={{ flexShrink: 0 }}>
          <Tabs selectedIndex={tabIndex} onChange={setTab}>
            <Tab title="Environments">{null}</Tab>
            <Tab title={`Needs attention (${items.filter((i) => !i.chronic).length})`}>{null}</Tab>
            <Tab title={`Open problems (${view.problems.filter((p) => fresh.has(p.cluster)).length})`}>{null}</Tab>
            <Tab title={`Hosts (${sumFlagged((n) => n.hostsBad)} flagged)`}>{null}</Tab>
            <Tab title={`Services (${sumFlagged((n) => n.servicesBad)} flagged)`}>{null}</Tab>
            <Tab title={`Synthetic (${sumFlagged((n) => n.syntheticFailed)} failed)`}>{null}</Tab>
            <Tab title={`Vulnerabilities (${sumFlagged((n) => n.critical)} critical)`}>{null}</Tab>
            <Tab title="Scorecard">{null}</Tab>
          </Tabs>
          </div>
          <div style={{ flex: 1, minHeight: 0, overflowY: "auto", paddingTop: 8 }}>
            {tabIndex === 0 && (nums.length > 8
              ? <EnvHeatmap rows={nums} to={(c, tab) => to("/", { cluster: c, tab })} />
              : <EnvTiles rows={nums} items={items} now={view.now} to={(c, tab) => to("/", { cluster: c, tab })} />)}
            {tabIndex === 1 && <AttentionList items={items} now={view.now} />}
            {tabIndex === 2 && <ProblemTable view={view} clusters={fresh} />}
            {tabIndex === 3 && <HealthTable kind="host" rows={view.hosts.rows} clusters={withData((n) => n.hostsBad)} />}
            {tabIndex === 4 && <HealthTable kind="service" rows={view.services.rows} clusters={withData((n) => n.servicesBad)} />}
            {tabIndex === 5 && <SyntheticView rows={view.synthetic.rows} clusters={withData((n) => n.syntheticFailed)} />}
            {tabIndex === 6 && <VulnPackages view={view} clusters={withData((n) => n.critical)} />}
            {tabIndex === 7 && <EnvTable rows={nums} to={(c) => to("/", { cluster: c, tab: "problems" })} />}
          </div>
        </>
      )}
    </Flex>
  );
};
