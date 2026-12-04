import React, { useMemo } from "react";
import { Text } from "@dynatrace/strato-components/typography";
import { DataTable, type DataTableColumnDef } from "@dynatrace/strato-components/tables";
import { Centered } from "./EntityTables";
import { SourceLink } from "./links";
import { isChronic, type ProblemRow, type Snapshot } from "../logic/model";

interface Row extends ProblemRow { age: string; ageMs: number; chronic: string }

/** All open problems in the (already filtered) view, newest first. */
export const ProblemTable = ({ view, clusters }: { view: Snapshot; clusters: Set<string> }) => {
  const rows: Row[] = useMemo(
    () =>
      view.problems
        .filter((p) => clusters.has(p.cluster))
        .map((p) => {
          const ms = p.startTs === null ? 0 : view.now - p.startTs;
          const h = Math.round(ms / 3600000);
          return { ...p, ageMs: ms, age: p.startTs === null ? "unknown" : h < 48 ? `${h} h` : `${Math.round(h / 24)} days`, chronic: isChronic(p.startTs, view.now) ? "chronic" : "recent" };
        })
        .sort((a, b) => a.ageMs - b.ageMs),
    [view, clusters],
  );
  const columns: DataTableColumnDef<Row>[] = [
    { id: "cluster", header: "Environment", accessor: "cluster", width: 140 },
    { id: "severity", header: "Severity", accessor: (r) => r.severity.toLowerCase().replace(/_/g, " "), width: 150 },
    { id: "category", header: "Type", accessor: "category", width: 120 },
    { id: "app", header: "Application", accessor: (r) => r.app ?? "unassigned", width: 150 },
    { id: "title", header: "Problem", accessor: "title", width: "1fr" },
    { id: "age", header: "Age", accessor: "ageMs", width: 150, cell: ({ rowData }) => <Centered><Text>{rowData.age} ({rowData.chronic})</Text></Centered> },
    { id: "link", header: "Source", accessor: "link", width: 120, cell: ({ rowData }) => <Centered><SourceLink url={rowData.link} cluster={rowData.cluster} what="problem" /></Centered> },
  ];
  if (rows.length === 0) return <Text>No open problems match the filters.</Text>;
  return <DataTable data={rows} columns={columns} sortable fullWidth />;
};
